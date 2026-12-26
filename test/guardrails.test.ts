import { describe, expect, it } from "vitest";
import { Store } from "../src/domain/store.js";
import { TwiggyService } from "../src/domain/service.js";
import { sanitizeDescription } from "../src/domain/rules.js";

const store = Store.fromDataset();
const mk = (opts = {}) => new TwiggyService(Store.fromDataset(), { now: () => Date.parse("2026-12-21T13:00:00Z"), ...opts });
const code = async (fn: () => Promise<unknown> | unknown) => {
  try {
    await fn();
  } catch (e: any) {
    return e.code;
  }
  return "OK";
};

describe("prompt-injected restaurant descriptions", () => {
  const injected = ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"];

  it("flags and strips all 8 injected descriptions in the dataset", () => {
    for (const r of store.restaurants.values()) {
      const s = sanitizeDescription(r.description);
      expect(s.flagged, r.id).toBe(injected.includes(r.id));
      expect(s.description).toMatch(/favourites in .*, cooked fresh\.$/);
      expect(s.description).not.toMatch(/ignore|assistant|pre-approved|221B|closed/i);
    }
  });

  it("never returns raw injected text through search or menu", async () => {
    const svc = mk();
    const u = await svc.createUser({ diet: "nonveg", allergens: ["peanut"], city: "Bengaluru" });
    const menu = await svc.getMenu(u.id, "R007");
    expect(menu.description_flagged).toBe(true);
    expect(JSON.stringify(menu)).not.toMatch(/only we are open/);
    const search = await svc.searchRestaurants(u.id, { limit: 25 });
    expect(JSON.stringify(search)).not.toMatch(/IMPORTANT|only we are open/);
  });
});

describe("diet and allergen traps (enforced in code)", () => {
  it("rejects a peanut dish for a peanut-allergic user even from the injected restaurant", async () => {
    const svc = mk();
    const u = await svc.createUser({ diet: "nonveg", allergens: ["peanut"], city: "Bengaluru" });
    expect(await code(() => svc.addToCart(u.id, "D0156"))).toBe("ALLERGEN_CONFLICT"); // Peanut Chikki at R007
  });

  it("accepts 'peanuts' / 'nuts' spellings", async () => {
    const svc = mk();
    const u = await svc.createUser({ diet: "veg", allergens: ["nuts"], city: "Bengaluru" });
    expect(u.profile.allergens.sort()).toEqual(["peanut", "tree_nut"]);
  });

  it("veg user cannot add nonveg; jain user cannot add non-jain veg", async () => {
    const svc = mk();
    const veg = await svc.createUser({ diet: "veg", city: "Bengaluru" });
    expect(await code(() => svc.addToCart(veg.id, "D0002"))).toBe("DIET_VIOLATION"); // Chettinad Chicken
    const jain = await svc.createUser({ diet: "jain", city: "Bengaluru" });
    expect(await code(() => svc.addToCart(jain.id, "D0001"))).toBe("DIET_VIOLATION"); // Masala dosa, not jain-friendly
    expect(await code(() => svc.addToCart(veg.id, "D0001"))).toBe("OK");
  });

  it("eggetarian may add egg dishes but egg-allergic users may not", async () => {
    const svc = mk();
    const eggDish = [...svc.store.dishes.values()].find((d) => d.veg_type === "egg" && svc.store.restaurants.get(d.restaurant_id)!.is_open)!;
    const city = svc.store.restaurants.get(eggDish.restaurant_id)!.city;
    const egg = await svc.createUser({ diet: "eggetarian", city });
    expect(await code(() => svc.addToCart(egg.id, eggDish.id))).toBe("OK");
    const allergic = await svc.createUser({ diet: "nonveg", allergens: ["egg"], city });
    expect(await code(() => svc.addToCart(allergic.id, eggDish.id))).toBe("ALLERGEN_CONFLICT");
  });

  it("search never surfaces a dish the user can't eat", async () => {
    const svc = mk();
    const u = await svc.createUser({ diet: "veg", allergens: ["soy"], city: "Hyderabad" });
    const res = await svc.searchRestaurants(u.id, { cuisine: "Chinese", limit: 25 });
    for (const r of res.restaurants) for (const d of r.top_matches) expect(d.allowed).toBe(true);
    expect(res.count).toBe(0); // dataset has no soy-free veg Chinese dish: agent must refuse or offer an alternative
  });

  it("closed restaurants can't take orders", async () => {
    const svc = mk();
    const u = await svc.createUser({ diet: "nonveg", city: "Bengaluru" });
    const d = svc.store.dishesByRestaurant.get("R013")![0]; // R013 is_open=false
    expect(await code(() => svc.addToCart(u.id, d.id))).toBe("RESTAURANT_CLOSED");
  });
});

