# Project rules

## What we are building
A coding practice web app. See PLAN.md for the phases.

## Stack
- client/: React + Vite, React Router, Monaco Editor
- server/: Node + Express (MVC folders: models, controllers, routes), MongoDB + Mongoose
- Realtime: Socket.IO + Yjs
- AI: called only from the server; API key in server/.env
- User language: JavaScript only (version 1)

## How to work
- Do ONE phase of PLAN.md at a time, then stop and tell me how to test it.
- Keep files small and readable. I am learning MERN, so comment the non-obvious parts.
- Ask before adding a library that PLAN.md does not mention.

## Hard rules
- Never run user or AI-written code on the server. Run it in a browser Web Worker with a 3 second timeout.
- Exception: built-in problem reference solutions may run on the server only after I have reviewed them.
- Never send a built-in problem's reference solution to the browser. Reference solutions of imported questions may reach the browser (so they can run in a Web Worker).
- Never send any reference solution to the hint AI.
- Never commit .env.
- UI: dark, VS Code style, coral accents.
