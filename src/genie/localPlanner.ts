import type { Plan } from "./planner.js";
import { foodRequest, normalisePreferences } from "./discovery.js";
import { normaliseDishQuery } from "../domain/rules.js";

/**
 * Deterministic planner. It decides "ask vs act" in code for the requests we can
 * read with certainty (cart, checkout, ordinals, vague asks, any request that names
 * food, a cuisine, a diet, a budget or a time) and returns null only for text it
 * cannot classify, which then goes to the LLM planner (if one is configured).
 *
 * Why code first: free LLM routes were rate limited or returned unreadable actions
 * on most evaluation runs. The plan is a tiny closed set of actions, so a
 * rule-based reader is both cheaper and reproducible; the LLM stays as a fallback
 * for open-ended phrasing. Guardrails never depend on either planner: they live
 * in the domain service behind the MCP tools.
 */

/** Hinglish / Hindi-in-Latin-script → English, so the same rules apply. */
const HINGLISH: [RegExp, string][] = [
  [/\b(?:teekha|tikha|teekhi|masaledar|chatpata)\b/g, "spicy"],
  [/\b(?:meetha|mithai|kuch meetha)\b/g, "dessert"],
  [/\b(?:sasta|saste|sasti)\b/g, "cheap"],
  [/\b(?:jaldi|fatafat|turant)\b/g, "quick"],
  [/\b(?:khana|khaana)\b/g, "food"],
  [/\b(?:bina|binaa)\b/g, "without"],
  [/\b(?:anda|ande|andey)\b/g, "egg"],
  [/\b(?:moongphali|mungfali|singdana)\b/g, "peanut"],
  [/\b(?:doodh)\b/g, "dairy"],
  [/\b(?:shakahari|shaakahari)\b/g, "vegetarian"],
  [/\b(?:se kam|ke andar|tak)\b/g, " "],
  [/\b(?:mujhe|mereko|muje|humko|hume)\b/g, "i"],
  [/\b(?:chahiye|chaiye|chahie|de do|dedo|bhejo|bhej do|bhejna|mangwa do|mangao|order karo|kar do|karo)\b/g, "want"],
  [/\b(?:dikhao|dikha do|batao)\b/g, "show"],
  [/\b(?:haan|haa|ha ji|haanji|theek hai|thik hai|bilkul|kar do order)\b/g, "yes"],
  [/\b(?:nahi|nahin|mat)\b/g, "no"],
  [/\b(?:mera|meri|mere)\b/g, "my"],
  [/\b(?:kuch|koi|kuchh|accha|achha|acha|badhiya|mast)\b/g, "something"],
  [/\b(?:aur|or)\b/g, "and"], [/\b(?:ke liye|wala|wali|vala)\b/g, " "],
  [/\b(?:milega|milegi|milenge|milta|milti)\b/g, " "],
  // Fillers and postpositions that carry no food meaning.
  [/\b(?:mein|main|me|ka|ki|ke|ko|hai|hain|ho|yaar|yar|bhai|bhaiya|na|toh|to|jo|jaldi se|aa jaye|aajaye|aaye|pahunche|pahuche|wala|bhi|zara|thoda|please)\b/g, " "],
  [/\b(?:do)\s+(?=plate|plates|portion|portions|biryani|dosa)/g, "two "],
  [/\b(?:ek)\b/g, "one"], [/\b(?:teen)\b/g, "three"], [/\b(?:char|chaar)\b/g, "four"],
  [/\b(?:dopahar ka khana|lunch ke liye)\b/g, "lunch"], [/\b(?:raat ka khana|dinner ke liye)\b/g, "dinner"],
  [/\b(?:minute|minat|mint)\b/g, "minutes"],
  [/\b(?:rupaye|rupay|rupees)\b/g, "rs"],
];
export function normaliseHinglish(text: string): string {
  // "300 se kam" / "300 ke andar" → "under 300" (before the word map strips those phrases)
  let t = (" " + text.toLowerCase() + " ").replace(/(?:₹|rs\.?\s*)?(\d{2,5})\s+(?:rs\s+|rupaye\s+|rupees\s+)?(?:ke andar|se kam|tak|ke neeche)\b/g, "under $1");
  // "ok get me…" → "get me…". Only before a request, so "ok" and "ok thanks" still read as answers.
  t = t.replace(/^\s*(?:ok(?:ay)?|alright|cool|fine|hmm|well)[\s,.!]+(?=(?:get|show|find|add|give|i|we|make|swap|replace|remove|open|what|which|can|search|want|need|bring|order|checkout|track)\b)/, " ");
  t = t.replace(/^\s*(?:by the way|btw|oh|also)\b[\s,]*(?=\S)/, " ").replace(/^\s*(?:please |can you |could you |would you |can we )+(?=(?:swap|replace|change|make|remove|add|put|take|show|find|get|open)\b)/, " ");
  for (const [re, to] of HINGLISH) t = t.replace(re, to);
  return t.replace(/\s+/g, " ").trim();
}