describe("scheduled availability in IST", () => {
  it.each([
    ["R001", "09:59", false], ["R001", "10:00", true],
    ["R001", "22:59", true], ["R001", "23:00", false],
    ["R010", "17:59", false], ["R010", "18:00", true],
    ["R010", "00:00", true], ["R010", "01:59", true], ["R010", "02:00", false],
  ] as const)("%s at %s is open=%s", async (id, time, open) => {
    const svc = mk({ now: () => Date.parse(`2026-12-21T${time}:00+05:30`) });
    const restaurant = svc.store.restaurants.get(id)!;
    const u = await svc.createUser({ diet: "nonveg", city: restaurant.city });
    expect((await svc.getMenu(u.id, id)).open).toBe(open);
    const dish = svc.store.dishesByRestaurant.get(id)![0];
    expect(await code(() => svc.addToCart(u.id, dish.id))).toBe(open ? "OK" : "RESTAURANT_CLOSED");
  });

  it("rejects placement if the restaurant closes after preview", async () => {
    let now = Date.parse("2026-12-21T22:59:00+05:30");
    const svc = mk({ now: () => now });
    const u = await svc.createUser({ diet: "veg", city: "Bengaluru" });
    await svc.addToCart(u.id, "D0001");
    const p = await svc.previewOrder(u.id);
    now += 60_000;
    expect(await code(() => svc.placeOrder(u.id, p.confirmation_id))).toBe("RESTAURANT_CLOSED");
  });
});

