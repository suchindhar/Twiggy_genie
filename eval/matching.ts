/**
 * Dish-matching audit. For every distinct dish in the dataset and every city that sells it
 * (open at the fixed clock), ask Genie for it through the real chat pipeline using several
 * phrasings and common Indian spellings, then check:
 *   recall    – at least one card is shown, and
 *   precision – every dish shown is the dish asked for (never a look-alike).
 * Run: npx tsx eval/matching.ts   (writes evaluation/matching/report.json + summary.md)
 */
import express from "express";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/http/app.js";
import { TwiggyService } from "../src/domain/service.js";
import { Store } from "../src/domain/store.js";
import { isOpenNow } from "../src/domain/rules.js";
import { ProviderUnavailable } from "../src/genie/planner.js";

process.env.GENIE_PLANNER = "hybrid";
process.env.DISABLE_RATE_LIMIT = "true";
const clock = Date.parse("2026-12-21T13:00:00Z"); // 18:30 IST: day and overnight kitchens open
const store = Store.fromDataset();
const base = (name: string) => name.replace(/\s*\(.*\)\s*$/, "").trim();

/** How people actually type these dishes (incl. the dataset's own image filenames). */
export const SPELLINGS: Record<string, string[]> = {
  "Paneer Biryani": ["paneer briyani", "panner biryani", "paneer biriyani"],
  "Mutton Biryani": ["mutton briyani", "mutton biriyani"],
  "Veg Dum Biryani": ["veg biryani", "vegetable briyani", "veg dum biriyani"],
  "Hyderabadi Chicken Biryani": ["chicken biryani", "hyderabadi biryani", "chicken briyani"],
  "Egg Biryani": ["anda biryani", "egg briyani"],
  "Medu Vada": ["medhu vada", "medu vadai", "medu wada"],
  "Dabeli": ["dabheli", "kutchi dabeli"],
  "Millet Khichdi": ["millet kichidi", "khichdi", "millet khichri"],
  "Veg Thali": ["veg thalli", "thali", "coastal thali"],
  "Chole Bhature": ["chole bature", "chole bhatura", "chhole bhature"],
  "Pav Bhaji": ["pav bhajji", "pao bhaji", "paav bhaji"],
  "Rasmalai": ["rasamalai", "ras malai"],
  "Chocolate Brownie": ["brownie", "choco brownie"],
  "Grilled Chicken Bowl": ["grill chicken bowl", "grilled chicken"],
  "Veg Hakka Noodles": ["veg noodles", "hakka noodles", "vegetable hakka noodles"],
  "Veg Manchurian": ["vegetable manchurian", "veg manchuria", "gobi manchurian"],
  "Rogan Josh": ["mutton rogan josh", "roghan josh"],
  "Paneer Tikka Salad": ["panner tikka salad", "paneer tikka"],
  "Paneer Butter Masala": ["panner butter masala", "butter paneer", "paneer makhani"],
  "Pani Puri": ["golgappa", "gol gappe", "pani poori", "puchka"],
  "Idli Sambar": ["idli", "idly sambar", "idli sambhar"],
  "Masala Dosa": ["masala dosai", "masal dosa"],
  "Mysore Masala Dosa": ["mysore dosa", "mysore masala dosai"],
  "Dal Makhani": ["dal makhni", "daal makhani"],
  "Aloo Paratha": ["aloo parantha", "alu paratha"],
  "Kadai Paneer": ["kadhai paneer", "karahi paneer"],
  "Schezwan Fried Rice": ["szechuan fried rice", "schezwan rice"],
  "Chicken Kathi Roll": ["kathi roll", "chicken roll", "chicken kati roll"],
  "Peanut Chikki": ["chikki", "peanut chikkee"],
  "Gulab Jamun": ["gulab jamoon", "gulabjamun"],
  "Jeera Rice": ["zeera rice", "jira rice"],
  "Lemon Rice": ["chitranna", "nimbu rice"],
  "Sprouts Chaat": ["sprout chaat", "sprouts chat"],
  "Bhel Puri": ["bhelpuri", "bhel"],
  "Vada Pav": ["vada pao", "wada pav", "vadapav"],
  "Chettinad Chicken": ["chicken chettinad", "chettinadu chicken"],
  "Rava Upma": ["upma", "sooji upma"],
  "Quinoa Salad": ["quinoa", "keenwa salad"],
  "Fruit Custard": ["custard", "fruit custurd"],
  "Butter Chicken": ["murgh makhani", "butter chiken"],
  "Kung Pao Chicken": ["kungpao chicken", "kung po chicken"],
  "Chilli Paneer": ["chili paneer", "chilly paneer", "chilli panner"],
  "Egg Fried Rice": ["egg rice", "anda fried rice"],
  "Fish Fry": ["fried fish", "fish fried"],
  "Crab Masala": ["crab curry", "kekda masala"],
  "Prawn Curry": ["prawns curry", "shrimp curry", "jhinga curry"],
};

