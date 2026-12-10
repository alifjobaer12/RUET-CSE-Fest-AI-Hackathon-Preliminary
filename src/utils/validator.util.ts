import { parseDateDays, parseDhakaTsSeconds } from "./time.util";
import { SessionState } from "../models/session.model";

export interface ValidationError {
  status: 400;
  error:
    | "MALFORMED_JSON"
    | "MISSING_FIELD"
    | "INVALID_FIELD"
    | "UNKNOWN_TYPE"
    | "UNKNOWN_SESSION"
    | "UNKNOWN_ACCOUNT";
}

export const MONEY_IN_TYPES = new Set(["SALARY_CREDIT", "REMITTANCE_IN"]);
export const MONEY_OUT_TYPES = new Set(["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"]);
const VALID_TYPES = new Set([
  "ANALYST_VERDICT",
  "BENEFICIARY_ADD",
  "BILL_PAY",
  "CARD_TXN",
  "DEVICE_CHANGE",
  "LOGIN",
  "MFS_CASHOUT",
  "PASSWORD_RESET",
  "REMITTANCE_IN",
  "RULES_UPDATE",
  "SALARY_CREDIT",
  "SESSION_END",
  "SESSION_START",
  "SIM_SWAP",
  "TRANSFER",
]);

const RAILS = new Set(["NPSB", "BEFTN", "RTGS", "INTERNAL"]);
const ENTRY_MODES = new Set(["ONLINE", "POS"]);
const VERDICTS = new Set(["FRAUD", "LEGIT"]);
const SEGMENTS = new Set(["STUDENT", "SALARIED", "BUSINESS", "ELDERLY", "EXPAT_FAMILY", "GENERAL"]);
const AGE_BANDS = new Set(["18-25", "26-35", "36-45", "46-59", "60+"]);

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const hasReq = (o: Record<string, unknown>, k: string): boolean =>
  Object.prototype.hasOwnProperty.call(o, k) && o[k] !== null && o[k] !== undefined;

function checkRequired(o: Record<string, unknown>, keys: string[]): ValidationError | null {
  for (const k of keys) {
    if (!hasReq(o, k)) return { status: 400, error: "MISSING_FIELD" };
  }
  return null;
}

function validateCustomer(c: unknown): ValidationError | null {
  if (!isObj(c)) return { status: 400, error: "INVALID_FIELD" };
  const req = checkRequired(c, [
    "id",
    "segment",
    "age_band",
    "account_age_days",
    "last_active_days",
    "avg_monthly_out",
    "home_geo",
  ]);
  if (req) return req;
  if (
    !isStr(c.id) ||
    !isStr(c.segment) ||
    !SEGMENTS.has(c.segment) ||
    !isStr(c.age_band) ||
    !AGE_BANDS.has(c.age_band) ||
    !isInt(c.account_age_days) ||
    c.account_age_days < 0 ||
    !isInt(c.last_active_days) ||
    c.last_active_days < 0 ||
    !isInt(c.avg_monthly_out) ||
    c.avg_monthly_out < 0 ||
    !isStr(c.home_geo)
  ) {
    return { status: 400, error: "INVALID_FIELD" };
  }
  return null;
}

function validateCounterparty(cp: unknown): ValidationError | null {
  if (!isObj(cp)) return { status: 400, error: "INVALID_FIELD" };
  const req = checkRequired(cp, ["account_id", "bank", "name"]);
  if (req) return req;
  if (!Object.prototype.hasOwnProperty.call(cp, "first_seen")) {
    return { status: 400, error: "MISSING_FIELD" };
  }
  if (!isStr(cp.account_id) || !isStr(cp.bank) || !isStr(cp.name)) {
    return { status: 400, error: "INVALID_FIELD" };
  }
  if (cp.first_seen !== null && parseDateDays(cp.first_seen) === null) {
    return { status: 400, error: "INVALID_FIELD" };
  }
  return null;
}

