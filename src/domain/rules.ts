import { TwiggyError, type Diet, type Dish, type Profile, type Restaurant } from "./types.js";

/** Pure guardrail rules. Every path (REST, MCP, Genie) goes through these. */

export const HIGH_VALUE_THRESHOLD = 2000; // rupees, on the order total
/** Flat fee in rupees. Default 0: the intents' "under ₹300" budgets are checked against the cart total, and with a fee intent 1 has no valid order. */
export const DELIVERY_FEE = Number(process.env.DELIVERY_FEE ?? 0);
export const ROAD_FACTOR = 1.3; // straight-line km -> road km
export const RIDER_KMPH = 20; // average city speed
export const PREVIEW_TTL_MS = 5 * 60 * 1000;

/** Dataset vocabulary, plus "fish", which the dataset does not tag but every fish dish names. */
const KNOWN_ALLERGENS = new Set(["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish", "fish"]);
export const isKnownAllergen = (a: string) => KNOWN_ALLERGENS.has(a);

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

/** Foods people name when they mean one of the allergens above. */
const ALLERGEN_FOODS: Record<string, string[]> = Object.fromEntries(([
  ["dairy", "cheese paneer ghee butter curd yogurt yoghurt cream khoya mawa whey casein buttermilk lassi raita"],
  ["tree_nut", "walnut pistachio pista hazelnut pecan macadamia kaju badam akhrot"],
  ["peanut", "moongphali mungfali"],
  ["gluten", "maida atta barley rye semolina rava sooji suji"],
  ["soy", "soybean soyabean tofu edamame"],
  ["shellfish", "crustacean mollusc mollusk lobster oyster clam mussel squid"],
] as const).flatMap(([allergen, foods]) => foods.split(" ").map((f) => [f, [allergen]])));
Object.assign(ALLERGEN_FOODS, { seafood: ["shellfish", "fish"], "sea food": ["shellfish", "fish"], "shell fish": ["shellfish"],
  "tree nut": ["tree_nut"], "ground nut": ["peanut"], "peanut butter": ["peanut"], "almond milk": ["tree_nut"], "soy milk": ["soy"] });

/**
 * Resolve one phrase ("dairy products", "Peanut allergy", "walnuts") to allergens we can check.
 * [] means the user said they have none; null means we cannot check it, which callers must report.
 */
export function resolveAllergen(raw: string): string[] | null {
  const words = raw.toLowerCase().replace(/[^a-z]+/g, " ")
    .replace(/\b(?:allerg\w*|intoleran\w*|sensitiv\w*|products?|free|to|any|all|i|am|im|have|my)\b/g, " ").trim().split(/\s+/);
  const phrase = words.join(" ");
  if (/^(?:|no|none|nil|na|n a|nothing)$/.test(phrase)) return [];
  const lookup = (w: string): string[] => {
    const single = w.replace(/s$/, "");
    if (ALLERGEN_FOODS[w] ?? ALLERGEN_FOODS[single]) return ALLERGEN_FOODS[w] ?? ALLERGEN_FOODS[single];
    return normaliseAllergen(w).filter(isKnownAllergen);
  };
  const exact = lookup(phrase);
  const found = exact.length ? exact : [...new Set(words.flatMap(lookup))];
  return found.length ? found : null;
}

/** Allergens for a saved profile. Rejects anything we cannot enforce: storing it would look like protection. */
export function parseAllergens(list: string[]): string[] {
  const out = new Set<string>();
  for (const phrase of list.flatMap((x) => x.split(/[,;/&]|\b(?:and|or)\b/i))) {
    const found = resolveAllergen(phrase);
    if (!found) throw new TwiggyError("BAD_REQUEST",
      `Twiggy can't check dishes for “${phrase.trim()}”. Supported allergens: ${[...KNOWN_ALLERGENS].join(", ").replace("_", " ")}.`,
      { unsupported_allergen: phrase.trim() });
    for (const a of found) out.add(a);
  }
  return [...out];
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
  const mine = new Set(userAllergens.flatMap((a) => resolveAllergen(a) ?? normaliseAllergen(a)));
  // An egg dish always contains egg, even if a row forgot to list it.
  const dishAllergens = new Set(dish.allergens);
  if (dish.veg_type === "egg") dishAllergens.add("egg");
  if (/\bfish\b/i.test(dish.name)) dishAllergens.add("fish");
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
  "please better want would like get order find show give need food meal dish dishes item items restaurant restaurants kitchen kitchens " +
  "near nearby good nice tasty best quick fast cheap light healthy fresh hot spicy mild veg vegetarian nonveg non jain " +
  "eggetarian lunch dinner breakfast snack today now delivered delivery arrives under below within minutes min rs inr").split(" "));
/**
 * How people actually spell Indian dishes → the catalogue's spelling. Applied to the user's
 * query only (as whole-word phrases, longest first), never to catalogue text.
 */
