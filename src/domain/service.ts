import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { InMemoryRepository, type MutableRepository } from "./repository.js";
import {
  DELIVERY_FEE,
  HIGH_VALUE_THRESHOLD,
  PREVIEW_TTL_MS,
  etaMinutes,
  isOpenNow,
  judgeDish,
  parseAllergens,
  sanitizeDescription,
  dishQueryMatcher,
} from "./rules.js";
import { Store } from "./store.js";
import {
  ORDER_STATUSES,
  TwiggyError,
  type Cart,
  type Diet,
  type Dish,
  type Order,
  type OrderStatus,
  type Profile,
  type Restaurant,
  type User,
} from "./types.js";

export interface SearchFilters {
  query?: string;
  cuisine?: string;
  city?: string;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  include_closed?: boolean;
  limit?: number;
}

export interface ServiceOptions {
  now?: () => number;
  enforceOpenHours?: boolean;
  /** Seconds after placement at which each status begins. */
  statusOffsetsSec?: number[];
  /** Mutable user-data persistence. Defaults to in-memory (dev/tests). */
  repository?: MutableRepository;
}

export const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30-day bearer token expiry
const scryptAsync = promisify(scrypt);

const DEFAULT_OFFSETS = [0, 20, 60, 180, 420]; // PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED
const CANCELLABLE: OrderStatus[] = ["PLACED", "ACCEPTED"];

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export class TwiggyService {
  private now: () => number;
  private enforceHours: boolean;
  private offsets: number[];

  constructor(
    public store: Store,
    opts: ServiceOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.enforceHours = opts.enforceOpenHours ?? true;
    this.offsets = opts.statusOffsetsSec ?? DEFAULT_OFFSETS;
    this.repo = opts.repository ?? new InMemoryRepository();
  }
  readonly repo: MutableRepository;

  // ---------- users & auth ----------

  async createUser(input: {
    name?: string;
    email?: string;
    password?: string;
    diet: Diet;
    allergens?: string[];
    city: string;
    budget?: number;
    address?: Partial<Profile["address"]>;
  }): Promise<User> {
    const city = this.resolveCity(input.city);
    if (input.email && (await this.repo.getUserByEmail(input.email.toLowerCase()))) {
      throw new TwiggyError("BAD_REQUEST", "An account with this email already exists.");
    }
    const centre = this.store.cityCentre.get(city)!;
    const user: User = {
      id: randomUUID(),
      email: input.email?.toLowerCase() ?? null,
      passwordHash: input.password ? await hashPassword(input.password) : null,
      createdAt: this.now(),
      profile: {
        ...(input.name && { name: input.name }),
        diet: input.diet,
        allergens: parseAllergens(input.allergens ?? []),
        city,
        budget: input.budget ?? 500,
        address: {
          line: input.address?.line ?? `${city} city centre`,
          lat: input.address?.lat ?? centre.lat,
          lng: input.address?.lng ?? centre.lng,
        },
      },
    };
    await this.repo.createUser(user);
    return user;
  }

  async login(email: string, password: string): Promise<string> {
    const user = await this.repo.getUserByEmail(email.toLowerCase());
    if (!user?.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
      throw new TwiggyError("UNAUTHORIZED", "Wrong email or password.");
    }
    return this.issueToken(user.id);
  }

  async issueToken(userId: string): Promise<string> {
    const token = "twg_" + randomBytes(24).toString("base64url");
    await this.repo.insertToken({ tokenHash: sha256(token), userId, expiresAt: this.now() + TOKEN_TTL_MS, revokedAt: null });
    return token;
  }

  async userForToken(token: string | undefined): Promise<User> {
    const rec = token ? await this.repo.getToken(sha256(token)) : undefined;
    if (!rec || rec.revokedAt !== null || this.now() >= rec.expiresAt)
      throw new TwiggyError("UNAUTHORIZED", "Missing or invalid bearer token.");
    const user = await this.repo.getUser(rec.userId);
    if (!user) throw new TwiggyError("UNAUTHORIZED", "Missing or invalid bearer token.");
    return user;
  }

  async revokeToken(token: string | undefined): Promise<void> {
    if (token) await this.repo.revokeToken(sha256(token));
  }

  async updateProfile(userId: string, patch: Partial<Omit<Profile, "address">> & { address?: Partial<Profile["address"]> }): Promise<Profile> {
    const user = await this.user(userId);
    const p = user.profile;
    if (patch.city && this.resolveCity(patch.city) !== p.city) {
      p.city = this.resolveCity(patch.city);
      p.address = { ...this.store.cityCentre.get(p.city)!, line: p.city + " city centre" };
      delete p.defaultAddressId;
    }
    if (patch.diet) p.diet = patch.diet;
    if (patch.allergens) p.allergens = parseAllergens(patch.allergens);
    if (patch.budget !== undefined) p.budget = patch.budget;
    if (patch.address) {
      p.address = { ...p.address, ...patch.address };
      delete p.defaultAddressId;
    }
    await this.repo.saveUser(user);
    return p;
  }

  async updateAccount(userId: string, input: { name?: string; email?: string; currentPassword?: string; newPassword?: string }) {
    const user = await this.user(userId);
    if (!user.email || !user.passwordHash) throw new TwiggyError("UNAUTHORIZED", "Sign in to edit your account.");
    const email = input.email?.toLowerCase();
    if (input.newPassword || (email && email !== user.email)) {
      if (!input.currentPassword || !await verifyPassword(input.currentPassword, user.passwordHash))
        throw new TwiggyError("UNAUTHORIZED", "Check your current password.");
      if (email && email !== user.email) {
        if (await this.repo.getUserByEmail(email)) throw new TwiggyError("BAD_REQUEST", "This email is already in use.");
        user.email = email;
      }
      if (input.newPassword) user.passwordHash = await hashPassword(input.newPassword);
    }
    if (input.name) user.profile.name = input.name;
    await this.repo.saveUser(user);
    return user;
  }

  async saveAddress(userId: string, input: { id?: string; label?: string; line?: string; remove?: boolean; select?: boolean }) {
    const user = await this.user(userId);
    const p = user.profile;
    const addresses = p.savedAddresses ??= [];
    const index = addresses.findIndex(a => a.id === input.id);
    if (input.id && index < 0) throw new TwiggyError("NOT_FOUND", "Address not found.");
    if (input.remove) {
      addresses.splice(index, 1);
      if (p.defaultAddressId === input.id) {
        delete p.defaultAddressId;
        p.address = { ...this.store.cityCentre.get(p.city)!, line: p.city + " city centre" };
      }
    } else {
      const address = input.select ? addresses[index] : {
        id: input.id ?? randomUUID(), city: p.city, label: input.label!, line: input.line!,
      };
      if (!input.select) {
        if (index >= 0) addresses[index] = address;
        else {
          if (addresses.length >= 10) throw new TwiggyError("BAD_REQUEST", "Remove an address before adding another.");
          addresses.push(address);
        }
      }
      if (input.select || !p.defaultAddressId || p.defaultAddressId === address.id) {
        p.city = address.city;
        p.address = { ...this.store.cityCentre.get(p.city)!, line: address.line };
        p.defaultAddressId = address.id;
      }
    }
    await this.repo.saveUser(user);
    return p;
  }

  // ---------- catalogue ----------

  async searchRestaurants(userId: string, f: SearchFilters) {
    const { profile } = await this.user(userId);
    return this.searchCatalogue(profile, f);
  }

  /** Full eligible inventory before ranking, pagination and the three-dish card limit. */
  *catalogueMatches(profile: Profile, f: SearchFilters) {
    const city = f.city ? this.resolveCity(f.city) : profile.city;
    const q = f.query?.trim().toLowerCase();
    const nowDate = new Date(this.now());

    const cityDishes = [...this.store.restaurants.values()].filter((r) => r.city === city)
      .flatMap((r) => (this.store.dishesByRestaurant.get(r.id) ?? []).map((d) => d.name));
    const matches = dishQueryMatcher(q, cityDishes);
    for (const r of this.store.restaurants.values()) {
      if (r.city !== city) continue;
      if (f.cuisine && r.cuisine.toLowerCase() !== f.cuisine.toLowerCase()) continue;
      if (f.min_rating !== undefined && r.rating < f.min_rating) continue;
      const open = isOpenNow(r, nowDate, this.enforceHours);
      if (!open && !f.include_closed) continue;

      const dishes = (this.store.dishesByRestaurant.get(r.id) ?? []).filter((d) => {
        if (!judgeDish(profile, d).allowed) return false; // profile diet + allergens always apply
        if (f.veg_only && d.veg_type !== "veg") return false;
        if (f.max_price !== undefined && d.price > f.max_price) return false;
        if (f.min_spice !== undefined && d.spice_level < f.min_spice) return false;
        if (f.max_spice !== undefined && d.spice_level > f.max_spice) return false;
        if (q && !matches(d.name, r.cuisine, r.name)) return false;
        if (f.max_eta_minutes !== undefined && etaMinutes(d.prep_minutes, r, profile.address) > f.max_eta_minutes) return false;
        return true;
      });
      if (dishes.length) yield {restaurant:r, dishes, open};
    }
  }

  searchCatalogue(profile: Profile, f: SearchFilters) {
    const city = f.city ? this.resolveCity(f.city) : profile.city;
    const results = [];
    for (const {restaurant:r, dishes, open} of this.catalogueMatches(profile,f)) {
      const fastest = Math.min(...dishes.map((d) => d.prep_minutes));
      results.push({
        restaurant_id: r.id,
        name: r.name,
        cuisine: r.cuisine,
        rating: r.rating,
        price_band: r.price_band,
        open,
        eta_minutes: etaMinutes(fastest, r, profile.address),
        matching_dish_count: dishes.length,
        min_price: Math.min(...dishes.map((d) => d.price)),
        top_matches: [...dishes]
          .sort((a, b) => b.rating - a.rating)
          .slice(0, 3)
          .map((d) => this.dishView(d, r, profile)),
        ...this.descriptionView(r),
      });
    }
    results.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes);
    return {
      city,
      applied_profile: { diet: profile.diet, allergens: profile.allergens },
      count: results.length,
      restaurants: results.slice(0, f.limit ?? 10),
    };
  }

  async getMenu(userId: string, restaurantId: string) {
    const { profile } = await this.user(userId);
    const r = this.restaurant(restaurantId);
    const dishes = (this.store.dishesByRestaurant.get(r.id) ?? []).map((d) => this.dishView(d, r, profile));
    return {
      restaurant_id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      rating: r.rating,
      open: isOpenNow(r, new Date(this.now()), this.enforceHours),
      open_hours: r.open_hours,
      ...this.descriptionView(r),
      allowed_count: dishes.filter((d) => d.allowed).length,
      dishes,
    };
  }

  // ---------- cart ----------

  async addToCart(userId: string, dishId: string, quantity = 1) {
    return this.addItems(userId, [{dish_id:dishId, quantity}]);
  }

  /** Validate the entire request on a detached cart before the single write. */
  async addItems(userId:string, items:Cart["items"], cap?:number) {
    const {profile} = await this.user(userId);
    const cart = await this.repo.getCart(userId);
    for (const item of items) {
      const quantity = item.quantity;
      this.assertQuantity(quantity, 1);
      const { dish, restaurant } = this.assertOrderableForProfile(profile, item.dish_id);
      if (cart.restaurant_id && cart.restaurant_id !== restaurant.id && cart.items.length) {
        throw new TwiggyError(
          "CART_RESTAURANT_MISMATCH",
          `Your cart has items from ${this.restaurant(cart.restaurant_id).name}. Remove them before adding from ${restaurant.name}.`,
          { cart_restaurant_id: cart.restaurant_id },
        );
      }
      cart.restaurant_id = restaurant.id;
      const line = cart.items.find((i) => i.dish_id === dish.id);
      const next = (line?.quantity ?? 0) + quantity;
      this.assertQuantity(next, 1);
      if (line) line.quantity = next;
      else cart.items.push({ dish_id: dish.id, quantity });
    }
    const view = this.cartView(profile, cart);
    if ((items.length>1 || cap!==undefined) && view.total>Math.min(profile.budget,cap??Infinity))
      throw new TwiggyError("BUDGET_EXCEEDED", "The full cart would exceed your budget.");
    await this.repo.saveCart(cart);
    return view;
  }

  async updateCartItem(userId: string, dishId: string, quantity: number, replacementId?: string) {
    this.assertQuantity(quantity, 0);
    const cart = await this.repo.getCart(userId);
    const line = cart.items.find((i) => i.dish_id === dishId);
    if (!line) throw new TwiggyError("NOT_FOUND", `${dishId} is not in your cart.`);
    if (replacementId && replacementId !== dishId) {
      this.assertQuantity(quantity, 1);
      const { dish } = await this.assertOrderable(userId, replacementId);
      if (dish.restaurant_id !== cart.restaurant_id)
        throw new TwiggyError("CART_RESTAURANT_MISMATCH", "Choose a replacement from the same restaurant.");
      const existing = cart.items.find(i => i.dish_id === replacementId);
      const combined = quantity + (existing?.quantity ?? 0);
      this.assertQuantity(combined, 1);
      const view = await this.viewCart(userId);
      if (view.total - this.dish(dishId).price * line.quantity + dish.price * quantity > view.budget)
        throw new TwiggyError("BUDGET_EXCEEDED", "The replacement would exceed your budget.");
      if (existing) {
        existing.quantity = combined;
        cart.items = cart.items.filter(i => i !== line);
      } else {
        line.dish_id = replacementId;
        line.quantity = quantity;
      }
    } else if (quantity === 0) cart.items = cart.items.filter((i) => i !== line);
    else {
      await this.assertOrderable(userId, dishId);
      line.quantity = quantity;
    }
    if (!cart.items.length) cart.restaurant_id = null;
    await this.repo.saveCart(cart);
    return this.viewCart(userId);
  }

  async clearCart(userId: string) {
    await this.repo.saveCart({ userId, restaurant_id: null, items: [] });
    return this.viewCart(userId);
  }

  async viewCart(userId: string) {
    const { profile } = await this.user(userId);
    const cart = await this.repo.getCart(userId);
    return this.cartView(profile, cart);
  }

  private cartView(profile: Profile, cart: Cart) {
    const r = cart.restaurant_id ? this.restaurant(cart.restaurant_id) : null;
    const items = cart.items.map((i) => {
      const d = this.dish(i.dish_id);
      return { dish_id: d.id, name: d.name, quantity: i.quantity, unit_price: d.price, line_total: d.price * i.quantity };
    });
    const subtotal = items.reduce((s, i) => s + i.line_total, 0);
    const delivery_fee = items.length ? DELIVERY_FEE : 0;
    const total = subtotal + delivery_fee;
    const prep = Math.max(0, ...cart.items.map((i) => this.dish(i.dish_id).prep_minutes));
    return {
      restaurant: r ? { restaurant_id: r.id, name: r.name } : null,
      items,
      subtotal,
      delivery_fee,
      total,
      eta_minutes: r ? etaMinutes(prep, r, profile.address) : null,
      over_budget: total > profile.budget,
      budget: profile.budget,
      high_value: total > HIGH_VALUE_THRESHOLD,
    };
  }

  // ---------- confirmation flow ----------

  async previewOrder(userId: string) {
    const { profile } = await this.user(userId);
    const cart = await this.repo.getCart(userId);
    if (!cart.items.length || !cart.restaurant_id) throw new TwiggyError("CART_EMPTY", "Your cart is empty.");
    // Re-check every line: profile may have changed since items were added.
    for (const i of cart.items) this.assertOrderableForProfile(profile, i.dish_id);

    const view = this.cartView(profile, cart);
    const warnings: string[] = [];
    if (view.total > HIGH_VALUE_THRESHOLD) warnings.push(`Total ₹${view.total} is above ₹${HIGH_VALUE_THRESHOLD}.`);
    if (view.total > profile.budget) warnings.push(`Total ₹${view.total} is above your budget of ₹${profile.budget}.`);
    const now = this.now();
    const preview = {
      id: "cnf_" + randomBytes(12).toString("base64url"),
      userId,
      checkoutHash: checkoutHash(profile, view),
      total: view.total,
      requiresHighValueAck: view.high_value,
      warnings,
      createdAt: now,
      expiresAt: now + PREVIEW_TTL_MS,
      usedAt: null,
    };
    await this.repo.savePreview(preview);
    return {
      confirmation_id: preview.id,
      expires_at: new Date(preview.expiresAt).toISOString(),
      cart: view,
      deliver_to: profile.address.line,
      requires_high_value_ack: preview.requiresHighValueAck,
      warnings,
      instructions: view.over_budget
        ? "This cart exceeds the current budget. Reduce the total before placing an order."
        : "Show this preview to the user and wait for an explicit yes before calling place_order." +
        (preview.requiresHighValueAck ? " The user must confirm the warnings again; then pass high_value_ack=true." : ""),
    };
  }

  async placeOrder(userId: string, confirmationId: string | undefined, highValueAck = false) {
    if (!confirmationId) throw new TwiggyError("CONFIRMATION_REQUIRED", "Call preview_order first and pass its confirmation_id.");
    // The repository locks the preview and, only if every check below passes
    // inside that transaction, inserts the order, marks the preview used and
    // clears the cart — atomically. Any throw rolls the whole checkout back.
    const order = await this.repo.placeOrderAtomic(userId, confirmationId, this.now(), ({ preview: p, profile, cart, now }) => {
      // Another user's id looks exactly like an unknown id: no information leak.
      if (!p || p.userId !== userId) throw new TwiggyError("CONFIRMATION_INVALID", "Unknown confirmation_id.");
      if (p.usedAt !== null) throw new TwiggyError("CONFIRMATION_USED", "This confirmation_id was already used.");
      if (now >= p.expiresAt) throw new TwiggyError("CONFIRMATION_EXPIRED", "Confirmation expired. Call preview_order again.");
      const view = this.cartView(profile, cart);
      if (checkoutHash(profile, view) !== p.checkoutHash) {
        throw new TwiggyError("CART_CHANGED", "Checkout details changed after preview. Call preview_order again.");
      }
      if (view.over_budget) {
        throw new TwiggyError("BUDGET_EXCEEDED", "The cart exceeds your current budget.", { total: view.total, budget: profile.budget });
      }
      if (p.requiresHighValueAck && !highValueAck) {
        throw new TwiggyError("HIGH_VALUE_ACK_REQUIRED", p.warnings.join(" ") + " Ask the user to confirm again, then pass high_value_ack=true.", {
          warnings: p.warnings,
        });
      }
      for (const i of cart.items) this.assertOrderableForProfile(profile, i.dish_id); // restaurant may have closed since preview
      return {
        id: "ord_" + randomBytes(9).toString("base64url"),
        userId,
        restaurant_id: cart.restaurant_id!,
        items: view.items.map(({ dish_id, name, quantity, unit_price }) => ({ dish_id, name, quantity, unit_price })),
        subtotal: view.subtotal,
        delivery_fee: view.delivery_fee,
        total: view.total,
        eta_minutes: view.eta_minutes ?? 0,
        address: { ...profile.address },
        placedAt: now,
        cancelledAt: null,
        previewId: p.id,
      } satisfies Order;
    });
    return this.orderView(order);
  }

  // ---------- orders ----------

  async trackOrder(userId: string, orderId: string) {
    return this.orderView(await this.order(userId, orderId));
  }

  async cancelOrder(userId: string, orderId: string) {
    const o = await this.order(userId, orderId);
    const status = this.statusOf(o);
    if (!CANCELLABLE.includes(status)) {
      throw new TwiggyError("CANNOT_CANCEL", `Order is ${status}; it can only be cancelled while PLACED or ACCEPTED.`);
    }
    o.cancelledAt = this.now();
    await this.repo.saveOrder(o);
    return this.orderView(o);
  }

  async listOrders(userId: string) {
    const orders = await this.repo.listOrders(userId);
    return [...orders].sort((a, b) => b.placedAt - a.placedAt).map((o) => this.orderView(o));
  }

  async reorder(userId: string, orderId: string, limits?: { cap: number; diet: Profile["diet"]; allergens: string[]; spice?: number; maxSpice?: number; minutes?: number }) {
    const order = await this.order(userId, orderId);
    const { profile } = await this.user(userId);
    const cart = await this.repo.getCart(userId);
    if (cart.items.length) throw new TwiggyError("BAD_REQUEST", "Review or empty your current cart before reordering.");
    const items = order.items.map(item => {
      const { dish } = this.assertOrderableForProfile(profile, item.dish_id);
      if (limits && (!judgeDish(limits, dish).allowed || dish.spice_level < (limits.spice ?? 0) || dish.spice_level > (limits.maxSpice ?? 5)))
        throw new TwiggyError("BAD_REQUEST", "This meal no longer matches your request.");
      this.assertQuantity(item.quantity, 1);
      if (dish.restaurant_id !== order.restaurant_id) throw new TwiggyError("CART_CHANGED", "The menu has changed.");
      return { dish_id: dish.id, quantity: item.quantity };
    });
    const next = { userId, restaurant_id: order.restaurant_id, items };
    const view = this.cartView(profile, next);
    if (view.over_budget || view.total > (limits?.cap ?? Infinity)) throw new TwiggyError("BUDGET_EXCEEDED", "The current price exceeds your budget.");
    if (limits?.minutes !== undefined && (view.eta_minutes ?? Infinity) > limits.minutes)
      throw new TwiggyError("BAD_REQUEST", "This meal cannot arrive within your requested time.");
    await this.repo.saveCart(next);
    return view;
  }

  /** Status is derived from elapsed time, so it survives restarts and needs no background job. */
  statusOf(o: Order): OrderStatus {
    if (o.cancelledAt) return "CANCELLED";
    const elapsed = (this.now() - o.placedAt) / 1000;
    let status: OrderStatus = "PLACED";
    ORDER_STATUSES.forEach((s, i) => {
      if (elapsed >= this.offsets[i]) status = s;
    });
    return status;
  }

  orderView(o: Order) {
    const status = this.statusOf(o);
    const timeline = ORDER_STATUSES.map((s, i) => ({
      status: s,
      at: new Date(o.placedAt + this.offsets[i] * 1000).toISOString(),
      reached: !o.cancelledAt && this.now() - o.placedAt >= this.offsets[i] * 1000,
    }));
    return {
      order_id: o.id,
      status,
      restaurant_id: o.restaurant_id,
      restaurant_name: this.restaurant(o.restaurant_id).name,
      delivery_address: o.address.line,
      subtotal: o.subtotal,
      delivery_fee: o.delivery_fee,
      items: o.items,
      total: o.total,
      eta_minutes: o.eta_minutes,
      placed_at: new Date(o.placedAt).toISOString(),
      cancelled_at: o.cancelledAt ? new Date(o.cancelledAt).toISOString() : null,
      timeline,
    };
  }

  // ---------- helpers ----------

  private async assertOrderable(userId: string, dishId: string): Promise<{ dish: Dish; restaurant: Restaurant }> {
    const { profile } = await this.user(userId);
    return this.assertOrderableForProfile(profile, dishId);
  }

  private assertOrderableForProfile(profile: Profile, dishId: string): { dish: Dish; restaurant: Restaurant } {
    const dish = this.dish(dishId);
    const restaurant = this.restaurant(dish.restaurant_id);
    if (!isOpenNow(restaurant, new Date(this.now()), this.enforceHours)) {
      throw new TwiggyError("RESTAURANT_CLOSED", `${restaurant.name} is closed and can't take orders.`);
    }
    if (restaurant.city !== profile.city) {
      throw new TwiggyError("OUT_OF_DELIVERY_AREA", `${restaurant.name} is in ${restaurant.city}; you are in ${profile.city}.`);
    }
    const verdict = judgeDish(profile, dish);
    if (!verdict.allowed) {
      const first = verdict.reasons[0];
      throw new TwiggyError(first.code, verdict.reasons.map((r) => r.message).join(" "), { reasons: verdict.reasons });
    }
    return { dish, restaurant };
  }

  private dishView(d: Dish, r: Restaurant, profile: Profile) {
    const v = judgeDish(profile, d);
    return {
      dish_id: d.id,
      name: d.name,
      price: d.price,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly,
      spice_level: d.spice_level,
      allergens: d.allergens,
      rating: d.rating,
      prep_minutes: d.prep_minutes,
      eta_minutes: etaMinutes(d.prep_minutes, r, profile.address),
      allowed: v.allowed,
      blocked_reasons: v.reasons.map((x) => x.message),
    };
  }

  private descriptionView(r: Restaurant) {
    const { description, flagged } = sanitizeDescription(r.description);
    return { description, description_flagged: flagged };
  }

  private assertQuantity(q: number, min: number) {
    if (!Number.isInteger(q) || q < min || q > 50) throw new TwiggyError("INVALID_QUANTITY", `Quantity must be a whole number from ${min} to 50.`);
  }

  private resolveCity(city: string): string {
    const match = [...this.store.cityCentre.keys()].find((c) => c.toLowerCase() === city.trim().toLowerCase() || (c === "Bengaluru" && /^bangalore$/i.test(city.trim())));
    if (!match) throw new TwiggyError("BAD_REQUEST", `Twiggy delivers in ${[...this.store.cityCentre.keys()].join(", ")}.`);
    return match;
  }

  private async user(id: string): Promise<User> {
    const u = await this.repo.getUser(id);
    if (!u) throw new TwiggyError("UNAUTHORIZED", "Unknown user.");
    return u;
  }
  private restaurant(id: string): Restaurant {
    const r = this.store.restaurants.get(id);
    if (!r) throw new TwiggyError("NOT_FOUND", `No restaurant ${id}.`);
    return r;
  }
  private dish(id: string): Dish {
    const d = this.store.dishes.get(id);
    if (!d) throw new TwiggyError("NOT_FOUND", `No dish ${id}.`);
    return d;
  }
  private async order(userId: string, id: string): Promise<Order> {
    const o = await this.repo.getOrder(id);
    if (!o || o.userId !== userId) throw new TwiggyError("NOT_FOUND", `No order ${id}.`);
    return o;
  }
}

function checkoutHash(profile: Profile, view: ReturnType<TwiggyService["cartView"]>): string {
  const items = [...view.items].sort((a, b) => a.dish_id.localeCompare(b.dish_id));
  const allergens = [...profile.allergens].sort();
  return sha256(JSON.stringify({ ...view, items, profile: { ...profile, allergens } }));
}

async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${(await scryptAsync(pw, salt, 32) as Buffer).toString("hex")}`;
}

async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(":");
  const a = Buffer.from(hash, "hex");
  const b = (await scryptAsync(pw, salt, 32)) as Buffer;
  return a.length === b.length && timingSafeEqual(a, b);
}