const REQUIRED_FIELDS: Record<string, string[]> = {
  ANALYST_VERDICT: ["ref_seq", "verdict"],
  BENEFICIARY_ADD: ["customer", "beneficiary"],
  BILL_PAY: ["customer", "account_id", "amount", "biller_category"],
  CARD_TXN: ["customer", "account_id", "amount", "card_id", "merchant", "entry_mode"],
  DEVICE_CHANGE: ["customer", "old_device_id", "new_device_id"],
  LOGIN: ["customer", "device_id", "geo", "success"],
  MFS_CASHOUT: ["customer", "account_id", "amount", "agent_id", "geo"],
  PASSWORD_RESET: ["customer", "device_id", "method"],
  REMITTANCE_IN: ["customer", "account_id", "amount", "source_country"],
  RULES_UPDATE: ["rules"],
  SALARY_CREDIT: ["customer", "account_id", "amount", "source"],
  SESSION_END: [],
  SESSION_START: ["config"],
  SIM_SWAP: ["customer"],
  TRANSFER: ["customer", "account_id", "amount", "rail", "device_id", "geo", "counterparty"],
};

export async function validateEvent(
  body: unknown,
  getSession: (id: string) => Promise<SessionState | undefined> | SessionState | undefined
): Promise<ValidationError | null> {
  if (!isObj(body)) return { status: 400, error: "MALFORMED_JSON" };

  const envMissing = checkRequired(body, ["session_id", "seq", "type", "ts", "received_at"]);
  if (envMissing) return envMissing;

  if (!isStr(body.type) || !VALID_TYPES.has(body.type)) {
    return { status: 400, error: "UNKNOWN_TYPE" };
  }

  if (
    !isStr(body.session_id) ||
    body.session_id.length === 0 ||
    !isInt(body.seq) ||
    body.seq < 1 ||
    parseDhakaTsSeconds(body.ts) === null ||
    parseDhakaTsSeconds(body.received_at) === null
  ) {
    return { status: 400, error: "INVALID_FIELD" };
  }

  const reqFields = REQUIRED_FIELDS[body.type];
  const typeMissing = checkRequired(body, reqFields);
  if (typeMissing) return typeMissing;

  if (reqFields.includes("customer")) {
    const ce = validateCustomer(body.customer);
    if (ce) return ce;
  }

  if (reqFields.includes("amount")) {
    if (!isInt(body.amount) || body.amount <= 0) return { status: 400, error: "INVALID_FIELD" };
  }

  if (reqFields.includes("account_id") && !isStr(body.account_id)) {
    return { status: 400, error: "INVALID_FIELD" };
  }

  if (body.memo !== undefined && body.memo !== null && !isStr(body.memo)) {
    return { status: 400, error: "INVALID_FIELD" };
  }

  switch (body.type) {
    case "SESSION_START": {
      if (body.seq !== 1) return { status: 400, error: "INVALID_FIELD" };
      const cfg = body.config;
      if (!isObj(cfg)) return { status: 400, error: "INVALID_FIELD" };
      const cm = checkRequired(cfg, [
        "night_start",
        "night_end",
        "hold_capacity_per_hour",
        "gap_timeout_ms",
        "accounts",
        "rules",
      ]);
      if (cm) return cm;
      if (
        parseDhakaTsSeconds(cfg.night_start) === null ||
        parseDhakaTsSeconds(cfg.night_end) === null ||
        !isInt(cfg.hold_capacity_per_hour) ||
        cfg.hold_capacity_per_hour < 0 ||
        !isInt(cfg.gap_timeout_ms) ||
        cfg.gap_timeout_ms < 0 ||
        !Array.isArray(cfg.accounts) ||
        !isObj(cfg.rules)
      ) {
        return { status: 400, error: "INVALID_FIELD" };
      }
      for (const acc of cfg.accounts) {
        if (!isObj(acc)) return { status: 400, error: "INVALID_FIELD" };
        const am = checkRequired(acc, ["account_id", "customer_id", "balance"]);
        if (am) return am;
        if (!isStr(acc.account_id) || !isStr(acc.customer_id) || !isInt(acc.balance) || acc.balance < 0) {
          return { status: 400, error: "INVALID_FIELD" };
        }
      }
      break;
    }
    case "RULES_UPDATE": {
      if (!isObj(body.rules)) return { status: 400, error: "INVALID_FIELD" };
      break;
    }
    case "TRANSFER": {
      if (!isStr(body.rail) || !RAILS.has(body.rail) || !isStr(body.device_id) || !isStr(body.geo)) {
        return { status: 400, error: "INVALID_FIELD" };
      }
      const cpe = validateCounterparty(body.counterparty);
      if (cpe) return cpe;
      break;
    }
    case "MFS_CASHOUT": {
      if (!isStr(body.agent_id) || !isStr(body.geo)) return { status: 400, error: "INVALID_FIELD" };
      break;
    }
    case "CARD_TXN": {
      if (!isStr(body.card_id) || !isStr(body.entry_mode) || !ENTRY_MODES.has(body.entry_mode)) {
        return { status: 400, error: "INVALID_FIELD" };
      }
      if (!isObj(body.merchant)) return { status: 400, error: "INVALID_FIELD" };
      const mm = checkRequired(body.merchant, ["id", "category", "country"]);
      if (mm) return mm;
      if (!isStr(body.merchant.id) || !isStr(body.merchant.category) || !isStr(body.merchant.country)) {
        return { status: 400, error: "INVALID_FIELD" };
      }
      break;
    }
    case "BILL_PAY": {
      if (!isStr(body.biller_category)) return { status: 400, error: "INVALID_FIELD" };
      break;
    }
    case "SALARY_CREDIT": {
      if (!isStr(body.source)) return { status: 400, error: "INVALID_FIELD" };
      break;
    }
    case "REMITTANCE_IN": {
      if (!isStr(body.source_country)) return { status: 400, error: "INVALID_FIELD" };
      break;
    }
    case "LOGIN": {
      if (!isStr(body.device_id) || !isStr(body.geo) || typeof body.success !== "boolean") {
        return { status: 400, error: "INVALID_FIELD" };
      }
      break;
    }
    case "DEVICE_CHANGE": {
      if (!isStr(body.old_device_id) || !isStr(body.new_device_id)) {
        return { status: 400, error: "INVALID_FIELD" };
      }
      break;
    }
    case "PASSWORD_RESET": {
      if (!isStr(body.device_id) || !isStr(body.method)) return { status: 400, error: "INVALID_FIELD" };
      break;
    }
    case "BENEFICIARY_ADD": {
      if (!isObj(body.beneficiary)) return { status: 400, error: "INVALID_FIELD" };
      const bm = checkRequired(body.beneficiary, ["account_id", "bank", "name"]);
      if (bm) return bm;
      if (!isStr(body.beneficiary.account_id) || !isStr(body.beneficiary.bank) || !isStr(body.beneficiary.name)) {
        return { status: 400, error: "INVALID_FIELD" };
      }
      break;
    }
    case "ANALYST_VERDICT": {
      if (!isInt(body.ref_seq) || body.ref_seq < 1 || !isStr(body.verdict) || !VERDICTS.has(body.verdict)) {
        return { status: 400, error: "INVALID_FIELD" };
      }
      break;
    }
  }

  if (body.type !== "SESSION_START") {
    const session = await getSession(body.session_id as string);
    if (!session) return { status: 400, error: "UNKNOWN_SESSION" };

    if (MONEY_IN_TYPES.has(body.type) || MONEY_OUT_TYPES.has(body.type)) {
      if (!session.accounts.has(body.account_id as string)) {
        return { status: 400, error: "UNKNOWN_ACCOUNT" };
      }
      if (body.type === "TRANSFER" && body.rail === "INTERNAL") {
        const cp = body.counterparty as Record<string, unknown>;
        if (!session.accounts.has(cp.account_id as string)) {
          return { status: 400, error: "UNKNOWN_ACCOUNT" };
        }
      }
    }
  }

  return null;
}
