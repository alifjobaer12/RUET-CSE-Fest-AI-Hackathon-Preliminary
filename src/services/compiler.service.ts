import { GoogleGenAI } from "@google/genai";
import { env } from "../config/env.config";
import { CompiledRule, CompiledRuleset, ConditionNode } from "../models/session.model";

export class CompilationError extends Error {}

interface CompiledBody {
  when: ConditionNode;
  then: { decision: "APPROVE" | "HOLD" | "DECLINE"; reason: string; freeze: boolean };
  stop: boolean;
}

const textCache = new Map<string, CompiledBody>();

function parseOutcome(text: string): {
  then: CompiledBody["then"];
  stop: boolean;
  condText: string;
} | null {
  const lower = text.toLowerCase();
  let decision: "APPROVE" | "HOLD" | "DECLINE" | null = null;
  if (/\bdecline it\b/.test(lower)) decision = "DECLINE";
  else if (/\bhold it\b/.test(lower)) decision = "HOLD";
  else if (/\bapprove it\b/.test(lower)) decision = "APPROVE";
  if (!decision) return null;

  let reason: string | null = null;
  if (lower.includes("as an account takeover")) reason = "ACCOUNT_TAKEOVER";
  else if (lower.includes("as mule activity")) reason = "MULE_ACTIVITY";
  else if (lower.includes("as a social engineering scam")) reason = "SOCIAL_ENGINEERING_SCAM";
  else if (lower.includes("as card testing")) reason = "CARD_TESTING";
  else if (lower.includes("as a dormant reactivation")) reason = "DORMANT_REACTIVATION";
  else if (lower.includes("with no fraud reason")) reason = "NONE";
  if (!reason) return null;

  const freeze = decision === "DECLINE" && lower.includes("freeze the account");
  let stop: boolean | null = null;
  if (lower.includes("don't check any further rules") || lower.includes("do not check any further rules")) {
    stop = true;
  } else if (lower.includes("keep checking the rest")) {
    stop = false;
  }
  if (stop === null) return null;

  const ifThen = /^if\s+(.+?),\s*then\s+/i.exec(text.trim());
  if (!ifThen) return null;
  return { then: { decision, reason, freeze }, stop, condText: ifThen[1].trim() };
}

function parseSimpleClause(clause: string): ConditionNode | null {
  const c = clause.trim();
  const amtGte = /^(?:the\s+)?amount\s+is\s+(\d+)\s+taka\s+or\s+more$/i.exec(c);
  if (amtGte) return { fact: "event.amount", op: "gte", value: Number(amtGte[1]) };
  const amtLte = /^(?:the\s+)?amount\s+is\s+(\d+)\s+taka\s+or\s+less$/i.exec(c);
  if (amtLte) return { fact: "event.amount", op: "lte", value: Number(amtLte[1]) };
  if (/^the bank's analysts have confirmed this payee as a fraudster$/i.test(c)) {
    return { fact: "counterparty.confirmed_fraud", op: "eq", value: true };
  }
  return null;
}

function tryDeterministicCompile(text: string): CompiledBody | null {
  const out = parseOutcome(text);
  if (!out) return null;
  if (/\b(?:either|not the case)\b|\bor\b(?!\s+(?:more|less)\b)/i.test(out.condText)) return null;
  const parts = out.condText.split(/\s+and\s+/i);
  const nodes: ConditionNode[] = [];
  for (const p of parts) {
    const node = parseSimpleClause(p);
    if (!node) return null;
    nodes.push(node);
  }
  if (nodes.length === 0) return null;
  return {
    when: nodes.length === 1 ? nodes[0] : { all: nodes },
    then: out.then,
    stop: out.stop,
  };
}

const VALID_DECISIONS = new Set(["APPROVE", "HOLD", "DECLINE"]);
const VALID_REASONS = new Set([
  "ACCOUNT_TAKEOVER",
  "MULE_ACTIVITY",
  "SOCIAL_ENGINEERING_SCAM",
  "CARD_TESTING",
  "DORMANT_REACTIVATION",
  "NONE",
]);
const VALID_OPS = new Set([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "not_in",
  "contains_any",
  "is_missing",
]);

