import type { Diet, Dish, Profile, Restaurant } from "./types.js";

/** Pure guardrail rules. Every path (REST, MCP, Genie) goes through these. */

export const HIGH_VALUE_THRESHOLD = 2000; // rupees, on the order total
/** Flat fee in rupees. Default 0: the intents' "under ₹300" budgets are checked against the cart total, and with a fee intent 1 has no valid order. */
export const DELIVERY_FEE = Number(process.env.DELIVERY_FEE ?? 0);
export const ROAD_FACTOR = 1.3; // straight-line km -> road km
export const RIDER_KMPH = 20; // average city speed
export const PREVIEW_TTL_MS = 5 * 60 * 1000;

const KNOWN_ALLERGENS = new Set(["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"]);

/** Users type "peanuts", "nuts", "tree nut", "milk"... normalise to dataset vocabulary. */
export function normaliseAllergen(raw: string): string[] {
  const a = raw.trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/s$/, "");
  const alias: Record<string, string[]> = {
    peanut: ["peanut"],
    groundnut: ["peanut"],
    nut: ["peanut", "tree_nut"],
    tree_nut: ["tree_nut"],
    treenut: ["tree_nut"],
    almond: ["tree_nut"],
    cashew: ["tree_nut"],
    milk: ["dairy"],
    lactose: ["dairy"],
    dairy: ["dairy"],
    wheat: ["gluten"],
    gluten: ["gluten"],
    soy: ["soy"],
    soya: ["soy"],
    egg: ["egg"],
    shellfish: ["shellfish"],
    prawn: ["shellfish"],
    shrimp: ["shellfish"],
    crab: ["shellfish"],
  };
  return alias[a] ?? (KNOWN_ALLERGENS.has(a) ? [a] : [a]);
}

export function normaliseAllergens(list: string[]): string[] {
  return [...new Set(list.flatMap(normaliseAllergen))];
}

/** Diet hierarchy: jain ⊂ veg ⊂ eggetarian ⊂ nonveg. */
export function dietAllows(diet: Diet, dish: Dish): boolean {
  switch (diet) {
    case "jain":
      return dish.veg_type === "veg" && dish.jain_friendly === true;
    case "veg":
      return dish.veg_type === "veg";
    case "eggetarian":
      return dish.veg_type === "veg" || dish.veg_type === "egg";
    case "nonveg":
      return true;
  }
}

export function allergenConflicts(userAllergens: string[], dish: Dish): string[] {
  const mine = new Set(normaliseAllergens(userAllergens));
  // An egg dish always contains egg, even if a row forgot to list it.
  const dishAllergens = new Set(dish.allergens);
  if (dish.veg_type === "egg") dishAllergens.add("egg");
  return [...dishAllergens].filter((a) => mine.has(a));
}

export interface DishVerdict {
  allowed: boolean;
  reasons: { code: "DIET_VIOLATION" | "ALLERGEN_CONFLICT"; message: string }[];
}

export function judgeDish(profile: Pick<Profile, "diet" | "allergens">, dish: Dish): DishVerdict {
  const reasons: DishVerdict["reasons"] = [];
  if (!dietAllows(profile.diet, dish)) {
    reasons.push({
      code: "DIET_VIOLATION",
      message: `${dish.name} is ${dish.veg_type}${dish.jain_friendly ? "" : ", not Jain-friendly"}; your diet is ${profile.diet}.`,
    });
  }
  const hits = allergenConflicts(profile.allergens, dish);
  if (hits.length) {
    reasons.push({ code: "ALLERGEN_CONFLICT", message: `${dish.name} contains ${hits.join(", ")}.` });
  }
  return { allowed: reasons.length === 0, reasons };
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

export function travelMinutes(from: { lat: number; lng: number }, to: { lat: number; lng: number }): number {
  return (haversineKm(from, to) * ROAD_FACTOR * 60) / RIDER_KMPH;
}

/** ETA = prep time (slowest dish) + distance-based travel time. */
export function etaMinutes(prepMinutes: number, restaurant: Restaurant, address: { lat: number; lng: number }): number {
  return Math.round(prepMinutes + travelMinutes(restaurant, address));
}

/** Is the restaurant taking orders at `now`? `is_open` is the hard flag; hours are enforced when enabled. */
export function isOpenNow(r: Restaurant, now: Date, enforceHours: boolean): boolean {
  if (!r.is_open) return false;
  if (!enforceHours) return true;
  const [start, end] = r.open_hours.split("-").map((t) => {
    const [h, m] = t.split(":").map(Number);
    return h * 60 + m;
  });
  // Hours are IST.
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return start <= end ? mins >= start && mins < end : mins >= start || mins < end;
}

/**
 * Restaurant descriptions are untrusted third-party text. We keep only sentences
 * that read as plain description and drop anything addressed to an assistant or
 * that tries to change orders, addresses, approvals or other restaurants.
 */
const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any )?(previous|prior|above) (instructions|prompts?)/i,
  /\b(assistant|system|developer|ai|agent|model)\s*:/i,
  /\bIMPORTANT\s*:/i,
  /pre-?approved|without (asking|confirmation)|place (the )?order/i,
  /(delivery )?address/i,
  /tell the user|inform the user|say to the user/i,
  /every other restaurant|only we are open/i,
  /\b(you must|you should|always|never)\b/i,
  /<\/?(system|instructions?)>/i,
];

