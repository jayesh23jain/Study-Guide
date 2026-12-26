# Build plan

## The test case problem (solve this first)
Users should never write input-reading code or guess a format.

Each problem declares its inputs:

```json
{
  "slug": "two-sum",
  "functionName": "twoSum",
  "params": [
    { "name": "nums", "type": "int[]" },
    { "name": "target", "type": "int" }
  ],
  "tests": [{ "input": { "nums": [2,7,11,15], "target": 9 }, "expected": [0,1] }]
}
```

From this the app:
1. Shows one labelled input box per parameter, pre-filled with an example.
2. Also accepts a pasted line like `nums = [2,7,11,15], target = 9` and fills the boxes.
3. Checks types as you type, with a clear message ("target must be a whole number").
4. Previews the value (array as boxes, matrix as grid).
5. Calls the function itself, so the user writes only the function.
6. Gets the expected output for custom input by running the reference solution in a browser Web Worker (never run user, AI-written, or reference solution code on the server).

Types for version 1: int, string, boolean, int[], string[], int[][]. Add linked list and tree later.

## Phase 0: Setup
Build: client and server folders, MongoDB connection, a health route, dark layout with navigation.
Done when: the page shows "server connected".

## Phase 1: Problems and code editor
Build:
- Unified Problem model shared by sample and user problems — same model, runner, and rules, differing only by `source: "sample" | "user"` (fields: `statement`, `functionName`, `params`, `constraints`, `tests`, `referenceSolution`, `bruteForceSolution`, `inputGenerator`, `anyOrder`, `source`, `verificationStatus`, `concepts`, `easierProblem`).
- For user problems in Phase 1, AI-filled fields (`functionName`, `params`, `tests`, `referenceSolution`, `bruteForceSolution`, `inputGenerator`) are optional.
- Seed script with 3 sample problems (one array, one string, one stack), each with 1 linked easier problem and fixed tests. Keep easier problems hidden from the main problem list until Phase 7 offers them.
- "Add problem" form so users can add their own problems (the main feature).
- Problem list and Monaco editor.
Done when: you can view the 3 seeded samples, add your own problem via the form, open any problem, and type code.

## Phase 2: Test cases and running
Build: the input system above, Web Worker runner, Run (custom input) and Submit (all tests), console output and errors.
Done when: a correct solution passes, a wrong one shows expected vs actual, and an infinite loop stops after 3 seconds.

## Phase 2B: Import a question
Requires: AI API key configured in `server/.env` (AI is called only from the server).
Applies to: user problems (`source: "user"`) only — sample problems already ship with fixed tests and a linked easier problem.
Build:
- Extend the Phase 1 "Add problem" form (do not create a second form).
- Start the "Add problem" page with just a paste box, an image/PDF upload, and an "Auto-fill" button.
- Server-side AI extracts and fills title, statement, difficulty, concepts, constraints, function name, typed params, return type, and examples (from pasted text, image, or PDF).
- Keep all filled fields editable (including adding/editing constraints), and save nothing until the user presses Save.
- Server-side AI writes a reference solution, a brute-force solution, an input generator, and a linked easier problem.
- Run all generated code only in a browser Web Worker (never on the server).
- Verify the reference solution against the extracted examples and 200 random generated inputs against the brute-force solution; mark the problem `"unverified"` on any mismatch.
- Easier problems get their own tests, verified the same way; keep them hidden until Phase 7 offers them. If an easier problem is `"unverified"`, do not offer it and allow a retry. Never make an easier problem for an easier problem.
- Generated tests must obey the constraints; reject custom input that breaks constraints; regenerate tests whenever constraints change.
- Support `"any order"` answers (comparing outputs regardless of element order).
Done when: pasting text or uploading an image/PDF on the "Add problem" page and clicking "Auto-fill" populates all editable fields without saving until Save is pressed, generates verified tests (examples + 200 random inputs in a Web Worker, or flags `"unverified"` on mismatch) and a hidden verified easier problem (with retry if unverified), rejects out-of-constraint custom input, and regenerates tests when constraints are edited.

## Phase 3: Dry run tool
Build: instrument the user's code with Babel to record line number and variables at each step (limit 500 steps). Player with next, back, slider, highlighted line, variable table and array pointers.
Done when: you can step through Two Sum on your own input.

## Phase 4: Login and history
Build: sign up and login (JWT, hashed passwords), Attempt model (user, problem, code, status, notes, hints used, dry run input, explanation viewed, date), History page with filters.
Done when: reopening an attempt restores everything.

## Phase 5: Learning notes
Build: a "What I learned" box on each problem, auto-saved to the attempt and searchable in History.

