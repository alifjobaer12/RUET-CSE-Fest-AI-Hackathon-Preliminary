import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import app from "../src/app";
import { clearAllSessions } from "../src/services/session.service";
import { evalCondition } from "../src/services/evaluator.service";
import { SessionState } from "../src/models/session.model";
import { tryDeterministicCompile } from "../src/utils/ruleParser.util";

const TS = (min: number) => `2026-12-10T22:${String(min).padStart(2, "0")}:00+06:00`;

function makeSessionStart(
  sessionId: string,
  balance = 10000,
  holdCap = 1,
  gapMs = 200,
  rules: Array<Record<string, unknown>> = []
) {
  return {
    session_id: sessionId,
    seq: 1,
    type: "SESSION_START",
    ts: TS(0),
    received_at: TS(0),
    config: {
      night_start: TS(0),
      night_end: "2026-12-11T04:00:00+06:00",
      hold_capacity_per_hour: holdCap,
      gap_timeout_ms: gapMs,
      accounts: [
        { account_id: "A-1", customer_id: "C-1", balance },
        { account_id: "A-2", customer_id: "C-2", balance: 0 },
      ],
      rules: {
        version: "R-1",
        default: { decision: "APPROVE", reason: "NONE" },
        rules,
      },
    },
  };
}

function makeTransfer(sessionId: string, seq: number, amount: number, rail = "NPSB", cpAcc = "X-1") {
  return {
    session_id: sessionId,
    seq,
    type: "TRANSFER",
    ts: TS(seq),
    received_at: TS(seq),
    customer: {
      id: "C-1",
      segment: "SALARIED",
      age_band: "26-35",
      account_age_days: 100,
      last_active_days: 1,
      avg_monthly_out: 10000,
      home_geo: "Dhaka",
    },
    account_id: "A-1",
    amount,
    rail,
    device_id: "D-1",
    geo: "Dhaka",
    counterparty: {
      account_id: cpAcc,
      bank: "Test Bank",
      name: "Payee",
      first_seen: null,
    },
  };
}

