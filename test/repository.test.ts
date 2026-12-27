/**
 * Repository contract + restart-survival tests (deterministic, in-memory).
 *
 * PostgreSQL integration suite at the bottom is gated on TEST_DATABASE_URL.
 * On the Hostinger VPS:
 *   createdb twiggy_test
 *   TEST_DATABASE_URL=postgres://twiggy@localhost:5432/twiggy_test npm test
 * The database name must contain "test"; the suite truncates its tables and
 * refuses to run against anything else. Never point it at production.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Store } from "../src/domain/store.js";
import { TwiggyService } from "../src/domain/service.js";
import { InMemoryRepository, type MutableRepository } from "../src/domain/repository.js";
import { PgRepository } from "../src/db/pgRepository.js";
import { migrationsDir, runMigrations } from "../src/db/migrate.js";
import { createApp } from "../src/http/app.js";
import type { Order } from "../src/domain/types.js";

const NOW = Date.parse("2026-12-21T13:00:00Z");
it("restores local accounts and orders after restart without saving browser credentials", async () => {
  const dir = mkdtempSync(join(tmpdir(),"twiggy-account-"));
  const file = join(dir,"accounts.json");
  try {
    const first = mkSvc(new InMemoryRepository(file));
    const user = await first.createUser({email:"local@example.test",password:"local-test-password",diet:"veg",city:"Bengaluru"});
    const token = await first.issueToken(user.id);
    await first.addToCart(user.id,"D0001");
    const preview = await first.previewOrder(user.id);
    await first.placeOrder(user.id,preview.confirmation_id);
    const memory={city:"Bengaluru",lastDish:"masala dosa",history:[{role:"user" as const,text:"Masala dosa"}]};
    await first.repo.saveCustomerMemory(user.id,memory);
    const stored = readFileSync(file,"utf8");
    expect(stored).not.toContain("local-test-password");
    expect(stored).not.toContain(token);
    expect(stored).not.toContain(preview.confirmation_id + '":');
    const restarted = mkSvc(new InMemoryRepository(file));
    const login = await restarted.login("LOCAL@example.test","local-test-password");
    expect((await restarted.userForToken(login)).id).toBe(user.id);
    expect(await restarted.listOrders(user.id)).toHaveLength(1);
    expect(await restarted.repo.getCustomerMemory(user.id)).toEqual(memory);
    expect(await restarted.repo.getCustomerMemory("other")).toBeUndefined();
    await expect(restarted.userForToken(token)).rejects.toMatchObject({code:"UNAUTHORIZED"});
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
const mkSvc = (repository: MutableRepository = new InMemoryRepository(), now: () => number = () => NOW) =>
  new TwiggyService(Store.fromDataset(), { now, repository });

const dummyOrder = (userId: string, previewId: string): Order => ({
  id: "ord_test1", userId, previewId, restaurant_id: "R001",
  items: [{ dish_id: "D0001", name: "Masala Dosa", quantity: 1, unit_price: 343 }],
  subtotal: 343, delivery_fee: 0, total: 343, eta_minutes: 20,
  address: { line: "x", lat: 0, lng: 0 }, placedAt: NOW, cancelledAt: null,
});

async function seededRepo(): Promise<{ repo: InMemoryRepository; svc: TwiggyService; userId: string; previewId: string }> {
  const repo = new InMemoryRepository();
  const svc = mkSvc(repo);
  const u = await svc.createUser({ diet: "veg", city: "Bengaluru", budget: 500 });
  await svc.addToCart(u.id, "D0001");
  const p = await svc.previewOrder(u.id);
  return { repo, svc, userId: u.id, previewId: p.confirmation_id };
}

describe("InMemoryRepository contract", () => {
  it("round-trips users, tokens, carts, previews and genie sessions with clone isolation", async () => {
    const repo = new InMemoryRepository();
    const svc = mkSvc(repo);
    const u = await svc.createUser({ email: "a@example.com", password: "password-1", diet: "veg", city: "Pune", budget: 400 });
    expect((await repo.getUser(u.id))?.email).toBe("a@example.com");
    expect((await repo.getUserByEmail("A@Example.com"))?.id).toBe(u.id);
    await expect(repo.createUser({ ...u, id: "other-id" })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const token = await svc.issueToken(u.id);
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256").update(token).digest("hex");
    const rec = await repo.getToken(hash);
    expect(rec?.userId).toBe(u.id);
    expect(rec && repo instanceof InMemoryRepository && !JSON.stringify(rec).includes(token)).toBe(true);

    const cart = await repo.getCart(u.id);
    cart.items.push({ dish_id: "D0001", quantity: 1 });
    cart.restaurant_id = "R001";
    await repo.saveCart(cart);
    const loaded = await repo.getCart(u.id);
    loaded.items[0].quantity = 99; // mutating the returned clone must not leak into storage
    expect((await repo.getCart(u.id)).items[0].quantity).toBe(1);

    await repo.createGenieSession({ id: "s1", userId: u.id, tokenEnc: "enc", data: { history: [] }, createdAt: NOW, updatedAt: NOW });
    expect((await repo.getGenieSession("s1"))?.userId).toBe(u.id);
    await repo.saveGenieSession({ id: "s1", userId: u.id, tokenEnc: "enc2", data: { history: [{ role: "user", text: "hi" }] }, createdAt: NOW, updatedAt: NOW + 1 });
    expect(((await repo.getGenieSession("s1"))?.data.history as unknown[]).length).toBe(1);
    await repo.deleteGenieSession("s1");
    expect(await repo.getGenieSession("s1")).toBeUndefined();
  });

  it("placeOrderAtomic rolls back when build throws and commits exactly once on success", async () => {
    const { repo, svc, userId, previewId } = await seededRepo();
    await expect(repo.placeOrderAtomic(userId, previewId, NOW, () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(await repo.listOrders(userId)).toHaveLength(0);
    expect((await repo.getPreview(previewId))?.usedAt).toBeNull();
    expect((await repo.getCart(userId)).items).toHaveLength(1);
    void svc;

    const order = await repo.placeOrderAtomic(userId, previewId, NOW, ({ preview }) => {
      if (!preview || preview.usedAt !== null) throw new Error("CONFIRMATION_USED");
      return dummyOrder(userId, previewId);
    });
    expect(order.id).toBe("ord_test1");
    expect((await repo.getPreview(previewId))?.usedAt).toBe(NOW);
    expect((await repo.getCart(userId)).items).toHaveLength(0);
    expect(await repo.listOrders(userId)).toHaveLength(1);
  });
});

describe("token policy (service level)", () => {
  it("rejects revoked and expired (30-day) tokens, accepts fresh ones from async password login", async () => {
    let t = NOW;
    const svc = mkSvc(new InMemoryRepository(), () => t);
    const u = await svc.createUser({ email: "tok@example.com", password: "password-1", diet: "veg", city: "Pune" });
    const loginToken = await svc.login("tok@example.com", "password-1");
    expect((await svc.userForToken(loginToken)).id).toBe(u.id);

    await svc.revokeToken(loginToken);
    await expect(svc.userForToken(loginToken)).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    const fresh = await svc.issueToken(u.id);
    t = NOW + 29 * 24 * 3600 * 1000;
    expect((await svc.userForToken(fresh)).id).toBe(u.id);
    t = NOW + 31 * 24 * 3600 * 1000;
    await expect(svc.userForToken(fresh)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(svc.login("tok@example.com", "wrong-password")).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});

describe("transactional checkout under concurrency and restart", () => {
  it("allows exactly one of two concurrent placeOrder calls for the same preview", async () => {
    const { svc, userId, previewId } = await seededRepo();
    const results = await Promise.allSettled([
      svc.placeOrder(userId, previewId),
      svc.placeOrder(userId, previewId),
    ]);
    const fulfilled = results.filter(r => r.status === "fulfilled");
    const rejected = results.filter(r => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason.code).toBe("CONFIRMATION_USED");
    expect(await svc.listOrders(userId)).toHaveLength(1);
  });

  it("orders, carts and tokens survive a restart (new service over the same repository)", async () => {
    const repo = new InMemoryRepository();
    const svc1 = mkSvc(repo);
    const u = await svc1.createUser({ diet: "veg", city: "Bengaluru", budget: 500 });
    const token = await svc1.issueToken(u.id);
    await svc1.addToCart(u.id, "D0001");
    const p = await svc1.previewOrder(u.id);
    const order = await svc1.placeOrder(u.id, p.confirmation_id);

    const svc2 = mkSvc(repo); // simulated process restart
    expect((await svc2.trackOrder(u.id, order.order_id)).status).toBe("PLACED");
    expect((await svc2.viewCart(u.id)).items).toHaveLength(0);
    expect((await svc2.userForToken(token)).id).toBe(u.id);
  });
});

describe("genie sessions survive a restart", () => {
  it("history and pending clarification persist across app instances sharing a repository", async () => {
    const repo = new InMemoryRepository();
    const svc = mkSvc(repo);
    const failingPlanner = vi.fn(async () => { throw new Error("planner unavailable"); });
    const start = async (planner: typeof failingPlanner) => {
      const app = createApp(svc, planner as never);
      const server: Server = app.listen(0, "127.0.0.1");
      await new Promise<void>(r => server.once("listening", r));
      return { server, base: "http://127.0.0.1:" + (server.address() as AddressInfo).port };
    };
    const post = (base: string, cookie: string, path: string, body: object) =>
      fetch(`${base}/api/genie/${path}`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) })
        .then(r => r.json() as Promise<any>);

    const first = await start(failingPlanner);
    const sessionRes = await fetch(first.base + "/api/genie/session", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ city: "Pune", diet: "veg", allergens: [], budget: 500 }),
    });
    expect(sessionRes.status).toBe(200);
    const cookie = sessionRes.headers.get("set-cookie")!.split(";")[0];
    const turn = await post(first.base, cookie, "turn", { text: "make it two" });
    expect(turn.history.at(-1).text).toMatch(/Which dish/);
    first.server.close();

    const second = await start(failingPlanner);
    const stateRes = await fetch(second.base + "/api/genie/state", { headers: { cookie } });
    expect(stateRes.status).toBe(200);
    const state = await stateRes.json() as any;
    expect(state.history.some((m: any) => m.role === "user" && m.text === "make it two")).toBe(true);
    expect(state.history.at(-1).text).toMatch(/Which dish/);
    second.server.close();
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("PostgreSQL integration (TEST_DATABASE_URL required)", () => {
  let repo: PgRepository;
  const clean = async () => {
    await repo.pool.query("DELETE FROM genie_sessions; DELETE FROM orders; DELETE FROM previews; DELETE FROM carts; DELETE FROM api_tokens; DELETE FROM users");
  };
  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL!;
    const dbName = new URL(url).pathname;
    if (!dbName.includes("test")) throw new Error(`Refusing to run integration tests against non-test database ${dbName}`);
    repo = PgRepository.fromDatabaseUrl(url);
    await runMigrations(repo.pool, migrationsDir());
    await clean();
  }, 60_000);
  afterAll(async () => { await clean().catch(() => {}); await repo.close(); });

  it("migrations apply idempotently", async () => {
    expect(await runMigrations(repo.pool, migrationsDir())).toEqual([]);
  });

  it("full flow: async password auth, expiring token, transactional checkout, restart reads", async () => {
    const svc = mkSvc(repo);
    const u = await svc.createUser({ email: "pg@example.com", password: "password-1", diet: "veg", city: "Bengaluru", budget: 500 });
    const token = await svc.login("pg@example.com", "password-1");
    expect((await svc.userForToken(token)).id).toBe(u.id);

    await svc.addToCart(u.id, "D0001");
    const p = await svc.previewOrder(u.id);
    const results = await Promise.allSettled([svc.placeOrder(u.id, p.confirmation_id), svc.placeOrder(u.id, p.confirmation_id)]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")).toHaveLength(1);

    const svc2 = mkSvc(repo); // simulated restart over the same database
    expect(await svc2.listOrders(u.id)).toHaveLength(1);
    expect((await svc2.viewCart(u.id)).items).toHaveLength(0);

    await svc2.revokeToken(token);
    await expect(svc2.userForToken(token)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  }, 60_000);
});