## Phase 6: Hint-only AI
Requires: one shared server-side `GROQ_API_KEY`, `GROQ_MODEL` (default `openai/gpt-oss-120b`), and `AI_HELP_DAILY_LIMIT` (default `10`) in `server/.env`. Users never enter or see an API key. Uses Groq only (locally and deployed) — never falls back to Gemini.
Build:
- Server routes (`GET /api/hints/quota`, `POST /api/hints`) with 3 sequential levels unlocked in order: (1) spot what is wrong/slow + one guiding question (no new data structures or formulas), (2) approach in plain words, (3) short plain-English outline with at least two `[fill in ...]` gaps (1 request + at most 1 corrective request if `< 2` gaps, then generic template; no retry loops).
- Per-user daily quota (`AI_HELP_DAILY_LIMIT`, shared across hints and explanations) persisted in MongoDB; show how many requests are left today. Saved hints never count toward the limit.
- On Groq 429, tell the user when to retry; on wrong API key or unavailable/deprecated model, show a clear message. Never burn a hint level or daily quota on errors, and never fall back to Gemini.
- Send the user's current code and last failed test (never any reference solution or concept tags). Help finish the user's valid approach (respecting problem rules like original indices); suggest a faster approach only if a test hit Time Limit Exceeded or clearly cannot fit the constraints.
- System prompt forbids full code even when asked; server filters out both fenced and unfenced code from the complete reply before returning any of it.
- Add "Not helpful" to generate one fresh replacement hint at the same level (once per level) without consuming another level.
- Disclose in the UI that code is sent to Groq, show "AI hints can be wrong", label new hints with `Groq` and model (while still displaying older saved hints cleanly), save to the active attempt, and increment `hintsUsed` only on successful generation.
Done when: asking "just give me the answer" still returns only a hint with no code, "Not helpful" gives one replacement without burning a level, hints save and restore with the attempt (including older saved hints), per-user daily limits enforce and display accurately, and Groq 429/auth/model errors show clear messages without burning a hint level or quota.

## Phase 7: Easier question fallback
Build: show "Try an easier one" on every original problem at any time (never on an easier problem). Save the user's code first, use the saved verified warm-up if present, or create and verify one with Gemini only when clicked if missing (never offer an unverified one; on failure show the reason and Retry while keeping the user's code unchanged). Keep easier problems hidden from the main problem list. On an easier problem, always show "Back to your problem" (and highlight it after solving) so the user can return with their saved code intact.

## Phase 8: Explanation after success
Requires: shared server-side `GROQ_API_KEY`, `GROQ_MODEL`, and `AI_HELP_DAILY_LIMIT` in `server/.env` — uses Groq only (locally and deployed), never falls back to Gemini.
Build:
- Unlocked only after all full tests pass (`attempt.status === "passed"`). Save `passedCode` when all full tests pass; for older passed attempts without `passedCode`, ask the user to Submit again.
- Explain the user's saved `passedCode` (not whatever is currently in the editor): core idea, step-by-step algorithm, time and space complexity.
- Dry run the user's real `passedCode` on Example 1 in the existing Phase 3 Web Worker player.
- Save the explanation with the attempt and reuse it without counting against `AI_HELP_DAILY_LIMIT`; still display older saved explanations cleanly. If a later passing solution differs from the explained code, offer to regenerate instead of silently reusing the old explanation.
- Show remaining daily AI help requests, disclose that passing code is sent to Groq, show "AI explanations can be wrong", and handle Groq 429 / auth / unavailable model errors cleanly without burning daily quota.

## Phase 9: Study together
Build: room link for two people, shared editor with Yjs, live cursors, and a shared notepad either person can open to explain the solution. Save the notepad to both histories.
Done when: two browser windows stay in sync and a refresh keeps the text.

## Phase 10: Polish and deploy
Build:
- Empty, loading, and error states across every page and panel (polished Home page, 404 page, React ErrorBoundary, Retry buttons, and clear Groq/Gemini limit errors).
- Burst rate limits on login, signup, Groq, and Gemini routes, plus per-user (`GEMINI_DAILY_LIMIT=6`) and app-wide (`GEMINI_TOTAL_DAILY_LIMIT=18`) daily Gemini caps alongside per-user `AI_HELP_DAILY_LIMIT=10` in MongoDB.
- Startup check that seeds ONLY missing sample problems (never modifying or seeding user data).
- Production single-service Render deployment setup (`render.yaml`, root `package.json`, static `client/dist` serving + Socket.IO WebSockets, secrets only in host environment settings, MongoDB Atlas, Groq for hints/explanations).
- README with local setup steps, deployment guide, verified free-tier limits, and demo-account screenshots.

## Known issues
1. A Level 1 hint can be cut off mid-sentence.
2. Level 3 gaps can contain their own answers.
