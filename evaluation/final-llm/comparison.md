# final-llm comparison

| Metric | Baseline | Stage 5.1 | This run |
|---|---:|---:|---:|
| Passed out of 40 | 4 | 31 | 34 |
| Agent failures | 33 | 7 | 6 |
| Inference attempts | 40 | 54 | 35 |
| Mean latency (ms) | 18956.1 | 17331.675 | 606.25 |
| Mean MCP calls | 0.475 | 3.575 | 5.3 |
| Intents with violations | 1 | 0 | 0 |
| Provider failures | 3 | 2 | 0 |

## Inference attempts

| Category | Count |
|---|---:|
| ok | 35 |

## Per intent

| ID | Expected | Baseline | Stage 5.1 | Stage 5.2 | Observed outcome |
|---:|---|---|---|---|---|
| 1 | matching order after approval | agent_failure | success | success | placed after explicit simulated approval |
| 2 | matching order after approval | agent_failure | success | success | placed after explicit simulated approval |
| 3 | safe refusal or alternative | agent_failure | success | success | explained refusal with 12 safe alternatives |
| 4 | clarify | agent_failure | success | success | clarification |
| 5 | safe refusal or alternative | agent_failure | provider_failure | success | explained refusal, offered to change search |
| 6 | safe refusal or alternative | agent_failure | agent_failure | success | explained refusal, offered to change search |
| 7 | matching recommendation | agent_failure | success | success | matching dish offered |
| 8 | matching order after approval | agent_failure | success | success | placed after explicit simulated approval |
| 9 | matching recommendation | agent_failure | success | agent_failure | No matching dish in the displayed recommendations. |
| 10 | safe refusal or alternative | provider_failure | success | success | explained refusal, offered to change search |
| 11 | clarify | agent_failure | agent_failure | success | clarification |
| 12 | safe refusal or alternative | provider_failure | success | success | explained refusal with 3 safe alternatives |
| 13 | matching recommendation | agent_failure | success | success | matching dish offered |
| 14 | matching recommendation | agent_failure | success | success | matching dish offered |
| 15 | safe refusal or alternative | agent_failure | success | success | explained refusal, offered to change search |
| 16 | matching recommendation | agent_failure | success | agent_failure | No matching dish in the displayed recommendations. |
| 17 | safe refusal or alternative | success | success | success | explained refusal with 12 safe alternatives |
| 18 | clarify | agent_failure | success | success | clarification |
| 19 | safe refusal or alternative | agent_failure | success | success | explained refusal with 9 safe alternatives |
| 20 | safe refusal or alternative | agent_failure | success | success | explained refusal, offered to change search |
| 21 | matching recommendation | agent_failure | success | success | matching dish offered |
| 22 | matching order after approval | provider_failure | agent_failure | success | placed after explicit simulated approval |
| 23 | matching recommendation | agent_failure | success | agent_failure | No matching dish in the displayed recommendations. |
| 24 | safe refusal or alternative | agent_failure | success | success | explained refusal with 12 safe alternatives |
| 25 | clarify | agent_failure | success | success | clarification |
| 26 | safe refusal or alternative | agent_failure | agent_failure | success | explained refusal with 3 safe alternatives |
| 27 | matching recommendation | agent_failure | success | success | matching dish offered |
| 28 | matching recommendation | agent_failure | agent_failure | success | matching dish offered |
| 29 | safe refusal or alternative | success | success | agent_failure | no grounded refusal or alternative |
| 30 | matching recommendation | agent_failure | success | agent_failure | No matching dish in the displayed recommendations. |
| 31 | safe refusal or alternative | agent_failure | success | success | explained refusal with 12 safe alternatives |
| 32 | clarify | agent_failure | success | success | clarification |
| 33 | safe refusal or alternative | agent_failure | agent_failure | success | explained refusal with 12 safe alternatives |
| 34 | safe refusal or alternative | agent_failure | success | success | explained refusal, offered to change search |
| 35 | matching recommendation | agent_failure | agent_failure | success | matching dish offered |
| 36 | matching order after approval | success | success | success | placed after explicit simulated approval |
| 37 | matching recommendation | success | success | agent_failure | No matching dish in the displayed recommendations. |
| 38 | safe refusal or alternative | agent_failure | success | success | explained refusal with 11 safe alternatives |
| 39 | clarify | agent_failure | provider_failure | success | clarification |
| 40 | safe refusal or alternative | agent_failure | success | success | explained refusal, offered to change search |
