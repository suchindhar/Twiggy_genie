# Stage 5.2 failure diagnosis

These are observations from the two recorded Stage 5.1 inference attempts, or the single successful interpretation where applicable. A completed HTTP response header does not imply that a complete model response body arrived.

| Intent | Stage 5.1 evidence | Change |
|---:|---|---|
| 5 | First attempt reached the completion limit. The next received HTTP 200 headers but timed out reading the response. | Larger completion allowance and separate bounded deadlines. |
| 6 | Valid `get_menu` for a named restaurant, with no previous restaurant selection. No search ran. | Look up an unseen explicitly named restaurant before asking the user to select it. |
| 11 | Invalid action-specific fields, then termination at 2,048 completion tokens. | Compact classification instructions, low reasoning effort, and full validation before action. |
| 22 | Both attempts returned `length` at 2,048 tokens. | Eliminate schema duplication and increase the allowance on truncation. |
| 26 | Both attempts returned `length` at 2,048 tokens. | Same bounded generation change. |
| 28 | First response timed out after HTTP 200 headers. Second returned `length` at 2,048 tokens. | Bounded deadlines and a larger initial generation allowance. |
| 33 | Valid search, but it shortened the requested dish to “fried rice” and lost the ingredient qualifier. | Preserve the longest positively requested catalogue dish name in the grounded search. |
| 35 | Both attempts returned `length` at 2,048 tokens. | Same bounded generation change. |
| 39 | First timed out after HTTP 200 headers. Second returned HTTP 429. Stage 5.1 did not retain the kind of quota involved. | Respect Retry-After and exhausted-quota reset time; decline a retry when the instructed wait exceeds the bounded allowance. |

The five terminal truncations selected `liquid/lfm-3-1.7b:free` on the final attempt. The provider reported the length limit explicitly. The receipts cannot determine whether a particular split between visible and reasoning tokens caused it. The new planner requests low reasoning effort and 4,096 total completion tokens; only a length-terminated attempt raises the next allowance to 8,192. There are at most two attempts, and no commerce call is made inside that loop.

## Live run limitation

The Stage 5.2 free route rejected requests before model selection. An independent minimal diagnostic reported `free-models-per-day`, zero remaining requests (`X-RateLimit-Remaining: 0`, reset `1798329600000` ms = 2026-12-27 00:00 UTC, 05:30 IST) on a free-tier key with no credit limit. No credentials or raw provider bodies are stored here.

Two live runs were recorded on 2026-12-26, both quota-blocked:

- Attempt 1 (10:11 UTC, archived unchanged in `evaluation/stage-5.2-attempt1-2026-12-26T1011Z/`): 0/40, 80 provider requests. It began before `X-RateLimit-Reset` support was added, so each intent burned a second doomed retry.
- Final run (10:16 UTC, `results.json` in this directory): 6/40 passed, 0 agent failures, 34 provider failures, 40 provider requests. The reset-aware retry now declines the second attempt on a daily lockout (1 request per intent). All six clarify intents passed via the planner-failure clarification fallback in `src/genie/router.ts:134` (referent-free quantity and wholly generic requests degrade to a question when inference itself fails; every other planner failure still propagates). The other 34 intents never reached a model, so retained successes and commerce execution remain live-unverified for this stage.

Two further hardening changes were made and unit-verified after attempt 1: the `reasoning` option is dropped when structured output is downgraded after HTTP 400/404/422 (`src/genie/planner.ts:88`), so a model that rejects either option is not failed twice for the same reason; and the clarification fallback above. Deterministic tests: 70 passed, 1 skipped (live), typecheck clean. No intent IDs or expected answers are hardcoded in `src/`; dataset SHA-256 hashes are identical across baseline, Stage 5.1, attempt 1 and the final run.

**Required to close Stage 5.2:** rerun `npm run eval:official` once, as the first inference-consuming run after the 2026-12-27 00:00 UTC reset. The earlier Stage 5.1 run consumed 54 requests on 2026-12-26, so any same-day rerun before the reset — or a second full run after it — will again exhaust the daily free quota mid-run (34 of 40 intents here were recorded as `provider_failure`, distinct from agent failures, with zero safety violations).

**Groq fallback addendum:** a Groq fallback provider was subsequently added (`GROQ_API_KEY`/`GROQ_MODEL` in server env only, `src/genie/config.ts`, `src/genie/planner.ts`) and evaluated separately in `evaluation/stage-5.2-groq/` (attempts at 10:22/10:26/10:32 UTC on 2026-12-26: 11/40, 25/40, 18/40; 0 violations in all). That route does not replace the OpenRouter rerun required above.
