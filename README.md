# Study Guide — Coding Practice Workspace

[![CI](https://github.com/jayesh23jain/Study-Guide/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jayesh23jain/Study-Guide/actions/workflows/ci.yml)

A dark, VS Code-style MERN coding practice app built for learning JavaScript algorithms without boilerplate input parsing, with isolated browser execution, a visual step-by-step Dry Run debugger, hint-only AI tutoring powered by **Groq**, AI question import & test verification powered by **Gemini**, and real-time 2-person **Study Together** rooms powered by **Yjs + Socket.IO**.

---

## Screenshots (Demo Account)

### Problem Workspace & Groq Hint-Only AI
![Problem Workspace with Monaco Editor and Groq Hints](docs/screenshots/workspace-hints.png)

### Visual Dry Run Debugger
![Dry Run Debugger showing highlighted line and variable state](docs/screenshots/dry-run.png)

### Study Together (Yjs + Socket.IO Live Editor & Shared Notepad)
![Study Together room with live collaborative editing and shared notepad](docs/screenshots/study-together.png)

### History & Searchable Learning Notes
![History page with filters and searchable What I learned notes](docs/screenshots/history-notes.png)

---

## Key Features

- **Zero-boilerplate JavaScript runner (Browser Web Worker):**
  - Typed parameter inputs, constraint validation, custom input Run, and tiered Submit tests (including exact constraint max-length seed tests up to 1,000,000 items).
  - **Hard security rule:** All user, AI-written, and reference solution code runs **only** inside a browser Web Worker with a strict 3-second timeout — never on the server.
- **Add Your Own Questions (Gemini AI Import):**
  - Paste problem text or upload an image/PDF and click **Auto-fill** to populate editable fields without saving until you press **Save**.
  - Generates a reference solution, brute-force solution, and input generator, verifies them in the browser Web Worker against examples + 200 random inputs, and flags `"unverified"` on any mismatch.
- **Visual Dry Run Player:**
  - Instruments your code lazily in a Web Worker with Babel (500-step limit, 3s timeout) and steps through highlighted lines, variables, arrays, `Map`, `Set`, and recursive call stacks.
- **Hint-Only AI & Post-Solve Explanations (Groq Only):**
  - 3 sequential hint levels (Idea → Approach → Plain-English outline with `[fill in ...]` gaps), `"Not helpful"` single replacement per level, full-code filtering, and strict exclusion of reference solutions.
  - Unlocks an explanation + Example 1 Dry Run of your **saved passing code** after all full tests pass.
  - Uses **Groq only** (never falls back to Gemini), shows remaining daily requests (`AI_HELP_DAILY_LIMIT`), and never charges daily quota for saved results.
- **Easier Warm-Up Fallback:**
  - Every original problem offers **Try an easier one**, saving your code first and never offering an unverified warm-up.
- **Private Accounts, History & Learning Notes:**
  - JWT + bcrypt auth, private problems/attempts, `"What I learned"` auto-saved notes with conflict protection and History search.
- **Study Together (Yjs + Socket.IO):**
  - Private 2-person room links with live CRDT sync, thin non-covering partner cursors, a shared notepad saved to both histories, and host controls (remove guest, rotate link, delete room).

---

## Tech Stack

- **Frontend (`client/`):** React 19, Vite, React Router, Monaco Editor (`@monaco-editor/react`), `yjs`, `y-monaco`, `socket.io-client`, `@babel/standalone` (lazy-loaded in Web Worker)
- **Backend (`server/`):** Node.js (ESM), Express (MVC: `models`, `controllers`, `routes`), MongoDB + Mongoose, Socket.IO, Yjs, JWT + `bcryptjs`
- **AI (server-side only):**
  - **Gemini** (`GEMINI_API_KEY`): question Auto-fill, test generation, on-demand warm-ups
  - **Groq** (`GROQ_API_KEY`, `GROQ_MODEL`): hints and post-solve explanations

---

## Local Setup

### Prerequisites
- Node.js **20+**
- MongoDB Atlas cluster (or local MongoDB)
- A **Groq API key** ([console.groq.com/keys](https://console.groq.com/keys)) for hints & explanations
- A **Gemini API key** ([aistudio.google.com](https://aistudio.google.com/)) for question Auto-fill / test generation

### 1. Clone & install dependencies
```bash
git clone https://github.com/jayesh23jain/Study-Guide.git
cd Study-Guide
npm --prefix server install
npm --prefix client install
```

### 2. Configure `server/.env`
Copy `server/.env.example` to `server/.env` and fill in your secrets (never commit `.env`):
```bash
cp server/.env.example server/.env
```

Generate a strong `JWT_SECRET`:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 3. Seed sample problems (optional — missing samples are also seeded automatically on server boot)
```bash
npm run seed
```

### 4. Run locally (two terminals)
Terminal 1 — Backend (REST + Socket.IO on port `5000`):
```bash
cd server
npm run dev
```

Terminal 2 — Frontend (Vite dev server on port `5173`, proxying `/api` and `/socket.io` to port `5000`):
```bash
cd client
npm run dev
```

Open `http://localhost:5173`.

### 5. Run automated tests
```bash
npm test
```

---

## Environment Variables (`server/.env`)

| Variable | Required | Default | Purpose |
| :--- | :---: | :--- | :--- |
| `PORT` | No | `5000` | HTTP + Socket.IO server port |
| `MONGO_URI` | **Yes** | — | MongoDB Atlas (or local) connection string |
| `JWT_SECRET` | **Yes** | — | Random 64-char hex secret for signing login tokens |
| `CLIENT_ORIGIN` | Dev / Split | same-origin | Allowed CORS origin(s) for REST & Socket.IO |
| `GROQ_API_KEY` | **Yes** | — | Shared server-side Groq API key (never exposed to users) |
| `GROQ_MODEL` | No | `openai/gpt-oss-120b` | Groq model used for hints & explanations |
| `AI_HELP_DAILY_LIMIT` | No | `10` | Daily Groq requests per user (saved results don't count) |
| `GEMINI_API_KEY` | **Yes** | — | Server-side Gemini key for Auto-fill, tests, and warm-ups |
| `GEMINI_FAST_MODEL` | No | `gemini-3.5-flash-lite` | Fast model for Auto-fill & Stage 1 signature extraction |
| `GEMINI_MODEL` | No | `gemini-3.8-flash` | Primary model for Stage 2 test bundle & Stage 3 warm-ups |
| `GEMINI_FALLBACK_MODEL` | No | `gemini-3.5-flash` | Optional fallback model if primary returns HTTP 503 |
| `GEMINI_DAILY_LIMIT` | No | `6` | Daily Gemini requests per user (UTC) |
| `GEMINI_TOTAL_DAILY_LIMIT` | No | `18` | App-wide daily Gemini cap across all users (UTC) |

---

## Deployment (Render + MongoDB Atlas)

This repository includes a root [`package.json`](package.json) and [`render.yaml`](render.yaml) configured for a single Render Web Service that serves the built React app (`client/dist`), REST API (`/api/*`), and Socket.IO WebSockets (`/socket.io/*`) from the same origin.

1. Push your repo to GitHub (confirm `server/.env` is not tracked).
2. In **MongoDB Atlas → Network Access**, allow Render's outbound connections (e.g., `0.0.0.0/0`, protected by your Atlas DB user + strong password).
3. In **Render → New → Blueprint** (or **New → Web Service**), connect your repo and add your secrets in Render's **Environment** settings (`MONGO_URI`, `JWT_SECRET`, `CLIENT_ORIGIN`, `GEMINI_API_KEY`, `GROQ_API_KEY`).
4. Missing sample problems (`source: "sample"`) are inserted automatically on startup without touching any user data.

---

## Free-Tier Limits & Costs

| Service | Tier & Cost | Verified Free-Tier Notes |
| :--- | :--- | :--- |
| **Render Web Service** | **Free ($0/mo)** | 512 MB RAM, 0.1 CPU, 750 free instance hours/mo, 5 GB outbound bandwidth/mo. Spins down after 15 minutes of inactivity (~30–60s cold start to wake up); active Socket.IO WebSocket messages keep it awake. No interactive shell. *(Paid Starter starts at $7/mo for always-on.)* |
| **MongoDB Atlas** | **M0 Free ($0/mo)** | 512 MB storage, 100 ops/sec, 500 concurrent connections, 10 GB data transfer in/out per 7 days. Auto-pauses after 30 days of zero activity (resumable in Atlas). |
| **Groq (`openai/gpt-oss-120b`)** | **Free ($0/mo, no card)** | Per-org, per-model limits enforced dynamically by Groq; returns HTTP `429` with retry timing when exceeded (never auto-charges on Free tier). Check your exact live limits at [console.groq.com/settings/limits](https://console.groq.com/settings/limits). |
| **Google Gemini API** | **Free ($0/mo, no card)** | Free-tier limits vary by model and project and are not fixed in a single static doc table. For `gemini-3.8-flash`, observed free-tier quota is **20 requests/day (RPD)** (and ~5 RPM), which is why this app defaults to `GEMINI_DAILY_LIMIT=6` per user and `GEMINI_TOTAL_DAILY_LIMIT=18` app-wide. Check your exact live quotas per model at [aistudio.google.com/rate-limit](https://aistudio.google.com/rate-limit). *(Note: Google states free-tier prompts may be used to improve models unless on a paid tier.)* |

---

## Privacy & Security Rules

- User code, AI-written code, and reference solutions **never** execute on the server — only in an isolated browser Web Worker with a 3-second timeout.
- Reference solutions are **never** sent to Groq.
- Both the Hints and Explanation panels explicitly disclose that your code is sent to Groq.
- API keys live only in server environment variables and are never sent to or entered by users.
