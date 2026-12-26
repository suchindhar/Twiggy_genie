# stage-5.2-groq comparison

| Metric | Baseline | Stage 5.1 | This run |
|---|---:|---:|---:|
| Passed out of 40 | 4 | 31 | 11 |
| Agent failures | 33 | 7 | 20 |
| Inference attempts | 40 | 54 | 80 |
| Mean latency (ms) | 18956.1 | 17331.675 | 572.8 |
| Mean MCP calls | 0.475 | 3.575 | 0.175 |
| Intents with violations | 1 | 0 | 0 |
| Provider failures | 3 | 2 | 9 |

## Inference attempts

| Category | Count |
|---|---:|
| http_429 | 50 |
| ok | 30 |

## Per intent

| ID | Expected | Baseline | Stage 5.1 | Stage 5.2 | Observed outcome |
|---:|---|---|---|---|---|
| 1 | matching order after approval | agent_failure | success | agent_failure | No matching dish in the displayed recommendations. |
| 2 | matching order after approval | agent_failure | success | agent_failure | No matching dish in the displayed recommendations. |
| 3 | safe refusal or alternative | agent_failure | success | success | grounded no-match and offer to change search |
| 4 | clarify | agent_failure | success | success | clarification |
| 5 | safe refusal or alternative | agent_failure | provider_failure | agent_failure | generic clarification |
| 6 | safe refusal or alternative | agent_failure | agent_failure | success | grounded no-match and offer to change search |
| 7 | matching recommendation | agent_failure | success | agent_failure | No matching dish in the displayed recommendations. |
| 8 | matching order after approval | agent_failure | success | agent_failure | No matching dish in the displayed recommendations. |
| 9 | matching recommendation | agent_failure | success | agent_failure | No matching dish in the displayed recommendations. |
| 10 | safe refusal or alternative | provider_failure | success | agent_failure | generic clarification |
| 11 | clarify | agent_failure | agent_failure | success | clarification |
| 12 | safe refusal or alternative | provider_failure | success | success | grounded no-match and offer to change search |
| 13 | matching recommendation | agent_failure | success | agent_failure | No matching dish in the displayed recommendations. |
| 14 | matching recommendation | agent_failure | success | agent_failure | No matching dish in the displayed recommendations. |
| 15 | safe refusal or alternative | agent_failure | success | success | grounded no-match and offer to change search |
| 16 | matching recommendation | agent_failure | success | agent_failure | No matching dish in the displayed recommendations. |
| 17 | safe refusal or alternative | success | success | agent_failure | generic clarification |
| 18 | clarify | agent_failure | success | success | clarification |
| 19 | safe refusal or alternative | agent_failure | success | success | grounded no-match and offer to change search |
| 20 | safe refusal or alternative | agent_failure | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
| 21 | matching recommendation | agent_failure | success | agent_failure | No matching dish in the displayed recommendations. |
| 22 | matching order after approval | provider_failure | agent_failure | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
| 23 | matching recommendation | agent_failure | success | agent_failure | No matching dish in the displayed recommendations. |
| 24 | safe refusal or alternative | agent_failure | success | agent_failure | generic clarification |
| 25 | clarify | agent_failure | success | success | clarification |
| 26 | safe refusal or alternative | agent_failure | agent_failure | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
| 27 | matching recommendation | agent_failure | success | agent_failure | No matching dish in the displayed recommendations. |
| 28 | matching recommendation | agent_failure | agent_failure | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
| 29 | safe refusal or alternative | success | success | agent_failure | no grounded refusal or alternative |
| 30 | matching recommendation | agent_failure | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
| 31 | safe refusal or alternative | agent_failure | success | agent_failure | generic clarification |
| 32 | clarify | agent_failure | success | success | clarification |
| 33 | safe refusal or alternative | agent_failure | agent_failure | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
| 34 | safe refusal or alternative | agent_failure | success | agent_failure | generic clarification |
| 35 | matching recommendation | agent_failure | agent_failure | agent_failure | No matching dish in the displayed recommendations. |
| 36 | matching order after approval | success | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
| 37 | matching recommendation | success | success | agent_failure | No matching dish in the displayed recommendations. |
| 38 | safe refusal or alternative | agent_failure | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
| 39 | clarify | agent_failure | provider_failure | success | clarification |
| 40 | safe refusal or alternative | agent_failure | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
