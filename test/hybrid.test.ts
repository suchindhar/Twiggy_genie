import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/http/app.js";
import { Store } from "../src/domain/store.js";
import { TwiggyService } from "../src/domain/service.js";
import { ProviderUnavailable } from "../src/genie/planner.js";
import { createLocalPlanner, normaliseHinglish } from "../src/genie/localPlanner.js";
import { dishQueryMatcher, dishSpeller, queryMatches, baseDishName, isOpenNow, judgeDish } from "../src/domain/rules.js";
import { groundedQueries } from "../src/genie/discovery.js";

// Hybrid mode with NO LLM at all: every turn must be decided by the deterministic planner.
process.env.GENIE_PLANNER = "hybrid";
process.env.DISABLE_RATE_LIMIT = "true"; // this file sends hundreds of turns; limits are tested elsewhere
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

it("uses the hottest eligible variant once and lists the customer's own previous orders",async()=>{
  const profile={city:"Chennai",diet:"nonveg",allergens:[],budget:7000};
  const say=await chat(profile);
  const text="i need more spicy in chettinad chicken order the chettinad chicken";
  for (const request of ["add more spice in chettinad chicken",text]) {
    const result=await say(request);
    expect(result.dishOrder.length).toBeGreaterThan(0);
    expect(result.dishOrder.every((id:string)=> {
      const d=store.dishes.get(id)!;
      return baseDishName(d.name)==="Chettinad Chicken" && d.spice_level===5;
    })).toBe(true);
    expect(result.meal).toBeUndefined();
    expect(result.order).toBeUndefined();
  }
  const review=await say("add #1");
  expect(review.preview.cart.items).toHaveLength(1);
  expect(review.preview.cart.items[0].quantity).toBe(1);
  expect(review.order).toBeUndefined();
  const placed=await say("yes");
  const reply=(await say("what are all the orders i have place previously ?")).history.at(-1).text;
  expect(reply).toContain(placed.order.restaurant_name);
  expect(reply).toContain("1 × Chettinad Chicken");
  expect(reply).toContain("₹"+placed.order.total);
  for (const question of ["what are all the order i have placed?", "what are the i have place", "order history", "show my ordr histroy"]) {
    const history = await say(question);
    expect(history.history.at(-1).text).toContain(placed.order.restaurant_name);
    expect(history.history.at(-1).text).toContain("1 × Chettinad Chicken");
    expect(history.cart.items).toHaveLength(0);
    expect(history.preview).toBeUndefined();
  }
  const usual = await say("my usual");
  expect(usual.usual.order_id).toBe(placed.order.order_id);
  const again = await say("yes");
  expect(again.preview.cart.items).toEqual(review.preview.cart.items);
  expect(again.order.order_id).toBe(placed.order.order_id);
  expect(again.approval).toBeTruthy();
  const other=await chat(profile);
  expect((await other("what are the i have place")).history.at(-1).text).toMatch(/orders .*cart/);
  expect((await other("show all my orders")).history.at(-1).text).toContain("no orders");
});
it("uses an expressed spice preference for ranking while respecting explicit filters",async()=>{
  const say=await chat({city:"Chennai",diet:"nonveg",allergens:[],budget:700});
  expect((await say("I like it spicy")).spice).toBe("spicy");
  await say("chettinad chicken");
  const result=await say("list all options");
  expect(result.dishOrder.length).toBeGreaterThan(1);
  const levels=result.dishOrder.map((id:string)=>store.dishes.get(id)!.spice_level);
  expect(levels).toEqual([...levels].sort((a,b)=>b-a));
  const unavailable=await say("mild chettinad chicken");
  expect(unavailable.meal).toBeUndefined();
  expect(unavailable.history.at(-1).text).toContain("3/5");
  await say("mild masala dosa");
  const mild=await say("list all options");
  expect(mild.dishOrder.length).toBeGreaterThan(0);
  expect(mild.dishOrder.every((id:string)=>store.dishes.get(id)!.spice_level<=2)).toBe(true);
});
it("changes spice on a cart item without duplicating the quantity or changing restaurants",async()=>{
  const say=await chat({city:"Chennai",diet:"nonveg",allergens:[],budget:700});
  await say("chettinad chicken");
  const list=await say("list all options");
  const index=list.dishOrder.findIndex((id:string)=>{
    const d=store.dishes.get(id)!;
    return d.restaurant_id==="R018" && d.spice_level===3;
  });
  expect(index).toBeGreaterThanOrEqual(0);
  const before=await say("add #"+(index+1));
  const updated=await say("add more spice in chettinad chicken");
  expect(updated.cart.items).toHaveLength(1);
  expect(updated.cart.items[0].quantity).toBe(1);
  expect(updated.cart.restaurant).toEqual(before.cart.restaurant);
  expect(store.dishes.get(updated.cart.items[0].dish_id)!.spice_level).toBe(5);
  expect(updated.order).toBeUndefined();
  expect((await say("make it spicier")).cart).toEqual(updated.cart);
});
it("answers both parts of an availability question without adding a partial meal",async()=>{
  const say=await chat({city:"Chennai",diet:"nonveg",allergens:[],budget:700});
  const result=await say("butter chicken butter naan available ??");
  const reply=result.history.at(-1).text;
  expect(reply).toMatch(/Butter Chicken.*Tadka Junction 78.*isn’t taking orders/);
  expect(reply).toMatch(/butter naan.*unavailable in all six cities/i);
  expect(result.meal).toBeUndefined();
  expect(result.cart?.items.length??0).toBe(0);
  expect(result.order).toBeUndefined();
});