function isValidCondition(node: unknown, depth = 0): node is ConditionNode {
  if (depth > 8 || typeof node !== "object" || node === null || Array.isArray(node)) return false;
  const o = node as Record<string, unknown>;
  if ("fact" in o && "op" in o) {
    return typeof o.fact === "string" && typeof o.op === "string" && VALID_OPS.has(o.op);
  }
  if ("all" in o && Array.isArray(o.all)) {
    return o.all.every((c) => isValidCondition(c, depth + 1));
  }
  if ("any" in o && Array.isArray(o.any)) {
    return o.any.every((c) => isValidCondition(c, depth + 1));
  }
  if ("not" in o) {
    return isValidCondition(o.not, depth + 1);
  }
  return false;
}

function validateCompiledBody(raw: unknown): CompiledBody {
  if (typeof raw !== "object" || raw === null) throw new CompilationError("Not an object");
  const o = raw as Record<string, unknown>;
  if (!isValidCondition(o.when)) throw new CompilationError("Invalid when condition");
  if (typeof o.then !== "object" || o.then === null) throw new CompilationError("Invalid then");
  const t = o.then as Record<string, unknown>;
  if (typeof t.decision !== "string" || !VALID_DECISIONS.has(t.decision)) {
    throw new CompilationError("Invalid decision");
  }
  if (typeof t.reason !== "string" || !VALID_REASONS.has(t.reason)) {
    throw new CompilationError("Invalid reason");
  }
  const freeze = t.freeze === true;
  if (freeze && t.decision !== "DECLINE") throw new CompilationError("Freeze only on DECLINE");
  if (typeof o.stop !== "boolean") throw new CompilationError("Invalid stop flag");

  return {
    when: o.when,
    then: {
      decision: t.decision as "APPROVE" | "HOLD" | "DECLINE",
      reason: t.reason,
      freeze,
    },
    stop: o.stop,
  };
}

