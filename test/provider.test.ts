import { afterEach, expect, it, vi } from "vitest";
import * as config from "../src/genie/config.js";
import { openRouter } from "../src/genie/planner.js";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("rejects missing or blank credentials without printing config values", () => {
  for (const value of [undefined, "", "  "]) {
    expect(() => config.providerConfig({ OPENROUTER_API_KEY: value })).toThrow(/OPENROUTER_API_KEY/);
  }
});

it("omits the Groq fallback without a key and defaults its model with one", () => {
  expect(config.providerConfig({ OPENROUTER_API_KEY: "test-only" }).groq).toBeUndefined();
  expect(config.providerConfig({ OPENROUTER_API_KEY: "test-only", GROQ_API_KEY: "  " }).groq).toBeUndefined();
  expect(config.providerConfig({ OPENROUTER_API_KEY: "test-only", GROQ_API_KEY: "groq-test" }).groq)
    .toEqual({ key: "groq-test", base: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-20b" });
});

it("rejects a non-Groq fallback destination or malformed fallback key", () => {
  expect(() => config.providerConfig({ OPENROUTER_API_KEY: "test-only", GROQ_API_KEY: "groq-test", GROQ_BASE_URL: "https://example.org" })).toThrow(/official HTTPS/);
  expect(() => config.providerConfig({ OPENROUTER_API_KEY: "test-only", GROQ_API_KEY: "has space" })).toThrow(/GROQ_API_KEY/);
});

it("rejects a non-OpenRouter credential destination", () => {
  expect(() => config.providerConfig({ OPENROUTER_API_KEY: "test-only", OPENROUTER_BASE_URL: "https://example.org" })).toThrow(/official HTTPS/);
});

it("sends server-side bearer authentication and reports a safe provider refusal", async () => {
  vi.spyOn(config, "providerConfig").mockReturnValue({ key: "test-only", base: "https://openrouter.ai/api/v1", model: "openrouter/free" });
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer test-only");
    expect(JSON.parse(String(init.body)).model).toBe("openrouter/free");
    return Response.json({ error: { message: "Private diagnostic payload" } }, { status: 401 });
  });
  vi.stubGlobal("fetch", fetchMock);
  await expect(openRouter({})).rejects.toThrow(/^OpenRouter rejected the server credential \(HTTP 401\)\. Check OPENROUTER_API_KEY and restart the server\.$/);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
