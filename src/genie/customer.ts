import type { TwiggyService } from "../domain/service.js";
import type { Profile } from "../domain/types.js";
import { normaliseHinglish } from "./localPlanner.js";

type Order = Awaited<ReturnType<TwiggyService["listOrders"]>>[number];
export type SpicePreference = "spicy" | "mild";
export const mealName = (order:Order) => order.items.map(i=>i.quantity+" × "+i.name).join(", ");

/** Recognise account questions before cataloguing food or interpreting an order command. */
export function customerIntent(raw:string, previous?:string) {
  const text = normaliseHinglish(raw).replace(/[’]/g,"'").replace(/[?!.,]+$/,"").trim()
    .replace(/\b(?:ordr|ordar|oder|orderr|ordder)(s?)\b/g,"order$1")
    .replace(/\b(?:histroy|histry|hisotry|histoy)\b/g,"history")
    .replace(/\b(?:previos|prevous|previus|prev|past)\b/g,"previous");
  if (/\b(?:what(?:'s| is) my name|do you (?:remember|know) my name|who am i)\b/.test(text) || /what do you call me/i.test(raw)) return "name";
  if (/^(?:hi|hello|hey|good (?:morning|afternoon|evening))(?: genie)?$/.test(text)) return "greeting";
  if (/\b(?:what do you (?:know|remember) about me|what are my preferences|what do i like|do you remember me)\b/.test(raw.toLowerCase())) return "profile";
  if (/\b(?:my usual|usual order|same as last time|what do i usually order|what do i normally order|my regular order|my favourite meal|my favorite meal|what i had last time|same meal again|order that again|repeat my order|(?:my|your) usual from|usual from)\b/.test(text)) return "usual";
  if (/^(?:cancel|track|reorder|add|place|repeat|order again|order my|order the)\b/.test(text)) return;
  if (/\b(?:chat|conversation|message) history\b|\bwhat did i (?:ask|say|tell you) (?:earlier|before|last time)\b/.test(text)) return "chat";
  if (/^(?:what|which) (?:are|is) (?:all )?(?:the )?i (?:have|had) place(?:d)?$/.test(text))
    return previous==="orders" ? "orders" : "clarify";
  if (/^(?:what did i have last time|what was my last meal|what was the last thing i ordered|my last meal)$/.test(text)) return "orders";
  if (/^order$/.test(text)) return;
  if (/\b(?:orders|order history|my (?:last|previous|latest|recent|active|cancelled|delivered) order|my order status|where(?:'s| is) my order|what (?:did|have|had) i order(?:ed)?|i (?:have |had )?ordered|previously ordered|previous purchases|(?:my|previous) history|order i (?:have |had )?place(?:d)?|order(?:s)? (?:i |we )?(?:placed|place|ordered)|what (?:did|have) i (?:eat|eaten|buy|bought|have) (?:before|last time|previously))\b/.test(text)
    || /^(?:show |view |list |check )?(?:my )?(?:previous |recent |last |all )?orders?$/.test(text)
    || /\b(?:what|which|show|list|check|view|tell)\b.*\b(?:order|orders)\b.*\b(?:previously|before|earlier|placed|history|last time)\b/.test(text))
    return "orders";
}

export function preferenceStatement(text:string):SpicePreference|undefined {
  const match=/^(?:i (?:really )?(?:like|love|prefer)|my preference is|remember (?:that )?i (?:like|prefer|love)) (?:it |my |the )?(?:food |dishes |meals )?(?:to be )?(very spicy|extra spicy|spicy|hot|mild|less spicy|not too spicy)(?: (?:food|dishes|meals|please))?[.!]*$/i.exec(text.trim());
  if (match) return /mild|less|not too/i.test(match[1]) ? "mild" : "spicy";
}

export function profileReply(profile:Profile,spice?:SpicePreference) {
  const name = profile.name?.split(/\s+/)[0];
  const allergies = profile.allergens.length ? "You avoid "+profile.allergens.join(", ").replaceAll("_"," ")+".":"You have no saved allergies.";
  return `${name ? name+", you":"You"} order in ${profile.city} with a ₹${profile.budget} budget. Your diet is ${profile.diet==="veg"?"vegetarian":profile.diet==="nonveg"?"non-vegetarian":profile.diet}. ${allergies}`+
    (spice ? ` You’ve told me you prefer ${spice} food.` : "");
}
