# Architecture, State & Decision Pipeline

> **Design Principle (Ponytail):** Keep everything in-memory per `session_id` inside a single async process (e.g. FastAPI + Uvicorn). No external database needed—nothing carries over between nights, and a single process eliminates distributed locking overhead.

---

## 1. Per-Session State Model

Store a global `sessions: dict[str, SessionState]` protected by a creation lock. Each `SessionState` is completely isolated and holds:

- `lock: asyncio.Lock` — serializes state mutations and event processing for that night.
- `cond: asyncio.Condition` — wakes up buffered out-of-order requests when `next_seq` advances.
- `config: dict` — `night_start`, `night_end`, `hold_capacity_per_hour`, `gap_timeout_ms` (`1500`).
- `accounts: dict[str, AccountState]` — keyed by `account_id`:
  - `customer_id: str`
  - `balance: int` (available balance)
  - `frozen: bool = False`
- `ruleset: CompiledRuleset` — current active ruleset (empty if `SESSION_START` returned `422`).
- `next_seq: int = 1` — next `seq` expected to be processed.
- `gap_deadline: float | None = None` — monotonic timestamp (`time.monotonic() + gap_timeout_ms / 1000`) when a gap (`seq > next_seq`) was first observed.
- `processed: dict[int, ProcessedRecord]` — `seq -> {canonical_payload, status, body}` for idempotency & `PAYLOAD_MISMATCH`.
- `history: list[dict]` — valid, non-duplicate events processed so far in `seq` order (used for `f.*` features).
- `open_holds: dict[int, HoldRecord]` — `seq -> {account_id, amount, rail, counterparty_account_id}`.
- `holds_per_hour: dict[int, int]` — `dhaka_hour (0-23) -> count` of **final** `HOLD` decisions.
- `confirmed_fraud_payees: set[str]` — `counterparty.account_id`s that received an `ANALYST_VERDICT` with `FRAUD` on a `TRANSFER`.

---

## 2. Request Lifecycle & Ordering (`POST /decide`)

Process every incoming HTTP request in this exact order:

### Step 1: Parse JSON (`400 MALFORMED_JSON`)
- If body is not valid JSON or not a JSON `dict`, return `400 {"error": "MALFORMED_JSON"}`.

### Step 2: Validate Envelope & Event Schema (`400`)
Check in order (do **not** mutate state or store under `seq`):
1. Required envelope fields (`session_id`, `seq`, `type`, `ts`, `received_at`) present & non-null → else `400 MISSING_FIELD`.
2. `type` is one of the 15 valid event types → else `400 UNKNOWN_TYPE`.
3. Type/format checks on envelope (`seq` is `int >= 1`, `session_id` is non-empty `str`, `ts` & `received_at` match `YYYY-MM-DDTHH:MM:SS+06:00` and are valid datetimes) → else `400 INVALID_FIELD`.
4. Type-specific required fields present & non-null (note: `memo` is optional/nullable; `counterparty.first_seen` key is required, value may be `null` or `YYYY-MM-DD`) → else `400 MISSING_FIELD`.
5. Type/enum/range checks on all type-specific fields (`amount` is `int > 0`, valid `rail`, `segment`, `age_band`, `entry_mode`, `verdict`, `success` is `bool`, etc.) → else `400 INVALID_FIELD`.
6. Session check:
   - If `type == "SESSION_START"` and `seq == 1`: valid to create session.
   - Otherwise, `session_id` must already exist → else `400 UNKNOWN_SESSION`.
7. Account check (for money events):
   - `account_id` must be in `config.accounts` → else `400 UNKNOWN_ACCOUNT`.
   - If `TRANSFER` and `rail == "INTERNAL"`, `counterparty.account_id` must be in `config.accounts` → else `400 UNKNOWN_ACCOUNT`.

> **Important:** Ignore any extra fields not listed in the spec. Do not reject them.

### Step 3: Idempotency, Stale & Out-of-Order Coordination
Inside `async with session.cond:`:
1. **Already processed (`seq in session.processed`):**
   - Compare canonical payload (e.g. exact dict equality of the parsed JSON).
   - If equal → return stored `(status, body)` immediately (even if `RULES_UPDATE` happened since, or stored status is `422`).
   - If different → return `409 {"error": "PAYLOAD_MISMATCH"}`.
2. **Already skipped (`seq < session.next_seq`):**
   - Return `409 {"error": "STALE_SEQ"}`.
3. **Future event (`seq > session.next_seq`):**
   - If `session.gap_deadline is None`: set `session.gap_deadline = time.monotonic() + (session.config["gap_timeout_ms"] / 1000.0)`.
   - Wait in a loop until `seq == session.next_seq` OR `seq < session.next_seq` OR `time.monotonic() >= session.gap_deadline`:
     - Use `asyncio.wait_for(session.cond.wait(), timeout=remaining)` (catching `TimeoutError`).
     - If `session.gap_deadline` expires while `seq > session.next_seq`:
       - Advance `session.next_seq` to the smallest `seq` currently waiting (or this `seq` if it's the smallest), reset `session.gap_deadline = None` (or set a new deadline if there's still a gap to the next waiter), and `session.cond.notify_all()`.
   - Re-check `seq in session.processed` and `seq < session.next_seq` after waking up.
