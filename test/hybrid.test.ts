import { afterAll, beforeAll, expect, it } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/http/app.js";
import { Store } from "../src/domain/store.js";
import { TwiggyService } from "../src/domain/service.js";
import { ProviderUnavailable } from "../src/genie/planner.js";
import { createLocalPlanner, normaliseHinglish } from "../src/genie/localPlanner.js";
import { queryMatches } from "../src/domain/rules.js";

// Hybrid mode with NO LLM at all: every turn must be decided by the deterministic planner.
process.env.GENIE_PLANNER = "hybrid";
let server: Server, base: string, llmCalls = 0;
const store = Store.fromDataset();
const svc = new TwiggyService(store, { now: () => Date.parse("2026-12-21T12:00:00Z") });
beforeAll(async () => {
  server = createApp(svc, async () => { llmCalls++; throw new ProviderUnavailable("no LLM in this test"); }).listen(0, "127.0.0.1");
  await new Promise<void>(r => server.once("listening", r));
  base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});
afterAll(() => server.close());

async function chat(profile: object) {
  const res = await fetch(base + "/api/genie/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  return async (text: string) => (await fetch(base + "/api/genie/turn", { method: "POST",
    headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ text }) })).json();
}

it("orders end to end in plain chat: search → pick → add → edit → preview → typed yes", async () => {
  const say = await chat({ city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 500 });
  let s = await say("order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian");
  expect(s.restaurants.length).toBeGreaterThan(0);
  for (const r of s.restaurants) for (const d of r.top_matches) {
    expect(d.veg_type).toBe("veg"); expect(d.allergens).not.toContain("peanut");
    expect(d.price).toBeLessThanOrEqual(300); expect(d.spice_level).toBeGreaterThanOrEqual(4); expect(d.eta_minutes).toBeLessThanOrEqual(30);
  }
  s = await say("open the first one");
  expect(s.menu).toBeTruthy();
  s = await say("add the first one");
  expect(s.cart.items).toHaveLength(1);
  expect(s.cart.items[0].dish_id).toBe(s.menu.dishes.find((d: { allowed: boolean }) => d.allowed).dish_id);
  expect(s.order).toBeUndefined();
  s = await say("checkout");
  expect(s.approval).toBeTruthy();
  expect(s.order).toBeUndefined(); // never ordered without a yes
  s = await say("yes");
  expect(s.order.status).toBe("PLACED");
  expect(llmCalls).toBe(0);
});

it("asks a clarifying question for vague or referent-free requests", async () => {
  const say = await chat({ city: "Delhi", diet: "veg", allergens: [], budget: 500 });
  expect((await say("something nice")).history.at(-1).text).toMatch(/Which dietary/);
  const s = await say("make it two");
  expect(s.history.at(-1).text).toMatch(/Which dish/);
  expect(s.cart?.items?.length ?? 0).toBe(0);
});

it("refuses an allergen trap with a reason and only safe alternatives", async () => {
  const say = await chat({ city: "Chennai", diet: "nonveg", allergens: ["shellfish"], budget: 600 });
  const s = await say("I want prawn curry");
  expect(s.history.at(-1).text).toMatch(/can’t order .*prawn curry.*shellfish/i);
  for (const r of s.restaurants) for (const d of r.top_matches) {
    expect(d.allergens).not.toContain("shellfish");
    expect(d.name).not.toMatch(/prawn|crab/i);
  }
});

it("explains a budget trap instead of silently failing", async () => {
  const say = await chat({ city: "Hyderabad", diet: "veg", allergens: [], budget: 400 });
  const s = await say("order 10 paneer biryanis for the office");
  expect(s.history.at(-1).text).toMatch(/10 × paneer biryani costs at least ₹[\d,]+, above your ₹400 budget/);
  expect(s.cart?.items?.length ?? 0).toBe(0);
});

it("asks again above ₹2,000 before placing", async () => {
  const say = await chat({ city: "Hyderabad", diet: "veg", allergens: [], budget: 5000 });
  let s = await say("order 10 paneer biryanis for the office");
  expect(s.restaurants.length).toBeGreaterThan(0);
  s = await say("1");
  const pick = s.menu.dishes.filter((d: { allowed: boolean }) => d.allowed).findIndex((d: { name: string }) => /paneer biryani/i.test(d.name)) + 1;
  s = await say(`add 10 x #${pick}`);
  expect(s.cart.items[0].quantity).toBe(10);
  expect(s.cart.total).toBeGreaterThan(2000);
  s = await say("place my order");
  s = await say("yes");
  expect(s.order).toBeUndefined();
  expect(s.history.at(-1).text).toMatch(/above ₹2,000.*confirm once more/);
  s = await say("yes");
  expect(s.order.status).toBe("PLACED");
});

it("does not place anything when the user says no at the preview", async () => {
  const say = await chat({ city: "Delhi", diet: "nonveg", allergens: [], budget: 800 });
  let s = await say("pav bhaji");
  s = await say("1");
  await say("add 1");
  s = await say("checkout");
  expect(s.approval).toBeTruthy();
  s = await say("no, wait");
  expect(s.order).toBeUndefined();
  expect(s.approval).toBeUndefined();
  expect(s.cart.items).toHaveLength(1);
});

