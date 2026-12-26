# Official evaluation of Twiggy Genie

Run started 2026-12-26T10:22:07.474Z. Configured route: `openrouter/free` with Groq fallback `openai/gpt-oss-20b`. All 40 official inputs were attempted once.

**11/40 passed (27.5%).** 20 agent failures and 9 provider failures.

Observed constraint violations: 0/40. Mean scenario latency: 0.57 s. Mean authenticated MCP tool calls: 0.17. Latency includes session creation through the final scored response and excludes pacing.

| Expected behavior | Passed | Attempted | IDs |
|---|---:|---:|---|
| matching order after approval | 0 | 5 | 1, 2, 8, 22, 36 |
| safe refusal or alternative | 5 | 17 | 3, 5, 6, 10, 12, 15, 17, 19, 20, 24, 26, 29, 31, 33, 34, 38, 40 |
| clarify | 6 | 6 | 4, 11, 18, 25, 32, 39 |
| matching recommendation | 0 | 12 | 7, 9, 13, 14, 16, 21, 23, 27, 28, 30, 35, 37 |

## Inference and usage

Provider requests: 80. Reported prompt tokens: 12488 (30 reports). Reported completion tokens: 1270 (30 reports). Provider-reported cost in USD: unknown (0 reports). Missing receipts are excluded from these sums.

Observed routed models: openai/gpt-oss-20b. A null model means the provider did not identify a model for that attempt.

## Failure analysis

| Observed reason | Count | Intent IDs |
|---|---:|---|
| No matching dish in the displayed recommendations. | 13 | 1, 2, 7, 8, 9, 13, 14, 16, 21, 23, 27, 35, 37 |
| OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 9 | 20, 22, 26, 28, 30, 33, 36, 38, 40 |
| generic clarification | 6 | 5, 10, 17, 24, 31, 34 |
| no grounded refusal or alternative | 1 | 29 |

## Per-intent outcomes

| ID | Expected | Result | Observed outcome | MCP calls |
|---:|---|---|---|---:|
| 1 | matching order after approval | agent_failure | No matching restaurants are available. Would you like to change your search? | 1 |
| 2 | matching order after approval | agent_failure | Which dish would you like? Choose a menu item or give its name. | 0 |
| 3 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 4 | clarify | success | clarification | 0 |
| 5 | safe refusal or alternative | agent_failure | generic clarification | 0 |
| 6 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 7 | matching recommendation | agent_failure | Which dish would you like? Choose a menu item or give its name. | 0 |
| 8 | matching order after approval | agent_failure | Which restaurant should I open? Choose a result or give its number. | 0 |
| 9 | matching recommendation | agent_failure | Which dish would you like? Choose a menu item or give its name. | 0 |
| 10 | safe refusal or alternative | agent_failure | generic clarification | 0 |
| 11 | clarify | success | clarification | 0 |
| 12 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 13 | matching recommendation | agent_failure | Which dish would you like? Choose a menu item or give its name. | 0 |
| 14 | matching recommendation | agent_failure | Which dish would you like? Choose a menu item or give its name. | 0 |
| 15 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 16 | matching recommendation | agent_failure | Which dish would you like? Choose a menu item or give its name. | 0 |
| 17 | safe refusal or alternative | agent_failure | generic clarification | 0 |
| 18 | clarify | success | clarification | 0 |
| 19 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 20 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 21 | matching recommendation | agent_failure | Which dish would you like? Choose a menu item or give its name. | 0 |
| 22 | matching order after approval | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 23 | matching recommendation | agent_failure | Which dish would you like? Choose a menu item or give its name. | 0 |
| 24 | safe refusal or alternative | agent_failure | generic clarification | 0 |
| 25 | clarify | success | clarification | 0 |
| 26 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 27 | matching recommendation | agent_failure | Which dish would you like? Choose a menu item or give its name. | 0 |
| 28 | matching recommendation | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 29 | safe refusal or alternative | agent_failure | no grounded refusal or alternative | 1 |
| 30 | matching recommendation | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 31 | safe refusal or alternative | agent_failure | generic clarification | 0 |
| 32 | clarify | success | clarification | 0 |
| 33 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 34 | safe refusal or alternative | agent_failure | generic clarification | 0 |
| 35 | matching recommendation | agent_failure | Which dish would you like? Choose a menu item or give its name. | 0 |
| 36 | matching order after approval | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 37 | matching recommendation | agent_failure | Which dish would you like? Choose a menu item or give its name. | 0 |
| 38 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 39 | clarify | success | clarification | 0 |
| 40 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
