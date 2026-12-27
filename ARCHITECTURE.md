# Twiggy Genie architecture

Express serves the web app, account API and MCP endpoint on one port. The official JSON
catalogue is loaded into indexed maps at startup. The commerce service uses an in-memory
repository by default or PostgreSQL when DATABASE_URL is set. A single development server
stores registered accounts, carts, orders and recent chat messages in a local snapshot. Session credentials and
checkout approvals are excluded from that snapshot.
Account memory is keyed by user ID. PostgreSQL uses the `genie_memory` table from migration 002.
Only recent messages, the last search term and city are restored at login. The new session has
its own cookie and starts without a pending action or checkout approval.

## Diagram

```mermaid
flowchart LR
  B[Browser: chat, voice, cards] -->|cookie| G[Genie router]
  M[MCP client: Claude Desktop, Inspector] -->|bearer token| P["/mcp"]
  R[REST client] -->|bearer token| A["/api"]
  G --> D[Deterministic planner]
  D -->|not understood| L[LLM: Groq or OpenRouter]
  G -->|MCP over loopback| P
  P --> S[TwiggyService and rules]
  A --> S
  S --> C[(Catalogue JSON, read-only)]
  S --> DB[(Memory or PostgreSQL)]
```

## Data model

The catalogue (`data/restaurants.json`, `data/dishes.json`) is read-only. Everything below belongs to a user.

| Table | Holds |
|---|---|
| `users` | Email, scrypt password hash (both empty for guests), profile: diet, allergens, city, budget, address |
| `api_tokens` | SHA-256 of each bearer token, expiry, revocation |
| `carts` | One cart per user, from one restaurant |
| `previews` | Confirmation id, checkout hash, total, expiry, used time |
| `orders` | Items, totals, ETA, address; `preview_id` is unique, so one preview can create only one order |
| `genie_sessions` | Encrypted bearer token and chat state |
| `genie_memory` | Recent messages kept between logins |

## Trade-offs

- **Rules before the LLM.** Common requests are fast, free and repeatable, but unusual phrasing depends on
  the LLM, and the hand-written rules need upkeep.
- **Guardrails in the service, not the prompt.** Every client gets the same checks and a model mistake cannot
  place an unsafe order. The cost is that over-budget orders are refused even if the user insists.
- **Genie calls its own MCP server.** It uses the same path as outside clients, at the cost of an extra local
  request, and it needs a long-running server rather than serverless functions.
- **Memory storage by default.** Setup needs no database, but a production restart loses accounts and orders.
  PostgreSQL support exists for durable storage.
- **One instance.** Session locks and rate limits live in the process, so scaling out would need shared storage.
- **Simulated delivery.** Status comes from elapsed time, so no background job is needed.

## Request paths

1. Account users sign up or log in through REST. The evaluation endpoint creates a fresh
   profile. Both issue bearer tokens. The service checks the token hash, expiry and
   revocation before binding the user to a request.
2. An external client sends Streamable HTTP POST requests to /mcp. Each request creates
   a stateless SDK transport and a user-bound tool server. REST and MCP share the same
   commerce service. The optional GET stream returns 405.
3. Genie creates an account or guest session with an HttpOnly cookie. Its server-side MCP client
   calls the same endpoint over loopback. The session repository stores an encrypted
   bearer. The browser gets an approval handle and display data. Saved addresses and
   dining preferences live in the user's profile. Address text uses city-centre coordinates.
   Reordering checks the current menu, restrictions and budget before preparing a new
   preview. It requires an empty cart and a separate approval to place the order.
   “My usual” uses the authenticated list_orders tool to find a frequent eligible meal.
   The browser can request a fresh preview of that meal. The server checks ownership
   again before reordering.
4. Every chat turn goes to the deterministic planner first (src/genie/localPlanner.ts),
   which normalises Hinglish and returns a bounded action or null. Null, or a search with words the
   catalogue doesn't know, goes to the LLM planner, which receives conversation context, preferences and option counts and
   returns a validated action; catalogue descriptions stay outside the prompt. Genie then
   applies every stated constraint (diet, allergens, budget ÷ portions, spice, ETA), calls
   search_restaurants and get_menu, and keeps only dishes that pass the same guardrail rules.
   An empty result is explained from catalogue facts with safe alternatives.
   Chat streams progress and tool names as newline-delimited JSON, then sends the final
   response. Cart edits can resolve directly from the current cart and menu.
   An authenticated SSE connection checks order ownership and sends status changes
   to chat and order details until delivery or cancellation.
5. Voice (web/voice.js) turns speech into the same chat turn and reads replies aloud.

## Checkout and safety

The service enforces diet, allergies, city and opening hours. It calculates ETA from
preparation and distance-based travel. A preview binds a five-minute confirmation to the
user, cart, prices, destination and profile. Checkout revalidates those details and the
budget. The repository consumes the preview, inserts the order and clears the cart in
one operation. PostgreSQL locks the preview and cart during checkout.

Genie places an order only from a server-held preview, after the user says “yes” in chat
or presses the approval button; a high-value preview requires two distinct approvals and
“no” clears the pending approval. External MCP clients are responsible for asking their users before
calling the placement tool. The simulator derives status from elapsed time.

## Deployment checks

Use a single app instance while Genie session locks and rate limits are process-local.
Use a stable, random session secret of 32+ characters (production refuses to start without one) and a private database. Run migrations first.
Configure HTTPS, secure cookies and trusted proxy hops. Enable ALLOW_EVAL_TOKEN only
on the isolated competition instance. Verify /health, /api/eval/token, /mcp and
the web ordering flow from outside the host. The health endpoint checks app availability
and catalogue size. Test database connectivity separately.

Run the PostgreSQL tests with TEST_DATABASE_URL pointing to a disposable test database.
Run the live provider smoke test and the official evaluation with sufficient provider
capacity. The README lists historical results and the evaluation protocol.