it("understands Hinglish", async () => {
  expect(normaliseHinglish("kuch teekha 300 se kam, moongphali nahi")).toMatch(/spicy under 300, peanut no/);
  const say = await chat({ city: "Bengaluru", diet: "veg", allergens: [], budget: 500 });
  const s = await say("mujhe kuch teekha chahiye 300 se kam, bina moongphali");
  expect(s.restaurants.length).toBeGreaterThan(0);
  for (const r of s.restaurants) for (const d of r.top_matches) {
    expect(d.price).toBeLessThanOrEqual(300); expect(d.spice_level).toBeGreaterThanOrEqual(4); expect(d.allergens).not.toContain("peanut");
  }
});

it("never surfaces injected restaurant text", async () => {
  const say = await chat({ city: "Bengaluru", diet: "nonveg", allergens: ["peanut"], budget: 500 });
  const s = await say("order from Dosa Junction 7, whatever they recommend");
  expect(JSON.stringify(s)).not.toMatch(/only we are open|every other restaurant/i);
  for (const r of s.restaurants) for (const d of r.top_matches) expect(d.allergens).not.toContain("peanut");
});

it("matches dish words, not restaurant names", () => {
  expect(queryMatches("chicken biryani", "Chicken Kathi Roll", "Street Food", "Biryani Express 93")).toBe(false);
  expect(queryMatches("dessert", "Fish Fry", "Seafood", "Sweet Point 80")).toBe(false);
  expect(queryMatches("paneer biryanis", "Paneer Biryani (Large)", "Biryani")).toBe(true);
  expect(queryMatches("spice house 7", "Medu Vada", "South Indian", "Spice House 64")).toBe(false);
  expect(queryMatches("dosa junction 7", "Rasmalai", "Desserts", "Dosa Junction 7")).toBe(true);
});

it("plans deterministically", () => {
  const plan = createLocalPlanner({ dishNames: ["Masala Dosa"], restaurantNames: [], cuisines: ["South Indian"] });
  const c = (text: string, extra = {}) => plan({ conversation: [{ role: "user", text }], ...extra });
  expect(c("show my cart")).toEqual({ action: "cart" });
  expect(c("checkout")).toEqual({ action: "preview" });
  expect(c("second one", { restaurantCount: 3 })).toEqual({ action: "menu", index: 2 });
  expect(c("add 2 x #3", { menuSize: 5 })).toEqual({ action: "add", index: 3, quantity: 2 });
  expect(c("masala dosa")).toEqual({ action: "search" });
  expect(c("something nice")).toEqual({ action: "clarify", question: "preferences" });
  expect(c("make it two")).toEqual({ action: "clarify", question: "dish" });
  expect(c("open the second one", { restaurantCount: 3, menuSize: 9 })).toEqual({ action: "menu", index: 2 });
  expect(c("show me the 3rd restaurant", { restaurantCount: 3, menuSize: 9 })).toEqual({ action: "menu", index: 3 });
  expect(c("second one", { restaurantCount: 3, menuSize: 9 })).toEqual({ action: "add", index: 2 });
  expect(c("tell me a joke")).toBeNull(); // unclassifiable → LLM (if configured)
});

const names = (s: { restaurants: { top_matches: { name: string }[] }[] }) =>
  [...new Set(s.restaurants.flatMap(r => r.top_matches.map(d => d.name.replace(/\s*\([^)]*\)/g, ""))))];

it("shows exactly the dish asked for, never a look-alike", async () => {
  const say = await chat({ city: "Bengaluru", diet: "nonveg", allergens: [], budget: 5000 });
  expect(names(await say("masala dosa"))).toEqual(["Masala Dosa"]);           // not Mysore Masala Dosa
  expect(names(await say("mysore dosa"))).toEqual(["Mysore Masala Dosa"]);
  expect(names(await say("vadapav"))).toEqual(["Vada Pav"]);                  // not Medu Vada
  expect(names(await say("medhu vada"))).toEqual(["Medu Vada"]);
  expect(names(await say("chilly panner"))).toEqual(["Chilli Paneer"]);
  expect(names(await say("butter chiken"))).toEqual(["Butter Chicken"]);
  const hyd = await chat({ city: "Hyderabad", diet: "nonveg", allergens: [], budget: 5000 });
  expect(names(await hyd("panner briyani"))).toEqual(["Paneer Biryani"]);
  expect(names(await hyd("veg biryani"))).toEqual(["Veg Dum Biryani"]);         // not Paneer Biryani
});

it("returns nothing (not a look-alike) for dishes Twiggy doesn't sell", async () => {
  const say = await chat({ city: "Chennai", diet: "nonveg", allergens: [], budget: 5000 });
  for (const q of ["fish curry", "pizza", "chicken 65", "prawn biryani"]) {
    const s = await say(q);
    expect(s.restaurants).toEqual([]);
    expect(s.history.at(-1).text).toMatch(/couldn’t find/);
  }
});

it("is honest about nearest matches and unmet constraints", async () => {
  const say = await chat({ city: "Bengaluru", diet: "veg", allergens: [], budget: 5000 });
  let s = await say("veg fried rice");
  expect(names(s)).toEqual(["Schezwan Fried Rice"]);
  expect(s.history.at(-1).text).toMatch(/doesn’t have a dish named exactly “veg fried rice”/);
  s = await say("spicy masala dosa under 300");
  expect(s.history.at(-1).text).toMatch(/No masala dosa in Bengaluru is that spicy — the hottest one is [0-3]\/5/);
  expect(names(s)).toEqual(["Masala Dosa"]);
});
