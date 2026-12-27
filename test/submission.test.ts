import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/http/app.js";
import { isKnownAllergen, judgeDish, parseAllergens, resolveAllergen } from "../src/domain/rules.js";
import { Store } from "../src/domain/store.js";
import { TwiggyService } from "../src/domain/service.js";
import { allergyStatement, normalisePreferences, statedCap } from "../src/genie/discovery.js";
import { providerConfig } from "../src/genie/config.js";
import { ProviderUnavailable, type Planner } from "../src/genie/planner.js";
import { sessionSecret } from "../src/genie/sessionSecret.js";

process.env.GENIE_PLANNER = "hybrid";
process.env.DISABLE_RATE_LIMIT = "true";
const store = Store.fromDataset();
let server: Server, base: string;
/** Set to script what the model answers; unset means no model is available. */
let model: Planner | undefined;
let asked = 0;
beforeAll(async () => {
  const svc = new TwiggyService(store, { now: () => Date.parse("2026-12-21T12:00:00Z") });
  server = createApp(svc, async input => {
    asked++;
    if (!model) throw new ProviderUnavailable("no LLM in this test");
    return model(input);
  }).listen(0, "127.0.0.1");
  await new Promise<void>(r => server.once("listening", r));
  base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});
afterAll(() => server.close());

const profile = { city: "Bengaluru", diet: "nonveg", allergens: [] as string[], budget: 1000 };
async function api(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(token && { authorization: "Bearer " + token }) },
    ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: res.status, body: await res.json() };
}
const mint = async (p: object = {}) => (await api("POST", "/api/eval/token", undefined, { ...profile, ...p })).body.token as string;

