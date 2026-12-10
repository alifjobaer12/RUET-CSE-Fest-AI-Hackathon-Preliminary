import { SessionState } from "../models/session.model";
import { getDhakaCalendarDay, getDhakaHour, parseDateDays, parseDhakaTsSeconds } from "../utils/time.util";
import { MONEY_OUT_TYPES } from "../utils/validator.util";

export const BUILTIN_FACT_NAMES = new Set([
  "account.balance",
  "txn.hour",
  "txn.geo_is_home",
  "txn.amount_pct_of_monthly_avg",
  "counterparty.is_new",
  "counterparty.first_seen_days",
  "counterparty.confirmed_fraud",
  "counterparty.mins_since_beneficiary_add",
]);

export function getDottedPath(obj: Record<string, unknown>, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (typeof cur !== "object" || cur === null || Array.isArray(cur)) return null;
    cur = (cur as Record<string, unknown>)[part];
    if (cur === undefined) return null;
  }
  return cur;
}

const OUT_TYPES = new Set(["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"]);

interface FeatureSpec {
  types: Set<string>;
  keyPath: string;
  windowMin?: number;
  includeCurrent?: boolean;
  filter?: (ev: Record<string, unknown>) => boolean;
  mode: "count" | "sum" | "max" | "distinct" | "mins_since" | "latest_field";
  fieldPath?: string;
  defaultVal: unknown;
}