const SYSTEM_PROMPT = `You are an exact compiler for Night Watch banking fraud rules.
Convert each English rule text into JSON matching:
{
  "results": [
    {
      "index": <number>,
      "when": <ConditionNode>,
      "then": { "decision": "APPROVE"|"HOLD"|"DECLINE", "reason": "ACCOUNT_TAKEOVER"|"MULE_ACTIVITY"|"SOCIAL_ENGINEERING_SCAM"|"CARD_TESTING"|"DORMANT_REACTIVATION"|"NONE", "freeze": <boolean> },
      "stop": <boolean>
    }
  ]
}

ConditionNode is one of:
- {"fact": "<keyword>", "op": "eq"|"neq"|"gt"|"gte"|"lt"|"lte"|"in"|"not_in"|"contains_any"|"is_missing", "value": <json_value>}
- {"all": [<ConditionNode>, ...]}
- {"any": [<ConditionNode>, ...]}
- {"not": <ConditionNode>}

EXACT KEYWORD TABLE (use ONLY these keywords, or "__unknown__" if a rule mentions something not in this table):
1. event.* fields:
event.type (values: LOGIN, DEVICE_CHANGE, SIM_SWAP, PASSWORD_RESET, BENEFICIARY_ADD, TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY, SALARY_CREDIT, REMITTANCE_IN, ANALYST_VERDICT)
event.amount, event.account_id, event.customer.id, event.customer.segment (STUDENT, SALARIED, BUSINESS, ELDERLY, EXPAT_FAMILY, GENERAL), event.customer.age_band (18-25, 26-35, 36-45, 46-59, 60+), event.customer.account_age_days, event.customer.last_active_days, event.customer.avg_monthly_out, event.customer.home_geo, event.geo, event.device_id, event.rail (NPSB, BEFTN, RTGS, INTERNAL), event.memo, event.counterparty.account_id, event.counterparty.bank, event.counterparty.name, event.counterparty.first_seen, event.agent_id, event.card_id, event.merchant.id, event.merchant.category, event.merchant.country, event.entry_mode (ONLINE, POS), event.biller_category, event.source, event.source_country, event.success, event.old_device_id, event.new_device_id, event.method, event.beneficiary.account_id, event.beneficiary.bank, event.beneficiary.name, event.ref_seq, event.verdict (FRAUD, LEGIT)

2. Built-in facts:
account.balance, txn.hour, txn.geo_is_home, txn.amount_pct_of_monthly_avg, counterparty.is_new, counterparty.first_seen_days, counterparty.confirmed_fraud, counterparty.mins_since_beneficiary_add

3. Features (f.*):
f.agents_90m (distinct MFS agents same account 90m incl current)
f.bills_20m (bill payments same account 20m)
f.card_30m (card payments same card 30m)
f.card_cnt_5m (card payments same card 5m)
f.card_count_10m (card payments same card 10m)
f.card_max_120m (largest card payment same card 120m incl current)
f.card_max_30m (largest card payment same card 30m)
f.card_txn_15m (card payments same card 15m)
f.cash_count_60m (MFS cash-outs same customer 60m)
f.cash_max_45m (largest MFS cash-out same account 45m)
f.cashouts_10m (MFS cash-outs same account 10m)
f.cp_senders_30m (distinct sender accounts to same payee 30m incl current)
f.cust_amt_60m (sum amount over transfers/logins same customer 60m)
f.dev_big_60m (transfers/MFS cash-outs >=10000 same device 60m)
f.dev_fail_30m (failed logins same device 30m)
f.dev_people_60m (distinct customers on logins/transfers same device 60m)
f.devices_60m (distinct devices on logins same customer 60m)
f.failed_25m (failed logins same customer 25m)
f.failed_logins_20m, f.failed_logins_30m, f.failed_logins_45m, f.failed_logins_60m (failed logins same customer in N min; ONLY 20, 30, 45, 60 exist)
f.last_memo (memo of latest earlier transfer same account)
f.last_out_memo (memo of latest earlier transfer or MFS cash-out same account)
f.last_reset_method (method of latest earlier password reset same customer)
f.mins_since_device_change (mins since latest device change same customer)
f.mins_since_fail (mins since latest failed login same customer)
f.mins_since_login (mins since latest successful login same customer)
f.mins_since_out (mins since latest outgoing payment: transfer, MFS cash-out, card payment, bill payment same account)
f.mins_since_reset (mins since latest password reset same customer)
f.mins_since_sim_swap (mins since latest SIM swap same customer)
f.new_device (new_device_id of latest device change same customer)
f.out_cnt_60m (outgoing payments same account 60m)
f.out_count_10m, f.out_count_15m, f.out_count_20m, f.out_count_25m, f.out_count_30m (outgoing payments same account in N min; ONLY 10, 15, 20, 25, 30 exist)
f.out_new_sum_90m (sum amount transfers to never-paid payee same account 90m)
f.out_sum_30m_inc (sum amount outgoing payments same account 30m incl current)
f.out_sum_15m, f.out_sum_30m, f.out_sum_60m, f.out_sum_90m (sum amount outgoing payments same account in N min; ONLY 15, 30, 60, 90 exist)
f.payers_60m (distinct sender accounts to same payee 60m)
f.senders_15m (distinct sender accounts to same payee 15m incl current)
f.senders_to_cp_60m (distinct sender accounts to same payee 60m incl current)
f.small_card_10m (card payments <= 100 same card 10m)
f.tr_max_60m (largest transfer same account 60m)

CONVENTIONS:
- "X or more" / "at least X" -> "gte"
- "X or less" / "no more than X" -> "lte"
- "more than X" -> "gt"
- "less than X" -> "lt"
- "is not equal to" / "is something other than" -> "neq"
- "is one of" -> "in" (array); "is none of" -> "not_in" (array)
- "contains any of these, ignoring case: ..." -> "contains_any" (array of strings)
- "is missing or null" -> "is_missing" (value: null)
- "it is not the case that ..." -> {"not": ...}
- "one of an empty list of values, which is never true" -> {"fact": ..., "op": "in", "value": []}
- "all of an empty list of conditions are met, which is always true" -> {"all": []}
- Preserve exact JSON types when text says "the number 1" (1) vs "the string \\"7000\\"" ("7000").
- "and freeze the account" -> freeze: true (only on DECLINE), else false.
- "don't check any further rules" -> stop: true; "keep checking the rest" -> stop: false.
- If a rule mentions a fact or window NOT in the table above (e.g. risk score, 120m out_count), use "__unknown__" as the fact name. Never invent a keyword.`;