describe("allergens", () => {
  it.each([
    ["dairy products", ["dairy"]], ["lactose intolerant", ["dairy"]], ["cheese", ["dairy"]], ["Ghee", ["dairy"]],
    ["walnuts", ["tree_nut"]], ["Tree Nuts", ["tree_nut"]], ["peanut allergy", ["peanut"]], ["peanut butter", ["peanut"]],
    ["soybean", ["soy"]], ["crustaceans", ["shellfish"]], ["seafood", ["shellfish", "fish"]], ["nuts", ["peanut", "tree_nut"]],
    ["none", []], ["", []], ["sesame", null], ["eggplant", null],
  ])("resolves %j", (phrase, expected) => expect(resolveAllergen(phrase)).toEqual(expected));

  it("keeps every dataset allergen unchanged", () => {
    for (const a of new Set([...store.dishes.values()].flatMap(d => d.allergens))) {
      expect(isKnownAllergen(a)).toBe(true);
      expect(parseAllergens([a])).toEqual([a]);
    }
  });

  it("splits lists and rejects what it cannot check", () => {
    expect(parseAllergens(["milk and eggs", "prawns/crab"])).toEqual(["dairy", "egg", "shellfish"]);
    expect(() => parseAllergens(["peanut", "sesame"])).toThrow(/can't check dishes for “sesame”/);
  });

  it("blocks fish dishes, which the dataset leaves untagged", () => {
    const fish = [...store.dishes.values()].find(d => d.name.startsWith("Fish Fry"))!;
    expect(judgeDish({ diet: "nonveg", allergens: ["fish"] }, fish).reasons[0].code).toBe("ALLERGEN_CONFLICT");
    expect(judgeDish({ diet: "nonveg", allergens: ["shellfish"] }, fish).allowed).toBe(true);
  });

  it("enforces an allergen given as a food, end to end", async () => {
    const token = await mint({ allergens: ["cheese"] });
    const dairy = [...store.dishes.values()].find(d => d.allergens.includes("dairy") &&
      store.restaurants.get(d.restaurant_id)!.city === "Bengaluru" && store.restaurants.get(d.restaurant_id)!.open_hours.startsWith("10") && store.restaurants.get(d.restaurant_id)!.is_open)!;
    const res = await api("POST", "/api/cart/items", token, { dish_id: dairy.id });
    expect(res.body.error.code).toBe("ALLERGEN_CONFLICT");
  });

  it("returns 400 instead of storing an allergen it cannot enforce", async () => {
    const res = await api("POST", "/api/eval/token", undefined, { ...profile, allergens: ["sesame"] });
    expect(res.status).toBe(400);
    expect(res.body.error.unsupported_allergen).toBe("sesame");
  });

  it("keeps saved allergens when another profile field changes", async () => {
    const token = await mint({ allergens: ["peanut"] });
    expect((await api("PATCH", "/api/me", token, { budget: 300 })).body).toMatchObject({ budget: 300, allergens: ["peanut"] });
    expect((await api("GET", "/api/me", token)).body.allergens).toEqual(["peanut"]);
    expect((await api("PATCH", "/api/me", token, { allergens: [] })).body.allergens).toEqual([]);
  });

  it("reads allergy statements without mistaking the food request for an allergy", () => {
    expect(allergyStatement("I'm allergic to cheese and walnuts")).toEqual({ known: ["dairy", "tree_nut"], unknown: [] });
    expect(allergyStatement("allergic to peanuts, find paneer tikka")).toEqual({ known: ["peanut"], unknown: [] });
    expect(allergyStatement("I have a prawn allergy")).toEqual({ known: ["shellfish"], unknown: [] });
    expect(allergyStatement("I'm allergic to sesame, find a dosa").unknown).toEqual(["sesame"]);
    expect(allergyStatement("chinese food, I am allergic to soy")).toEqual({ known: ["soy"], unknown: [] });
  });
});

describe("REST API", () => {
  it("answers bad input with 400", async () => {
    const token = await mint();
    for (const q of ["max_price=abc", "max_price=", "query=a&query=b", "min_rating=9", "veg_only=maybe"])
      expect((await api("GET", "/api/restaurants?" + q, token)).status, q).toBe(400);
    expect((await api("GET", "/api/restaurants?max_price=300&veg_only=true", token)).status).toBe(200);
    for (const path of ["/mcp", "/api/eval/token"])
      expect((await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: "{bad" })).status).toBe(400);
  });

  it("orders through REST under the same confirmation rules", async () => {
    const token = await mint(), other = await mint();
    expect((await api("POST", "/api/cart/items", undefined, { dish_id: "D0001" })).status).toBe(401);
    expect((await api("POST", "/api/cart/items", token, { dish_id: "D0001" })).body.items).toHaveLength(1);
    expect((await api("PATCH", "/api/cart/items/D0001", token, { quantity: 2 })).body.items[0].quantity).toBe(2);
    expect((await api("POST", "/api/orders", token, {})).body.error.code).toBe("CONFIRMATION_REQUIRED");
    const { confirmation_id } = (await api("POST", "/api/orders/preview", token)).body;
    expect((await api("POST", "/api/orders", other, { confirmation_id })).body.error.code).toBe("CONFIRMATION_INVALID");
    const order = (await api("POST", "/api/orders", token, { confirmation_id })).body;
    expect(order.status).toBe("PLACED");
    expect((await api("POST", `/api/orders/${order.order_id}/cancel`, other)).status).toBe(404);
    expect((await api("POST", `/api/orders/${order.order_id}/cancel`, token)).body.status).toBe("CANCELLED");
    await api("POST", "/api/cart/items", token, { dish_id: "D0001" });
    expect((await api("DELETE", "/api/cart", token)).body.items).toEqual([]);
  });
});

it("requires a real session secret in production", () => {
  expect(() => sessionSecret({ NODE_ENV: "production" })).toThrow(/GENIE_SESSION_SECRET/);
  expect(() => sessionSecret({ NODE_ENV: "production", GENIE_SESSION_SECRET: "short" })).toThrow(/32/);
  expect(sessionSecret({ NODE_ENV: "production", GENIE_SESSION_SECRET: "x".repeat(32) })).toBe("x".repeat(32));
  expect(sessionSecret({})).toContain("dev-only");
});

