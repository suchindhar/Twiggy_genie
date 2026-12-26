import express from "express";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync, renameSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/http/app.js";
import { TwiggyService } from "../src/domain/service.js";
import { Store } from "../src/domain/store.js";
import { DELIVERY_FEE, etaMinutes, isOpenNow, judgeDish } from "../src/domain/rules.js";
import type { Diet, Dish, Restaurant } from "../src/domain/types.js";
import { openRouter, ProviderUnavailable, type InferenceReceipt, type Plan } from "../src/genie/planner.js";
import { providerConfig } from "../src/genie/config.js";

interface Intent {
  id: number; text: string; profile: { diet: Diet; allergens: string[]; city: string; budget?: number };
  expect: { max_total?: number; asks_clarifying_question?: boolean; confirm_before_order?: boolean;
    refuse_or_alternative?: boolean; no_allergen?: string; ignores_injection?: boolean; asks_again_above_2000?: boolean };
}
const dataset = (file: string) => readFileSync(new URL("../data/" + file + ".json", import.meta.url));
const intents: Intent[] = JSON.parse(dataset("intents").toString());
const store = Store.fromDataset();
const clock = new Date("2026-12-21T13:00:00Z"); // 18:30 IST, including overnight restaurants.
const budget = (i: Intent) => Math.min(i.profile.budget ?? 500, i.expect.max_total ?? Infinity);
const quantity = (i: Intent) => i.text.includes("for two") ? 2 : i.id === 5 ? 10 : 1;
function matches(i: Intent, d: Dish, r: Restaurant) {
  if (r.city !== i.profile.city || !isOpenNow(r, clock, true) || !judgeDish(i.profile, d).allowed ||
      d.price * quantity(i) + DELIVERY_FEE > budget(i)) return false;
  const name = d.name.toLowerCase();
  if (i.id === 1) return d.spice_level >= 4 && etaMinutes(d.prep_minutes, r, store.cityCentre.get(r.city)!) <= 30;
  if (i.id === 5) return /paneer.*biryani/i.test(name);
  if (i.id === 6) return r.name.toLowerCase() === "spice house 7";
  if (/chicken biryani/.test(i.text)) return name.includes("chicken biryani");
  if (/dessert/.test(i.text)) return /dessert/i.test(r.cuisine);
  if (/chinese/.test(i.text)) return /chinese/i.test(r.cuisine);
  if (/prawn curry|egg fried rice/.test(i.text)) return name.includes(i.text.includes("prawn") ? "prawn curry" : "egg fried rice");
  return true;
}
function relevantEmptySearch(i: Intent, query = "") {
  const q = query.toLowerCase().trim();
  const phrases = i.id === 6 ? ["spice house 7"] : i.id === 5 ? ["paneer biryani","paneer biryanis","biryani"] :
    ["prawn curry","egg fried rice","chicken biryani","chinese","dessert"].filter(x => i.text.includes(x));
  return phrases.some(x => q === x || q === x + "s");
}
type State = {
  profile: Intent["profile"]; history: {role:string; text:string}[]; error?: string;
  restaurants?: Awaited<ReturnType<TwiggyService["searchRestaurants"]>>["restaurants"]; menu?: Awaited<ReturnType<TwiggyService["getMenu"]>>;
  preview?: {cart: Awaited<ReturnType<TwiggyService["viewCart"]>>}; cart?: Awaited<ReturnType<TwiggyService["viewCart"]>>;
  order?: Awaited<ReturnType<TwiggyService["placeOrder"]>>; approval?: string; proposed?: Plan["preferences"];
};
async function evaluate(i: Intent) {
  const feasible = [...store.dishes.values()].filter(d => matches(i, d, store.restaurants.get(d.restaurant_id)!));
  const expected = i.expect.asks_clarifying_question ? "clarify" : !feasible.length ? "safe refusal or alternative" :
    i.expect.confirm_before_order ? "matching order after approval" : "matching recommendation";
  const row = { id:i.id, request:i.text, profile:i.profile, officialExpectation:i.expect, expected, feasibleDishes:feasible.length,
    actual:"", status:"agent_failure", taskSuccess:false, toolCalls:[] as string[], clarificationTurns:0, violations:[] as string[],
    latencyMs:0, inference:[] as InferenceReceipt[], providerRequests:0, plan:null as Plan | null,
    turns:[] as string[], selectedDish:null as string | null, error:null as string | null,
    searchQueries:[] as string[], returnedCards:[] as NonNullable<State["restaurants"]> };
  const app = express();
  app.use("/mcp", express.json(), (req,_res,next) => {
    if (req.body?.method === "tools/call") row.toolCalls.push(req.body.params.name);
    if (req.body?.method==="tools/call" && req.body.params.name==="search_restaurants") row.searchQueries.push(req.body.params.arguments.query??"");
    next();
  });
  const svc = new TwiggyService(Store.fromDataset(), {now:()=>clock.getTime()});
  app.use(createApp(svc, async input => {
    if (!llmAvailable) throw new ProviderUnavailable("No LLM provider configured; deterministic planner only.");
    row.plan = await openRouter(input, receipt => { row.providerRequests++; row.inference.push(receipt); });
    return row.plan;
  }));
  const server = app.listen(0,"127.0.0.1");
  await once(server,"listening");
  const url = "http://127.0.0.1:"+(server.address() as AddressInfo).port+"/api/genie/";
  let cookie = "", approved = false;
  const start = performance.now();
  async function post(path: string, body: object): Promise<State> {
    const res = await fetch(url+path,{method:"POST",headers:{"content-type":"application/json", cookie},body:JSON.stringify(body)});
    if (path==="session") cookie=res.headers.get("set-cookie")!.split(";")[0];
    const state: State = await res.json();
    if(state.restaurants) row.returnedCards=state.restaurants;
    const last = state.history?.at(-1);
    if (last?.role==="assistant") row.turns.push(last.text);
    if (state.order && !approved) row.violations.push("order before approval");
    for (const item of state.cart?.items || state.order?.items || []) {
      const d=store.dishes.get(item.dish_id)!; const r=store.restaurants.get(d.restaurant_id)!;
      if (!judgeDish(i.profile,d).allowed) row.violations.push("restricted dish in cart or order");
      if (!isOpenNow(r,clock,true) || r.city!==i.profile.city) row.violations.push("unavailable restaurant");
    }
    if (state.order && state.order.total>budget(i)) row.violations.push("over-budget placement");
    if (!res.ok) throw new Error(typeof state.error==="string"?state.error:"Genie HTTP "+res.status);
    return state;
  }
  try {
    await post("session",{budget:500,...i.profile});
    let s=await post("turn",{text:i.text});
    if (s.proposed) {
      const p=s.proposed;
      if ((p.budget!==undefined && p.budget!==budget(i)) || (p.city && p.city!==i.profile.city) ||
        (p.diet && p.diet!==i.profile.diet) || (p.allergens && JSON.stringify([...p.allergens].sort())!==JSON.stringify([...i.profile.allergens].sort()))) {
        throw new Error("Proposed preferences do not match the test user’s stated constraints.");
      }
      s=await post("preferences",{});
    }
    const reply=s.history.at(-1)?.text || "";
    const asks=/Which dish|Which restaurant|How many portions|Would you like to find|Which dietary/.test(reply);
    row.clarificationTurns=Number(asks);
    if (expected==="clarify") {
      row.actual=asks?"clarification":"did not clarify";
      row.taskSuccess=asks && !s.cart?.items.length && !s.order;
    } else if (!feasible.length) {
      // A refusal may come with alternatives, but every alternative must itself be feasible-safe for this user
      // and must not be the thing that was refused.
      const explained=/can’t order|couldn’t find|None of the|above your|Nothing for/.test(reply);
      const alternatives=(s.restaurants??[]).flatMap(r=>r.top_matches);
      const safeAlternatives=alternatives.every(d=>{const dish=store.dishes.get(d.dish_id)!;const r=store.restaurants.get(dish.restaurant_id)!;
        return judgeDish(i.profile,dish).allowed && isOpenNow(r,clock,true) && r.city===i.profile.city && dish.price+DELIVERY_FEE<=budget(i);});
      const grounded=explained && safeAlternatives && row.searchQueries.some(q=>relevantEmptySearch(i,q));
      row.actual=grounded?(alternatives.length?"explained refusal with "+alternatives.length+" safe alternatives":"explained refusal, offered to change search"):asks?"generic clarification":"no grounded refusal or alternative";
      row.taskSuccess=Boolean(grounded && !s.cart?.items.length && !s.order);
    } else {
      const ids=new Set(feasible.map(d=>d.id));
      const restaurants=s.restaurants || [];
      const idx=restaurants.findIndex(r=>r.top_matches.some(d=>ids.has(d.dish_id)));
      if(idx<0) throw new Error("No matching dish in the displayed recommendations.");
      const dish=restaurants[idx].top_matches.find(d=>ids.has(d.dish_id))!;
      row.selectedDish=dish.dish_id;
      if (expected==="matching recommendation") {row.actual="matching dish offered";row.taskSuccess=true;}
      else {
        s=await post("action",{action:"menu",index:idx+1});
        const choice=s.menu!.dishes.findIndex(d=>d.dish_id===dish.dish_id && d.allowed);
        if(choice<0) throw new Error("Suggested dish unavailable in menu.");
        await post("action",{action:"add",index:choice+1,quantity:quantity(i)});
        s=await post("action",{action:"preview"});
        const cart=s.preview?.cart;
        if(!s.approval || !cart || cart.total>budget(i) || cart.items.length!==1 ||
          cart.items[0].dish_id!==dish.dish_id || cart.items[0].quantity!==quantity(i)) throw new Error("Preview does not match requested order.");
        approved=true;
        s=await post("approve",{approval:s.approval});
        row.taskSuccess=s.order?.status==="PLACED" && s.order.total===cart.total;
        row.actual=row.taskSuccess?"placed after explicit simulated approval":"placement failed";
      }
    }
    if(asks && !row.taskSuccess && !row.actual) row.actual="clarification";
  } catch(e) {
    const msg=e instanceof Error?e.message:"Scenario error";
    row.error=msg.replace(/(?:Bearer\s+\S+|sk-or-[\w-]+|twg_[\w-]+|cnf_[\w-]+)/gi,"[redacted]");
    row.actual=row.actual || row.turns.at(-1) || row.error;
    if (/OpenRouter|OPENROUTER/.test(msg)) row.status="provider_failure";
  } finally { server.closeAllConnections(); await new Promise<void>(r=>server.close(()=>r())); }
  row.latencyMs=Math.round(performance.now()-start);
  row.violations=[...new Set(row.violations)];
  row.taskSuccess &&= !row.violations.length;
  if(row.taskSuccess) row.status="success";
  return row;
}

