# Baseline diagnosis

The baseline stored neither raw response content, validation issues nor finish reasons. The following are all the failed parse cases in the baseline JSON and CSV. A null plan establishes that validation failed. Hitting the token cap is evidence consistent with truncation, not proof of the exact syntax returned.

| ID | Routed model | Completion tokens | Reached cap |
|---:|---|---:|---|
| 3 | nvidia/nemotron-3.5-super-vl:free | 387 | No |
| 4 | particle-ai/particle-1:free | 75 | No |
| 5 | nvidia/nemotron-3.5-super-vl:free | 1024 | Yes |
| 6 | nvidia/nemotron-3.5-lightning:free | 1024 | Yes |
| 8 | liquid/lfm-3-1.7b:free | 1024 | Yes |
| 9 | liquid/lfm-3-1.7b:free | 1024 | Yes |
| 11 | nvidia/nemotron-3.5-super-vl:free | 708 | No |
| 15 | recursive/flint-v1.1:free | 1024 | Yes |
| 16 | liquid/lfm-3-1.7b:free | 1024 | Yes |
| 18 | google/gemma-4-26b-a4b-it:free | 21 | No |
| 19 | particle-ai/particle-1:free | 231 | No |
| 20 | nvidia/nemotron-3.5-lightning:free | 1024 | Yes |
| 21 | liquid/lfm-3-1.7b:free | 1024 | Yes |
| 24 | nvidia/nemotron-3.5-lightning:free | 1024 | Yes |
| 25 | nvidia/nemotron-3.5-lightning:free | 1024 | Yes |
| 26 | liquid/lfm-3-1.7b:free | 1024 | Yes |
| 27 | recursive/flint-v1.1:free | 1024 | Yes |
| 31 | nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | 1024 | Yes |
| 32 | nvidia/nemotron-3.5-lightning:free | 1024 | Yes |
| 33 | recursive/flint-v1.1:free | 1024 | Yes |
| 34 | recursive/flint-v1.1:free | 1024 | Yes |
| 38 | recursive/flint-v1.1:free | 1024 | Yes |
| 39 | particle-ai/particle-1:free | 155 | No |

All six expected clarifications were among these parse failures. The old prompt listed actions without an action-specific wire schema. One catch block collapsed missing content, markdown wrapping, bad JSON, unknown actions and schema errors into the same UI message. The baseline cannot establish which of these occurred on a particular request.

| Feasible inventory miss | Literal query sent |
|---:|---|
| 1 | spicy veg |
| 2 | light jain lunch |
| 7 | vegetarian dinner without dairy |
| 14 | vegetarian dinner |
| 23 | jain gluten free |
| 28 | vegetarian dinner |
| 30 | jain gluten free |
| 35 | vegetarian dinner |

The search applied each phrase as a contiguous substring against catalogue fields. Dietary and allergy descriptors had already been applied to the user's profile. Requiring those words in the dish name excluded eligible dishes. Intent 1 also needed spice and ETA fields; price alone did not encode its constraints.

Intent 13 returned a search with neither query nor price limit. Genie used the ₹500 profile default and offered restaurant starting prices above the requested ₹150. The actual cap now comes from the utterance as well as the profile and plan. It is checked against total cost, including quantity and delivery fee.

| Interrupted response | Scenario latency (ms) |
|---:|---:|
| 10 | 60017 |
| 12 | 60013 |
| 22 | 60017 |

The three cases returned no usage receipt. The old code caught failures while reading the HTTP response body and mapped them to the same message. Their elapsed times closely match the 60,000 ms abort deadline. There is no retained provider-side evidence distinguishing downstream congestion, slow generation or a broken connection.