describe("Genie chat", () => {
  async function chat(p: object = {}) {
    const res = await fetch(base + "/api/genie/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...profile, ...p }) });
    const cookie = res.headers.get("set-cookie")!.split(";")[0];
    return async (text: string) => (await fetch(base + "/api/genie/turn", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ text }) })).json();
  }
  const reply = (s: { history: { text: string }[] }) => s.history.at(-1)!.text;

  it("removes dishes from the cart", async () => {
    const say = await chat({ budget: 3000 });
    await say("masala dosa"); await say("open the first one");
    let s = await say("add 3 x #1");
    const name = s.cart.items[0].name;
    s = await say("remove one");
    expect(s.cart.items[0].quantity).toBe(3); // no dish named: nothing is guessed
    s = await say("remove 1 dosa from my cart");
    expect(s.cart.items[0].quantity).toBe(2);
    s = await say("remove the pizza");
    expect(reply(s)).toContain("isn’t in your cart");
    s = await say("remove it");
    expect(s.cart.items).toEqual([]);
    expect(reply(s)).toContain(name);
  });

  it("asks which dish when the cart has several, then removes the one named", async () => {
    const say = await chat({ budget: 5000 });
    await say("dosa"); await say("open the first one");
    await say("add the first one");
    let s = await say("add the last one");
    expect(s.cart.items).toHaveLength(2);
    const [gone, kept] = s.cart.items;
    s = await say("remove it");
    expect(reply(s)).toContain("Which dish should I remove");
    expect(s.cart.items).toHaveLength(2);
    s = await say(gone.name);
    expect(s.cart.items.map((i: { dish_id: string }) => i.dish_id)).toEqual([kept.dish_id]);
    s = await say("add the first one");
    await say("remove it");
    s = await say("#2");
    expect(s.cart.items).toHaveLength(1);
    s = await say("remove everything");
    expect(s.cart.items).toEqual([]);
  });

  it("invalidates a pending approval when a dish is removed", async () => {
    const say = await chat();
    await say("masala dosa"); await say("open the first one"); await say("add the first one");
    expect((await say("checkout")).approval).toBeTruthy();
    expect((await say("remove it")).approval).toBeUndefined();
    expect((await say("yes")).order).toBeUndefined();
  });

  it("ignores a leading “ok” in a request", async () => {
    const say = await chat({ city: "Pune", diet: "veg", budget: 5000 });
    const s = await say("ok get me 12 of any veg rice dish");
    expect(reply(s)).not.toMatch(/“ok/);
    expect(s.restaurants.length).toBeGreaterThan(0);
    expect(s.portions).toBe(12);
  });

  it("says so when it cannot check an allergy, and proposes the ones it can", async () => {
    const say = await chat();
    let s = await say("I'm allergic to sesame, find a dosa");
    expect(reply(s)).toContain("can’t check dishes for sesame");
    expect(s.restaurants).toBeUndefined();
    s = await say("I'm allergic to cheese");
    expect(s.proposed.allergens).toEqual(["dairy"]);
  });

  it("gives specific replies for cart, swap, checkout and tracking", async () => {
    const say = await chat({ budget: 1500 });
    await say("masala dosa"); await say("open the first one");
    let s = await say("add the first one");
    const first = s.cart.items[0].name;
    expect(reply(s)).toContain(`1 × ${first}`);
    expect(reply(await say("show my cart"))).toContain(`₹${s.cart.total}`);
    s = await say("can you swap that for something milder");
    expect(reply(s)).toContain(first);
    expect(reply(s)).toContain(s.cart.items[0].name);
    s = await say("make it two");
    s = await say("actually just one");
    expect(s.cart.items[0].quantity).toBe(1);
    s = await say("checkout");
    expect(reply(s)).toMatch(/Here’s your order from .+ total ₹\d+, arriving in about \d+ minutes at .+ Say “yes”/);
    await say("yes");
    expect(reply(await say("any update on my food?"))).toMatch(/Your order from .+ is placed/);
  });

  it("explains that nothing is listed when a number has nothing to point at", async () => {
    const say = await chat();
    for (const text of ["open the first one", "add #2"]) expect(reply(await say(text))).toContain("nothing listed");
  });

  it("asks the model only when a request has words the catalogue doesn't know", async () => {
    const say = await chat({ diet: "veg" });
    asked = 0;
    await say("masala dosa under 400");
    expect(asked).toBe(0);
    model = async () => ({ action: "search", spice: "mild", avoid: ["cheese"], max_minutes: 40 });
    try {
      const s = await say("my throat hurts, whatever food soothes it");
      expect(asked).toBe(1);
      const dishes = s.restaurants.flatMap((r: { matches: object[] }) => r.matches);
      expect(dishes.length).toBeGreaterThan(0);
      for (const d of dishes) {
        expect(d.spice_level).toBeLessThanOrEqual(2);
        expect(d.eta_minutes).toBeLessThanOrEqual(40);
        expect(d.allergens).not.toContain("dairy");
        expect(d.veg_type).toBe("veg");
      }
    } finally { model = undefined; }
  });

  it("does not let the model loosen a limit the user stated", async () => {
    const say = await chat({ allergens: ["peanut"] });
    model = async () => ({ action: "search", max_price: 5000, max_minutes: 180, avoid: [] });
    try {
      const s = await say("street bites pronto under 200 in 40 minutes");
      expect(asked).toBeGreaterThan(0);
      expect(s.filters).toMatchObject({ cap: 200, minutes: 40, allergens: ["peanut"] });
    } finally { model = undefined; }
  });

  it("searches when limits are stated even if the model wants to ask", async () => {
    const say = await chat();
    model = async () => ({ action: "clarify", question: "dish" });
    try { expect((await say("whatever for a person who can't handle chillies")).filters.maxSpice).toBe(2); }
    finally { model = undefined; }
  });

  it("admits it did not understand a sentence instead of searching for its words", async () => {
    const say = await chat();
    const s = await say("order whichever thingy grandma adored during monsoon holidays");
    expect(reply(s)).not.toContain("couldn’t find");
    expect(reply(s)).toContain("?");
  });
});

