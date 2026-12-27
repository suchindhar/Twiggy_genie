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


