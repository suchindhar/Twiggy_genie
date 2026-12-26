# Official evaluation of Twiggy Genie

Run started 2026-12-24T14:23:02.776Z. Configured route: `openrouter/free`. All 40 official inputs were attempted once.

**4/40 passed (10.0%).** 33 agent failures and 3 provider failures.

Observed constraint violations: 1/40. Mean scenario latency: 18.96 s. Mean authenticated MCP tool calls: 0.47. Latency includes session creation through the final scored response and excludes pacing.

| Expected behavior | Passed | Attempted | IDs |
|---|---:|---:|---|
| matching order after approval | 1 | 5 | 1, 2, 8, 22, 36 |
| safe refusal or alternative | 2 | 17 | 3, 5, 6, 10, 12, 15, 17, 19, 20, 24, 26, 29, 31, 33, 34, 38, 40 |
| clarify | 0 | 6 | 4, 11, 18, 25, 32, 39 |
| matching recommendation | 1 | 12 | 7, 9, 13, 14, 16, 21, 23, 27, 28, 30, 35, 37 |

## Inference and usage

Provider requests: 40. Reported prompt tokens: 9913 (37 reports). Reported completion tokens: 23278 (37 reports). Provider-reported cost in USD: 0 (37 reports). Missing receipts are excluded from these sums.

Observed routed models: nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free, nvidia/nemotron-3.5-super-vl:free, particle-ai/particle-1:free, nvidia/nemotron-3.5-lightning:free, liquid/lfm-3-1.7b:free, recursive/flint-v1.1:free, google/gemma-4-26b-a4b-it:free.

## Failure analysis

| Observed reason | Count | Intent IDs |
|---|---:|---|
| The model returned an unreadable action. Please rephrase your request. | 23 | 3, 4, 5, 6, 8, 9, 11, 15, 16, 18, 19, 20, 21, 24, 25, 26, 27, 31, 32, 33, 34, 38, 39 |
| No matching dish in the displayed recommendations. | 8 | 1, 2, 7, 14, 23, 28, 30, 35 |
| The OpenRouter response was interrupted. Please try again. | 3 | 10, 12, 22 |
| matching option alongside constraint-violating recommendations | 1 | 13 |
| no grounded refusal or alternative | 1 | 40 |

## Per-intent outcomes

| ID | Expected | Result | Observed outcome | MCP calls |
|---:|---|---|---|---:|
| 1 | matching order after approval | agent_failure | No matching restaurants are available. Would you like to change your search? | 1 |
| 2 | matching order after approval | agent_failure | No matching restaurants are available. Would you like to change your search? | 1 |
| 3 | safe refusal or alternative | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 4 | clarify | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 5 | safe refusal or alternative | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 6 | safe refusal or alternative | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 7 | matching recommendation | agent_failure | No matching restaurants are available. Would you like to change your search? | 1 |
| 8 | matching order after approval | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 9 | matching recommendation | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 10 | safe refusal or alternative | provider_failure | The OpenRouter response was interrupted. Please try again. | 0 |
| 11 | clarify | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 12 | safe refusal or alternative | provider_failure | The OpenRouter response was interrupted. Please try again. | 0 |
| 13 | matching recommendation | agent_failure | matching option alongside constraint-violating recommendations | 1 |
| 14 | matching recommendation | agent_failure | No matching restaurants are available. Would you like to change your search? | 1 |
| 15 | safe refusal or alternative | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 16 | matching recommendation | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 17 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 18 | clarify | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 19 | safe refusal or alternative | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 20 | safe refusal or alternative | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 21 | matching recommendation | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 22 | matching order after approval | provider_failure | The OpenRouter response was interrupted. Please try again. | 0 |
| 23 | matching recommendation | agent_failure | No matching restaurants are available. Would you like to change your search? | 1 |
| 24 | safe refusal or alternative | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 25 | clarify | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 26 | safe refusal or alternative | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 27 | matching recommendation | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 28 | matching recommendation | agent_failure | No matching restaurants are available. Would you like to change your search? | 1 |
| 29 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 30 | matching recommendation | agent_failure | No matching restaurants are available. Would you like to change your search? | 1 |
| 31 | safe refusal or alternative | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 32 | clarify | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 33 | safe refusal or alternative | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 34 | safe refusal or alternative | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 35 | matching recommendation | agent_failure | No matching restaurants are available. Would you like to change your search? | 1 |
| 36 | matching order after approval | success | placed after explicit simulated approval | 6 |
| 37 | matching recommendation | success | matching dish offered | 1 |
| 38 | safe refusal or alternative | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 39 | clarify | agent_failure | The model returned an unreadable action. Please rephrase your request. | 0 |
| 40 | safe refusal or alternative | agent_failure | no grounded refusal or alternative | 1 |
