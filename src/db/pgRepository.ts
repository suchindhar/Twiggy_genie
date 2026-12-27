import pg from "pg";
import { TwiggyError, type Cart, type Order, type Preview, type User } from "../domain/types.js";
import type { CustomerMemory, GenieSessionRecord, MutableRepository, PlaceOrderContext, TokenRecord } from "../domain/repository.js";

const ts = (ms: number) => new Date(ms);
const ms = (v: unknown): number => (v instanceof Date ? v.getTime() : new Date(String(v)).getTime());

function userFromRow(r: Record<string, unknown>): User {
  return {
    id: String(r.id),
    email: (r.email as string | null) ?? null,
    passwordHash: (r.password_hash as string | null) ?? null,
    profile: r.profile as User["profile"],
    createdAt: ms(r.created_at),
  };
}
function previewFromRow(r: Record<string, unknown>): Preview {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    checkoutHash: String(r.checkout_hash),
    total: Number(r.total),
    requiresHighValueAck: Boolean(r.requires_high_value_ack),
    warnings: (r.warnings as string[]) ?? [],
    createdAt: ms(r.created_at),
    expiresAt: ms(r.expires_at),
    usedAt: r.used_at ? ms(r.used_at) : null,
  };
}
function orderFromRow(r: Record<string, unknown>): Order {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    previewId: String(r.preview_id),
    restaurant_id: String(r.restaurant_id),
    items: r.items as Order["items"],
    subtotal: Number(r.subtotal),
    delivery_fee: Number(r.delivery_fee),
    total: Number(r.total),
    eta_minutes: Number(r.eta_minutes),
    address: r.address as Order["address"],
    placedAt: ms(r.placed_at),
    cancelledAt: r.cancelled_at ? ms(r.cancelled_at) : null,
  };
}
const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === "23505";

export class PgRepository implements MutableRepository {
  constructor(public pool: pg.Pool) {}

  static fromDatabaseUrl(url: string): PgRepository {
    const ssl = /[?&]sslmode=require/.test(url) ? { rejectUnauthorized: true } : undefined;
    return new PgRepository(new pg.Pool({ connectionString: url, ...(ssl ? { ssl } : {}) }));
  }

  async createUser(user: User): Promise<void> {
    try {
      await this.pool.query(
        "INSERT INTO users (id, email, password_hash, profile, created_at) VALUES ($1,$2,$3,$4,$5)",
        [user.id, user.email, user.passwordHash, JSON.stringify(user.profile), ts(user.createdAt)],
      );
    } catch (e) {
      if (isUniqueViolation(e)) throw new TwiggyError("BAD_REQUEST", "An account with this email already exists.");
      throw e;
    }
  }
  async getUser(id: string): Promise<User | undefined> {
    const { rows } = await this.pool.query("SELECT * FROM users WHERE id = $1", [id]);
    return rows[0] ? userFromRow(rows[0]) : undefined;
  }
  async getUserByEmail(email: string): Promise<User | undefined> {
    const { rows } = await this.pool.query("SELECT * FROM users WHERE email = $1", [email.toLowerCase()]);
    return rows[0] ? userFromRow(rows[0]) : undefined;
  }
  async saveUser(user: User): Promise<void> {
    await this.pool.query("UPDATE users SET email = $2, password_hash = $3, profile = $4 WHERE id = $1",
      [user.id, user.email, user.passwordHash, JSON.stringify(user.profile)]);
  }

  async insertToken(rec: TokenRecord): Promise<void> {
    await this.pool.query("INSERT INTO api_tokens (token_hash, user_id, expires_at, revoked_at) VALUES ($1,$2,$3,$4)",
      [rec.tokenHash, rec.userId, ts(rec.expiresAt), rec.revokedAt ? ts(rec.revokedAt) : null]);
  }
  async getToken(tokenHash: string): Promise<TokenRecord | undefined> {
    const { rows } = await this.pool.query("SELECT * FROM api_tokens WHERE token_hash = $1", [tokenHash]);
    if (!rows[0]) return undefined;
    const r = rows[0];
    return { tokenHash: String(r.token_hash), userId: String(r.user_id), expiresAt: ms(r.expires_at), revokedAt: r.revoked_at ? ms(r.revoked_at) : null };
  }
  async revokeToken(tokenHash: string): Promise<void> {
    await this.pool.query("UPDATE api_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL", [tokenHash]);
  }

  async getCart(userId: string): Promise<Cart> {
    const { rows } = await this.pool.query("SELECT * FROM carts WHERE user_id = $1", [userId]);
    if (!rows[0]) return { userId, restaurant_id: null, items: [] };
    return { userId, restaurant_id: (rows[0].restaurant_id as string | null) ?? null, items: (rows[0].items as Cart["items"]) ?? [] };
  }
  async saveCart(cart: Cart): Promise<void> {
    await this.pool.query(
      "INSERT INTO carts (user_id, restaurant_id, items) VALUES ($1,$2,$3) ON CONFLICT (user_id) DO UPDATE SET restaurant_id = EXCLUDED.restaurant_id, items = EXCLUDED.items",
      [cart.userId, cart.restaurant_id, JSON.stringify(cart.items)],
    );
  }

