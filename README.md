# Night Watch — Real-Time Banking Fraud Rule Engine

**RUET CSE Fest 2K27 AI Hackathon · Byte City (Mission 01)**

A synchronous, high-concurrency fraud rule engine built with **Node.js + TypeScript (Express)** that evaluates banking night events against live natural-language fraud rules, maintains per-session ledgers and sliding-window features, and handles out-of-order, duplicated, and dropped deliveries.

---

## Key Features
- **API Contract:** `GET /health` (`{"status":"ok"}`), `POST /decide` (synchronous decision within 8 s), plus `GET /docs` (Swagger UI) and `GET /openapi.json`.
- **Out-of-Order & Idempotency (`src/services/session.service.ts`):** Strict per-`session_id` `seq` ordering with `1500 ms` gap timeout (`409 STALE_SEQ` on late arrivals, `409 PAYLOAD_MISMATCH` on conflicting payloads, exact replay on duplicates).
- **Distributed State (Vercel + MongoDB):** Uses MongoDB (`src/config/mongo.config.ts`) with atomic per-session locking (`lockUntil` / `lockOwner`) and `pendingSeqs` OOO polling when `MONGODB_URI` is set, and falls back to fast in-memory state when unset.
- **Hybrid Rule Compiler (`src/utils/ruleParser.util.ts`, `src/services/compiler.service.ts`):** Zero-latency deterministic §1.7 parser with `rule.text` caching and Gemini fallback (`gemini-3.5-flash-lite` / `gemini-3.8-flash`) + `422 COMPILATION_FAILED` handling.
- **7-Step Pipeline & Ledger (`src/services/pipeline.service.ts`):** Money-in credits (`SALARY_CREDIT`, `REMITTANCE_IN`), `ACCOUNT_FROZEN`, `INSUFFICIENT_FUNDS`, priority-sorted rule engine, `hold_capacity_per_hour` (Dhaka clock), `FREEZE` actions, `INTERNAL` credits, and `ANALYST_VERDICT` (`FRAUD`/`LEGIT`, `counterparty.confirmed_fraud`).
- **Facts & Features (`src/services/features.service.ts`, `src/services/evaluator.service.ts`):** All 8 built-in facts, ~34 `f.*` sliding-window features, strict JSON typing, and Unicode NFC `contains_any`.

---

## Quick Start

### 1. Local Development & Tests
```bash
npm install
cp .env.example .env
npm run build
npm test
npm start
```
All 12 tests (`tests/night0.test.ts`, `tests/edges.test.ts`, `tests/features.test.ts`) pass via `vitest`.

### 2. Docker (Single Instance)
```bash
docker compose up --build
```
Reads all runtime variables from `.env` (`env_file: .env`).

### 3. Vercel Deployment
1. Set `MONGODB_URI`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`, `LLM_TIMEOUT_MS`, and `LLM_MAX_RETRIES` in Vercel Environment Variables.
2. Push to GitHub—`vercel.json` routes all requests to `api/index.ts`.

---

## Environment Variables
See [`.env.example`](.env.example):
- `PORT` — Server port (default `8000`)
- `MONGODB_URI` — MongoDB connection string (optional locally; required for multi-instance Vercel)
- `GEMINI_API_KEY` — Google Gemini API key for fallback rule compilation
- `GEMINI_MODEL` / `GEMINI_FALLBACK_MODEL` — Defaults: `gemini-3.5-flash-lite` / `gemini-3.8-flash`
- `LLM_TIMEOUT_MS` / `LLM_MAX_RETRIES` / `LLM_RETRY_DELAY_MS` / `LLM_TEMPERATURE`

---

## Documentation & Testing
- [PROBLEM_ANALYSIS.md](PROBLEM_ANALYSIS.md) — Problem overview & scoring
- [docs/ARCHITECTURE_AND_STATE.md](docs/ARCHITECTURE_AND_STATE.md) — State, OOO ordering & 7-step pipeline
- [docs/FEATURE_AND_FACT_SPEC.md](docs/FEATURE_AND_FACT_SPEC.md) — Operators, built-in facts & `f.*` features
- [docs/RULE_COMPILER_GUIDE.md](docs/RULE_COMPILER_GUIDE.md) — Rule AST & §1.7 conventions
- [docs/Night_Watch.postman_collection.json](docs/Night_Watch.postman_collection.json) — Postman test collection
- [CHANGELOG.md](CHANGELOG.md) — Project changelog
