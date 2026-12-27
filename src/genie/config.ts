import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

function readLocalSettings() {
  // Production secrets come from the real environment, never a .env file.
  if (process.env.NODE_ENV === "production") return {};
  try {
    return parseEnv(readFileSync(new URL("../../.env", import.meta.url), "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error("Unable to read the server's local provider configuration.");
  }
}

const local = readLocalSettings();
const officialBase = "https://openrouter.ai/api/v1";
const groqBase = "https://api.groq.com/openai/v1";

export interface GroqConfig { key: string; base: string; model: string }
/** `first` is the provider asked first; the other one, if configured, is the fallback. */
export interface ProviderConfig { key: string; base: string; model: string; groq?: GroqConfig; first?: "openrouter" | "groq" }

function groqConfig(env: NodeJS.ProcessEnv): GroqConfig | undefined {
  const key = env.GROQ_API_KEY?.trim();
  if (!key) return undefined;
  if (/\s/.test(key)) throw new Error("Configure a valid GROQ_API_KEY on the server.");
  const base = (env.GROQ_BASE_URL ?? groqBase).trim().replace(/\/+$/, "");
  if (base !== groqBase) throw new Error("GROQ_BASE_URL must point to the official HTTPS API.");
  const model = (env.GROQ_MODEL ?? "openai/gpt-oss-20b").trim();
  if (!model || /\s/.test(model)) throw new Error("GROQ_MODEL must contain a model identifier.");
  return { key, base, model };
}

export function providerConfig(env: NodeJS.ProcessEnv = { ...process.env, ...local }): ProviderConfig {
  const key = env.OPENROUTER_API_KEY?.trim();
  if (!key || /\s/.test(key)) throw new Error("Configure a valid OPENROUTER_API_KEY on the server.");
  const base = (env.OPENROUTER_BASE_URL ?? officialBase).trim().replace(/\/+$/, "");
  if (base !== officialBase) throw new Error("OPENROUTER_BASE_URL must point to the official HTTPS API.");
  const model = (env.OPENROUTER_MODEL ?? "openrouter/auto").trim();
  if (!model || /\s/.test(model)) throw new Error("OPENROUTER_MODEL must contain a model identifier.");
  const groq = groqConfig(env);
  if (!groq) return { key, base, model };
  // The shared free router is slow and often rate limited, so a configured Groq key goes first there.
  const first = env.LLM_PRIMARY?.trim() || (model === "openrouter/free" ? "groq" : "openrouter");
  if (first !== "groq" && first !== "openrouter") throw new Error("LLM_PRIMARY must be openrouter or groq.");
  return { key, base, model, groq, first };
}
