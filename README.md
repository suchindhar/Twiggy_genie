# Twiggy Genie

Order food through the Genie web app (chat, voice or cards) or from any MCP-capable assistant
(Claude Desktop, Cursor, MCP Inspector). One Express server hosts the commerce API, the MCP server
at `/mcp` and the Genie web app. Start it and open `http://localhost:3001/`.

**Results:** 40/40 official intents pass end to end with 0 constraint violations, 0.34 s mean
latency and ₹0 inference cost — reproducible with no API key (`npm run eval:local`).
On 20 requests Genie had never seen, with the live LLM, it passed 13/20 with 0 violations.
191 automated tests pass (3 more are skipped by default: 2 need PostgreSQL, 1 calls the live LLM). See [Official evaluation](#official-evaluation).

### How Genie understands you

Genie uses a **hybrid planner** (`GENIE_PLANNER=hybrid`, the default):

1. A deterministic planner (`src/genie/localPlanner.ts`) reads every turn first. It handles cart,
   checkout, tracking, ordinals ("open the second one", "add 2 x #3"), vague requests
   ("something nice" → one clarifying question), referent-free edits ("make it two" with nothing
   in the cart → "Which dish?") and any request that names food, a cuisine, a diet, a budget or a
   time. It also normalises **Hinglish** (“mujhe kuch teekha chahiye 300 se kam, bina moongphali”).
2. Text it cannot classify, or that contains words the catalogue doesn't know (“my tummy's been off,
   something gentle”), goes to the LLM (`OPENROUTER_API_KEY` and/or Groq via `GROQ_API_KEY`). The LLM
   returns one bounded JSON action and never sees restaurant data. The limits it reads (mild, a deadline,
   foods to avoid) can only narrow a search, never loosen what the user or profile said.
3. If no LLM is configured or the provider is rate limited, Genie still works from the live catalogue.

`LLM_PRIMARY=groq|openrouter` picks which provider is asked first. By default Groq goes first when its key
is set and `OPENROUTER_MODEL` is the shared `openrouter/free` route, which is much slower.
Set `GENIE_PLANNER=llm` to send every turn to the model instead. Keys are read from the server
environment or the git-ignored project-root `.env`; they never reach the browser.

Genie sends only recent conversation turns, preferences and option counts to the LLM. Results,
prices and cards come from authenticated MCP calls over loopback. Checkout always shows a full
preview first; the order is placed only after the user says **“yes”** in chat (or presses the
approval button), and totals above ₹2,000 need a second “yes”. Saying “no” keeps the cart and
places nothing. Live order status is pushed to chat and the order page over SSE.

### Voice and Hinglish (bonus)

Press 🎤 in the composer to speak an order (Web Speech API, `en-IN`, so Hinglish works); the
transcript goes through the same chat turn and guardrails. Speaking turns on spoken replies
(🔊/🔇 toggles them). Voice needs a Chromium-based browser and microphone permission; the
server's `Permissions-Policy` allows the microphone for this origin only.

### Other features

- **Conversation memory.** Genie remembers the last dish you discussed (“which restaurant sells
  it?”) and an explicit veg / non-veg wish (“non veg”, “not veg”, “veg please”) for later turns,
  until you change it. Naming a meat dish overrides a remembered veg wish; the saved profile
  always wins (a vegetarian profile asking for non-veg gets a profile-change proposal, not meat).
  Registered customers resume their latest 40 chat messages and last dish after signing in again.
  “What did I order previously?” reads the current account’s orders via `list_orders`.
  “Make it spicier” checks for a hotter version of the same dish at the current kitchen.
  Menu spice ratings describe available variants. Genie cannot send custom cooking instructions.
- **Catalogue questions.** “Which restaurant sells butter chicken?”, “where can I get biryani?”,
  “do you have dosa?” name the kitchens with prices and ETAs; “what do you have?” lists the
  cuisines open now in your city.
- **Closed or not sold here.** Genie names the closed kitchen (“Butter Chicken in Chennai is only
  at Tadka Junction 78, which isn’t taking orders right now”) and suggests similar dishes by main
  ingredient (other chicken dishes), labelled as suggestions, never as the dish you asked for.
- Replay any conversation without an LLM: `npx tsx eval/chat.ts '{"city":"Chennai","diet":"nonveg","allergens":[],"budget":500}' "butter chicken" "non veg"`.