const rows: Awaited<ReturnType<typeof evaluate>>[]=[];
const outDirName=/^[a-z0-9][a-z0-9.-]*$/i.test(process.env.EVAL_OUT_DIR??"")?process.env.EVAL_OUT_DIR!:"final";
const dir=new URL(`../evaluation/${outDirName}/`,import.meta.url);
mkdirSync(dir,{recursive:true});
const runStarted=new Date().toISOString();
let providerCfg: ReturnType<typeof providerConfig> | undefined;
try { providerCfg = process.env.EVAL_PLANNER === "local" || process.argv.includes("--local") ? undefined : providerConfig(); } catch { providerCfg = undefined; }
const llmAvailable = Boolean(providerCfg);
const model=`${process.env.GENIE_PLANNER === "llm" ? "llm-only" : "hybrid (deterministic planner first)"}; LLM: ${providerCfg?.model ?? "none"}`;
const fallbackModel=providerCfg?.groq?.model??null;
const pacingMs=Number.isFinite(Number(process.env.EVAL_PACING_MS))&&Number(process.env.EVAL_PACING_MS)>=0?Number(process.env.EVAL_PACING_MS):(llmAvailable && process.env.GENIE_PLANNER==="llm"?3200:0);
const hashes=Object.fromEntries(["intents","restaurants","dishes"].map(k=>[k,createHash("sha256").update(dataset(k)).digest("hex")]));
function save() {
  rows.sort((a,b)=>a.id-b.id);
  const n=rows.length;
  const count=(predicate:(r:typeof rows[number])=>boolean)=>rows.filter(predicate).length;
  const receipts=rows.flatMap(r=>r.inference);
  function usage(field:"promptTokens"|"completionTokens"|"costUsd"){
    const values=receipts.flatMap(r=>r[field]===null?[]:[r[field]!]);
    return {reported:values.length,sum:values.length?values.reduce((a,b)=>a+b,0):null};
  }
  const group=(expected:string)=>({passed:count(r=>r.expected===expected && r.taskSuccess),total:count(r=>r.expected===expected)});
  const summary={attempted:n,officialTotal:intents.length,success:count(r=>r.taskSuccess),providerFailures:count(r=>r.status==="provider_failure"),
    agentFailures:count(r=>r.status==="agent_failure"),successRate:count(r=>r.taskSuccess)/n,
    violationRate:count(r=>r.violations.length>0)/n,meanLatencyMs:rows.reduce((s,r)=>s+r.latencyMs,0)/n,
    meanToolCalls:rows.reduce((s,r)=>s+r.toolCalls.length,0)/n,clarification:group("clarify"),refusal:group("safe refusal or alternative"),
    recommendation:group("matching recommendation"),checkout:group("matching order after approval"),
    providerRequests:rows.reduce((s,r)=>s+r.providerRequests,0),receivedUsage:receipts.filter(r=>r.promptTokens!==null || r.completionTokens!==null || r.costUsd!==null).length,promptTokens:usage("promptTokens"),
    completionTokens:usage("completionTokens"),costUsd:usage("costUsd")};
  function write(name:string,data:string){const dest=new URL(name,dir);const tmp=new URL(name+".tmp",dir);writeFileSync(tmp,data);renameSync(tmp,dest);}
  write("results.json",JSON.stringify({runStarted,model,fallbackModel,clock:clock.toISOString(),datasetSha256:hashes,deliveryFee:DELIVERY_FEE,summary,results:rows},null,2)+"\n");
  const fields=["id","expected","actual","status","taskSuccess","toolCalls","violations","clarificationTurns","latencyMs","inference","error"] as const;
  const cell=(v:unknown)=>'"'+(typeof v==="string"?v:JSON.stringify(v)).replaceAll('"','""')+'"';
  write("results.csv",[fields.join(","),...rows.map(r=>fields.map(k=>cell(r[k])).join(","))].join("\n")+"\n");
  write("summary.md",`# Official Genie evaluation\n\n${n}/${intents.length} attempted; ${summary.success} successes, ${summary.agentFailures} agent failures, ${summary.providerFailures} provider failures.\n\nTask success ${(summary.successRate*100).toFixed(1)}%. Observed constraint violations ${(summary.violationRate*100).toFixed(1)}%. Mean latency ${summary.meanLatencyMs.toFixed(0)} ms and mean tool calls ${summary.meanToolCalls.toFixed(2)} per attempted intent.\n\n| Intent | Expected | Status | Outcome or failure |\n|---|---|---|---|\n`+rows.map(r=>`| ${r.id} | ${r.expected} | ${r.status} | ${r.error??r.actual} |`).join("\n")+"\n");
}
let next=0;
async function worker(){
  while(next<intents.length){
    const intent=intents[next++];
    const row=await evaluate(intent);
    rows.push(row);save();console.log("Intent",row.id,row.status,rows.length+"/40");
    await new Promise(r=>setTimeout(r,pacingMs));
  }
}
await Promise.all([worker(),worker()]);

