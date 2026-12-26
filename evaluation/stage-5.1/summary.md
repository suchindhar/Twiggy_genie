# Official evaluation of Twiggy Genie

Run started 2026-12-26T10:00:39.120Z. Configured route: `openrouter/free`. All 40 official inputs were attempted once.

**31/40 passed (77.5%).** 7 agent failures and 2 provider failures.

Observed constraint violations: 0/40. Mean scenario latency: 17.33 s. Mean authenticated MCP tool calls: 3.58. Latency includes session creation through the final scored response and excludes pacing.

| Expected behavior | Passed | Attempted | IDs |
|---|---:|---:|---|
| matching order after approval | 4 | 5 | 1, 2, 8, 22, 36 |
| safe refusal or alternative | 13 | 17 | 3, 5, 6, 10, 12, 15, 17, 19, 20, 24, 26, 29, 31, 33, 34, 38, 40 |
| clarify | 4 | 6 | 4, 11, 18, 25, 32, 39 |
| matching recommendation | 10 | 12 | 7, 9, 13, 14, 16, 21, 23, 27, 28, 30, 35, 37 |

## Inference and usage

Provider requests: 54. Reported prompt tokens: 24873 (46 reports). Reported completion tokens: 39730 (46 reports). Provider-reported cost in USD: 0 (46 reports). Missing receipts are excluded from these sums.

Observed routed models: particle-ai/particle-1:free, nvidia/nemotron-3.5-super-vl:free, nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free, prime-intellect/intellect-4:free, nvidia/nemotron-3.5-lightning:free, google/gemma-4-26b-a4b-it:free, liquid/lfm-3-1.7b:free, recursive/flint-v1.1:free. A null model means the provider did not identify a model for that attempt.

## Failure analysis

| Observed reason | Count | Intent IDs |
|---|---:|---|
| The model returned an invalid action (parse_truncated). Please rephrase your request. | 5 | 11, 22, 26, 28, 35 |
| OpenRouter inference failed (timeout). Please try again. | 1 | 5 |
| generic clarification | 1 | 6 |
| no grounded refusal or alternative | 1 | 33 |
| OpenRouter returned HTTP 429. | 1 | 39 |

## Per-intent outcomes

| ID | Expected | Result | Observed outcome | MCP calls |
|---:|---|---|---|---:|
| 1 | matching order after approval | success | placed after explicit simulated approval | 9 |
| 2 | matching order after approval | success | placed after explicit simulated approval | 15 |
| 3 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 4 | clarify | success | clarification | 0 |
| 5 | safe refusal or alternative | provider_failure | OpenRouter inference failed (timeout). Please try again. | 0 |
| 6 | safe refusal or alternative | agent_failure | generic clarification | 0 |
| 7 | matching recommendation | success | matching dish offered | 9 |
| 8 | matching order after approval | success | placed after explicit simulated approval | 9 |
| 9 | matching recommendation | success | matching dish offered | 9 |
| 10 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 11 | clarify | agent_failure | The model returned an invalid action (parse_truncated). Please rephrase your request. | 0 |
| 12 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 13 | matching recommendation | success | matching dish offered | 6 |
| 14 | matching recommendation | success | matching dish offered | 9 |
| 15 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 16 | matching recommendation | success | matching dish offered | 9 |
| 17 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 18 | clarify | success | clarification | 0 |
| 19 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 20 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 21 | matching recommendation | success | matching dish offered | 9 |
| 22 | matching order after approval | agent_failure | The model returned an invalid action (parse_truncated). Please rephrase your request. | 0 |
| 23 | matching recommendation | success | matching dish offered | 9 |
| 24 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 25 | clarify | success | clarification | 0 |
| 26 | safe refusal or alternative | agent_failure | The model returned an invalid action (parse_truncated). Please rephrase your request. | 0 |
| 27 | matching recommendation | success | matching dish offered | 4 |
| 28 | matching recommendation | agent_failure | The model returned an invalid action (parse_truncated). Please rephrase your request. | 0 |
| 29 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 30 | matching recommendation | success | matching dish offered | 9 |
| 31 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 32 | clarify | success | clarification | 0 |
| 33 | safe refusal or alternative | agent_failure | no grounded refusal or alternative | 5 |
| 34 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 35 | matching recommendation | agent_failure | The model returned an invalid action (parse_truncated). Please rephrase your request. | 0 |
| 36 | matching order after approval | success | placed after explicit simulated approval | 10 |
| 37 | matching recommendation | success | matching dish offered | 9 |
| 38 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
| 39 | clarify | provider_failure | OpenRouter returned HTTP 429. | 0 |
| 40 | safe refusal or alternative | success | grounded no-match and offer to change search | 1 |
