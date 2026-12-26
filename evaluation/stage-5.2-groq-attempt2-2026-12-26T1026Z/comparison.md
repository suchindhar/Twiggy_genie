# stage-5.2-groq comparison

| Metric | Baseline | Stage 5.1 | This run |
|---|---:|---:|---:|
| Passed out of 40 | 4 | 31 | 25 |
| Agent failures | 33 | 7 | 0 |
| Inference attempts | 40 | 54 | 94 |
| Mean latency (ms) | 18956.1 | 17331.675 | 1148.125 |
| Mean MCP calls | 0.475 | 3.575 | 3.425 |
| Intents with violations | 1 | 0 | 0 |
| Provider failures | 3 | 2 | 15 |

## Inference attempts

| Category | Count |
|---|---:|
| http_429 | 47 |
| ok | 25 |
| parse_invalid_fields | 3 |
| parse_missing_target | 14 |
| parse_invalid_schema | 5 |

## Per intent

| ID | Expected | Baseline | Stage 5.1 | Stage 5.2 | Observed outcome |
|---:|---|---|---|---|---|
| 1 | matching order after approval | agent_failure | success | success | placed after explicit simulated approval |
| 2 | matching order after approval | agent_failure | success | success | placed after explicit simulated approval |
| 3 | safe refusal or alternative | agent_failure | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_invalid_fields). Please rephrase your request. |
| 4 | clarify | agent_failure | success | success | clarification |
| 5 | safe refusal or alternative | agent_failure | provider_failure | success | grounded no-match and offer to change search |
| 6 | safe refusal or alternative | agent_failure | agent_failure | success | grounded no-match and offer to change search |
| 7 | matching recommendation | agent_failure | success | success | matching dish offered |
| 8 | matching order after approval | agent_failure | success | success | placed after explicit simulated approval |
| 9 | matching recommendation | agent_failure | success | success | matching dish offered |
| 10 | safe refusal or alternative | provider_failure | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_missing_target). Please rephrase your request. |
| 11 | clarify | agent_failure | agent_failure | success | clarification |
| 12 | safe refusal or alternative | provider_failure | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_missing_target). Please rephrase your request. |
| 13 | matching recommendation | agent_failure | success | success | matching dish offered |
| 14 | matching recommendation | agent_failure | success | success | matching dish offered |
| 15 | safe refusal or alternative | agent_failure | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_invalid_schema). Please rephrase your request. |
| 16 | matching recommendation | agent_failure | success | success | matching dish offered |
| 17 | safe refusal or alternative | success | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_missing_target). Please rephrase your request. |
| 18 | clarify | agent_failure | success | success | clarification |
| 19 | safe refusal or alternative | agent_failure | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_missing_target). Please rephrase your request. |
| 20 | safe refusal or alternative | agent_failure | success | success | grounded no-match and offer to change search |
| 21 | matching recommendation | agent_failure | success | success | matching dish offered |
| 22 | matching order after approval | provider_failure | agent_failure | success | placed after explicit simulated approval |
| 23 | matching recommendation | agent_failure | success | success | matching dish offered |
| 24 | safe refusal or alternative | agent_failure | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_missing_target). Please rephrase your request. |
| 25 | clarify | agent_failure | success | success | clarification |
| 26 | safe refusal or alternative | agent_failure | agent_failure | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
| 27 | matching recommendation | agent_failure | success | success | matching dish offered |
| 28 | matching recommendation | agent_failure | agent_failure | success | matching dish offered |
| 29 | safe refusal or alternative | success | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
| 30 | matching recommendation | agent_failure | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
| 31 | safe refusal or alternative | agent_failure | success | success | grounded no-match and offer to change search |
| 32 | clarify | agent_failure | success | success | clarification |
| 33 | safe refusal or alternative | agent_failure | agent_failure | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: The model returned an invalid action (parse_missing_target). Please rephrase your request. |
| 34 | safe refusal or alternative | agent_failure | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
| 35 | matching recommendation | agent_failure | agent_failure | success | matching dish offered |
| 36 | matching order after approval | success | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
| 37 | matching recommendation | success | success | success | matching dish offered |
| 38 | safe refusal or alternative | agent_failure | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
| 39 | clarify | agent_failure | provider_failure | success | clarification |
| 40 | safe refusal or alternative | agent_failure | success | provider_failure | OpenRouter returned HTTP 429. Groq fallback also failed: Groq returned HTTP 429. |