it("never adds a dish the user did not name", async () => {
  const post = async (path: string, body: object, cookie = "") => fetch(base + "/api/genie/" + path, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
  const cookie = (await post("session", { ...profile, city: "Delhi", diet: "veg" })).headers.get("set-cookie")!.split(";")[0];
  const s = await (await post("turn", { text: "chole bhature chahiye yaar jaldi" }, cookie)).json();
  expect(s.cart?.items ?? []).toEqual([]);
  const names = s.restaurants.flatMap((r: { matches: { name: string }[] }) => r.matches.map(d => d.name));
  expect(names.length).toBeGreaterThan(0);
  for (const n of names) expect(n).toContain("Chole Bhature");
});

it("treats “stay away from gluten” as an exclusion", async () => {
  const post = async (path: string, body: object, cookie = "") => fetch(base + "/api/genie/" + path, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
  const cookie = (await post("session", profile)).headers.get("set-cookie")!.split(";")[0];
  const s = await (await post("turn", { text: "a healthy bowl, I must stay away from gluten" }, cookie)).json();
  expect(s.filters.allergens).toContain("gluten");
  for (const r of s.restaurants) for (const d of r.matches) expect(d.allergens).not.toContain("gluten");
});

it("reads spoken budgets and exclusions", () => {
  for (const [text, cap] of [["got 250 rupees on me", 250], ["no more than 200", 200], ["350 rs max", 350], ["under ₹1,200", 1200], ["above ₹500", undefined], ["ready in 25 min max", undefined]] as const)
    expect(statedCap(text), text).toBe(cap);
  expect(normalisePreferences("I can't handle chillies").trim()).toBe("mild");
  expect(normalisePreferences("I can't eat nuts").trim()).toBe("without nuts");
});

it("asks the fast provider first when OpenRouter is only the shared free route", () => {
  const env = { OPENROUTER_API_KEY: "test-only", GROQ_API_KEY: "groq-test" };
  expect(providerConfig({ ...env, OPENROUTER_MODEL: "openrouter/free" }).first).toBe("groq");
  expect(providerConfig({ ...env, OPENROUTER_MODEL: "vendor/model" }).first).toBe("openrouter");
  expect(providerConfig({ ...env, OPENROUTER_MODEL: "vendor/model", LLM_PRIMARY: "groq" }).first).toBe("groq");
  expect(() => providerConfig({ ...env, LLM_PRIMARY: "other" })).toThrow(/LLM_PRIMARY/);
});