const FEATURE_SPECS: Record<string, FeatureSpec> = {
  "f.agents_90m": {
    types: new Set(["MFS_CASHOUT"]),
    keyPath: "account_id",
    windowMin: 90,
    includeCurrent: true,
    mode: "distinct",
    fieldPath: "agent_id",
    defaultVal: 0,
  },
  "f.bills_20m": { types: new Set(["BILL_PAY"]), keyPath: "account_id", windowMin: 20, mode: "count", defaultVal: 0 },
  "f.card_30m": { types: new Set(["CARD_TXN"]), keyPath: "card_id", windowMin: 30, mode: "count", defaultVal: 0 },
  "f.card_cnt_5m": { types: new Set(["CARD_TXN"]), keyPath: "card_id", windowMin: 5, mode: "count", defaultVal: 0 },
  "f.card_count_10m": { types: new Set(["CARD_TXN"]), keyPath: "card_id", windowMin: 10, mode: "count", defaultVal: 0 },
  "f.card_max_120m": {
    types: new Set(["CARD_TXN"]),
    keyPath: "card_id",
    windowMin: 120,
    includeCurrent: true,
    mode: "max",
    fieldPath: "amount",
    defaultVal: null,
  },
  "f.card_max_30m": {
    types: new Set(["CARD_TXN"]),
    keyPath: "card_id",
    windowMin: 30,
    mode: "max",
    fieldPath: "amount",
    defaultVal: null,
  },
  "f.card_txn_15m": { types: new Set(["CARD_TXN"]), keyPath: "card_id", windowMin: 15, mode: "count", defaultVal: 0 },
  "f.cash_count_60m": {
    types: new Set(["MFS_CASHOUT"]),
    keyPath: "customer.id",
    windowMin: 60,
    mode: "count",
    defaultVal: 0,
  },
  "f.cash_max_45m": {
    types: new Set(["MFS_CASHOUT"]),
    keyPath: "account_id",
    windowMin: 45,
    mode: "max",
    fieldPath: "amount",
    defaultVal: null,
  },
  "f.cashouts_10m": {
    types: new Set(["MFS_CASHOUT"]),
    keyPath: "account_id",
    windowMin: 10,
    mode: "count",
    defaultVal: 0,
  },
  "f.cp_senders_30m": {
    types: new Set(["TRANSFER"]),
    keyPath: "counterparty.account_id",
    windowMin: 30,
    includeCurrent: true,
    mode: "distinct",
    fieldPath: "account_id",
    defaultVal: 0,
  },
  "f.cust_amt_60m": {
    types: new Set(["TRANSFER", "LOGIN"]),
    keyPath: "customer.id",
    windowMin: 60,
    mode: "sum",
    fieldPath: "amount",
    defaultVal: 0,
  },
  "f.dev_big_60m": {
    types: new Set(["TRANSFER", "MFS_CASHOUT"]),
    keyPath: "device_id",
    windowMin: 60,
    filter: (e) => typeof e.amount === "number" && e.amount >= 10000,
    mode: "count",
    defaultVal: 0,
  },
  "f.dev_fail_30m": {
    types: new Set(["LOGIN"]),
    keyPath: "device_id",
    windowMin: 30,
    filter: (e) => e.success === false,
    mode: "count",
    defaultVal: 0,
  },
  "f.dev_people_60m": {
    types: new Set(["LOGIN", "TRANSFER"]),
    keyPath: "device_id",
    windowMin: 60,
    mode: "distinct",
    fieldPath: "customer.id",
    defaultVal: 0,
  },
  "f.devices_60m": {
    types: new Set(["LOGIN"]),
    keyPath: "customer.id",
    windowMin: 60,
    mode: "distinct",
    fieldPath: "device_id",
    defaultVal: 0,
  },
  "f.failed_25m": {
    types: new Set(["LOGIN"]),
    keyPath: "customer.id",
    windowMin: 25,
    filter: (e) => e.success === false,
    mode: "count",
    defaultVal: 0,
  },
  "f.last_memo": {
    types: new Set(["TRANSFER"]),
    keyPath: "account_id",
    mode: "latest_field",
    fieldPath: "memo",
    defaultVal: null,
  },
  "f.last_out_memo": {
    types: new Set(["TRANSFER", "MFS_CASHOUT"]),
    keyPath: "account_id",
    mode: "latest_field",
    fieldPath: "memo",
    defaultVal: null,
  },
  "f.last_reset_method": {
    types: new Set(["PASSWORD_RESET"]),
    keyPath: "customer.id",
    mode: "latest_field",
    fieldPath: "method",
    defaultVal: null,
  },
  "f.mins_since_device_change": {
    types: new Set(["DEVICE_CHANGE"]),
    keyPath: "customer.id",
    mode: "mins_since",
    defaultVal: null,
  },
  "f.mins_since_fail": {
    types: new Set(["LOGIN"]),
    keyPath: "customer.id",
    filter: (e) => e.success === false,
    mode: "mins_since",
    defaultVal: null,
  },
  "f.mins_since_login": {
    types: new Set(["LOGIN"]),
    keyPath: "customer.id",
    filter: (e) => e.success === true,
    mode: "mins_since",
    defaultVal: null,
  },
  "f.mins_since_out": { types: OUT_TYPES, keyPath: "account_id", mode: "mins_since", defaultVal: null },
  "f.mins_since_reset": {
    types: new Set(["PASSWORD_RESET"]),
    keyPath: "customer.id",
    mode: "mins_since",
    defaultVal: null,
  },
  "f.mins_since_sim_swap": {
    types: new Set(["SIM_SWAP"]),
    keyPath: "customer.id",
    mode: "mins_since",
    defaultVal: null,
  },
  "f.new_device": {
    types: new Set(["DEVICE_CHANGE"]),
    keyPath: "customer.id",
    mode: "latest_field",
    fieldPath: "new_device_id",
    defaultVal: null,
  },
  "f.out_cnt_60m": { types: OUT_TYPES, keyPath: "account_id", windowMin: 60, mode: "count", defaultVal: 0 },
  "f.out_new_sum_90m": {
    types: new Set(["TRANSFER"]),
    keyPath: "account_id",
    windowMin: 90,
    filter: (e) => getDottedPath(e, "counterparty.first_seen") === null,
    mode: "sum",
    fieldPath: "amount",
    defaultVal: 0,
  },
  "f.out_sum_30m_inc": {
    types: OUT_TYPES,
    keyPath: "account_id",
    windowMin: 30,
    includeCurrent: true,
    mode: "sum",
    fieldPath: "amount",
    defaultVal: 0,
  },
  "f.payers_60m": {
    types: new Set(["TRANSFER"]),
    keyPath: "counterparty.account_id",
    windowMin: 60,
    mode: "distinct",
    fieldPath: "account_id",
    defaultVal: 0,
  },
  "f.senders_15m": {
    types: new Set(["TRANSFER"]),
    keyPath: "counterparty.account_id",
    windowMin: 15,
    includeCurrent: true,
    mode: "distinct",
    fieldPath: "account_id",
    defaultVal: 0,
  },
  "f.senders_to_cp_60m": {
    types: new Set(["TRANSFER"]),
    keyPath: "counterparty.account_id",
    windowMin: 60,
    includeCurrent: true,
    mode: "distinct",
    fieldPath: "account_id",
    defaultVal: 0,
  },
  "f.small_card_10m": {
    types: new Set(["CARD_TXN"]),
    keyPath: "card_id",
    windowMin: 10,
    filter: (e) => typeof e.amount === "number" && e.amount <= 100,
    mode: "count",
    defaultVal: 0,
  },
  "f.tr_max_60m": {
    types: new Set(["TRANSFER"]),
    keyPath: "account_id",
    windowMin: 60,
    mode: "max",
    fieldPath: "amount",
    defaultVal: null,
  },
};

