import { z } from "zod";
import { providerConfig } from "./config.js";

export const preferences = z.object({
  city: z.string().trim().min(1).max(80),
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: z.array(z.string().trim().min(1).max(60)).max(20),
  budget: z.number().positive(),
});
export const planSchema = z.object({
  action: z.enum(["search", "menu", "add", "cart", "preview", "track", "cancel", "clarify", "alternative", "refuse"]),
  query: z.string().max(120).optional(),
  index: z.number().int().positive().optional(),
  quantity: z.number().int().min(1).max(50).optional(),
  max_price: z.number().positive().optional(),
  question: z.enum(["dish", "restaurant", "quantity", "request", "preferences"]).optional(),
  preferences: preferences.partial().optional(),
});
export type Plan = z.infer<typeof planSchema>;
export type Planner = (input: object) => Promise<Plan>;

const names = {
  search_restaurants: "search", get_menu: "menu", add_to_cart: "add", view_cart: "cart",
  preview_order: "preview", track_order: "track", cancel_order: "cancel",
  ask_clarification: "clarify", recommend_alternative: "alternative", refuse_request: "refuse",
} as const;
const wire = z.strictObject({
  action: z.enum(Object.keys(names) as [keyof typeof names, ...(keyof typeof names)[]]),
  query: planSchema.shape.query, index: planSchema.shape.index, quantity: planSchema.shape.quantity,
  max_price: planSchema.shape.max_price, question: planSchema.shape.question,
  preferences: preferences.partial().strict().optional(),
});
const allowed: Record<Plan["action"], string[]> = {
  search:["query","quantity","max_price"], alternative:["query"], menu:["index","query"],
  add:["index","query","quantity"], cart:[], preview:[], track:[], cancel:[], clarify:["question"], refuse:[],
};
export function parseAction(content: unknown): Plan {
  if (typeof content !== "string" || !content.trim()) throw new Error("empty_content");
  const fenced = /^\s*```(?:json)?\s*\n([\s\S]*?)\n?```\s*$/i.exec(content);
  let value: unknown;
  try { value = JSON.parse(fenced?.[1] ?? content); } catch { throw new Error("malformed_json"); }
  const result = wire.safeParse(value);
  if (!result.success) throw new Error("invalid_schema");
  const p = result.data, action = names[p.action];
  if (Object.keys(p).some(k => !["action","preferences",...allowed[action]].includes(k))) throw new Error("invalid_fields");
  if ((action === "menu" || action === "add") && Number(Boolean(p.query?.trim())) + Number(Boolean(p.index)) !== 1)
    throw new Error("missing_or_ambiguous_target");
  if (action === "clarify" && !p.question) throw new Error("missing_question");
  if (action === "alternative" && !p.query?.trim()) throw new Error("missing_target");
  return { ...p, action };
}

const instructions = `Choose one JSON action. If the request identifies a dish, cuisine, dietary pattern, ingredient or restaurant, search for it even if broad or an allergy might rule it out; clarify only when nothing identifiable was requested or a pronoun has no antecedent in the conversation. Omit query for broad discovery. A menu or add needs one name or ordinal from results already shown; otherwise search first. Checkout means preview only. Only propose explicit preference changes.`;
export type InferenceReceipt = { provider: string; model: string | null; promptTokens: number | null; completionTokens: number | null;
  costUsd: number | null; attempt: number; category: string; finishReason: string | null; httpStatus: number | null };
