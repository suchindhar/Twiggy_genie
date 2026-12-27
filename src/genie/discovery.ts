import { DELIVERY_FEE, isKnownAllergen, normaliseAllergens, normaliseDishQuery, resolveAllergen } from "../domain/rules.js";
import type { Diet, Profile } from "../domain/types.js";
import type { Plan } from "./planner.js";

export interface Filters { cap:number; portions:number; allergens:string[]; diet:Diet; spice?:number; maxSpice?:number; minutes?:number;
  nonVegOnly?:boolean; containsDairy?:boolean; priority?:"price"|"speed"|"rating" }
export const varietyRequest = /\b(?:variet(?:y|ies)|types?|kinds?|versions?|variants?)\b/i;
export const moreSpice = /\b(?:more spic(?:e|y)|extra spic(?:e|y)|spicier|hotter|increase (?:the )?spice(?: level)?|maximum spice|spiciest|very spicy)\b/i;
export function spiceQuery(text:string) {
  return text.replace(/\b(?:add|make|give|want|need|prefer|please|it|that|this|the|some|a bit|little|bit|more|spice|spicy|spicier|hotter|spiciest|very|extra|increase|level|maximum|in|to|on|for|with|order|me|i)\b/gi," ")
    .replace(/\s+/g," ").trim();
}
export function normalisePreferences(text:string) {
  return text.replace(/[’]/g,"'")
    // "can't handle chillies" is a spice wish; "can't eat nuts" is an exclusion.
    .replace(/\b(?:i |we )?(?:can'?t|cannot|can not|don'?t|do not)\s+(?:really\s+)?(?:handle|take|tolerate|eat|have|like|do)\s+(?:much |any |too much )?(?:chill?i(?:es|s)?|chill?y|spic(?:e|es|y)(?: food)?|heat|hot food)\b/gi,"mild")
    .replace(/\b(?:i |we )?(?:can'?t|cannot|can not|don'?t|do not)\s+(?:eat|have|tolerate)\s+(?:any\s+)?(?=[a-z])/gi,"without ")
    .replace(/\b(?:stay(?:ing)?|keep(?:ing)?|steer(?:ing)?|staying) (?:away|clear|off)(?: (?:from|of))?\s+(?=[a-z])|\b(?:not allowed|not supposed to (?:eat|have)|(?:gave|given|giving) up|cut(?:ting)? out|intolerant to|sensitive to)\s+(?:any\s+)?(?=[a-z])/gi,"without ")
    .replace(/\bmilder\b/gi,"less spicy")
.replace(/\b(?:eg{1,2}[eia]t[ae]rian|egg vegetarian)\b/gi,"eggetarian")
    .replace(/\b(?:veg[eia]t[ae]rian|vegetarien)\b/gi,"vegetarian")
    .replace(/\b(?:restaraunts?|resturants?|restraunts?|restuarants?|restaurents?|restarants?|restorants?|restaurnts?|resturents?|restuarents?|restarunts?|restauraunts?)\b/gi,"restaurant")
    .replace(/\b(?:wht|wat|waht|whats)\b/gi,"what")
    .replace(/\b(?:fooods?|fods|fooodz|fod)\b/gi,"food")
    .replace(/\bur\b/gi,"your")
    .replace(/\b(?:bngalore|banglore|bangalore|bengaluru|bengalure)\b/gi,"bengaluru")
    .replace(/\b(?:hydrabad|hyderbad|hyderabaad)\b/gi,"hyderabad")
    .replace(/\b(?:chennai|chenai|channai)\b/gi,"chennai")
    .replace(/\b(?:mumbay|mumbi|bombay)\b/gi,"mumbai")
    .replace(/\b(?:delhi|dehli)\b/gi,"delhi")
    .replace(/\b(?:poona|puna)\b/gi,"pune")
    .replace(/\b(?:disshes|dihses|dishs|disheses|dises)\b/gi,"dishes")
    .replace(/\b(?:varity|varities|varietes|varitey|vareity|varieity)\b/gi,"variety")
    .replace(/\b(?:platfrom|platforn|plataform)\b/gi,"platform")
    .replace(/\b(?:avaliable|avilable|availble|avialable|avlable)\b/gi,"available")
    .replace(/\b(?:hav|hve|hv)\b/gi,"have");
}
/** Separate conversational framing from the food request before resolving dish aliases. */
export function foodRequest(text:string) {
  return normalisePreferences(text.toLowerCase()).replace(/[’]/g,"'")
    .replace(/\b(?:different |all )?(?:variet(?:y|ies)|types?|kinds?|versions?|variants?)(?: of)?\b/g," ")
    .replace(/\b(?:do |does )?(?:you|u|we|twiggy|this (?:app|platform)|the (?:app|platform)) (?:have|has|offer|serve|sell|got|list)\b/g," ")
    .replace(/\b(?:what|which)\s+(?:is|are)\s+(?:there|on the menu)\b|\b(?:are|is) there\b/g," ")
    .replace(/\b(?:on|in) (?:this|the) (?:app|platform)\b|\bon twiggy\b/g," ")
    .replace(/\b(?:dairy|milk) products?\b|\b(?:containing|with|contains?) dairy\b/g," ")
    .replace(/\beggetarian\b/g," ")
    .replace(/\b(?:(?:i|we)\s+)?(?:don'?t know|do not know|have no idea|(?:am |'m )?not sure(?: about)?)\s+(?:(?:the|any|which|what|a|of the)\s+)?(?:restaurants?|kitchens?|places?|shops?|outlets?)(?:\s+(?:name|to (?:pick|choose|order from)))?\b/g," ")
    .replace(/\b(?:any|whichever|whatever|no specific|no particular|no preferred|doesn'?t matter which)\s+(?:restaurant|kitchen|place|shop)\b/g," ")
    .replace(/\b(?:what|which)\s+(?:are|is)\s+(?:all\s+)?(?:the\s+)?|\b(?:what|which)\s+(?:all\s+)?(?=\w+\s+(?:are|is)\s+available)|\b(?:are|is)\s+available\b/g," ")
    .replace(/\b(?:available|availability|options?|choices?|list out|list|suggest|recommend|craving|looking for|feel like|would love|can you|could you|do you have|you have|just|really|right now|today|nearby|around here|anywhere|to eat|to order|to get|to have|as well|instead|also|too|actually|now)\b/g," ")
    .replace(/\b(?:from|at)\s*(?=[,;.!?]|$)/g," ")
    .replace(/\s+/g," ").trim();
}
export function wantsList(text:string) {
  return /^(?:(?:can|could|would) you |please )?(?:list(?: out)?|show(?: me)?|give me|tell me|see|display|what are)\s+(?:(?:all|the|those|these|your|my)\s+)*(?:\d+\s+)?(?:options?|choices?|results?|dishes|items|matches|ones|of them|them|all|everything)(?:\s+(?:all|please|again|you found))?[.!?]*$/i.test(text.trim());
}
export function priorityAsked(text:string):Filters["priority"] {
  const priority = text.replace(/\b(?:my )?priority (?:is |should be )?/gi,"prioritize ");
  if (/\b(?:cheapest|lowest price|least expensive|budget friendly|affordable|cheap|price first|prioriti[sz]e (?:price|cost)|sort by (?:price|cost))\b/i.test(priority)) return "price";
  if (/\b(?:fastest|quickest|soonest|fast delivery|quick delivery|delivery first|prioriti[sz]e (?:speed|delivery|time)|sort by (?:eta|time|delivery))\b/i.test(priority)) return "speed";
  if (/\b(?:top rated|best rated|highest rated|rating first|prioriti[sz]e (?:rating|ratings|quality)|sort by rating)\b/i.test(priority)) return "rating";
}
const allergyWords = /\b(?:peanuts?|groundnuts?|tree[- ]?nuts?|nuts?|almonds?|cashews?|dairy|milk|lactose|wheat|gluten|soy|soya|eggs?|shellfish)\b/gi;
/** Foods named in "allergic to X, Y and Z" or "X allergy", split into those we can check and those we cannot. */
export function allergyStatement(text:string) {
  const known = new Set<string>(), unknown:string[] = [];
  const next = "(?:under|below|within|for|in|so|but|please|from|with|find|show|i|give|get|want|need|can|what|order|too|also|allerg\\w*)";
  for (const m of text.toLowerCase().matchAll(/\ballergic to\s+([^.!?;]+)/g)) {
    let first = true;
    for (const part of m[1].split(/\s*(?:,|&|\band\b|\bor\b)\s*/)) {
      const item = part.replace(new RegExp("\\s+"+next+"\\b.*$"),"").trim();
      const words = item.split(/\s+/).length;
      const found = words<=2 ? resolveAllergen(item) : null;
      if (found?.length) for (const a of found) known.add(a);
      else {
        // Later parts may already be the food request ("allergic to nuts, find a dosa").
        if (first && !found && words<=2 && !/^(?:it|that|this|them|something|anything|some|certain|a few|few|what)\b/.test(item)) unknown.push(item);
        break;
      }
      first = false;
    }
  }
  for (const m of text.toLowerCase().matchAll(/\b([a-z]+)\s+allerg(?:y|ies)\b/g))
    for (const a of resolveAllergen(m[1]) ?? []) known.add(a);
  return {known:[...known], unknown};
}
export function allergyChanges(text:string, saved:string[]) {
  const terms = [...new Set([...normaliseAllergens(text.match(allergyWords) ?? []), ...allergyStatement(text).known])];
  const remove = /\b(?:remove|delete|clear|drop|no longer allergic to)\b/i.test(text);
  if (remove && /\b(?:clear|remove|delete) (?:all |my |all my )?(?:allergies|allergens|allergy list)\b/i.test(text) && !terms.length) return [];
  if (!terms.length) return;
  if (remove && /\ballerg\w*\b/i.test(text)) return saved.filter(a=>!terms.includes(a));
  if (/\b(?:allergic|allerg(?:y|ies|ens?)|allergy list)\b/i.test(text)) {
    const replace = /\b(?:set|change|update|replace)\b.*\ballerg(?:y|ies|ens?)\s+to\b/i.test(text);
    return normaliseAllergens(replace ? terms : [...saved,...terms]);
  }
}
export function refinement(text:string, city:string) {
  if (text.includes(city.toLowerCase()) && !text.replace(city.toLowerCase(),"")
    .replace(/\b(?:switch|change|set|move|try|what|about|how|in|city|delivery|location|instead|now|to|at|for|my|the|please)\b/g,"").match(/[a-z]/)) return true;
  if (!priorityAsked(text) && statedCap(text) === undefined && !/\b(?:avoid|without|no|allerg\w*|only|spicy|mild|less spicy|\d+\s*min|veg|nonveg|vegetarian|jain|any price)\b/i.test(text)) return false;
  const stripped = text.replace(/\b(?:add|change|update|set|raise|increase|lower|reduce|make|put|switch|adjust|to|my|the|it|that|this|budget|price|limit|spending|spend|priority|priorities|prefer|up|down|more|allerg\w*|remove|delete|clear|drop|same|but|of|at|now|also|instead|please|only|and|for|us|me|i|am|a|an|we|want|need|with|be|is|are|can|do|save|from|diet|preferences?|profile)\b/gi," ")
    .replace(allergyWords," ").replace(/\b(?:no|allergic to|avoid|without|less|not too|hot|quick|fast)\b/gi," ");
  return !groundedQueries(stripped,undefined,city).some(t=>/[a-z]/.test(t.replace(/\b(?:price|cost|rating|speed|time|quality|delivery|first|sort|by|priority|prioriti[sz]e|non|diet)\b/g,"")));
}
/** What diet the user explicitly asked for in this message, if any. "not veg" and "non veg" mean non-veg. */
export function dietAsked(text:string):"nonveg"|"veg"|"jain"|"eggetarian"|undefined {
  const t=normalisePreferences(text.toLowerCase());
  if (/\beggetarian\b/.test(t)) return "eggetarian";
  if (/\bnon[- ]?veg(?:etarian)?\b|\bnot (?:a |any )?veg(?:etarian)?\b|\bno veg(?:etarian)?\b|\bmeat\b|\bnon-?vegetarian\b/.test(t)) return "nonveg";
  if (/\bjain\b/.test(t)) return "jain";
  if (/\b(?:pure )?veg(?:etarian|gie|gies)?\b/.test(t)) return "veg";
}
const numbers: Record<string,number>={one:1,two:2,three:3,four:4,five:5,six:6};
export function statedCap(text:string) {
  const hit=/\b(?:under|below|within|budget(?:\s+(?:of|is|to|at|now)){0,2}|at most|up to|less than|(?:spend|limit|price)\s+(?:to|is|of)|(?:change|raise|increase|lower|reduce|set|make)\s+(?:it|that|the budget|my budget)\s+to)\s*(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d+)?)\b(?!\s*(?:min|hour))/i.exec(text);
  // Any other amount of money the user names is still a limit: "got 250 rupees", "200 max".
  const money=hit ?? (/\b(?:above|over|more than|at least|minimum)\b/i.test(text.replace(/\bno(?:t)? (?:more than|over|above)\b/gi,"")) ? null :
    /\b(?:no more than|not (?:more than|over|above)|max(?:imum)?(?: of)?)\s*(?:₹|rs\.?|inr)?\s*([\d,]+)\b(?!\s*(?:min|hour|plate|portion|km))|(?:₹|\brs\.?|\binr)\s*([\d,]+)\b|\b([\d,]+)\s*(?:rupees|rs|bucks|inr|max)\b/i.exec(text));
  const amount=money && (money[1]??money[2]??money[3]);
  return amount?Number(amount.replaceAll(",",""))||undefined:undefined;
}
export function filters(text:string,profile:Profile,plan:Plan,previousCap?:number):Filters {
  const words=normaliseDishQuery(normalisePreferences(text)).replace(/\bno (?:budget|price limit|preference|restaurant)\b/g," ");
  const diet = dietAsked(words);
  const avoid=[...words.matchAll(/(?:allergic(?: to)?|allergy(?: to)?|no|without|avoid)\s+([\w-]+(?: nuts?)?)|\b(tree[- ]nuts?|gluten|dairy|soy|egg|nut|peanut)[- ]free\b/g)].map(m=>m[1]??m[2]);
  if (/\b(?:allergic|allergy|no|without|avoid)\b/i.test(words)) {
    for (const match of words.matchAll(/\b(?:allergic(?: to)?|allergy(?: to)?|no|without|avoid)\s+([^.!?;]+)/g)) {
      const terms=match[1].split(/\s+(?:but|with|under|for|in|from|and i|i need|i want)\b/)[0];
      avoid.push(...(terms.match(allergyWords) ?? []));
    }
  }
  const portions=/\b(two|three|four|five|six|\d{1,2}) of us\b/.exec(words) ?? /\bfor (one|two|three|four|five|six|\d+)\b|\b(?:order|add|get)\s+(\d+)\b|\b(one|two|three|four|five|six|\d{1,2})\s+(?:plates?|portions?|servings?|boxes?|packs?)\b/.exec(words);
  const n=portions?.[1]??portions?.[2]??portions?.[3];
  return {cap:Math.min(profile.budget,statedCap(text)??previousCap??Infinity,plan.max_price??Infinity),portions:n?(numbers[n]??Number(n)):plan.quantity??1,
    diet:diet==="jain"?"jain":diet==="veg"&&profile.diet!=="jain"?"veg":diet==="eggetarian"&&profile.diet==="nonveg"?"eggetarian":profile.diet,
    nonVegOnly:diet==="nonveg"||undefined,priority:priorityAsked(words),
    containsDairy: /\b(?:dairy|milk) products?\b|\b(?:containing|with|contains?) dairy\b/.test(words) && !/\b(?:no|without|avoid|allergic to)\s+(?:dairy|milk)\b/.test(words) || undefined,
    allergens:[...new Set([...profile.allergens,...normaliseAllergens(avoid).filter(isKnownAllergen)])],spice:moreSpice.test(words)?5:/\b(?:spicy|hot|fiery)\b/.test(words)&&!/\b(?:less|not|not too) spicy\b/.test(words)?4:undefined,
    maxSpice:/\b(?:mild|light|less spicy|not (?:too )?spicy|non[- ]spicy)\b/.test(words)?2:undefined,
    minutes:Number(/\b(\d+)\s*min(?:ute)?s?\b/.exec(words)?.[1])||undefined};
}
export function catalogueFallback(text:string, names:Iterable<string>, city:string):Plan {
  const cleaned = text.replace(new RegExp("\\b"+city+"\\b","i")," ").trim();
  if (/^(?:show|view|check|what(?:'s| is) in) (?:my |the )?cart\b/i.test(cleaned)) return {action:"cart"};
  if (/^(?:show|review|preview|place|confirm) (?:my |the )?order\b|^checkout\b/i.test(cleaned)) return {action:"preview"};
  if (/^(?:add|remove|swap|replace|cancel|change|edit|update|set|make)\b/i.test(cleaned)) return {action:"clarify",question:"dish"};
  const dish = explicitDish(cleaned,names);
  const query = namedRestaurant(cleaned) || dish || queries(cleaned.replace(/\b(?:in|within)\s+\d+\s*minutes?/ig," ")).at(-1);
  if (query || /\b(?:food|meal|lunch|dinner|breakfast|spicy|vegetarian|veg|jain|restaurants?|kitchens?)\b/i.test(cleaned))
    return {action:"search",query};
  return {action:"clarify",question:"request"};
}
export function affordable(price:unknown,f:Filters,fee=DELIVERY_FEE){
  return typeof price==="number" && Number.isFinite(price) && price>=0 && Number.isFinite(fee) && fee>=0 && price*f.portions+fee<=f.cap;
}
export function namedRestaurant(text:string){
  return /\b(?:order|get food|delivery)\s+from\s+([^,;.!?]+)/i.exec(text)?.[1]?.trim();
}
export function explicitDish(text:string, dishNames:Iterable<string>){
  const requested=text.toLowerCase().split(/[,;.!?]|\b(?:without|except|instead of|allergic to)\b/)[0].trim();
  if (/\b(?:no|avoid|exclude|not|don't)\b/.test(requested)) return;
  const phrase=" "+requested.replace(/[^a-z0-9]+/g," ").trim()+" ";
  let best="";
  for(const name of dishNames){
    const target=name.toLowerCase().replace(/\s*\([^)]*\)\s*$/,"").trim();
    if(target.length>best.length && phrase.includes(" "+target+" ")) best=target;
  }
  return best || undefined;
}
export function queries(text:string,modelQuery?:string):string[] {
  function clean(value:string){
    return value.toLowerCase().replace(/\b(?:under|below|within|at most|up to)\s*(?:₹|rs\.?|inr)?\s*[\d,.]+|\b(?:in|within)\s+\d+\s*minutes?|\bfor (?:one|two|three|four|five|six|\d+)\b/g," ")
      .replace(/\b(?:without|no|allergic to)\s+[\w-]+(?: nuts?)?|\b[\w-]+[- ]free\b/g," ")
      .replace(/\b(?:i|am|a|an|the|some|something|would|like|want|please|find|get|me|show|order|for|something|food|meal|lunch|breakfast|dinner|vegetarian|veg|jain|spicy|under|rs|rupees|that|arrives|minutes|in|and|with|my|near|restaurants?)\b/g," ")
      .replace(/\b(?:prawns|shrimp)\b/g,"prawn").replace(/\bbiryanis\b/g,"biryani").replace(/\bdosas\b/g,"dosa")
      .replace(/\b(?:sweet treats?|sweets|desserts)\b/g,"dessert").replace(/[^a-z0-9 ]/g," ").replace(/\s+/g," ").trim();
  }
  const namedPlace=namedRestaurant(text);
  const source=namedPlace || modelQuery?.trim() || text.split(/[,;]/)[0];
  const original=clean(source);
  const relaxed=original.replace(/\b(?:light|fresh|nice|tasty|delicious|quick|hearty)\b/g,"").replace(/\s+/g," ").trim();
  return [...new Set([original,relaxed])];
}

export function groundedQueries(text:string, query:string|undefined, city:string) {
  const removeContext = (value:string) => normaliseDishQuery(foodRequest(value))
    .replace(new RegExp("\\b" + city + "\\b","ig")," ")
    .replace(/\b(?:(?:in|within|under|less than|arriving in|delivered in)\s+)?\d+\s*min(?:ute)?s?\b/gi," ")
    .replace(/\b(?:allergy(?: to)?|allergic(?: to)?|avoid|no|without)\s+[\w-]+(?: nuts?)?/gi," ")
    .replace(/\b(?:peanut|dairy|gluten|soy|shellfish|tree nut|egg)[- ]free\b/gi," ")
    .replace(/\b(?:budget(?: (?:of|to|is|now))?|under|below|within|at most|up to|less than)\s*(?:₹|rs\.?|inr)?\s*[\d,.]+/gi," ")
    .replace(/\b(?:cheapest|fastest|quickest|soonest|top rated|best rated|highest rated|lowest price|least expensive|price first|delivery first|rating first|prioriti[sz]e (?:price|cost|speed|delivery|time|rating|ratings|quality)|sort by (?:price|cost|rating|time|delivery|eta))\b/gi," ")
    .replace(/\b(?:(?:not|no) (?:a |any )?|non[- ]?)veg(?:etarian)?(?: (?:dish(?:es)?|food|items?|options?))?\b/gi," ")
    .replace(/\b(?:i|we) (?:need|want|would like)\b|\bmeat\b/gi," ")
    .replace(/\b(?:need|can|could|are|is|what|which|all|give|send|bring|have|do|you|us|we|our|want|prefer|for me|available|from|any|some|anything|let me see)\b/gi," ")
    .replace(/\b(?:please|non-?vegetarian|non-?veg|delivery|arriving|delivered|around|by|free|only|options|dishes|dish|items|item|kitchens|kitchen|there|here|foods)\b/gi," ")
    .replace(/\b(?:one|two|three|four|five|six|\d{1,2})\s+(?:plates?|portions?|servings?|boxes?|packs?)\b/gi," ")
    .replace(/\b(?:one|two|three|four|five|six|\d{1,2}) of us(?: (?:are|is) \w+)?\b/gi," ")
    .replace(/\b(?:no more than|not (?:more than|over|above)|max(?:imum)?(?: of)?)\s*(?:₹|rs\.?|inr)?\s*[\d,]+|(?:₹|\brs\.?|\binr)\s*[\d,]+|\b[\d,]+\s*(?:(?:rupees|rs|bucks|inr|max)\b\s*)+/gi," ")
    .replace(/\bfor (?:the |my |our )?(?:office|team|party|family|everyone|all of us|friends|colleagues|guests|kids)\b/gi," ")
    .replace(/^\s*(?:order|get|send|bring)?\s*\d+\s+(?=[a-z])/i," ")
    .trim();
  const original = removeContext(text).replace(/^[\s,;.!?]+/,"");
  const terms = queries(original, query === undefined ? undefined : removeContext(query));
  if (namedRestaurant(text)) return queries(text, query);
  if (terms.some(t=>t.length>0)) return terms;
  return queries(original);
}

