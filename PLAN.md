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
Build: server route with 3 levels: (1) which idea to think about, (2) the approach in words, (3) pseudocode outline with gaps. The system prompt forbids full code, and the server removes any code blocks from replies.
Done when: asking "just give me the answer" still returns only a hint.

## Phase 7: Easier question fallback
Build: after all 3 hints and another failed submit, offer the linked easier problem (only if verified; if unverified, do not offer it and allow a retry). Keep easier problems hidden until offered here, and never make an easier problem for an easier problem. After solving it, show "Back to the original".

## Phase 8: Explanation after success
Build: unlocked only when all tests pass. Show the idea, step-by-step algorithm, time and space complexity, and a dry run of one example in the Phase 3 player. Save it with the attempt.

## Phase 9: Study together
Build: room link for two people, shared editor with Yjs, live cursors, and a shared notepad either person can open to explain the solution. Save the notepad to both histories.
Done when: two browser windows stay in sync and a refresh keeps the text.

## Phase 10: Polish and deploy
Build: empty and error states, rate limit on the hint route, mobile layout for reading, deploy, README with screenshots.
