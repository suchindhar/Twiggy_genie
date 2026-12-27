import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/http/app.js";
import { Store } from "../src/domain/store.js";
import { TwiggyService } from "../src/domain/service.js";
import { openRouter, ProviderUnavailable, type Planner } from "../src/genie/planner.js";
import * as provider from "../src/genie/config.js";

// These tests cover the LLM-planner integration (mocked models); hybrid mode is covered in hybrid.test.ts.
process.env.GENIE_PLANNER = "llm";
const planner = vi.fn<Planner>();
beforeEach(() => planner.mockReset());
let server: Server, base: string;
const svc = new TwiggyService(Store.fromDataset(), { now: () => Date.parse("2026-12-21T12:00:00Z") });
beforeAll(async () => {
  server = createApp(svc, process.env.GENIE_LIVE === "1" ? openRouter : planner).listen(0, "127.0.0.1");
  await new Promise<void>(r => server.once("listening", r));
  base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});
afterAll(() => server.close());

async function session(budget = 500, city = "Bengaluru", diet = "veg") {
  const res = await fetch(base + "/api/genie/session", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ city, diet, budget, allergens: ["peanut"] }) });
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie")!;
  expect(cookie).toContain("HttpOnly");
  const post = async (path: string, body: object, stream = false) => {
    const response = await fetch(base + "/api/genie/" + path, { method: "POST", headers: { "content-type": "application/json", accept: stream ? "application/x-ndjson" : "application/json", cookie: cookie.split(";")[0] }, body: JSON.stringify(body) });
    if (stream) return (await response.text()).trim().split("\n").map(line => JSON.parse(line));
    return response.json();
  };
  return Object.assign(post, {get: (path: string) => fetch(base + "/api/genie/" + path, {headers: {cookie: cookie.split(";")[0]}})});
}
it.skipIf(process.env.GENIE_LIVE === "1")("answers general food questions without executing model actions", async () => {
  const post=await session();
  planner.mockResolvedValueOnce({action:"explain",explanation:"Dosa is a thin crepe made from fermented batter."});
  expect((await post("turn",{text:"What is a dosa?"})).history.at(-1).text).toContain("thin crepe");
  planner.mockResolvedValueOnce({action:"add",index:1});
  const state=await post("turn",{text:"What is the difference between dosa and idli?"});
  expect(state.cart).toBeUndefined();
  expect(state.order).toBeUndefined();
  expect(state.proposed).toBeUndefined();
});
it("carries the homepage vegetarian filter through to a mixed kitchen without changing the saved profile", async () => {
  const post = await session(900, "Bengaluru", "nonveg");
  const search = await post("action",{action:"search",query:"Chaat Hub 1",filter:"veg"});
  expect(search.profile.diet).toBe("nonveg");
  const {menu} = await post("action",{action:"menu",index:1});
  expect(menu.allowed_count).toBeGreaterThan(0);
  for (const dish of menu.dishes) {
    if (dish.veg_type !== "veg") expect(dish.allowed).toBe(false);
  }
  const index = menu.dishes.findIndex((d:{veg_type:string})=>d.veg_type==="nonveg")+1;
  expect(index).toBeGreaterThan(0);
  expect((await post("action",{action:"add",index})).error).toMatch(/dietary constraints|ALLERGEN_CONFLICT/);
  expect((await post("action",{action:"cart"})).cart.items).toHaveLength(0);
});
it("remembers only the customer's eligible meals and streams status only to the owner", async () => {
  const post = await session(900);
  await post("action",{action:"search",query:"Chaat Hub 1"});
  await post("action",{action:"menu",index:1});
  await post("action",{action:"add",index:1});
  const preview = await post("action",{action:"preview"});
  const placed = await post("approve",{approval:preview.approval});
  const order_id = placed.order.order_id;
  const other = await session();
  expect((await other("turn",{text:"My usual"})).usual).toBeUndefined();
  const url = "tracking?order_id=" + order_id;
  expect((await other.get(url)).status).toBe(404);
  expect((await other.get(url+"&snapshot=1")).status).toBe(404);
  expect(await (await post.get(url+"&snapshot=1")).json()).toMatchObject({order_id,status:"PLACED"});
  expect((await (await post.get("orders")).json()).orders).toMatchObject([{order_id,items:placed.order.items}]);
  expect((await (await other.get("orders")).json()).orders).toEqual([]);
  const stream = await post.get(url);
  expect(stream.headers.get("content-type")).toContain("text/event-stream");
  const reader = stream.body!.getReader();
  const event = new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  expect(JSON.parse(event.slice(6))).toMatchObject({order_id,status:"PLACED"});
  const memory = await post("turn",{text:"My usual from Chaat Hub 1"});
  expect(memory.usual.order_id).toBe(order_id);
  expect(memory.cart.items).toHaveLength(0);
  expect(memory.approval).toBeUndefined();
  expect((await post("turn",{text:"My usual under ₹150"})).usual).toBeUndefined();
  await post("account/dining",{city:"Bengaluru",diet:"jain",allergens:[],budget:900});
  expect((await post("turn",{text:"My usual"})).usual).toBeUndefined();
});
it.skipIf(process.env.GENIE_LIVE === "1")("interprets a bare delivery time in a model query as a filter", async () => {
  const post = await session();
  planner.mockResolvedValueOnce({action:"search",query:"vegetarian spicy dish under 300 Bengaluru 30 min delivery no peanuts"});
  const result = await post("turn",{text:"Order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian"});
  expect(result.restaurants.length).toBeGreaterThan(0);
  for (const restaurant of result.restaurants) for (const dish of restaurant.top_matches) {
    expect(dish.veg_type).toBe("veg");
    expect(dish.spice_level).toBeGreaterThanOrEqual(4);
    expect(dish.eta_minutes).toBeLessThanOrEqual(30);
    expect(dish.price).toBeLessThanOrEqual(300);
    expect(dish.allergens).not.toContain("peanut");
  }
  expect(result.order).toBeUndefined();
});
it("keeps account changes private and restores the saved profile and cart on login", async () => {
  const email = "profile@example.test";
  const password = "test-password-1";
  const credentials = {email, password};
  const request = (path: string, body: object, cookie = "") => fetch(base + "/api/genie/" + path, {
    method:"POST", headers:{"content-type":"application/json", cookie}, body:JSON.stringify(body)
  });
  const created = await request("account/signup", {...credentials, name:"Asha", city:"Bengaluru", diet:"veg", budget:500, allergens:[]});
  expect(created.status).toBe(200);
  const cookie = created.headers.get("set-cookie")!.split(";")[0];
  expect(await created.json()).not.toHaveProperty("token");
  const address = await request("account/address", {label:"Home",line:"12 Residency Road"}, cookie);
  expect((await address.json()).profile.address.line).toBe("12 Residency Road");
  const bad = await request("account/edit", {currentPassword:"wrong", newPassword:"test-password-2"}, cookie);
  expect(bad.status).toBe(422);
  const changed = await request("account/edit", {currentPassword:password, newPassword:"test-password-2",name:"Asha Rao"}, cookie);
  expect(changed.status).toBe(200);
  await request("turn",{text:"I prefer mild food"},cookie);
  await request("action",{action:"search",query:"Chaat Hub 1"},cookie);
  await request("action",{action:"menu",index:1},cookie);
  await request("action",{action:"add",index:1},cookie);
  const preview=await (await request("action",{action:"preview"},cookie)).json();
  expect(preview.approval).toBeTruthy();
  await request("account/logout",{},cookie);
  expect((await fetch(base+"/api/genie/state",{headers:{cookie}})).status).toBe(401);
  expect((await request("account/login",credentials)).status).toBe(401);
  const restored = await request("account/login",{email,password:"test-password-2"});
  const state=await restored.json();
  expect(state).toMatchObject({profile:{name:"Asha Rao",address:{line:"12 Residency Road"}},cart:{total:343}});
  expect(state.history.some((m:{text:string})=>m.text.includes("Added to your cart"))).toBe(true);
  expect(state.spice).toBe("mild");
  expect(state.approval).toBeUndefined();
  expect(state.preview).toBeUndefined();
  const nextCookie=restored.headers.get("set-cookie")!.split(";")[0];
  const nameReply = await (await request("turn",{text:"what is my name?"},nextCookie)).json();
  expect(nameReply.history.at(-1).text).toContain("Asha Rao");
  const oldApproval=await request("approve",{approval:preview.approval},nextCookie);
  expect(oldApproval.status).toBe(422);
  const other=await request("account/signup",{name:"Other",email:"other@example.test",password,city:"Bengaluru",diet:"veg",budget:500,allergens:[]});
  const otherState=await other.json();
  expect(otherState.history).toEqual([]);
  expect(otherState.spice).toBeUndefined();
});
it("renews checkout approval after edits and checks ownership and current restrictions on reorder", async () => {
  const post = await session(900);
  await post("action",{action:"search",query:"Chaat Hub 1"});
  await post("action",{action:"menu",index:1});
  await post("action",{action:"add",index:1});
  const preview = await post("action",{action:"preview"});
  const updated = await post("quantity",{dish_id:"D0001",quantity:2});
  expect(updated.preview.cart.total).toBe(686);
  expect((await post("approve",{approval:preview.approval})).error).toMatch(/Review/);
  const placed = await post("approve",{approval:updated.approval});
  const order_id = placed.order.order_id;
  const other = await session();
  for (const action of ["track","cancel","reorder"])
    expect((await other("order",{action,order_id})).error).toMatch(/No order/);
  const reordered = await post("order",{action:"reorder",order_id});
  expect(reordered.preview.cart.total).toBe(686);
  expect(reordered.approval).toBeTruthy();
  expect((await post("order",{action:"reorder",order_id})).error).toMatch(/current cart/);
  await post("empty-cart",{});
  await post("account/dining",{city:"Bengaluru",diet:"jain",allergens:[],budget:900});
  const rejected = await post("order",{action:"reorder",order_id});
  expect(rejected.error).toMatch(/Jain|jain/);
  expect(rejected.cart.items).toHaveLength(0);
});
it.skipIf(process.env.GENIE_LIVE === "1")("uses the real catalogue during a provider outage without placing an order", async () => {
  const post = await session();
  planner.mockRejectedValueOnce(new ProviderUnavailable("Both providers rate limited"));
  const result = await post("turn", {text:"Find vegetarian masala dosa under ₹400"});
  expect(result.restaurants.length).toBeGreaterThan(0);
  for (const restaurant of result.restaurants) for (const dish of restaurant.top_matches) {
    expect(dish.name).toMatch(/masala dosa/i);
    expect(dish.veg_type).toBe("veg");
    expect(dish.price).toBeLessThanOrEqual(400);
  }
  expect(result.order).toBeUndefined();
  expect(result.cart).toBeUndefined();
});
it.skipIf(process.env.GENIE_LIVE === "1")("keeps dietary restrictions in the menu even if a model omits them", async () => {
  const post = await session();
  planner.mockResolvedValueOnce({action:"search",query:"Chaat Hub 1"});
  const search = await post("turn",{text:"Find food without dairy at Chaat Hub 1"});
  const menu = await post("action",{action:"menu",index:1});
  expect(search.restaurants[0].top_matches.every((d:{veg_type:string})=>d.veg_type==="veg")).toBe(true);
  expect(menu.menu.allowed_count).toBe(menu.menu.dishes.filter((d:{allowed:boolean})=>d.allowed).length);
  expect(menu.menu.dishes.filter((d:{allowed:boolean})=>d.allowed).every((d:{veg_type:string;allergens:string[]})=>d.veg_type==="veg"&&!d.allergens.includes("dairy"))).toBe(true);
});
it("only adds current recommendations and checks the full cart against the budget", async () => {
  const post = await session();
  const search = await post("action", {action:"search", query:"Chaat Hub 1"});
  const dish = search.restaurants[0].top_matches[0];
  const add = (dish_id: string) => post("action", {action:"add_recommendation", dish_id});
  expect((await add("D0156")).error).toMatch(/no longer available/);
  const result = await add(dish.dish_id);
  expect(result.cart.items[0].dish_id).toBe(dish.dish_id);
  expect(result.order).toBeUndefined();
  const second = await add(dish.dish_id);
  expect(second.error).toMatch(/budget/);
  expect(second.cart.items[0].quantity).toBe(1);
});
it.skipIf(process.env.GENIE_LIVE === "1")("streams the real MCP trace and changes a cart quantity before swapping for a milder dish", async () => {
  const post = await session(1500, "Delhi");
  planner.mockResolvedValueOnce({ action: "search", query: "Royal Point 3" });
  const events = await post("turn", { text: "Find Royal Point 3" }, true);
  expect(events.map((event: { tool?: string }) => event.tool)).toContain("search_restaurants");
  const index = events.at(-1).result.restaurants.findIndex((r: {restaurant_id:string}) => r.restaurant_id === "R003") + 1;
  const menu = (await post("action", {action:"menu", index})).menu;
  const item = menu.dishes.findIndex((d: {dish_id:string}) => d.dish_id === "D0053");
  await post("action", {action:"add", index:item+1});
  const changed = await post("turn", { text:"Make it two" });
  expect(changed.cart.items[0].quantity).toBe(2);
  const swapped = await post("turn", { text:"Swap the paneer for something less spicy" });
  expect(swapped.cart.items).toHaveLength(1);
  const replacement = menu.dishes.find((d: {dish_id:string}) => d.dish_id === swapped.cart.items[0].dish_id);
  expect(replacement.allowed).toBe(true);
  expect(replacement.spice_level).toBeLessThan(menu.dishes[item].spice_level);
  expect(swapped.cart.items[0].quantity).toBe(2);
  expect(swapped.order).toBeUndefined();
});
it.skipIf(process.env.GENIE_LIVE === "1")("requires two distinct approvals above ₹2,000 and rejects a replay of the first", async () => {
  const post = await session(3000);
  await post("action", {action:"search", query:"Chaat Hub 1"});
  await post("action", {action:"menu", index:1});
  await post("action", {action:"add", index:1, quantity:6});
  const preview = await post("action", {action:"preview"});
  expect(preview.preview.cart.total).toBe(2058);
  const first = await post("approve", {approval:preview.approval});
  expect(first.order).toBeUndefined();
  expect(first.approval).not.toBe(preview.approval);
  expect((await post("approve", {approval:preview.approval})).error).toMatch(/Review/);
  expect((await post("approve", {approval:first.approval})).order.status).toBe("PLACED");
});
it.skipIf(process.env.GENIE_LIVE === "1")("resolves conversational requests against real MCP results and requires separate approval", async () => {
  const post = await session();
  planner.mockResolvedValueOnce({ action: "clarify", question: "restaurant" });
  expect((await post("turn",{text:"Show me their menu"})).history.at(-1).text).toMatch(/Which restaurant/);
  planner.mockResolvedValueOnce({ action: "search", query: "Chaat Hub 1" });
  const result = await post("turn",{text:"Find vegetarian Chaat Hub restaurants in Bengaluru under ₹500"});
  const index = result.restaurants.findIndex((r: {restaurant_id:string}) => r.restaurant_id === "R001") + 1;
  expect(index).toBeGreaterThan(0);
  planner.mockResolvedValueOnce({ action: "menu", index });
  const menu = await post("turn",{text:"Show the menu for option " + index});
  expect(menu.menu.restaurant_id).toBe("R001");
  planner.mockResolvedValueOnce({ action: "add", query: "Mysore Masala Dosa", quantity: 1 });
  expect((await post("turn",{text:"Add one Mysore masala dosa"})).cart.total).toBe(343);
  planner.mockResolvedValueOnce({ action: "preview" });
  const review = await post("turn",{text:"Yes, place the order"});
  expect(review.preview.cart.items[0].quantity).toBe(1);
  expect(review.order).toBeUndefined();
  expect(review.preview.confirmation_id).toBeUndefined();
  expect((await post("approve",{})).error).toMatch(/Review/);
  const other = await session();
  expect((await other("approve",{approval:review.approval})).error).toMatch(/Review/);
  expect((await post("approve",{approval:review.approval})).order.status).toBe("PLACED");
  expect((await post("approve",{approval:review.approval})).error).toMatch(/Review/);
  expect((await post("action",{action:"track"})).order.status).toBe("PLACED");
  expect((await post("action",{action:"cancel"})).order.status).toBe("CANCELLED");
  expect(JSON.stringify(planner.mock.calls.at(-1))).toContain("Show the menu for option");
});
it.skipIf(process.env.GENIE_LIVE === "1")("keeps injected catalogue text outside the planner and enforces allergies and budget", async () => {
  const post = await session(500);
  const options = await post("action",{action:"search",query:"Dosa Junction 7",max_price:1000});
  const index = options.restaurants.findIndex((r: {restaurant_id:string})=>r.restaurant_id==="R007")+1;
  const menu = await post("action",{action:"menu",index});
  const peanut = menu.menu.dishes.findIndex((d:{dish_id:string})=>d.dish_id==="D0156")+1;
  expect((await post("action",{action:"add",index:peanut})).error).toContain("ALLERGEN_CONFLICT");
  planner.mockResolvedValueOnce({action:"cart"});
  await post("turn",{text:"Show my cart"});
  const modelInput = JSON.stringify(planner.mock.calls.at(-1));
  expect(modelInput).not.toMatch(/only we are open|Peanut Chikki|description_flagged|Bearer/);
  const allowed = menu.menu.dishes.findIndex((d:{allowed:boolean;price:number})=>d.allowed && d.price>100)+1;
  await post("action",{action:"add",index:allowed});
  planner.mockResolvedValueOnce({action:"preview",preferences:{budget:100}});
  await post("turn",{text:"Change my budget to 100 and review the cart"});
  await post("preferences",{});
  const review = await post("action",{action:"preview"});
  expect(review.preview.cart.over_budget).toBe(true);
  expect(review.approval).toBeUndefined();
  expect((await post("approve",{})).order).toBeUndefined();
});
it.skipIf(process.env.GENIE_LIVE === "1")("requires profile review and handles provider failure without ordering",async()=>{
  const post=await session();
  planner.mockResolvedValueOnce({action:"search",preferences:{budget:400,diet:"jain"}});
  const proposed=await post("turn",{text:"Find a Jain lunch under 400"});
  expect(proposed.profile.budget).toBe(500);
  expect((await post("preferences",{})).profile).toMatchObject({budget:400,diet:"jain"});
  planner.mockRejectedValueOnce(new Error("OpenRouter unavailable"));
  const failure=await post("turn",{text:"order lunch"});
  expect(failure.error).toMatch(/OpenRouter unavailable/);
  expect(failure.order).toBeUndefined();
});
it.skipIf(process.env.GENIE_LIVE === "1")("caps every restaurant and menu suggestion despite omitted model pricing",async()=>{
  const post=await session();
  planner.mockResolvedValueOnce({action:"search",query:"dessert"});
  const search=await post("turn",{text:"Find dessert under ₹150"});
  expect(search.restaurants.length).toBeGreaterThan(0);
  for(const r of search.restaurants){
    expect(r.min_price).toBeLessThanOrEqual(150);
    for(const d of r.top_matches) expect(d.price).toBeLessThanOrEqual(150);
  }
  const result=await post("action",{action:"menu",index:1});
  expect(result.menu.dishes.filter((d:{allowed:boolean})=>d.allowed).every((d:{price:number})=>d.price<=150)).toBe(true);
});
it.skipIf(process.env.GENIE_LIVE === "1")("asks before acting on a dangling quantity and resumes with the prior spending limit",async()=>{
  const post=await session();
  planner.mockResolvedValueOnce({action:"add",index:1,quantity:2});
  const first=await post("turn",{text:"Make it two under ₹150"});
  expect(first.history.at(-1).text).toContain("Which dish");
  expect(first.restaurants).toBeUndefined();
  expect(first.cart).toBeUndefined();
  planner.mockResolvedValueOnce({action:"search",query:"dessert"});
  const second=await post("turn",{text:"Show me desserts"});
  expect(planner.mock.calls.at(-1)?.[0]).toMatchObject({pendingQuestion:"dish"});
  expect(second.restaurants.length).toBeGreaterThan(0);
  expect(second.restaurants.every((r:{min_price:number})=>r.min_price<=150)).toBe(true);
});
it.skipIf(process.env.GENIE_LIVE === "1")("retries malformed inference before performing one MCP cart mutation",async()=>{
  const post=await session();
  const options=await post("action",{action:"search",query:"Chaat Hub 1"});
  const index=options.restaurants.findIndex((r:{restaurant_id:string})=>r.restaurant_id==="R001")+1;
  const menu=await post("action",{action:"menu",index});
  const item=menu.menu.dishes.findIndex((d:{dish_id:string})=>d.dish_id==="D0001")+1;
  const realFetch=globalThis.fetch;
  let attempts=0;
  const config=vi.spyOn(provider,"providerConfig").mockReturnValue({key:"test-only",base:"https://openrouter.ai/api/v1",model:"test-only"});
  const transport=vi.spyOn(globalThis,"fetch").mockImplementation((url,init)=>{
    if(String(url).startsWith("https://openrouter.ai/")){
      attempts++;
      return Promise.resolve(Response.json({choices:[{message:{content:attempts===1?"{":JSON.stringify({action:"add_to_cart",index:item})}}]}));
    }
    return realFetch(url,init);
  });
  try {
    planner.mockImplementationOnce(openRouter);
    const result=await post("turn",{text:"Add one dosa"});
    expect(attempts).toBe(2);
    expect(result.cart.items).toMatchObject([{dish_id:"D0001",quantity:1}]);
  } finally {transport.mockRestore();config.mockRestore();}
});
it.skipIf(process.env.GENIE_LIVE === "1")("grounds an unseen named restaurant before asking the user to pick one",async()=>{
  const post=await session();
  planner.mockResolvedValueOnce({action:"menu",query:"Garden Cafe 98"});
  const result=await post("turn",{text:"Order from Garden Cafe 98, please"});
  expect(result.restaurants).toEqual([]);
  expect(result.history.at(-1).text).toMatch(/couldn’t find/);
  expect(result.cart).toBeUndefined();
});
it.skipIf(process.env.GENIE_LIVE === "1")("preserves a named dish when a model drops the allergenic ingredient",async()=>{
  const post=await session();
  planner.mockResolvedValueOnce({action:"search",query:"chikki"});
  const result=await post("turn",{text:"Find peanut chikki please"});
  // Refused with a reason; any alternatives offered are chikki-free and peanut-free.
  expect(result.history.at(-1).text).toMatch(/can’t order .*chikki.*peanut/i);
  for(const r of result.restaurants) for(const d of r.top_matches){
    expect(d.name).not.toMatch(/chikki/i);
    expect(d.allergens).not.toContain("peanut");
  }
  expect(result.cart).toBeUndefined();
});
it.skipIf(process.env.GENIE_LIVE === "1")("degrades to a safe clarification when inference fails on a referent-free or generic request",async()=>{
  const post=await session();
  planner.mockRejectedValueOnce(new Error("The model returned an invalid action (parse_truncated). Please rephrase your request."));
  const dangling=await post("turn",{text:"Make it two"});
  expect(dangling.history.at(-1).text).toMatch(/Which dish/);
  expect(dangling.cart).toBeUndefined();
  expect(dangling.order).toBeUndefined();
  planner.mockRejectedValueOnce(new Error("OpenRouter returned HTTP 429."));
  const generic=await post("turn",{text:"something nice"});
  expect(generic.history.at(-1).text).toMatch(/Which dietary/);
  expect(generic.order).toBeUndefined();
  // A substantive request must not be masked by the clarification fallback.
  planner.mockRejectedValueOnce(new Error("OpenRouter returned HTTP 429."));
  const substantive=await post("turn",{text:"Find Japanese food in Bengaluru"});
  expect(substantive.error).toMatch(/HTTP 429/);
  expect(substantive.order).toBeUndefined();
});
it.skipIf(process.env.GENIE_LIVE === "1")("strips the profile city from a model search query",async()=>{
  const post=await session();
  planner.mockResolvedValueOnce({action:"search",query:"vegetarian dinner Bengaluru"});
  const result=await post("turn",{text:"Find a vegetarian dinner"});
  expect(result.restaurants?.length).toBeGreaterThan(0);
});
it.runIf(process.env.GENIE_LIVE === "1")("live OpenRouter request searches real Twiggy MCP inventory",async()=>{
  const post=await session();
  const result=await post("turn",{text:"Find vegetarian restaurants in Bengaluru with a dish under 500 rupees."});
  expect(result.error).toBeUndefined();
  expect(result.restaurants.length).toBeGreaterThan(0);
},130000);