  async getPreview(id: string): Promise<Preview | undefined> {
    const { rows } = await this.pool.query("SELECT * FROM previews WHERE id = $1", [id]);
    return rows[0] ? previewFromRow(rows[0]) : undefined;
  }
  async savePreview(preview: Preview): Promise<void> {
    await this.pool.query(
      "INSERT INTO previews (id, user_id, checkout_hash, total, requires_high_value_ack, warnings, created_at, expires_at, used_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO UPDATE SET used_at = EXCLUDED.used_at",
      [preview.id, preview.userId, preview.checkoutHash, preview.total, preview.requiresHighValueAck, JSON.stringify(preview.warnings), ts(preview.createdAt), ts(preview.expiresAt), preview.usedAt ? ts(preview.usedAt) : null],
    );
  }

  async placeOrderAtomic(userId: string, previewId: string, now: number, build: (ctx: PlaceOrderContext) => Order): Promise<Order> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const p = await client.query("SELECT * FROM previews WHERE id = $1 FOR UPDATE", [previewId]);
      const preview = p.rows[0] ? previewFromRow(p.rows[0]) : null;
      const u = await client.query("SELECT * FROM users WHERE id = $1", [userId]);
      if (!u.rows[0]) throw new TwiggyError("UNAUTHORIZED", "Unknown user.");
      const profile = userFromRow(u.rows[0]).profile;
      await client.query("INSERT INTO carts (user_id, restaurant_id, items) VALUES ($1, NULL, '[]'::jsonb) ON CONFLICT (user_id) DO NOTHING", [userId]);
      const c = await client.query("SELECT * FROM carts WHERE user_id = $1 FOR UPDATE", [userId]);
      const cart: Cart = { userId, restaurant_id: (c.rows[0].restaurant_id as string | null) ?? null, items: (c.rows[0].items as Cart["items"]) ?? [] };
      const order = build({ preview, profile, cart, now });
      await client.query(
        "INSERT INTO orders (id, user_id, preview_id, restaurant_id, items, subtotal, delivery_fee, total, eta_minutes, address, placed_at, cancelled_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
        [order.id, order.userId, order.previewId, order.restaurant_id, JSON.stringify(order.items), order.subtotal, order.delivery_fee, order.total, order.eta_minutes, JSON.stringify(order.address), ts(order.placedAt), order.cancelledAt ? ts(order.cancelledAt) : null],
      );
      await client.query("UPDATE previews SET used_at = $2 WHERE id = $1", [previewId, ts(now)]);
      await client.query("UPDATE carts SET restaurant_id = NULL, items = '[]'::jsonb WHERE user_id = $1", [userId]);
      await client.query("COMMIT");
      return order;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  async getOrder(id: string): Promise<Order | undefined> {
    const { rows } = await this.pool.query("SELECT * FROM orders WHERE id = $1", [id]);
    return rows[0] ? orderFromRow(rows[0]) : undefined;
  }
  async saveOrder(order: Order): Promise<void> {
    await this.pool.query("UPDATE orders SET cancelled_at = $2 WHERE id = $1", [order.id, order.cancelledAt ? ts(order.cancelledAt) : null]);
  }
  async listOrders(userId: string): Promise<Order[]> {
    const { rows } = await this.pool.query("SELECT * FROM orders WHERE user_id = $1 ORDER BY placed_at DESC", [userId]);
    return rows.map(orderFromRow);
  }

  async createGenieSession(rec: GenieSessionRecord): Promise<void> {
    await this.pool.query("INSERT INTO genie_sessions (id, user_id, token_enc, data, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6)",
      [rec.id, rec.userId, rec.tokenEnc, JSON.stringify(rec.data), ts(rec.createdAt), ts(rec.updatedAt)]);
  }
  async getGenieSession(id: string): Promise<GenieSessionRecord | undefined> {
    const { rows } = await this.pool.query("SELECT * FROM genie_sessions WHERE id = $1", [id]);
    if (!rows[0]) return undefined;
    const r = rows[0];
    return { id: String(r.id), userId: String(r.user_id), tokenEnc: String(r.token_enc), data: r.data as Record<string, unknown>, createdAt: ms(r.created_at), updatedAt: ms(r.updated_at) };
  }
  async saveGenieSession(rec: GenieSessionRecord): Promise<void> {
    await this.pool.query("INSERT INTO genie_sessions (id, user_id, token_enc, data, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO UPDATE SET token_enc = EXCLUDED.token_enc, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at",
      [rec.id, rec.userId, rec.tokenEnc, JSON.stringify(rec.data), ts(rec.createdAt), ts(rec.updatedAt)]);
  }
  async deleteGenieSession(id: string): Promise<void> {
    await this.pool.query("DELETE FROM genie_sessions WHERE id = $1", [id]);
  }
  async getCustomerMemory(userId:string) {
    const {rows} = await this.pool.query<{memory:CustomerMemory}>("SELECT memory FROM genie_memory WHERE user_id = $1",[userId]);
    return rows[0]?.memory;
  }
  async saveCustomerMemory(userId:string,memory:CustomerMemory) {
    await this.pool.query(
      "INSERT INTO genie_memory (user_id, memory) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET memory = EXCLUDED.memory",
      [userId, JSON.stringify(memory)]
    );
  }

  async close(): Promise<void> { await this.pool.end(); }
}