describe("Night Watch Edge Cases", () => {
  beforeEach(() => {
    clearAllSessions();
  });

  it("handles concurrent 30-request burst without double-spend", async () => {
    await request(app).post("/decide").send(makeSessionStart("S-CONC", 5000, 5, 200));

    const reqs = Array.from({ length: 30 }, (_, idx) =>
      request(app)
        .post("/decide")
        .send(makeTransfer("S-CONC", idx + 2, 1000))
    );
    const resps = await Promise.all(reqs);

    const approved = resps.filter((r) => r.body.decision === "APPROVE");
    const declined = resps.filter((r) => r.body.decision === "DECLINE");
    expect(approved.length).toBe(5);
    expect(declined.length).toBe(25);
    expect(declined.every((r) => r.body.reason_codes[0] === "INSUFFICIENT_FUNDS")).toBe(true);
  });

  it("handles OOO drop after gap_timeout_ms and returns 409 STALE_SEQ", async () => {
    await request(app).post("/decide").send(makeSessionStart("S-OOO", 5000, 5, 150));

    const r3 = await request(app).post("/decide").send(makeTransfer("S-OOO", 3, 500));
    expect(r3.status).toBe(200);
    expect(r3.body.balance_after).toBe(4500);

    const r2 = await request(app).post("/decide").send(makeTransfer("S-OOO", 2, 500));
    expect(r2.status).toBe(409);
    expect(r2.body).toEqual({ error: "STALE_SEQ" });
  });

  it("handles duplicate seq idempotency and 409 PAYLOAD_MISMATCH", async () => {
    await request(app).post("/decide").send(makeSessionStart("S-IDEM", 5000));
    const ev2 = makeTransfer("S-IDEM", 2, 1000);

    const first = await request(app).post("/decide").send(ev2);
    expect(first.status).toBe(200);
    expect(first.body.balance_after).toBe(4000);

    const dup = await request(app).post("/decide").send(ev2);
    expect(dup.status).toBe(200);
    expect(dup.body).toEqual(first.body);

    const mismatch = await request(app).post("/decide").send(makeTransfer("S-IDEM", 2, 2000));
    expect(mismatch.status).toBe(409);
    expect(mismatch.body).toEqual({ error: "PAYLOAD_MISMATCH" });
  });

  it("handles all six 400 validation errors without consuming seq", async () => {
    await request(app).post("/decide").send(makeSessionStart("S-VAL", 5000));

    const badJson = await request(app)
      .post("/decide")
      .set("Content-Type", "application/json")
      .send("{bad json");
    expect(badJson.status).toBe(400);
    expect(badJson.body).toEqual({ error: "MALFORMED_JSON" });

    const missing = await request(app).post("/decide").send({ session_id: "S-VAL", seq: 2 });
    expect(missing.status).toBe(400);
    expect(missing.body).toEqual({ error: "MISSING_FIELD" });

    const unknownType = await request(app)
      .post("/decide")
      .send({ session_id: "S-VAL", seq: 2, type: "HACK", ts: TS(2), received_at: TS(2) });
    expect(unknownType.status).toBe(400);
    expect(unknownType.body).toEqual({ error: "UNKNOWN_TYPE" });

    const invalidField = await request(app).post("/decide").send(makeTransfer("S-VAL", 2, -50));
    expect(invalidField.status).toBe(400);
    expect(invalidField.body).toEqual({ error: "INVALID_FIELD" });

    const unknownSess = await request(app).post("/decide").send(makeTransfer("S-NOPE", 2, 100));
    expect(unknownSess.status).toBe(400);
    expect(unknownSess.body).toEqual({ error: "UNKNOWN_SESSION" });

    const unknownAcc = await request(app)
      .post("/decide")
      .send({ ...makeTransfer("S-VAL", 2, 100), account_id: "A-999" });
    expect(unknownAcc.status).toBe(400);
    expect(unknownAcc.body).toEqual({ error: "UNKNOWN_ACCOUNT" });

    const ok = await request(app).post("/decide").send(makeTransfer("S-VAL", 2, 100));
    expect(ok.status).toBe(200);
    expect(ok.body.balance_after).toBe(4900);
  });

  it("enforces HOLD capacity, ANALYST_VERDICT (FRAUD/LEGIT), FREEZE, INTERNAL credit, and session isolation", async () => {
    // Rules:
    // R-HOLD (priority 10): amount >= 1000 and amount <= 2000 -> HOLD
    // R-FREEZE (priority 20): amount >= 5000 -> DECLINE and freeze
    const rules = [
      {
        id: "R-HOLD",
        priority: 10,
        enabled: true,
        text: "If the amount is 1000 Taka or more and the amount is 2000 Taka or less, then hold it for the analysts as mule activity, and don't check any further rules.",
      },
      {
        id: "R-FREEZE",
        priority: 20,
        enabled: true,
        text: "If the amount is 5000 Taka or more, then decline it as an account takeover, freeze the account, and don't check any further rules.",
      },
    ];

    await request(app).post("/decide").send(makeSessionStart("S-MECH", 10000, 1, 200, rules));

    // seq 2: INTERNAL transfer 1500 -> HOLD (uses 1/1 capacity for hour 22)
    const r2 = await request(app).post("/decide").send(makeTransfer("S-MECH", 2, 1500, "INTERNAL", "A-2"));
    expect(r2.status).toBe(200);
    expect(r2.body.decision).toBe("HOLD");
    expect(r2.body.balance_after).toBe(8500);

    // seq 3: transfer 1500 -> HOLD_CAPACITY_EXCEEDED -> APPROVE, matched_rules stays ["R-HOLD"]
    const r3 = await request(app).post("/decide").send(makeTransfer("S-MECH", 3, 1500));
    expect(r3.status).toBe(200);
    expect(r3.body.decision).toBe("APPROVE");
    expect(r3.body.reason_codes).toEqual(["HOLD_CAPACITY_EXCEEDED"]);
    expect(r3.body.matched_rules).toEqual(["R-HOLD"]);
    expect(r3.body.balance_after).toBe(7000);

    // seq 4: ANALYST_VERDICT LEGIT on seq 2 -> credits A-2 (1500)
    const r4 = await request(app).post("/decide").send({
      session_id: "S-MECH",
      seq: 4,
      type: "ANALYST_VERDICT",
      ts: TS(4),
      received_at: TS(4),
      ref_seq: 2,
      verdict: "LEGIT",
    });
    expect(r4.status).toBe(200);
    expect(r4.body.decision).toBe("ACK");

    // seq 5: transfer 5000 -> DECLINE + FREEZE A-1
    const r5 = await request(app).post("/decide").send(makeTransfer("S-MECH", 5, 5000));
    expect(r5.status).toBe(200);
    expect(r5.body.decision).toBe("DECLINE");
    expect(r5.body.actions).toEqual([{ type: "FREEZE", account_id: "A-1" }]);
    expect(r5.body.balance_after).toBe(7000);

    // seq 6: subsequent money-out on frozen A-1 -> DECLINE ACCOUNT_FROZEN
    const r6 = await request(app).post("/decide").send(makeTransfer("S-MECH", 6, 100));
    expect(r6.status).toBe(200);
    expect(r6.body.decision).toBe("DECLINE");
    expect(r6.body.reason_codes).toEqual(["ACCOUNT_FROZEN"]);

    // seq 7: SALARY_CREDIT still credits frozen A-1!
    const r7 = await request(app).post("/decide").send({
      session_id: "S-MECH",
      seq: 7,
      type: "SALARY_CREDIT",
      ts: TS(7),
      received_at: TS(7),
      customer: makeTransfer("S-MECH", 7, 100).customer,
      account_id: "A-1",
      amount: 1000,
      source: "Employer",
    });
    expect(r7.status).toBe(200);
    expect(r7.body.decision).toBe("APPROVE");
    expect(r7.body.balance_after).toBe(8000);

    // Separate session S-ISO is completely isolated (A-1 not frozen, balance 10000)
    await request(app).post("/decide").send(makeSessionStart("S-ISO", 10000, 1, 200));
    const rIso = await request(app).post("/decide").send(makeTransfer("S-ISO", 2, 100));
    expect(rIso.status).toBe(200);
    expect(rIso.body.decision).toBe("APPROVE");
    expect(rIso.body.balance_after).toBe(9900);
  }, 15000);

  it("handles ANALYST_VERDICT FRAUD (releases HOLD + sets counterparty.confirmed_fraud) and 422 semantics", async () => {
    const rules = [
      {
        id: "R-HOLD-ALL",
        priority: 10,
        enabled: true,
        text: "If the amount is 1000 Taka or more, then hold it for the analysts as mule activity, and keep checking the rest.",
      },
      {
        id: "R-CONFIRMED",
        priority: 5,
        enabled: true,
        text: "If the bank's analysts have confirmed this payee as a fraudster, then decline it as mule activity, and don't check any further rules.",
      },
    ];

    await request(app).post("/decide").send(makeSessionStart("S-VER", 10000, 5, 200, rules));

    // seq 2: 1500 to X-FRAUD -> HOLD (balance 8500)
    const r2 = await request(app).post("/decide").send(makeTransfer("S-VER", 2, 1500, "NPSB", "X-FRAUD"));
    expect(r2.status).toBe(200);
    expect(r2.body.decision).toBe("HOLD");
    expect(r2.body.balance_after).toBe(8500);
    expect(r2.body.facts["counterparty.confirmed_fraud"]).toBe(false);

    // seq 3: ANALYST_VERDICT FRAUD on seq 2 -> releases 1500 back to A-1, marks X-FRAUD
    const r3 = await request(app).post("/decide").send({
      session_id: "S-VER",
      seq: 3,
      type: "ANALYST_VERDICT",
      ts: TS(3),
      received_at: TS(3),
      ref_seq: 2,
      verdict: "FRAUD",
    });
    expect(r3.status).toBe(200);

    // seq 4: 500 to X-FRAUD -> DECLINE by R-CONFIRMED, balance restored to 10000
    const r4 = await request(app).post("/decide").send(makeTransfer("S-VER", 4, 500, "NPSB", "X-FRAUD"));
    expect(r4.status).toBe(200);
    expect(r4.body.decision).toBe("DECLINE");
    expect(r4.body.matched_rules).toEqual(["R-CONFIRMED"]);
    expect(r4.body.balance_after).toBe(10000);
    expect(r4.body.facts["counterparty.confirmed_fraud"]).toBe(true);

    // seq 5: RULES_UPDATE with malformed rule object missing text -> still compiles or triggers 422 if uncompilable
    // Force 422 by temporarily clearing GEMINI_API_KEY
    const prevKey = process.env.GEMINI_API_KEY;
    const { env } = await import("../src/config/env.config");
    const prevEnvKey = env.GEMINI_API_KEY;
    env.GEMINI_API_KEY = "";
    try {
      const badUpdate = {
        session_id: "S-VER",
        seq: 5,
        type: "RULES_UPDATE",
        ts: TS(5),
        received_at: TS(5),
        rules: {
          version: "R-BAD",
          default: { decision: "APPROVE", reason: "NONE" },
          rules: [
            {
              id: "R-NEW",
              priority: 1,
              enabled: true,
              text: "Some brand new uncached rule text 999999.",
            },
          ],
        },
      };
      const r5 = await request(app).post("/decide").send(badUpdate);
      expect(r5.status).toBe(422);
      expect(r5.body).toEqual({ error: "COMPILATION_FAILED" });

      // Duplicate of 422 replays 422
      const r5Dup = await request(app).post("/decide").send(badUpdate);
      expect(r5Dup.status).toBe(422);
      expect(r5Dup.body).toEqual({ error: "COMPILATION_FAILED" });
    } finally {
      env.GEMINI_API_KEY = prevEnvKey;
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }

    // seq 6: previous ruleset (R-CONFIRMED) still in force!
    const r6 = await request(app).post("/decide").send(makeTransfer("S-VER", 6, 500, "NPSB", "X-FRAUD"));
    expect(r6.status).toBe(200);
    expect(r6.body.decision).toBe("DECLINE");
    expect(r6.body.matched_rules).toEqual(["R-CONFIRMED"]);
  }, 15000);

  it("evaluates strict types, missing facts with not, and Unicode NFC contains_any", () => {
    const dummySession = { accounts: new Map(), history: [], confirmedFraudPayees: new Set() } as unknown as SessionState;
    const ev = { type: "TRANSFER", amount: 100, memo: "Café Bonus" };

    // boolean vs number strict check
    expect(evalCondition({ fact: "event.amount", op: "eq", value: true }, ev, dummySession, new Map())).toBe(false);
    // missing fact with neq is false, wrapped in not is true
    expect(evalCondition({ fact: "event.nonexistent", op: "neq", value: "x" }, ev, dummySession, new Map())).toBe(false);
    expect(
      evalCondition({ not: { fact: "event.nonexistent", op: "neq", value: "x" } }, ev, dummySession, new Map())
    ).toBe(true);
    // NFC normalization + case-insensitive contains_any
    expect(
      evalCondition({ fact: "event.memo", op: "contains_any", value: ["cafe\u0301"] }, ev, dummySession, new Map())
    ).toBe(true);
  });

  it("deterministically compiles common §1.7 patterns without LLM", () => {
    const r1 = tryDeterministicCompile(
      'If the customer is aged 60 or more and the memo contains any of these, ignoring case: "invest", "urgent", then hold it for the analysts as a social engineering scam, and keep checking the rest.'
    );
    expect(r1).toEqual({
      when: {
        all: [
          { fact: "event.customer.age_band", op: "eq", value: "60+" },
          { fact: "event.memo", op: "contains_any", value: ["invest", "urgent"] },
        ],
      },
      then: { decision: "HOLD", reason: "SOCIAL_ENGINEERING_SCAM", freeze: false },
      stop: false,
    });

    const r2 = tryDeterministicCompile(
      "If it's sent by RTGS and the amount is not equal to 1000, then approve it with no fraud reason, and don't check any further rules."
    );
    expect(r2).toEqual({
      when: {
        all: [
          { fact: "event.rail", op: "eq", value: "RTGS" },
          { fact: "event.amount", op: "neq", value: 1000 },
        ],
      },
      then: { decision: "APPROVE", reason: "NONE", freeze: false },
      stop: true,
    });
  });
});
