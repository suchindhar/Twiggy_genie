# Twiggy Genie

Order food through the Genie web app or an authenticated MCP client. Start the server and open
`http://localhost:3001/`. Log in, sign up with your dining preferences, or continue as a guest.
Chat uses the server's `OPENROUTER_API_KEY`. Set `OPENROUTER_MODEL` to select a model, or leave it
unset for `openrouter/auto`. Configure these in the server environment or in the ignored project-root
`.env` file. For Genie, values in that file take precedence over inherited variables. Restart the
server after editing it. The live test uses the same loader. `OPENROUTER_BASE_URL` defaults to
`https://openrouter.ai/api/v1`. API keys stay server-side. Set `GROQ_API_KEY` for fallback
inference. The default `GROQ_MODEL` is `openai/gpt-oss-20b`. Genie respects provider cooldowns
and can search the live catalogue without a model during an outage.

Genie sends recent conversation turns, preferences and option counts to OpenRouter. The model
selects a bounded action. The server resolves names and ordinal choices against actual MCP results.
Restaurant and menu records stay out of the model prompt. Results, prices and order cards come from
authenticated MCP calls. Requested profile changes require review. Checkout requires reviewing the
preview and pressing the separate approval button. The browser receives an HttpOnly session cookie;
the OpenRouter key and MCP bearer stay on the server. With PostgreSQL and a stable session secret,
the server can reload sessions after a restart. Local development saves registered accounts,
profiles, carts and orders in `.twiggy/accounts.json` for a single server. Sign in again after
restarting. Guest sessions and pending approvals expire on restart. Use PostgreSQL for deployment.
Ask “My usual” to find a past meal. Review it again to check current prices, availability and
dietary restrictions. The order detail page and chat receive live status changes over SSE.
When the provider is unavailable, restaurant browsing and checkout remain available through the cards.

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
Scheduled hours (IST) apply by default. `ENFORCE_OPEN_HOURS=false` disables the schedule check; `is_open` is always enforced.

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
`diet` is `veg | jain | eggetarian | nonveg`. Without an address the user is placed at the city centre.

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

## Design in one paragraph each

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

Run `npm run eval:official` to submit all 40 supplied intents to the configured OpenRouter
model through Genie. The command creates a fresh in-memory app and guest session for each intent.
It writes `results.json`, `results.csv`, `summary.md` and a per-intent `comparison.md` under
`evaluation/stage-5.2/` by default. Set `EVAL_OUT_DIR` to a new directory name before a rerun
to preserve earlier results. The original baseline and
Stage 5.1 files remain under `evaluation/` and `evaluation/stage-5.1/`. The JSON records the dataset hashes, clock, delivery fee, requested
model and observed model receipts. The free router can select different models on subsequent runs.
See [the scoring protocol](eval/README.md) before comparing scores.

| Recorded run | Passed | Provider failures | Constraint violations | Mean tools | Mean latency | Reported cost |
|---|---:|---:|---:|---:|---:|---|
| [Baseline](evaluation/summary.md) | 4/40 | 3 | 1 | 0.475 | 18.96 s | $0 on 37 receipts |
| [Stage 5.1](evaluation/stage-5.1/summary.md) | 31/40 | 2 | 0 | 3.575 | 17.33 s | $0 on 46 receipts |
| [Stage 5.2](evaluation/stage-5.2/summary.md) | 6/40 | 34 | 0 | 0 | 0.20 s | Unknown |
| [Stage 5.2 with Groq fallback](evaluation/stage-5.2-groq/summary.md) | 18/40 | 20 | 0 | 1.825 | 0.64 s | Unknown |

These are historical runs. The last run had 20 cases where both providers returned HTTP 429.
The six clarification cases can use local questions during an outage. The runner simulates
user selection and approval after the initial model turn. Costs cover only reported receipts.

## Production setup

See [ARCHITECTURE.md](ARCHITECTURE.md) for the request flow and deployment checks. Set
`DATABASE_URL`, a random stable `GENIE_SESSION_SECRET`, `OPENROUTER_API_KEY` and
`OPENROUTER_MODEL` in the host environment. Optionally set `GROQ_API_KEY` and `GROQ_MODEL`
for fallback. Production ignores the local provider file. Run `npm run build`,
`node dist/db/migrate.js`, then `npm start`. Use HTTPS and set `TRUST_PROXY` to match
the actual reverse proxy. For Docker, see the Dockerfile and local Compose example.

See `docs/DATASET_FINDINGS.md` for the injected restaurants and intents with no valid answer.