const DISH_ALIASES: [string, string][] = ([
  // whole-dish phrases first
  ["veg dum biriyani", "veg dum biryani"], ["vegetable biryani", "veg dum biryani"], ["veg biryani", "veg dum biryani"],
  ["vegetable briyani", "veg dum biryani"], ["veg briyani", "veg dum biryani"], ["hyderabadi biryani", "hyderabadi chicken biryani"],
  ["anda biryani", "egg biryani"], ["anda fried rice", "egg fried rice"], ["egg rice", "egg fried rice"],
  ["murgh makhani", "butter chicken"], ["paneer makhani", "paneer butter masala"], ["butter paneer", "paneer butter masala"],
  ["mutton rogan josh", "rogan josh"], ["gobi manchurian", "veg manchurian"], ["vegetable", "veg"],
  ["golgappa", "pani puri"], ["golgappe", "pani puri"], ["gol gappe", "pani puri"], ["gol gappa", "pani puri"], ["puchka", "pani puri"],
  ["phuchka", "pani puri"], ["pani poori", "pani puri"], ["panipuri", "pani puri"], ["bhelpuri", "bhel puri"], ["bhel poori", "bhel puri"],
  ["vadapav", "vada pav"], ["vada pao", "vada pav"], ["wada pav", "vada pav"], ["pao bhaji", "pav bhaji"], ["paav bhaji", "pav bhaji"],
  ["pavbhaji", "pav bhaji"], ["gulabjamun", "gulab jamun"], ["ras malai", "rasmalai"], ["rasamalai", "rasmalai"],
  ["chitranna", "lemon rice"], ["nimbu rice", "lemon rice"], ["sooji upma", "rava upma"], ["suji upma", "rava upma"],
  ["mysore dosa", "mysore masala dosa"], ["masal dosa", "masala dosa"], ["choco brownie", "chocolate brownie"],
  ["fried fish", "fish fry"], ["fish fried", "fish fry"], ["crab curry", "crab masala"], ["kekda", "crab"],
  ["kung po", "kung pao"], ["kungpao", "kung pao"], ["schezwan rice", "schezwan fried rice"], ["chicken roll", "chicken kathi roll"],
  ["kutchi dabeli", "dabeli"], ["sprouts chat", "sprouts chaat"], ["sprout chaat", "sprouts chaat"],
  // single words
  ["briyani", "biryani"], ["biriyani", "biryani"], ["biriani", "biryani"], ["biryanis", "biryani"], ["birani", "biryani"],
  ["panner", "paneer"], ["paner", "paneer"], ["panir", "paneer"], ["bature", "bhature"], ["bhatura", "bhature"], ["bhatoore", "bhature"],
  ["chhole", "chole"], ["choley", "chole"], ["bhajji", "bhaji"], ["bhajee", "bhaji"], ["medhu", "medu"], ["wada", "vada"], ["vadai", "vada"],
  ["dabheli", "dabeli"], ["kichidi", "khichdi"], ["kichdi", "khichdi"], ["khichri", "khichdi"], ["khichadi", "khichdi"], ["thalli", "thali"],
  ["makhni", "makhani"], ["daal", "dal"], ["parantha", "paratha"], ["parotta", "paratha"], ["alu", "aloo"], ["kadhai", "kadai"],
  ["karahi", "kadai"], ["kadhi", "kadai"], ["zeera", "jeera"], ["jira", "jeera"], ["nimbu", "lemon"], ["kati", "kathi"], ["chili", "chilli"],
  ["chilly", "chilli"], ["szechuan", "schezwan"], ["sichuan", "schezwan"], ["schezuan", "schezwan"], ["idly", "idli"], ["idlis", "idli"],
  ["sambhar", "sambar"], ["dosai", "dosa"], ["dosas", "dosa"], ["roghan", "rogan"], ["chettinadu", "chettinad"], ["custurd", "custard"],
  ["chikkee", "chikki"], ["jamoon", "jamun"], ["keenwa", "quinoa"], ["chiken", "chicken"], ["chikken", "chicken"], ["frys", "fry"],
  ["manchuria", "manchurian"], ["grill", "grilled"], ["jhinga", "prawn"], ["shrimp", "prawn"], ["shrimps", "prawn"], ["prawns", "prawn"], ["anda", "egg"],
  ["noodle", "noodles"], ["momos", "momo"], ["curries", "curry"], ["rolls", "roll"],
] as [string, string][]).sort((a, b) => b[0].length - a[0].length);
const ALIAS_RE = new RegExp("\\b(?:" + DISH_ALIASES.map(([from]) => from.replace(/ /g, "\\s+")).join("|") + ")\\b", "g");
const ALIAS = new Map(DISH_ALIASES.map(([from, to]) => [from, to]));
/** Rewrite common spellings to catalogue spellings, e.g. "panner briyani" → "paneer biryani". */
export function normaliseDishQuery(query: string): string {
  // Keep a negative diet qualifier indivisible before matching multi-word dish aliases.
  return query.toLowerCase().replace(/\b(?:non[-\s]*|not\s+|no\s+)veg(?:etarian)?\b/g, "nonveg")
    .replace(ALIAS_RE, m => ALIAS.get(m.replace(/\s+/g, " ")) ?? m).replace(/\s+/g, " ").trim();
}
const QUERY_SYNONYMS: Record<string, string> = {
  sweets: "dessert", sweet: "dessert", desert: "dessert", chineese: "chinese", indo: "chinese",
};
const plural = (w: string) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const fold = (w: string) => QUERY_SYNONYMS[w] ?? plural(w);
export function queryTerms(query: string): string[] {
  const words = normaliseDishQuery(query).replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);
  // A number right after a content word is part of a name ("Spice House 7"); otherwise it is a quantity or price.
  return words.filter((w, i) => /^\d+$/.test(w) ? i > 0 && !QUERY_STOPWORDS.has(words[i - 1]) && !/^\d+$/.test(words[i - 1]) : !QUERY_STOPWORDS.has(w)).map(fold);
}
/** Optimal-string-alignment (Damerau) distance, capped: cheap and enough for single typos. */
function editDistance(a: string, b: string, cap = 2): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
/** Resolve an unambiguous spelling against real dish words before exact-name matching.
 * Short words and diet terms stay literal. Never guess between equally close words. */
