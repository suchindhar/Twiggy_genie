import type { TwiggyService } from "../domain/service.js";
import type { Dish, Profile } from "../domain/types.js";
import { baseDishName, DELIVERY_FEE, etaMinutes, judgeDish } from "../domain/rules.js";
import { dietAsked, filters, groundedQueries, normalisePreferences, varietyRequest, type Filters } from "./discovery.js";
import { infoQuestion } from "./localPlanner.js";
import { customerIntent, mealName, profileReply, type SpicePreference } from "./customer.js";

type Cart = Awaited<ReturnType<TwiggyService["viewCart"]>>;
type Orders = Awaited<ReturnType<TwiggyService["listOrders"]>>;
type Menu = Awaited<ReturnType<TwiggyService["getMenu"]>>;
type Card = { name:string; matches:Menu["dishes"] };
interface Context {
  service: TwiggyService;
  profile: Profile;
  active?: Filters;
  menu?: Menu;
  cards?: Card[];
  shown: string[];
  lastDish?: string;
  spice?: SpicePreference;
  history: {role:string;text:string}[];
  spell: (text:string)=>string;
  cart: ()=>Promise<Cart>;
  orders: ()=>Promise<Orders>;
  explain: (question:string)=>Promise<string | undefined>;
}

const money = (amount:number) => "₹" + amount.toLocaleString("en-IN");
const describeDiet = {veg:"vegetarian", nonveg:"non-vegetarian", jain:"Jain", eggetarian:"eggetarian"};
const countPattern = /\b(?:how many|number of|count(?: of)?|total number of|kitne|kitni)\b/;
const questionPattern = /^(?:what|which|how|why|where|when|who|is|are|can|do|does|did|will|would|could|should|have|has|tell|count|number|kitne|kitni)\b/;

