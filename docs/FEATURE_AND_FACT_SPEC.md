# Facts, Features & Evaluation Reference

Every fact and feature is strictly typed and defined in `Night_Watch_Rule_Language.pdf` (§1.4–§1.6, §2).

---

## 1. Operators & Strict Type Rules

| Operator | Value Type | Semantics |
| :--- | :--- | :--- |
| `eq`, `neq` | Same JSON type as fact | Exact equality. Strings are case-sensitive, no trimming. `bool` ≠ `int`. |
| `gt`, `gte`, `lt`, `lte` | `int` | Numeric comparison. Fact must be an `int` (not `bool`, not `str`). |
| `in`, `not_in` | `list` | Fact equals one / none of the elements (strict type match per element). Empty list: `in` → `false`, `not_in` → `true`. |
| `contains_any` | `list[str]` | Fact must be `str`. Unicode `NFC` normalize + `.lower()` both sides; true if fact contains any element as substring. `""` matches any present `str`. Empty list → `false`. |
| `is_missing` | (ignored) | True if fact is missing or `None` (`null`). |

> **Critical Rule:** For **every operator except `is_missing`**, if the fact is missing, `None`, or has an incompatible type for the operator/value, the leaf evaluates to **`False`**—**including `neq` and `not_in`**! A wrapping `{"not": ...}` then flips `False` to `True`.

---

## 2. Built-in Facts (8 Total)

Only these 8 built-in facts exist. Any other name is unknown (missing).

| Keyword | Type | Scope | Definition |
| :--- | :--- | :--- | :--- |
| `account.balance` | `int` | Money-out only | Available balance of `account_id` just before this event. |
| `txn.hour` | `int` | Money-out only | Dhaka hour (`0–23`) of `event.ts`. |
| `txn.geo_is_home` | `bool` | Money-out with `geo` | `event.geo == customer.home_geo` (missing if no `geo`). |
| `txn.amount_pct_of_monthly_avg` | `int` | Money-out only | `floor(amount * 100 / max(1, customer.avg_monthly_out))`. |
| `counterparty.is_new` | `bool` | `TRANSFER` only | `counterparty.first_seen is None`. |
| `counterparty.first_seen_days` | `int` | `TRANSFER` only | Calendar days in Dhaka (`+06:00`) between `counterparty.first_seen` (`YYYY-MM-DD`) and `event.ts.date()`. Missing if `first_seen is None`. |
| `counterparty.confirmed_fraud` | `bool` | `TRANSFER` only | `counterparty.account_id in session.confirmed_fraud_payees`. |
| `counterparty.mins_since_beneficiary_add` | `int` | `TRANSFER` only | `floor((event.ts - last_beneficiary_add.ts) / 60)` where `beneficiary.account_id == counterparty.account_id` and same `customer.id`. Missing if never. |

---

## 3. Features (`f.*`) Complete Table

### History Rules
- History = all valid, non-duplicate events already processed in this `session_id` in `seq` order (regardless of decision, including events from before `RULES_UPDATE`).
- **Key matching:** A past event only counts if it has the **same value** as the current event at the feature's key. If the current event lacks that key, the feature is **missing (`None`)**.
- **Window:** `[t - W * 60, t]` in seconds (both ends inclusive), where `t` is the current event's `ts`.
- **Minutes since:** `floor((t - t_prev) / 60)`.

### Feature Reference

