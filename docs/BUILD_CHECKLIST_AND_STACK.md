# Build Checklist, Tech Stack & Deployment

## 1. Tech Stack

- **Language & Framework:** **Node.js 22+ / TypeScript + Express**
  - Single-threaded event loop makes per-`session_id` in-memory state fast and race-free; `Promise`-based deferred queue handles the `1500 ms` OOO `seq` buffer; built-in `str.normalize("NFC")` handles `contains_any`.
- **Rule Compiler:** `@google/genai` (or deterministic §1.7 parser + LLM fallback) with `text -> AST` in-memory cache + strict AST validator.
- **Testing:** `vitest` + `supertest` against `problem_set/Night_Watch_Night_0.json` plus custom edge-case tests.

---

## 2. Project Structure

```text
prili/
├── .dockerignore
├── .env.example
├── .gitignore
├── Dockerfile
├── package.json
├── tsconfig.json
├── index.ts                          # Entry point: app.listen
├── src/
│   ├── app.ts                        # Express app, JSON parser, routes, MALFORMED_JSON handler
│   ├── config/
│   │   └── env.config.ts             # PORT, GEMINI_API_KEY
│   ├── controllers/
│   │   ├── health.controller.ts      # GET /health -> 200 {"status":"ok"}
│   │   └── decide.controller.ts      # POST /decide
│   ├── middlewares/
│   │   └── jsonError.middleware.ts   # 400 MALFORMED_JSON handler
│   ├── models/
│   │   └── session.model.ts          # SessionState, AccountState, RuleAST types
│   ├── routes/
│   │   ├── health.route.ts
│   │   └── decide.route.ts
│   ├── services/
│   │   ├── compiler.service.ts       # English rule text -> AST + cache + 422
│   │   ├── evaluator.service.ts      # Strict AST evaluator + facts collector
│   │   ├── features.service.ts       # 8 built-in facts + ~34 f.* sliding-window features
│   │   ├── pipeline.service.ts       # 7-step pipeline, ledger, holds, freeze, verdict
│   │   └── session.service.ts        # OOO buffer + 1500ms gap timer, idempotency, 409s
│   └── utils/
│       ├── time.util.ts              # Dhaka (+06:00) timestamp helpers
│       └── validator.util.ts         # Strict 400 validation
└── tests/
    ├── night0.test.ts                # Exact replay of Night_Watch_Night_0.json
    └── edges.test.ts                 # Concurrency, OOO drops, 409s, 400s, freeze, capacity
```

---

## 3. Build Order (Time-Boxed)

1. **Validation & Time Utils (`validator.util.ts`, `time.util.ts`):** All 6 `400` error cases + Dhaka `+06:00` parsing.
2. **Session Coordinator & OOO (`session.service.ts`):** Deferred `seq` waiter queue, `1500 ms` gap timeout, `STALE_SEQ`, `PAYLOAD_MISMATCH`, idempotency cache.
3. **Ledger, Pipeline & Evaluator (`pipeline.service.ts`, `evaluator.service.ts`):** 7-step pipeline, `HOLD` capacity per Dhaka hour, `ANALYST_VERDICT`, `FREEZE`, `INTERNAL` transfer credits, strict AST evaluator.
4. **Facts & Features (`features.service.ts`):** All 8 built-in facts and all ~34 `f.*` features with exact `[t-W, t]` bounds.
5. **Rule Compiler (`compiler.service.ts`):** Deterministic §1.7 parser / LLM structured JSON output + cache + validation + `422` handling.
6. **Test & Verify (`npm test`):** Pass `Night_Watch_Night_0.json` 100% + concurrent burst & OOO drop tests.
7. **Deploy & Smoke Test:** Deploy single-process container (`Dockerfile`) to Railway / Render / Fly.io / Cloud Run / VPS before **10:00 PM**.

---

## 4. Deployment & 48-Hour Uptime Tips

- **Single process only:** Run `node dist/index.js` without clustering/PM2 cluster mode so in-memory `session_id` state is never split.
- **Timeout safety:** Set an explicit timeout (e.g., `5 s`) on any external LLM call in `compiler.service.ts` so you never breach the `8 s` `/decide` limit.