it("keeps separate quantities and waits for approval on a complete meal",async()=>{
  const say=await chat({city:"Bengaluru",diet:"veg",allergens:[],budget:1400});
  const result=await say("order 2 masala dosas and 1 idli sambar");
  expect(result.meal.choices.length).toBeGreaterThan(1);
  expect(result.cart.items).toEqual([]);
  const choice=result.meal.choices[0];
  const review=await say("add all from #1");
  expect(review.preview.cart.items.map((i:{quantity:number})=>i.quantity)).toEqual([2,1]);
  expect(review.preview.cart.total).toBe(choice.total);
  expect(review.order).toBeUndefined();
  expect(review.approval).toBeTruthy();
  expect((await say("yes")).order.status).toBe("PLACED");
});

it("does not add anything for an incomplete, over-budget or restricted meal",async()=>{
  const say=await chat({city:"Bengaluru",diet:"veg",allergens:[],budget:500});
  for (const text of ["add butter naan and masala dosa","order masala dosa and idli sambar from Chaat Hub 1","add masala dosa and chettinad chicken"]) {
    const result=await say(text);
    expect(result.meal).toBeUndefined();
    expect(result.cart?.items.length??0).toBe(0);
    expect(result.approval).toBeUndefined();
    expect(result.order).toBeUndefined();
  }
});

it("asks a clarifying question for vague or referent-free requests", async () => {
  const say = await chat({ city: "Delhi", diet: "veg", allergens: [], budget: 500 });
  expect((await say("something nice")).history.at(-1).text).toMatch(/Which dietary/);
  const s = await say("make it two");
  expect(s.history.at(-1)!.text).toMatch(/Which dish/);
  expect(s.cart?.items?.length ?? 0).toBe(0);
});

it("refuses an allergen trap with a reason and only safe alternatives", async () => {
  const say = await chat({ city: "Chennai", diet: "nonveg", allergens: ["shellfish"], budget: 600 });
  const s = await say("I want prawn curry");
  expect(s.history.at(-1)!.text).toMatch(/can’t order .*prawn curry.*shellfish/i);
  for (const r of s.restaurants) for (const d of r.top_matches) {
    expect(d.allergens).not.toContain("shellfish");
    expect(d.name).not.toMatch(/prawn|crab/i);
  }
});