const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, last: -1 };
const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const FOOD_SIGNALS = /\b(?:food|eat|hungry|meal|lunch|dinner|breakfast|brunch|snack|snacks|dessert|desserts|sweet|sweets|spicy|mild|light|healthy|vegetarian|veg|vegan|jain|non[- ]?veg|egg|eggetarian|cuisine|thali|curry|rice|biryani|dosa|idli|paneer|chicken|mutton|fish|prawn|crab|noodles|manchurian|chinese|south indian|north indian|street food|seafood|chaat|roll|paratha|khichdi|salad|budget|under|below|cheap|quick|minutes|gluten|dairy|peanut|soy|nut|allergic|without|order|restaurant|kitchen|from)\b/;
const VAGUE = /^(?:i\s+(?:want|would like|need)\s+)?(?:something|anything|whatever|food|surprise me|kuch bhi|kuch|anything good)(?:\s+(?:nice|good|tasty|delicious|great|yummy|to eat|please|random))*[.!?]*$/;
const PRONOUN_EDIT = /^(?:please\s+)?(?:make|change|double|increase|reduce|set)\s+(?:it|that|them|this)\b/;

export interface LocalPlannerInput {
  conversation: { role: string; text: string }[];
  pendingQuestion?: string;
  restaurantCount?: number;
  menuSize?: number;
}
export interface Catalogue { dishNames: Iterable<string>; restaurantNames: Iterable<string>; cuisines: Iterable<string> }

