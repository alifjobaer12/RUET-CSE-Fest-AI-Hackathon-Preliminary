import { describe, it, expect } from "vitest";
import { resolveFact } from "../src/services/features.service";
import { SessionState } from "../src/models/session.model";

const TS = (isoMin: string) => `2026-12-10T${isoMin}:00+06:00`;

function makeSession(history: Array<Record<string, unknown>>): SessionState {
  return {
    sessionId: "S-FEAT",
    config: {
      nightStart: TS("22:00"),
      nightEnd: "2026-12-11T04:00:00+06:00",
      holdCapacityPerHour: 5,
      gapTimeoutMs: 1500,
    },
    accounts: new Map([["A-1", { customerId: "C-1", balance: 50000, frozen: false }]]),
    ruleset: { version: "R-1", default: { decision: "APPROVE", reason: "NONE" }, rules: [] },
    nextSeq: history.length + 1,
    gapDeadlineMs: null,
    processed: new Map(),
    history,
    openHolds: new Map(),
    holdsPerHour: new Map(),
    confirmedFraudPayees: new Set(["X-BAD"]),
  };
}

const cust = {
  id: "C-1",
  segment: "SALARIED",
  age_band: "26-35",
  account_age_days: 100,
  last_active_days: 1,
  avg_monthly_out: 30000,
  home_geo: "Dhaka",
};

describe("All Built-in Facts & f.* Features", () => {
  it("computes all 8 built-in facts accurately", () => {
    const history = [
      {
        seq: 2,
        type: "BENEFICIARY_ADD",
        ts: TS("22:10"),
        customer: cust,
        beneficiary: { account_id: "X-BAD", bank: "B", name: "N" },
      },
    ];
    const session = makeSession(history);
    const ev = {
      seq: 3,
      type: "TRANSFER",
      ts: TS("22:25"),
      customer: cust,
      account_id: "A-1",
      amount: 15000,
      rail: "NPSB",
      device_id: "D-1",
      geo: "Chittagong",
      counterparty: { account_id: "X-BAD", bank: "B", name: "N", first_seen: "2026-12-05" },
    };
    const cache = new Map<string, unknown>();

    expect(resolveFact("account.balance", ev, session, cache)).toBe(50000);
    expect(resolveFact("txn.hour", ev, session, cache)).toBe(22);
    expect(resolveFact("txn.geo_is_home", ev, session, cache)).toBe(false);
    expect(resolveFact("txn.amount_pct_of_monthly_avg", ev, session, cache)).toBe(50);
    expect(resolveFact("counterparty.is_new", ev, session, cache)).toBe(false);
    expect(resolveFact("counterparty.first_seen_days", ev, session, cache)).toBe(5);
    expect(resolveFact("counterparty.confirmed_fraud", ev, session, cache)).toBe(true);
    expect(resolveFact("counterparty.mins_since_beneficiary_add", ev, session, cache)).toBe(15);
  });

  it("computes sliding-window f.* features with inclusive/exclusive current event", () => {
    const history = [
      { seq: 2, type: "LOGIN", ts: TS("22:00"), customer: cust, device_id: "D-1", geo: "Dhaka", success: false },
      { seq: 3, type: "LOGIN", ts: TS("22:10"), customer: cust, device_id: "D-2", geo: "Dhaka", success: true },
      { seq: 4, type: "SIM_SWAP", ts: TS("22:12"), customer: cust },
      { seq: 5, type: "DEVICE_CHANGE", ts: TS("22:14"), customer: cust, old_device_id: "D-1", new_device_id: "D-3" },
      { seq: 6, type: "PASSWORD_RESET", ts: TS("22:15"), customer: cust, device_id: "D-3", method: "SMS_OTP" },
      { seq: 7, type: "MFS_CASHOUT", ts: TS("22:18"), customer: cust, account_id: "A-1", amount: 12000, agent_id: "AG-1", geo: "Dhaka", memo: "cash" },
      { seq: 8, type: "CARD_TXN", ts: TS("22:20"), customer: cust, account_id: "A-1", amount: 50, card_id: "CARD-1", merchant: { id: "M-1", category: "GROCERY", country: "BD" }, entry_mode: "POS" },
      { seq: 9, type: "BILL_PAY", ts: TS("22:22"), customer: cust, account_id: "A-1", amount: 500, biller_category: "ELECTRICITY" },
      {
        seq: 10,
        type: "TRANSFER",
        ts: TS("22:25"),
        customer: cust,
        account_id: "A-1",
        amount: 20000,
        rail: "NPSB",
        device_id: "D-3",
        geo: "Dhaka",
        counterparty: { account_id: "X-1", bank: "B", name: "N", first_seen: null },
        memo: "rent",
      },
    ];
    const session = makeSession(history);
    const curTransfer = {
      seq: 11,
      type: "TRANSFER",
      ts: TS("22:30"),
      customer: cust,
      account_id: "A-1",
      amount: 1000,
      rail: "NPSB",
      device_id: "D-3",
      geo: "Dhaka",
      counterparty: { account_id: "X-1", bank: "B", name: "N", first_seen: null },
    };
    const cache = new Map<string, unknown>();

    expect(resolveFact("f.failed_logins_30m", curTransfer, session, cache)).toBe(1);
    expect(resolveFact("f.devices_60m", curTransfer, session, cache)).toBe(2);
    expect(resolveFact("f.mins_since_sim_swap", curTransfer, session, cache)).toBe(18);
    expect(resolveFact("f.mins_since_device_change", curTransfer, session, cache)).toBe(16);
    expect(resolveFact("f.new_device", curTransfer, session, cache)).toBe("D-3");
    expect(resolveFact("f.last_reset_method", curTransfer, session, cache)).toBe("SMS_OTP");
    expect(resolveFact("f.last_memo", curTransfer, session, cache)).toBe("rent");
    expect(resolveFact("f.out_count_15m", curTransfer, session, cache)).toBe(4);
    expect(resolveFact("f.out_sum_15m", curTransfer, session, cache)).toBe(32550);
    expect(resolveFact("f.out_sum_30m_inc", curTransfer, session, cache)).toBe(33550); // includes current 1000
    expect(resolveFact("f.out_new_sum_90m", curTransfer, session, cache)).toBe(20000);
    expect(resolveFact("f.tr_max_60m", curTransfer, session, cache)).toBe(20000);
    expect(resolveFact("f.dev_big_60m", curTransfer, session, cache)).toBe(1);
    expect(resolveFact("f.senders_15m", curTransfer, session, cache)).toBe(1);
  });
});
