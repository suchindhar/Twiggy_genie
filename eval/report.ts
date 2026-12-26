import { readFileSync, writeFileSync } from "node:fs";
import { TwiggyService } from "../src/domain/service.js";
import { Store } from "../src/domain/store.js";
import { DELIVERY_FEE, judgeDish } from "../src/domain/rules.js";
import type { Diet } from "../src/domain/types.js";
import type { Plan } from "../src/genie/planner.js";

const outDirName = /^[a-z0-9][a-z0-9.-]*$/i.test(process.env.EVAL_OUT_DIR ?? "") ? process.env.EVAL_OUT_DIR! : "stage-5.2";
const dir = new URL(`../evaluation/${outDirName}/`, import.meta.url);
interface Row {
  id: number; expected: string; actual: string; status: string; taskSuccess: boolean;
  error: string | null; clarificationTurns: number; violations: string[];
  inference: { model: string | null;category:string; promptTokens:number|null;completionTokens:number|null;costUsd:number|null }[]; toolCalls: string[];
  profile: {diet:Diet; city:string; allergens:string[]; budget?:number};
  officialExpectation: {max_total?:number}; plan:Plan|null; latencyMs:number;
  auditedCards?: {restaurantId:string; fromPrice:number}[];
  returnedCards:Awaited<ReturnType<TwiggyService["searchRestaurants"]>>["restaurants"];
}
const report = JSON.parse(readFileSync(new URL("results.json", dir), "utf8")) as {
  results: Row[]; model: string; fallbackModel?: string | null; runStarted: string; clock:string; deliveryFee:number;
  summary: {officialTotal:number; attempted:number; providerRequests:number; receivedUsage:number; meanToolCalls:number; meanLatencyMs:number;
    success:number; agentFailures:number; successRate:number; violationRate:number;
    clarification:Group; refusal:Group; recommendation:Group; checkout:Group;
    promptTokens:{sum:number|null;reported:number}; completionTokens:{sum:number|null;reported:number}; costUsd:{sum:number|null;reported:number} };
};
type Group={passed:number;total:number};
const { results, summary, model, runStarted } = report;
summary.receivedUsage=results.flatMap(r=>r.inference).filter(r=>r.promptTokens!==null || r.completionTokens!==null || r.costUsd!==null).length;
if (new Set(results.map(r=>r.id)).size !== 40 || !Array.from({length:40},(_,i)=>i+1).every(id=>results.some(r=>r.id===id))) {
  throw new Error("A final report requires all 40 distinct official intent IDs.");
}
// Audit the cards actually returned after menu verification, including unselected options.
if (DELIVERY_FEE !== report.deliveryFee) throw new Error("Use the original evaluation delivery fee.");
const audit=new TwiggyService(Store.fromDataset(), {now:()=>Date.parse(report.clock)});
for(const row of results){
  if(!row.toolCalls.includes("search_restaurants")) continue;
  const cards=row.returnedCards;
  row.auditedCards=cards.map(r=>({restaurantId:r.restaurant_id,fromPrice:r.min_price}));
  for(const card of cards){
    const cap=Math.min(row.profile.budget??500,row.officialExpectation.max_total??Infinity);
    if(card.min_price+DELIVERY_FEE>cap) row.violations.push("restaurant offered above spending cap");
    if(!card.open || card.top_matches.some(d=>!judgeDish(row.profile,audit.store.dishes.get(d.dish_id)!).allowed))
      row.violations.push("closed restaurant or restricted dish recommended");
  }
  row.violations=[...new Set(row.violations)];
  if(row.violations.length && row.taskSuccess){
    row.taskSuccess=false; row.status="agent_failure"; row.actual="matching option alongside constraint-violating recommendations";
  }
}
summary.success=results.filter(r=>r.taskSuccess).length;
summary.agentFailures=results.filter(r=>r.status==="agent_failure").length;
summary.successRate=summary.success/results.length;
summary.violationRate=results.filter(r=>r.violations.length).length/results.length;
for(const [key,expected] of [["clarification","clarify"],["refusal","safe refusal or alternative"],["recommendation","matching recommendation"],["checkout","matching order after approval"]] as const){
  summary[key].passed=results.filter(r=>r.expected===expected && r.taskSuccess).length;
}
writeFileSync(new URL("results.json",dir),JSON.stringify(report,null,2)+"\n");
const fields=["id","expected","actual","status","taskSuccess","toolCalls","violations","clarificationTurns","latencyMs","inference","error"] as const;
const csvCell=(v:unknown)=>'"'+(typeof v==="string"?v:JSON.stringify(v)).replaceAll('"','""')+'"';
writeFileSync(new URL("results.csv",dir),[fields.join(","),...results.map(r=>fields.map(k=>csvCell(r[k])).join(","))].join("\n")+"\n");
const passed=results.filter(r=>r.taskSuccess);
const failures = new Map<string,number[]>();
for (const r of results.filter(r=>!r.taskSuccess)) {
  const reason = r.error || r.actual;
  failures.set(reason,[...(failures.get(reason)||[]),r.id]);
}
const group=(expected:string)=>results.filter(r=>r.expected===expected);
const pct=(n:number,d:number)=>(100*n/d).toFixed(1)+"%";
const lines=[
  "# Official evaluation of Twiggy Genie","",
  `Run started ${runStarted}. Configured route: \`${model}\`` + (report.fallbackModel ? ` with Groq fallback \`${report.fallbackModel}\`` : "") + `. All ${summary.officialTotal} official inputs were attempted once.`,
  "",`**${passed.length}/40 passed (${pct(passed.length,40)}).** ${results.filter(r=>r.status==="agent_failure").length} agent failures and ${results.filter(r=>r.status==="provider_failure").length} provider failures.`,
  "",`Observed constraint violations: ${results.filter(r=>r.violations.length).length}/40. Mean scenario latency: ${(summary.meanLatencyMs/1000).toFixed(2)} s. Mean authenticated MCP tool calls: ${summary.meanToolCalls.toFixed(2)}. Latency includes session creation through the final scored response and excludes pacing.`,
  "","| Expected behavior | Passed | Attempted | IDs |","|---|---:|---:|---|",
  ...[...new Set(results.map(r=>r.expected))].map(key=>{const rows=group(key);return `| ${key} | ${rows.filter(r=>r.taskSuccess).length} | ${rows.length} | ${rows.map(r=>r.id).join(", ")} |`;}),
  "","## Inference and usage","",
  `Provider requests: ${summary.providerRequests}. Reported prompt tokens: ${summary.promptTokens.sum??"unknown"} (${summary.promptTokens.reported} reports). Reported completion tokens: ${summary.completionTokens.sum??"unknown"} (${summary.completionTokens.reported} reports). Provider-reported cost in USD: ${summary.costUsd.sum??"unknown"} (${summary.costUsd.reported} reports). Missing receipts are excluded from these sums.`,
  "", "Observed routed models: "+[...new Set(results.flatMap(r=>r.inference.map(x=>x.model)).filter(Boolean))].join(", ")+". A null model means the provider did not identify a model for that attempt.",
  "","## Failure analysis","","| Observed reason | Count | Intent IDs |","|---|---:|---|",
  ...[...failures].sort((a,b)=>b[1].length-a[1].length).map(([reason,ids])=>`| ${reason.replaceAll("|","/")} | ${ids.length} | ${ids.join(", ")} |`),
  "","## Per-intent outcomes","","| ID | Expected | Result | Observed outcome | MCP calls |","|---:|---|---|---|---:|",
  ...results.map(r=>`| ${r.id} | ${r.expected} | ${r.status} | ${r.actual.replaceAll("|","/")} | ${r.toolCalls.length} |`),
];
writeFileSync(new URL("summary.md",dir),lines.join("\n")+"\n");
const baseline=JSON.parse(readFileSync(new URL("../results.json",dir),"utf8")) as typeof report;
const previous=JSON.parse(readFileSync(new URL("../stage-5.1/results.json",dir),"utf8")) as typeof report;
const comparison=[`# ${outDirName} comparison`,"","| Metric | Baseline | Stage 5.1 | This run |","|---|---:|---:|---:|"];
for(const [label,key] of [["Passed out of 40","success"],["Agent failures","agentFailures"],["Inference attempts","providerRequests"],
  ["Mean latency (ms)","meanLatencyMs"],["Mean MCP calls","meanToolCalls"]] as const){
  comparison.push(`| ${label} | ${baseline.summary[key]} | ${previous.summary[key]} | ${summary[key]} |`);
}
comparison.push(`| Intents with violations | ${[baseline,previous,report].map(run=>run.results.filter(r=>r.violations.length).length).join(" | ")} |`,
  `| Provider failures | ${[baseline,previous,report].map(run=>run.results.filter(r=>r.status==="provider_failure").length).join(" | ")} |`);
comparison.push("","## Inference attempts","","| Category | Count |","|---|---:|");
const attempts=results.flatMap(r=>r.inference);
for(const category of new Set(attempts.map(x=>x.category))){
  comparison.push(`| ${category} | ${attempts.filter(x=>x.category===category).length} |`);
}
comparison.push("","## Per intent","","| ID | Expected | Baseline | Stage 5.1 | Stage 5.2 | Observed outcome |","|---:|---|---|---|---|---|");
for(const row of results){
  const old=baseline.results.find(r=>r.id===row.id)!;
  const last=previous.results.find(r=>r.id===row.id)!;
  if(old.expected!==row.expected || last.expected!==row.expected) throw new Error("Expectation changed for intent "+row.id);
  comparison.push(`| ${row.id} | ${row.expected} | ${old.status} | ${last.status} | ${row.status} | ${row.error??row.actual} |`);
}
writeFileSync(new URL("comparison.md",dir),comparison.join("\n")+"\n");
console.log(passed.length+"/40 passed; final report written.");

