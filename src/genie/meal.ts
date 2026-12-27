import { baseDishName, queryTerms } from "../domain/rules.js";
import { foodRequest, groundedQueries, moreSpice } from "./discovery.js";
import { normaliseHinglish } from "./localPlanner.js";

export type MealLine = { query:string; quantity:number };
export type MealRequest = { lines:MealLine[]; add:boolean; checkout:boolean; restaurant?:string };
const numbers = ["zero","one","two","three","four","five","six","seven","eight","nine","ten"];
const quantity = /^(\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|a|an)\b/;
const separator = /\s*(?:[,;+&]|\b(?:and|along with|plus|with|also|aur)\b)\s*/;

/** Keep complete menu names together, even when the user omits separators.
 * Unrecognised parts are retained so an unavailable side is never silently dropped. */
export function mealReader(names:Iterable<string>, spell:(text:string)=>string) {
  const dishes = [...new Set([...names].map(n=>baseDishName(n).toLowerCase()))].sort((a,b)=>b.length-a.length);
  return (raw:string, city:string):MealRequest | undefined => {
    const text = raw.toLowerCase().replace(/[’]/g,"'");
    if (/\b(?:how many|difference between|compare|instead of|rather than|swap|replace|remove|cancel|track|allergy list|my usual|last order|or)\b/.test(text)) return;
    const restaurant = /\bfrom\s+([^,;!?]+?)(?=\s+(?:under|within|for|without|please|and|with)\b|[,.!?]|$)/.exec(text)?.[1].trim();
    const checkout = /\b(?:order|checkout|place my order)\b/.test(text);
    const add = !/\b(?:available|availability|do you have|can i get|show|find|search|list|price|cost|how much|what|which|where|is there|are there)\b/.test(text) &&
      (checkout || /\b(?:add|bring|send|give me|i(?:'ll| will) take|get me|i want|i need|i would like|chahiye)\b/.test(text));
    const body = spell(foodRequest(normaliseHinglish(text))
      .replace(/(?:₹|\brs\.?|\binr)\s*[\d,]+|\b[\d,]+\s*(?:rupees|rs|bucks|inr|max)\b(?:\s+on\b)?/g," ").replace(/\b(?:i(?:'ve)? )?got\b/g," ")
      .replace(/\b(?:one|two|three|four|five|six|\d{1,2}) of us\b(?:\s+(?:are|is)\s+\w+)?/g," ")
      .replace(/\b(?:more spic(?:e|y)|extra spic(?:e|y)|spicier|hotter|spiciest|very spicy|increase (?:the )?spice(?: level)?)(?:\s+(?:in|on|for|to))?\b/g," ")
      .replace(/\b(?:mild|less spicy|not too spicy|spicy|fiery)\b/g," ")
      .replace(/\b(?:under|below|within|budget|without|avoid|no|allergic|less than|at most|up to|for two|for three|for (?:the )?(?:everyone|all|both|office|family|boys|kids|team))\b.*$/,"").replace(/[\s,]+but\s*$/,"")
      .replace(/\b(?:from|at)\s+.+$/,"")
      .replace(/\b(?:please|can i|get me|give me|i need|i want|i would like|i'll take|i will take|i|we|want|need|order|add|bring|send|find|show|list|check|are|is|there|do|you|have|my cart|the cart|checkout|chahiye|do you serve|how much|cost|price|will|would|they|together|both|each|total)\b/g," ")
      .replace(/\b(?:plates?|portions?|servings?|pcs|pieces?|boxes?|packs?|of|the)\b/g," ")
      .replace(/(\d+)\s*x\b/g,"$1 ").replace(/[.?!]/g," ").replace(/\s+/g," ").trim());
    if (!body || /\b(?:cart|basket|profile|address|preferences?|restaurants?|kitchens?)\b/.test(body)) return;
    const lines:MealLine[]=[];
    let recognised = false;
    for (const part of body.split(separator)) {
      let rest = part.trim();
      while (rest) {
        const amount = quantity.exec(rest);
        const n = amount ? /^(?:a|an)$/.test(amount[1]) ? 1 : numbers.includes(amount[1]) ? numbers.indexOf(amount[1]) : Number(amount[1]) : 1;
        if (amount) rest=rest.slice(amount[0].length).trim();
        const dish = dishes.find(name=>rest===name || rest.startsWith(name+" "));
        if (dish) {
          recognised=true;
          lines.push({query:dish,quantity:n});
          rest=rest.slice(dish.length).trim();
          continue;
        }
        // A missing item may come before a recognised dish, even without a comma.
        let next=rest.search(/\s+(?=\d+\b|one\b|two\b|three\b|four\b|five\b|six\b|seven\b|eight\b|nine\b|ten\b)/);
        for (const name of dishes) {
          const position=rest.indexOf(" "+name+" ");
          const end=rest.endsWith(" "+name) ? rest.length-name.length-1 : -1;
          const boundary=position>0 ? position : end;
          if (boundary>0 && (next<0 || boundary<next)) next=boundary;
        }
        const query=groundedQueries(next>0 ? rest.slice(0,next) : rest,undefined,city)[0];
        // "quick" or "tonight" is not a dish: an empty query would match, and add, any dish at all.
        if (query && queryTerms(query).length && !/^(?:and|of|my|the|to|with|for|a|an)$/.test(query)) lines.push({query,quantity:n});
        if (next<0) break;
        rest=rest.slice(next).trim();
      }
    }
    if (lines.length<2 || (!recognised && !lines.some(line=>dishes.some(d=>d.split(" ").includes(line.query))))) return;
    if (moreSpice.test(text) && lines.every(line=>line.query===lines[0].query) && !/\b(?:and|plus|also)\b|[,;+&]/.test(text)) return;
    return {lines,add,checkout,restaurant};
  };
}
