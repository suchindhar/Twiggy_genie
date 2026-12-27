import { TwiggyError, type Cart, type Order, type Preview, type Profile, type User } from "./types.js";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface TokenRecord {
  tokenHash: string;
  userId: string;
  expiresAt: number;
  revokedAt: number | null;
}

export interface GenieSessionRecord {
  id: string;
  userId: string;
  /** Bearer token encrypted at rest (AES-256-GCM, see genie/router.ts). Never plaintext in PostgreSQL. */
  tokenEnc: string;
  /** Serializable Genie session state (history, snapshots, pending, approval). */
  data: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

/** Account-level conversation only. Checkout state and session credentials stay session-scoped. */
export interface CustomerMemory {
  history: {role:"user"|"assistant";text:string}[];
  lastDish?:string;
  spice?:"spicy"|"mild";
  city:string;
}

export interface PlaceOrderContext {
  preview: Preview | null;
  profile: Profile;
  cart: Cart;
  now: number;
}

/**
 * Persistence for mutable user data. The catalogue (restaurants/dishes) is
 * read-only and stays in memory in Store; everything here is per-user state.
 * Implementations: InMemoryRepository (dev/tests) and PgRepository (prod).
 */
export interface MutableRepository {
  createUser(user: User): Promise<void>;
  getUser(id: string): Promise<User | undefined>;
  getUserByEmail(email: string): Promise<User | undefined>;
  saveUser(user: User): Promise<void>;

  insertToken(rec: TokenRecord): Promise<void>;
  getToken(tokenHash: string): Promise<TokenRecord | undefined>;
  revokeToken(tokenHash: string): Promise<void>;

  getCart(userId: string): Promise<Cart>;
  saveCart(cart: Cart): Promise<void>;

  getPreview(id: string): Promise<Preview | undefined>;
  savePreview(preview: Preview): Promise<void>;

  /**
   * Atomic checkout: lock the preview, run `build` (which owns every
   * business check and returns the Order), then insert the order, mark the
   * preview used and clear the cart in the same transaction. Any throw from
   * `build` rolls everything back; a preview can be consumed only once.
   */
  placeOrderAtomic(userId: string, previewId: string, now: number, build: (ctx: PlaceOrderContext) => Order): Promise<Order>;

  getOrder(id: string): Promise<Order | undefined>;
  saveOrder(order: Order): Promise<void>;
  listOrders(userId: string): Promise<Order[]>;

  createGenieSession(rec: GenieSessionRecord): Promise<void>;
  getGenieSession(id: string): Promise<GenieSessionRecord | undefined>;
  saveGenieSession(rec: GenieSessionRecord): Promise<void>;
  deleteGenieSession(id: string): Promise<void>;
  getCustomerMemory(userId:string):Promise<CustomerMemory | undefined>;
  saveCustomerMemory(userId:string, memory:CustomerMemory):Promise<void>;

  close(): Promise<void>;
}

const emptyCart = (userId: string): Cart => ({ userId, restaurant_id: null, items: [] });
const clone = <T>(v: T): T => structuredClone(v);

export class InMemoryRepository implements MutableRepository {
  private users = new Map<string, User>();
  private tokens = new Map<string, TokenRecord>();
  private carts = new Map<string, Cart>();
  private previews = new Map<string, Preview>();
  private orders = new Map<string, Order>();
  private genieSessions = new Map<string, GenieSessionRecord>();
  private customerMemory = new Map<string,CustomerMemory>();
  private txChain: Promise<unknown> = Promise.resolve();

  // A single local server can retain registered accounts between restarts.
  // Guest data, session credentials and outstanding approvals remain ephemeral.
  constructor(private readonly accountFile?: string) {
    if (!accountFile || !existsSync(accountFile)) return;
    const stored = JSON.parse(readFileSync(accountFile, "utf8"));
    this.users = new Map(stored.users);
    this.carts = new Map(stored.carts);
    this.orders = new Map(stored.orders);
    this.customerMemory = new Map(stored.customerMemory ?? []);
  }

  private persistAccounts() {
    if (!this.accountFile) return;
    const users = [...this.users].filter(([, user]) => user.email);
    const ids = new Set(users.map(([id]) => id));
    const carts = [...this.carts].filter(([id]) => ids.has(id));
    const orders = [...this.orders].filter(([, order]) => ids.has(order.userId));
    const customerMemory = [...this.customerMemory].filter(([id]) => ids.has(id));
    mkdirSync(dirname(this.accountFile), { recursive: true, mode: 0o700 });
    const temp = this.accountFile + ".tmp";
    writeFileSync(temp, JSON.stringify({users, carts, orders, customerMemory}), {mode:0o600});
    renameSync(temp, this.accountFile);
  }