const contract = z.toJSONSchema(wire);
// The provider only needs the wire shape. Keep all bounds and action-specific checks in parseAction.
const providerContract = {
  type:"object", additionalProperties:false, required:["action"], properties:{
    action:{type:"string",enum:Object.keys(names)}, query:{type:"string"}, index:{type:"integer"},
    quantity:{type:"integer"}, max_price:{type:"number"}, question:{type:"string",enum:planSchema.shape.question.unwrap().options},
    preferences:contract.properties!.preferences,
  },
};
export function retryDelay(headers:Headers, now=Date.now()):number|null {
  const value=headers.get("retry-after")?.trim();
  const requested=value ? (/^\d+$/.test(value) ? Number(value)*1000 : Date.parse(value)-now) : NaN;
  let delay=Number.isNaN(requested) ? 1500 : Math.max(0,requested);
  const reset=headers.get("x-ratelimit-reset");
  if(headers.get("x-ratelimit-remaining")==="0" && reset && /^\d+$/.test(reset)){
    const epoch=Number(reset);
    delay=Math.max(delay,(epoch<1e12 ? epoch*1000 : epoch)-now);
  }
  // Some providers report waits as durations ("2.145s", "14m24s") instead of epochs.
  for(const name of ["x-ratelimit-reset-tokens","x-ratelimit-reset-requests"]){
    const raw=headers.get(name);
    if(!raw) continue;
    let ms=0, matched=false;
    for(const part of raw.trim().matchAll(/([\d.]+)(ms|s|m|h)/g)){ matched=true; const n=Number(part[1]); ms+=part[2]==="ms"?n:part[2]==="s"?n*1000:part[2]==="m"?n*60000:n*3600000; }
    if(matched) delay=Math.max(delay,ms);
  }
  return delay>10000 ? null : Math.max(0,delay);
}
type ProviderTarget = { provider: "openrouter" | "groq"; label: string; key: string; base: string; model: string;
  startStructured: boolean; completionTokensKey: boolean };

export class ProviderUnavailable extends Error {}
async function planWith(target: ProviderTarget, input: object, observe?: (receipt: InferenceReceipt) => void, blockedUntil?: Map<string,number>): Promise<Plan> {
  const { key, base, model, label } = target;
  const blocked = blockedUntil?.get(target.provider) ?? 0;
  if (blocked > Date.now()) {
    throw new ProviderUnavailable(label + " is temporarily rate limited.");
  }
  let structured = target.startStructured, tokenLimit=4096, useReasoning=true, parseFeedback="";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const receipt: InferenceReceipt = { provider: target.provider, attempt, category:"network", model:null, promptTokens:null, completionTokens:null, costUsd:null, finishReason:null, httpStatus:null };
    const signal = AbortSignal.timeout(attempt===1 ? 45000 : 60000);
    let retry = true;
    let backoff=750;
    try {
      const response = await fetch(base + "/chat/completions", {
        method:"POST", redirect:"error", signal,
        headers:{ Authorization:`Bearer ${key}`, "Content-Type":"application/json", "User-Agent":"twiggy-genie/1.0" },
        body:JSON.stringify({model, temperature:0, [target.completionTokensKey?"max_completion_tokens":"max_tokens"]:tokenLimit,
          ...(target.provider==="openrouter" && useReasoning?{reasoning:{effort:"low",exclude:true}}:{}),
          ...(target.provider==="groq" && useReasoning && model.startsWith("openai/gpt-oss")?{reasoning_effort:"low"}:{}),
          messages:[{role:"system",content:(structured ? instructions : instructions+"\n"+JSON.stringify(providerContract))+(parseFeedback?`\nYour previous JSON action was invalid (${parseFeedback}). Return a different valid JSON action only, with every field that action requires and no fields it forbids.`:"")}, {role:"user",content:JSON.stringify(input)}],
          response_format:structured ? {type:"json_schema", json_schema:{name:"food_action",schema:providerContract}} : {type:"json_object"} }),
      });
      receipt.httpStatus=response.status;
      if (!response.ok) {
        receipt.category="http_"+response.status;
        retry=[400,404,408,422,429,502,503,504].includes(response.status);
        if(response.status===429 || response.status===503){
          const delay=retryDelay(response.headers);
          if(delay===null) {
            retry=false;
            const reset=Number(response.headers.get("x-ratelimit-reset"));
            const until=reset>1e12 ? reset : reset*1000;
            if (until>Date.now() && response.headers.get("x-ratelimit-remaining")==="0")
              blockedUntil?.set(target.provider,until);
          }
          else backoff=delay;
        }
        if ([400,404,422].includes(response.status)) { structured=false; useReasoning=false; }
        await response.body?.cancel();
        if (response.status===401 && target.provider==="openrouter") throw new Error("OpenRouter rejected the server credential (HTTP 401). Check OPENROUTER_API_KEY and restart the server.");
        throw new Error(`${label} returned HTTP ${response.status}.`);
      }
      receipt.category="incomplete_body";
      const body=await response.json();
      const amount=(v:unknown)=>typeof v==="number" && Number.isFinite(v)?v:null;
      receipt.model=typeof body.model==="string"?body.model:null;
      receipt.promptTokens=amount(body.usage?.prompt_tokens); receipt.completionTokens=amount(body.usage?.completion_tokens);
      receipt.costUsd=amount(body.usage?.cost); receipt.finishReason=body.choices?.[0]?.finish_reason??null;
      if(body.error || receipt.finishReason==="error"){receipt.category="upstream";throw new Error(`${label} upstream failure.`);}
      receipt.category="parse";
      if(receipt.finishReason==="length"){ tokenLimit=8192; throw new Error("truncated"); }
      const plan=parseAction(body.choices?.[0]?.message?.content);
      receipt.category="ok";
      return plan;
    } catch(err) {
      if(signal.aborted) receipt.category="timeout";
      if(receipt.category==="parse") receipt.category="parse_"+(err instanceof Error?err.message:"unknown");
      if(receipt.category.startsWith("parse_")) parseFeedback=receipt.category;
      if(attempt===2 || !retry) {
        if(receipt.category.startsWith("parse_")) throw new Error("The model returned an invalid action ("+receipt.category+"). Please rephrase your request.");
        if(receipt.category.startsWith("http_")) {
          if (responseIsUnavailable(receipt.httpStatus)) throw new ProviderUnavailable(`${label} returned HTTP ${receipt.httpStatus}.`);
          throw err;
        }
        throw new ProviderUnavailable(`${label} inference failed (`+receipt.category+"). Please try again.");
      }
      await new Promise(resolve=>setTimeout(resolve,backoff));
    } finally { observe?.(receipt); }
  }
  throw new Error(`${label} inference unavailable.`);
}

