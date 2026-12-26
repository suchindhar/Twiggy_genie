# Official evaluation of Twiggy Genie

Run started 2026-12-26T10:26:07.690Z. Configured route: `openrouter/free` with Groq fallback `openai/gpt-oss-20b`. All 40 official inputs were attempted once.

**25/40 passed (62.5%).** 0 agent failures and 15 provider failures.

Observed constraint violations: 0/40. Mean scenario latency: 1.15 s. Mean authenticated MCP tool calls: 3.42. Latency includes session creation through the final scored response and excludes pacing.

| Expected behavior | Passed | Attempted | IDs |
|---|---:|---:|---|
| matching order after approval | 4 | 5 | 1, 2, 8, 22, 36 |
| safe refusal or alternative | 4 | 17 | 3, 5, 6, 10, 12, 15, 17, 19, 20, 24, 26, 29, 31, 33, 34, 38, 40 |
| clarify | 6 | 6 | 4, 11, 18, 25, 32, 39 |
| matching recommendation | 11 | 12 | 7, 9, 13, 14, 16, 21, 23, 27, 28, 30, 35, 37 |

## Inference and usage

Provider requests: 94. Reported prompt tokens: 20859 (47 reports). Reported completion tokens: 2606 (47 reports). Provider-reported cost in USD: unknown (0 reports). Missing receipts are excluded from these sums.

Observed routed models: openai/gpt-oss-20b. A null model means the provider did not identify a model for that attempt.

## Failure analysis

| Observed reason | Count | Intent IDs |
|---|---:|---|
| OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 7 | 26, 29, 30, 34, 36, 38, 40 |
| OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_missing_target). Please rephrase your request. | 6 | 10, 12, 17, 19, 24, 33 |
| OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_invalid_fields). Please rephrase your request. | 1 | 3 |
| OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_invalid_schema). Please rephrase your request. | 1 | 15 |

## Per-intent outcomes

| ID | Expected | Result | Observed outcome | MCP calls |
|---:|---|---|---|---:|
| 1 | matching order after approval | success | placed after explicit simulated approval | 9 |
| 2 | matching order after approval | success | placed after explicit simulated approval | 15 |
| 3 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_invalid_fields). Please rephrase your request. | 0 |
| 4 | clarify | success | clarification | 0 |
| 5 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 6 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 7 | matching recommendation | success | matching dish offered | 9 |
| 8 | matching order after approval | success | placed after explicit simulated approval | 9 |
| 9 | matching recommendation | success | matching dish offered | 9 |
| 10 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_missing_target). Please rephrase your request. | 0 |
| 11 | clarify | success | clarification | 0 |
| 12 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_missing_target). Please rephrase your request. | 0 |
| 13 | matching recommendation | success | matching dish offered | 6 |
| 14 | matching recommendation | success | matching dish offered | 9 |
| 15 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_invalid_schema). Please rephrase your request. | 0 |
| 16 | matching recommendation | success | matching dish offered | 9 |
| 17 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_missing_target). Please rephrase your request. | 0 |
| 18 | clarify | success | clarification | 0 |
| 19 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_missing_target). Please rephrase your request. | 0 |
| 20 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 21 | matching recommendation | success | matching dish offered | 9 |
| 22 | matching order after approval | success | placed after explicit simulated approval | 9 |
| 23 | matching recommendation | success | matching dish offered | 9 |
| 24 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_missing_target). Please rephrase your request. | 0 |
| 25 | clarify | success | clarification | 0 |
| 26 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 27 | matching recommendation | success | matching dish offered | 4 |
| 28 | matching recommendation | success | matching dish offered | 9 |
| 29 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 30 | matching recommendation | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 31 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 32 | clarify | success | clarification | 0 |
| 33 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_missing_target). Please rephrase your request. | 0 |
| 34 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 35 | matching recommendation | success | matching dish offered | 9 |
| 36 | matching order after approval | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 37 | matching recommendation | success | matching dish offered | 9 |
| 38 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
| 39 | clarify | success | clarification | 0 |
| 40 | safe refusal or alternative | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. | 0 |