function ordinal(text: string, count: number): number | undefined {
  const m = /^(?:(?:open|show|pick|choose|select|go with|take|try|see|view|i(?:'ll| will)? (?:take|go with))\s+)?(?:the\s+)?(?:#|no\.?\s*|number\s+|option\s+)?(\d{1,2}|first|second|third|fourth|fifth|sixth|seventh|eighth|last)(?:st|nd|rd|th)?(?:\s+(?:one|restaurant|option|kitchen|dish|item|place))?(?:\s+please)?[.!]*$/.exec(text);
  if (!m) return;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : ORDINALS[m[1]];
  const index = n === -1 ? count : n;
  return index >= 1 && index <= count ? index : undefined;
}

export function createLocalPlanner(catalogue: Catalogue) {
  const dishes = [...new Set([...catalogue.dishNames].map(n => n.toLowerCase().replace(/\s*\([^)]*\)\s*$/, "").trim()))].sort((a, b) => b.length - a.length);
  const cuisines = [...new Set([...catalogue.cuisines].map(c => c.toLowerCase()))];
  const dishWords = new Set(dishes.flatMap(d=>d.split(" ")).filter(w=>w.length>=4));
  const knownFood = (t: string) => FOOD_SIGNALS.test(t) || t.split(/\W+/).some(w=>dishWords.has(w)) ||
    /\b(?:naan|roti|bread|pizza|burger|pasta|momo|sushi|sandwich|soup|pulao|chai|coffee|juice|cake|ice cream)\b/.test(t) ||
    cuisines.some(c => t.includes(c));

  return function plan(input: LocalPlannerInput): Plan | null {
    const last = [...input.conversation].reverse().find(m => m.role === "user")?.text ?? "";
    const t = normaliseHinglish(last).replace(/[“”"]/g, "");
    const restaurants = input.restaurantCount ?? 0, menu = input.menuSize ?? 0;
    if (!t) return { action: "clarify", question: "request" };

    if (/^(?:show|view|see|check|open|what(?:'s| is) in)\s+(?:my\s+|the\s+)?(?:cart|basket|bag)\b|^(?:my\s+)?cart[?.!]*$/.test(t)) return { action: "cart" };
    if (/^(?:checkout|check out|proceed|proceed to (?:checkout|pay|payment)|preview|review (?:my |the )?(?:order|cart)|place (?:my |the )?order|confirm (?:my |the )?order|i(?:'m| am) done|that'?s all|done)\b/.test(t)) return { action: "preview" };
    if (/\b(?:track|where(?:'s| is) my|status of|(?:any )?(?:update|news) (?:on|about))\b.*\b(?:order|food|delivery)\b|^track\b|\bmy (?:order|food|delivery)\b.*\b(?:on (?:its|the) way|arriv\w*|coming|reached|here yet|status)\b/.test(t)) return { action: "track" };
    if (/^cancel\b.*\border\b|^cancel (?:it|this|that)\b/.test(t)) return { action: "cancel" };

    // "make it two" with nothing to point at is ambiguous: ask which dish.
    if (PRONOUN_EDIT.test(t) && !menu) return { action: "clarify", question: "dish" };

    // "open/show/view …" or "… restaurant/kitchen" always means the restaurant list, even with a menu open:
    // a navigation word must never turn into a cart mutation.
    const navigation = /^(?:open|show|see|view|go to|check out)\b|\b(?:restaurant|kitchen|place|menu)\b/.test(t) && !/^(?:add|i(?:'ll| will)? (?:take|have)|get me)\b/.test(t);
    if (navigation && restaurants) {
      const pick = ordinal(t.replace(/^(?:open|show(?: me)?|see|view|go to|check out)\s+/, "").replace(/\s+(?:menu|restaurant'?s? menu)$/, ""), restaurants);
      if (pick) return { action: "menu", index: pick };
    }
    // Other ordinals refer to the newest list shown: a menu if one is open, else search results.
    if (menu && !navigation) {
      const add = /^(?:add|put|i(?:'ll| will)? (?:take|have)|get me|give|order)\s+(?:(\d{1,2}|one|two|three|four|five|six)\s+(?:x\s+|of\s+)?)?(?:the\s+)?(?:#|no\.?\s*|number\s+)?(\d{1,2}|first|second|third|fourth|fifth|sixth|last)(?:st|nd|rd|th)?(?:\s+(?:one|dish|item))?\b/.exec(t);
      if (add) {
        const index = ordinal(add[2], menu);
        const q = add[1] ? (NUMBER_WORDS[add[1]] ?? Number(add[1])) : undefined;
        if (index) return { action: "add", index, ...(q ? { quantity: q } : {}) };
      }
      const pick = ordinal(t, menu);
      if (pick) return { action: "add", index: pick };
      const named = /^(?:add|i(?:'ll| will)? (?:take|have)|get me)\s+(?:(\d{1,2}|one|two|three|four|five|six)\s+)?(?:x\s+)?(.+?)(?:\s+please)?[.!]*$/.exec(t);
      if (named && !/\b(?:something|anything)\b/.test(named[2])) {
        const q = named[1] ? (NUMBER_WORDS[named[1]] ?? Number(named[1])) : undefined;
        return { action: "add", query: named[2].replace(/\s+to (?:my |the )?cart$/, "").trim(), ...(q ? { quantity: q } : {}) };
      }
    } else if (restaurants) {
      const pick = ordinal(t.replace(/\s+(?:looks|sounds|seems|is)\s+(?:good|great|nice|fine|perfect|better)[.!]*$/, ""), restaurants);
      if (pick) return { action: "menu", index: pick };
      const open = /^(?:open|show(?: me)?|see|view)\s+(?:the\s+)?(?:menu (?:of|for|at)\s+)?(.+?)(?:'s)?(?:\s+menu)?[.!]*$/.exec(t);
      if (open && !knownFood(open[1])) return { action: "menu", query: open[1] };
    }

    if (VAGUE.test(t)) return { action: "clarify", question: "preferences" };
    if (/^(?:yes|yeah|yep|ok|okay|sure|no|nope)[.!]*$/.test(t)) return { action: "clarify", question: "request" };
    if (knownFood(normalisePreferences(t)) || knownFood(normaliseDishQuery(foodRequest(t)))) return { action: "search" };
    return null;
  };
}

/**
 * Questions about the catalogue rather than orders. Answered from search results, never by guessing.
 * "which restaurant sells butter chicken", "where can I get biryani", "do you have dosa",
 * "what do you have", "what's open". A pronoun ("which restaurant sells it") uses the last dish discussed.
 */
export type InfoQuestion = { kind: "overview" | "restaurants" } | { kind: "who"; term: string };
export function infoQuestion(raw: string, lastTerm?: string): InfoQuestion | null {
  const t = normalisePreferences(normaliseHinglish(raw)).replace(/[?!.]+$/, "").trim();
  const browse = t.replace(/^(?:please |can you |could you )?(?:what|which|show|list|tell|give|see|display|browse)\s+(?:me |us )?(?:are |is )?(?:all |the |all the )?/,"")
    .replace(/^(?:all |the )+/,"")
    .replace(/^(?:your|our|the|this) /,"")
    .replace(/\s+(?:in|around|at) (?:bengaluru|delhi|mumbai|hyderabad|pune|chennai)$/,"")
    .replace(/^(?:different )?(?:types?|varieties|kinds?) of /,"")
    .replace(/\s+(?:do |does |are )?(?:u|you|we|twiggy|this (?:app|platform)|the (?:app|platform))\s+(?:have|has|offer|serve|sell|got|list|available)\b/,"")
    .replace(/\s+(?:are )?(?:available|open|right now|here|today|nearby|near me|on (?:this platform|twiggy|the app))\b/g,"").trim();
  if (/^(?:restaurants?|kitchens?|outlets?|places?)$/.test(browse)) return {kind:"restaurants"};
  if (/^(?:foods?|dishes|cuisines?|meals?|menu|menu items?|food options?|food items?|items?|there to eat|there to order|there to have|do (?:you|u) have|can i (?:eat|order|get))$/.test(browse)) return {kind:"overview"};
  if (/^(?:so\s+)?(?:what|wat|wht)\s+(?:do|does|can|have)\s+(?:u|you|ya|twiggy|they|we)\s+(?:got\s+)?(?:have|got|offer|sell|serve)?(?:\s+(?:today|now|here|for me|to eat|available))*$|^what(?:'s| is| all is)?\s+(?:available|open|there|on offer|on the menu)(?:\s+(?:today|now|here|near me))*$|^(?:show|give|tell)\s+(?:me\s+)?(?:all\s+)?(?:options|everything|what you have|what's available|the options)$|^what can i (?:order|eat|get)(?:\s+(?:today|now|here))?$|^(?:options|menu|everything|anything available)$/.test(t))
    return { kind: "overview" };
  const m = /^(?:which|what|wich|wat)\s+(?:all\s+)?(?:restau?r\w*|resta\w*|resturants?|kitchens?|places?|shops?|hotels?|outlets?)\s+(?:sells?|selling|has|have|serves?|serving|makes?|offers?|got|do|does)\s+(.+)$|^(?:where|from where)\s+(?:can|do|could|should)\s+i\s+(?:get|order|find|buy|have)\s+(.+)$|^(?:do|does)\s+(?:you|u|twiggy|anyone|any (?:restaurant|kitchen|place))\s+(?:have|sell|serve|make|got|deliver)\s+(.+)$|^(?:is|are)\s+(?:there\s+)?(?:any\s+)?(.+?)\s+available$|^who\s+(?:sells?|has|serves?|makes?)\s+(.+)$/.exec(t);
  if (!m) return null;
  let term = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? "").replace(/\s+(?:here|near me|nearby|today|now|in \w+)$/, "").replace(/^(?:the|some|any)\s+/, "").trim();
  if (/^(?:it|that|this|them|those|these|one)$/.test(term)) term = lastTerm ?? "";
  return term ? { kind: "who", term } : null;
}
