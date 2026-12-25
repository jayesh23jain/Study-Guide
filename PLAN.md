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
6. Gets the expected output for custom input by running the reference solution (on the server for reviewed built-in problems, or in a browser Web Worker for imported/AI-written solutions — never run user or AI-written code on the server).

Types for version 1: int, string, boolean, int[], string[], int[][]. Add linked list and tree later.

## Phase 0: Setup
Build: client and server folders, MongoDB connection, a health route, dark layout with navigation.
Done when: the page shows "server connected".

## Phase 1: Problems and code editor
Build: Problem model (statement, functionName, params, constraints, tests, referenceSolution, bruteForceSolution, inputGenerator, anyOrder, source, verificationStatus, concepts, easierProblem), seed script with 5 problems plus 1 easier problem for each, problem list, Monaco editor.
Done when: you can open a problem and type code.

## Phase 2: Test cases and running
Build: the input system above, Web Worker runner, Run (custom input) and Submit (all tests), console output and errors.
Done when: a correct solution passes, a wrong one shows expected vs actual, and an infinite loop stops after 3 seconds.

## Phase 2B: Import a question
Requires: AI API key configured in `server/.env` (AI is called only from the server).
Build:
- Paste any coding question as text.
- Server-side AI extracts the function name, typed params, examples, and constraints.
- Let the user add or edit constraints before saving.
- Server-side AI writes a reference solution, a brute-force solution, and an input generator.
- Run all three only in a browser Web Worker (never on the server).
- Verify the reference solution against the extracted examples and 200 random generated inputs against the brute-force solution; mark the problem `"unverified"` on any mismatch.
- Generated tests must obey the constraints; reject custom input that breaks constraints; regenerate tests whenever constraints change.
- Support `"any order"` answers (comparing outputs regardless of element order).
- *(Later: image and PDF upload.)*
Done when: pasting a question extracts its structure and constraints, verifies against examples + 200 random inputs in a Web Worker (or flags `"unverified"` on mismatch), rejects out-of-constraint custom input, and regenerates tests when constraints are edited.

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
Build: after all 3 hints and another failed submit, offer the linked easier problem. After solving it, show "Back to the original".

## Phase 8: Explanation after success
Build: unlocked only when all tests pass. Show the idea, step-by-step algorithm, time and space complexity, and a dry run of one example in the Phase 3 player. Save it with the attempt.

## Phase 9: Study together
Build: room link for two people, shared editor with Yjs, live cursors, and a shared notepad either person can open to explain the solution. Save the notepad to both histories.
Done when: two browser windows stay in sync and a refresh keeps the text.

## Phase 10: Polish and deploy
Build: empty and error states, rate limit on the hint route, mobile layout for reading, deploy, README with screenshots.
