import { renderScreen } from "./screens.js";
const el = id => document.getElementById(id);
const money = n => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(n);
const diet = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-vegetarian" };
function node(parent, tag, text, cls) {
  const child = document.createElement(tag);
  if (text !== undefined) child.textContent = text;
  if (cls) child.className = cls;
  parent.append(child);
  return child;
}
let current, pending = false, activeCategory = "all", activeMenuFilter = "allowed", menuKey = null;
let view = "home";
let expanded = false;
let homeRequest, homeFilter = "all", homeLoad = 0;
const citySelector = el("home-location").querySelector("select");
for (const option of el("setup").elements.city.options) citySelector.append(option.cloneNode(true));
citySelector.onchange = () => {
  el("setup").elements.city.value = citySelector.value;
  loadHome();
};
function startSearch(text, chat = false, menu = false) {
  if (pending) return;
  homeRequest = {text, chat, menu, filter:homeFilter};
  if (!current) {
    showView("login");
    notify("Log in to continue, create an account, or choose Continue as guest.");
  } else continueSearch();
}
async function continueSearch() {
  const request = homeRequest;
  homeRequest = undefined;
  showView("genie");
  if (request?.chat && !request.text) {
    el("message").focus();
    return;
  }
  const ok = request?.chat ? await send("turn", {text:request.text}) :
    await act("search", {query:request?.text || "", filter:request?.filter});
  if (ok && request?.menu && current.restaurants?.length) await act("menu", {index:1});
}
el("home-search").onsubmit = e => {
  e.preventDefault();
  startSearch(e.target.elements.query.value.trim(), e.submitter?.value === "chat");
};
el("home-chat").onclick = () => startSearch("", true);
for (const b of document.querySelectorAll("[data-query]")) b.onclick = () => startSearch(b.dataset.query);
for (const [label,query,photo] of [
  ["Biryani","Biryani","biryani"],["Masala Dosa","Masala Dosa","dosa"],["Paneer","Paneer","specific/paneer-butter-masala"],
  ["Thali","Veg Thali","specific/veg-thali"],["Chaat","Chaat","chaat"],["Noodles","Noodles","specific/veg-noodles"],
  ["Paratha","Aloo Paratha","specific/aloo-paratha"],["Desserts","Desserts","dessert"]
]) {
  const b = button(el("home-categories"),label,()=>startSearch(query));
  const img = new Image();
  img.src = "/img/dishes/" + photo + ".jpg";
  img.alt = "";
  b.prepend(img);
}
for (const [key,label] of [["all","All kitchens"],["veg","Vegetarian options"],["fast","Within 25 min"],["rated","Rated 4.7+"],["two","₹600 for two"]]) {
  const b = button(el("home-filters"),label,()=>{homeFilter=key;loadHome()},"pill");
  b.dataset.filter = key;
}
async function loadHome() {
  const request = ++homeLoad;
  const city = current?.profile.city ?? citySelector.value;
  const vegetarian = current && ["veg","jain"].includes(current.profile.diet) || homeFilter === "veg";
  const hero = document.querySelector(".home-photo img");
  hero.src = vegetarian ? "/img/dishes/specific/vegetable-biryani.jpg" : "/img/cuisines/biryani.jpg";
  hero.alt = vegetarian ? "Vegetable biryani" : "Chicken biryani";
  document.querySelector("#home-categories button img").src = vegetarian ? hero.src : "/img/dishes/biryani.jpg";
  el("home-location").hidden = Boolean(current);
  el("home-city").textContent = "Kitchens in " + city + (current ? " · " + diet[current.profile.diet] : "");
  el("kitchen-heading").textContent = "Top kitchens in " + city;
  for (const b of el("home-filters").children) b.setAttribute("aria-pressed",String(b.dataset.filter===homeFilter));
  const grid = el("home-kitchens");
  grid.replaceChildren();
  try {
    const res = await fetch("/api/genie/catalogue?" + new URLSearchParams({city,filter:homeFilter}));
    if (request !== homeLoad) return;
    if (!res.ok) throw Error();
    const {restaurants} = await res.json();
    if (request !== homeLoad) return;
    for (const r of restaurants.slice(0,6)) {
      const b = button(grid,"",()=>startSearch(r.name,false,true),"kitchen");
      const d = r.top_matches[0];
      const visual = node(b,"div",undefined,"kitchen-photo");
      visual.append(dishPhoto(d.name));
      if (r.vegetarian) node(visual,"span","Pure veg","diet-tag");
      const info = node(b,"div",undefined,"kitchen-info");
      const head = node(info,"div",undefined,"screen-row");
      node(head,"strong",r.name);
      node(head,"span","★ "+r.rating,"diet-tag");
      node(info,"p",d.eta_minutes+" min · "+money(d.price));
      node(info,"p",r.cuisine+" · "+d.name);
    }
    if (!restaurants.length) node(grid,"p","No open kitchens match these filters. Try another filter or city.","empty-state");
  } catch {
    if (request === homeLoad) node(grid,"p","Couldn’t load the kitchens. Try again.","empty-state");
  }
}
let tracking;
function watchOrder() {
  tracking?.close();
  const order = current?.order;
  if (!order || !["detail","genie"].includes(view) || ["CANCELLED","DELIVERED"].includes(order.status)) return;
  const stream = new EventSource("/api/genie/tracking?order_id=" + encodeURIComponent(order.order_id));
  tracking = stream;
  stream.onmessage = event => {
    const update = JSON.parse(event.data);
    if (stream !== tracking || current?.order?.order_id !== update.order_id) return;
    if (["CANCELLED","DELIVERED"].includes(update.status)) stream.close();
    if (update.status === current.order.status) return;
    current.order = update;
    if (view === "detail") renderScreen(view, current, { node, button, money, diet, totals, send, showView, notify, dishPhoto });
    else render(current);
  };
}