  async createUser(user: User): Promise<void> {
    if (user.email && [...this.users.values()].some(u => u.email === user.email))
      throw new TwiggyError("BAD_REQUEST", "An account with this email already exists.");
    this.users.set(user.id, clone(user));
    if (user.email) this.persistAccounts();
  }
  async getUser(id: string): Promise<User | undefined> {
    const u = this.users.get(id);
    return u ? clone(u) : undefined;
  }
  async getUserByEmail(email: string): Promise<User | undefined> {
    const u = [...this.users.values()].find(u => u.email === email.toLowerCase());
    return u ? clone(u) : undefined;
  }
  async saveUser(user: User): Promise<void> {
    this.users.set(user.id, clone(user));
    if (user.email) this.persistAccounts();
  }

  async insertToken(rec: TokenRecord): Promise<void> { this.tokens.set(rec.tokenHash, { ...rec }); }
  async getToken(tokenHash: string): Promise<TokenRecord | undefined> {
    const t = this.tokens.get(tokenHash);
    return t ? { ...t } : undefined;
  }
  async revokeToken(tokenHash: string): Promise<void> {
    const t = this.tokens.get(tokenHash);
    if (t && t.revokedAt === null) t.revokedAt = Date.now();
  }

  async getCart(userId: string): Promise<Cart> {
    const c = this.carts.get(userId);
    return c ? clone(c) : emptyCart(userId);
  }
  async saveCart(cart: Cart): Promise<void> {
    this.carts.set(cart.userId, clone(cart));
    if (this.users.get(cart.userId)?.email) this.persistAccounts();
  }

  async getPreview(id: string): Promise<Preview | undefined> {
    const p = this.previews.get(id);
    return p ? clone(p) : undefined;
  }
  async savePreview(preview: Preview): Promise<void> { this.previews.set(preview.id, clone(preview)); }

  async placeOrderAtomic(userId: string, previewId: string, now: number, build: (ctx: PlaceOrderContext) => Order): Promise<Order> {
    const run = this.txChain.then(() => {
      const preview = this.previews.get(previewId);
      const user = this.users.get(userId);
      if (!user) throw new TwiggyError("UNAUTHORIZED", "Unknown user.");
      const cart = this.carts.get(userId) ? clone(this.carts.get(userId)!) : emptyCart(userId);
      const order = build({ preview: preview ? clone(preview) : null, profile: clone(user.profile), cart, now });
      const stored = this.previews.get(previewId)!;
      stored.usedAt = now;
      this.orders.set(order.id, clone(order));
      this.carts.set(userId, emptyCart(userId));
      if (user.email) this.persistAccounts();
      return clone(order);
    });
    this.txChain = run.catch(() => {});
    return run;
  }

  async getOrder(id: string): Promise<Order | undefined> {
    const o = this.orders.get(id);
    return o ? clone(o) : undefined;
  }
  async saveOrder(order: Order): Promise<void> {
    this.orders.set(order.id, clone(order));
    if (this.users.get(order.userId)?.email) this.persistAccounts();
  }
  async listOrders(userId: string): Promise<Order[]> {
    return [...this.orders.values()].filter(o => o.userId === userId).map(clone);
  }

  async createGenieSession(rec: GenieSessionRecord): Promise<void> { this.genieSessions.set(rec.id, clone(rec)); }
  async getCustomerMemory(userId:string) {
    return clone(this.customerMemory.get(userId));
  }
  async saveCustomerMemory(userId:string,memory:CustomerMemory) {
    if (!this.users.get(userId)?.email) return;
    this.customerMemory.set(userId,clone(memory));
    this.persistAccounts();
  }
  async getGenieSession(id: string): Promise<GenieSessionRecord | undefined> {
    const r = this.genieSessions.get(id);
    return r ? clone(r) : undefined;
  }
  async saveGenieSession(rec: GenieSessionRecord): Promise<void> { this.genieSessions.set(rec.id, clone(rec)); }
  async deleteGenieSession(id: string): Promise<void> { this.genieSessions.delete(id); }

  async close(): Promise<void> {}
}
