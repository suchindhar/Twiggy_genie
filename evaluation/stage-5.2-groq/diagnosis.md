# Stage 5.2 Groq fallback evaluation

Route: OpenRouter primary (`openrouter/free`, daily quota exhausted before model
selection on every intent) with Groq fallback (`openai/gpt-oss-20b`) after a
terminal OpenRouter failure. Groq uses `json_object` mode with the action
contract in the system prompt (Groq rejects the optional-property strict
`json_schema`), `max_completion_tokens`, and `reasoning_effort: "low"`.
Scores on this route are not directly comparable to the OpenRouter baseline
(4/40) or Stage 5.1 (31/40). Zero safety violations in every run; dataset
SHA-256 hashes identical across all runs.

| Run (UTC) | Code | Passed | Agent failures | Provider failures | Requests |
|---|---|---:|---:|---:|---:|
| Attempt 1, 10:22 | Groq fallback as first integrated | 11/40 | 20 | 9 | 80 |
| Attempt 2, 10:26 | + search-vs-clarify instructions, profile-city stripping | 25/40 | 0 | 15 | 94 |
| Attempt 3, 10:32 | + bounded parse-retry feedback (final code) | 18/40 | 2 | 20 | 85 |

Every run is preserved: attempts 1–2 in `stage-5.2-groq-attempt1-2026-12-26T1022Z/`
and `stage-5.2-groq-attempt2-2026-12-26T1026Z/`; attempt 3 (final code) in this
directory. Attempt 1's agent failures were mostly over-clarification by
`gpt-oss-20b` on concrete discovery requests; the instruction change fixed
that in attempt 2. Attempt 2's remaining failures were Groq parse-adherence
(`parse_missing_target`, `parse_invalid_fields`, `parse_invalid_schema`) and
Groq HTTP 429 throttling. Attempt 3's parse failures fell to 5 attempts and
its only agent failures were two search-grounding misses (intents 1 and 10),
but cumulative Groq quota was exhausted from intent 17 onward (24 Groq
HTTP 429 attempts), leaving 18/40 — a quota artefact, not a code regression.

Targeted Stage 5.1 failures closed on Groq in attempt 2: 5, 6, 11, 22, 28,
35, 39 passed (26 and 33 remained Groq-quota-blocked). Clarify intents passed
6/6 in every run, including via the planner-failure clarification fallback.

Deterministic verification on final code: 76 tests passed, 1 skipped (live),
`tsc --noEmit` clean. Credentials are read from server environment variables
only and appear nowhere in this repository. A clean single-run Groq score
requires a fresh Groq quota window (one full run, no same-day repeats), just
as the OpenRouter route requires a fresh UTC day.