let aiClient: GoogleGenAI | null = null;
function getClient(): GoogleGenAI {
  if (!env.GEMINI_API_KEY) throw new CompilationError("GEMINI_API_KEY is not set");
  if (!aiClient) aiClient = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  return aiClient;
}

export async function compileRuleset(rawRuleset: Record<string, unknown>): Promise<CompiledRuleset> {
  const version = String(rawRuleset.version ?? "");
  const def = rawRuleset.default as { decision: "APPROVE" | "HOLD" | "DECLINE"; reason: string };
  const rawRules = (rawRuleset.rules as Array<Record<string, unknown>>) || [];

  const uncached: Array<{ idx: number; text: string }> = [];
  const bodies: Array<CompiledBody | null> = new Array(rawRules.length).fill(null);

  for (let i = 0; i < rawRules.length; i++) {
    const text = String(rawRules[i].text ?? "");
    const hit = textCache.get(text);
    if (hit) {
      bodies[i] = hit;
    } else {
      const det = tryDeterministicCompile(text);
      if (det) {
        textCache.set(text, det);
        bodies[i] = det;
      } else {
        uncached.push({ idx: i, text });
      }
    }
  }

  if (uncached.length > 0) {
    const client = getClient();
    const promptPayload = uncached.map((u) => ({ index: u.idx, text: u.text }));
    const maxRetries = Math.max(1, env.LLM_MAX_RETRIES);
    const perAttemptMs = Math.max(500, env.LLM_TIMEOUT_MS);
    let lastErr: unknown;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, env.LLM_RETRY_DELAY_MS));
      const model = attempt % 2 === 1 && env.GEMINI_FALLBACK_MODEL ? env.GEMINI_FALLBACK_MODEL : env.GEMINI_MODEL;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), perAttemptMs);
      try {
        const resp = await client.models.generateContent({
          model,
          contents: JSON.stringify(promptPayload),
          config: {
            systemInstruction: SYSTEM_PROMPT,
            responseMimeType: "application/json",
            temperature: env.LLM_TEMPERATURE,
            abortSignal: controller.signal,
          },
        });
        const parsed = JSON.parse(resp.text || "{}") as { results?: Array<Record<string, unknown>> };
        if (!Array.isArray(parsed.results)) throw new CompilationError("Missing results array");
        for (const item of parsed.results) {
          const idx = item.index;
          if (typeof idx !== "number" || idx < 0 || idx >= rawRules.length) {
            throw new CompilationError("Invalid index");
          }
          const validated = validateCompiledBody(item);
          bodies[idx] = validated;
          textCache.set(String(rawRules[idx].text ?? ""), validated);
        }
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        console.error(`Rule compilation attempt ${attempt + 1} failed:`, err instanceof Error ? err.message : err);
      } finally {
        clearTimeout(timer);
      }
    }

    if (lastErr) {
      if (lastErr instanceof CompilationError) throw lastErr;
      throw new CompilationError(String(lastErr));
    }
  }

  const compiledRules: CompiledRule[] = [];
  for (let i = 0; i < rawRules.length; i++) {
    const body = bodies[i];
    if (!body) throw new CompilationError(`Rule ${i} missing compiled output`);
    compiledRules.push({
      id: String(rawRules[i].id),
      priority: Number(rawRules[i].priority),
      enabled: Boolean(rawRules[i].enabled),
      when: body.when,
      then: body.then,
      stop: body.stop,
    });
  }

  return {
    version,
    default: def,
    rules: compiledRules,
  };
}
