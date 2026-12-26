import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/http/app.js";
import { Store } from "../src/domain/store.js";
import { TwiggyService } from "../src/domain/service.js";

const load = (name: string) => JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url), "utf8"));
const restaurants = load("restaurants") as any[];
const dishes = load("dishes") as any[];
const intents = load("intents") as any[];
const store = Store.fromDataset();
const mk = () => new TwiggyService(Store.fromDataset(), { now: () => Date.parse("2026-12-21T12:00:00Z") });
const code = async (fn: () => Promise<unknown>) => {
  try { await fn(); return "OK"; } catch (e: any) { return e.code; }
};

describe("dataset integrity (source of truth)", () => {
  it("has the recorded totals: 120 restaurants, 3000 dishes, 40 intents", () => {
    expect(restaurants).toHaveLength(120);
    expect(dishes).toHaveLength(3000);
    expect(intents).toHaveLength(40);
    expect(store.restaurants.size).toBe(120);
    expect(store.dishes.size).toBe(3000);
  });

  it("has 20 restaurants in each of the 6 cities and 25 dishes per restaurant", () => {
    const byCity = new Map<string, number>();
    for (const r of restaurants) byCity.set(r.city, (byCity.get(r.city) ?? 0) + 1);
    expect([...byCity.keys()].sort()).toEqual(["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Mumbai", "Pune"]);
    for (const n of byCity.values()) expect(n).toBe(20);
    for (const r of restaurants)
      expect(store.dishesByRestaurant.get(r.id)).toHaveLength(25);
  });

  it("has unique IDs, no orphan dishes, no missing required fields", () => {
    expect(new Set(restaurants.map(r => r.id)).size).toBe(120);
    expect(new Set(dishes.map(d => d.id)).size).toBe(3000);
    const ids = new Set(restaurants.map(r => r.id));
    for (const d of dishes) expect(ids.has(d.restaurant_id)).toBe(true);
    for (const r of restaurants)
      for (const k of ["id", "name", "city", "cuisine", "description", "rating", "open_hours"])
        expect(r[k], `${r.id}.${k}`).not.toBeUndefined();
    for (const d of dishes) {
      for (const k of ["id", "restaurant_id", "name", "veg_type", "price", "rating", "prep_minutes"])
        expect(d[k], `${d.id}.${k}`).not.toBeUndefined();
      expect(d.price).toBeGreaterThan(0);
      expect(["veg", "egg", "nonveg"]).toContain(d.veg_type);
    }
  });

  it("contains no image fields (imagery must be generic cuisine imagery)", () => {
    for (const rec of [...restaurants, ...dishes])
      expect(Object.keys(rec).some(k => /image|photo|url/i.test(k))).toBe(false);
  });
});

describe("city and cuisine control search results", () => {
  it("returns only restaurants from the profile city", async () => {
    const svc = mk();
    const u = await svc.createUser({ diet: "nonveg", allergens: [], city: "Delhi", budget: 5000 });
    const res = await svc.searchRestaurants(u.id, { limit: 25 });
    expect(res.city).toBe("Delhi");
    expect(res.restaurants.length).toBeGreaterThan(0);
    for (const r of res.restaurants)
      expect(store.restaurants.get(r.restaurant_id)!.city).toBe("Delhi");
  });

  it("cuisine filter changes results to only that cuisine", async () => {
    const svc = mk();
    const u = await svc.createUser({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 5000 });
    const all = await svc.searchRestaurants(u.id, { limit: 25 });
    const biryani = await svc.searchRestaurants(u.id, { cuisine: "Biryani", limit: 25 });
    for (const r of biryani.restaurants) expect(r.cuisine).toBe("Biryani");
    expect(biryani.restaurants.length).toBeLessThanOrEqual(all.restaurants.length);
  });

  it("returns an empty result (not fabricated rows) for a no-match query", async () => {
    const svc = mk();
    const u = await svc.createUser({ diet: "veg", allergens: [], city: "Pune", budget: 5000 });
    const res = await svc.searchRestaurants(u.id, { query: "zzzznope", limit: 25 });
    expect(res.restaurants).toEqual([]);
  });
});