function responseIsUnavailable(status: number | null) {
  return status === 429 || status === 408 || (status !== null && status >= 500);
}

export function interactivePlanner(): Planner {
  const cooldowns = new Map<string,number>();
  return input => openRouter(input, undefined, cooldowns);
}

export async function openRouter(input: object, observe?: (receipt: InferenceReceipt) => void, cooldowns?: Map<string,number>): Promise<Plan> {
  const cfg = providerConfig();
  const primary: ProviderTarget = { provider:"openrouter", label:"OpenRouter", key:cfg.key, base:cfg.base, model:cfg.model, startStructured:true, completionTokensKey:false };
  try {
    return await planWith(primary, input, observe, cooldowns);
  } catch (primaryError) {
    if (!cfg.groq) throw primaryError;
    // Groq rejects the optional-property strict schema, so start from the
    // json_object downgrade (contract in the system prompt) directly.
    const fallback: ProviderTarget = { provider:"groq", label:"Groq", key:cfg.groq.key, base:cfg.groq.base, model:cfg.groq.model, startStructured:false, completionTokensKey:true };
    try {
      return await planWith(fallback, input, observe, cooldowns);
    } catch (groqError) {
      const mine = primaryError instanceof Error ? primaryError.message : "OpenRouter inference failed.";
      const theirs = groqError instanceof Error ? groqError.message : "Groq inference failed.";
      const message = `${mine} Groq fallback also failed: ${theirs}`;
      if (groqError instanceof ProviderUnavailable || primaryError instanceof ProviderUnavailable) throw new ProviderUnavailable(message);
      throw new Error(message);
    }
  }
}