for (const w of [20, 30, 45, 60]) {
  FEATURE_SPECS[`f.failed_logins_${w}m`] = {
    types: new Set(["LOGIN"]),
    keyPath: "customer.id",
    windowMin: w,
    filter: (e) => e.success === false,
    mode: "count",
    defaultVal: 0,
  };
}
for (const w of [10, 15, 20, 25, 30]) {
  FEATURE_SPECS[`f.out_count_${w}m`] = {
    types: OUT_TYPES,
    keyPath: "account_id",
    windowMin: w,
    mode: "count",
    defaultVal: 0,
  };
}
for (const w of [15, 30, 60, 90]) {
  FEATURE_SPECS[`f.out_sum_${w}m`] = {
    types: OUT_TYPES,
    keyPath: "account_id",
    windowMin: w,
    mode: "sum",
    fieldPath: "amount",
    defaultVal: 0,
  };
}

export const KNOWN_FEATURE_NAMES = new Set(Object.keys(FEATURE_SPECS));

export function computeBuiltinFact(
  name: string,
  event: Record<string, unknown>,
  session: SessionState
): unknown {
  const type = event.type as string;
  const isMoneyOut = MONEY_OUT_TYPES.has(type);
  const isTransfer = type === "TRANSFER";

  switch (name) {
    case "account.balance":
      return isMoneyOut ? (session.accounts.get(event.account_id as string)?.balance ?? null) : null;
    case "txn.hour":
      return isMoneyOut ? getDhakaHour(event.ts as string) : null;
    case "txn.geo_is_home":
      if (!isMoneyOut || event.geo === undefined || event.geo === null) return null;
      return event.geo === getDottedPath(event, "customer.home_geo");
    case "txn.amount_pct_of_monthly_avg": {
      if (!isMoneyOut) return null;
      const amt = event.amount as number;
      const avg = getDottedPath(event, "customer.avg_monthly_out") as number;
      return Math.floor((amt * 100) / Math.max(1, avg));
    }
    case "counterparty.is_new":
      return isTransfer ? getDottedPath(event, "counterparty.first_seen") === null : null;
    case "counterparty.first_seen_days": {
      if (!isTransfer) return null;
      const fs = getDottedPath(event, "counterparty.first_seen");
      if (fs === null) return null;
      const fsDay = parseDateDays(fs);
      if (fsDay === null) return null;
      return getDhakaCalendarDay(event.ts as string) - fsDay;
    }
    case "counterparty.confirmed_fraud":
      if (!isTransfer) return null;
      return session.confirmedFraudPayees.has(getDottedPath(event, "counterparty.account_id") as string);
    case "counterparty.mins_since_beneficiary_add": {
      if (!isTransfer) return null;
      const custId = getDottedPath(event, "customer.id");
      const cpAcc = getDottedPath(event, "counterparty.account_id");
      const nowSec = parseDhakaTsSeconds(event.ts as string)!;
      for (let i = session.history.length - 1; i >= 0; i--) {
        const h = session.history[i];
        if (
          h.type === "BENEFICIARY_ADD" &&
          getDottedPath(h, "customer.id") === custId &&
          getDottedPath(h, "beneficiary.account_id") === cpAcc
        ) {
          const prevSec = parseDhakaTsSeconds(h.ts as string)!;
          return Math.floor((nowSec - prevSec) / 60);
        }
      }
      return null;
    }
    default:
      return null;
  }
}