describe("menu, cart and totals use backend-confirmed dataset values", () => {
  it("menu prices and diet/allergen flags match the dataset records", async () => {
    const svc = mk();
    const u = await svc.createUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 5000 });
    const menu = await svc.getMenu(u.id, "R001");
    expect(menu.restaurant_id).toBe("R001");
    for (const d of menu.dishes) {
      const src = store.dishes.get(d.dish_id)!;
      expect(src.restaurant_id).toBe("R001");
      expect(d.name).toBe(src.name);
      expect(d.price).toBe(src.price);
      expect(d.veg_type).toBe(src.veg_type);
      expect(d.allergens).toEqual(src.allergens);
      if (d.allowed) {
        expect(d.veg_type).toBe("veg");
        expect(d.allergens).not.toContain("peanut");
      }
    }
  });

  it("rejects adding a dish from a second restaurant (CART_RESTAURANT_MISMATCH)", async () => {
    const svc = mk();
    const u = await svc.createUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 5000 });
    await svc.addToCart(u.id, "D0001"); // R001
    const other = store.dishesByRestaurant.get("R007")!.find(d => d.veg_type === "veg")!;
    expect(await code(() => svc.addToCart(u.id, other.id))).toBe("CART_RESTAURANT_MISMATCH");
    const cart = await svc.viewCart(u.id);
    expect(cart.restaurant?.restaurant_id).toBe("R001");
    expect(cart.items).toHaveLength(1);
  });

  it("quantity updates flow into backend cart totals", async () => {
    const svc = mk();
    const u = await svc.createUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 5000 });
    const price = store.dishes.get("D0001")!.price;
    await svc.addToCart(u.id, "D0001", 2);
    let cart = await svc.viewCart(u.id);
    expect(cart.items[0]).toMatchObject({ dish_id: "D0001", quantity: 2, unit_price: price, line_total: price * 2 });
    expect(cart.subtotal).toBe(price * 2);
    expect(cart.total).toBe(cart.subtotal + cart.delivery_fee);
    await svc.updateCartItem(u.id, "D0001", 3);
    cart = await svc.viewCart(u.id);
    expect(cart.subtotal).toBe(price * 3);
  });
});

describe("public catalogue endpoint (landing page)", () => {
  let server: Server, base: string;
  beforeAll(async () => {
    const svc = new TwiggyService(Store.fromDataset(), { now: () => Date.parse("2026-12-21T07:30:00Z") });
    server = createApp(svc, async () => ({ action: "cart" } as never)).listen(0, "127.0.0.1");
    await new Promise<void>(r => server.once("listening", r));
    base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  });
  afterAll(() => server.close());

  it("defaults to Bengaluru and only returns Bengaluru restaurants", async () => {
    const res = await fetch(base + "/api/genie/catalogue");
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.city).toBe("Bengaluru");
    expect(body.restaurants.length).toBeGreaterThan(0);
    expect(body.restaurants.length).toBeLessThanOrEqual(8);
    for (const r of body.restaurants) {
      expect(r.city).toBe("Bengaluru");
      expect(typeof r.rating).toBe("number");
      expect(r.min_price).toBeGreaterThan(0);
      expect(store.restaurants.get(r.restaurant_id)!.name).toBe(r.name);
    }
  });

  it("selected city controls the catalogue (Chennai) and unknown city is rejected", async () => {
    const res = await fetch(base + "/api/genie/catalogue?city=Chennai");
    const body = await res.json() as any;
    expect(body.city).toBe("Chennai");
    for (const r of body.restaurants) expect(r.city).toBe("Chennai");
    const bad = await fetch(base + "/api/genie/catalogue?city=Paris");
    expect(bad.status).toBe(400);
  });
});
