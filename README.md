# Twiggy Genie

Order food through the Genie web app (chat, voice or cards) or from any MCP-capable assistant
(Claude Desktop, Cursor, MCP Inspector). One Express server hosts the commerce API, the MCP server
at `/mcp` and the Genie web app.

- **Live app:** https://twiggy-genie-6d6s.onrender.com/ (after a quiet period the first load can take up to a minute)
- **MCP endpoint:** `https://twiggy-genie-6d6s.onrender.com/mcp` (POST only; opening it in a browser shows “Use POST for stateless MCP”)
- **Design:** [ARCHITECTURE.md](ARCHITECTURE.md)

**Results:** 40/40 official intents pass end to end with 0 constraint violations, 0.34 s mean
latency and ₹0 inference cost — reproducible with no API key (`npm run eval:local`).
On 20 requests Genie had never seen, with the live LLM, it passed 13/20 with 0 violations.
191 automated tests pass (3 more are skipped by default: 2 need PostgreSQL, 1 calls the live LLM). See [Official evaluation](#official-evaluation).

## Setup

Node 22.12+ or 24. No database or API key is needed to run it.

```bash
npm ci
cp .env.example .env    # optional: add GROQ_API_KEY and/or OPENROUTER_API_KEY for the LLM
npm run dev             # http://localhost:3001, MCP at http://localhost:3001/mcp
npm test
```

[.env.example](.env.example) explains every variable. Locally only the LLM keys are read from `.env`; on a
host, set variables in its environment. Production needs `GENIE_SESSION_SECRET` (32+ random characters).
Set `ALLOW_EVAL_TOKEN=true` on the judged instance and `TRUST_PROXY=1` behind one proxy. Without
`DATABASE_URL`, accounts, carts and orders are lost when a production server restarts.

## Test logins

There is no shared password. Use whichever fits:

- **Web app:** continue as a guest, or sign up with any email and a password of 8+ characters.
- **API and MCP:** each call to this route creates a fresh test user and returns its token.

```bash
curl -X POST https://twiggy-genie-6d6s.onrender.com/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

`diet` is `veg`, `jain`, `eggetarian` or `nonveg`.

## Connect an MCP client

**MCP Inspector:** run `npx @modelcontextprotocol/inspector`, choose *Streamable HTTP*, and enter the MCP
endpoint above and the header `Authorization: Bearer <token>`.

**Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["mcp-remote", "https://twiggy-genie-6d6s.onrender.com/mcp", "--header", "Authorization: Bearer ${TWIGGY_TOKEN}"],
      "env": { "TWIGGY_TOKEN": "twg_..." }
    }
  }
}
```

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`,
`track_order`, `cancel_order`, plus `update_cart_item`, `clear_cart` and `list_orders`.

## Feature status

| Feature | Status |
|---|---|
| REST API: accounts, search, menu, cart, preview, order, track, cancel | Working |
| MCP server with bearer auth | Working; checked on the live site with a script |
| Diet, allergy, city, budget and closed-restaurant checks in code | Working |
| Single-use order confirmation; second approval above ₹2,000 | Working |
| Genie chat with order history and “my usual” | Working |
| Live LLM for unfamiliar requests | Working; 13/20 on unseen requests |
| Voice input and spoken replies | Built; Chromium only, no automated tests |
| PostgreSQL storage | Built; its integration tests have not been run, and the live site uses memory |
| Payments and real delivery | Not built; order status is simulated from elapsed time |

## How Genie understands you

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

## Official evaluation

```bash
npm run eval:local      # 40 official intents, no API key needed
npm run eval:heldout    # 30 other conversations with the live LLM (-- --unseen for the 20 unseen ones)
```

| Run | Passed | Violations |
|---|---:|---:|
| [40 official intents, default planner](evaluation/final/summary.md) | 40/40 | 0 |
| [40 official intents, LLM plans every turn](evaluation/final-llm/summary.md) | 34/40 | 0 |
| 30 held-out conversations, [before](evaluation/heldout/first-run-hybrid.json) and [after](evaluation/heldout/hybrid.json) fixes | 16/30 → 28/30 | 0 |
| **[20 unseen conversations, scored once](evaluation/heldout/unseen-hybrid.json)** | **13/20** | **0** |

The planner was developed against the 40 intents, so 13/20 is the fairest estimate for new phrasing.

**One failure and what changed.** “chole bhature chahiye yaar jaldi” added a second dish nobody asked for:
“quick” was read as a dish name and matched everything. Words with no food meaning can no longer become a
dish, and a test covers it.

## AI usage log

| Tool | Used for |
|---|---|
| Claude Code (Claude Opus 5.6) | Reviewing the codebase; fixing allergy, profile, REST, planner and reply bugs; writing tests and evals; drafting documentation; deployment troubleshooting |
| Groq `openai/gpt-oss-20b`, OpenRouter free models | At runtime only: reading requests the deterministic planner can't |
| Claude Code and OpenAI Codex | Building the first version |
