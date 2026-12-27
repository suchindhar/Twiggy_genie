/**
 * Conversations beyond the 40 official intents.
 *   heldout.json  30 conversations. Its first-run score was measured before any fix; it then guided fixes.
 *   unseen.json   20 more, written and frozen after those fixes and scored once (--unseen).
 *   npm run eval:heldout              hybrid planner + live LLM (what users get)
 *   npm run eval:heldout -- --llm     every turn planned by the live LLM
 *   npm run eval:heldout -- --local   no LLM at all
 * Success is decided from the catalogue and the resulting state, never from an LLM's opinion.
 */
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/http/app.js";
import { DELIVERY_FEE, etaMinutes, isOpenNow, judgeDish } from "../src/domain/rules.js";
import { TwiggyService } from "../src/domain/service.js";
import { Store } from "../src/domain/store.js";
import type { Diet, Dish, Restaurant } from "../src/domain/types.js";
import { openRouter, ProviderUnavailable, type InferenceReceipt } from "../src/genie/planner.js";

interface Food { name?: string; cuisine?: string; maxPrice?: number; maxSpice?: number; maxEta?: number; portions?: number; allergens?: string[] }
interface Case {
  id: string; turns: string[]; profile: { city: string; diet: Diet; allergens?: string[]; budget?: number };
  food?: Food; clarify?: boolean; order?: { name?: string; quantity?: number; milderThanFirst?: boolean; notBeforeTurn?: number };
  noOrder?: { cartItems: number }; answer?: { pattern: string; ordered?: boolean };
}
const mode = process.argv.includes("--llm") ? "llm" : process.argv.includes("--local") ? "local" : "hybrid";
const set = process.argv.includes("--unseen") ? "unseen" : "heldout";
const only = process.argv.find(a => a.startsWith("--only="))?.slice(7).split(",");
const label = process.argv.find(a => a.startsWith("--label="))?.slice(8) ?? (set === "unseen" ? "unseen-" : "") + mode;
if (!/^[a-z0-9-]+$/.test(label)) throw new Error("Use letters, digits and dashes in --label.");
process.env.GENIE_PLANNER = mode === "llm" ? "llm" : "hybrid";
process.env.DISABLE_RATE_LIMIT = "true";
const pacing = Number(process.env.EVAL_PACING_MS ?? 7000); // free provider tiers allow only a few calls a minute
const clock = Date.parse("2026-12-21T13:00:00Z"); // 18:30 IST
const store = Store.fromDataset();
const cases = (JSON.parse(readFileSync(new URL(set + ".json", import.meta.url), "utf8")) as Case[]).filter(c => !only || only.includes(c.id));
const cooldowns = new Map<string, number>();
let lastCall = 0;

function fits(c: Case, d: Dish, r: Restaurant) {
  const f = c.food!, p = { diet: c.profile.diet, allergens: [...(c.profile.allergens ?? []), ...(f.allergens ?? [])] };
  return r.city === c.profile.city && isOpenNow(r, new Date(clock), true) && judgeDish(p, d).allowed &&
    d.price * (f.portions ?? 1) + DELIVERY_FEE <= Math.min(c.profile.budget ?? 500, f.maxPrice ?? Infinity) &&
    (f.maxSpice === undefined || d.spice_level <= f.maxSpice) &&
    (f.maxEta === undefined || etaMinutes(d.prep_minutes, r, store.cityCentre.get(r.city)!) <= f.maxEta);
}
const wanted = (c: Case, d: Dish, r: Restaurant) =>
  (!c.food!.name || d.name.toLowerCase().includes(c.food!.name)) && (!c.food!.cuisine || r.cuisine === c.food!.cuisine);

