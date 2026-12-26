# Twiggy Genie — Premium Food Photography Asset Collection

These are **generic cuisine/dish illustrations, not photographs of real
restaurants or real menu items**. Every UI surface that uses them is captioned
“Illustrative cuisine photo” / “Dish photo (illustrative)”.

## Master style block (append verbatim to every prompt)

> Photorealistic professional restaurant food photography, natural warm
> window light, rich but realistic food colours, premium editorial food
> magazine aesthetic, beautiful ceramic plates and authentic serving
> presentation, neutral warm cream background with subtle forest-green accents
> (linen napkin or backdrop only), consistent soft lighting and framing across
> the whole set, landscape 4:3 composition, shallow depth of field, gentle
> steam where natural, no people, no hands, no text, no logos, no watermark,
> no menus, no graphic overlays, no cutlery graphics.

## A. Cuisine images — `web/img/cuisines/<slug>.jpg` (1200×900, 4:3)

One per cuisine value that actually exists in `data/restaurants.json`.
Feast/spread presentation, overhead-to-45° angle.

1. **south-indian.jpg** — “South Indian thali feast on a banana leaf: smaller
   bowls of sambar, rasam and poriyal around a mound of rice, dosa folded at
   the edge, coconut chutney and pickle in brass bowls, curry leaves.”
2. **north-indian.jpg** — “North Indian curry feast: paneer butter masala and
   dal makhani in ceramic bowls, basket of naan and roti, jeera rice, onion
   and lemon wedges, copper jug blurred in background.”
3. **biryani.jpg** — “Hyderabadi dum biryani feast: large ceramic handi of
   saffron-layered biryani with fried onions and mint, raita and salad bowls
   beside it, steam rising.”
4. **chinese.jpg** — “Chinese feast spread: hakka noodles platter, fried rice,
   chilli-garlic vegetables and momos in bamboo steamer, small sauce bowls,
   chopsticks resting beside plates (not lifting food).”
5. **street-food.jpg** — “Indian street-food chaat feast: samosa chaat and
   pani puri arranged on a metal tray, chutney bowls, sev and pomegranate
   garnish, lemon wedges.”
6. **healthy.jpg** — “Healthy grain-bowl feast: quinoa and millet bowls with
   roasted vegetables, sprouts, leafy greens, grilled paneer cubes and tahini
   drizzle, seeds sprinkled on top.”
7. **seafood.jpg** — “Coastal seafood feast: fish curry in an earthenware bowl,
   prawn fry on a ceramic plate, crab curry glimpse at the edge, steamed rice
   and lemon halves, curry leaves.”
8. **desserts.jpg** — “Indian dessert feast: gulab jamun and rasmalai in small
   bowls, kulfi on a chilled plate, pistachio dust and rose petals, warm
   festive styling without decorations overload.”

## B. Dish-category images — `web/img/dishes/<slug>.jpg` (4:3)

Single-dish, straight-on plated presentation (visually distinct from the
feast shots above; no dish appears in both sets). Categories are derived from
actual dish-name frequencies in `data/dishes.json` (biryani 350, curry/masala
≈373, seafood ≈284, salad/bowl ≈225, desserts ≈202, chaat ≈199, rice ≈199,
dosa/idli/vada ≈380, noodles 63, tandoor 74).

1. **dosa.jpg** — single masala dosa with chutney + sambar, ceramic plate.
2. **biryani.jpg** — single plated biryani portion with raita, top-down.
3. **curry.jpg** — single bowl of paneer/chicken curry with naan at edge.
4. **chaat.jpg** — single plate of samosa chaat with chutneys.
5. **noodles.jpg** — single bowl of hakka noodles with vegetables.
6. **tandoor.jpg** — skewer plate of chicken tikka with onion rings, lemon.
7. **seafood-fry.jpg** — plate of fried fish with curry leaves and lemon.
8. **dessert.jpg** — two gulab jamun with rabri cream, pistachio dust.
9. **healthy-bowl.jpg** — single quinoa sprout bowl with avocado.
10. **rice.jpg** — single plate of lemon/fried rice with papad and pickle.

## How images are used in the UI

- Restaurant cards + menu banner: cuisine image (fallback chain:
  per-restaurant `web/img/restaurants/<id>.jpg` → cuisine image → “Photo not
  provided”). Dataset has no image fields, so these are never presented as
  restaurant photographs.
- Dish rows: dish-category image by name keywords → cuisine image → “Photo
  not provided”.
- Mapping rules and per-asset status: `ASSET_MANIFEST.json`.

## Delivery

Generate each image, save to Downloads with the exact filename above, and it
will be installed/resized to 1200px JPG. To skip the round-trip, save files
directly into `web/img/cuisines/` or `web/img/dishes/`.