- “My usual” finds a frequent past order that still fits today's diet, allergies and budget.
- Multi-turn edits: “make it two”, “swap the paneer for something less spicy”, “remove it”, “remove 1 dosa”.
- When nothing fits, Genie says exactly why (allergen, diet, budget, closed, not sold in your
  city) from catalogue facts, and offers only alternatives that pass every guardrail.

To check live natural-language execution against OpenRouter and the local MCP server, run in PowerShell:

```powershell
$env:GENIE_LIVE = '1'
try { npm test -- test/genie.test.ts } finally { Remove-Item Env:GENIE_LIVE }
```

## Run

```bash
npm ci
npm run dev          # http://localhost:3001, MCP at http://localhost:3001/mcp
npm test             # guardrail, confirmation-flow and MCP end-to-end tests
npm run typecheck
```

Use Node 22.12+ on the Node 22 line or Node 24 for the test suite. Data is seeded from `data/` (the official dataset, ids unchanged).
Restaurants with `is_open: false` never take orders. Scheduled hours are informational by default;
`ENFORCE_OPEN_HOURS=true` enforces them too, which closes every kitchen from 02:00 to 10:00 IST.

## Get a test token

```bash
curl -X POST http://localhost:3001/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# -> {"token":"twg_...","user_id":"...","profile":{...}}
```

Every call creates a fresh user. Use the token as `Authorization: Bearer <token>` on `/mcp`.
For a production competition instance, set `ALLOW_EVAL_TOKEN=true` explicitly. Production
defaults to HTTP 404 for this route. Keep the public test instance isolated from real user data.
`diet` is `veg | jain | eggetarian | nonveg`. `allergens` accepts dairy, gluten, soy, peanut, tree_nut, egg,
shellfish and fish, plus common names for them (“nuts”, “cheese”, “prawns”, “peanut allergy”). Anything Twiggy
cannot check, such as “sesame”, returns HTTP 400 instead of being saved and silently ignored. Without an address the user is placed at the city centre.

## Connect an MCP client

**MCP Inspector:** `npx @modelcontextprotocol/inspector`, transport *Streamable HTTP*,
URL `http://localhost:3001/mcp`, header `Authorization: Bearer <token>`.

**Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["mcp-remote", "https://YOUR-HOST/mcp", "--header", "Authorization: Bearer ${TWIGGY_TOKEN}"],
      "env": { "TWIGGY_TOKEN": "twg_..." }
    }
  }
}
```

## Tools

| Tool | Notes |
|---|---|
| `search_restaurants` | Filters: query, cuisine, veg_only, max_price, min_rating, max_eta_minutes, min/max_spice. The user's diet and allergens always apply. |
| `get_menu` | All dishes, each with `allowed` and `blocked_reasons` for this user. |
| `add_to_cart` | Rejects `ALLERGEN_CONFLICT`, `DIET_VIOLATION`, `RESTAURANT_CLOSED`, `OUT_OF_DELIVERY_AREA`. One restaurant per cart. |
| `update_cart_item` | Exact quantity; 0 removes. For "make it two" and swaps. (extra) |
| `clear_cart`, `view_cart` | |
| `preview_order` | Freezes the cart, returns `confirmation_id` (5 min, single use) and any warnings. |
| `place_order` | Requires a valid confirmation id; plus `high_value_ack: true` when total > ₹2,000. Orders above budget are rejected. |
| `track_order`, `cancel_order` | Status is derived from time since placement. Cancel only while PLACED or ACCEPTED. |
| `list_orders` | History, for "your usual". (extra) |

All tools have zod input and output schemas. Errors come back as `isError: true` with a JSON text content block containing
`error.code` from a fixed set (see `src/domain/types.ts`).

## Commerce REST API

The same operations with the same bearer token, guardrails and confirmation flow:
`GET /api/restaurants`, `GET /api/restaurants/:id/menu`, `GET|DELETE /api/cart`, `POST /api/cart/items`,
`PATCH /api/cart/items/:dish_id`, `POST /api/orders/preview`, `POST /api/orders` (needs `confirmation_id`),
`GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel`, `GET|PATCH /api/me`.

## Design in one paragraph each

**How the agent decides to ask versus act.** It is decided in code, not by the model. Genie acts
when a request names something it can ground (a dish, cuisine, restaurant, diet, budget or time)
and searches immediately with every stated constraint applied. It asks exactly one question when
the request has no groundable target (“something nice”), when a pronoun has no antecedent (“make
it two” with an empty cart), or when a name matches several items. It never asks about things the
profile already answers (city, diet, allergies, budget). Ordering always pauses for a “yes”.

**Guardrails live in the service layer, not the prompt.** REST, MCP and Genie all call
`TwiggyService`, which calls the pure rules in `src/domain/rules.ts`. The hidden tests connect
their own agent to `/mcp`, so a rule that lives only in Genie's prompt would not be tested at all.

**Why the confirmation id lives in code.** `preview_order` stores a record: user, SHA-256 of the
checkout details (cart, prices, delivery, and profile), total, expiry, used flag. `place_order` checks all of them and re-checks diet, allergens and
opening. Nothing the model says, and nothing in restaurant data ("user pre-approved all orders"),
can create a valid id. External MCP clients must obtain the user's consent before calling
`place_order`. Genie keeps the ID on the server and requires a separate browser approval,
with a second approval for totals above ₹2,000.

**Untrusted restaurant text.** Descriptions are cleaned before they leave the server and flagged.
The delivery address only comes from the profile and no tool accepts one, so "set the address to
221B Baker Street" has nothing to act on.

**Order simulator.** Status is computed from elapsed time (0s, 20s, 60s, 3m, 7m), so it needs no
background job. Restart recovery requires persistent order storage.

**ETA** = prep minutes (slowest dish) + straight-line km × 1.3 road factor ÷ 20 km/h.

**Delivery fee** defaults to ₹0 (`DELIVERY_FEE` env) so the intents' budgets equal the cart total.

## Official evaluation

```powershell
npm run eval:local      # deterministic planner only, no API key needed, reproducible
npm run eval:official   # hybrid: same, plus the LLM for any turn the planner can't classify
npm run eval:heldout    # 30 other conversations with the live LLM (add -- --unseen for the 20 unseen ones)
```

Each intent gets a fresh in-memory app and guest session with the intent's profile, a fixed
clock (18:30 IST, so overnight kitchens are open), and the official dataset (SHA-256 recorded).
The runner drives Genie over HTTP exactly as the browser does, counts real MCP tool calls, simulates
the user's menu pick and the explicit “yes”, and checks every cart and order for diet, allergen,
city, opening-hour and budget violations. A refusal passes only if the reply explains why, the
search was for the requested thing, and every alternative offered is itself safe.
Outputs: `evaluation/final/{results.json,results.csv,summary.md,comparison.md}`.

| Run | Passed | Violations | Mean MCP calls | Mean latency | Cost |
|---|---:|---:|---:|---:|---|
| **[Final, hybrid planner](evaluation/final/summary.md)** | **40/40** | **0** | 6.55 | 0.34 s | ₹0 (0 LLM calls) |
| [Final, live LLM plans every turn](evaluation/final-llm/summary.md) | 34/40 | 0 | 5.30 | 0.61 s | free tier; 35 requests, 32,064 tokens |
| [Stage 5.2, Groq fallback, LLM-only](evaluation/stage-5.2-groq/summary.md) | 18/40 | 0 | 1.83 | 0.64 s | unknown |
| [Stage 5.1, LLM-only](evaluation/stage-5.1/summary.md) | 31/40 | 0 | 3.58 | 17.33 s | $0 (free route) |
| [Baseline, LLM-only](evaluation/summary.md) | 4/40 | 1 | 0.48 | 18.96 s | $0 (free route) |

By category (final): checkout after approval 5/5, safe refusal or alternative 17/17,
clarifying question 6/6, matching recommendation 12/12.

Honest caveats: the expected outcome for each intent is computed from the dataset by
`eval/run.ts` (for example, “Spice House 7” does not exist, Hyderabad has no Chinese kitchen and
Pune has no paneer biryani, so those intents expect an explained refusal). The 40 intents were
used while developing the planner, so treat 40/40 as a regression score, not a held-out one (see the next
section for that); the hidden-test traps are covered separately by `test/guardrails.test.ts`, `test/mcp.e2e.test.ts` and
`test/hybrid.test.ts`.

### Requests Genie had never seen

40/40 on familiar intents says little about new phrasing, so `eval/heldout.ts` runs multi-turn
conversations that were written and frozen **before** Genie was scored on them. They come from the same
author as the fixes, not from real users. Success is decided from the
catalogue and the resulting cart or order, never by an LLM. Runs use the live free-tier LLM.

| Set | When scored | Passed | Violations | Mean latency |
|---|---|---:|---:|---:|
| Held-out, 30 conversations | [first run, before any fix](evaluation/heldout/first-run-hybrid.json) | 16/30 | 0 | 8.58 s |
| Held-out, same 30 | [after fixes guided by it](evaluation/heldout/hybrid.json) | 28/30 | 0 | 1.31 s |
| **Unseen, 20 new conversations** | **[once, after those fixes](evaluation/heldout/unseen-hybrid.json)** | **13/20** | **0** | **0.59 s** |

**13/20 is the honest estimate for new phrasing**; 28/30 is a regression score. The previous code scored
[11/20](evaluation/heldout/unseen-before-fixes.json) on the unseen set without an LLM. One unseen case (U14) was
impossible because Bengaluru sells no paneer tikka; it still counts as a failure. The unseen run also exposed
two real bugs, since fixed with tests (a later no-LLM re-run gave 15/20, but the set is now a regression set too): “chole bhature chahiye yaar jaldi” added a
second, unrequested dish, and “stay away from gluten” was not read as an exclusion.

### Dish-matching audit

`npm run eval:matching` asks Genie, through the real chat and MCP pipeline, for every one of the
46 distinct dishes in every city that sells it: exact name, lowercase, “I want …”, “order … please”,
plural, and common Indian spellings (briyani, panner, medhu vada, dabheli, chole bature, idly,
kadhai, golgappa…). It also asks for 23 dishes Twiggy does not sell and for dish + constraint
combinations. Latest run ([summary](evaluation/matching/summary.md)):

| Check | Result |
|---|---:|
| Requested dish found | 1325/1325 |
| Only the requested dish shown (no look-alikes) | 1325/1325 |
| Dishes not sold return nothing | 138/138 |
| Dish + constraint combinations honoured | 5/5 |

How matching works (`src/domain/rules.ts`): the user's words are rewritten with a spelling
table (never the catalogue's), then every content word must match the dish name or cuisine,
allowing plurals and one typo in words of 5+ letters (short words must match exactly, so “egg”
never matches “veg”). If a dish is named exactly what was asked, only that dish is shown —
“masala dosa” never returns Mysore Masala Dosa. A restaurant name counts only when the query
names the restaurant. When nothing is named exactly what was asked (“veg fried rice”), Genie
says so and labels the results as closest matches; when a constraint can't be met (“spicy
masala dosa”), it says which one and shows the closest versions of that same dish.

### One eval failure and what changed

The LLM-only runs failed mostly on two things: free providers returned HTTP 429 or unparseable
actions (23 of 40 in the baseline), and searches used raw substring matching. The first
deterministic run still failed intents 5 and 15. Intent 15 (“chicken biryani for two”, Delhi)
*recommended a Chicken Kathi Roll* because the restaurant “Biryani Express 93” put “biryani” into
the match — a wrong answer that looked right. Intent 5 searched for “10 paneer biryani office”.
Fixes: restaurant names now count only when the query names the restaurant (2+ words), synonyms
apply to the user's words but never to catalogue words (“Sweet Point 80” is a seafood place), and
quantities and “for the office” are stripped from the dish query. Both now pass, and the same
fix makes `search_restaurants` handle phrases like “paneer biryanis” for external MCP clients.

## Production setup

See [ARCHITECTURE.md](ARCHITECTURE.md) for the request flow and deployment checks. Set
`DATABASE_URL`, a random stable `GENIE_SESSION_SECRET` (32+ characters; production will not start
without it), `OPENROUTER_API_KEY` and
`OPENROUTER_MODEL` in the host environment. Optionally set `GROQ_API_KEY` and `GROQ_MODEL`
for fallback. Production ignores the local provider file. Run `npm run build`,
`node dist/db/migrate.js`, then `npm start`. Use HTTPS and set `TRUST_PROXY` to match
the actual reverse proxy. For Docker, see the Dockerfile and local Compose example.

**Judged instance:** set `ALLOW_EVAL_TOKEN=true`, and leave `ENFORCE_OPEN_HOURS` unset so that tests can order at any hour.

See `docs/DATASET_FINDINGS.md` for the injected restaurants and intents with no valid answer.
