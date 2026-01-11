# Feedback Insights Prototype

This is a prototype built on Cloudflare Workers that allows users to:

- Submit qualitative feedback via a web form
- Automatically summarize and classify sentiment using Workers AI
- Store feedback in D1 (SQLite-based database)
- Cache recent insights in Workers KV for fast dashboard loading
- View and filter feedback in a simple dashboard UI

## Architecture

- Cloudflare Workers — API + frontend
- D1 — persistent storage
- Workers KV — caching layer
- Workers AI — summary + sentiment extraction

## Routes

| Route | Purpose |
|-------|----------|
| `/` | Feedback submission form |
| `/dashboard` | Feedback dashboard |
| `/api/feedback` | Save feedback |
| `/api/insights` | Retrieve recent feedback |
| `/api/kv/set` | KV test |
| `/api/kv/get` | KV test |

## How to run locally

```bash
npm install
npm run dev
