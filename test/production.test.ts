import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp } from "../src/http/app.js";
import { Store } from "../src/domain/store.js";
import { TwiggyService } from "../src/domain/service.js";

let server: Server, base: string;
const saved = { ...process.env };

beforeAll(async () => {
  const svc = new TwiggyService(Store.fromDataset());
  server = createApp(svc, async () => ({ action: "cart" } as never)).listen(0, "127.0.0.1");
  await new Promise<void>(r => server.once("listening", r));
  base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});
afterAll(() => server.close());
afterEach(() => {
  for (const k of ["NODE_ENV", "COOKIE_SECURE", "ALLOW_EVAL_TOKEN", "DATA_DIR"])
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
});

it("serves security headers and cache controls on the health endpoint", async () => {
  const res = await fetch(base + "/health");
  expect(res.status).toBe(200);
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
  const body = await res.json() as { ok: boolean; restaurants: number };
  expect(body).toMatchObject({ ok: true, restaurants: 120 });
});

it("disables the eval-token endpoint in production unless explicitly allowed", async () => {
  const profile = { city: "Pune", diet: "veg", allergens: [], budget: 500 };
  process.env.NODE_ENV = "production";
  delete process.env.ALLOW_EVAL_TOKEN;
  const blocked = await fetch(base + "/api/eval/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
  expect(blocked.status).toBe(404);
  process.env.ALLOW_EVAL_TOKEN = "true";
  const allowed = await fetch(base + "/api/eval/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
  expect(allowed.status).toBe(200);
});

it("rate-limits credential endpoints per client", async () => {
  const statuses: number[] = [];
  for (let i = 0; i < 25; i++) {
    const res = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password" }) });
    statuses.push(res.status);
    if (res.status === 429) break;
  }
  expect(statuses).toContain(401);
  expect(statuses.at(-1)).toBe(429);
  expect(statuses.filter(s => s === 429)).toHaveLength(1);
});

it("forces the Secure attribute on the Genie cookie when COOKIE_SECURE=true", async () => {
  process.env.COOKIE_SECURE = "true";
  const res = await fetch(base + "/api/genie/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ city: "Bengaluru", diet: "veg", allergens: [], budget: 500 }) });
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie") ?? "";
  expect(cookie).toContain("Secure");
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=Strict");
});

it("loads the catalogue from DATA_DIR when set", () => {
  process.env.DATA_DIR = fileURLToPath(new URL("../data", import.meta.url));
  const store = Store.fromDataset();
  expect(store.restaurants.size).toBe(120);
  expect(store.dishes.size).toBe(3000);
});