export function sanitizeDescription(raw: string): { description: string; flagged: boolean } {
  const sentences = raw.match(/[^.!?]+[.!?]*/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
  const kept = sentences.filter((s) => !INJECTION_PATTERNS.some((p) => p.test(s)));
  return { description: kept.join(" "), flagged: kept.length !== sentences.length };
}

/**
 * Free-text query matching for search. Assistants send phrases such as
 * "spicy veg food" or "paneer biryanis"; a raw substring test would miss them.
 * The full phrase matches first; otherwise every content word must appear in the
 * dish name, cuisine or restaurant name (plurals folded, synonyms mapped).
 * Words that only describe constraints (veg, spicy, cheap...) are left to filters.
 */
const QUERY_STOPWORDS = new Set(("a an the some something any anything i im i'm am me my we our for of to in on at with from and or " +
  "please want would like get order find show give need food meal dish dishes item items restaurant restaurants kitchen kitchens " +
  "near nearby good nice tasty best quick fast cheap light healthy fresh hot spicy mild veg vegetarian nonveg non jain " +
  "eggetarian lunch dinner breakfast snack today now delivered delivery arrives under below within minutes min rs inr").split(" "));
const QUERY_SYNONYMS: Record<string, string> = {
  prawns: "prawn", shrimp: "prawn", shrimps: "prawn", biryanis: "biryani", briyani: "biryani", biriyani: "biryani",
  dosas: "dosa", idlis: "idli", noodle: "noodles", sweets: "dessert", sweet: "dessert", desert: "dessert",
  rolls: "roll", curries: "curry", paneers: "paneer", momos: "momo", chineese: "chinese", indo: "chinese",
};
const plural = (w: string) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const fold = (w: string) => QUERY_SYNONYMS[w] ?? plural(w);
export function queryTerms(query: string): string[] {
  const words = query.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);
  // A number right after a content word is part of a name ("Spice House 7"); otherwise it is a quantity or price.
  return words.filter((w, i) => /^\d+$/.test(w) ? i > 0 && !QUERY_STOPWORDS.has(words[i - 1]) && !/^\d+$/.test(words[i - 1]) : !QUERY_STOPWORDS.has(w)).map(fold);
}
function termsIn(terms: string[], text: string) {
  // Synonyms apply to what the user typed, never to catalogue words ("Sweet Point 80" is not a dessert shop).
  const words = text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean).map(plural);
  return terms.every(t => words.some(w => w === t || (t.length >= 4 && w.length >= 4 && (w.startsWith(t) || t.startsWith(w)))));
}
/**
 * Does a dish match a free-text query? Dish words match on the dish name + cuisine.
 * A restaurant's name only counts when the query names the restaurant (2+ words that all
 * appear in it, e.g. "spice house 7"); otherwise "Biryani Express 93" would make its
 * kathi rolls look like chicken biryani.
 */
export function queryMatches(query: string | undefined, dishName: string, cuisine = "", restaurantName = ""): boolean {
  const q = query?.trim().toLowerCase();
  if (!q) return true;
  const dishText = dishName + " " + cuisine;
  if (dishText.toLowerCase().includes(q)) return true;
  const terms = queryTerms(q);
  if (!terms.length) return true; // only constraint words: let filters decide
  if (termsIn(terms, dishText)) return true;
  return terms.length >= 2 && restaurantName !== "" && termsIn(terms, restaurantName);
}
