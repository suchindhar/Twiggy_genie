import { DELIVERY_FEE, normaliseAllergens } from "../domain/rules.js";
import type { Diet, Profile } from "../domain/types.js";
import type { Plan } from "./planner.js";

export interface Filters { cap:number; portions:number; allergens:string[]; diet:Diet; spice?:number; maxSpice?:number; minutes?:number }
const numbers: Record<string,number>={one:1,two:2,three:3,four:4,five:5,six:6};
export function statedCap(text:string) {
  const hit=/\b(?:under|below|within|budget(?:\s+of)?|at most|up to|less than)\s*(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d+)?)\b(?!\s*(?:min|hour))/i.exec(text);
  return hit?Number(hit[1].replaceAll(",","")):undefined;
}
export function filters(text:string,profile:Profile,plan:Plan,previousCap?:number):Filters {
  const words=text.toLowerCase();
  const avoid=[...words.matchAll(/(?:allergic to|allergy to|no|without|avoid)\s+([\w-]+(?: nuts?)?)|\b(tree[- ]nuts?|gluten|dairy|soy|egg|nut|peanut)[- ]free\b/g)].map(m=>m[1]??m[2]);
  const portions=/\bfor (one|two|three|four|five|six|\d+)\b|\b(?:order|add|get)\s+(\d+)\b|\b(one|two|three|four|five|six|\d{1,2})\s+(?:plates?|portions?|servings?|boxes?|packs?)\b/.exec(words);
  const n=portions?.[1]??portions?.[2]??portions?.[3];
  return {cap:Math.min(profile.budget,statedCap(text)??previousCap??Infinity,plan.max_price??Infinity),portions:n?(numbers[n]??Number(n)):plan.quantity??1,
    diet:/\bjain\b/.test(words)?"jain":/\b(vegetarian|veg)\b/.test(words)&&!/\bnon[- ]?veg/i.test(words)&&profile.diet!=="jain"?"veg":profile.diet,
    allergens:normaliseAllergens([...profile.allergens,...avoid]),spice:/\b(?:spicy|hot|fiery)\b/.test(words)&&!/\bnot (?:too )?spicy\b/.test(words)?4:undefined,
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
  const removeContext = (value:string) => value
    .replace(new RegExp("\\b" + city + "\\b","ig")," ")
    .replace(/\b(?:(?:in|within|under|less than|arriving in|delivered in)\s+)?\d+\s*min(?:ute)?s?\b/gi," ")
    .replace(/\b(?:allergy to|allergic to|avoid|no|without)\s+[\w-]+(?: nuts?)?/gi," ")
    .replace(/\b(?:peanut|dairy|gluten|soy|shellfish|tree nut|egg)[- ]free\b/gi," ")
    .replace(/\b(?:budget(?: of)?|under|below|within|at most|up to|less than)\s*(?:₹|rs\.?|inr)?\s*[\d,.]+/gi," ")
    .replace(/\b(?:please|non-?vegetarian|non-?veg|delivery|arriving|delivered|around|by|free|only|options|dishes|dish|items|item|kitchens|kitchen)\b/gi," ")
    .replace(/\b(?:one|two|three|four|five|six|\d{1,2})\s+(?:plates?|portions?|servings?|boxes?|packs?)\b/gi," ")
    .replace(/\bfor (?:the |my |our )?(?:office|team|party|family|everyone|all of us|friends|colleagues|guests|kids)\b/gi," ")
    .replace(/^\s*(?:order|get|send|bring)?\s*\d+\s+(?=[a-z])/i," ")
    .trim();
  const original = removeContext(text);
  const terms = queries(original, query === undefined ? undefined : removeContext(query));
  if (namedRestaurant(text)) return queries(text, query);
  if (terms.some(t=>t.length>0)) return terms;
  return queries(original);
}

