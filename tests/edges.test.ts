import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import app from "../src/app";
import { clearAllSessions } from "../src/services/session.service";

const TS = (min: number) => `2026-12-10T22:${String(min).padStart(2, "0")}:00+06:00`;

function makeSessionStart(sessionId: string, balance = 10000, holdCap = 1, gapMs = 200) {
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
        rules: [],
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

    // Send seq 3 without seq 2; should wait ~150ms and succeed
    const r3 = await request(app).post("/decide").send(makeTransfer("S-OOO", 3, 500));
    expect(r3.status).toBe(200);
    expect(r3.body.balance_after).toBe(4500);

    // Late seq 2 arrives -> 409 STALE_SEQ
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

    // Exact duplicate -> same response, no second debit
    const dup = await request(app).post("/decide").send(ev2);
    expect(dup.status).toBe(200);
    expect(dup.body).toEqual(first.body);

    // Different payload with same seq -> 409 PAYLOAD_MISMATCH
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

    // Valid seq 2 still works because 400s did not consume seq
    const ok = await request(app).post("/decide").send(makeTransfer("S-VAL", 2, 100));
    expect(ok.status).toBe(200);
    expect(ok.body.balance_after).toBe(4900);
  });
});