export function computeFeature(
  name: string,
  event: Record<string, unknown>,
  session: SessionState
): unknown {
  const spec = FEATURE_SPECS[name];
  if (!spec) return null;

  const curKey = getDottedPath(event, spec.keyPath);
  if (curKey === null || curKey === undefined) return null;

  const nowSec = parseDhakaTsSeconds(event.ts as string)!;
  const minSec = spec.windowMin !== undefined ? nowSec - spec.windowMin * 60 : -Infinity;

  const candidates: Array<Record<string, unknown>> = [];
  for (const h of session.history) {
    if (!spec.types.has(h.type as string)) continue;
    if (getDottedPath(h, spec.keyPath) !== curKey) continue;
    const hSec = parseDhakaTsSeconds(h.ts as string)!;
    if (hSec < minSec || hSec > nowSec) continue;
    if (spec.filter && !spec.filter(h)) continue;
    candidates.push(h);
  }

  if (spec.includeCurrent && spec.types.has(event.type as string)) {
    if (!spec.filter || spec.filter(event)) {
      candidates.push(event);
    }
  }

  if (candidates.length === 0) return spec.defaultVal;

  switch (spec.mode) {
    case "count":
      return candidates.length;
    case "sum": {
      let total = 0;
      for (const c of candidates) {
        const v = getDottedPath(c, spec.fieldPath!);
        if (typeof v === "number") total += v;
      }
      return total;
    }
    case "max": {
      let best: number | null = null;
      for (const c of candidates) {
        const v = getDottedPath(c, spec.fieldPath!);
        if (typeof v === "number" && (best === null || v > best)) best = v;
      }
      return best;
    }
    case "distinct": {
      const seen = new Set<unknown>();
      for (const c of candidates) {
        const v = getDottedPath(c, spec.fieldPath!);
        if (v !== null && v !== undefined) seen.add(v);
      }
      return seen.size;
    }
    case "mins_since": {
      const last = candidates[candidates.length - 1];
      const prevSec = parseDhakaTsSeconds(last.ts as string)!;
      return Math.floor((nowSec - prevSec) / 60);
    }
    case "latest_field": {
      const last = candidates[candidates.length - 1];
      return getDottedPath(last, spec.fieldPath!);
    }
  }
}

export function resolveFact(
  factName: string,
  event: Record<string, unknown>,
  session: SessionState,
  cache: Map<string, unknown>
): unknown {
  if (cache.has(factName)) return cache.get(factName);
  let val: unknown = null;
  if (factName.startsWith("event.")) {
    val = getDottedPath(event, factName.slice(6));
  } else if (BUILTIN_FACT_NAMES.has(factName)) {
    val = computeBuiltinFact(factName, event, session);
  } else if (KNOWN_FEATURE_NAMES.has(factName)) {
    val = computeFeature(factName, event, session);
  }
  cache.set(factName, val);
  return val;
}