| Keyword | Event Types | Key | Window | Current Event Counts? | Empty Default | Metric |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `f.agents_90m` | `MFS_CASHOUT` | `account_id` | 90m | **Yes** | `0` | Distinct `agent_id` count |
| `f.bills_20m` | `BILL_PAY` | `account_id` | 20m | No | `0` | Count |
| `f.card_30m` | `CARD_TXN` | `card_id` | 30m | No | `0` | Count |
| `f.card_cnt_5m` | `CARD_TXN` | `card_id` | 5m | No | `0` | Count |
| `f.card_count_10m` | `CARD_TXN` | `card_id` | 10m | No | `0` | Count |
| `f.card_max_120m` | `CARD_TXN` | `card_id` | 120m | **Yes** | `null` | Max `amount` |
| `f.card_max_30m` | `CARD_TXN` | `card_id` | 30m | No | `null` | Max `amount` |
| `f.card_txn_15m` | `CARD_TXN` | `card_id` | 15m | No | `0` | Count |
| `f.cash_count_60m` | `MFS_CASHOUT` | `customer.id` | 60m | No | `0` | Count |
| `f.cash_max_45m` | `MFS_CASHOUT` | `account_id` | 45m | No | `null` | Max `amount` |
| `f.cashouts_10m` | `MFS_CASHOUT` | `account_id` | 10m | No | `0` | Count |
| `f.cp_senders_30m` | `TRANSFER` | `counterparty.account_id` | 30m | **Yes** | `0` | Distinct `account_id` count |
| `f.cust_amt_60m` | `TRANSFER, LOGIN` | `customer.id` | 60m | No | `0` | Sum `amount` (skip if no amount) |
| `f.dev_big_60m` | `TRANSFER, MFS_CASHOUT` | `device_id` | 60m | No | `0` | Count where `amount >= 10000` |
| `f.dev_fail_30m` | `LOGIN` | `device_id` | 30m | No | `0` | Count where `success == False` |
| `f.dev_people_60m` | `LOGIN, TRANSFER` | `device_id` | 60m | No | `0` | Distinct `customer.id` count |
| `f.devices_60m` | `LOGIN` | `customer.id` | 60m | No | `0` | Distinct `device_id` count |
| `f.failed_25m` | `LOGIN` | `customer.id` | 25m | No | `0` | Count where `success == False` |
| `f.failed_logins_{20,30,45,60}m` | `LOGIN` | `customer.id` | 20/30/45/60m | No | `0` | Count where `success == False` |
| `f.last_memo` | `TRANSFER` | `account_id` | All night | No | `null` | `memo` of latest earlier transfer |
| `f.last_out_memo` | `TRANSFER, MFS_CASHOUT` | `account_id` | All night | No | `null` | `memo` of latest earlier |
| `f.last_reset_method` | `PASSWORD_RESET` | `customer.id` | All night | No | `null` | `method` of latest earlier |
| `f.mins_since_device_change` | `DEVICE_CHANGE` | `customer.id` | All night | No | `null` | `floor((t - t_last) / 60)` |
| `f.mins_since_fail` | `LOGIN` (`success==False`) | `customer.id` | All night | No | `null` | `floor((t - t_last) / 60)` |
| `f.mins_since_login` | `LOGIN` (`success==True`) | `customer.id` | All night | No | `null` | `floor((t - t_last) / 60)` |
| `f.mins_since_out` | `TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY` | `account_id` | All night | No | `null` | `floor((t - t_last) / 60)` |
| `f.mins_since_reset` | `PASSWORD_RESET` | `customer.id` | All night | No | `null` | `floor((t - t_last) / 60)` |
| `f.mins_since_sim_swap` | `SIM_SWAP` | `customer.id` | All night | No | `null` | `floor((t - t_last) / 60)` |
| `f.new_device` | `DEVICE_CHANGE` | `customer.id` | All night | No | `null` | `new_device_id` of latest earlier |
| `f.out_cnt_60m` | `TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY` | `account_id` | 60m | No | `0` | Count |
| `f.out_count_{10,15,20,25,30}m` | `TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY` | `account_id` | 10/15/20/25/30m | No | `0` | Count |
| `f.out_new_sum_90m` | `TRANSFER` | `account_id` | 90m | No | `0` | Sum `amount` where `counterparty.first_seen is None` |
| `f.out_sum_30m_inc` | `TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY` | `account_id` | 30m | **Yes** | `0` | Sum `amount` |
| `f.out_sum_{15,30,60,90}m` | `TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY` | `account_id` | 15/30/60/90m | No | `0` | Sum `amount` |
| `f.payers_60m` | `TRANSFER` | `counterparty.account_id` | 60m | No | `0` | Distinct `account_id` count |
| `f.senders_15m` | `TRANSFER` | `counterparty.account_id` | 15m | **Yes** | `0` | Distinct `account_id` count |
| `f.senders_to_cp_60m` | `TRANSFER` | `counterparty.account_id` | 60m | **Yes** | `0` | Distinct `account_id` count |
| `f.small_card_10m` | `CARD_TXN` | `card_id` | 10m | No | `0` | Count where `amount <= 100` |
| `f.tr_max_60m` | `TRANSFER` | `account_id` | 60m | No | `null` | Max `amount` |

---

## 4. What Goes in Response `facts`?

For every event that reaches **Step 4 (Rule Engine)**:
- Collect the set of all `fact` strings referenced in the `when` AST of **every `enabled: true` rule** in the current ruleset (even if a rule didn't match or wasn't reached because an earlier rule had `stop: true`).
- Include **only** built-in facts and `f.*` features from the Keyword Table.
- **Exclude:**
  - `event.*` fields
  - Facts only used by `enabled: false` rules
  - Unknown keywords not in the Keyword Table (omit or `null`).
