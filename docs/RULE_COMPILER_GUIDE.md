# Natural Language Rule Compiler Guide

Each rule arrives with `id`, `priority`, `enabled`, and `text` (spoken English). Your compiler must turn `text` into the exact rule AST (`when`, `then`, `stop`) within the 8-second request budget.

---

## 1. Recommended Compilation Strategy: Hybrid (LLM + Schema Validation + Cache)

Because `text` wording varies freely across rulesets (see `Rule Language §1.7` example where `R-ATO-02` is rephrased completely in `R-2`), **an LLM with Structured Outputs (JSON Schema) + in-memory `(rule_text -> compiled_ast)` caching** is the fastest and most reliable way to build this in a 4-hour hackathon:

1. **Cache by `text`:** If the exact same English `text` appears again, reuse the compiled AST in `0 ms`.
2. **Batch compile per ruleset:** On `SESSION_START` or `RULES_UPDATE`, compile all rules in the ruleset in **one** parallel/batched LLM call (takes ~0.5–1.5s, well under the 8s limit).
3. **Strict System Prompt:** Embed the **exact Keyword Table** (`event.*`, 8 built-in facts, ~34 `f.*` features), the **AST schema**, and the **§1.7 conventions** directly in the prompt.
4. **Deterministic Post-Validation:**
   - Verify `then.decision` ∈ `{"APPROVE", "HOLD", "DECLINE"}`.
   - Verify `then.reason` ∈ `{"ACCOUNT_TAKEOVER", "MULE_ACTIVITY", "SOCIAL_ENGINEERING_SCAM", "CARD_TESTING", "DORMANT_REACTIVATION", "NONE"}`.
   - Verify `stop` is `bool` and `freeze` is `bool` (only `true` on `DECLINE`).
   - Verify every operator is valid (`eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in`, `not_in`, `contains_any`, `is_missing`).
   - If the text mentions a concept *not* in the Keyword Table (e.g., "risk score" or an undefined window like `120m` for `out_count`), instruct the LLM to emit `{"fact": "__unknown__", ...}` so it evaluates as a **missing fact** rather than hallucinating a keyword!

> **Tip:** If you want zero external API dependency (or as a backup if an API key rate-limits), you can also build a lightweight deterministic parser for the §1.7 templates, or use a fast local/hosted model like `gemini-2.5-flash` / `gpt-4o-mini` with `temperature=0`.

---

## 2. Exact §1.7 Conventions Reference (For Prompt & Parser)

### Outcomes (Always Exact)
| Phrase in `text` | Compiled Field |
| :--- | :--- |
| `approve it` | `then.decision = "APPROVE"` |
| `hold it` / `hold it for the analysts` | `then.decision = "HOLD"` |
| `decline it` | `then.decision = "DECLINE"` |
| `as an account takeover` | `then.reason = "ACCOUNT_TAKEOVER"` |
| `as mule activity` | `then.reason = "MULE_ACTIVITY"` |
| `as a social engineering scam` | `then.reason = "SOCIAL_ENGINEERING_SCAM"` |
| `as card testing` | `then.reason = "CARD_TESTING"` |
| `as a dormant reactivation` | `then.reason = "DORMANT_REACTIVATION"` |
| `with no fraud reason` | `then.reason = "NONE"` |
| `and freeze the account` | `then.freeze = true` (else `false`) |
| `and don't check any further rules` / `don't check any further rules` | `stop = true` |
| `and keep checking the rest` / `keep checking the rest` | `stop = false` |

### Operators & Logic
- `gte`: `"X or more"`, `"at least X"`
- `lte`: `"X or less"`, `"no more than X"`
- `gt`: `"more than X"`
- `lt`: `"less than X"`
- `eq`: `"is"`, `"equals"`
- `neq`: `"is not equal to"`, `"is something other than"`
- `in`: `"is one of"` (even for 1 item)
- `not_in`: `"is none of"` / `"is none of these"`
- `contains_any`: `"contains any of these, ignoring case:"`
- `is_missing`: `"is missing or null"`
- `not`: `"it is not the case that ..."` (wraps the whole group)
- `all`: `"both ... and ..."`, `"all of these:"`, `"three things:"`, `"when ... and ..."`
- `any`: `"either ... or ..."`, `"any one of these:"`
- Empty lists/groups: `"one of an empty list of values, which is never true"` → `in: []`; `"all of an empty list of conditions are met, which is always true"` → `all: []`.

### Enum Values Mapping
- **Event types (`event.type`):** `login`→`LOGIN`, `device change`→`DEVICE_CHANGE`, `SIM swap`→`SIM_SWAP`, `password reset`→`PASSWORD_RESET`, `beneficiary add`→`BENEFICIARY_ADD`, `transfer`→`TRANSFER`, `MFS cash-out`→`MFS_CASHOUT`, `card payment`→`CARD_TXN`, `bill payment`→`BILL_PAY`, `salary credit`→`SALARY_CREDIT`, `incoming remittance`→`REMITTANCE_IN`, `analyst verdict`→`ANALYST_VERDICT`.
- **Age bands (`event.customer.age_band`):** `"aged 60 or more"` → `"60+"`, etc.
- **Segments (`event.customer.segment`):** `"elderly customers"` → `"ELDERLY"`, `"salaried"` → `"SALARIED"`, `"students"` → `"STUDENT"`, `"business"` → `"BUSINESS"`, `"expat family"` → `"EXPAT_FAMILY"`, `"general"` → `"GENERAL"`.
- **Rails (`event.rail`):** `"sent by RTGS"` → `"RTGS"`, `NPSB`, `BEFTN`, `INTERNAL`.
- **Entry mode (`event.entry_mode`):** `ONLINE`, `POS`.
- **Typed literals:** When text says `"the number 1"` or `"the string \"7000\""`, preserve the exact JSON type (`1` vs `"7000"`).

---

## 3. Verification Check on `Night_Watch_Night_0.json`

In `Night_Watch_Night_0.json`:
- `seq 1` (`R-ATO-02`) compiles to:
  - `all`: `f.mins_since_sim_swap <= 60`, `counterparty.is_new == true`, `any`: [`event.amount >= 50000`, `f.out_count_10m >= 1`]
  - `then`: `DECLINE`, `ACCOUNT_TAKEOVER`, `freeze: true`, `stop: true`
- `seq 5` (`R-ATO-03`) compiles to:
  - `all`: `f.failed_logins_45m >= 2`, `f.mins_since_sim_swap <= 60`
  - `then`: `HOLD`, `ACCOUNT_TAKEOVER`, `freeze: false`, `stop: false`
- `seq 6` (`TRANSFER` of `15000`) matches `R-ATO-03` → `HOLD`, `matched_rules: ["R-ATO-03"]`, `balance_after: 65000`, `facts` contains `f.mins_since_sim_swap=15`, `counterparty.is_new=true`, `f.out_count_10m=0`, `f.failed_logins_45m=2`.
