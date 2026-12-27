const root = document.getElementById("screen");
const date = value => new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const time = value => new Date(value).toLocaleTimeString("en-IN", { hour:"numeric", minute:"2-digit", timeZone:"Asia/Kolkata" });
const status = value => value[0] + value.slice(1).toLowerCase().replaceAll("_"," ");
const active = order => !["DELIVERED","CANCELLED"].includes(order.status);
const cities = ["Bengaluru","Mumbai","Delhi","Pune","Hyderabad","Chennai"];
const allergens = value => value.split(",").map(x => x.trim()).filter(Boolean);

export function renderScreen(view, state, ui) {
  const { node, button, money, diet, totals, send, showView, notify, dishPhoto, signInForOrders } = ui;
  root.replaceChildren();
  const box = parent => node(parent, "section", undefined, "sheet");
  const title = (parent, text) => node(parent, "h2", text, "sheet-title");
  const action = (parent, text, handler, cls = "pill") => button(parent, text, handler, cls);
  const row = parent => node(parent, "div", undefined, "screen-row");
  const back = (text, handler) => action(root, "← " + text, handler, "text-action");
  const field = (parent, label, name, value = "", type = "text", required = true) => {
    const group = node(parent, "label", label);
    const input = node(group, "input");
    Object.assign(input, { name, type, value, required, maxLength: type === "password" ? 256 : 300 });
    if (type === "password") {
      input.minLength = 8;
      const toggle = action(group, "Show", () => {
        input.type = input.type === "password" ? "text" : "password";
        toggle.textContent = input.type === "password" ? "Show" : "Hide";
      }, "reveal");
      toggle.setAttribute("aria-label", "Toggle " + label.toLowerCase() + " visibility");
    }
    return input;
  };
  const form = (parent, label, handler) => {
    const f = node(parent, "form", undefined, "screen-form");
    f.onsubmit = e => {
      e.preventDefault();
      handler(Object.fromEntries(new FormData(f)));
    };
    const submit = node(f, "button", label, "solid");
    submit.type = "submit";
    return f;
  };
  const select = (parent, label, name, choices, value) => {
    const control = node(node(parent, "label", label), "select");
    control.name = name;
    for (const [key, label] of choices) {
      const option = node(control, "option", label);
      option.value = key;
      option.selected = key === value;
    }
  };
  const auth = view === "login" || view === "signup";
  if (auth) {
    const signup = view === "signup";
    const grid = node(root, "div", undefined, "auth-grid");
    const card = box(grid);
    node(card, "h1", signup ? "Good food starts here." : "Welcome back.");
    node(card, "p", signup ? "Create an account to save your delivery addresses and dining preferences." : "Sign in to access your dining preferences and recent orders.");
    const f = form(card, signup ? "Create account" : "Log in", data => {
      if (signup && data.password !== data.confirm) return notify("The passwords do not match.");
      delete data.confirm;
      if (signup) Object.assign(data, { allergens:allergens(data.allergens), budget:Number(data.budget) });
      send("account/" + view, data);
    });
    if (signup) field(f, "Full name", "name").autocomplete = "name";
    field(f, "Email address", "email", "", "email").autocomplete = "username";
    const password = field(f, "Password", "password", "", "password");
    password.autocomplete = signup ? "new-password" : "current-password";
    password.placeholder = signup ? "At least 8 characters" : "Enter your password";
    if (signup) {
      field(f, "Confirm password", "confirm", "", "password").autocomplete = "new-password";
      const fields = node(f, "div", undefined, "fields");
      select(fields, "City", "city", cities.map(c => [c,c]), state?.profile.city ?? document.querySelector("#home-location select").value);
      select(fields, "Diet", "diet", Object.entries(diet), state?.profile.diet ?? "veg");
      const budget = field(fields, "Budget (₹)", "budget", state?.profile.budget ?? 500, "number");
      budget.min = "1"; budget.step = "0.01";
      field(fields, "Allergies", "allergens", state?.profile.allergens.join(", "), "text", false).placeholder = "e.g. peanut, dairy";
    }
    const links = row(card);
    node(links, "span", signup ? "Already have an account?" : "New to Twiggy Genie?");
    action(links, signup ? "Log in" : "Create account", () => showView(signup ? "login" : "signup"), "text-action");
    const photo = box(grid);
    photo.classList.add("auth-photo");
    const img = node(photo, "img");
    img.src = "/img/cuisines/" + (signup ? "north-indian" : "south-indian") + ".jpg";
    img.alt = signup ? "Indian dishes served with naan" : "South Indian breakfast";
    const caption = node(photo, "div");
    node(caption, "span", "Across six Indian cities", "eyebrow");
    node(caption, "h2", signup ? "Regional kitchens, tailored to you." : "Pick up where you left off.");
    node(caption, "p", signup ? "Set your dietary preferences once and Genie will check each dish against them." : "Find past orders and review your favourites before ordering again.");
    return;
  }
  const p = state.profile;
  const grid = () => {
    const layout = node(root, "div", undefined, "screen-grid");
    return [node(layout, "div", undefined, "stack"), node(layout, "div", undefined, "stack")];
  };
  if (view === "profile") {
    node(root, "h1", "Your account");
    node(root, "p", "Manage delivery addresses, dining preferences and allergies.");
    const [left, right] = grid();
    const personal = box(left);
    const head = row(personal);
    title(head, "Personal information");
    const identity = node(personal, "div", undefined, "identity");
    node(identity, "span", (p.name || state.email || "Guest").split(/\s+/).slice(0,2).map(w=>w[0]).join("").toUpperCase(), "initials");
    const copy = node(identity, "div");
    node(copy, "strong", p.name || (state.email ? "Twiggy member" : "Guest"));
    node(copy, "p", state.email || "Sign in to keep your account across devices.");
    if (state.email) action(head, "Edit profile", () => {
      identity.replaceChildren();
      const f = form(identity, "Save profile", data => send("account/edit", data));
      field(f, "Full name", "name", p.name);
      field(f, "Email address", "email", state.email, "email");
      field(f, "Current password for email changes", "currentPassword", "", "password", false);
      action(f, "Cancel", () => showView("profile"));
    });
    else action(head, "Log in", () => showView("login"));
    const addresses = box(left);
    const addrHead = row(addresses);
    title(addrHead, "Saved addresses");
    const editor = node(addresses, "div");
    function editAddress(address) {
      editor.replaceChildren();
      const f = form(editor, "Save address", data => send("account/address", { ...data, ...(address && {id:address.id}) }));
      field(f, "Label", "label", address?.label).placeholder = "Home or Work";
      field(f, "Street address in " + p.city, "line", address?.line);
      action(f, "Cancel", () => editor.replaceChildren());
    }
    action(addrHead, "+ Add new address", () => editAddress());
    for (const a of p.savedAddresses ?? []) {
      const item = node(addresses, "div", undefined, "address");
      const top = row(item);
      node(top, "strong", a.label, "allergy-tag");
      if (p.defaultAddressId === a.id) node(top, "span", "Default", "fine");
      else action(top, "Use address", () => send("account/address", {id:a.id,select:true}));
      action(top, "Edit", () => editAddress(a));
      action(top, "Delete", () => {
        if (confirm("Delete this saved address?")) send("account/address", {id:a.id,remove:true});
      }, "pill danger");
      node(item, "p", a.line + " · " + a.city);
    }
    if (!p.defaultAddressId) node(addresses, "p", "Current destination · " + p.address.line);
    node(addresses, "p", "Delivery estimates use the city centre for address text.", "fine");
    const dining = box(right);
    title(dining, "Dining preferences");
    const f = form(dining, "Save dining preferences", data => send("account/dining", {
      ...data, budget:Number(data.budget), allergens:allergens(data.allergens)
    }));
    const fields = node(f, "div", undefined, "fields");
    select(fields, "City", "city", cities.map(c=>[c,c]), p.city);
    const budget = field(fields, "Default budget (₹)", "budget", p.budget, "number");
    budget.min = "1"; budget.step = "0.01";
    const choices = node(f, "fieldset");
    node(choices, "legend", "Diet");
    const diets = node(choices, "div", undefined, "chips");
    for (const [key, label] of Object.entries(diet)) {
      const tag = node(diets, "label", label);
      Object.assign(node(tag, "input"), {type:"radio", name:"diet", value:key, checked:p.diet === key});
    }
    const allergy = field(f, "Allergies", "allergens", p.allergens.join(", "), "text", false);
    allergy.placeholder = "e.g. peanut, dairy";
    const tags = node(f, "div", undefined, "chips");
    for (const a of p.allergens) action(tags, a.replaceAll("_"," ") + " ×", e => {
      allergy.value = allergens(allergy.value).filter(x => x !== a).join(", ");
      e.currentTarget.remove();
    }, "allergy-tag");
    const account = box(right);
    title(account, "Account");
    if (state.email) action(account, "Change password", event => {
      event.currentTarget.hidden = true;
      const password = form(account, "Save password", data => {
        if (data.newPassword !== data.confirm) return notify("The passwords do not match.");
        delete data.confirm;
        send("account/edit", data);
      });
      field(password, "Current password", "currentPassword", "", "password");
      field(password, "New password", "newPassword", "", "password");
      field(password, "Confirm new password", "confirm", "", "password");
      action(password, "Cancel", () => showView("profile"));
    }, "pill full");
    else action(account, "Create account", () => showView("signup"), "pill full");
    action(account, state.email ? "Log out" : "End guest session", () => send("account/logout", {}), "pill danger full");
    return;
  }
  if (view === "orders") {
    node(root, "h1", "Your food journey.");
    const header = row(root);
    node(header, "p", "Track active orders or review a previous meal.");
    const tabs = node(header, "div", undefined, "chips");
    const list = node(root, "div", undefined, "stack order-list");
    node(list, "p", "Loading orders…");
    fetch("/api/genie/orders").then(async response => {
      if (!list.isConnected) return;
      if (response.status===401) return signInForOrders();
      if (!response.ok) throw Error("Couldn’t load your orders.");
      const {orders} = await response.json();
      if (!list.isConnected) return;
      const groups = { All:orders, Active:orders.filter(active), Delivered:orders.filter(o=>o.status==="DELIVERED"), Cancelled:orders.filter(o=>o.status==="CANCELLED") };
      function display(key) {
        list.replaceChildren();
        for (const tab of tabs.children) tab.setAttribute("aria-pressed", String(tab.dataset.group === key));
        if (!groups[key].length) {
          node(list,"p",key==="All" ? "No orders yet. Your placed orders will appear here." : "No orders in this category.", "empty-state");
          if (key==="All") action(list,"Find food",()=>showView("genie"),"solid");
        }
        for (const order of groups[key]) {
          const card = box(list);
          card.classList.add("order-card");
          node(card, "div", undefined, "order-photo").append(dishPhoto(order.items[0].name));
          const body = node(card, "div");
          const top = row(body);
          node(top, "h2", order.restaurant_name);
          node(top, "span", "#" + order.order_id, "fine");
          node(top, "span", status(order.status), active(order) ? "allergy-tag" : "diet-tag");
          node(body, "p", order.items.map(i=>i.quantity + "× " + i.name).join(" · "));
          node(body, "p", date(order.placed_at) + " · " + order.delivery_address, "fine");
          const foot = row(body);
          node(foot, "strong", money(order.total));
          action(foot, "View order details", () => send("order", {action:"track",order_id:order.order_id}), "solid");
          action(foot, "Reorder", () => send("order", {action:"reorder",order_id:order.order_id}));
        }
      }
      for (const [key, items] of Object.entries(groups)) {
        const tab = action(tabs, key + " (" + items.length + ")", () => display(key));
        tab.dataset.group = key;
      }
      display("All");
    }).catch(() => {
      if (!list.isConnected) return;
      list.replaceChildren();
      node(list,"p","Couldn’t load your orders. Check your connection and try again.");
      action(list,"Retry",()=>showView("orders"),"solid");
    });
    return;
  }
  const review = view === "review";
  const order = review ? state.preview.cart : state.order;
  const restaurant = review ? order.restaurant.name : order.restaurant_name;
  back(review ? "Back to " + restaurant : "Back to My Orders", () => review ? send("cart-menu", {}) : showView("orders"));
  const heading = row(root);
  node(heading, "h1", review ? "Review your order" : "Order #" + order.order_id);
  if (!review) {
    node(heading, "span", status(order.status), active(order) ? "allergy-tag" : "diet-tag");
    action(heading, "Refresh status", () => send("order", {action:"track", order_id:order.order_id}));
    action(heading, "Return to Discover", () => showView("discover"), "solid");
    node(root, "p", "Placed " + date(order.placed_at) + " · Last checked " + time(Date.now()), "fine");
  }
  const [left, right] = grid();
  const info = box(left);
  if (review) {
    const delivery = row(info);
    const copy = node(delivery, "div");
    node(copy, "strong", "Delivery estimate · " + order.eta_minutes + " min");
    node(copy, "p", state.preview.deliver_to);
    node(delivery, "span", "Arriving around " + time(Date.now() + order.eta_minutes * 60000), "budget-tag");
  } else {
    title(info, "Order status");
    if (order.status === "CANCELLED") node(info, "p", "Cancelled " + date(order.cancelled_at));
    else {
      const timeline = node(info, "ol", undefined, "timeline");
      for (const step of order.timeline) {
        const stage = node(timeline, "li", undefined, step.status === order.status ? "now" : step.reached ? "done" : "");
        node(stage, "span", step.reached ? "✓" : "·");
        node(stage, "strong", status(step.status));
        if (step.status===order.status) stage.setAttribute("aria-current","step");
        node(stage, "small", step.reached ? time(step.at) : "Expected "+time(step.at));
      }
      const progress = node(info,"div",undefined,"delivery-progress");
      const message = node(progress,"p",active(order) ? "Checking live status…" : "Delivered · Simulation complete.");
      message.id="simulation-status";
      if (active(order)) {
        const bar = node(progress,"progress");
        bar.id="simulation-progress";
        bar.max=100;
        bar.setAttribute("aria-label","Simulated delivery progress");
      }
    }
  }
  const items = box(left);
  const itemHead = row(items);
  title(itemHead, review ? "Items from " + restaurant : restaurant);
  if (review) action(itemHead, "Edit menu items", () => send("cart-menu", {}), "text-action");
  for (const item of order.items) {
    const line = node(items, "div", undefined, "review-item");
    const itemBody = node(line, "div", undefined, "review-dish");
    if (review) node(itemBody, "div", undefined, "review-thumb").append(dishPhoto(item.name));
    const text = node(itemBody, "div");
    node(text, "strong", (review ? "" : item.quantity + "× ") + item.name);
    node(text, "p", money(item.unit_price) + " each", "fine");
    if (review) {
      const controls = node(line, "div", undefined, "quantity");
      const change = quantity => send("quantity", {dish_id:item.dish_id, quantity});
      action(controls, "−", () => change(item.quantity - 1)).setAttribute("aria-label", "Decrease " + item.name);
      node(controls, "span", String(item.quantity));
      action(controls, "+", () => change(item.quantity + 1)).setAttribute("aria-label", "Increase " + item.name);
    }
    node(line, "span", money(item.quantity * item.unit_price), "tabular");
  }
  const summary = box(right);
  title(summary, review ? "Order total" : "Delivery address");
  if (!review) node(summary, "p", order.delivery_address);
  totals(summary, order, "Total");
  if (review) {
    node(summary, "p", diet[p.diet] + " · Allergies: " + (p.allergens.join(", ") || "none specified") + " · Budget " + money(p.budget), "fine");
    for (const warning of state.preview.warnings) node(summary, "p", warning, "warn");
    node(summary, "p", "Simulated order · No payment collected", "payment-note");
    if (state.approval) {
      const label = state.highValueConfirmed ? "Confirm again & place" : order.high_value ? "Approve total" : "Confirm & place order";
      action(summary, label + " · " + money(order.total), () => send("approve", {approval:state.approval}), "solid full approve-btn");
    }
  } else if (["PLACED","ACCEPTED"].includes(order.status)) {
    action(summary, "Cancel order", () => {
      if (confirm("Cancel this order?")) send("order", {action:"cancel",order_id:order.order_id});
    }, "pill full danger");
    node(summary, "p", "Cancellation is available until preparation begins.", "fine");
  }
}

