import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Dish, Restaurant } from "./types.js";

/**
 * Read-only catalogue seeded from the dataset. Mutable per-user state
 * (users, tokens, carts, previews, orders) lives behind MutableRepository
 * (see repository.ts) — in-memory for dev/tests, PostgreSQL in production.
 */
export class Store {
  restaurants = new Map<string, Restaurant>();
  dishes = new Map<string, Dish>();
  dishesByRestaurant = new Map<string, Dish[]>();
  cityCentre = new Map<string, { lat: number; lng: number }>();

  constructor(restaurants: Restaurant[], dishes: Dish[]) {
    for (const r of restaurants) this.restaurants.set(r.id, r);
    for (const d of dishes) {
      this.dishes.set(d.id, d);
      const list = this.dishesByRestaurant.get(d.restaurant_id) ?? [];
      list.push(d);
      this.dishesByRestaurant.set(d.restaurant_id, list);
    }
    // Default delivery address for a city = centroid of its restaurants.
    const sums = new Map<string, { lat: number; lng: number; n: number }>();
    for (const r of restaurants) {
      const s = sums.get(r.city) ?? { lat: 0, lng: 0, n: 0 };
      sums.set(r.city, { lat: s.lat + r.lat, lng: s.lng + r.lng, n: s.n + 1 });
    }
    for (const [city, s] of sums) this.cityCentre.set(city, { lat: s.lat / s.n, lng: s.lng / s.n });
  }

  static fromDataset(dir = process.env.DATA_DIR ?? join(dirname(fileURLToPath(import.meta.url)), "../../data")): Store {
    const restaurants = JSON.parse(readFileSync(join(dir, "restaurants.json"), "utf8")) as Restaurant[];
    const dishes = JSON.parse(readFileSync(join(dir, "dishes.json"), "utf8")) as Dish[];
    return new Store(restaurants, dishes);
  }
}
