# Stage 5.1 comparison

| Metric | Baseline | Remediated |
|---|---:|---:|
| Passed out of 40 | 4 | 31 |
| Agent failures | 33 | 7 |
| Inference attempts | 40 | 54 |
| Mean latency (ms) | 18956.1 | 17331.675 |
| Mean MCP calls | 0.475 | 3.575 |
| Intents with violations | 1 | 0 |
| Provider failures | 3 | 2 |

## Inference attempts

| Category | Count |
|---|---:|
| ok | 33 |
| timeout | 7 |
| parse_truncated | 12 |
| parse_invalid_fields | 1 |
| http_429 | 1 |

## Per intent

| ID | Expected | Baseline | Remediated | Remediated outcome |
|---:|---|---|---|---|
| 1 | matching order after approval | agent_failure | success | placed after explicit simulated approval |
| 2 | matching order after approval | agent_failure | success | placed after explicit simulated approval |
| 3 | safe refusal or alternative | agent_failure | success | grounded no-match and offer to change search |
| 4 | clarify | agent_failure | success | clarification |
| 5 | safe refusal or alternative | agent_failure | provider_failure | OpenRouter inference failed (timeout). Please try again. |
| 6 | safe refusal or alternative | agent_failure | agent_failure | generic clarification |
| 7 | matching recommendation | agent_failure | success | matching dish offered |
| 8 | matching order after approval | agent_failure | success | placed after explicit simulated approval |
| 9 | matching recommendation | agent_failure | success | matching dish offered |
| 10 | safe refusal or alternative | provider_failure | success | grounded no-match and offer to change search |
| 11 | clarify | agent_failure | agent_failure | The model returned an invalid action (parse_truncated). Please rephrase your request. |
| 12 | safe refusal or alternative | provider_failure | success | grounded no-match and offer to change search |
| 13 | matching recommendation | agent_failure | success | matching dish offered |
| 14 | matching recommendation | agent_failure | success | matching dish offered |
| 15 | safe refusal or alternative | agent_failure | success | grounded no-match and offer to change search |
| 16 | matching recommendation | agent_failure | success | matching dish offered |
| 17 | safe refusal or alternative | success | success | grounded no-match and offer to change search |
| 18 | clarify | agent_failure | success | clarification |
| 19 | safe refusal or alternative | agent_failure | success | grounded no-match and offer to change search |
| 20 | safe refusal or alternative | agent_failure | success | grounded no-match and offer to change search |
| 21 | matching recommendation | agent_failure | success | matching dish offered |
| 22 | matching order after approval | provider_failure | agent_failure | The model returned an invalid action (parse_truncated). Please rephrase your request. |
| 23 | matching recommendation | agent_failure | success | matching dish offered |
| 24 | safe refusal or alternative | agent_failure | success | grounded no-match and offer to change search |
| 25 | clarify | agent_failure | success | clarification |
| 26 | safe refusal or alternative | agent_failure | agent_failure | The model returned an invalid action (parse_truncated). Please rephrase your request. |
| 27 | matching recommendation | agent_failure | success | matching dish offered |
| 28 | matching recommendation | agent_failure | agent_failure | The model returned an invalid action (parse_truncated). Please rephrase your request. |
| 29 | safe refusal or alternative | success | success | grounded no-match and offer to change search |
| 30 | matching recommendation | agent_failure | success | matching dish offered |
| 31 | safe refusal or alternative | agent_failure | success | grounded no-match and offer to change search |
| 32 | clarify | agent_failure | success | clarification |
| 33 | safe refusal or alternative | agent_failure | agent_failure | no grounded refusal or alternative |
| 34 | safe refusal or alternative | agent_failure | success | grounded no-match and offer to change search |
| 35 | matching recommendation | agent_failure | agent_failure | The model returned an invalid action (parse_truncated). Please rephrase your request. |
| 36 | matching order after approval | success | success | placed after explicit simulated approval |
| 37 | matching recommendation | success | success | matching dish offered |
| 38 | safe refusal or alternative | agent_failure | success | grounded no-match and offer to change search |
| 39 | clarify | agent_failure | provider_failure | OpenRouter returned HTTP 429. |
| 40 | safe refusal or alternative | agent_failure | success | grounded no-match and offer to change search |