function showView(next, state = current) {
  if (state) current = state;
  if (!current && !["home","login","signup","guest"].includes(next)) next = "home";
  if (current && (next === "guest" || current.email && ["login","signup"].includes(next))) next = "genie";
  if (next === "detail" && !current?.order) next = "orders";
  if (next === "review" && !current?.preview) next = "genie";
  view = next;
  if (location.hash !== "#" + view) history.pushState(null, "", "#" + view);
  document.body.dataset.view = view;
  const auth = ["login", "signup"].includes(view);
  const screen = auth || ["profile","orders","detail","review"].includes(view);
  el("home").hidden = view !== "home";
  el("screen").hidden = !screen;
  if (!screen) el("screen").replaceChildren();
  document.querySelector(".layout").hidden = screen || view === "home";
  document.querySelector(".home-nav").hidden = view !== "home" || Boolean(current);
  document.querySelector(".main-nav").hidden = auth || !current;
  document.querySelector(".location-pill").hidden = auth || !current;
  el("guest-link").hidden = !auth;
  el("notice").hidden = true;
  for (const link of document.querySelectorAll(".main-nav a")) {
    const active = link.hash === "#" + (view === "detail" ? "orders" : view) || (view === "review" && link.matches(".cart-pill"));
    link.classList.toggle("is-active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (current) render(current);
  if (view === "home") { homeRequest = undefined; loadHome(); }
  if (screen) renderScreen(view, current, { node, button, money, diet, totals, send, showView, notify, dishPhoto });
  watchOrder();
}
window.addEventListener("popstate", () => showView(location.hash.slice(1) || "home"));
for (const link of document.querySelectorAll(".home-nav a, #home a, #setup a")) {
  link.onclick = event => {
    event.preventDefault();
    if (!pending) showView(link.hash.slice(1));
  };
}
function notify(text) {
  el("notice").textContent = text;
  el("notice").hidden = !text;
  if (text) el("notice").scrollIntoView({block:"nearest"});
}
el("guest-link").onclick = () => {
  showView(current ? "genie" : "guest");
};
document.querySelector(".cart-pill").onclick = event => {
  event.preventDefault();
  if (pending) return;
  if (current?.preview) showView("review");
  else if (current?.cart?.items.length) act("preview");
  else {
    showView(current ? "genie" : "discover");
    el("basket-panel").scrollIntoView({block:"start"});
  }
};
for (const link of document.querySelectorAll(".main-nav a:not(.cart-pill)")) {
  link.onclick = event => {
    event.preventDefault();
    if (pending) return;
    const next = link.hash.slice(1);
    showView(next);
    if (next === "menu" && !current?.menu) {
      el("status").textContent = "Choose a restaurant to see its menu.";
      el("options").scrollIntoView({ block: "start" });
    } else window.scrollTo({ top: 0 });
  };
}
function applyVariant(img, seed) {
  let h = 0;
  for (const ch of String(seed ?? "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  img.style.objectPosition = (20 + (h % 60)) + "% " + (20 + ((h >> 4) % 60)) + "%";
  img.style.filter = "saturate(" + (0.96 + (h % 10) / 100) + ") brightness(" + (0.97 + (h % 7) / 100) + ")";
}
function imgCaption(parent, text = "Illustrative cuisine photo") {
  return node(parent, "span", text, "img-caption");
}
// Specific-dish photos (web/img/dishes/specific/<slug>.jpg), keyed by the
// dataset dish name with size/variant suffixes stripped. Aliases map the few
// dataset names whose photo was generated under a common variant name.
const DISH_IMAGE_ALIASES = {
  "chocolate brownie": "brownie",
  "paneer tikka": "paneer-tikka",
  "veg manchurian": "vegetable-manchurian",
  "vegetable manchurian": "vegetable-manchurian",
  "rogan josh": "mutton-rogan-josh",
  "mutton rogan josh": "mutton-rogan-josh",
  "veg biryani": "vegetable-biryani",
  "vegetable biryani": "vegetable-biryani",
  "veg hakka noodles": "veg-noodles",
  "veg noodles": "veg-noodles",
};
// Image fallback chain helper: tries each URL in order; onStage(stage,total)
// fires on every advance (stage === total means all failed and img is removed).
function specificDishSlug(name) {
  const base = String(name ?? "").toLowerCase().replace(/(\s*\([^)]*\))+\s*$/, "").trim().replace(/\s+/g, " ");
  const key = DISH_IMAGE_ALIASES[base] ?? base;
  return key.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
// Row-major tiles in the generated 4 × 4 illustration sheet.
const atlas = [
  "mysore-masala-dosa","idli-sambar","kung-pao-chicken","egg-fried-rice",
  "egg-biryani","veg-dum-biryani","bhel-puri","chicken-kathi-roll",
  "sprouts-chaat","paneer-tikka-salad","quinoa-salad","butter-chicken",
  "kadai-paneer","crab-masala","masala-dosa","hyderabadi-chicken-biryani",
];
function dishPhoto(name) {
  const slug = specificDishSlug(name);
  const tile = atlas.indexOf(slug);
  if (tile >= 0) {
    const frame = document.createElement("div");
    frame.className = "dish-tile";
    frame.style.setProperty("--x", (tile % 4) * 100 / 3 + "%");
    frame.style.setProperty("--y", Math.floor(tile / 4) * 100 / 3 + "%");
    return frame;
  }
  const img = new Image();
  img.alt = "";
  img.loading = "lazy";
  img.onerror = () => img.remove();
  img.src = "/img/dishes/specific/" + slug + ".jpg";
  return img;
}
function button(parent, label, fn, cls) {
  const b = node(parent, "button", label, cls);
  b.type = "button";
  b.onclick = fn;
  return b;
}
const act = (action, extra = {}) => send("action", { action, ...extra });
const slug = s => "veg-" + String(s ?? "default").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");

function totals(parent, cart, label = "Estimated total") {
  const box = node(parent, "div", undefined, "totals");
  const row = (label, value, cls = "") => {
    const r = node(box, "div", undefined, "row " + cls);
    node(r, "span", label);
    node(r, "span", value, "mono tabular");
  };
  row("Subtotal", money(cart.subtotal));
  row("Delivery fee", money(cart.delivery_fee));
  row(label, money(cart.total), "total");
}

function cart(parent, c) {
  if (!c?.items.length) { node(parent, "p", "Your cart is empty.", "basket-empty"); return; }
  node(parent, "p", c.restaurant.name, "basket-name");
  if (c.eta_minutes) node(parent, "p", "Estimated delivery · " + c.eta_minutes + " min", "basket-sub");
  for (const i of c.items) {
    const line = node(parent, "div", undefined, "basket-item");
    const left = node(line, "div");
    left.style.display = "flex"; left.style.gap = "8px"; left.style.alignItems = "flex-start";
    node(left, "span", i.quantity + "×", "qty");
    const mid = node(left, "div");
    node(mid, "div", i.name, "nm");
    node(mid, "div", money(i.unit_price) + " each", "");
    node(line, "span", money(i.line_total), "basket-line tabular");
  }
  totals(parent, c);
}

function restaurantCard(grid, r, i) {
  const card = node(grid, "div", undefined, "card restaurant-card");
  card.dataset.cuisine = r.cuisine ?? "";
  if (activeCategory !== "all" && r.cuisine !== activeCategory) card.hidden = true;

  const visual = node(card, "div", undefined, "card-visual " + slug(r.cuisine));
  // Card photo = the restaurant's actual top dish (from its own menu), so the
  // image always represents something this kitchen serves. Dataset names are
  // independent of cuisine, so a cuisine photo can contradict the name; a
  // named-dish photo cannot contradict the menu. Caption says which dish.
  const topDish = r.top_matches[0].name;
  const img = dishPhoto(topDish);
  if (img instanceof HTMLImageElement) img.onload = () => applyVariant(img, r.restaurant_id);
  imgCaption(visual, topDish + " · illustrative");
  visual.append(img);
  node(visual, "span", (r.name || "?").trim().charAt(0).toUpperCase() || "T", "initial");
  node(visual, "span", r.cuisine ?? "", "cuisine-tag");

  const body = node(card, "div", undefined, "card-body");
  const titleRow = node(body, "div", undefined, "card-title-row");
  node(titleRow, "span", r.name, "card-title");
  const rating = node(titleRow, "span", undefined, "rating tabular");
  const star = node(rating, "span", "★ ", "star"); star.setAttribute("aria-hidden", "true");
  rating.append(document.createTextNode(String(r.rating ?? "")));
  node(body, "p", r.cuisine + (r.open === false ? " · Closed" : ""), "card-sub");
  if (r.description) node(body, "p", r.description, "desc");
  const meta = node(body, "div", undefined, "card-meta tabular");
  node(meta, "span", r.eta_minutes ? r.eta_minutes + " min" : (r.city ?? "—"));
  node(meta, "span", "From " + money(r.min_price ?? 0));
  button(body, "View menu", () => act("menu", { index: i + 1 }));
}

function dishRow(list, d, i, cartQty, cuisine) {
  const row = node(list, "article", undefined, "dish-row");
  row.dataset.veg = d.veg_type === "veg" ? "1" : "";
  row.dataset.jain = d.jain_friendly ? "1" : "";
  row.dataset.allowed = d.allowed ? "1" : "";

  const visual = node(row, "div", undefined, "dish-thumb " + slug(cuisine));
  const thumb = dishPhoto(d.name);
  thumb.onload = () => applyVariant(thumb, d.dish_id);
  visual.append(thumb);
  node(visual, "span", (d.name || "?").trim().charAt(0).toUpperCase(), "initial");

  const body = node(row, "div", undefined, "dish-body");
  node(body, "h3", d.name, "dish-name");
  const badgeRow = node(body, "div", undefined, "badge-row");
  const vegLabel = { veg: "Vegetarian", egg: "Eggetarian", nonveg: "Non-vegetarian" }[d.veg_type] ?? d.veg_type;
  node(badgeRow, "span", vegLabel, "dish-badge " + (d.veg_type === "veg" ? "veg" : "nonveg"));
  if (d.jain_friendly) node(badgeRow, "span", "Jain-friendly", "dish-badge jain");
  if (d.spice_level) node(badgeRow, "span", "Spice " + d.spice_level + "/5", "dish-badge");
  node(body, "p", "Allergens: " + (d.allergens.join(", ") || "none listed") + " · Prep ~" + d.prep_minutes + " min · ★ " + d.rating, "card-sub");
  if (!d.allowed) node(body, "p", d.blocked_reasons.join(" "), "blocked");

  const foot = node(row, "div", undefined, "dish-foot");
  node(foot, "span", money(d.price), "dish-price tabular");
  if (d.allowed) {
    if (cartQty > 0) node(foot, "span", cartQty + " in cart", "in-cart-pill");
    button(foot, cartQty > 0 ? "+ Add one more" : "+ Add", () => act("add", { index: i + 1 }), "add-btn");
  }
}

function applyMenuFilter(filter) {
  activeMenuFilter = filter;
  document.querySelectorAll(".menu-tab").forEach(tab => {
    const active = tab.dataset.filter === filter;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-pressed", active ? "true" : "false");
  });
  document.querySelectorAll(".dish-row").forEach(row => {
    row.hidden = !(
      (filter === "veg" && row.dataset.veg) ||
      (filter === "jain" && row.dataset.jain) ||
      (filter === "allowed" && row.dataset.allowed));
  });
}

function recommendations(options, s) {
  const panel = node(options, "section", undefined, "recommendations");
  const lead = node(panel, "div", undefined, "genie-lead");
  node(lead, "span", "✧", "genie-mark");
  const copy = node(lead, "div");
  node(copy, "strong", "Genie");
  node(copy, "p", "Here are dishes that match your preferences. Select a restaurant name to see its full menu.");
  const grid = node(panel, "div", undefined, "cards");
  s.restaurants.forEach((r, i) => {
    const d = r.top_matches[0];
    if (!d?.allowed) return;
    const card = node(grid, "article", undefined, "card suggestion");
    card.hidden = !expanded && i >= 2;
    const visual = node(card, "div", undefined, "card-visual");
    visual.append(dishPhoto(d.name));
    const body = node(card, "div", undefined, "card-body");
    const restaurant = button(body, r.name + " · " + d.eta_minutes + " min", () => act("menu", { index: i + 1 }), "restaurant-link");
    restaurant.title = "View menu";
    node(body, "h3", d.name, "card-title");
    node(body, "p", r.cuisine + " · Spice " + d.spice_level + "/5 · ★ " + d.rating, "desc");
    const badges = node(body, "div", undefined, "badge-row");
    node(badges, "span", d.jain_friendly ? "Jain-friendly" : d.veg_type === "egg" ? "Contains egg" : diet[d.veg_type], d.veg_type === "veg" ? "diet-tag" : "allergy-tag");
    node(badges, "span", d.allergens.length ? "Contains " + d.allergens.join(", ").replaceAll("_", " ") : "No allergens listed", "allergy-tag");
    const foot = node(card, "div", undefined, "suggestion-foot");
    node(foot, "span", (s.portions > 1 ? s.portions + " × " : "") + money(d.price), "dish-price");
    const count = s.cart?.items.find(item => item.dish_id === d.dish_id)?.quantity;
    const add = button(foot, count ? count + " in cart · Add more" : "+ Add to cart", () => act("add_recommendation", { dish_id: d.dish_id }));
    if (s.cart?.restaurant && s.cart.restaurant.restaurant_id !== r.restaurant_id) {
      add.disabled = true;
      add.dataset.unavailable = "true";
      add.title = "Your cart can contain dishes from one restaurant.";
    }
  });
  if (grid.children.length > 2) {
    const toggle = button(panel, expanded ? "Show fewer dishes" : "Show more dishes", () => {
      expanded = !expanded;
      [...grid.children].forEach((card, index) => { card.hidden = !expanded && index >= 2; });
      toggle.textContent = expanded ? "Show fewer dishes" : "Show more dishes";
      toggle.setAttribute("aria-expanded", String(expanded));
    }, "more-dishes");
    toggle.setAttribute("aria-expanded", String(expanded));
  }
  if (s.cart?.items.length) node(panel, "p", "You can add dishes from one restaurant per order.", "basket-sub");
}

function render(s) {
  current = s;
  document.querySelector('[href="#profile"]').hidden = false;
  document.querySelector('[href="#orders"]').hidden = false;
  el("guest-login").hidden = Boolean(s.email);
  el("setup").hidden = true;
  el("composer").hidden = false;
  el("location").textContent = s.profile.city;
  el("filters").hidden = false;
  el("filters").replaceChildren();
  node(el("filters"), "span", "Active filters");
  node(el("filters"), "span", diet[s.filters?.diet ?? s.profile.diet], "diet-tag");
  for (const a of s.filters?.allergens ?? s.profile.allergens) node(el("filters"), "span", "Avoid " + a.replaceAll("_", " "), "allergy-tag");
  node(el("filters"), "span", "Budget " + money(s.filters?.cap ?? s.profile.budget), "budget-tag");
  el("item-count").textContent = itemCountLabel(s.cart);

  const headerCart = el("header-cart-count");
  const itemCount = s.cart?.items?.reduce((n, i) => n + i.quantity, 0) ?? 0;
  headerCart.textContent = itemCount + " · " + money(s.cart?.total ?? 0);

  for (const id of ["history", "options", "basket", "tracking"]) el(id).replaceChildren();

  for (const m of s.history) {
    if (m.role === "user" && /^(search|menu|add|preview|track|cancel|cart)( #\d+)?$/.test(m.text)) continue;
    if (m.text === "Choose a restaurant to see its menu." && s.restaurants?.length) continue;
    const b = node(el("history"), "div", undefined, "bubble " + m.role);
    node(b, "small", m.role === "user" ? "You" : "Genie");
    node(b, "span", m.text);
  }

  const options = el("options");
  if (view === "genie" && s.email && !s.usual && !s.proposed) {
    const welcome = node(options, "div", undefined, "basket-actions");
    if (!s.history.length && s.profile.name) node(welcome, "span", "Welcome, " + s.profile.name.split(" ")[0]);
    button(welcome, "My usual", () => send("turn", {text:"What is my usual?"}), "btn-ghost");
  }
  if (view === "genie" && s.usual) {
    const meal = node(options, "section", undefined, "panel");
    node(meal, "h2", s.usual.restaurant_name);
    node(meal, "p", s.usual.items.map(i => i.quantity + "× " + i.name).join(" · "));
    node(meal, "p", "Previous total " + money(s.usual.total));
    button(meal, "Review this meal", () => send("order", {action:"reorder",order_id:s.usual.order_id}), "wide-btn");
  }
  if (s.proposed) {
    const p = node(options, "div", undefined, "panel");
    const head = node(p, "div", undefined, "panel-head");
    node(head, "h2", "Update preferences");
    const row = node(p, "div", undefined, "pref-row");
    for (const [k, v] of Object.entries(s.proposed))
      node(row, "p", k + ": " + (Array.isArray(v) ? v.join(", ") || "None" : v));
    button(p, "Apply and continue", () => send("preferences", {}), "wide-btn");
  }

  if (s.restaurants?.length && view === "genie" && !s.proposed) recommendations(options, s);
  if (s.restaurants?.length && view !== "genie" && !(view === "menu" && s.menu)) {
    const p = node(options, "section", undefined, "panel");
    p.setAttribute("aria-labelledby", "featured-heading");
    const head = node(p, "div", undefined, "panel-head");
    const h = node(head, "h2", "Featured kitchens"); h.id = "featured-heading";
    node(head, "span", s.restaurants.length + " kitchens", "count");
    const grid = node(p, "div", undefined, "cards");
    s.restaurants.forEach((r, i) => restaurantCard(grid, r, i));
  }

  if (s.menu && view === "menu") {
    if (menuKey !== s.menu.restaurant_id) { menuKey = s.menu.restaurant_id; activeMenuFilter = "allowed"; }
    const p = node(options, "section", undefined, "panel menu-panel");
    p.setAttribute("aria-labelledby", "menu-heading");

    // Banner hero (restaurant_menu mockup): cuisine photo, rating, name,
    // description, and only meta the menu API actually provides.
    const banner = node(p, "div", undefined, "menu-banner " + slug(s.menu.cuisine));
    const available = s.menu.dishes.filter(d => d.allowed);
    const bannerTop = [...available].sort((a,b) => b.rating-a.rating)[0];
    if (bannerTop) {
      const photo = dishPhoto(bannerTop.name);
      imgCaption(banner, bannerTop.name + " · illustrative");
      banner.append(photo);
    }
    const overlay = node(banner, "div", undefined, "banner-overlay");
    const tagRow = node(overlay, "div", undefined, "badge-row");
    node(tagRow, "span", s.menu.cuisine + (s.menu.city ? " · " + s.menu.city : ""), "cuisine-tag-static");
    const rating = node(tagRow, "span", undefined, "banner-rating tabular");
    const star = node(rating, "span", "★ ", "star"); star.setAttribute("aria-hidden", "true");
    rating.append(document.createTextNode(String(s.menu.rating ?? "")));
    const h = node(overlay, "h2", s.menu.name, "banner-title"); h.id = "menu-heading";
    if (s.menu.description) node(overlay, "p", s.menu.description, "banner-desc");
    const minEta = available.length ? Math.min(...available.map(d => d.eta_minutes ?? Infinity)) : null;
    const meta = node(overlay, "div", undefined, "meta-pills");
    node(meta, "span", (s.menu.open ? "Open now" : "Closed") + (s.menu.open_hours ? " · " + s.menu.open_hours : ""), "meta-pill");
    if (minEta !== null && Number.isFinite(minEta)) node(meta, "span", "From ~" + minEta + " min", "meta-pill");
    node(meta, "span", available.length + " dishes for you", "meta-pill");

    // Filter tabs with real counts (mockup categories don't exist in data).
    const tabs = node(p, "div", undefined, "menu-tabs");
    tabs.setAttribute("role", "group"); tabs.setAttribute("aria-label", "Filter dishes");
    const filters = [
      ["allowed", "For you (" + available.length + ")"],
      ["veg", "Vegetarian (" + available.filter(d => d.veg_type === "veg").length + ")"],
      ["jain", "Jain-friendly (" + available.filter(d => d.jain_friendly).length + ")"],
    ];
    for (const [value, label] of filters) {
      const tab = node(tabs, "button", label, "menu-tab");
      tab.type = "button";
      tab.dataset.filter = value;
      tab.setAttribute("aria-pressed", value === activeMenuFilter ? "true" : "false");
      if (value === activeMenuFilter) tab.classList.add("is-active");
      tab.onclick = () => applyMenuFilter(value);
    }

    const qtyByDish = new Map((s.cart?.items ?? []).map(i => [i.dish_id, i.quantity]));
    const list = node(p, "div", undefined, "menu-list");
    s.menu.dishes.forEach((d, i) => { if (d.allowed) dishRow(list, d, i, qtyByDish.get(d.dish_id) ?? 0, s.menu.cuisine); });
    applyMenuFilter(activeMenuFilter);
  }

  cart(el("basket"), s.cart);
  if (s.cart?.items.length) {
    const actions = node(el("basket"), "div", undefined, "basket-actions");
    button(actions, "Proceed to order review", () => s.preview ? showView("review") : act("preview"), "btn-review");
    button(actions, "Empty cart", () => send("empty-cart", {}), "btn-ghost");
  }

  if (s.order) {
    const p = el("tracking");
    node(p, "h3", s.order.restaurant_name);
    node(p, "p", "Order " + s.order.status.replaceAll("_", " ").toLowerCase() + " · " + money(s.order.total));
    const actions = node(p, "div", undefined, "basket-actions");
    button(actions, "View order details", () => send("order", {action:"track", order_id:s.order.order_id}), "btn-ghost");
    if (["PLACED", "ACCEPTED"].includes(s.order.status))
      button(actions, "Cancel order", () => act("cancel"), "btn-ghost");
  }

  if (!s.restaurants?.length && !(s.menu && view === "menu") && !s.proposed && !s.usual)
    button(options, "Browse restaurants", () => act("search"), "wide-btn");

  if (s.restaurants?.length) applyCategoryFilter(activeCategory);
}

function itemCountLabel(cart) {
  const count = cart?.items.reduce((n, i) => n + i.quantity, 0) ?? 0;
  return count + (count === 1 ? " item" : " items");
}

async function readTurn(response) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let result;
  const trace = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      const event = JSON.parse(line);
      if (event.tool) trace.push(event.tool);
      if (event.step || event.tool) el("status").textContent = trace.join(" → ") || event.step;
      if (event.result) result = event.result;
    }
  }
  if (!result) throw Error("Connection interrupted. Check your cart before retrying.");
  return { result, trace };
}

async function send(path, body) {
  if (pending) return false;
  pending = true;
  notify("");
  document.querySelectorAll("button").forEach(b => b.disabled = true);
  el("status").textContent = "Working…";
  const poll = path === "turn" ? null : setInterval(async () => {
    try {
      const r = await fetch("/api/genie/state");
      const s = await r.json();
      if (pending && s.step) el("status").textContent = s.step.replaceAll("_", " ") + "…";
    } catch {}
  }, 700);
  let ok = false;
  let dataForError;
  try {
    const r = await fetch("/api/genie/" + path, { method: "POST", headers: { "Content-Type": "application/json",
      "Accept": path === "turn" ? "application/x-ndjson" : "application/json" }, body: JSON.stringify(body) });
    const streamed = r.headers.get("content-type")?.includes("application/x-ndjson") ? await readTurn(r) : null;
    const data = streamed ? streamed.result : await r.json();
    dataForError = data;
    if (path === "account/logout" && r.ok) { location.assign("/"); return true; }
    if (data.profile && (r.ok && !data.error || el("screen").hidden)) {
      if (path === "turn" || body.action === "search") expanded = false;
      if (path === "order" && data.order && body.action !== "reorder") showView("detail", data);
      else if (data.preview) showView("review", data);
      else if (path === "approve" && data.order) showView("detail", data);
      else if (path === "quantity") showView("genie", data);
      else if (path === "cart-menu" || body.action === "menu" && data.menu) showView("menu", data);
      else if (path === "turn" && data.menu && /’s menu —/.test(data.history?.at(-1)?.text ?? "")) showView("menu", data);
      else if (path === "account/signup" || path === "account/login") showView("genie", data);
      else if (path.startsWith("account/")) { showView("profile", data); notify("Changes saved."); }
      else if (path === "turn" || path === "session" || path === "preferences") showView("genie", data);
      else render(data);
    }
    if (!el("screen").hidden && !data.error) window.scrollTo({top:0,behavior:"instant"});
    if (!r.ok || data.error) throw Error(typeof data.error === "string" ? data.error : data.error?.message || "Please check your request.");
    el("status").textContent = streamed?.trace.join(" → ") || "";
    ok = true;
  } catch (e) {
    if (!el("screen").hidden) {
      if (dataForError?.profile && view === "review") showView(dataForError.preview ? "review" : "genie", dataForError);
      if (el("screen").hidden) el("status").textContent = e.message;
      else notify(e.message);
    } else el("status").textContent = e.message;
  } finally {
    clearInterval(poll);
    pending = false;
    document.querySelectorAll("button").forEach(b => b.disabled = false);
    for (const b of document.querySelectorAll("[data-unavailable]")) b.disabled = true;
  }
  if (ok && ["account/login","account/signup"].includes(path)) await continueSearch();
  return ok;
}

function applyCategoryFilter(cat) {
  activeCategory = cat;
  document.querySelectorAll(".category-chip").forEach(chip => {
    const active = chip.dataset.category === cat;
    chip.classList.toggle("is-active", active);
    chip.setAttribute("aria-pressed", active ? "true" : "false");
  });
  document.querySelectorAll(".restaurant-card").forEach(card => {
    card.hidden = !(cat === "all" || card.dataset.cuisine === cat);
  });
}

document.querySelectorAll(".category-chip").forEach(chip => {
  chip.addEventListener("click", () => {
    const cat = chip.dataset.category;
    if (document.querySelector(".restaurant-card")) { applyCategoryFilter(cat); return; }
    if (current) act("search", {query:cat === "all" ? "" : cat});
  });
});

el("setup").onsubmit = async e => {
  e.preventDefault();
  if (pending) return;
  const f = new FormData(e.target);
  const ok = await send("session", {
    city: f.get("city"), diet: f.get("diet"), budget: Number(f.get("budget")),
    allergens: f.get("allergens").split(",").map(x => x.trim()).filter(Boolean),
  });
  if (ok) await continueSearch();
};

el("composer").onsubmit = e => {
  e.preventDefault();
  const text = el("message").value.trim();
  if (!text || pending) return;
  el("message").value = "";
  send("turn", { text });
};

fetch("/api/genie/state").then(async r => {
  if (!r.ok) {
    if (["#login","#signup","#guest"].includes(location.hash)) showView(location.hash.slice(1));
    else if (view === "home") loadHome();
    return;
  }
  const s = await r.json();
  const requested = location.hash.slice(1);
  showView(["home","orders","profile","menu","discover","detail","review"].includes(requested) ? requested : s.preview ? "review" : "genie", s);
  // Returning session with nothing browsed yet: auto-open Featured kitchens.
  if (view === "genie" && !s.restaurants?.length && !s.menu && !s.history.length && !s.preview) await act("search");
}).catch(() => notify("Unable to connect to Twiggy."));
