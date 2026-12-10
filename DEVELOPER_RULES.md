# Developer Rules — Night Watch

Follow these rules on every change to keep the codebase fast, correct, and easy to ship before the 10:00 PM lock.

## 1. Architecture & Runtime
- **Single-process only:** Always run `node dist/index.js` (never cluster mode or multiple workers) so in-memory `session_id` state is shared across concurrent requests.
- **No external DB/Redis:** Keep all session state in memory (`src/models/session.model.ts`). Nothing persists across `session_id`s.
- **Layer boundaries:**
  - `routes/` → bind endpoints only (`GET /health`, `POST /decide`).
  - `controllers/` → HTTP request/response handling only.
  - `utils/validator.util.ts` & `middlewares/jsonError.middleware.ts` → all `400` validation before any state mutation.
  - `services/` → `session.service.ts` (OOO/idempotency/409), `pipeline.service.ts` (7-step pipeline & ledger), `features.service.ts` (facts & `f.*`), `evaluator.service.ts` (AST eval), `compiler.service.ts` (English → AST & `422`).

## 2. Correctness & Edge Cases
- **Literal rule enforcement:** Never add custom fraud heuristics. Follow the compiled ruleset and `Night_Watch_Rule_Language.pdf` literally.
- **Strict JSON types:** Check `typeof x === "number" && Number.isInteger(x)`—never treat booleans or numeric strings as numbers. Watch for integers >32 bits.
- **Validation before state:** Any `400` response must leave `session_id` state, `history`, and `nextSeq` untouched.
- **Hard 8 s timeout:** Keep `gap_timeout_ms` at `1500 ms` and cap any external LLM compiler call at `<= 5 s` with a `rule.text -> AST` cache.
- **Strict `facts` echoing:** Only emit built-in facts and `f.*` features read by `enabled: true` rules; never echo `event.*` or disabled rules' facts.

## 3. Code Quality & Workflow (Ponytail)
- **Smallest complete change:** No unused abstractions, wrappers, or speculative features.
- **Maintain `CHANGELOG.md`:** Add a brief entry under `[Unreleased]` (or current version) for every feature, fix, or refactor.
- **Verify after every change:** Run `npm run build` and `npm test` (replaying `problem_set/Night_Watch_Night_0.json` and `tests/edges.test.ts`) before considering a task done.
