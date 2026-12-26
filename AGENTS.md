# Project rules

## What we are building
A coding practice web app. See PLAN.md for the phases.

## Stack
- client/: React + Vite, React Router, Monaco Editor
- server/: Node + Express (MVC folders: models, controllers, routes), MongoDB + Mongoose
- Realtime: Socket.IO + Yjs
- AI: called only from the server (`GEMINI_API_KEY` for question import/tests/warm-ups; one shared `GROQ_API_KEY`, `GROQ_MODEL`, and `AI_HELP_DAILY_LIMIT` for hints and explanations); keys live only in `server/.env` and are never entered by or exposed to users
- User language: JavaScript only (version 1)

## How to work
- Do ONE phase of PLAN.md at a time, then stop and tell me how to test it.
- Keep files small and readable. I am learning MERN, so comment the non-obvious parts.
- Ask before adding a library that PLAN.md does not mention.

## Hard rules
- Never run user, AI-written, or reference solution code on the server. Run all user and reference code only in a browser Web Worker with a 3 second timeout.
- Reference solutions may reach the browser (so they can run in a Web Worker). Never send any reference solution to Groq (the hint/explanation AI).
- Hints and explanations use Groq only (locally and deployed) and never fall back to Gemini. Enforce `AI_HELP_DAILY_LIMIT` per user (saved results do not count).
- Never commit .env.
- UI: dark, VS Code style, coral accents.