it("explains a budget trap instead of silently failing", async () => {
  const say = await chat({ city: "Hyderabad", diet: "veg", allergens: [], budget: 400 });
  const s = await say("order 10 paneer biryanis for the office");
  expect(s.history.at(-1)!.text).toMatch(/10 × paneer biryani costs at least ₹[\d,]+, above your ₹400 budget/);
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
  expect(s.history.at(-1)!.text).toMatch(/above ₹2,000.*confirm once more/);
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

it("never passes off a look-alike for dishes Twiggy doesn't sell; suggestions are labelled", async () => {
  const say = await chat({ city: "Chennai", diet: "nonveg", allergens: [], budget: 5000 });
  for (const q of ["fish curry", "pizza", "chicken 65", "prawn biryani"]) {
    const s = await say(q);
    expect(s.history.at(-1)!.text).toMatch(/couldn’t find/);
    if (s.restaurants.length) expect(s.history.at(-1)!.text).toMatch(/similar dishes/);
  }
  expect(names(await say("pizza"))).toEqual([]);
  expect(names(await say("fish curry")).every(n => /fish/i.test(n))).toBe(true); // main ingredient wins
});

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Pune", "Hyderabad", "Chennai"];
it("recognizes singular and plural variety requests, counts names and explains missing inventory",async()=>{
  const say=await chat({city:"Bengaluru",diet:"nonveg",allergens:[],budget:700});
  const count=await say("how many briyani variety i have");
  expect(count.history.at(-1).text).toMatch(/no biryani varieties listed in Bengaluru.*Mumbai.*Hyderabad.*Chennai/);
  for(const request of ["briyani variety","chicken briyani","butter naan"]) {
    const result=await say(request);
    expect(result.restaurants).toEqual([]);
    expect(result.history.at(-1).text).toMatch(/listed only in|unavailable in all six cities/);
  }
  const hyd=await chat({city:"Hyderabad",diet:"nonveg",allergens:[],budget:700});
  const varieties=await hyd("what are the different types of briyani?");
  expect(names(varieties)).toHaveLength(5);
  expect(varieties.history.at(-1).text).toContain("5 biryani varieties");
  expect((await hyd("how many biriyani varity do you have?")).history.at(-1).text).toContain("5 biryani varieties");
});
it("answers misspelled restaurant and food questions from the catalogue in every city",async()=>{
  for(const city of CITIES) {
    const say=await chat({city,diet:"nonveg",allergens:[],budget:700});
    const before=llmCalls;
    const kitchens=await say("what are all restaraunt we have");
    expect(kitchens.restaurantList).toBe(true);
    expect(kitchens.restaurants.length).toBeGreaterThan(0);
    expect(kitchens.history.at(-1).text).toContain("open restaurants in "+city);
    const list=await say("List all options");
    expect(list.restaurantList).toBe(true);
    expect(list.dishOrder).toBeUndefined();
    for(const request of ["what foods do u have","what food this platform has","wht foood this platfrom has","what is ur menu"]) {
      const result=await say(request);
      expect(result.restaurantList).toBe(false);
      expect(result.history.at(-1).text).toContain("Open now in "+city);
    }
    expect(llmCalls).toBe(before);
  }
},20000);
it("uses dietary tags rather than a literal dish name for dairy and diet requests",async()=>{
  const say=await chat({city:"Bengaluru",diet:"nonveg",allergens:[],budget:700});
  const dairy=await say("dairy products");
  expect(dairy.restaurants.length).toBeGreaterThan(0);
  expect(dairy.restaurants.every((r:{matches:{allergens:string[]}[]})=>r.matches.every(d=>d.allergens.includes("dairy")))).toBe(true);
  for(const [term,diet] of [["egeterian","eggetarian"],["vegeterian","veg"]]){
    const result=await say(term);
    expect(result.filters.diet).toBe(diet);
    expect(result.restaurants.length).toBeGreaterThan(0);
    expect(result.restaurants.every((r:{matches:{veg_type:string}[]})=>r.matches.every(d=>d.veg_type==="veg"||diet==="eggetarian"&&d.veg_type==="egg"))).toBe(true);
  }
  const allergic=await chat({city:"Bengaluru",diet:"nonveg",allergens:["dairy"],budget:700});
  const blocked=await allergic("dairy products");
  expect(blocked.restaurants).toEqual([]);
  expect(blocked.history.at(-1).text).toContain("allergy list");
});
it("counts all eligible non-veg options and separates them from cart quantities in every city",async()=>{
  for (const city of CITIES) {
    const profile={city,diet:"nonveg" as const,allergens:["dairy"],budget:300};
    const say=await chat(profile);
    const state=await say("how many non veg dishes i have");
    const expected=[...store.dishes.values()].filter(d=>{
      const r=store.restaurants.get(d.restaurant_id)!;
      return r.city===city && isOpenNow(r,new Date("2026-12-21T12:00:00Z"),true) &&
        d.veg_type==="nonveg" && d.price<=300 && judgeDish(profile,d).allowed;
    });
    const reply=state.history.at(-1).text;
    expect(reply).toContain(expected.length+" non-vegetarian dish options in "+city);
    expect(reply).toContain("0 non-vegetarian portions in your cart");
    expect(state.restaurants).toBeUndefined();
    expect(state.proposed).toBeUndefined();
  }
});
it("answers questions without changing the current list, cart, preferences or checkout approval",async()=>{
  const say=await chat({city:"Hyderabad",diet:"nonveg",allergens:[],budget:700});
  const search=await say("non veg biryani");
  const list=await say("list out the 25 option");
  const count=await say("How many of these are non veg?");
  expect(count.history.at(-1).text).toContain("25 non-vegetarian dish options in your results");
  expect(count.dishOrder).toEqual(list.dishOrder);
  expect((await say("how many restaurants have non veg biryani?")).history.at(-1).text).toContain(search.restaurants.length+" open kitchens");
  await say("add #1");
  const preview=await say("checkout");
  const answer=await say("How many non veg dishes in my cart?");
  expect(answer.history.at(-1).text).toContain("1 non-vegetarian portion in your cart");
  expect(answer.approval).toBe(preview.approval);
  expect(answer.order).toBeUndefined();
  expect((await say("what is my budget?")).history.at(-1).text).toContain("₹700");
  expect((await say("how many orders do i have?")).history.at(-1).text).toMatch(/no orders/);
  const other=await say("how many veg dishes in Delhi?");
  expect(other.history.at(-1).text).toContain("in Delhi");
  expect(other.profile.city).toBe("Hyderabad");
  expect(other.proposed).toBeUndefined();
});
it("distinguishes named dish questions, catalogue totals and a restricted profile",async()=>{
  const say=await chat({city:"Bengaluru",diet:"veg",allergens:["peanut"],budget:500});
  expect((await say("how many non veg dishes i have")).history.at(-1).text).toContain("0 non-vegetarian options");
  expect((await say("what is the price of masala dossa?")).history.at(-1).text).toMatch(/Masala Dosa at .*₹/);
  expect((await say("what are my allergies?")).history.at(-1).text).toContain("peanut");
  expect((await say("how many cities do you serve?")).history.at(-1).text).toContain("6 cities");
  expect((await say("how many?")).history.at(-1).text).toContain("count dishes");
});
it("recognizes every catalogue dish in conversational searches across all cities",()=>{
  const spell = dishSpeller([...store.dishes.values()].map(d=>d.name));
  for (const city of CITIES) {
    const names = [...store.dishes.values()].filter(d=>store.restaurants.get(d.restaurant_id)!.city===city).map(d=>d.name);
    for (const name of new Set(names.map(baseDishName))) {
      const [term] = groundedQueries(`I don't know the restaurant, what are the ${name} options available in ${city}?`,undefined,city);
      expect(dishQueryMatcher(term,names)(name),`${city}: ${name} → ${term}`).toBe(true);
      const word = name.toLowerCase().split(" ").sort((a,b)=>b.length-a.length)[0];
      const swapped = word[0]+word[2]+word[1]+word.slice(3);
      const typo = name.toLowerCase().replace(word,swapped);
      expect(spell(typo),typo).toBe(spell(name));
    }
  }
});
it("handles typos in the full conversation and keeps a precise dish distinct from related dishes", async()=>{
  const say = await chat({city:"Bengaluru",diet:"nonveg",allergens:[],budget:900});
  expect(names(await say("I don't know the place, just give me masla dossa"))).toEqual(["Masala Dosa"]);
  expect(names(await say("can you show me butter chcken options?"))).toEqual(["Butter Chicken"]);
  const hyd = await chat({city:"Hyderabad",diet:"nonveg",allergens:[],budget:900});
  expect(names(await hyd("what are the panner briyani available"))).toEqual(["Paneer Biryani"]);
});
it("lists the actual food matches, accepts a numbered choice, and never needs a restaurant name", async()=>{
  const say = await chat({city:"Hyderabad",diet:"nonveg",allergens:[],budget:700});
  const search = await say("what are the briyani available");
  const listed = await say("list out the 25 option");
  expect(listed.listAll).toBe(true);
  expect(listed.dishOrder.length).toBeGreaterThan(1);
  const count = search.restaurants.reduce((n:number,r:{matching_dish_count:number})=>n+r.matching_dish_count,0);
  expect(listed.dishOrder).toHaveLength(Math.min(count,25));
  expect((await say("list them all")).dishOrder).toHaveLength(count);
  expect(listed.dishOrder.every((id:string)=>store.dishes.get(id)!.name.includes("Biryani"))).toBe(true);
  const result = await say("i dont know the restaurant i need non veg briyani");
  expect(result.history.at(-1).text).toMatch(/^Biryani: I found/);
  expect(result.restaurants.length).toBeGreaterThan(0);
  for (const r of result.restaurants) for (const d of r.matches) {
    expect(d.veg_type).toBe("nonveg");
    expect(d.name).toMatch(/biryani/i);
  }
  const all=await say("list them all");
  const chosen=await say("add #2");
  expect(chosen.cart.items[0].dish_id).toBe(all.dishOrder[1]);
  expect(chosen.order).toBeUndefined();
});

it("keeps the dish while changing priority, budget, allergies and city with explicit review", async()=>{
  const say=await chat({city:"Hyderabad",diet:"nonveg",allergens:["peanut"],budget:700});
  await say("non veg biryani");
  const cheapest=await say("show me the cheapest");
  expect(cheapest.filters.priority).toBe("price");
  const ranked=await say("list all options");
  const prices=ranked.dishOrder.map((id:string)=>store.dishes.get(id)!.price);
  expect(prices).toEqual([...prices].sort((a:number,b:number)=>a-b));
  const budget=await say("change my budget to ₹300");
  expect(budget.profile.budget).toBe(700);
  expect(budget.proposed).toEqual({budget:300});
  const allergy=await say("I'm allergic to dairy");
  expect(allergy.proposed.allergens).toEqual(["peanut","dairy"]);
  expect(allergy.profile.allergens).toEqual(["peanut"]);
  const city=await say("switch to Mumbai");
  expect(city.proposed.city).toBe("Mumbai");
  expect(city.profile.city).toBe("Hyderabad");
});
const VEG = new Set(["veg"]);
type Card = { restaurants: { name: string; top_matches: { name: string; veg_type: string; allergens: string[]; price: number }[] }[]; history: { text: string }[]; proposed?: { diet?: string } };
const dishesOf = (s: Card) => s.restaurants.flatMap(r => r.top_matches);

describe.each(CITIES)("conversation memory and catalogue questions in %s", city => {
  it("filters non-veg, remembers it, answers questions and names kitchens", async () => {
    const say = await chat({ city, diet: "nonveg", allergens: ["shellfish"], budget: 600 }) as (t: string) => Promise<Card>;
    // "not veg" / "non veg" means non-veg only, and it sticks for later turns.
    let s = await say("i need non veg dish not veg dish");
    expect(dishesOf(s).length).toBeGreaterThan(0);
    for (const d of dishesOf(s)) expect(VEG.has(d.veg_type)).toBe(false);
    s = await say("something under 400");
    for (const d of dishesOf(s)) { expect(d.veg_type).not.toBe("veg"); expect(d.price).toBeLessThanOrEqual(400); }
    // Saying veg switches it back.
    s = await say("veg please");
    for (const d of dishesOf(s)) expect(d.veg_type).toBe("veg");
    // "what do you have" lists what is open, never asks "which dish".
    s = await say("what do u have");
    expect(s.history.at(-1)!.text).toMatch(new RegExp(`^Open now in ${city}: `));
    // "which restaurant sells it" uses the last dish discussed; every answer names real kitchens or explains.
    await say("chicken");
    s = await say("which restaraunt sell it");
    const reply = s.history.at(-1)!.text;
    if (s.restaurants.length && !/couldn’t find|isn’t taking|aren’t taking/.test(reply)) {
      expect(reply).toMatch(new RegExp(`^Chicken in ${city} is available at `));
      for (const r of s.restaurants) expect(reply).toContain(r.name);
    } else expect(reply).toMatch(/couldn’t find|taking orders/);
    // Every card in every turn respected the shellfish allergy.
    for (const d of dishesOf(s)) expect(d.allergens).not.toContain("shellfish");
  });
});

it("a vegetarian profile asking for non-veg gets a profile-change proposal, not meat", async () => {
  for (const city of CITIES) {
    const say = await chat({ city, diet: "veg", allergens: [], budget: 500 }) as (t: string) => Promise<Card>;
    const s = await say("non veg");
    expect(dishesOf(s)).toEqual([]);
    expect(s.history.at(-1)!.text).toMatch(/profile is set to vegetarian/);
    expect(s.proposed?.diet).toBe("nonveg");
  }
});

it("names the closed kitchen and suggests same-ingredient dishes", async () => {
  const say = await chat({ city: "Chennai", diet: "nonveg", allergens: [], budget: 500 }) as (t: string) => Promise<Card>;
  const s = await say("butter chicken");
  expect(s.history.at(-1)!.text).toMatch(/Butter Chicken in Chennai is only at Tadka Junction 78, which isn’t taking orders right now/);
  for (const d of dishesOf(s)) expect(d.name).toMatch(/chicken/i);
});

it("is honest about nearest matches and unmet constraints", async () => {
  const say = await chat({ city: "Bengaluru", diet: "veg", allergens: [], budget: 5000 });
  let s = await say("veg fried rice");
  expect(names(s)).toEqual(["Schezwan Fried Rice"]);
  expect(s.history.at(-1)!.text).toMatch(/doesn’t have a dish named exactly “veg fried rice”/);
  s = await say("spicy masala dosa under 300");
  expect(s.history.at(-1)!.text).toMatch(/No masala dosa in Bengaluru is that spicy — the hottest one is [0-3]\/5/);
  expect(names(s)).toEqual(["Masala Dosa"]);
});
