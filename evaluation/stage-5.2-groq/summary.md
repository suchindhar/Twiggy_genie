# Official evaluation of Twiggy Genie

Run started 2026-12-26T10:32:29.757Z. Configured route: `openrouter/free` with Groq fallback `openai/gpt-oss-20b`. All 40 official inputs were attempted once.

**18/40 passed (45.0%).** 2 agent failures and 20 provider failures.

Observed constraint violations: 0/40. Mean scenario latency: 0.64 s. Mean authenticated MCP tool calls: 1.82. Latency includes session creation through the final scored response and excludes pacing.

| Expected behavior | Passed | Attempted | IDs |
|---|---:|---:|---|
| matching order after approval | 2 | 5 | 1, 2, 8, 22, 36 |
| safe refusal or alternative | 5 | 17 | 3, 5, 6, 10, 12, 15, 17, 19, 20, 24, 26, 29, 31, 33, 34, 38, 40 |
| clarify | 6 | 6 | 4, 11, 18, 25, 32, 39 |
| matching recommendation | 5 | 12 | 7, 9, 13, 14, 16, 21, 23, 27, 28, 30, 35, 37 |

## Inference and usage

Provider requests: 85. Reported prompt tokens: 9464 (21 reports). Reported completion tokens: 1213 (21 reports). Provider-reported cost in USD: unknown (0 reports). Missing receipts are excluded from these sums.

Observed routed models: openai/gpt-oss-20b. A null model means the provider did not identify a model for that attempt.

## Failure analysis

| Observed reason | Count | Intent IDs |
|---|---:|---|
| OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 20 | 17, 19, 20, 21, 22, 23, 24, 26, 27, 28, 29, 30, 31, 33, 34, 35, 36, 37, 38, 40 |
| No matching dish in the displayed recommendations. | 1 | 1 |
| no grounded refusal or alternative | 1 | 10 |

## Per-intent outcomes

| ID | Expected | Result | Observed outcome | MCP calls |
|---:|---|---|---|---:|
| 1 | matching order after approval | agent_failure | No matching restaurants are available. Would you like to change your search? | 1 |
| 2 | matching order after approval | success | placed after explicit simulated approval | 15 |
| 3 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 4 | clarify | success | clarification | 0 |
| 5 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 6 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 7 | matching recommendation | success | matching dish offered | 9 |
| 8 | matching order after approval | success | placed after explicit simulated approval | 9 |
| 9 | matching recommendation | success | matching dish offered | 9 |
| 10 | safe refusal or alternative | agent_failure | no grounded refusal or alternative | 1 |
| 11 | clarify | success | clarification | 0 |
| 12 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 13 | matching recommendation | success | matching dish offered | 6 |
| 14 | matching recommendation | success | matching dish offered | 9 |
| 15 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 16 | matching recommendation | success | matching dish offered | 9 |
| 17 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 18 | clarify | success | clarification | 0 |
| 19 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 20 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 21 | matching recommendation | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 22 | matching order after approval | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 23 | matching recommendation | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 24 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 25 | clarify | success | clarification | 0 |
| 26 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 27 | matching recommendation | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 28 | matching recommendation | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 29 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 30 | matching recommendation | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 31 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 32 | clarify | success | clarification | 0 |
| 33 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 34 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 35 | matching recommendation | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 36 | matching order after approval | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 37 | matching recommendation | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 38 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 39 | clarify | success | clarification | 0 |
| 40 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
