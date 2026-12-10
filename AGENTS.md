# Night Watch — Agent Instructions

You are building the **Night Watch** real-time banking fraud rule engine for the RUET CSE Fest 2K27 AI Hackathon (Mission 01) in **Node.js + TypeScript (Express)**.

## Always-Active Skills (Use Every Time)
- **ponytail** (`.agents/skills/ponytail/SKILL.md`): Always write the smallest complete change—no unnecessary wrappers, abstractions, or bloat. End every reply with what was skipped/not checked and any risk.
- **agent-skill** (`.agents/skills/agent-skill/SKILL.md`): Follow Antigravity customization conventions whenever creating, updating, or organizing skills, rules, or agent workflows.
- **QA & Security Audit** (`.agents/skills/qa-*`, `.agents/skills/security-audit`, `.agents/skills/offensive-*`): Use these when verifying API endpoints, concurrency/race conditions, input validation, and security before deployment.

## Core Reference Docs
- [DEVELOPER_RULES.md](./DEVELOPER_RULES.md) — Engineering rules & layer boundaries (follow on every change)
- [CHANGELOG.md](./CHANGELOG.md) — Maintain on every feature, fix, or refactor
- [PROBLEM_ANALYSIS.md](./PROBLEM_ANALYSIS.md) — Problem overview & scoring
- [docs/ARCHITECTURE_AND_STATE.md](./docs/ARCHITECTURE_AND_STATE.md) — State, OOO ordering, `400`/`409`/`422`, 7-step pipeline
- [docs/FEATURE_AND_FACT_SPEC.md](./docs/FEATURE_AND_FACT_SPEC.md) — Operators, 8 built-in facts, ~34 `f.*` features
- [docs/RULE_COMPILER_GUIDE.md](./docs/RULE_COMPILER_GUIDE.md) — Rule AST, §1.7 conventions, hybrid compiler strategy
- [docs/BUILD_CHECKLIST_AND_STACK.md](./docs/BUILD_CHECKLIST_AND_STACK.md) — Node.js TS structure, build order, deployment

## Non-Negotiable Constraints
1. **Single process only:** Run as a single Node.js process (`node dist/index.js`) so in-memory `session_id` state is shared across concurrent requests.
2. **Hard timeouts:** Every `POST /decide` must finish within **8 s** (`gap_timeout_ms` is `1500 ms`).
3. **Strict isolation:** Nothing carries over between `session_id`s.
4. **No extra fraud logic:** Enforce the ruleset text *literally*. Adding your own heuristics loses marks.
5. **Strict JS types & big ints:** `typeof x === "number" && Number.isInteger(x)` (JS `boolean` is not a number); watch for integers >32 bits.
6. **Verify continuously:** Run `npm test` against `problem_set/Night_Watch_Night_0.json` after every core module change.
