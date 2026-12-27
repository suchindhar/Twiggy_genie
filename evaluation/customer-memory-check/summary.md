# Official evaluation of Twiggy Genie

Run started 2026-12-27T09:23:57.337Z. Configured route: `hybrid (deterministic planner first); LLM: none`. All 40 official inputs were attempted once.

**40/40 passed (100.0%).** 0 agent failures and 0 provider failures.

Observed constraint violations: 0/40. Mean scenario latency: 0.29 s. Mean authenticated MCP tool calls: 6.55. Latency includes session creation through the final scored response and excludes pacing.

| Expected behavior | Passed | Attempted | IDs |
|---|---:|---:|---|
| matching order after approval | 5 | 5 | 1, 2, 8, 22, 36 |
| safe refusal or alternative | 17 | 17 | 3, 5, 6, 10, 12, 15, 17, 19, 20, 24, 26, 29, 31, 33, 34, 38, 40 |
| clarify | 6 | 6 | 4, 11, 18, 25, 32, 39 |
| matching recommendation | 12 | 12 | 7, 9, 13, 14, 16, 21, 23, 27, 28, 30, 35, 37 |

## Inference and usage

Provider requests: 0. Reported prompt tokens: unknown (0 reports). Reported completion tokens: unknown (0 reports). Provider-reported cost in USD: unknown (0 reports). Missing receipts are excluded from these sums.

Observed routed models: . A null model means the provider did not identify a model for that attempt.

## Failure analysis

| Observed reason | Count | Intent IDs |
|---|---:|---|

## Per-intent outcomes

| ID | Expected | Result | Observed outcome | MCP calls |
|---:|---|---|---|---:|
| 1 | matching order after approval | success | placed after explicit simulated approval | 10 |
| 2 | matching order after approval | success | placed after explicit simulated approval | 15 |
| 3 | safe refusal or alternative | success | explained refusal with 12 safe alternatives | 6 |
| 4 | clarify | success | clarification | 0 |
| 5 | safe refusal or alternative | success | explained refusal, offered to change search | 1 |
| 6 | safe refusal or alternative | success | explained refusal, offered to change search | 1 |
| 7 | matching recommendation | success | matching dish offered | 19 |
| 8 | matching order after approval | success | placed after explicit simulated approval | 10 |
| 9 | matching recommendation | success | matching dish offered | 9 |
| 10 | safe refusal or alternative | success | explained refusal, offered to change search | 1 |
| 11 | clarify | success | clarification | 0 |
| 12 | safe refusal or alternative | success | explained refusal with 3 safe alternatives | 3 |
| 13 | matching recommendation | success | matching dish offered | 6 |
| 14 | matching recommendation | success | matching dish offered | 16 |
| 15 | safe refusal or alternative | success | explained refusal, offered to change search | 1 |
| 16 | matching recommendation | success | matching dish offered | 11 |
| 17 | safe refusal or alternative | success | explained refusal with 12 safe alternatives | 6 |
| 18 | clarify | success | clarification | 0 |
| 19 | safe refusal or alternative | success | explained refusal with 9 safe alternatives | 5 |
| 20 | safe refusal or alternative | success | explained refusal, offered to change search | 1 |
| 21 | matching recommendation | success | matching dish offered | 17 |
| 22 | matching order after approval | success | placed after explicit simulated approval | 10 |
| 23 | matching recommendation | success | matching dish offered | 11 |
| 24 | safe refusal or alternative | success | explained refusal with 12 safe alternatives | 6 |
| 25 | clarify | success | clarification | 0 |
| 26 | safe refusal or alternative | success | explained refusal with 3 safe alternatives | 3 |
| 27 | matching recommendation | success | matching dish offered | 4 |
| 28 | matching recommendation | success | matching dish offered | 15 |
| 29 | safe refusal or alternative | success | explained refusal, offered to change search | 1 |
| 30 | matching recommendation | success | matching dish offered | 10 |
| 31 | safe refusal or alternative | success | explained refusal with 12 safe alternatives | 6 |
| 32 | clarify | success | clarification | 0 |
| 33 | safe refusal or alternative | success | explained refusal with 12 safe alternatives | 6 |
| 34 | safe refusal or alternative | success | explained refusal, offered to change search | 1 |
| 35 | matching recommendation | success | matching dish offered | 20 |
| 36 | matching order after approval | success | placed after explicit simulated approval | 11 |
| 37 | matching recommendation | success | matching dish offered | 13 |
| 38 | safe refusal or alternative | success | explained refusal with 11 safe alternatives | 6 |
| 39 | clarify | success | clarification | 0 |
| 40 | safe refusal or alternative | success | explained refusal, offered to change search | 1 |
