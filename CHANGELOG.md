# Changelog

All notable changes to the **Night Watch** service are documented in this file.

## [0.2.0] - 2026-12-10
### Added
- Implemented `src/utils/time.util.ts` and `src/utils/validator.util.ts` for Dhaka `+06:00` parsing and all six `400` validation errors.
- Implemented `src/services/features.service.ts` and `src/services/evaluator.service.ts` covering all 8 built-in facts, ~34 `f.*` sliding-window features, strict JSON typing, and `facts` echoing.
- Implemented `src/services/compiler.service.ts` using `gemini-3.5-flash-lite` with structured JSON output, `rule.text` in-memory caching, strict AST validation, and `422 COMPILATION_FAILED` handling.
- Implemented `src/services/pipeline.service.ts`, `src/services/session.service.ts`, and `src/controllers/decide.controller.ts` for the 7-step decision pipeline, `1500 ms` OOO buffering, idempotency, and `409` responses.
- Implemented `tests/night0.test.ts` (full `Night_Watch_Night_0.json` replay) and `tests/edges.test.ts` (30-request concurrency burst, OOO drop + `STALE_SEQ`, idempotency + `PAYLOAD_MISMATCH`, all `400`s, `HOLD_CAPACITY_EXCEEDED`, `ANALYST_VERDICT`, `FREEZE` + `SALARY_CREDIT`, `INTERNAL` credit, session isolation, strict types & Unicode NFC `contains_any`).
- Added 3-attempt model fallback (`gemini-3.5-flash-lite` -> `gemini-3.8-flash` -> `gemini-3.5-flash-lite`) plus deterministic §1.7 fast-path in `src/services/compiler.service.ts`.
- Added `ANALYST_VERDICT` `FRAUD` (`counterparty.confirmed_fraud`) and `422` replay tests to `tests/edges.test.ts` (9/9 tests passing) and verified `node dist/index.js` `/health`.
- Added Postman collection (`docs/Night_Watch.postman_collection.json`) and zero-dependency Swagger/OpenAPI docs (`src/config/swagger.config.ts`, `/openapi.json`, `/docs`).
- Externalized all Gemini settings (`GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`, `LLM_TIMEOUT_MS`, `LLM_MAX_RETRIES`, `LLM_RETRY_DELAY_MS`, `LLM_TEMPERATURE`) into `.env`, `.env.example`, `src/config/env.config.ts`, and `src/services/compiler.service.ts`.
- Added deterministic §1.7 rule parser (`src/utils/ruleParser.util.ts`) as zero-latency primary compiler before Gemini fallback.
- Removed hardcoded `ENV` variables from `Dockerfile`; container now reads all runtime variables (including `GEMINI_API_KEY`) from `.env` via `docker-compose.yml` (`env_file: .env`) or `--env-file .env`.
- Added MongoDB distributed session store (`src/config/mongo.config.ts`, `session.service.ts` with atomic `lockUntil` + `pendingSeqs` OOO polling) and Vercel entrypoint (`api/index.ts`, `vercel.json`) so concurrent/OOO requests share state across serverless instances when `MONGODB_URI` is set.
- Fixed deterministic §1.7 parser (`src/utils/ruleParser.util.ts`) for optional `then` and trailing `times`/`taka`/`minutes` units, eliminating Gemini `503` dependency on standard rules (`Night_Watch_Night_0.json` now runs in `125 ms`).
- Expanded `src/utils/ruleParser.util.ts` with `eq`/`neq`, `event.memo` `contains_any`, `event.rail`, `event.customer.segment` (`ELDERLY`), and `event.customer.age_band` (`60+`), plus unit tests in `tests/edges.test.ts`.
- Added `tests/features.test.ts` (all 8 built-in facts + sliding-window `f.*` features) and `docs/VIDEO_SCRIPT.md` for the submission walkthrough.
- Added `README.md` documenting architecture, setup, Docker, Vercel + MongoDB deployment, and test instructions.

## [0.1.0] - 2026-12-10
### Added
- Analyzed the full Night Watch problem set (`Night_Watch_Problem_Statement.pdf`, `Night_Watch_Rule_Language.pdf`, `Night_Watch_Night_0.json`) in `PROBLEM_ANALYSIS.md`.
- Created architecture and specification docs in `docs/`:
  - `docs/ARCHITECTURE_AND_STATE.md`
  - `docs/FEATURE_AND_FACT_SPEC.md`
  - `docs/RULE_COMPILER_GUIDE.md`
  - `docs/BUILD_CHECKLIST_AND_STACK.md`
- Scaffolded Node.js + TypeScript (Express) project structure (`index.ts`, `src/app.ts`, `src/config/`, `src/controllers/`, `src/middlewares/`, `src/models/`, `src/routes/`, `src/services/`, `src/utils/`, `tests/`, `Dockerfile`, `package.json`, `tsconfig.json`).
- Configured `AGENTS.md` and `.agents/skills/` with `ponytail`, `agent-skill`, Night Watch domain skills, QA skills, and security-audit skills.
- Added `DEVELOPER_RULES.md` and `CHANGELOG.md`.
- Updated `.gitignore`, `.env`, `.env.example`, and `src/config/env.config.ts`.
- Fixed YAML frontmatter on `offensive-fast-checking` and `offensive-race-condition` skills so all 22 workspace skills are valid.