type Row = { dish: string; city: string; query: string; found: boolean; shown: string[]; wrong: string[] };
const rows: Row[] = [];
const svc = new TwiggyService(Store.fromDataset(), { now: () => clock });
const app = express();
app.use(createApp(svc, async () => { throw new ProviderUnavailable("deterministic audit"); }));
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/genie/";

const dishes = [...new Set([...store.dishes.values()].map(d => base(d.name)))].sort();
const variants = (dish: string) => [dish, dish.toLowerCase(), "I want " + dish.toLowerCase(), "order " + dish.toLowerCase() + " please",
  dish.toLowerCase() + "s", ...(SPELLINGS[dish] ?? [])];

const cookies = new Map<string, string>();
async function ask(city: string, text: string) {
  if (!cookies.has(city)) {
    const res = await fetch(url + "session", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ city, diet: "nonveg", allergens: [], budget: 5000 }) });
    cookies.set(city, res.headers.get("set-cookie")!.split(";")[0]);
  }
  const cookie = cookies.get(city)!;
  const s = await (await fetch(url + "turn", { method: "POST", headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ text }) })).json();
  return s;
}

for (const dish of dishes) {
  const cities = [...new Set([...store.dishes.values()].filter(d => base(d.name) === dish)
    .map(d => store.restaurants.get(d.restaurant_id)!).filter(r => isOpenNow(r, new Date(clock), true)).map(r => r.city))].sort();
  for (const city of cities) for (const query of variants(dish)) {
    const s = await ask(city, query);
    const shown: string[] = (s.restaurants ?? []).flatMap((r: { top_matches: { name: string }[] }) => r.top_matches.map(d => d.name));
    // Generic one-word spellings ("thali", "idli", "khichdi", "custard"…) may legitimately return the family.
    const wrong = shown.filter((n: string) => base(n) !== dish);
    rows.push({ dish, city, query, found: shown.length > 0, shown: [...new Set(shown.map(base))], wrong: [...new Set(wrong.map(base))] });
  }
}
// Dishes Twiggy doesn't sell must never come back as a look-alike ("fish curry" is not Fish Fry or Prawn Curry).
const NOT_SOLD = ["pizza", "burger", "sushi", "pasta", "momos", "fish curry", "mutton curry", "egg curry", "chicken 65",
  "tandoori chicken", "butter naan", "masala chai", "ice cream", "veg pulao", "rajma chawal", "paneer pizza", "chicken noodles",
  "mutton roll", "paneer dosa", "chicken manchurian", "prawn biryani", "fish biryani", "egg roll"];