/** Only read authenticated state. A question never selects a dish or mutates the session. */
export async function answerQuestion(raw:string, ctx:Context):Promise<string|undefined> {
  const text = normalisePreferences(raw.toLowerCase().replace(/[’]/g,"'").trim());
  const {profile, service, active} = ctx;
  const count = countPattern.test(text);
  const previous = [...ctx.history].reverse().find(m=>m.role==="user");
  const intent = customerIntent(text,previous && customerIntent(previous.text));
  const firstName = profile.name?.trim().split(/\s+/)[0];
  if (intent==="name") return profile.name ? "Your name is "+profile.name+"." : "I don’t have a name saved for this session. You can add one in Profile.";
  if (intent==="profile") {
    const last = (await ctx.orders()).find(o=>o.status!=="CANCELLED");
    return profileReply(profile,ctx.spice) + (last ? " Your last meal was "+mealName(last)+" from "+last.restaurant_name+"." : "");
  }
  if (intent==="greeting") return `Hi${firstName?", "+firstName:""}! ${ctx.lastDish?"Would you like to continue with "+ctx.lastDish+" or try something else?":"What would you like to eat today?"}`;
  if (intent==="clarify") return "Do you mean the orders you’ve placed or the items in your cart?";
  if (intent==="chat") {
    const recent=ctx.history.filter(m=>m.role==="user").slice(-5);
    return recent.length ? "Your recent messages:\n"+recent.map(m=>"• "+m.text).join("\n") : "This is your first message in this chat.";
  }
  if (intent==="usual") return;
  const question = questionPattern.test(text) || text.endsWith("?") || /^explain\b/.test(text) ||
    /^(?:show|list|view|display|check)\b.*\b(?:orders|order history|previous order|last order)\b/.test(text);
  if (!question && !count && intent!=="orders") return;
  // Route catalogue browsing before general food explanations.
  if (!count && intent!=="orders" && (infoQuestion(text,ctx.lastDish) || varietyRequest.test(text))) return;
  const cities = [...service.store.cityCentre.keys()];
  const city = cities.find(c=>new RegExp("\\b"+c+"\\b","i").test(text)) ??
    (/\bbangalore\b/.test(text) ? "Bengaluru" : profile.city);
  const allCities = /\b(?:all|every|across|six|6) (?:the )?(?:cities|city)\b/.test(text);
  if (/\b(?:cities|locations|areas)\b/.test(text) && !/\b(?:dishes?|food|restaurants?|kitchens?)\b/.test(text))
    return `Twiggy serves ${cities.length} cities: ${cities.join(", ")}. Your delivery city is ${profile.city}.`;
  if (/\b(?:my|i|saved|current|profile|default)\b/.test(text) && !/\b(?:dishes|options|food|items|restaurants|cart|order|under|within)\b/.test(text)) {
    if (/\b(?:budget|spending limit|how much (?:can|do) i (?:spend|have left))\b/.test(text)) {
      const cap = active?.cap ?? profile.budget;
      const cart = await ctx.cart();
      const balance = cap-cart.total;
      return `Your saved budget is ${money(profile.budget)}.${cap!==profile.budget ? " This search is limited to "+money(cap)+"." : ""} Your cart totals ${money(cart.total)}. ${balance<0 ? "You’re "+money(-balance)+" over budget." : "You have "+money(balance)+" left."}`;
    }
    if (/\b(?:allergies|allergens|allergic)\b/.test(text) && !/\b(?:in|for|like|from|with|contains?)\b/.test(text))
      return profile.allergens.length ? `Your saved allergies are ${profile.allergens.join(", ").replaceAll("_"," ")}.` : "You have no saved allergies. You can add them in Profile.";
    if (/\b(?:diet|preferences|profile)\b/.test(text))
      return `Your profile is set to ${describeDiet[profile.diet]} in ${profile.city}, with a ${money(profile.budget)} budget. ${profile.allergens.length ? "Avoiding "+profile.allergens.join(", ").replaceAll("_"," ")+".":"No saved allergies."}`;
    if (/\b(?:city|address|location)\b/.test(text)) return `Your delivery city is ${profile.city}. Your saved address is ${profile.address.line}.`;
  }
  if (!count && /\b(?:my|the|in|on|our) (?:cart|basket|bag)\b/.test(text) && !/\b(?:add|remove|change|empty|clear|update)\b/.test(text)) {
    const cart = await ctx.cart();
    if (!cart.items.length) return "Your cart is empty.";
    const qty = cart.items.reduce((n,i)=>n+i.quantity,0);
    return `Your cart has ${qty} portion${qty===1?"":"s"} from ${cart.restaurant?.name}: ${cart.items.map(i=>i.quantity+" × "+i.name).join(", ")}. The total is ${money(cart.total)}, including ${money(cart.delivery_fee)} delivery.`;
  }
  if (intent==="orders") {
    const orders = await ctx.orders();
    const relevant = orders.filter(o=>/\bcancelled\b/.test(text) ? o.status==="CANCELLED" :
      /\b(?:completed|delivered)\b/.test(text) ? o.status==="DELIVERED" :
      /\bactive\b/.test(text) ? !["DELIVERED","CANCELLED"].includes(o.status) : true);
    if (!relevant.length) return "You have no orders matching that description.";
    const last = relevant[0];
    const shown = /\b(?:last|latest|most recent|my order status|where(?:'s| is) my order)\b/.test(text) ? [last] : relevant.slice(0,10);
    const lines = shown.map((o,index)=>{
      const date=new Date(o.placed_at).toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric",timeZone:"Asia/Kolkata"});
      const items=mealName(o);
      const status=o.status.toLowerCase().replaceAll("_"," ");
      return `${index+1}. ${date} · ${o.restaurant_name} · ${items} · ${money(o.total)} · ${status}`;
    });
    const summary = `${firstName?firstName+", you":"You"} have ${relevant.length} matching order${relevant.length===1?"":"s"}.`;
    if (count) return summary;
    return [summary,...lines,...(shown.length<relevant.length ? ["Open My Orders to see your full history."] : [])].join("\n");
  }
  if (/\b(?:how (?:do|can) i|where (?:do|can) i)\b/.test(text)) {
    if (/\b(?:change|update|set|edit|save|remove|add)\b/.test(text) && /\b(?:budget|diet|allerg\w*|address|city|preference\w*)\b/.test(text))
      return "Open Profile to edit your dining preferences or address. You can also tell me the change here and review it before saving.";
    if (/\b(?:order|checkout|pay)\b/.test(text)) return "Choose a dish, add it to your cart and review the total. Confirm only when you’re ready. Orders above ₹2,000 require a second confirmation.";
    if (/\b(?:cancel|track)\b/.test(text)) return "Open My Orders and select the order. You can cancel while its status is Placed or Accepted.";
  }
  if (/\b(?:what can you do|how do you work|what do you do|help me use|who are you)\b/.test(text))
    return "I’m Genie. I can find dishes, compare prices and delivery times, check your saved restrictions, manage your cart and track your orders. Try asking how many dishes fit your budget.";

  const compare = /\b(?:cheapest|lowest price|most expensive|fastest|quickest|highest rated|best rated|spiciest|mildest)\b/.test(text);
  const eligibility = /\b(?:can|may|should) i (?:eat|have)\b|\b(?:is|are) .+ (?:safe for me|allowed for me|within my budget)\b/.test(text);
  const detail = eligibility || /\b(?:price|cost|how much|rating|spice level|allergens?|allergies|contains?|delivery time|how long|eta)\b/.test(text);
  if (count && /^(?:how many|count|kitne|kitni)[?.!]*$/.test(text) && !ctx.cards?.length)
    return "Would you like me to count dishes, restaurants or items in your cart?";
  if (!count && !compare && !detail) {
    if (/^(?:what (?:is|are) |why (?:is|are|do|does) |how (?:is|are|do you make) |explain |tell me about |what does .+ mean)/.test(text)
      && !/\b(?:available|open|near|here|options|restaurants?|kitchens?|order|cart|profile|budget|allerg\w*|safe|diet|my|me|you have|dishes|food|menu|today|now|show|list|find)\b/.test(text)) {
      const info = await ctx.explain(raw);
      return info ?? "I can help with Twiggy’s menu and orders. Which dish or restaurant would you like to check?";
    }
    return;
  }
  const diet = dietAsked(text);
  const egg = /\beggs?\b/.test(text) && !/\b(?:without|no|avoid) eggs?\b/.test(text) && !/\begg[- ]free\b/.test(text);
  const typeLabel = diet==="nonveg" ? "non-vegetarian " : diet==="veg" ? "vegetarian " : diet==="jain" ? "Jain-friendly " : diet==="eggetarian" ? "eggetarian " : egg ? "egg " : "";
  const f = filters(text,profile,{action:"search"},active?.cap);
  if (active) f.allergens = [...new Set([...active.allergens,...f.allergens])];
  const fits = (d:Dish) => judgeDish(f,d).allowed && (!f.nonVegOnly || d.veg_type==="nonveg") &&
    (!egg || d.veg_type==="egg") && (!f.containsDairy || d.allergens.includes("dairy")) && d.price*f.portions+DELIVERY_FEE<=f.cap;
  const inCart = /\b(?:cart|basket|bag)\b/.test(text);
  const mine = /\b(?:i have|do i have|have i got|my dishes)\b/.test(text);
  let cartCount = "";
  if (inCart || (mine && count && !/\b(?:under|within|available|budget|open|today|right now)\b/.test(text))) {
    const cart = await ctx.cart();
    const qty = cart.items.filter(i=>{
      const d=service.store.dishes.get(i.dish_id);
      return d && (!diet || (diet==="jain" ? d.jain_friendly : d.veg_type===diet)) && (!egg || d.veg_type==="egg");
    }).reduce((sum,i)=>sum+i.quantity,0);
    cartCount = `You have ${qty} ${typeLabel}portion${qty===1?"":"s"} in your cart.`;
    if (inCart) return cartCount;
  }
  const kitchen = [...service.store.restaurants.values()].find(r=>r.city===city && text.includes(r.name.toLowerCase()));
  const results = /\b(?:these|those|results|shown|listed here|this list|last search|you found|you showed|of them|of these)\b/.test(text) ||
    /^(?:how many|count)[?.!]*$/.test(text) || (compare && !kitchen && !!ctx.cards?.length && !/\b(?:in|across|near|city|all)\b/.test(text));
  const menu = /\b(?:this|the|that|current) (?:menu|restaurant|kitchen)\b/.test(text);
  if (menu && !ctx.menu && !kitchen) return "Which restaurant’s menu would you like me to check?";
  if (results && !ctx.cards?.length) return "Which dish or cuisine should I search for first?";
  const cleaned = text.replace(countPattern," ")
    .replace(/\b(?:can|may|should) i (?:eat|have)\b|\b(?:safe|allowed) for me\b|\b(?:how much|what) (?:is )?the (?:cost|price) of\b/g," ")
    .replace(/\b(?:under|within|on) (?:my|the) budget\b|\b(?:all|every|across|six|6) (?:the )?(?:cities|city)\b/g," ")
    .replace(/\b(?:how much|what(?:'s| is| are)?|which|do|does|can|could|are|is|have|has|there|you|i|we|us|these|those|of them|them|shown|listed|here|results|this|that|list|menu|available|open|right now|today|on|offer|sell|serve|cost|price|rating|spice level|allergens?|allergies|contains?|delivery time|how long|eta|take|reach|arrive|would|will|me|to|buy|food|total|options?|items?|dishes|dish|restaurants?|kitchens?|in|for|the|all|any|orderable|spiciest|mildest|different|types?|kinds?|varieties|found|showed|last search|of|my|there|currently|stock)\b/g," ");
  let query = kitchen ? "" : ctx.spell(groundedQueries(cleaned,undefined,city)[0]);
  if (query==="egg" && egg) query="";
  if (detail && !query && ctx.lastDish && !results && !menu) query=ctx.lastDish;
  if (query==="it" || query==="one") query=ctx.lastDish ?? "";
  const restaurantId = kitchen?.id ?? (menu ? ctx.menu?.restaurant_id : undefined);
  const location = kitchen?.name ?? (menu ? ctx.menu?.name : undefined);
  const scope = results ? "in your results" : location ? "at "+location : allCities ? "across all six cities" : "in "+city;
  const shown = new Set(results ? ctx.shown : menu ? ctx.menu?.dishes.filter(d=>d.allowed).map(d=>d.dish_id) : []);
  const locations = allCities && !results && !location ? cities : [city];
  const items = locations.flatMap(place=>{
    const address = place===profile.city ? profile.address : {...service.store.cityCentre.get(place)!,line:place+" city centre"};
    return [...service.catalogueMatches({...profile,address},{city:place, query, min_spice:f.spice,max_spice:f.maxSpice,
      max_eta_minutes:f.minutes,max_price:(f.cap-DELIVERY_FEE)/f.portions})]
    .filter(({restaurant})=>!restaurantId || restaurant.id===restaurantId)
    .flatMap(({restaurant,dishes})=>dishes.filter(d=>fits(d) && (!(results || menu && !kitchen) || shown.has(d.id)))
      .map(d=>({dish:d,restaurant,eta:etaMinutes(d.prep_minutes,restaurant,address)})));
  });
  const kitchens = new Set(items.map(i=>i.restaurant.id)).size;
  const noun = typeLabel+(query || "dish");
  if (count) {
    if (varietyRequest.test(text) || /\bdifferent names\b/.test(text)) {
      const names = [...new Set(items.map(i=>baseDishName(i.dish.name)))];
      if (names.length) return `I found ${names.length} ${noun} variet${names.length===1?"y":"ies"} ${scope} that fit your preferences: ${names.join(", ")}.`;
      if (query && !results && !menu && !kitchen && !allCities) {
        const listed = cities.filter(place=>[...service.catalogueMatches(profile,{city:place, query, include_closed:true})]
          .some(({dishes})=>dishes.some(fits)));
        if (listed.length && !listed.includes(city))
          return `There are no ${noun} varieties listed in ${city} that fit your preferences. Twiggy lists them in ${listed.join(", ")}.`;
      }
      return `No ${noun} varieties match your preferences ${scope} right now.`;
    }
    if (/\b(?:restaurants?|kitchens?|places?|outlets?)\b/.test(text))
      return `${kitchens} open kitchen${kitchens===1?"":"s"} ${scope} have ${noun} options that fit your preferences and ${money(f.cap)} budget.`;
    const extra = cartCount ? " "+cartCount : "";
    if (!items.length && f.nonVegOnly && profile.diet!=="nonveg")
      return `You have 0 non-vegetarian options because your profile is set to ${describeDiet[profile.diet]}.${extra}`;
    const intro = allCities || city!==profile.city ? "I found" : "You can order";
    return `${intro} ${items.length} ${noun} option${items.length===1?"":"s"} ${scope} right now, from ${kitchens} open kitchen${kitchens===1?"":"s"}, within your ${money(f.cap)} budget.${extra}`;
  }
  if (!query && !results && !menu && !compare) return "Which dish would you like me to check?";
  if (!items.length) return `I couldn’t find an eligible ${noun} ${scope} right now. What else would you like me to check?`;
  const metric = (i:typeof items[number])=>/\b(?:fastest|quickest|how long|eta|delivery time)\b/.test(text) ? i.eta :
    /\b(?:best rated|highest rated|rating)\b/.test(text) ? -i.dish.rating :
    /\bspiciest\b/.test(text) ? -i.dish.spice_level : /\bmildest\b/.test(text) ? i.dish.spice_level :
    /\bmost expensive\b/.test(text) ? -i.dish.price : i.dish.price;
  const best = items.sort((a,b)=>metric(a)-metric(b))[0];
  const {dish, restaurant, eta} = best;
  const allergens = dish.allergens.length ? "Listed allergens: "+dish.allergens.join(", ").replaceAll("_"," ")+".":"No allergens are listed for this item.";
  const intro = eligibility ? "This option matches your saved restrictions and budget. " : "";
  return `${intro}${dish.name} at ${restaurant.name} is ${money(dish.price)} per portion, about ${eta} minutes away, rated ${dish.rating}/5 and spice level ${dish.spice_level}/5. ${allergens}`;
}
