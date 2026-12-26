import {afterEach,expect,it,vi} from "vitest";
import {parseAction, openRouter, retryDelay, type InferenceReceipt} from "../src/genie/planner.js";
import {affordable,explicitDish,filters,queries,statedCap} from "../src/genie/discovery.js";
import * as config from "../src/genie/config.js";
import type { Profile } from "../src/domain/types.js";

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
it("accepts a fenced action and preserves its exact target",()=>{
  expect(parseAction('```json\n{"action":"get_menu","index":2}\n```')).toEqual({action:"menu",index:2});
});
it.each([
  ['{"action":"add_to_cart"',"malformed_json"],['{"action":"add_to_cart"}',"missing_or_ambiguous_target"],
  ['{"action":"get_menu","query":"a","index":1}',"missing_or_ambiguous_target"],
  ['{"action":"ask_clarification"}',"missing_question"],['{"action":"place_order"}',"invalid_schema"],
  ['{"action":"view_cart","approval":true}',"invalid_schema"],['{"action":"view_cart","quantity":1}',"invalid_fields"],
  ["","empty_content"],
])("rejects invalid provider content %s",(content,category)=>expect(()=>parseAction(content)).toThrow(category));
const profile:Profile={city:"Pune",diet:"veg",budget:500,allergens:["dairy"],address:{line:"test",lat:0,lng:0}};
it("recognizes the complete catalogue phrase and does not turn an exclusion into a positive target",()=>{
  const names=["Fried Rice","Egg Fried Rice (Regular)"];
  expect(explicitDish("Egg fried rice please",names)).toBe("egg fried rice");
  expect(explicitDish("Any lunch without egg fried rice",names)).toBeUndefined();
});
it("enforces the user's numeric cap independently of an expensive model plan",()=>{
  const f=filters("some sweets under ₹150 for two",profile,{action:"search",max_price:900});
  expect(f.cap).toBe(150); expect(f.portions).toBe(2);
  expect(affordable(70,f,10)).toBe(true); expect(affordable(71,f,10)).toBe(false);
  expect(affordable(undefined,f,0)).toBe(false);
  expect(statedCap("deliver within 30 minutes")).toBeUndefined();
});
it("removes only supported modifiers and preserves concrete dish targets",()=>{
  expect(queries("","light Jain lunch")).toEqual(["light",""]);
  expect(queries("","light shrimp curry")).toEqual(["light prawn curry","prawn curry"]);
  expect(queries("","jain gluten free")).toEqual([""]);
  expect(queries("","vegetarian dinner without dairy")).toEqual([""]);
  expect(queries("","sweets")).toEqual(["dessert"]);
  const f=filters("spicy Jain lunch within 30 minutes, gluten free",profile,{action:"search"});
  expect(f).toMatchObject({diet:"jain",spice:4,minutes:30,allergens:["dairy","gluten"]});
});
function setup(...responses:Response[]){
  vi.spyOn(config,"providerConfig").mockReturnValue({key:"test-only",model:"test-model",base:"https://openrouter.ai/api/v1"});
  const fetch=vi.fn(async()=>responses.shift()!);vi.stubGlobal("fetch",fetch);return fetch;
}
const completion=(content:string,finish_reason="stop")=>Response.json({model:"selected-model",choices:[{finish_reason,message:{content}}]});
it("downgrades incompatible structured output and records the selected model",async()=>{
  const fetch=setup(new Response("",{status:400}),completion('{"action":"view_cart"}'));
  const receipts:InferenceReceipt[]=[];
  expect(await openRouter({},x=>receipts.push(x))).toEqual({action:"cart"});
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(receipts.map(x=>[x.category,x.model])).toEqual([["http_400",null],["ok","selected-model"]]);
  expect(JSON.parse((fetch.mock.calls as unknown as [string,RequestInit][])[1][1].body as string).response_format.type).toBe("json_object");
});
it("drops the reasoning option when structured output is downgraded",async()=>{
  const fetch=setup(new Response("",{status:422}),completion('{"action":"view_cart"}'));
  expect(await openRouter({})).toEqual({action:"cart"});
  const calls=(fetch.mock.calls as unknown as [string,RequestInit][]).map(([,init])=>JSON.parse(String(init.body)));
  expect(calls[0].reasoning).toEqual({effort:"low",exclude:true});
  expect(calls[1].reasoning).toBeUndefined();
  expect(calls[1].response_format.type).toBe("json_object");
});
it("bounds retries and distinguishes interrupted bodies from truncated completions",async()=>{
  const fetch=setup(new Response("{"),completion("{}", "length"));
  const receipts:InferenceReceipt[]=[];
  await expect(openRouter({},x=>receipts.push(x))).rejects.toThrow("parse_truncated");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(receipts.map(x=>x.category)).toEqual(["incomplete_body","parse_truncated"]);
});
it("records a deadline and recovers on a second inference attempt",async()=>{
  vi.spyOn(config,"providerConfig").mockReturnValue({key:"test-only",model:"test-model",base:"https://openrouter.ai/api/v1"});
  vi.spyOn(AbortSignal,"timeout").mockReturnValueOnce(AbortSignal.abort(new Error("deadline")));
  vi.stubGlobal("fetch",vi.fn().mockRejectedValueOnce(new Error("deadline")).mockResolvedValueOnce(completion('{"action":"view_cart"}')));
  const receipts:InferenceReceipt[]=[];
  expect(await openRouter({},r=>receipts.push(r))).toEqual({action:"cart"});
  expect(receipts.map(x=>x.category)).toEqual(["timeout","ok"]);
});
it("reserves a larger retry budget after length termination and never executes its partial action",async()=>{
  const fetch=setup(completion('{"action":"add_to_cart","index":1}',"length"),completion('{"action":"view_cart"}'));
  expect(await openRouter({})).toEqual({action:"cart"});
  const calls=(fetch.mock.calls as unknown as [string,RequestInit][]).map(([,init])=>JSON.parse(String(init.body)));
  expect(calls.map(call=>call.max_tokens)).toEqual([4096,8192]);
  expect(calls.every(call=>call.response_format.type==="json_schema")).toBe(true);
  expect(calls[0].messages[0].content).not.toContain('"properties"');
});
it("supports Retry-After seconds and HTTP dates and defers long quota resets",()=>{
  const now=Date.UTC(2026,0,1);
  expect(retryDelay(new Headers({"retry-after":"3"}),now)).toBe(3000);
  expect(retryDelay(new Headers({"retry-after":new Date(now+5000).toUTCString()}),now)).toBe(5000);
  expect(retryDelay(new Headers({"retry-after":"invalid"}),now)).toBe(1500);
  expect(retryDelay(new Headers({"retry-after":"60"}),now)).toBeNull();
  expect(retryDelay(new Headers({"x-ratelimit-remaining":"0","x-ratelimit-reset":String(now+86400000)}),now)).toBeNull();
  expect(retryDelay(new Headers({"x-ratelimit-reset-tokens":"2.145s"}),now)).toBe(2145);
  expect(retryDelay(new Headers({"x-ratelimit-reset-requests":"14m24s"}),now)).toBeNull();
});
function setupGroq(...responses:Response[]){
  vi.spyOn(config,"providerConfig").mockReturnValue({key:"or-test",model:"openrouter/free",base:"https://openrouter.ai/api/v1",
    groq:{key:"groq-test",model:"openai/gpt-oss-20b",base:"https://api.groq.com/openai/v1"}});
  const fetch=vi.fn(async()=>responses.shift()!);vi.stubGlobal("fetch",fetch);return fetch;
}
it("falls back to Groq after an OpenRouter daily lockout and records both providers",async()=>{
  const fetch=setupGroq(new Response("",{status:429,headers:{"x-ratelimit-remaining":"0","x-ratelimit-reset":String(Date.now()+86400000)}}),
    completion('{"action":"view_cart"}'));
  const receipts:InferenceReceipt[]=[];
  expect(await openRouter({},x=>receipts.push(x))).toEqual({action:"cart"});
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(receipts.map(x=>[x.provider,x.category])).toEqual([["openrouter","http_429"],["groq","ok"]]);
  const groqCall=(fetch.mock.calls as unknown as [string,RequestInit][])[1];
  expect(String(groqCall[0])).toBe("https://api.groq.com/openai/v1/chat/completions");
  const body=JSON.parse(String(groqCall[1].body));
  expect(body.max_completion_tokens).toBe(4096);
  expect(body.max_tokens).toBeUndefined();
  expect(body.reasoning).toBeUndefined();
  expect(body.reasoning_effort).toBe("low");
  expect(body.response_format.type).toBe("json_object");
});
it("feeds the parse failure back on the bounded Groq retry instead of repeating the same prompt",async()=>{
  const fetch=setupGroq(new Response("",{status:429,headers:{"x-ratelimit-remaining":"0","x-ratelimit-reset":String(Date.now()+86400000)}}),
    completion('{"action":"recommend_alternative"}'),completion('{"action":"view_cart"}'));
  expect(await openRouter({})).toEqual({action:"cart"});
  expect(fetch).toHaveBeenCalledTimes(3);
  const bodies=(fetch.mock.calls as unknown as [string,RequestInit][]).map(([,init])=>JSON.parse(String(init.body)));
  expect(bodies[1].messages[0].content).not.toContain("previous JSON action was invalid");
  expect(bodies[2].messages[0].content).toContain("previous JSON action was invalid (parse_missing_target)");
});
it("keeps failures bounded and distinct when the Groq fallback also fails",async()=>{
  const fetch=setupGroq(new Response("",{status:429,headers:{"x-ratelimit-remaining":"0","x-ratelimit-reset":String(Date.now()+86400000)}}),
    new Response("",{status:429,headers:{"retry-after":"60"}}));
  const receipts:InferenceReceipt[]=[];
  await expect(openRouter({},x=>receipts.push(x))).rejects.toThrow(/Groq fallback also failed: Groq returned HTTP 429\./);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(receipts.map(x=>x.provider)).toEqual(["openrouter","groq"]);
});
it("does not retry during a daily quota lockout",async()=>{
  const fetch=setup(new Response("",{status:429,headers:{"x-ratelimit-remaining":"0","x-ratelimit-reset":String(Date.now()+86400000)}}));
  await expect(openRouter({})).rejects.toThrow("HTTP 429");
  expect(fetch).toHaveBeenCalledTimes(1);
});