4. **My turn (`seq == session.next_seq`):**
   - Process the event synchronously (Steps 4–5 below), store result in `session.processed[seq]`, append to `session.history` (if valid), advance `session.next_seq += 1`, update `session.gap_deadline` (reset to `None` if no gap remains, else keep/reset as appropriate), and `session.cond.notify_all()`.

---

## 3. Event Processing & 7-Step Decision Pipeline

### Non-Money Events
- `SESSION_START` / `RULES_UPDATE`:
  - Compile `rules`. If compilation fails → store `422 {"error": "COMPILATION_FAILED"}` under `seq`, advance `next_seq`. On `SESSION_START`, keep `ruleset` empty (uses `default`). On `RULES_UPDATE`, keep previous `ruleset`.
  - If compilation succeeds → update `session.ruleset`, store `200 ACK`.
- `ANALYST_VERDICT`:
  - Check `ref_seq`:
    - If `ref_seq in session.open_holds`:
      - Pop `hold = session.open_holds.pop(ref_seq)`.
      - If `verdict == "FRAUD"`: `accounts[hold.account_id].balance += hold.amount` (released).
      - If `verdict == "LEGIT"`: if `hold.rail == "INTERNAL"`, `accounts[hold.counterparty_account_id].balance += hold.amount`.
    - Regardless of decision/hold status: if `verdict == "FRAUD"` and the event at `ref_seq` (in `history`) was a `TRANSFER`, add `counterparty.account_id` to `session.confirmed_fraud_payees`.
  - Store `200 ACK`.
- `LOGIN`, `DEVICE_CHANGE`, `SIM_SWAP`, `PASSWORD_RESET`, `BENEFICIARY_ADD`, `SESSION_END`:
  - Store `200 ACK` (`{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}`).

### Money Events (7-Step Pipeline)
1. **Money In (`SALARY_CREDIT`, `REMITTANCE_IN`):**
   - `accounts[account_id].balance += amount` (even if frozen).
   - Return `APPROVE`, `reason_codes: ["NONE"]`, `matched_rules: []`, `actions: []`, `balance_after`, `explanation`. (No rules evaluated, omit `facts` or `{}`).
2. **Frozen Account:**
   - If `accounts[account_id].frozen`:
     - Return `DECLINE`, `reason_codes: ["ACCOUNT_FROZEN"]`, `matched_rules: []`, `actions: []`, `balance_after`.
3. **Insufficient Funds:**
   - If `accounts[account_id].balance < amount`:
     - Return `DECLINE`, `reason_codes: ["INSUFFICIENT_FUNDS"]`, `matched_rules: []`, `actions: []`, `balance_after`.
4. **Rule Engine:**
   - Collect all `facts` and `f.*` features referenced by **all enabled rules** in `session.ruleset`. Compute them once for this event.
   - Sort enabled rules by `(rule.priority ASC, rule.id ASC)` (lexicographical / Unicode code-point order).
   - Evaluate each rule:
     - If `when` is `true`: append `rule.id` to `matched_rules`, append `rule.then.reason` to `reason_codes`.
     - If `rule.stop` is `true`, break.
   - If `matched_rules` is empty: `decision = ruleset.default.decision`, `reason_codes = [ruleset.default.reason]`.
   - If `matched_rules` is non-empty: determine `decision` from matched rules (if multiple matched before `stop`, use severity `DECLINE > HOLD > APPROVE` or the last matched rule—note: in practice rules with `DECLINE`/`HOLD` typically set `stop: true`).
5. **Hold Capacity:**
   - Extract Dhaka hour `h = event_ts.hour` (since `ts` is already `+06:00`).
   - If `decision == "HOLD"`:
     - If `holds_per_hour.get(h, 0) >= config["hold_capacity_per_hour"]`:
       - `decision = "APPROVE"`
       - `reason_codes = ["HOLD_CAPACITY_EXCEEDED"]`
       - (`matched_rules` stays unchanged!)
     - Else:
       - `holds_per_hour[h] = holds_per_hour.get(h, 0) + 1`
6. **Freeze:**
   - If `decision == "DECLINE"` and any matched `DECLINE` rule had `freeze == true`:
     - `actions = [{"type": "FREEZE", "account_id": account_id}]`
     - `accounts[account_id].frozen = True`
   - Else: `actions = []`.
7. **Apply & Store:**
   - If `decision == "APPROVE"`:
     - `accounts[account_id].balance -= amount`
     - If `type == "TRANSFER"` and `rail == "INTERNAL"`:
       - `accounts[counterparty.account_id].balance += amount`
   - If `decision == "HOLD"`:
     - `accounts[account_id].balance -= amount` (reserved)
     - Save to `open_holds[seq]`.
   - Set `balance_after = accounts[account_id].balance`.
   - Build response with `facts` (only built-in facts & `f.*` features read by enabled rules; no `event.*`), `explanation`, and store under `seq`.
