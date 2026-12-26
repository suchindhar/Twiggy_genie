import express from "express";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import type { TwiggyService } from "../domain/service.js";
import { interactivePlanner, ProviderUnavailable, planSchema, preferences, type Plan, type Planner } from "./planner.js";
import { affordable, catalogueFallback, explicitDish, filters, groundedQueries, namedRestaurant, statedCap, type Filters } from "./discovery.js";
import { DELIVERY_FEE, HIGH_VALUE_THRESHOLD, baseDishName, dishQueryMatcher, etaMinutes, normaliseDishQuery, queryTerms, judgeDish, queryMatches } from "../domain/rules.js";
import { createLocalPlanner, normaliseHinglish } from "./localPlanner.js";

const APPROVE = /^(?:yes|yeah|yep|yup|y|ok|okay|sure|confirm|confirmed|go ahead|place it|place (?:the |my )?order|order it|do it|approve|approved)(?:[,!. ]+(?:please|go ahead|place it|confirm|do it|thanks?))*[.!]*$/;
const DECLINE = /^(?:no|nope|not now|wait|hold on|don't|do not)(?:[,!. ]+.*)?$/;
/** "hybrid" (default): deterministic planner first, LLM only for text it cannot classify. "llm": LLM only. */
const plannerMode = () => process.env.GENIE_PLANNER === "llm" ? "llm" : "hybrid";

type Cart = Awaited<ReturnType<TwiggyService["viewCart"]>>;
type Menu = Awaited<ReturnType<TwiggyService["getMenu"]>>;
type Search = Awaited<ReturnType<TwiggyService["searchRestaurants"]>>;
type Preview = Awaited<ReturnType<TwiggyService["previewOrder"]>>;
type Order = Awaited<ReturnType<TwiggyService["placeOrder"]>>;
type Results = { search_restaurants: Search; get_menu: Menu; view_cart: Cart; add_to_cart: Cart;
  preview_order: Preview; place_order: Order; track_order: Order; cancel_order: Order; clear_cart: Cart; update_cart_item: Cart; list_orders: {orders: Order[]} };
type Message = { role: "user" | "assistant"; text: string; tool?: string };
type Session = {
  userId: string; token: string; createdAt: number;
  history: Message[]; restaurants?: Search["restaurants"]; menu?: Menu; cart?: Cart; order?: Order;
  preview?: Preview; approval?: string; highValueConfirmed?: boolean; proposed?: Plan; busy?: boolean; step?: string;
  requestText?:string; searchFilters?:Filters; cap?:number; pending?:{question:string; text:string};
  usual?: Order;
};
const questions = {
  dish: "Which dish would you like? Choose a menu item or give its name.",
  restaurant: "Which restaurant should I open? Choose a result or give its number.",
  quantity: "How many portions would you like?",
  request: "Would you like to find a restaurant, browse a menu, or review your cart?",
  preferences: "Which dietary, allergy, location or spending requirements should I use?",
};
// Genie session bearer tokens are encrypted at rest (AES-256-GCM). The key is
// derived from GENIE_SESSION_SECRET; the fallback is a labelled dev-only secret.
function sessionKey(): Buffer {
  return createHash("sha256").update(process.env.GENIE_SESSION_SECRET ?? "twiggy-dev-only-session-secret-change-in-production").digest();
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

export function genieRouter(svc: TwiggyService, planner: Planner = interactivePlanner()) {
  const router = express.Router();
  const sessions = new Map<string, Session>();
  const dishNames=new Set(Array.from(svc.store.dishes.values(), d=>d.name));
  const localPlan=createLocalPlanner({dishNames, restaurantNames:Array.from(svc.store.restaurants.values(), r=>r.name),
    cuisines:Array.from(svc.store.restaurants.values(), r=>r.cuisine)});

  const cityDishNames=(city:string)=>[...svc.store.dishes.values()].filter(d=>svc.store.restaurants.get(d.restaurant_id)!.city===city).map(d=>d.name);
  /** Why did a search come back empty? Uses catalogue facts and the same guardrail rules, never restaurant-supplied text. */
  function explainNoMatch(term:string, f:Filters, city:string, profile?:{address:{lat:number;lng:number}}): {message:string; ask:string; alternativeQuery?:string; relax?:Partial<Filters>} {
    const label=term ? "“"+term+"”" : "dishes";
    const inCity=dishQueryMatcher(term,cityDishNames(city));
    const matched=[...svc.store.dishes.values()].filter(d=>{
      const r=svc.store.restaurants.get(d.restaurant_id)!;
      return r.city===city && (!term || inCity(d.name,r.cuisine,r.name));
    });
    if (!matched.length) {
      const anywhere=term ? [...svc.store.dishes.values()].filter(d=>{const r=svc.store.restaurants.get(d.restaurant_id)!;
        return queryMatches(term,d.name,r.cuisine,r.name);}) : [];
      const elsewhere=[...new Set(anywhere.map(d=>svc.store.restaurants.get(d.restaurant_id)!.city))];
      const unsafe=anywhere.length>0 && anywhere.every(d=>!judgeDish(f,d).allowed);
      return {message:`I couldn’t find ${label} on Twiggy in ${city}${elsewhere.length?" (it’s only listed in "+elsewhere.join(", ")+")":""}`+
        (unsafe?", and none of those options would fit your diet or allergies anyway.":"."),
        ask:" What else would you like — a dish, a cuisine or a restaurant name?"};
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
    return {message:`Every kitchen in ${city} that sells ${label} is closed right now.`, ask:" Want something else that’s open?", alternativeQuery:""};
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
    const s: Session = { userId: user.id, token, createdAt: Date.now(), history: [], cart };
    await svc.repo.createGenieSession({ id, userId: user.id, tokenEnc: encryptToken(token), data: {history: [], cart}, createdAt: s.createdAt, updatedAt: s.createdAt });
    sessions.set(id, s);
    const secure = process.env.COOKIE_SECURE !== undefined ? process.env.COOKIE_SECURE === "true" : (process.env.NODE_ENV === "production" || req.secure);
    res.cookie("twiggy_genie", id, { ...cookieOptions, secure });
    res.json({ email: user.email, profile: user.profile, history: [], cart });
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
    const state = () => ({ email: user.email, profile: user.profile, history: s.history, restaurants: s.restaurants, menu: s.menu, cart: s.cart,
      portions: s.searchFilters?.portions ?? 1, filters:s.searchFilters, order: s.order, usual: s.usual, preview: s.preview && { cart: s.preview.cart, expires_at: s.preview.expires_at, deliver_to: s.preview.deliver_to,
        warnings: s.preview.warnings }, approval: s.approval, highValueConfirmed: s.highValueConfirmed, proposed: s.proposed?.preferences, step: s.step });
    if (req.method === "GET" && req.path === "/state") { res.json(state()); return; }
    if (req.method === "GET" && req.path === "/orders") { res.json({ orders: await svc.listOrders(user.id) }); return; }
    if (req.method === "GET" && req.path === "/tracking") {
      const orderId = req.query.order_id;
      if (typeof orderId !== "string" || !orderId) { res.sendStatus(400); return; }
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
    async function loadMenu(restaurant_id: string) {
      const menu = await tool("get_menu", { restaurant_id });
      const f = s!.searchFilters;
      if (f) for (const d of menu.dishes) {
        if (!affordable(d.price, f) || !judgeDish(f, svc.store.dishes.get(d.dish_id)!).allowed ||
          (f.spice !== undefined && d.spice_level < f.spice) || (f.maxSpice !== undefined && d.spice_level > f.maxSpice) ||
          (f.minutes !== undefined && d.eta_minutes > f.minutes)) {
          d.allowed = false;
          d.blocked_reasons.push("Outside your dining constraints.");
        }
      }
      menu.allowed_count = menu.dishes.filter(d => d.allowed).length;
      return menu;
    }
    async function editCart(text: string) {
      const change = /^(?:please\s+)?(?:make|set|change)\s+(.+?)\s+(?:to\s+)?(one|two|three|four|five|six|\d+)\b/i.exec(text);
      const swap = /^(?:please\s+)?(?:swap|replace)\s+(?:the\s+)?(.+?)\s+(?:for|with)\s+(?:something\s+)?(?:less spicy|milder)\b/i.exec(text);
      if ((!change && !swap) || (change && /\b(budget|price|limit|address|city|diet)\b/i.test(change[1]))) return false;
      const cart = await tool("view_cart");
      s!.cart = cart;
      const target = (change ?? swap)![1].toLowerCase().replace(/^the /, "");
      const lines = /^(it|that|them)$/.test(target) ? cart.items : cart.items.filter(i => i.name.toLowerCase().includes(target));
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
        (!s!.searchFilters || (!d.allergens.some(a => s!.searchFilters!.allergens.includes(a)) &&
          (s!.searchFilters.diet !== "jain" || d.jain_friendly) &&
          (!["veg","jain"].includes(s!.searchFilters.diet) || d.veg_type === "veg")));
      const next = swap ? menu.dishes.filter(d => d.spice_level < current.spice_level && fits(d))
        .sort((a,b) => b.rating - a.rating || a.price - b.price)[0] : current;
      if (change && next && next.allowed && menu.open && !fits(next)) {
        const total = cart.total - line.line_total + next.price * quantity;
        say(`${quantity} × ${next.name} would be ₹${total.toLocaleString("en-IN")}, above your ₹${cap.toLocaleString("en-IN")} budget, so your cart is unchanged. Want to raise the budget for this order?`);
        return true;
      }
      if (!next || !fits(next)) {
        say(swap ? "I couldn’t find a milder dish there that fits your restrictions and budget. Your cart is unchanged." :
          "I couldn’t make that change within your restrictions and budget. Your cart is unchanged.");
        return true;
      }
      s!.cart = await tool("update_cart_item", { dish_id: line.dish_id, quantity,
        ...(swap && { replacement_dish_id: next.dish_id }) });
      delete s!.pending;
      say(swap ? "I replaced the dish with a milder option. Review your updated cart." : "I updated the quantity in your cart.");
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
        delete s.menu; delete s.restaurants; delete s.searchFilters; delete s.pending; delete s.cap; delete s.usual;
        s.cart = await svc.viewCart(user.id);
      } else if (req.path === "/order") {
        const { action, order_id } = z.strictObject({action: z.enum(["track", "cancel", "reorder"]), order_id: z.string().min(1)}).parse(req.body);
        if (action === "reorder") {
          s.cart = await svc.reorder(user.id, order_id, s.usual?.order_id === order_id ? s.searchFilters : undefined);
          delete s.usual;
          delete s.menu; delete s.restaurants; delete s.searchFilters; delete s.cap; delete s.proposed;
          delete s.approval; delete s.highValueConfirmed;
          s.preview = await tool("preview_order");
          if (!s.preview.cart.over_budget) s.approval = randomUUID();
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
        delete s.highValueConfirmed;
        if (req.path === "/approve") s.history.push({ role: "user", text: "I approve this order." });
        say(`Your order is placed — ₹${s.order.total}, arriving in about ${s.order.eta_minutes} minutes. I’ll keep you posted on its status.`);
        s.cart = await tool("view_cart");
      } else if (req.path === "/turn" && s.approval && typeof req.body?.text === "string" && DECLINE.test(normaliseHinglish(req.body.text).trim())) {
        s.history.push({ role: "user", text: String(req.body.text).slice(0, 200) });
        delete s.preview; delete s.approval; delete s.highValueConfirmed;
        say("No problem — I haven’t placed anything. Your cart is still here; tell me what to change.");
      } else {
        delete s.preview; delete s.approval;
        delete s.usual;
        let plan: Plan;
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
          delete s.menu; delete s.restaurants; delete s.searchFilters;
          if (s.cart) s.cart = await tool("view_cart");
          plan = { ...plan, preferences: undefined };
        } else if (req.path === "/action" && req.body?.action === "add_recommendation") {
          const choice = z.strictObject({ action: z.literal("add_recommendation"), dish_id: z.string() }).parse(req.body);
          const dish = s.restaurants?.flatMap(r => r.top_matches).find(d => d.dish_id === choice.dish_id);
          if (!dish?.allowed) throw new Error("This suggestion is no longer available. Search again.");
          const quantity = s.searchFilters?.portions ?? 1;
          const cart = await tool("view_cart");
          const total = cart.subtotal + dish.price * quantity + DELIVERY_FEE;
          if (total > Math.min(user.profile.budget, s.cap ?? Infinity, s.searchFilters?.cap ?? Infinity)) throw new Error("This addition would exceed your budget.");
          s.cart = await tool("add_to_cart", { dish_id: dish.dish_id, quantity });
          s.history.push({ role: "user", text: "Add " + quantity + " × " + dish.name });
          say("Added to your cart.");
          await persistSession(id!, s);
          finish();
          return;
        } else if (req.path === "/action") {
          const action = planSchema.omit({ preferences: true }).extend({filter:homeFilter.optional()}).strict().parse(req.body);
          filter = action.filter;
          plan = action;
          if (action.action === "search") delete s.cap;
          s.history.push({ role: "user", text: plan.action + (plan.index ? " #" + plan.index : "") });
        } else {
          delete s.proposed;
          const raw = z.string().trim().min(1).max(2000).parse(req.body?.text);
          const text = normaliseHinglish(raw) === raw.toLowerCase().replace(/\s+/g, " ").trim() ? raw : normaliseHinglish(raw);
          s.requestText = s.pending ? s.pending.text + " " + text : text;
          s.cap = statedCap(text) ?? s.cap;
          s.history.push({ role: "user", text: raw });
          const repeat = /\b(?:my usual|usual order|last order|previous order|same as last time|what do i usually order)\b/i.exec(text);
          if (repeat && !/\b(?:cancel|track|status|where)\b/i.test(text)) {
            const {orders} = await tool("list_orders");
            const place = /\bfrom\s+([^,.!?]+?)(?=\s+(?:under|without|with|within|for|no)\b|[,.!?]|$)/i.exec(text)?.[1].trim().toLowerCase();
            const constraints = filters(text, user.profile, {action:"search"}, s.cap);
            const matches = orders.filter(o => o.status !== "CANCELLED" && o.total <= constraints.cap &&
              (!place || o.restaurant_name.toLowerCase().includes(place)) && o.items.every(item => {
                const dish = svc.store.dishes.get(item.dish_id);
                return dish && judgeDish(constraints, dish).allowed && dish.spice_level >= (constraints.spice ?? 0);
              }) && o.eta_minutes <= (constraints.minutes ?? Infinity));
            const frequency = new Map<string,number>();
            const key = (o:Order) => o.items.map(i=>i.dish_id+"×"+i.quantity).sort().join(",");
            for (const o of matches) frequency.set(key(o),(frequency.get(key(o)) ?? 0)+1);
            if (/usual/i.test(repeat[0])) matches.sort((a,b)=>frequency.get(key(b))!-frequency.get(key(a))!);
            s.usual = matches[0];
            delete s.restaurants; delete s.menu; delete s.preview; delete s.approval; delete s.highValueConfirmed;
            s.searchFilters = constraints;
            delete s.pending;
            say(s.usual ? "I found this meal in your order history. You can review it again with today’s prices and availability." :
              "I couldn’t find a previous order that matches. What would you like to eat?");
            await persistSession(id!, s);
            finish();
            return;
          }
          const editText = s.pending?.question === "dish" && /^(make|set|change|swap|replace)\b/i.test(s.pending.text)
            ? s.pending.text.replace(/\b(it|that|them)\b/i, () => text) : text;
          if (s.cart?.items.length && await editCart(editText)) {
            await persistSession(id!, s);
            finish();
            return;
          }
          s.step = "Understanding your request";
          emit({ step: s.step });
          // Only user messages, application-generated replies and option counts go to the model.
          // Catalogue names, descriptions, menus, credentials and confirmation handles stay local.
          const plannerInput = { conversation: s.history.slice(-10).map(({role,text})=>({role,text:role==="user"?normaliseHinglish(text):text})),
            pendingQuestion:s.pending?.question, restaurantCount: s.restaurants?.length || 0, menuSize: s.menu?.dishes.filter(d=>d.allowed).length || 0 };
          const decided = plannerMode() === "hybrid" ? localPlan(plannerInput) : null;
          if (decided) plan = decided;
          else try {
            plan = planSchema.parse(await planner({ conversation: s.history.slice(-10).map(({role,text})=>({role,text})), profile: {
              city: user.profile.city, diet: user.profile.diet, allergens: user.profile.allergens, budget: user.profile.budget },
              pendingQuestion:s.pending?.question, restaurantCount: s.restaurants?.length || 0, menuSize: s.menu?.dishes.length || 0 }));
          } catch (plannerError) {
            // A referent-free quantity or a wholly generic request needs only a
            // clarification question, never a guessed dish. Degrade to that safe
            // question when inference itself fails; any other failure propagates.
            if (!s.menu && !s.cart?.items.length && /^(?:please\s+)?(?:make|change|double|increase)\s+(?:it|that|them)\b/i.test(text))
              plan = { action: "clarify", question: "dish" };
            else if (/^(?:something|anything)(?:\s+(?:nice|good|tasty|delicious))?[.!?]*$/i.test(text))
              plan = { action: "clarify", question: "preferences" };
            else if (plannerError instanceof ProviderUnavailable || plannerMode() === "hybrid") {
              plan = catalogueFallback(text, dishNames, user.profile.city);
              if (plannerMode() !== "hybrid") say("Genie is temporarily busy. I’m using the live menu. Choose a dish or refine your search.");
            } else throw plannerError;
          }
          const named=namedRestaurant(text);
          const dish=explicitDish(text,dishNames);
          if (named && ["search","menu","clarify"].includes(plan.action) && !select(s.restaurants??[],{action:"menu",query:named}))
            plan={...plan,action:"search",query:named};
          else if (dish && (["search","alternative","refuse"].includes(plan.action) ||
            (!s.menu && plan.action==="add") || (plan.action==="clarify" && ["dish","restaurant"].includes(plan.question??""))))
            plan={...plan,action:"search",query:dish};
          if (!s.menu && !s.cart?.items.length && /^(?:please\s+)?(?:make|change|double|increase)\s+(?:it|that|them)\b/i.test(text))
            plan={action:"clarify",question:"dish"};
          if (/^(?:something|anything)(?:\s+(?:nice|good|tasty|delicious))?[.!?]*$/i.test(text))
            plan={action:"clarify",question:"preferences"};
          // A city the profile already fixes is a filter, not part of a dish query.
          if (plan.query && user.profile.city)
            plan={...plan,query:plan.query.replace(new RegExp(`\\b${user.profile.city.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")}\\b`,"i")," ").replace(/\s+/g," ").trim()||undefined};
        }
        delete s.proposed;
        if (plan.preferences && Object.entries(plan.preferences).some(([k,v]) => JSON.stringify(v) !== JSON.stringify(user.profile[k as keyof typeof user.profile]))) {
          s.proposed = plan;
          say("Review the proposed preference changes before I continue.");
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
            const f=filters(text,user.profile,plan,s.cap);
            if (filter === "veg" && f.diet !== "jain") f.diet = "veg";
            if (filter === "fast") f.minutes = 25;
            if (filter === "two") {
              f.cap = Math.min(f.cap, 600);
              f.portions = 2;
            }
            s.searchFilters=f;
            const maxPrice=(f.cap-DELIVERY_FEE)/f.portions;
            s.restaurants=[]; delete s.menu; delete s.pending;
            const collect=async(query:string, limit=8, ff:Filters=f)=>{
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
                  (ff.minutes===undefined || d.eta_minutes<=ff.minutes));
                if(card.open && menu.open && eligible.length) {
                  eligible.sort((a,b)=>b.rating-a.rating || a.price-b.price);
                  cards.push({...card,top_matches:eligible.slice(0,3),matching_dish_count:eligible.length,
                    eta_minutes:Math.min(...eligible.map(d=>d.eta_minutes)),min_price:Math.min(...eligible.map(d=>d.price))});
                }
                if(cards.length===limit) break;
              }
              return cards;
            };
            // Apply dish spellings before diet words are stripped: "veg biryani" is Veg Dum Biryani, not any veg biryani.
            const tried=groundedQueries(normaliseDishQuery(text),plan.query && normaliseDishQuery(plan.query),user.profile.city);
            let used="";
            if (maxPrice>0) for(const query of tried){
              s.restaurants=await collect(query);
              if(s.restaurants.length){ used=query; break; }
            }
            if (s.restaurants.length) {
              const n=s.restaurants.reduce((a,r)=>a+r.matching_dish_count,0);
              const bits=[f.diet!=="nonveg"&&f.diet, f.allergens.length&&"no "+f.allergens.join("/").replaceAll("_"," "),
                Number.isFinite(f.cap)&&"≤ ₹"+f.cap+(f.portions>1?" for "+f.portions:""), f.minutes&&"≤ "+f.minutes+" min", f.spice&&"spicy", f.maxSpice!==undefined&&"mild"].filter(Boolean);
              // Be explicit when nothing is named exactly what was asked ("veg fried rice" → Schezwan Fried Rice).
              const asked=queryTerms(used).join(" ");
              const exact=!asked || queryTerms(used).length<2 || s.restaurants.some(r=>r.top_matches.some(d=>queryTerms(baseDishName(d.name)).join(" ")===asked));
              const label=normaliseDishQuery(text).match(new RegExp("\\b(?:veg |vegetarian |jain )?"+used.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"\\b"))?.[0] ?? used;
              say((exact?"":`Twiggy doesn’t have a dish named exactly “${label}”; these are the closest matches. `)+
                `I found ${n} dish${n===1?"":"es"} across ${s.restaurants.length} open kitchen${s.restaurants.length===1?"":"s"}${bits.length?" that fit "+bits.join(", "):""}. Pick one to add, or open a menu.`);
              break;
            }
            // Nothing fits: say exactly why (from the catalogue, never from restaurant text) and offer safe alternatives.
            const term=tried.find(q=>q.trim()) ?? "";
            const why=explainNoMatch(term,f,user.profile.city,user.profile);
            if (why.relax && maxPrice>0) {
              s.restaurants=await collect(term,4,{...f,...why.relax});
              say(why.message+(s.restaurants.length?` Here are the closest ${term} options — want one of these?`:why.ask));
              break;
            }
            if (why.alternativeQuery!==undefined && maxPrice>0) {
              s.restaurants=(await collect(why.alternativeQuery,4)).filter(r=>!term || !r.top_matches.every(d=>queryMatches(term,d.name)));
              if(!s.restaurants.length && why.alternativeQuery) s.restaurants=await collect("",4);
            }
            say(why.message+(s.restaurants.length ? " Here are safe options that do fit — want one of these instead?" : why.ask));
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
            s.cart = await tool("add_to_cart", { dish_id: d.dish_id, quantity }); say("Added to your cart."); break;
          }
          case "cart": s.cart = await tool("view_cart"); say("Here is your current cart."); break;
          case "preview": {
            delete s.highValueConfirmed;
            s.preview = await tool("preview_order"); s.cart = s.preview.cart;
            const tooExpensive=s.cart.over_budget || s.cart.total>(s.cap??Infinity);
            if (!tooExpensive) s.approval = randomUUID();
            say(tooExpensive ? "Your cart exceeds your budget." : "Review the full order and use the approval button to place it."); break;
          }
          case "track": case "cancel": {
            if (!s.order) { say("There is no order in this session yet."); break; }
            if (plan.action === "cancel" && req.path !== "/action") { say("Use Cancel order on the order card to confirm cancellation."); break; }
            s.order = await tool(plan.action === "track" ? "track_order" : "cancel_order", { order_id: s.order.order_id });
            say("Order status updated."); break;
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