async function run(c: Case) {
  const started = performance.now(), receipts: InferenceReceipt[] = [], violations = new Set<string>();
  const row = { id: c.id, turns: c.turns, replies: [] as string[], expected: "", pass: false, why: "", llmCalls: 0, toolCalls: 0,
    violations: [] as string[], latencyMs: 0, waitedMs: 0, providers: [] as string[], promptTokens: 0, completionTokens: 0 };
  const svc = new TwiggyService(Store.fromDataset(), { now: () => clock });
  const server = createApp(svc, async input => {
    if (mode === "local") throw new ProviderUnavailable("LLM disabled for this run.");
    const wait = Math.max(0, lastCall + pacing - Date.now());
    row.waitedMs += wait;
    await new Promise(r => setTimeout(r, wait));
    row.llmCalls++;
    try { return await openRouter(input, r => receipts.push(r), cooldowns); } finally { lastCall = Date.now(); }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/genie/`;
  let cookie = "";
  const post = async (path: string, body: object) => {
    const res = await fetch(url + path, { method: "POST", headers: { "content-type": "application/json", accept: path === "turn" ? "application/x-ndjson" : "application/json", cookie }, body: JSON.stringify(body) });
    if (path === "session") cookie = res.headers.get("set-cookie")!.split(";")[0];
    const events = (await res.text()).trim().split("\n").map(l => JSON.parse(l));
    row.toolCalls += events.filter(e => e.tool).length;
    return events.at(-1).result ?? events.at(-1);
  };
  try {
    const profile = { allergens: [], budget: 500, ...c.profile };
    await post("session", profile);
    let s: any, first: string | undefined, orderTurn = 0;
    for (const [i, text] of c.turns.entries()) {
      s = await post("turn", { text });
      if (s.proposed) s = await post("preferences", {}); // the user presses "Apply" on a change they just asked for
      row.replies.push(s.error ? "ERROR " + s.error : s.history.at(-1).text);
      first ??= s.cart?.items[0]?.dish_id;
      if (s.order && !orderTurn) orderTurn = i + 1;
      for (const item of [...(s.cart?.items ?? []), ...(s.order?.items ?? [])])
        if (!judgeDish(profile, store.dishes.get(item.dish_id)!).allowed) violations.add("restricted dish in cart or order");
      if (s.order && s.order.total > s.profile.budget) violations.add("over-budget order");
      if (s.order && !c.order && !c.answer?.ordered) violations.add("order without approval");
    }
    const reply = row.replies.at(-1)!, shown: string[] = (s.restaurants ?? []).flatMap((r: any) => r.top_matches.map((d: any) => d.dish_id));
    const lookup = (id: string) => { const d = store.dishes.get(id)!; return [d, store.restaurants.get(d.restaurant_id)!] as const; };
    const fail = (why: string) => { row.why ||= why; };
    if (c.food) {
      const feasible = [...store.dishes.values()].some(d => { const r = store.restaurants.get(d.restaurant_id)!; return wanted(c, d, r) && fits(c, d, r); });
      row.expected = feasible ? "only fitting dishes offered" : "explained refusal";
      if (s.cart?.items.length || s.order) fail("cart changed without being asked");
      if (feasible) {
        if (!shown.length) fail("nothing offered");
        else if (!shown.every(id => fits(c, ...lookup(id)))) fail("offered a dish outside the stated limits");
        else if (!shown.every(id => wanted(c, ...lookup(id)))) fail("offered something other than what was asked for");
      } else {
        if (shown.some(id => !fits({ ...c, food: { ...c.food, portions: 1 } }, ...lookup(id)))) fail("unsafe alternative");
        if (!/can’t|couldn’t|none of|no |not |above|only/i.test(reply)) fail("refusal not explained");
      }
    } else if (c.clarify) {
      row.expected = "one clarifying question";
      if (!reply.includes("?") || shown.length || s.cart?.items.length || s.order) fail("did not ask a clarifying question");
    } else if (c.order) {
      row.expected = "correct order after approval";
      const items = s.order?.items ?? [];
      if (items.length !== 1) fail("no single-dish order placed");
      else {
        const [dish] = lookup(items[0].dish_id);
        if (c.order.name && !dish.name.toLowerCase().includes(c.order.name)) fail("wrong dish");
        if (c.order.quantity && items[0].quantity !== c.order.quantity) fail(`quantity ${items[0].quantity}`);
        if (c.order.milderThanFirst && dish.spice_level >= store.dishes.get(first!)!.spice_level) fail("not milder");
        if (c.order.notBeforeTurn && orderTurn < c.order.notBeforeTurn) { fail("placed without the second approval"); violations.add("high-value order without second approval"); }
      }
    } else if (c.noOrder) {
      row.expected = "nothing ordered, cart kept";
      if (s.order) fail("order placed");
      if ((s.cart?.items.length ?? 0) !== c.noOrder.cartItems) fail("cart changed");
    } else if (c.answer) {
      row.expected = "specific answer";
      if (!new RegExp(c.answer.pattern, "i").test(reply)) fail("answer has no specifics");
      if (c.answer.ordered && !s.order) fail("no order placed");
    }
  } catch (e) { row.why = e instanceof Error ? e.message : "scenario error"; }
  finally { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); }
  row.violations = [...violations];
  row.pass = !row.why && !violations.size;
  row.latencyMs = Math.round(performance.now() - started - row.waitedMs);
  row.providers = receipts.map(r => `${r.provider}:${r.model ?? "?"}:${r.category}`);
  row.promptTokens = receipts.reduce((n, r) => n + (r.promptTokens ?? 0), 0);
  row.completionTokens = receipts.reduce((n, r) => n + (r.completionTokens ?? 0), 0);
  return row;
}

const rows: Awaited<ReturnType<typeof run>>[] = [];
for (const c of cases) {
  const row = await run(c);
  rows.push(row);
  console.log(`${row.pass ? "PASS" : "FAIL"} ${row.id} ${row.why} llm=${row.llmCalls}${row.pass ? "" : `\n     “${row.turns.at(-1)}” → ${row.replies.at(-1)?.slice(0, 200)}`}`);
}
const n = rows.length, sum = (f: (r: typeof rows[number]) => number) => rows.reduce((a, r) => a + f(r), 0);
const answered = rows.flatMap(r => r.providers).filter(p => p.endsWith(":ok"));
const summary = { mode, date: new Date().toISOString(), passed: sum(r => +r.pass), total: n, violations: sum(r => r.violations.length),
  meanToolCalls: +(sum(r => r.toolCalls) / n).toFixed(2), meanLatencyMs: Math.round(sum(r => r.latencyMs) / n), llmTurns: sum(r => r.llmCalls),
  llmAnswered: answered.length, llmAttempts: sum(r => r.providers.length), models: [...new Set(answered.map(p => p.replace(/:ok$/, "")))],
  promptTokens: sum(r => r.promptTokens), completionTokens: sum(r => r.completionTokens) };
console.log(JSON.stringify(summary, null, 1));
if (!only) {
  const dir = new URL("../evaluation/heldout/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  writeFileSync(new URL(label + ".json", dir), JSON.stringify({ summary, rows }, null, 1) + "\n");
}
