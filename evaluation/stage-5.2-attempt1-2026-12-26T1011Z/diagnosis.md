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

The Stage 5.2 free route rejected requests before model selection. An independent minimal diagnostic reported `free-models-per-day`, zero remaining requests and a reset at 2026-12-27 00:00 UTC (05:30 IST). No credentials or raw provider bodies are stored here. The live evaluation began with Retry-After support. The provider supplied the daily reset through X-RateLimit-Reset instead, so support for that header was added after the run had started and verified locally. Its effect on retry counts is not reflected in this run. The quota prevented verification of live model behavior, commerce execution and retained successes.