const negatives: { query: string; city: string; shown: string[]; reply: string; ok: boolean }[] = [];
for (const city of [...store.cityCentre.keys()]) for (const query of NOT_SOLD) {
  const s = await ask(city, query);
  const shown: string[] = (s.restaurants ?? []).flatMap((r: { top_matches: { name: string }[] }) => r.top_matches.map(d => base(d.name)));
  const reply: string = s.history.at(-1)?.text ?? "";
  // Never presented as the dish: the reply must say it isn't sold, and any cards must be labelled as similar suggestions.
  const ok = /couldn’t find/.test(reply) && (shown.length === 0 || /similar dishes/.test(reply)) && !shown.some(n => n.toLowerCase() === query);
  negatives.push({ query, city, shown: [...new Set(shown)], reply, ok });
}
// Constraints combined with a dish name keep both the dish and the constraint.
const combos: { query: string; city: string; bad: string[] }[] = [];
for (const [city, query, dish, check] of [
  ["Bengaluru", "spicy masala dosa under 300", "Masala Dosa", (d: { spice_level: number; price: number }) => d.price <= 300],
  ["Hyderabad", "mild paneer biryani", "Paneer Biryani", (d: { spice_level: number }) => d.spice_level <= 2],
  ["Delhi", "chole bhature under 250", "Chole Bhature", (d: { price: number }) => d.price <= 250],
  ["Chennai", "2 plate chicken biryani", "Hyderabadi Chicken Biryani", () => true],
  ["Pune", "kuch teekha vada pav 150 se kam", "Vada Pav", (d: { spice_level: number; price: number }) => d.spice_level >= 4 && d.price <= 150],
] as [string, string, string, (d: { spice_level: number; price: number }) => boolean][]) {
  const s = await ask(city, query);
  const shown = (s.restaurants ?? []).flatMap((r: { top_matches: { name: string; spice_level: number; price: number }[] }) => r.top_matches);
  combos.push({ query, city, bad: shown.length ? shown.filter((d: { name: string; spice_level: number; price: number }) => base(d.name) !== dish || !check(d)).map((d: { name: string }) => d.name) : ["nothing shown"] });
}
server.closeAllConnections(); server.close();

const misses = rows.filter(r => !r.found), impure = rows.filter(r => r.wrong.length);
// "veg fried rice" deliberately maps to Schezwan Fried Rice (the only vegetarian fried rice), with a "closest match" note.
const falsePositives = negatives.filter(n => !n.ok), badCombos = combos.filter(c => c.bad.length);
const dir = new URL("../evaluation/matching/", import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL("report.json", dir), JSON.stringify({ clock: new Date(clock).toISOString(), queries: rows.length, misses, impure, falsePositives, badCombos, negatives, combos, rows }, null, 2) + "\n");
const line = (r: Row) => `| ${r.dish} | ${r.city} | ${r.query} | ${r.found ? r.wrong.join(", ") : "nothing shown"} |`;
writeFileSync(new URL("summary.md", dir), `# Dish-matching audit\n\n${rows.length} queries over ${dishes.length} dishes in every city that sells them.\n\n` +
  `- Found (recall): ${rows.length - misses.length}/${rows.length}\n- Only the requested dish shown (precision): ${rows.length - impure.length}/${rows.length}\n` +
  `- Dishes not on Twiggy are never passed off as the dish (refused; any suggestions labelled “similar”): ${negatives.length - falsePositives.length}/${negatives.length}\n` +
  `- Dish + constraint combinations honoured: ${combos.length - badCombos.length}/${combos.length}\n\n` +
  [...falsePositives.map(n => `- ✗ “${n.query}” in ${n.city} showed ${n.shown.join(", ")}`), ...badCombos.map(c => `- ✗ “${c.query}” in ${c.city}: ${c.bad.join(", ")}`)].join("\n") + "\n\n" +
  (misses.length + impure.length ? "| Dish | City | Query | Problem |\n|---|---|---|---|\n" + [...misses, ...impure].map(line).join("\n") + "\n" : "No misses and no wrong dishes.\n"));
console.log(`queries ${rows.length}  misses ${misses.length}  wrong-dish ${impure.length}  false-positives ${falsePositives.length}/${negatives.length}  bad-combos ${badCombos.length}/${combos.length}`);
process.exitCode = misses.length || impure.length || falsePositives.length || badCombos.length ? 1 : 0;