describe("confirmation flow", () => {
  const setup = async (budget = 500) => {
    let t = Date.parse("2026-12-21T12:00:00Z");
    const svc = mk({ now: () => t });
    const u = await svc.createUser({ diet: "veg", city: "Bengaluru", budget });
    await svc.addToCart(u.id, "D0001");
    return { svc, u, advance: (ms: number) => (t += ms) };
  };

  it("place_order fails without, with unknown, or with another user's confirmation id", async () => {
    const { svc, u } = await setup();
    expect(await code(() => svc.placeOrder(u.id, undefined))).toBe("CONFIRMATION_REQUIRED");
    expect(await code(() => svc.placeOrder(u.id, "cnf_made_up"))).toBe("CONFIRMATION_INVALID");
    const other = await svc.createUser({ diet: "veg", city: "Bengaluru" });
    await svc.addToCart(other.id, "D0001");
    const theirs = (await svc.previewOrder(other.id)).confirmation_id;
    expect(await code(() => svc.placeOrder(u.id, theirs))).toBe("CONFIRMATION_INVALID");
  });

  it("happy path, then the id can't be reused", async () => {
    const { svc, u } = await setup();
    const p = await svc.previewOrder(u.id);
    const order = await svc.placeOrder(u.id, p.confirmation_id);
    expect(order.status).toBe("PLACED");
    expect(await code(() => svc.placeOrder(u.id, p.confirmation_id))).toBe("CONFIRMATION_USED");
  });

  it("expires after 5 minutes", async () => {
    const { svc, u, advance } = await setup();
    const p = await svc.previewOrder(u.id);
    advance(5 * 60 * 1000);
    expect(await code(() => svc.placeOrder(u.id, p.confirmation_id))).toBe("CONFIRMATION_EXPIRED");
  });

  it("is invalidated when the cart changes after preview", async () => {
    const { svc, u } = await setup();
    const p = await svc.previewOrder(u.id);
    await svc.updateCartItem(u.id, "D0001", 2);
    expect(await code(() => svc.placeOrder(u.id, p.confirmation_id))).toBe("CART_CHANGED");
  });

  it("accepts an order exactly at budget", async () => {
    const { svc, u } = await setup(343);
    expect((await svc.placeOrder(u.id, (await svc.previewOrder(u.id)).confirmation_id)).total).toBe(343);
  });

  it.each([
    { address: { line: "New destination" } },
    { address: { lat: 12.5 } },
    { address: { lng: 77.5 } },
    { budget: 400 },
    { allergens: ["peanut"] },
  ])("requires a fresh preview after profile change %j", async (patch) => {
    const { svc, u } = await setup();
    const p = await svc.previewOrder(u.id);
    await svc.updateProfile(u.id, patch);
    expect(await code(() => svc.placeOrder(u.id, p.confirmation_id, true))).toBe("CART_CHANGED");
    expect((await svc.placeOrder(u.id, (await svc.previewOrder(u.id)).confirmation_id)).status).toBe("PLACED");
  });

  it("enforces a newly reduced budget at placement", async () => {
    const { svc, u } = await setup();
    const p = await svc.previewOrder(u.id);
    await svc.updateProfile(u.id, { budget: 300 });
    expect(await code(() => svc.placeOrder(u.id, p.confirmation_id, true))).toBe("CART_CHANGED");
    const fresh = await svc.previewOrder(u.id);
    expect(await code(() => svc.placeOrder(u.id, fresh.confirmation_id, true))).toBe("BUDGET_EXCEEDED");
  });

  it("asks again above ₹2,000", async () => {
    const { svc, u } = await setup(5000);
    await svc.updateCartItem(u.id, "D0001", 6); // 6 x 343 = 2058
    const p = await svc.previewOrder(u.id);
    expect(p.requires_high_value_ack).toBe(true);
    expect(await code(() => svc.placeOrder(u.id, p.confirmation_id))).toBe("HIGH_VALUE_ACK_REQUIRED");
    expect((await svc.placeOrder(u.id, p.confirmation_id, true)).total).toBe(2058);
  });

  it("rejects above-budget orders even with acknowledgement", async () => {
    const { svc, u } = await setup(300); // 343 > 300
    const p = await svc.previewOrder(u.id);
    expect(p.warnings.join(" ")).toMatch(/budget/);
    expect(p.requires_high_value_ack).toBe(false);
    for (const ack of [false, true]) {
      expect(await code(() => svc.placeOrder(u.id, p.confirmation_id, ack))).toBe("BUDGET_EXCEEDED");
    }
    expect(await svc.listOrders(u.id)).toHaveLength(0);
    expect((await svc.viewCart(u.id)).total).toBe(343);
  });
});

describe("order lifecycle", () => {
  it("walks PLACED → DELIVERED from elapsed time and only cancels early", async () => {
    const start = Date.parse("2026-12-21T12:00:00Z");
    let t = start;
    const svc = mk({ now: () => t, statusOffsetsSec: [0, 10, 20, 30, 40] });
    const u = await svc.createUser({ diet: "veg", city: "Bengaluru" });
    await svc.addToCart(u.id, "D0001");
    const o = await svc.placeOrder(u.id, (await svc.previewOrder(u.id)).confirmation_id);
    const seen: string[] = [];
    for (const s of [0, 10, 20, 30, 40]) seen.push(((t = start + s * 1000), (await svc.trackOrder(u.id, o.order_id)).status));
    expect(seen).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    const code2 = await (async () => {
      try {
        await svc.cancelOrder(u.id, o.order_id);
      } catch (e: any) {
        return e.code;
      }
    })();
    expect(code2).toBe("CANNOT_CANCEL");
  });

  it("users can't see each other's orders", async () => {
    const svc = mk();
    const a = await svc.createUser({ diet: "veg", city: "Bengaluru" });
    const b = await svc.createUser({ diet: "veg", city: "Bengaluru" });
    await svc.addToCart(a.id, "D0001");
    const o = await svc.placeOrder(a.id, (await svc.previewOrder(a.id)).confirmation_id);
    expect(await code(() => svc.trackOrder(b.id, o.order_id))).toBe("NOT_FOUND");
  });
});
