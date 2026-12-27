import express from "express";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import type { TwiggyService } from "../domain/service.js";
import type { Profile } from "../domain/types.js";
import { interactivePlanner, ProviderUnavailable, planSchema, preferences, type Plan, type Planner } from "./planner.js";
import { affordable, allergyChanges, allergyStatement, catalogueFallback, dietAsked, explicitDish, filters, foodRequest, groundedQueries, moreSpice, namedRestaurant, normalisePreferences, priorityAsked, refinement, spiceQuery, statedCap, varietyRequest, wantsList, type Filters } from "./discovery.js";
import { DELIVERY_FEE, HIGH_VALUE_THRESHOLD, baseDishName, dishQueryMatcher, dishSpeller, etaMinutes, normaliseDishQuery, queryTerms, judgeDish, queryMatches, resolveAllergen } from "../domain/rules.js";
import { createLocalPlanner, infoQuestion, normaliseHinglish, type InfoQuestion } from "./localPlanner.js";
import { answerQuestion } from "./questions.js";
import { customerIntent, mealName, preferenceStatement, type SpicePreference } from "./customer.js";
import { mealReader, type MealRequest } from "./meal.js";
import { sessionSecret } from "./sessionSecret.js";

const APPROVE = /^(?:yes|yeah|yep|yup|y|ok|okay|sure|confirm|confirmed|go ahead|place it|place (?:the |my )?order|order it|do it|approve|approved)(?:[,!. ]+(?:please|go ahead|place it|confirm|do it|thanks?))*[.!]*$/;
/** Foods people ask for by name that Twiggy may not sell: a clear request, no model needed. */
const unsoldFood = /\b(?:naan|roti|bread|pizza|burger|pasta|momos?|sushi|sandwich|soup|pulao|chai|coffee|juice|cake|ice cream)\b/;
const DECLINE = /^(?:no|nope|not now|wait|hold on|don't|do not)(?:[,!. ]+.*)?$/;
/** "hybrid" (default): deterministic planner first, LLM only for text it cannot classify. "llm": LLM only. */
const plannerMode = () => process.env.GENIE_PLANNER === "llm" ? "llm" : "hybrid";

type Cart = Awaited<ReturnType<TwiggyService["viewCart"]>>;
type Menu = Awaited<ReturnType<TwiggyService["getMenu"]>>;
type Search = Awaited<ReturnType<TwiggyService["searchRestaurants"]>>;
type Card = Search["restaurants"][number] & { matches:Menu["dishes"] };
type Preview = Awaited<ReturnType<TwiggyService["previewOrder"]>>;
type Order = Awaited<ReturnType<TwiggyService["placeOrder"]>>;
type Results = { search_restaurants: Search; get_menu: Menu; view_cart: Cart; add_to_cart: Cart;
  preview_order: Preview; place_order: Order; track_order: Order; cancel_order: Order; clear_cart: Cart; update_cart_item: Cart; list_orders: {orders: Order[]} };
type Message = { role: "user" | "assistant"; text: string; tool?: string };
type MealChoice = { restaurant:string; items:{dish_id:string; name:string; quantity:number; price:number}[]; total:number };
type Session = {
  userId: string; token: string; createdAt: number;
  history: Message[]; restaurants?: Card[]; menu?: Menu; cart?: Cart; order?: Order;
  accountCity?:string;
  spice?:SpicePreference;
  lastMeal?:string;
  reviewAfterSelection?:boolean;
  listAll?:boolean; listLimit?:number; refining?:boolean; restaurantList?:boolean;
  preview?: Preview; approval?: string; highValueConfirmed?: boolean; proposed?: Plan; busy?: boolean; step?: string;
  requestText?:string; searchFilters?:Filters; cap?:number; pending?:{question:string; text:string};
  /** Conversation memory: the last dish discussed and an explicit veg / non-veg wish, reused until the user changes them. */
  memory?:{term?:string; diet?:Profile["diet"]};
  usual?: Order;
  meal?: {choices:MealChoice[]; checkout:boolean; cap:number};
};
const questions = {
  dish: "Which dish would you like? Choose a menu item or give its name.",
  restaurant: "Which restaurant should I open? Choose a result or give its number.",
  quantity: "How many portions would you like?",
  request: "Would you like to find a restaurant, browse a menu, or review your cart?",
  preferences: "Which dietary, allergy, location or spending requirements should I use?",
};
// Genie session bearer tokens are encrypted at rest (AES-256-GCM). The key is
// derived from GENIE_SESSION_SECRET (see sessionSecret.ts: required in production).
function sessionKey(): Buffer {
  return createHash("sha256").update(sessionSecret()).digest();
}
function encryptToken(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", sessionKey(), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv.toString("base64url"), c.getAuthTag().toString("base64url"), enc.toString("base64url")].join(".");
}
function decryptToken(enc: string): string {
  const [ivB, tagB, dataB] = enc.split(".");
  const d = createDecipheriv("aes-256-gcm", sessionKey(), Buffer.from(ivB, "base64url"));
  d.setAuthTag(Buffer.from(tagB, "base64url"));
  return Buffer.concat([d.update(Buffer.from(dataB, "base64url")), d.final()]).toString("utf8");
}
function select<T extends { name: string }>(items: T[], plan: Plan) {
  if (plan.index) return items[plan.index - 1];
  const query = plan.query?.trim().toLowerCase();
  if (!query) return;
  const exact = items.filter(item => item.name.toLowerCase() === query);
  if (exact.length === 1) return exact[0];
  const matches = items.filter(item => item.name.toLowerCase().includes(query));
  if (matches.length === 1) return matches[0];
}

function rankDishes(priority:Filters["priority"], preference?:SpicePreference) {
  return (a:Menu["dishes"][number],b:Menu["dishes"][number]) =>
    (priority==="price" ? a.price-b.price : priority==="speed" ? a.eta_minutes-b.eta_minutes : 0) ||
    (!priority && preference==="spicy" ? b.spice_level-a.spice_level : !priority && preference==="mild" ? a.spice_level-b.spice_level : 0) ||
    b.rating-a.rating || a.price-b.price || a.dish_id.localeCompare(b.dish_id);
}

export function genieRouter(svc: TwiggyService, planner: Planner = interactivePlanner()) {
  const router = express.Router();
  const sessions = new Map<string, Session>();
  const dishNames=new Set(Array.from(svc.store.dishes.values(), d=>d.name));
  const spellDish = dishSpeller(dishNames);
  const readMeal = mealReader(dishNames,spellDish);
  const localPlan=createLocalPlanner({dishNames, restaurantNames:Array.from(svc.store.restaurants.values(), r=>r.name),
    cuisines:Array.from(svc.store.restaurants.values(), r=>r.cuisine)});

  /** Does every content word belong to food Twiggy can look up? If not, the sentence was not understood. */
  const vocabulary=[...new Set([...dishNames, ...Array.from(svc.store.restaurants.values(), r=>r.name+" "+r.cuisine)].flatMap(n=>queryTerms(n)))].join(" ");
  const understood=(query:string)=>{const terms=queryTerms(query); return terms.every(t=>queryMatches(t,vocabulary));};
  const summary=(cart:Cart)=>cart.items.map(i=>i.quantity+" × "+i.name).join(", ")+" — total ₹"+cart.total.toLocaleString("en-IN");
  const cityDishNames=(city:string)=>[...svc.store.dishes.values()].filter(d=>svc.store.restaurants.get(d.restaurant_id)!.city===city).map(d=>d.name);
  /** Words to find "similar" dishes by: main ingredient first (fish curry → fish, butter chicken → chicken), then the rest. */
  const MAIN=["chicken","mutton","fish","prawn","crab","egg","paneer","aloo","dal","chole","rajma","mushroom","veg","rice","dosa","idli","vada","biryani","noodles","roll","paratha","salad","dessert"];
  // Only words that actually appear in dish names: restaurant names and numbers never become a search for "everything".
  const dishWords=new Set([...svc.store.dishes.values()].flatMap(d=>queryTerms(baseDishName(d.name))));
  const mainIngredientsFirst=(term:string)=>{const t=queryTerms(term).filter(w=>dishWords.has(w) && !["butter","masala","fried","grilled","chilli","dum"].includes(w));
    return [...MAIN.filter(m=>t.includes(m)),...t.filter(w=>!MAIN.includes(w)).reverse()];};
  /** Why did a search come back empty? Uses catalogue facts and the same guardrail rules, never restaurant-supplied text. */
  function explainNoMatch(term:string, f:Filters, city:string, profile?:Profile): {message:string; ask:string; alternativeQuery?:string; relax?:Partial<Filters>; similar?:boolean; ingredients?:string[]} {
    const label=term ? "“"+term+"”" : "dishes";
    const inCity=dishQueryMatcher(term,cityDishNames(city));
    const available=[...svc.store.dishes.values()].filter(d=>{
      const r=svc.store.restaurants.get(d.restaurant_id)!;
      return r.city===city && (!term || inCity(d.name,r.cuisine,r.name));
    });
    const matched = f.nonVegOnly ? available.filter(d=>d.veg_type==="nonveg") : available;
    if (available.length && !matched.length)
      return {message:`I found ${label} in ${city}, but no non-vegetarian versions.`,ask:" Would you like a different dish?"};
    if (!matched.length) {
      const anywhere=term ? [...svc.store.dishes.values()].filter(d=>{const r=svc.store.restaurants.get(d.restaurant_id)!;
        return queryMatches(term,d.name,r.cuisine,r.name);}) : [];
      const elsewhere=[...new Set(anywhere.map(d=>svc.store.restaurants.get(d.restaurant_id)!.city))];
      const unsafe=anywhere.length>0 && anywhere.every(d=>!judgeDish(f,d).allowed);
      return {message:`I couldn’t find ${label} on Twiggy in ${city}. `+
        (elsewhere.length ? `It’s listed only in ${elsewhere.join(", ")}.` : "It’s unavailable in all six cities.")+
        (unsafe?" Those listings also conflict with your diet or allergies.":""),
        ask:" Would you like to see what’s available here?"};
    }
    const cuisine=[...new Set(matched.map(d=>svc.store.restaurants.get(d.restaurant_id)!.cuisine))][0];
    const allergic=matched.filter(d=>judgeDish({diet:"nonveg",allergens:f.allergens},d).reasons.length);
    if (allergic.length===matched.length) {
      const hits=[...new Set(allergic.flatMap(d=>judgeDish({diet:"nonveg",allergens:f.allergens},d).reasons.map(r=>r.message.replace(/^.* contains /,"").replace(/\.$/,""))))];
      return {message:`I can’t order ${label} for you: every ${term||"option"} in ${city} contains ${hits.join(", ").replaceAll("_"," ")}, which you’re allergic to.`,
        ask:" Would you like something else?", alternativeQuery:term===cuisine.toLowerCase()?"":cuisine};
    }
    const safe=matched.filter(d=>judgeDish(f,d).allowed);
    if (!safe.length) return {message:`None of the ${label} options in ${city} fit your ${f.diet} diet.`, ask:" Would you like something else?",
      alternativeQuery:term===cuisine.toLowerCase()?"":cuisine};
    const cheapest=Math.min(...safe.map(d=>d.price));
    if (cheapest*f.portions+DELIVERY_FEE>f.cap) {
      const total=cheapest*f.portions+DELIVERY_FEE;
      return {message:`${f.portions>1?f.portions+" × ":"The cheapest "}${term||"option"} ${f.portions>1?"costs at least":"is"} ₹${total.toLocaleString("en-IN")}, above your ₹${f.cap.toLocaleString("en-IN")} budget.`+
        (total>HIGH_VALUE_THRESHOLD?` Orders above ₹${HIGH_VALUE_THRESHOLD.toLocaleString("en-IN")} also need a second confirmation from you.`:""),
        ask:f.portions>1?` Should I order fewer portions, or will you raise the budget for this order?`:" Would you like to raise the budget or try something else?"};
    }
    const affordableSafe=safe.filter(d=>d.price*f.portions+DELIVERY_FEE<=f.cap);
    const name=term||"option";
    if (f.spice!==undefined && affordableSafe.every(d=>d.spice_level<f.spice!)) {
      const hottest=Math.max(...affordableSafe.map(d=>d.spice_level));
      return {message:`No ${name} in ${city} is that spicy — the hottest one is ${hottest}/5.`, ask:" Want a milder one instead?", relax:{spice:undefined}};
    }
    if (f.maxSpice!==undefined && affordableSafe.every(d=>d.spice_level>f.maxSpice!)) {
      const mildest=Math.min(...affordableSafe.map(d=>d.spice_level));
      return {message:`No ${name} in ${city} is mild — the mildest one is ${mildest}/5.`, ask:" Want that one anyway?", relax:{maxSpice:undefined}};
    }
    if (f.minutes!==undefined && profile) {
      const fastest=Math.min(...affordableSafe.map(d=>etaMinutes(d.prep_minutes,svc.store.restaurants.get(d.restaurant_id)!,profile.address)));
      if (fastest>f.minutes) return {message:`No ${name} can reach you within ${f.minutes} minutes — the fastest takes about ${fastest} minutes.`,
        ask:" Is that OK?", relax:{minutes:undefined}};
    }
    // Name the kitchens: "Butter Chicken in Chennai is only at Tadka Junction 78, which isn’t taking orders right now."
    const closed=profile ? svc.searchCatalogue({...profile, city, diet:f.diet, allergens:f.allergens} as Profile,{query:term, include_closed:true, limit:25}).restaurants.filter(r=>!r.open) : [];
    const names=[...new Set(closed.map(r=>r.name))];
    const title=(term||"that").replace(/\b\w/g,c=>c.toUpperCase());
    return {message:names.length ? `${title} in ${city} is only at ${names.join(", ")}, which ${names.length>1?"aren’t":"isn’t"} taking orders right now.`
      : `Every kitchen in ${city} that sells ${label} is closed right now.`,
      ask:" Want something else that’s open?", alternativeQuery:closed[0]?.cuisine ?? cuisine, similar:true,
      // Similar = same main ingredient first (butter chicken → other chicken dishes), then the same cuisine.
      ingredients:mainIngredientsFirst(term)};
  }
  router.use(express.static(process.env.WEB_DIR ?? fileURLToPath(new URL("../../web/", import.meta.url)), {
    setHeaders: (res) => res.set("Cache-Control", "no-cache"),
  }));
  router.use("/api/genie", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (req.method === "POST" && (!req.is("application/json") || req.get("sec-fetch-site") === "cross-site" ||
      (req.get("origin") && new URL(req.get("origin")!).host !== req.get("host")))) {
      res.status(403).json({ error: "Cross-site request rejected." }); return;
    }
    next();
  });
  const persistSession = async (id: string, s: Session) => {
    const { token, busy: _busy, step: _step, ...rest } = s;
    await svc.repo.saveGenieSession({
      id, userId: s.userId, tokenEnc: encryptToken(token),
      data: JSON.parse(JSON.stringify(rest)) as Record<string, unknown>,
      createdAt: s.createdAt, updatedAt: Date.now(),
    });
    if (s.accountCity) {
      await svc.repo.saveCustomerMemory(s.userId,{
        city:s.accountCity, lastDish:s.memory?.term, spice:s.spice,
        history:s.history.slice(-40).map(({role,text})=>({role,text}))
      });
    }
  };
  const loadSession = async (id: string): Promise<Session | undefined> => {
    const cached = sessions.get(id);
    if (cached) return cached;
    const rec = await svc.repo.getGenieSession(id);
    if (!rec) return undefined;
    try {
      const s = { ...(rec.data as Record<string, unknown>), userId: rec.userId, token: decryptToken(rec.tokenEnc), createdAt: rec.createdAt } as unknown as Session;
      sessions.set(id, s);
      return s;
    } catch { return undefined; }
  };
  const cookieOptions = {
    httpOnly: true, sameSite: "strict" as const, path: "/api/genie",
  };
  const cookieId = (req: express.Request) => req.get("cookie")?.match(/(?:^|;\s*)twiggy_genie=([^;]+)/)?.[1];
  async function startSession(req: express.Request, res: express.Response, token: string) {
    const user = await svc.userForToken(token);
    const oldId = cookieId(req);
    if (oldId) {
      const previous = await loadSession(oldId);
      if (previous?.busy) { res.status(409).json({ error: "Wait for the current request to finish." }); return; }
      if (previous) await svc.revokeToken(previous.token);
      await svc.repo.deleteGenieSession(oldId);
      sessions.delete(oldId);
    }
    const id = randomUUID();
    const cart = user.email ? await svc.viewCart(user.id) : undefined;
    const saved = user.email ? await svc.repo.getCustomerMemory(user.id) : undefined;
    const history = saved?.history ?? [];
    const memory = saved?.city===user.profile.city && saved.lastDish ? {term:saved.lastDish} : undefined;
    const accountCity = user.email ? user.profile.city : undefined;
    const orders = user.email ? await svc.listOrders(user.id) : [];
    const last=orders.find(o=>o.status!=="CANCELLED");
    const lastMeal=last ? mealName(last) : undefined;
    const order=orders.find(o=>!["CANCELLED","DELIVERED"].includes(o.status));
    const spice=saved?.spice;
    const data = {history,cart,memory,accountCity,lastMeal,order,spice};
    const s: Session = { userId: user.id, token, createdAt: Date.now(), ...data };
    await svc.repo.createGenieSession({ id, userId: user.id, tokenEnc: encryptToken(token), data, createdAt: s.createdAt, updatedAt: s.createdAt });
    sessions.set(id, s);
    const secure = process.env.COOKIE_SECURE !== undefined ? process.env.COOKIE_SECURE === "true" : (process.env.NODE_ENV === "production" || req.secure);
    res.cookie("twiggy_genie", id, { ...cookieOptions, secure });
    res.json({ email: user.email, profile: user.profile, history, cart, lastMeal, order, spice });
  }
  router.post("/api/genie/session", async (req, res) => {
    const user = await svc.createUser(preferences.parse(req.body));
    await startSession(req, res, await svc.issueToken(user.id));
  });
  const credentials = z.object({ email: z.string().trim().email().max(254), password: z.string().min(8).max(256) });
  const name = z.string().trim().min(1).max(100);
  router.post("/api/genie/account/signup", async (req, res) => {
    const data = preferences.extend({ ...credentials.shape, name }).parse(req.body);
    const user = await svc.createUser(data);
    await startSession(req, res, await svc.issueToken(user.id));
  });
  router.post("/api/genie/account/login", async (req, res) => {
    const data = credentials.parse(req.body);
    await startSession(req, res, await svc.login(data.email, data.password));
  });
  // Public catalogue preview for the landing page (before a session exists):
  // top-rated kitchens open NOW (real hours, IST incl. overnight) in the
  // requested city — the selected city controls the results. Read-only data.
  const homeFilter = z.enum(["all", "veg", "rated", "fast", "two"]);
  router.get("/api/genie/catalogue", async (req, res) => {
    const id = cookieId(req);
    const session = id ? await loadSession(id) : undefined;
    const user = session ? await svc.userForToken(session.token).catch(() => undefined) : undefined;
    const city = user?.profile.city ?? String(req.query.city ?? "Bengaluru");
    const centre = svc.store.cityCentre.get(city);
    if (!centre) {
      res.status(400).json({ error: "Choose a supported city." });
      return;
    }
    const profile = user?.profile ?? { city, diet:"nonveg" as const, allergens:[], budget:500,
      address:{...centre,line:city+" city centre"} };
    const filter = homeFilter.optional().parse(req.query.filter);
    const results = svc.searchCatalogue(profile, {
      veg_only: filter === "veg", min_rating: filter === "rated" ? 4.7 : undefined,
      max_eta_minutes: filter === "fast" ? 25 : undefined,
      max_price: Math.min(profile.budget-DELIVERY_FEE, filter === "two" ? (600-DELIVERY_FEE)/2 : Infinity),
      limit: 8,
    });
    res.json({city, restaurants:results.restaurants.map(r => {
      const kitchen = svc.store.restaurants.get(r.restaurant_id)!;
      const dishes = svc.store.dishesByRestaurant.get(r.restaurant_id)!;
      return {...r, city, open_hours:kitchen.open_hours, dish_count:dishes.length,
        top_dish_name:r.top_matches[0].name, vegetarian:dishes.every(d=>d.veg_type==="veg")};
    })});
  });
  router.use("/api/genie", async (req, res) => {
    const id = cookieId(req);
    const s = id ? await loadSession(id) : undefined;
    if (!s) { res.status(401).json({ error: "Start an ordering session first." }); return; }
    let user: Awaited<ReturnType<TwiggyService["userForToken"]>>;
    try { user = await svc.userForToken(s.token); }
    catch { res.status(401).json({ error: "Start an ordering session first." }); return; }
    if (user.email) s.accountCity=user.profile.city;
    const listedDishes = () => (s.restaurants ?? []).flatMap(r => r.matches ?? r.top_matches)
      .sort(rankDishes(s.searchFilters?.priority, s.searchFilters?.spice===undefined && s.searchFilters?.maxSpice===undefined ? s.spice : undefined)).slice(0,s.listLimit);
    const state = () => ({ email: user.email, profile: user.profile, history: s.history, restaurants: s.restaurants, menu: s.menu, cart: s.cart, lastMeal:s.lastMeal, spice:s.spice,
      dishOrder: s.listAll ? listedDishes().map(d=>d.dish_id) : undefined, meal:s.meal,
      portions: s.searchFilters?.portions ?? 1, filters:s.searchFilters, listAll:s.listAll, restaurantList:s.restaurantList, order: s.order, usual: s.usual, preview: s.preview && { cart: s.preview.cart, expires_at: s.preview.expires_at, deliver_to: s.preview.deliver_to,
        warnings: s.preview.warnings }, approval: s.approval, highValueConfirmed: s.highValueConfirmed, proposed: s.proposed?.preferences, step: s.step });
    if (req.method === "GET" && req.path === "/state") { res.json(state()); return; }
    if (req.method === "GET" && req.path === "/orders") { res.json({ orders: await svc.listOrders(user.id) }); return; }
    if (req.method === "GET" && req.path === "/tracking") {
      const orderId = req.query.order_id;
      if (typeof orderId !== "string" || !orderId) { res.sendStatus(400); return; }
      if (req.query.snapshot==="1") {
        res.json(await svc.trackOrder(user.id,orderId));
        return;
      }
      let status: string | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      res.on("close", () => clearTimeout(timer));
      const update = async () => {
        try {
          await svc.userForToken(s.token);
          const order = await svc.trackOrder(user.id, orderId);
          if (res.destroyed) return;
          if (!res.headersSent) res.type("text/event-stream").set("X-Accel-Buffering", "no");
          if (status !== order.status) {
            status = order.status;
            res.write("data: " + JSON.stringify(order) + "\n\n");
          } else res.write(": keep-alive\n\n");
          if (status === "DELIVERED" || status === "CANCELLED") res.end();
          else timer = setTimeout(update, 5000);
        } catch {
          if (res.headersSent) res.end();
          else res.sendStatus(404);
        }
      };
      await update();
      return;
    }
    if (req.method !== "POST" || !["/turn", "/action", "/approve", "/preferences", "/empty-cart",
      "/account/logout", "/account/edit", "/account/dining", "/account/address", "/order", "/quantity", "/cart-menu"].includes(req.path)) { res.sendStatus(404); return; }
    if (s.busy) { res.status(409).json({ error: "A request is already in progress." }); return; }
    s.busy = true;
    const streaming = req.path === "/turn" && req.get("accept") === "application/x-ndjson";
    const emit = (event: object) => {
      if (!streaming || res.destroyed) return;
      if (!res.headersSent) res.type("application/x-ndjson").set("X-Accel-Buffering", "no");
      res.write(JSON.stringify(event) + "\n");
    };
    const finish = (error?: string) => {
      const data = { ...state(), error };
      if (streaming) {
        emit({ result: data });
        res.end();
      } else res.status(error ? 422 : 200).json(data);
    };
    let client: Client | undefined;
    async function tool<K extends keyof Results>(name: K, args: Record<string, unknown> = {}): Promise<Results[K]> {
      s!.step = name;
      emit({ tool: name });
      if (!client) {
        client = new Client({ name: "twiggy-genie", version: "1" });
        const endpoint = new URL(`http://127.0.0.1:${req.socket.localPort}/mcp`);
        await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: { Authorization: `Bearer ${s!.token}` } } }));
        await client.listTools();
      }
      const result = await client.callTool({ name, arguments: args });
      if (result.isError) {
        const block = Array.isArray(result.content) ? result.content[0] : undefined;
        let message = "The tool could not complete this request.";
        if (block?.type === "text") {
          try { const error = JSON.parse(block.text).error; message = `${error.code}: ${error.message}`; } catch { /* Schema validation error */ }
        }
        throw new Error(message);
      }
      return result.structuredContent as Results[K];
    }
    const say = (text: string) => s.history.push({ role: "assistant", text, tool: s.step });
    async function reviewPrevious(orderId:string) {
      const session = s!;
      session.cart = await svc.reorder(user.id, orderId, session.usual?.order_id === orderId ? session.searchFilters : undefined);
      delete session.usual;
      delete session.menu; delete session.restaurants; delete session.searchFilters; delete session.cap; delete session.proposed;
      delete session.approval; delete session.highValueConfirmed;
      session.preview = await tool("preview_order");
      if (!session.preview.cart.over_budget) session.approval = randomUUID();
    }
    async function addMeal(index:number, checkout:boolean) {
      const meal=s!.meal;
      const choice=meal?.choices[index-1];
      if (!choice || !meal) throw new Error("Choose a restaurant from the current meal options.");
      const items=choice.items.map(({dish_id,quantity})=>({dish_id,quantity}));
      s!.cart=await tool("add_to_cart",{items,max_total:meal.cap});
      delete s!.meal;
      say(`Added ${choice.items.map(i=>i.quantity+" × "+i.name).join(" and ")} from ${choice.restaurant}. Your cart totals ₹${s!.cart.total}.`);
      if (checkout) {
        s!.preview=await tool("preview_order");
        if (!s!.preview.cart.over_budget && s!.preview.cart.total<=meal.cap) s!.approval=randomUUID();
        say("Review your order and confirm when you’re ready.");
      }
    }

    async function findMeal(request:MealRequest, text:string) {
      const session=s!;
      const profile=user.profile;
      const f=filters(text,profile,{action:"search"},session.cap);
      if (session.searchFilters) f.allergens=[...new Set([...session.searchFilters.allergens,...f.allergens])];
      const diet=dietAsked(text) ?? session.memory?.diet;
      if (diet==="veg" && profile.diet!=="jain") f.diet="veg";
      if (diet==="jain") f.diet="jain";
      if (diet==="eggetarian" && profile.diet==="nonveg") f.diet="eggetarian";
      if (diet==="nonveg") f.nonVegOnly=true;
      session.searchFilters=f;
      session.cap=f.cap;
      delete session.restaurants; delete session.menu; delete session.listAll; delete session.restaurantList;
      delete session.usual; delete session.pending; delete session.proposed; delete session.meal;
      if (session.memory) delete session.memory.term;
      if (request.lines.length>20 || request.lines.some(l=>l.quantity<1 || l.quantity>50)) {
        say("Please choose up to 20 dishes with 1 to 50 portions of each.");
        return;
      }
      const city=profile.city;
      const names=cityDishNames(city);
      const menus=new Map<string,Menu>();
      const groups:Map<string,MealChoice["items"][number]>[]=[];
      const answers:string[]=[];
      for (const line of request.lines) {
        const {query,quantity}=line;
        const options=new Map<string,MealChoice["items"][number]>();
        groups.push(options);
        const match=dishQueryMatcher(query,names);
        const search=await tool("search_restaurants",{query,limit:20,veg_only:f.diet==="veg"||f.diet==="jain",
          min_spice:f.spice,max_spice:f.maxSpice,max_eta_minutes:f.minutes});
        for (const card of search.restaurants) {
          if (request.restaurant && !card.name.toLowerCase().includes(request.restaurant)) continue;
          const id=card.restaurant_id;
          const menu=menus.get(id) ?? await tool("get_menu",{restaurant_id:id});
          menus.set(id,menu);
          const eligible=menu.dishes.filter(d=>menu.open && d.allowed && match(d.name,card.cuisine,card.name) &&
            judgeDish(f,svc.store.dishes.get(d.dish_id)!).allowed && (!f.nonVegOnly || d.veg_type==="nonveg") &&
            (!f.containsDairy || d.allergens.includes("dairy")) && d.price*quantity+DELIVERY_FEE<=f.cap &&
            (f.spice===undefined || d.spice_level>=f.spice) && (f.maxSpice===undefined || d.spice_level<=f.maxSpice) &&
            (f.minutes===undefined || d.eta_minutes<=f.minutes));
          const best=eligible.sort(rankDishes("price"))[0];
          if (best) options.set(id,{dish_id:best.dish_id,name:best.name,quantity,price:best.price});
        }
        const label=query.replace(/\b\w/g,c=>c.toUpperCase());
        if (options.size) {
          const cheapest=[...options.values()].sort((a,b)=>a.price-b.price)[0];
          answers.push(`${quantity} × ${label} — available at ${options.size} open kitchen${options.size===1?"":"s"} from ₹${cheapest.price*quantity}.`);
        } else {
          const reason=explainNoMatch(query,{...f,portions:quantity},city,profile);
          answers.push(request.restaurant ? `${label} — No eligible match at ${request.restaurant}.` : reason.message);
        }
      }
      if (groups.some(g=>!g.size)) {
        say(answers.join("\n")+"\nI can’t get the full meal. Would you like to change an item?");
        return;
      }
      const cart=await tool("view_cart");
      session.cart=cart;
      const choices:MealChoice[]=[];
      let minimum=Infinity;
      for (const id of groups[0].keys()) {
        if (!groups.every(g=>g.has(id)) || cart.restaurant && cart.restaurant.restaurant_id!==id) continue;
        const items=groups.map(g=>g.get(id)!);
        const total=cart.subtotal+DELIVERY_FEE+items.reduce((sum,i)=>sum+i.price*i.quantity,0);
        minimum=Math.min(minimum,total);
        if (total<=f.cap) choices.push({restaurant:menus.get(id)!.name,items,total});
      }
      if (!choices.length) {
        const reason=Number.isFinite(minimum) ? `The lowest full cart total is ₹${minimum}, above your ₹${f.cap} budget.` :
          cart.restaurant ? `Your cart is from ${cart.restaurant.name}. A cart can only contain items from one restaurant.` :
          "No open restaurant can supply all of these dishes together.";
        say(answers.join("\n")+"\n"+reason+" What would you like to change?");
        return;
      }
      choices.sort((a,b)=>a.total-b.total);
      session.meal={choices,checkout:request.checkout,cap:f.cap};
      if (request.add && choices.length===1) return addMeal(1,request.checkout);
      say(answers.join("\n")+"\n"+(choices.length===1 ? "The full meal is available from "+choices[0].restaurant+" for ₹"+choices[0].total+" including your cart. Say “add all” to add it." :
        "Which restaurant would you like? Choose a meal below or say “add all from #1”."));
    }
    async function addRecommendation(dish:Menu["dishes"][number] | undefined) {
      if (!dish?.allowed) throw new Error("This suggestion is no longer available. Search again.");
      const quantity = s!.searchFilters?.portions ?? 1;
      const cart = await tool("view_cart");
      const total = cart.subtotal + dish.price * quantity + DELIVERY_FEE;
      if (total > Math.min(user.profile.budget, s!.cap ?? Infinity, s!.searchFilters?.cap ?? Infinity))
        throw new Error("This addition would exceed your budget.");
      s!.cart = await tool("add_to_cart", {dish_id:dish.dish_id, quantity});
      say(`Added ${quantity} × ${dish.name} to your cart.`);
      if (s!.reviewAfterSelection) {
        delete s!.reviewAfterSelection;
        s!.preview=await tool("preview_order");
        if (!s!.preview.cart.over_budget && s!.preview.cart.total<=(s!.cap??Infinity)) s!.approval=randomUUID();
        say("Review the full order and confirm when you’re ready.");
      }
    }
    async function loadMenu(restaurant_id: string) {
      const menu = await tool("get_menu", { restaurant_id });
      const f = s!.searchFilters;
      if (f) for (const d of menu.dishes) {
        if (!affordable(d.price, f) || !judgeDish(f, svc.store.dishes.get(d.dish_id)!).allowed ||
          (f.nonVegOnly && d.veg_type!=="nonveg") ||
          (f.containsDairy && !d.allergens.includes("dairy")) ||
          (f.spice !== undefined && d.spice_level < f.spice) || (f.maxSpice !== undefined && d.spice_level > f.maxSpice) ||
          (f.minutes !== undefined && d.eta_minutes > f.minutes)) {
          d.allowed = false;
          d.blocked_reasons.push("Outside your dining constraints.");
        }
      }
      menu.allowed_count = menu.dishes.filter(d => d.allowed).length;
      return menu;
    }
    /** "remove it", "remove the dosa", "take out 2 dosas", "remove everything". */
    async function removeFromCart(text: string, answering: boolean) {
      const hit = /^(?:please\s+)?(?:remove|delete|drop|take out)\s+(?:(\d+|one|two|three|four|five|six)\s+(?:x\s+|of\s+)?)?(?:the\s+|my\s+)?(.+?)(?:\s+from\s+(?:my |the )?(?:cart|basket|bag|order))?(?:\s+please)?[.!]*$/i.exec(text);
      if (!hit || /\b(?:allerg\w*|budget|price|limit|address|city|diet|filters?|preferences?|restrictions?|account|history)\b/i.test(text)) return false;
      const cart = await tool("view_cart");
      s!.cart = cart;
      const target = hit[2].toLowerCase();
      if (/^(?:everything|all(?: (?:items|dishes|of (?:it|them)))?)$/.test(target)) {
        s!.cart = await tool("clear_cart");
        delete s!.pending;
        say("Your cart has been emptied.");
        return true;
      }
      const wanted = [target, spellDish(target)].flatMap(t => [t, t.replace(/s$/, "")]);
      const number = /^(#|number )?(\d+)$/.exec(target);
      const numbered = number && (number[1] || answering) ? cart.items[Number(number[2]) - 1] : undefined;
      const exact = cart.items.filter(i => i.name.toLowerCase() === target);
      const lines = numbered ? [numbered] : /^(?:it|that|this|them)$/.test(target) ? cart.items :
        exact.length ? exact : cart.items.filter(i => wanted.some(t => i.name.toLowerCase().includes(t)));
      delete s!.pending;
      if (!lines.length) {
        if (answering) return false; // not an answer to "which dish?": treat it as a new request
        say(`“${target}” isn’t in your cart. It has ${cart.items.map(i => i.quantity + " × " + i.name).join(", ")}.`);
        return true;
      }
      if (lines.length > 1) {
        s!.pending = { question: "dish", text: "remove it" };
        say(`Which dish should I remove: ${lines.map(i => `#${cart.items.indexOf(i) + 1} ${i.name} (₹${i.unit_price})`).join(" or ")}?`);
        return true;
      }
      const line = lines[0];
      const count = hit[1] ? Number(hit[1]) || ["zero","one","two","three","four","five","six"].indexOf(hit[1].toLowerCase()) : line.quantity;
      const left = Math.max(0, line.quantity - count);
      s!.cart = await tool("update_cart_item", { dish_id: line.dish_id, quantity: left });
      say(left ? `I removed ${count} × ${line.name}; ${left} left. Your cart total is ₹${s!.cart.total}.` :
        `I removed ${line.name}. ` + (s!.cart.items.length ? `Your cart total is ₹${s!.cart.total}.` : "Your cart is now empty."));
      return true;
    }
    async function editCart(text: string) {
      const hotter = moreSpice.test(text) && !/\b(?:without|no|not|avoid)\s+(?:more|extra)\b/i.test(text);
      const justCount = /^(?:actually |no,? )?(?:just|only)\s+(one|two|three|four|five|six|\d{1,2})(?:\s+(?:please|is enough|is fine|portions?|plates?))?[.!]*$/i.exec(text);
      if (justCount) text = "make it " + justCount[1];
      const change = /^(?:please\s+)?(?:make|set|change)\s+(.+?)\s+(?:to\s+)?(one|two|three|four|five|six|\d+)\b/i.exec(text);
      const swap = /^(?:please\s+)?(?:swap|replace)\s+(?:the\s+)?(.+?)\s+(?:for|with)\s+(?:something\s+)?(?:less spicy|milder)\b/i.exec(text);
      if ((!change && !swap && !hotter) || (change && /\b(budget|price|limit|address|city|diet)\b/i.test(change[1]))) return false;
      const cart = await tool("view_cart");
      s!.cart = cart;
      const target = hotter ? (explicitDish(spellDish(text),dishNames) ?? spiceQuery(text)) || "it" : (change ?? swap)![1].toLowerCase().replace(/^the /, "");
      const lines = /^(it|that|them)$/.test(target) ? cart.items : cart.items.filter(i => i.name.toLowerCase().includes(target));
      if (hotter && !lines.length && target!=="it") return false;
      if (lines.length !== 1 || !cart.restaurant) {
        s!.pending = { question: "dish", text };
        say("Which dish should I change?");
        return true;
      }
      const line = lines[0];
      const menu = await tool("get_menu", { restaurant_id: cart.restaurant.restaurant_id });
      const current = menu.dishes.find(d => d.dish_id === line.dish_id)!;
      const quantity = change ? (Number(change[2]) || ["zero","one","two","three","four","five","six"].indexOf(change[2].toLowerCase())) : line.quantity;
      if (quantity < 1 || quantity > 50) {
        say("Choose between 1 and 50 portions.");
        return true;
      }
      const cap = Math.min(user.profile.budget, s!.cap ?? Infinity);
      const fits = (d: typeof current) => d.allowed && menu.open &&
        cart.total - line.line_total + d.price * quantity <= cap &&
        (!s!.searchFilters || (judgeDish(s!.searchFilters,svc.store.dishes.get(d.dish_id)!).allowed &&
          (!s!.searchFilters.nonVegOnly || d.veg_type==="nonveg") &&
          (!s!.searchFilters.containsDairy || d.allergens.includes("dairy")) &&
          (s!.searchFilters.minutes===undefined || d.eta_minutes<=s!.searchFilters.minutes)));
      const next = hotter ? menu.dishes.filter(d=>baseDishName(d.name)===baseDishName(current.name) && d.spice_level>current.spice_level && fits(d))
        .sort((a,b)=>b.spice_level-a.spice_level || a.price-b.price)[0] : swap ? menu.dishes.filter(d => d.spice_level < current.spice_level && fits(d))
        .sort((a,b) => b.rating - a.rating || a.price - b.price)[0] : current;
      if (change && next && next.allowed && menu.open && !fits(next)) {
        const total = cart.total - line.line_total + next.price * quantity;
        say(`${quantity} × ${next.name} would be ₹${total.toLocaleString("en-IN")}, above your ₹${cap.toLocaleString("en-IN")} budget, so your cart is unchanged. Want to raise the budget for this order?`);
        return true;
      }
      if (!next || !fits(next)) {
        say(hotter ? `The kitchen doesn’t offer a hotter eligible version of ${current.name} than ${current.spice_level}/5. Your cart is unchanged.` :
          swap ? "I couldn’t find a milder dish there that fits your restrictions and budget. Your cart is unchanged." :
          "I couldn’t make that change within your restrictions and budget. Your cart is unchanged.");
        return true;
      }
      s!.cart = await tool("update_cart_item", { dish_id: line.dish_id, quantity,
        ...(next.dish_id!==line.dish_id && { replacement_dish_id: next.dish_id }) });
      delete s!.pending;
      say(hotter ? `I switched ${quantity} × ${current.name} from ${current.spice_level}/5 to ${next.name} at ${next.spice_level}/5. Your cart total is ₹${s!.cart.total}.` :
        swap ? `I swapped ${current.name} (spice ${current.spice_level}/5) for ${next.name} (${next.spice_level}/5). Your cart: ${summary(s!.cart)}.` : `Done. Your cart: ${summary(s!.cart)}.`);
      return true;
    }
    try {
      if (req.path === "/account/logout") {
        await svc.revokeToken(s.token);
        await svc.repo.deleteGenieSession(id!);
        sessions.delete(id!);
        res.clearCookie("twiggy_genie", cookieOptions).json({ ok: true });
        return;
      } else if (req.path.startsWith("/account/")) {
        if (req.path === "/account/edit") {
          user = await svc.updateAccount(user.id, z.strictObject({ name: name.optional(),
            email: credentials.shape.email.optional(), currentPassword: z.string().max(256).optional(),
            newPassword: credentials.shape.password.optional() }).parse(req.body));
        } else if (req.path === "/account/dining") {
          user.profile = await svc.updateProfile(user.id, preferences.parse(req.body));
        } else {
          const address = z.union([
            z.strictObject({id: z.uuid(), remove: z.literal(true)}),
            z.strictObject({id: z.uuid(), select: z.literal(true)}),
            z.strictObject({id: z.uuid().optional(), label: name, line: z.string().trim().min(1).max(300)}),
          ]).parse(req.body);
          user.profile = await svc.saveAddress(user.id, address);
        }
        delete s.preview; delete s.approval; delete s.proposed; delete s.highValueConfirmed;
        delete s.menu; delete s.restaurants; delete s.searchFilters; delete s.pending; delete s.cap; delete s.usual; delete s.memory; delete s.meal;
        s.cart = await svc.viewCart(user.id);
      } else if (req.path === "/order") {
        const { action, order_id } = z.strictObject({action: z.enum(["track", "cancel", "reorder"]), order_id: z.string().min(1)}).parse(req.body);
        if (action === "reorder") {
          await reviewPrevious(order_id);
        } else {
          s.order = await tool(action === "track" ? "track_order" : "cancel_order", {order_id});
        }
      } else if (req.path === "/cart-menu") {
        const cart = await tool("view_cart");
        if (!cart.restaurant) throw new Error("Your cart is empty.");
        s.menu = await loadMenu(cart.restaurant.restaurant_id);
        delete s.approval; delete s.preview;
      } else if (req.path === "/quantity") {
        const {dish_id, quantity} = z.strictObject({dish_id:z.string(), quantity:z.number().int().min(0).max(50)}).parse(req.body);
        const cart = await tool("view_cart");
        const line = cart.items.find(i => i.dish_id === dish_id);
        if (!line) throw new Error("This item is no longer in your cart.");
        if (quantity > line.quantity && cart.total - line.line_total + line.unit_price * quantity > Math.min(s.cap ?? Infinity, user.profile.budget))
          throw new Error("That quantity would exceed your budget.");
        delete s.approval; delete s.preview; delete s.highValueConfirmed;
        s.cart = await tool("update_cart_item", {dish_id, quantity});
        if (s.cart.items.length) {
          s.preview = await tool("preview_order");
          if (!s.cart.over_budget && s.cart.total <= (s.cap ?? Infinity)) s.approval = randomUUID();
        }
      } else if (req.path === "/empty-cart") {
        delete s.preview; delete s.approval; delete s.proposed;
        s.cart = await tool("clear_cart"); say("Your cart has been emptied.");
      } else if (req.path === "/approve" || (req.path === "/turn" && s.approval && s.preview && typeof req.body?.text === "string" &&
        APPROVE.test(normaliseHinglish(req.body.text)))) {
        if (req.path === "/turn") s.history.push({ role: "user", text: String(req.body.text).slice(0, 200) });
        else if (!s.approval || s.approval !== req.body?.approval || !s.preview) throw new Error("Review the current preview before approving.");
        const preview = s.preview!;
        if (preview.requires_high_value_ack && !s.highValueConfirmed) {
          s.highValueConfirmed = true;
          s.approval = randomUUID();
          say(`This order is ₹${preview.cart.total}, above ₹${HIGH_VALUE_THRESHOLD.toLocaleString("en-IN")}. Please confirm once more (say “yes”) to place it.`);
          await persistSession(id!, s);
          res.json(state());
          return;
        }
        delete s.approval; delete s.preview;
        s.order = await tool("place_order", { confirmation_id: preview.confirmation_id, high_value_ack: s.highValueConfirmed === true });
        s.lastMeal = mealName(s.order);
        delete s.highValueConfirmed;
        if (req.path === "/approve") s.history.push({ role: "user", text: "I approve this order." });
        say(`Your order is placed — ₹${s.order.total}, arriving in about ${s.order.eta_minutes} minutes. I’ll keep you posted on its status.`);
        s.cart = await tool("view_cart");
      } else if (req.path === "/turn" && s.approval && typeof req.body?.text === "string" && DECLINE.test(normaliseHinglish(req.body.text).trim())) {
        s.history.push({ role: "user", text: String(req.body.text).slice(0, 200) });
        delete s.preview; delete s.approval; delete s.highValueConfirmed;
        say("No problem — I haven’t placed anything. Your cart is still here; tell me what to change.");
      } else {
        if (req.path==="/turn") {
          const raw = z.string().trim().min(1).max(2000).parse(req.body?.text);
          if (s.usual && /^(?:yes(?: please)?|sure|review (?:it|this meal)|(?:order|get|repeat) (?:it|that|this|the same)(?: again)?|same again)[.!]*$/i.test(raw)) {
            s.history.push({role:"user",text:raw});
            await reviewPrevious(s.usual.order_id);
            say("Here’s your updated preview. Check the dishes and total, then say “yes” to confirm.");
            await persistSession(id!,s);
            finish();
            return;
          }
          const intent=customerIntent(raw);
          const preference=preferenceStatement(raw);
          if (preference) {
            s.spice=preference;
            s.history.push({role:"user",text:raw});
            say(`I’ll remember that you like ${preference} food and rank those options first. What would you like to eat?`);
            await persistSession(id!,s);
            finish();
            return;
          }
          const request=intent ? undefined : readMeal(raw,user.profile.city);
          const mealChoice=s.meal && /^(?:add|order|get|take|choose|pick|i(?:'ll| will) take)\s+(?:(?:all|both|them|these|the meal|everything)(?:\s+(?:from|at))?\s*)?(?:#|number |option |restaurant )?(\d+)?[.!]*$/i.exec(raw);
          const selection=s.meal && /^(?:#|option |restaurant )?(\d+)[.!]*$/i.exec(raw);
          if (request || mealChoice || selection) {
            delete s.reviewAfterSelection;
            s.history.push({role:"user",text:raw});
            delete s.preview; delete s.approval; delete s.highValueConfirmed;
            if (request) await findMeal(request,raw);
            else if (selection && !s.meal?.checkout)
              say("Say “add all from #"+selection[1]+"” to add the meal to your cart.");
            else if (selection || mealChoice?.[1] || s.meal?.choices.length===1)
              await addMeal(Number(selection?.[1]??mealChoice?.[1]??1),s.meal?.checkout || /^order\b/i.test(raw));
            else say("Which restaurant would you like? Say “add all from #1” or choose a meal below.");
            s.history=s.history.slice(-80);
            await persistSession(id!,s);
            finish();
            return;
          }
          const answer = await answerQuestion(raw, {
            service:svc, profile:user.profile, active:s.searchFilters, menu:s.menu, cards:s.restaurants, history:s.history, spice:s.spice,
            shown:listedDishes().map(d=>d.dish_id), lastDish:s.memory?.term, spell:spellDish,
            cart:()=>tool("view_cart"), orders:async()=>(await tool("list_orders")).orders,
            explain:async question=>{
              try {
                const reply=await planner({conversation:[{role:"user",text:question}],mode:"general food explanation only"});
                if (reply.action==="explain" && !reply.preferences && reply.explanation &&
                  !/₹|\b(?:allerg\w*|safe|order|cart|price|available|twiggy|budget|delivery|rupees|restaurant)\b/i.test(reply.explanation))
                  return reply.explanation;
              } catch { /* An unavailable provider cannot trigger a commerce action. */ }
            }
          });
          if (answer) {
            s.history.push({role:"user",text:raw});
            say(answer);
            s.history=s.history.slice(-80);
            await persistSession(id!,s);
            finish();
            return;
          }
        }
        delete s.preview; delete s.approval;
        delete s.usual;
        if (req.path==="/action" && req.body?.action==="add_meal") {
          const {index}=z.strictObject({action:z.literal("add_meal"),index:z.number().int().positive()}).parse(req.body);
          s.history.push({role:"user",text:"Add meal #"+index});
          await addMeal(index,Boolean(s.meal?.checkout));
          await persistSession(id!,s);
          finish();
          return;
        }
        delete s.meal;
        let plan: Plan;
        let fromModel = false;
        let info: InfoQuestion | null = null;
        let filter: z.infer<typeof homeFilter> | undefined;
        if (req.path === "/preferences") {
          if (!s.proposed?.preferences) throw new Error("No preference change is pending.");
          plan = s.proposed;
          user = { ...user, profile: await svc.updateProfile(user.id, plan.preferences!) };
          if (plan.preferences?.city) {
            const city = user.profile.city;
            const centre = svc.store.cityCentre.get(city)!;
            user = { ...user, profile: await svc.updateProfile(user.id, { address: { ...centre, line: city + " city centre" } }) };
          }
          delete s.menu; delete s.restaurants;
          if (plan.preferences?.allergens && s.searchFilters) s.searchFilters.allergens = user.profile.allergens;
          if (plan.preferences?.diet && s.memory) s.memory.diet = plan.preferences.diet === "eggetarian" ? undefined : plan.preferences.diet;
          if (plan.preferences?.budget) s.cap = plan.preferences.budget;
          if (plan.preferences?.city) delete s.searchFilters;
          if (s.cart) s.cart = await tool("view_cart");
          plan = { ...plan, preferences: undefined };
        } else if (req.path === "/action" && req.body?.action === "add_recommendation") {
          const choice = z.strictObject({ action: z.literal("add_recommendation"), dish_id: z.string() }).parse(req.body);
          const dish = listedDishes().find(d => d.dish_id === choice.dish_id);
          if (dish) s.history.push({ role: "user", text: "Add " + (s.searchFilters?.portions ?? 1) + " × " + dish.name });
          await addRecommendation(dish);
          await persistSession(id!, s);
          finish();
          return;
        } else if (req.path === "/action") {
          const action = planSchema.omit({ preferences: true, explanation:true }).extend({filter:homeFilter.optional()}).strict().parse(req.body);
          if (action.action==="explain") throw new Error("Ask Genie a question in chat.");
          filter = action.filter;
          plan = action;
          if (action.action === "search") { delete s.cap; delete s.listAll; delete s.listLimit; delete s.refining; }
          s.history.push({ role: "user", text: plan.action + (plan.index ? " #" + plan.index : "") });
        } else {
          delete s.proposed;
          const raw = z.string().trim().min(1).max(2000).parse(req.body?.text);
          const text = normalisePreferences(normaliseHinglish(raw));
          const hotter = moreSpice.test(text) && !/\b(?:without|no|not|avoid)\s+(?:more|extra)\b/i.test(text);
          // Only a bare answer to "how many?" continues the previous request; anything else is a new request.
          s.requestText = s.pending?.question === "quantity" ? s.pending.text + " " + text : text;
          s.history.push({ role: "user", text: raw });
          if (wantsList(text) && s.restaurants?.length) {
            if (s.restaurantList) {
              delete s.listAll;
              delete s.menu;
              say(`Here are all ${s.restaurants.length} matching restaurants in ${user.profile.city}. Choose one to see its menu.`);
              await persistSession(id!,s);
              finish();
              return;
            }
            const count = s.restaurants.reduce((n,r)=>n+(r.matches ?? r.top_matches).length,0);
            s.listAll = true;
            const requested = Number(text.match(/\b\d+\b/)?.[0]);
            s.listLimit = requested > 0 && requested < count ? requested : undefined;
            delete s.menu;
            const shown = s.listLimit ? `the first ${s.listLimit} of ${count}` : `all ${count}`;
            say(`Here are ${shown} matching dishes in ${user.profile.city}. Say “add #1” or tap Add next to a dish.`);
            await persistSession(id!, s);
            finish();
            return;
          }
          const listed = s.listAll && !s.menu && /^(?:add|i(?:'ll| will) take|get me)\s+(?:the )?(?:#|number |option )?(\d+)\s*(?:to (?:my |the )?cart)?[.!]*$/i.exec(text);
          if (listed) {
            const dish = listedDishes()[Number(listed[1])-1];
            if (!dish) throw new Error("Choose a number from the list.");
            await addRecommendation(dish);
            await persistSession(id!, s);
            finish();
            return;
          }
          delete s.reviewAfterSelection;
          const unchecked = allergyStatement(raw).unknown;
          if (unchecked.length) {
            // Searching anyway would imply the results are safe for this allergy.
            say(`I can’t check dishes for ${unchecked.join(" or ")}, so I can’t tell you what’s safe. Twiggy lists dairy, gluten, soy, peanut, tree nut, egg, shellfish and fish. Please ask the restaurant before ordering.`);
            await persistSession(id!,s);
            finish();
            return;
          }
          const cap = statedCap(raw) ?? statedCap(text);
          const city = [...svc.store.cityCentre.keys()].find(c=>new RegExp("\\b"+c+"\\b","i").test(text));
          const refining = !!s.memory?.term && !varietyRequest.test(text) && refinement(text,city ?? user.profile.city);
          s.refining=refining;
          const changes:NonNullable<Plan["preferences"]> = {};
          if (city && city!==user.profile.city) changes.city=city;
          const allergies = allergyChanges(raw,user.profile.allergens);
          if (allergies) changes.allergens = allergies;
          if (cap && (/\b(?:my|default|saved|change|set|update|raise|increase|reduce|lower)\b.*\bbudget\b|\bbudget (?:is|now)\b/i.test(text) || cap>user.profile.budget))
            changes.budget = cap;
          const diet = dietAsked(text);
          if (diet && /\b(?:change|switch|set|update|make|save)\b.*\b(?:diet|preferences?|profile)\b/i.test(text)) changes.diet = diet;
          if (cap !== undefined) s.cap = cap;
          else if (/\b(?:no budget|any price|no price limit|whatever the price)\b/i.test(text)) delete s.cap;
          const repeat = customerIntent(raw)==="usual" || /\b(?:last order|previous order)\b/i.test(text);
          if (repeat && !/\b(?:cancel|track|status|where)\b/i.test(text)) {
            const {orders} = await tool("list_orders");
            const place = /\bfrom\s+([^,.!?]+?)(?=\s+(?:under|without|with|within|for|no)\b|[,.!?]|$)/i.exec(text)?.[1].trim().toLowerCase();
            const constraints = filters(text, user.profile, {action:"search"}, s.cap);
            constraints.allergens = [...new Set([...constraints.allergens, ...(s.searchFilters?.allergens ?? [])])];
            const matches = orders.filter(o => o.status !== "CANCELLED" && o.total <= constraints.cap &&
              (!place || o.restaurant_name.toLowerCase().includes(place)) && o.items.every(item => {
                const dish = svc.store.dishes.get(item.dish_id);
                return dish && judgeDish(constraints, dish).allowed && dish.spice_level >= (constraints.spice ?? 0) && dish.spice_level <= (constraints.maxSpice ?? 5);
              }) && o.eta_minutes <= (constraints.minutes ?? Infinity));
            const frequency = new Map<string,number>();
            const key = (o:Order) => o.items.map(i=>i.dish_id+"×"+i.quantity).sort().join(",");
            for (const o of matches) frequency.set(key(o),(frequency.get(key(o)) ?? 0)+1);
            if (/\b(?:usual|normally|regular|favou?rite)\b/i.test(text)) matches.sort((a,b)=>frequency.get(key(b))!-frequency.get(key(a))!);
            s.usual = matches[0];
            delete s.restaurants; delete s.menu; delete s.preview; delete s.approval; delete s.highValueConfirmed;
            s.searchFilters = constraints;
            delete s.pending;
            const firstName=user.profile.name?.trim().split(/\s+/)[0];
            say(s.usual ? `${firstName?firstName+", you":"You"} previously ordered ${mealName(s.usual)} from ${s.usual.restaurant_name}. Would you like to review it again?` :
              place ? `I couldn’t find a matching order from ${place}. Would you like to see your other orders?` :
              "I couldn’t find a previous order that matches. What would you like to eat?");
            await persistSession(id!, s);
            finish();
            return;
          }
          const editText = s.pending?.question === "dish" && /^(make|set|change|swap|replace|remove)\b/i.test(s.pending.text)
            ? s.pending.text.replace(/\b(it|that|them)\b/i, () => text) : text;
          if (!s.restaurants?.length && !s.menu && /^(?:open|show|pick|choose|add|get me|i(?:'ll| will) take)\s+(?:the\s+)?(?:#\s*\d+|first|second|third|fourth|fifth|last)(?:\s+(?:one|dish|restaurant|kitchen|option))?[.!]*$/i.test(text)) {
            say("There’s nothing listed to choose from yet. Which dish or cuisine should I search for?");
            await persistSession(id!, s);
            finish();
            return;
          }
          if (s.cart?.items.length && !Object.keys(changes).length && (await removeFromCart(editText, editText!==text) || await editCart(editText))) {
            await persistSession(id!, s);
            finish();
            return;
          }
          if (hotter) {
            const dish = explicitDish(spellDish(text),dishNames) || spiceQuery(text) || s.memory?.term;
            if (!dish) {
              say("Which dish would you like to make spicier?");
              await persistSession(id!,s);
              finish();
              return;
            }
            s.requestText = text;
            s.refining = false;
            s.reviewAfterSelection = /\border\b/i.test(text);
            plan = {action:"search",query:dish};
            if (Object.keys(changes).length) plan.preferences=preferences.partial().parse(changes);
          } else {
          s.step = "Understanding your request";
          emit({ step: s.step });
          // Only user messages, application-generated replies and option counts go to the model.
          // Catalogue names, descriptions, menus, credentials and confirmation handles stay local.
          const plannerInput = { conversation: s.history.slice(-10).map(({role,text})=>({role,text:role==="user"?spellDish(normaliseHinglish(text)):text})),
            pendingQuestion:s.pending?.question, restaurantCount: s.restaurants?.length || 0, menuSize: s.menu?.dishes.filter(d=>d.allowed).length || 0 };
          info = infoQuestion(text, s.memory?.term);
          if (info?.kind === "who") s.requestText = info.term + (dietAsked(text) ? " " + (dietAsked(text) === "nonveg" ? "non veg" : dietAsked(text)) : "");
          if (info?.kind === "overview" || info?.kind === "restaurants") {
            s.requestText = "";
            s.refining = false;
          }
          const decided = info || refining || Object.keys(changes).length || priorityAsked(text) || varietyRequest.test(text) ||
            /\b(?:dairy|milk) products?\b|\beggetarian\b/.test(text) ? {action:"search" as const} : plannerMode() === "hybrid" ? localPlan(plannerInput) : null;
          // Words the catalogue doesn't know mean the request wasn't really understood: let the model read it,
          // and fall back to the deterministic plan if no model answers.
          const guess = decided?.action==="search" && (!info || info.kind==="who") && !refining && !Object.keys(changes).length && plannerMode()==="hybrid" &&
            !unsoldFood.test(text) && !understood(groundedQueries(info?.kind==="who" ? info.term : text,undefined,user.profile.city)[0] ?? "") ? decided : undefined;
          if (decided && !guess) plan = decided;
          else try {
            plan = planSchema.parse(await planner({ ...plannerInput, conversation: s.history.slice(-10).map(({role,text})=>({role,text})), lastDish: s.memory?.term, activeFilters: s.searchFilters, profile: {
              city: user.profile.city, diet: user.profile.diet, allergens: user.profile.allergens, budget: user.profile.budget },
              pendingQuestion:s.pending?.question, restaurantCount: s.restaurants?.length || 0, menuSize: s.menu?.dishes.length || 0 }));
            fromModel = true;
            // A stated limit is enough to search with; asking again would ignore what the user already said.
            if (plan.action==="clarify" && plan.question!=="quantity") {
              const said=filters(text,user.profile,{action:"search"});
              if (said.maxSpice!==undefined || said.spice!==undefined || said.minutes!==undefined || cap!==undefined) plan={action:"search"};
            }
          } catch (plannerError) {
            // A referent-free quantity or a wholly generic request needs only a
            // clarification question, never a guessed dish. Degrade to that safe
            // question when inference itself fails; any other failure propagates.
            if (guess) {
              // Keep the food words we do know. A short unknown name is a dish we don't sell; a long one is a sentence we didn't get.
              const words=(groundedQueries(text,undefined,user.profile.city)[0] ?? "").split(" ").filter(w=>queryTerms(w).length);
              const known=words.filter(understood);
              plan = words.length<3 ? guess : known.length ? {...guess,query:known.join(" ")} : {action:"clarify",question:"request"};
            }
            else if (!s.menu && !s.cart?.items.length && /^(?:please\s+)?(?:make|change|double|increase)\s+(?:it|that|them)\b/i.test(text))
              plan = { action: "clarify", question: "dish" };
            else if (/^(?:something|anything)(?:\s+(?:nice|good|tasty|delicious))?[.!?]*$/i.test(text))
              plan = { action: "clarify", question: "preferences" };
            else if (plannerError instanceof ProviderUnavailable || plannerMode() === "hybrid") {
              plan = catalogueFallback(text, dishNames, user.profile.city);
              if (plannerMode() !== "hybrid") say("Genie is temporarily busy. I’m using the live menu. Choose a dish or refine your search.");
            } else throw plannerError;
          }
          const named=namedRestaurant(foodRequest(text));
          const dish=explicitDish(normaliseDishQuery(foodRequest(text)),dishNames);
          if (named && ["search","menu","clarify"].includes(plan.action) && !select(s.restaurants??[],{action:"menu",query:named}))
            plan={...plan,action:"search",query:named};
          else if (dish && (["search","alternative","refuse"].includes(plan.action) ||
            (!s.menu && plan.action==="add") || (plan.action==="clarify" && ["dish","restaurant"].includes(plan.question??""))))
            plan={...plan,action:"search",query:dish};
          if (!s.menu && !s.cart?.items.length && /^(?:please\s+)?(?:make|change|double|increase)\s+(?:it|that|them)\b(?!\s+to\s+(?:₹|rs\.?|inr))/i.test(raw))
            plan={action:"clarify",question:"dish"};
          if (/^(?:something|anything)(?:\s+(?:nice|good|tasty|delicious))?[.!?]*$/i.test(text))
            plan={action:"clarify",question:"preferences"};
          // A city the profile already fixes is a filter, not part of a dish query.
          if (plan.query && user.profile.city)
            plan={...plan,query:plan.query.replace(new RegExp(`\\b${user.profile.city.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")}\\b`,"i")," ").replace(/\s+/g," ").trim()||undefined};
          if (Object.keys(changes).length) {
            plan = {...plan,preferences:preferences.partial().parse(changes)};
            if (/\b(?:review|show|check|view) (?:my |the )?(?:cart|order)\b/i.test(text)) plan.action="preview";
          }
          }
        }
        delete s.proposed;
        if (plan.action==="explain") {
          say("Which dish or restaurant would you like me to check?");
          await persistSession(id!, s);
          finish();
          return;
        }
        if (plan.preferences && Object.entries(plan.preferences).some(([k,v]) => JSON.stringify(v) !== JSON.stringify(user.profile[k as keyof typeof user.profile]))) {
          s.proposed = plan;
          say("Check the changes below. Tap Apply and continue to save them and refresh your results.");
        } else switch (plan.action) {
          case "clarify": {
            const question=plan.question || "request";
            s.pending={question,text:s.requestText??""};
            say(questions[question]); break;
          }
          case "refuse": say("I can’t fulfil that request safely. Would you like to search for another dish?"); break;
          case "alternative":
          case "search": {
            const text=req.path==="/action" ? plan.query??"" : s.requestText??"";
            const hotter=moreSpice.test(text) && !/\b(?:without|no|not|avoid)\s+(?:more|extra)\b/i.test(text);
            if (req.path==="/action") delete s.reviewAfterSelection;
            const f=filters(text,user.profile,plan,s.cap);
            // Model-read constraints fill gaps only; what the user's own words said always wins.
            if (f.spice===undefined && f.maxSpice===undefined) { if (plan.spice==="mild") f.maxSpice=2; else if (plan.spice==="spicy") f.spice=4; }
            f.minutes ??= plan.max_minutes;
            for (const food of plan.avoid ?? []) f.allergens=[...new Set([...f.allergens,...(resolveAllergen(food) ?? [])])];
            const previous=s.searchFilters;
            if (previous && req.path!=="/action") f.allergens=[...new Set([...previous.allergens,...f.allergens])];
            if (s.refining && previous) {
              f.minutes ??= previous.minutes;
              if (f.spice===undefined && f.maxSpice===undefined) {
                f.spice=previous.spice;
                f.maxSpice=previous.maxSpice;
              }
              f.priority ??= previous.priority;
              if (!/\b(?:for|portions?|plates?|servings?)\b/i.test(text)) f.portions=previous.portions;
            }
            // Conversation memory: an explicit veg / non-veg wish sticks until the user says otherwise.
            s.memory ??= {};
            const asked=dietAsked(text);
            // Naming a meat/egg dish overrides a remembered veg wish (never the saved profile).
            if (!asked && /\b(?:chicken|mutton|fish|prawns?|crab|egg|meat|kebab|keema)\b/i.test(text) && s.memory.diet && s.memory.diet!=="nonveg" && s.memory.diet!=="eggetarian") delete s.memory.diet;
            if (asked) s.memory.diet=asked;
            else if (req.path!=="/action" && s.memory.diet==="nonveg") f.nonVegOnly=true;
            else if (req.path!=="/action" && s.memory.diet==="jain") f.diet="jain";
            else if (req.path!=="/action" && s.memory.diet==="veg" && user.profile.diet!=="jain") f.diet="veg";
            else if (req.path!=="/action" && s.memory.diet==="eggetarian" && user.profile.diet==="nonveg") f.diet="eggetarian";
            if (f.nonVegOnly && (user.profile.diet==="veg" || user.profile.diet==="jain")) {
              s.restaurants=[]; delete s.menu;
              s.proposed={action:"search",preferences:{diet:"nonveg"}};
              say(`Your profile is set to ${user.profile.diet==="jain"?"Jain":"vegetarian"}, so I only show ${user.profile.diet==="jain"?"Jain":"vegetarian"} dishes. Want me to change your diet to non-veg?`);
              break;
            }
            if (filter === "veg" && f.diet !== "jain") f.diet = "veg";
            if (filter === "fast") f.minutes = 25;
            if (filter === "two") {
              f.cap = Math.min(f.cap, 600);
              f.portions = 2;
            }
            s.searchFilters=f;
            const maxPrice=(f.cap-DELIVERY_FEE)/f.portions;
            s.restaurants=[]; delete s.menu; delete s.pending;
            delete s.listLimit;
            s.restaurantList=info?.kind==="restaurants";
            if (f.containsDairy && f.allergens.includes("dairy")) {
              delete s.memory.term;
              say("Dairy is on your allergy list, so I can’t recommend dishes containing it. Would you like dairy-free options?");
              break;
            }
            s.listAll=req.path==="/turn" && /\b(?:list|all (?:the )?(?:options|dishes|matches)|show everything)\b/i.test(text);
            const collect=async(query:string, limit=20, ff:Filters=f)=>{
              const maxPrice=(ff.cap-DELIVERY_FEE)/ff.portions;
              const cards:NonNullable<Session["restaurants"]>=[];
              const matches=dishQueryMatcher(query,cityDishNames(user.profile.city));
              const result=await tool("search_restaurants",{query,max_price:maxPrice,min_spice:ff.spice,max_spice:ff.maxSpice,max_eta_minutes:ff.minutes,
                min_rating:filter === "rated" ? 4.7 : undefined,
                veg_only:ff.diet==="veg" || ff.diet==="jain",limit:20});
              for(const card of result.restaurants){
                const menu=await tool("get_menu",{restaurant_id:card.restaurant_id});
                const eligible=menu.dishes.filter(d=>d.allowed && affordable(d.price,ff) &&
                  matches(d.name, card.cuisine, card.name) && judgeDish(ff,svc.store.dishes.get(d.dish_id)!).allowed &&
                  (ff.spice===undefined || d.spice_level>=ff.spice) && (ff.maxSpice===undefined || d.spice_level<=ff.maxSpice) &&
                  (ff.minutes===undefined || d.eta_minutes<=ff.minutes) && (!ff.nonVegOnly || d.veg_type==="nonveg") &&
                  (!ff.containsDairy || d.allergens.includes("dairy")));
                if(card.open && menu.open && eligible.length) {
                  const prefer = !ff.priority && ff.spice===undefined && ff.maxSpice===undefined ? s!.spice : undefined;
                  eligible.sort(rankDishes(ff.priority,prefer));
                  cards.push({...card,matches:eligible,top_matches:eligible.slice(0,3),matching_dish_count:eligible.length,
                    eta_minutes:Math.min(...eligible.map(d=>d.eta_minutes)),min_price:Math.min(...eligible.map(d=>d.price))});
                }
                if(cards.length===limit) break;
              }
              if (ff.priority) cards.sort((a,b)=>rankDishes(ff.priority)(a.matches[0],b.matches[0]));
              return cards;
            };
            const direct=hotter && plan.query ? [plan.query] : s.refining && s.memory.term ? [s.memory.term] : groundedQueries(text,undefined,user.profile.city).map(spellDish);
            const modelQuery=plan.query && queryTerms(plan.query).length ? plan.query : undefined;
            const names=cityDishNames(user.profile.city);
            const recognized=direct.some(q=>q && (names.some(n=>queryMatches(q,n)) ||
              [...svc.store.restaurants.values()].some(r=>r.city===user.profile.city && (r.name.toLowerCase()===q || r.cuisine.toLowerCase()===q))));
            const tried=hotter || s.refining || recognized ? direct : fromModel && !modelQuery ? [""] : groundedQueries(text,plan.query,user.profile.city).map(spellDish);
            // "south indian plate" names a cuisine plus a word we don't sell under: search the cuisine.
            const cuisine=[...svc.store.restaurants.values()].map(r=>r.cuisine.toLowerCase()).find(c=>(modelQuery ?? "").toLowerCase().includes(c));
            if (fromModel && cuisine && !recognized && !tried.includes(cuisine)) tried.push(cuisine);
            let used="";
            if (maxPrice>0) for(const query of tried){
              s.restaurants=await collect(query);
              if(s.restaurants.length){ used=query; break; }
            }
            if (s.restaurants.length) {
              if (used.trim()) s.memory.term=used;
              else if (req.path!=="/action") delete s.memory.term;
              const n=s.restaurants.reduce((a,r)=>a+r.matching_dish_count,0);
              if (hotter) {
                s.listAll=true;
                const name=used.replace(/\b\w/g,c=>c.toUpperCase());
                say(`I found ${n} ${name} option${n===1?"":"s"} rated 5/5 for spice. Choose a dish below or say “add #1”.`+
                  (s.reviewAfterSelection ? " I’ll show the order for your approval next." : ""));
                break;
              }
              if (info?.kind==="restaurants") {
                say(`I found ${s.restaurants.length} open restaurants in ${user.profile.city} with dishes that fit your preferences and ₹${f.cap} budget. Choose a restaurant below or say “open the first one”.`);
                break;
              }
              if (varietyRequest.test(text)) {
                const names = [...new Set(s.restaurants.flatMap(r=>r.matches.map(d=>baseDishName(d.name))))];
                say(`I found ${names.length} ${used || "dish"} variet${names.length===1?"y":"ies"} in ${user.profile.city}: ${names.join(", ")}. Say “list them all” to see all ${n} options and prices.`);
                break;
              }
              if (f.containsDairy) {
                say(`I found ${n} dishes with dairy listed as an allergen in ${user.profile.city}. Say “list them all” to see the full list.`);
                break;
              }
              if (info?.kind==="who") {
                const title=used.replace(/\b\w/g,c=>c.toUpperCase());
                say(`${title} in ${user.profile.city} is available at ${s.restaurants.map(r=>`${r.name} (from ₹${r.min_price}, ~${r.eta_minutes} min)`).join("; ")}. Tap a dish to add it, or say “open the first one”.`);
                break;
              }
              if (info?.kind==="overview") {
                const byCuisine=new Map<string,number>();
                for (const r of s.restaurants) byCuisine.set(r.cuisine,(byCuisine.get(r.cuisine)??0)+1);
                const list=[...byCuisine].sort((a,b)=>b[1]-a[1]).map(([c,k])=>`${c} (${k})`).join(", ");
                const names=[...new Set(s.restaurants.flatMap(r=>r.matches.map(d=>baseDishName(d.name))))];
                say(`Open now in ${user.profile.city}${f.nonVegOnly?" with non-veg dishes":""}: ${list}. You can choose from ${names.length} dishes, including ${names.slice(0,6).join(", ")}. Say “list them all” to see every option.`);
                break;
              }
              const bits=[f.diet!=="nonveg"&&f.diet, f.nonVegOnly&&"non-veg", f.allergens.length&&"no "+f.allergens.join("/").replaceAll("_"," "),
                Number.isFinite(f.cap)&&"≤ ₹"+f.cap+(f.portions>1?" for "+f.portions:""), f.minutes&&"≤ "+f.minutes+" min", f.spice&&"spicy", f.maxSpice!==undefined&&"mild"].filter(Boolean);
              // Be explicit when nothing is named exactly what was asked ("veg fried rice" → Schezwan Fried Rice).
              const asked=queryTerms(used).join(" ");
              const exact=!asked || queryTerms(used).length<2 || s.restaurants.some(r=>r.name.toLowerCase()===used || r.cuisine.toLowerCase()===used || r.matches.some(d=>queryTerms(baseDishName(d.name)).join(" ")===asked));
              const label=normaliseDishQuery(text).match(new RegExp("\\b(?:veg |vegetarian |jain )?"+used.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"\\b"))?.[0] ?? used;
              const what=used.trim() && exact ? used.replace(/\b\w/g,c=>c.toUpperCase())+": " : "";
              const sorted=f.priority==="price"?" Lowest prices first.":f.priority==="speed"?" Fastest delivery first.":f.priority==="rating"?" Highest ratings first.":"";
              const reread=fromModel && used.trim() && !recognized && queryTerms(used).some(w=>!queryTerms(text).includes(w));
              say((reread?`I read that as “${used}”. `:exact?"":`Twiggy doesn’t have a dish named exactly “${label}”; these are the closest matches. `)+
                `${what}I found ${n} option${n===1?"":"s"} across ${s.restaurants.length} open kitchen${s.restaurants.length===1?"":"s"}${bits.length?" that fit "+bits.join(", "):""}.${sorted} ${n>1?"Say “list them all” to see every dish, or pick one to add.":"You can add it below."}`);
              break;
            }
            // Nothing fits: say exactly why (from the catalogue, never from restaurant text) and offer safe alternatives.
            const term=tried.find(q=>q.trim()) ?? "";
            if (term.trim()) s.memory.term=term;
            const why=explainNoMatch(term,f,user.profile.city,user.profile);
            if (hotter) {
              delete s.reviewAfterSelection;
              say(why.message+" Would you like to see other options?");
              break;
            }
            if (why.relax && maxPrice>0) {
              s.restaurants=await collect(term,4,{...f,...why.relax});
              say(why.message+(s.restaurants.length?` Here are the closest ${term} options — want one of these?`:why.ask));
              break;
            }
            if (why.ingredients && maxPrice>0) for (const word of why.ingredients) {
              s.restaurants=(await collect(word,4)).filter(r=>!r.top_matches.every(d=>queryMatches(term,d.name)));
              if (s.restaurants.length) break;
            }
            if (why.alternativeQuery!==undefined && maxPrice>0 && !s.restaurants.length) {
              s.restaurants=(await collect(why.alternativeQuery,4)).filter(r=>!term || !r.top_matches.every(d=>queryMatches(term,d.name)));
              if(!s.restaurants.length && why.alternativeQuery) s.restaurants=await collect("",4);
            }
            say(why.message+(s.restaurants.length ? (why.similar ? " Here are similar dishes you can order right now — want one of these?" : " Here are safe options that do fit — want one of these instead?") : why.ask));
            break;
          }
          case "menu": {
            const r = select(s.restaurants || [], plan);
            if (!r) { say(questions.restaurant); break; }
            s.menu = await loadMenu(r.restaurant_id);
            delete s.pending; say(`Here is ${s.menu.name}’s menu — ${s.menu.allowed_count} dishes fit you. Say “add the first one”, a dish name, or tap Add.`); break;
          }
          case "add": {
            // Typed ordinals ("add the second one") count only dishes the user can actually order.
            const d = select((req.path === "/turn" ? s.menu?.dishes.filter(x => x.allowed) : s.menu?.dishes) || [], plan);
            if (!d) { say(questions.dish); break; }
            if (!d.allowed && d.blocked_reasons.includes("Outside your dining constraints.")) {
              throw new Error(d.allergens.some(a=>s.searchFilters?.allergens.includes(a)) ?
                "ALLERGEN_CONFLICT: This dish conflicts with your allergies." : "This dish exceeds your budget or dietary constraints.");
            }
            const cart = await tool("view_cart");
            const quantity = plan.quantity ?? 1;
            if (cart.subtotal + d.price * quantity + DELIVERY_FEE > Math.min(user.profile.budget,s.cap ?? Infinity,s.searchFilters?.cap ?? Infinity))
              throw new Error("This addition would exceed your budget.");
            s.cart = await tool("add_to_cart", { dish_id: d.dish_id, quantity }); say(`Added to your cart: ${quantity} × ${d.name}. Total ₹${s.cart.total.toLocaleString("en-IN")}. Say “checkout” when you’re ready.`); break;
          }
          case "cart": s.cart = await tool("view_cart"); say(s.cart.items.length ? `Your cart from ${s.cart.restaurant?.name}: ${summary(s.cart)}.` : "Your cart is empty. What would you like to eat?"); break;
          case "preview": {
            delete s.highValueConfirmed;
            s.preview = await tool("preview_order"); s.cart = s.preview.cart;
            const tooExpensive=s.cart.over_budget || s.cart.total>(s.cap??Infinity);
            if (!tooExpensive) s.approval = randomUUID();
            const limit=Math.min(s.cart.budget,s.cap??Infinity).toLocaleString("en-IN");
            say(tooExpensive ? `Your cart is ₹${s.cart.total.toLocaleString("en-IN")}, above your ₹${limit} budget, so I can’t place it. Remove something or raise your budget.` :
              `Here’s your order from ${s.cart.restaurant?.name}: ${summary(s.cart)}, arriving in about ${s.cart.eta_minutes} minutes at ${s.preview.deliver_to}. Say “yes” or press the approval button to place it.`); break;
          }
          case "track": case "cancel": {
            if (!s.order) { say("There is no order in this session yet."); break; }
            if (plan.action === "cancel" && req.path !== "/action") { say("Use Cancel order on the order card to confirm cancellation."); break; }
            s.order = await tool(plan.action === "track" ? "track_order" : "cancel_order", { order_id: s.order.order_id });
            const o=s.order, state=o.status.toLowerCase().replaceAll("_"," ");
            const remaining=Math.max(0,Math.round(o.eta_minutes-(Date.now()-Date.parse(o.placed_at))/60000));
            say(o.status==="CANCELLED" ? `Your order from ${o.restaurant_name} is cancelled.` : o.status==="DELIVERED" ? `Your order from ${o.restaurant_name} has been delivered. Enjoy!` :
              `Your order from ${o.restaurant_name} is ${state}${remaining && remaining<=o.eta_minutes ? `, about ${remaining} minutes away` : ""}.`); break;
          }
        }
      }
      s.history = s.history.slice(-80);
      await persistSession(id!, s);
      finish();
    } catch (error) {
      const message = error instanceof z.ZodError ? "Check the entered values and try again." : error instanceof Error ? error.message : "Request failed.";
      await persistSession(id!, s).catch(() => {});
      finish(message);
    } finally {
      s.busy = false; delete s.step;
      await client?.close().catch(() => {});
    }
  });
  return router;
}