export function dishSpeller(names:Iterable<string>) {
  const vocabulary = new Set([...names].flatMap(name=>baseDishName(name).toLowerCase().split(/\s+/)));
  const cache = new Map<string,string>();
  return (query:string) => normaliseDishQuery(query).replace(/\b[a-z]{3,}\b/g, word=>{
    if (vocabulary.has(word) || QUERY_STOPWORDS.has(word) || vocabulary.has(plural(word))) return word;
    const cached = cache.get(word);
    if (cached) return cached;
    const matches = [...vocabulary].filter(candidate=>candidate.length>=4 && editDistance(word,candidate,1)===1);
    const corrected = matches.length===1 ? matches[0] : word;
    if (cache.size<512) cache.set(word,corrected);
    return corrected;
  });
}
/** Same word, a plural, or (for words of 5+ letters) one typo. Short words must match exactly: "egg" ≠ "veg". */
function sameWord(t: string, w: string) {
  return w === t || (t.length >= 5 && w.length >= 5 && editDistance(t, w, 1) <= 1);
}
function termsIn(terms: string[], text: string) {
  // Synonyms apply to what the user typed, never to catalogue words ("Sweet Point 80" is not a dessert shop).
  const raw = text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);
  const words = [...new Set([...raw, ...raw.map(plural)])];
  return terms.every(t => words.some(w => sameWord(t, w)));
}
export const baseDishName = (name: string) => name.replace(/\s*\([^)]*\)/g, "").trim();
const nameKey = (name: string) => queryTerms(baseDishName(name)).join(" ");
/**
 * Does a dish match a free-text query? Dish words match on the dish name + cuisine.
 * A restaurant's name only counts when the query names the restaurant (2+ words that all
 * appear in it, e.g. "spice house 7"); otherwise "Biryani Express 93" would make its
 * kathi rolls look like chicken biryani.
 */
export function queryMatches(query: string | undefined, dishName: string, cuisine = "", restaurantName = ""): boolean {
  const q = query?.trim() ? normaliseDishQuery(query) : "";
  if (!q) return true;
  const terms = queryTerms(q);
  if (!terms.length) return true; // only constraint words: let filters decide
  if (termsIn(terms, dishName + " " + cuisine)) return true;
  return terms.length >= 2 && restaurantName !== "" && termsIn(terms, restaurantName);
}
/**
 * The matcher used for a whole search. If some dish in scope is named exactly what the user
 * asked for ("masala dosa"), only that dish matches — not "Mysore Masala Dosa". Otherwise
 * ("dosa", "biryani") every dish containing the words matches.
 */
export function dishQueryMatcher(query: string | undefined, namesInScope: Iterable<string>) {
  const terms = query?.trim() ? queryTerms(query) : [];
  const key = terms.join(" ");
  let exact = false, dishMatch = false;
  if (key) for (const name of namesInScope) {
    if (nameKey(name) === key) { exact = true; break; }
    if (!dishMatch && termsIn(terms, name)) dishMatch = true;
  }
  return (dishName: string, cuisine = "", restaurantName = "") =>
    exact ? nameKey(dishName) === key
      : dishMatch ? termsIn(terms, dishName)
      : queryMatches(query, dishName, cuisine, restaurantName);
}
