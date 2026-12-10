# Byte City AI Hackathon (Mission 01: Night Watch) — Problem Analysis & Build Plan

## 1. Executive Summary

**Night Watch** is a 4-hour online preliminary hackathon (10 Dec 2026, 6:00 PM – 10:00 PM BST) where we must build, deploy, and expose a **public HTTPS service** acting as a **real-time banking fraud rule engine**.

An automated grader simulates multiple isolated "banking nights" (`session_id`) concurrently against our API. Each night streams events—some out of order, duplicated, dropped, malformed, or arriving in concurrent bursts—alongside fraud rules written in **natural English** that can be replaced mid-night.

### Deliverables (Before 10:00 PM)
1. **Base URL** of our deployed HTTPS service (must stay up for the **48-hour evaluation window**: 10 Dec 10:00 PM – 12 Dec 10:00 PM).
2. **GitHub repository** (public or shared with organizer).
3. **Explanation video** (used only as a tie-breaker).

> **No frontend is required or judged.** Only the API responses are scored.

---

## 2. API Contract & Reliability Limits

Our service must expose **two endpoints**:

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/health` | Return HTTP `200` with `{"status":"ok"}`. Grader waits up to **90 s** on first call (cold starts are fine). |
| `POST` | `/decide` | Receive one JSON event and return one JSON decision synchronously. |

### Hard Operational Constraints
- **Per-request timeout:** **8 seconds** per `POST /decide` call (including time spent holding back out-of-order events and compiling rules).
- **Gap timeout (`config.gap_timeout_ms`):** **1500 ms** in every night. Out-of-order waves are staggered by at most **100 ms**, while a late copy of a dropped event arrives at least **4 s** after its slot was given up.
- **Load:** Multiple nights run concurrently, with bursts of up to **~30 requests** (rush hours).
- **Timezone:** All timestamps are whole seconds in Bangladesh Time (`YYYY-MM-DDTHH:MM:SS+06:00`).

---

## 3. Scoring Breakdown (100 Marks + Taka Saved)

| Dimension | Marks | What It Tests |
| :--- | :---: | :--- |
| **Facts & features** | 18 | Exact calculation of built-in facts and `f.*` sliding-window features over history, plus echoing the right keys in `facts`. |
| **Rule engine** | 14 | Accurately compiling English rules into logic, priority/tie-breaking, operators, strict typing, `stop`, and `default`. |
| **Concurrency** | 12 | Thread/async-safe per-account & per-session state under simultaneous requests (no double-spending). |
| **Out-of-order handling** | 12 | Reordering by `seq`, waiting up to `gap_timeout_ms` (1500 ms), giving up on dropped events, returning `409 STALE_SEQ` for late arrivals. |
| **Consequences (Taka)** | 12 | `Saved = Fraud_Stopped - 1.5 * Legit_Stopped`, normalized against the reference engine (`0` to `1` × 12). Following the rules *literally* scores 1.0. |
| **Ledger** | 10 | Opening balances, debits, `HOLD` reservations, `ANALYST_VERDICT` (`FRAUD`/`LEGIT`), `INTERNAL` transfer credits, `FREEZE`, and `hold_capacity_per_hour`. |
| **Idempotency** | 9 | Returning the *exact* first response for duplicate `(session_id, seq)` even after `RULES_UPDATE` or `422`, and `409 PAYLOAD_MISMATCH` if payload differs. |
| **Validation** | 7 | Returning exact `400` error codes without mutating state or consuming `seq`. |
| **Isolation** | 6 | Zero state leakage between different `session_id`s. |

---

## 4. What We Need to Build (Core Subsystems)

### A. Session & Ordering Coordinator (Per `session_id`)
1. **Session Lifecycle:**
   - `seq = 1` is always `SESSION_START` (sent alone; grader waits for `ACK` before sending more).
   - `seq = N` is `SESSION_END`.
   - Maintain completely isolated state per `session_id`.
2. **Idempotency & Conflict Detection:**
   - Store `(seq -> {payload_hash/canonical_payload, status, response_body})` for every processed `seq`.
   - If the same `seq` arrives again with the **same payload**, immediately return the stored `(status, response_body)`—even if `RULES_UPDATE` happened since, or if the first response was `422`.
   - If the same `seq` arrives with a **different payload**, return `409 {"error":"PAYLOAD_MISMATCH"}`.
3. **Out-of-Order Buffering & Gap Timeout:**
   - Events must be processed in strict `seq = 1, 2, 3, ...` order.
   - If `seq > next_expected_seq`, hold the request (up to `gap_timeout_ms = 1500 ms` from when the gap was first noticed).
   - If the missing `seq` arrives within `1500 ms`, wake up and process sequentially.
   - If `1500 ms` elapses without the missing `seq`, **give up** on that missing `seq`, advance `next_expected_seq` past it, and process the buffered events.
   - If a dropped `seq` arrives later (`seq < next_expected_seq` and not already stored), return `409 {"error":"STALE_SEQ"}`.
   - *Note:* Always reply well within the `8 s` HTTP timeout.

### B. Strict Request Validator (`400` Errors)
Each invalid test event has **exactly one** problem. A `400` error **must not** change state, store the response, or consume `seq`:
- `400 MALFORMED_JSON`: Body is not valid JSON or not a JSON object.
- `400 UNKNOWN_SESSION`: `session_id` has had no `SESSION_START` (or `SESSION_START` failed? Note: if `SESSION_START` had `422`, the night *does* exist with config/accounts and no rules).
- `400 UNKNOWN_TYPE`: `type` is not one of the 15 valid event types.
- `400 MISSING_FIELD`: A required field for that `type` (or envelope/sub-block) is absent or `null` (except `memo` which is optional/nullable, and `counterparty.first_seen` whose key is required but value may be `null`).
- `400 INVALID_FIELD`: Wrong type or impossible value (e.g., non-integer or `<= 0` `amount`, unknown `rail`/`segment`/`age_band`/`entry_mode`/`verdict`, malformed timestamp, non-integer `seq`).
- `400 UNKNOWN_ACCOUNT`: A money event's `account_id`, or an `INTERNAL` transfer's `counterparty.account_id`, is not in `config.accounts`.

*(Extra unknown fields on an event must be ignored, not rejected.)*

### C. Natural Language Rule Compiler (`SESSION_START` & `RULES_UPDATE`)
Rules arrive in `config.rules` (`SESSION_START`) and `rules` (`RULES_UPDATE`, which completely replaces the ruleset).
Each rule has `{id, priority, enabled, text}`.

1. **The Target AST:**
   - `when`: `{fact, op, value}` | `{all: [...]}` | `{any: [...]}` | `{not: ...}`
   - `then`: `{decision: "APPROVE"|"HOLD"|"DECLINE", reason: <reason>, freeze: boolean}`
   - `stop`: `boolean`
2. **Desk Conventions (Rule Language §1.7):**
   - Wording varies, but follows strict rules:
     - **Numbers:** Exact digits (`50000`, `60`, `-5`). Never spelled out or abbreviated.
     - **Open text:** Double-quoted exact strings (`"Cash"`, `"GROCERY"`).
     - **Boundaries:** `gte` ("X or more", "at least X"), `lte` ("X or less", "no more than X"), `gt` ("more than X"), `lt` ("less than X").
     - **Negation/Missing:** `neq` ("is not equal to", "is something other than"), `not` ("it is not the case that ..."), `is_missing` ("is missing or null").
     - **Lists:** `in` ("is one of"), `not_in` ("is none of"), `contains_any` ("contains any of these, ignoring case: ..."). Empty lists are explicitly stated.
     - **Grouping:** Explicit ("both ... and ...", "either ... or ...", "all of these:", "any one of these:", spoken lists). Never bare `A and B or C`.
     - **Outcomes:** Exact keywords ("approve it", "hold it", "decline it", "as an account takeover", "and freeze the account", "and don't check any further rules" / "and keep checking the rest").
   - **Important:** A rule may intentionally mention a fact/feature **not** in the Keyword Table (e.g., "risk score", or a window not in the table). That must compile as a missing/unknown fact (never invented or computed).
3. **Strategy:**
   - Because the desk follows strict conventions and a fixed Keyword Table, a **deterministic parser** (pattern/grammar-based) is fast, zero-cost, and 100% consistent—and can optionally be backed by an **LLM fallback** (or vice versa with strict schema validation) as long as compilation stays well under the `8 s` budget.
4. **Failure (`422 COMPILATION_FAILED`):**
   - Never the expected answer, but if compilation fails: return `422 {"error":"COMPILATION_FAILED"}`, consume `seq`, and on `SESSION_START` leave rules empty (use `default`); on `RULES_UPDATE` keep the previous ruleset.

### D. Bank Mechanics, Ledger & 7-Step Decision Pipeline
- **Money-in events:** `SALARY_CREDIT`, `REMITTANCE_IN`.
- **Money-out events:** `TRANSFER`, `MFS_CASHOUT`, `CARD_TXN`, `BILL_PAY`.
- **Non-money events:** Everything else (`ACK` response: `{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}`).

For every **valid, new money event**, run steps 1–7 in order:
1. **Money coming in:** Credit `account_id` (even if frozen). Respond `APPROVE`, `reason_codes: ["NONE"]`, `matched_rules: []`, `actions: []`, `balance_after`. Skip rules.
2. **Frozen account:** If `account_id` is frozen → `DECLINE`, `reason_codes: ["ACCOUNT_FROZEN"]`, `matched_rules: []`, `actions: []`, `balance_after`.
3. **Funds:** If `available_balance < amount` → `DECLINE`, `reason_codes: ["INSUFFICIENT_FUNDS"]`, `matched_rules: []`, `actions: []`, `balance_after`.
4. **Rule engine:**
   - Evaluate `enabled: true` rules sorted by `(priority ASC, id code-point ASC)`.
   - Track `matched_rules` and `reason_codes` in evaluation order. Stop if a matching rule has `stop: true`.
   - If no rule matches, use `ruleset.default` (`matched_rules: []`, `reason_codes: [default.reason]`).
   - *Note on multi-match decision:* Clarify/verify in `Night_Watch_Night_0.json` and spec how `decision` combines if multiple non-stop rules match (e.g., severity precedence `DECLINE > HOLD > APPROVE` vs last-match).
5. **Hold capacity:** If decision is `HOLD` and holds taken in this Dhaka clock hour (`ts` hour) `>= config.hold_capacity_per_hour`:
   - Decision becomes `APPROVE`, `reason_codes` becomes `["HOLD_CAPACITY_EXCEEDED"]`. `matched_rules` stays unchanged.
   - Only final `HOLD`s consume capacity (and capacity is never refunded when resolved).
6. **Freeze:** If final decision is `DECLINE` and any matched `DECLINE` rule has `freeze: true`:
   - `actions = [{"type":"FREEZE","account_id": account_id}]` and mark `account_id` frozen permanently for this night.
   - Otherwise `actions = []`.
7. **Apply & Store:**
   - `APPROVE`: debit `amount` from `account_id`. If `TRANSFER` with `rail == "INTERNAL"`, credit `counterparty.account_id` immediately.
   - `HOLD`: reserve `amount` (reduces `available_balance`).
   - `DECLINE`: no balance change.
   - Set `balance_after` and store response under `seq`.

#### `ANALYST_VERDICT` Handling
- Looks up earlier event by `ref_seq`:
  - If `ref_seq` was an open `HOLD`:
    - `FRAUD`: release reserved amount back to sender's `available_balance`.
    - `LEGIT`: capture reservation as final debit; if `INTERNAL` transfer, credit receiving `A-` account.
  - Otherwise (not a `HOLD`, already resolved, dropped, future, non-money): no money effect.
- **Confirmed Fraud:** If `verdict == "FRAUD"` and `ref_seq` was a `TRANSFER` (regardless of your original decision on it), mark `counterparty.account_id` as confirmed fraud (`counterparty.confirmed_fraud = true` for all future transfers to that payee).

### E. Facts, Features & Strict Evaluation Semantics
1. **Strict Types & Missing Values:**
   - JSON `boolean` ≠ `number`.
   - For every operator *except* `is_missing`, if the fact is missing, `null`, or incompatible type, the leaf evaluates to **`false`** (including `neq` and `not_in`!). A wrapping `not` turns `false` into `true`.
   - `contains_any`: Unicode NFC normalize + lowercase both sides; `""` matches any present string.
2. **History:**
   - Contains every valid, non-duplicate event already processed in this night in `seq` order (regardless of decision, and including events from *before* a `RULES_UPDATE`).
   - Window `[t - W, t]` (both ends included), where `t` is current event's `ts`.
   - Minutes "since" are whole minutes rounded down: `floor((t - t_prev) / 60)`.
3. **Built-in Facts (8 total):**
   - `account.balance`, `txn.hour`, `txn.geo_is_home`, `txn.amount_pct_of_monthly_avg`, `counterparty.is_new`, `counterparty.first_seen_days`, `counterparty.confirmed_fraud`, `counterparty.mins_since_beneficiary_add`.
4. **Features (`f.*`):**
   - Exact set of ~34 feature templates defined in `Rule Language §2` (e.g., `f.out_count_{N}m` for `N ∈ {10,15,20,25,30}`, `f.out_sum_{N}m` for `N ∈ {15,30,60,90}`, `f.failed_logins_{N}m` for `N ∈ {20,30,45,60}`, `f.mins_since_*`, `f.card_*`, `f.cash_*`, `f.dev_*`, `f.senders_*`, etc.).
   - Pay close attention to whether **the current event counts** (`f.agents_90m`, `f.card_max_120m`, `f.cp_senders_30m`, `f.out_sum_30m_inc`, `f.senders_15m`, `f.senders_to_cp_60m` count the current event; most others do not!).
5. **`facts` Response Field:**
   - Only included on events that reached **Step 4 (Rule engine)**.
   - Must include **every** built-in fact and `f.*` feature read by **any enabled rule** of the live ruleset (even if that rule didn't match or wasn't reached due to `stop`).
   - **Never** include `event.*` fields, disabled rules' facts, or features no enabled rule reads. Unknown keywords not in the table may be omitted or `null`.

---

## 5. Recommended Implementation Plan

1. **Stack:** Python (`FastAPI` + `uvicorn`) or TypeScript (`Fastify`/`Hono`) or Go—all handle 30-request bursts and in-memory per-session state easily on a free-tier host (e.g., Render, Railway, Fly.io, or Cloud Run).
2. **State & Concurrency Architecture:**
   - Global `sessions: dict[str, SessionState]` protected by a lightweight lock.
   - Each `SessionState` has an `asyncio.Lock` (or single-worker event loop queue) + `asyncio.Condition` for out-of-order `seq` waiting, ensuring strict `seq` ordering and zero race conditions on balances.
3. **Build Order:**
   1. **Skeleton & Validation:** `/health`, `/decide`, full `400` schema validation.
   2. **Ordering & Idempotency:** `seq` buffer, `1500 ms` gap timer, `STALE_SEQ`, `PAYLOAD_MISMATCH`, duplicate replay.
   3. **Ledger & Pipeline:** Accounts, balances, `HOLD` capacity, `ANALYST_VERDICT`, `FREEZE`, 7-step pipeline.
   4. **Fact & Feature Engine:** Implement all 8 built-in facts and all `f.*` features from Keyword Table §2, plus strict operator evaluator.
   5. **Rule Compiler:** Deterministic parser for §1.7 conventions + Keyword Table §2 mapping (test thoroughly against `Night_Watch_Night_0.json` and synthetic variations).
   6. **Testing & Deployment:** Verify 100% match on `Night_Watch_Night_0.json`, write unit tests for concurrency, OOO drops, `400`/`409` errors, and edge cases, then deploy to HTTPS and verify `/health` and `/decide`.
