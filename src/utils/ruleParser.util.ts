import { ConditionNode } from "../models/session.model";

export interface ParsedRuleBody {
  when: ConditionNode;
  then: { decision: "APPROVE" | "HOLD" | "DECLINE"; reason: string; freeze: boolean };
  stop: boolean;
}

function parseOutcome(text: string): {
  then: ParsedRuleBody["then"];
  stop: boolean;
  condText: string;
} | null {
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();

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

  // Form 1: "If <cond>, [then] <outcome>."
  const ifThen = /^if\s+(.+?),\s*(?:then\s+)?(?=(?:approve|hold|decline)\s+it\b)/i.exec(trimmed);
  if (ifThen) {
    return { then: { decision, reason, freeze }, stop, condText: ifThen[1].trim() };
  }

  // Form 2: "<outcome> when [N things come together:] <cond>. [Once that matches, ...]"
  const whenMatch = /\bwhen\s+(?:(?:two|three|four|five|\d+)\s+things\s+come\s+together:\s*)?(.+?)(?:\.\s*(?:once\s+that\s+matches|don't\s+check|do\s+not\s+check|keep\s+checking)|\s+(?:and\s+)?(?:don't\s+check|do\s+not\s+check|keep\s+checking)|\.?$)/i.exec(
    trimmed
  );
  if (whenMatch) {
    return { then: { decision, reason, freeze }, stop, condText: whenMatch[1].trim() };
  }

  return null;
}

function parseOpNum(phrase: string): { op: string; value: number } | null {
  let m: RegExpExecArray | null;
  if ((m = /^(?:is\s+)?(-?\d+)\s+(?:taka|minutes|times|days)?\s*(?:ago\s+)?or\s+more(?:\s+(?:taka|minutes|times|days))?$/i.exec(phrase)) ||
      (m = /^(?:is\s+)?at\s+least\s+(-?\d+)(?:\s+(?:taka|minutes|times|days))?$/i.exec(phrase))) {
    return { op: "gte", value: Number(m[1]) };
  }
  if ((m = /^(?:is\s+|was\s+)?(-?\d+)\s+(?:taka|minutes|times|days)?\s*(?:ago\s+)?or\s+less(?:\s+(?:taka|minutes|times|days))?$/i.exec(phrase)) ||
      (m = /^(?:is\s+)?no\s+more\s+than\s+(-?\d+)(?:\s+(?:taka|minutes|times|days))?$/i.exec(phrase))) {
    return { op: "lte", value: Number(m[1]) };
  }
  if ((m = /^(?:is\s+)?more\s+than\s+(-?\d+)(?:\s+(?:taka|minutes|times|days))?$/i.exec(phrase))) {
    return { op: "gt", value: Number(m[1]) };
  }
  if ((m = /^(?:is\s+)?less\s+than\s+(-?\d+)(?:\s+(?:taka|minutes|times|days))?$/i.exec(phrase))) {
    return { op: "lt", value: Number(m[1]) };
  }
  if ((m = /^(?:is\s+not\s+equal\s+to|is\s+something\s+other\s+than)\s+(-?\d+)(?:\s+(?:taka|minutes|times|days))?$/i.exec(phrase))) {
    return { op: "neq", value: Number(m[1]) };
  }
  if ((m = /^(?:is|equals)\s+(-?\d+)(?:\s+(?:taka|minutes|times|days))?$/i.exec(phrase))) {
    return { op: "eq", value: Number(m[1]) };
  }
  return null;
}

function parseAtomic(raw: string): ConditionNode | null {
  const c = raw.trim().replace(/\.$/, "");
  let m: RegExpExecArray | null;

  // Amount
  if ((m = /^(?:the\s+)?amount\s+(.+)$/i.exec(c))) {
    const num = parseOpNum(m[1].trim());
    if (num) return { fact: "event.amount", op: num.op, value: num.value };
  }

  // SIM swap mins
  if ((m = /^(?:the\s+|their\s+)?(?:customer's\s+)?(?:latest\s+)?SIM\s+(?:was\s+swapped|swap\s+was)\s+(.+)$/i.exec(c))) {
    const num = parseOpNum(m[1].trim());
    if (num) return { fact: "f.mins_since_sim_swap", op: num.op, value: num.value };
  }

  // Counterparty is new
  if (/^(?:it(?:'s|\s+is)\s+a\s+transfer\s+to\s+a\s+payee\s+(?:they|this\s+customer)\s+(?:have|has)\s+never\s+paid\s+before)$/i.test(c)) {
    return { fact: "counterparty.is_new", op: "eq", value: true };
  }

  // Confirmed fraud payee
  if (/^the\s+bank's\s+analysts\s+have\s+confirmed\s+this\s+payee\s+as\s+a\s+fraudster$/i.test(c)) {
    return { fact: "counterparty.confirmed_fraud", op: "eq", value: true };
  }

  // Outgoing payments count in N minutes
  if (
    (m = /^(?:the|this)\s+account\s+(?:has\s+)?already\s+(?:sent|made)\s+(.+?)\s+outgoing\s+payments?\s*\([^)]+\)\s+in\s+the\s+(\d+)\s+minutes\s+before\s+this\s+one$/i.exec(
      c
    ))
  ) {
    const w = Number(m[2]);
    if ([10, 15, 20, 25, 30].includes(w)) {
      const num = parseOpNum(m[1].trim());
      if (num) return { fact: `f.out_count_${w}m`, op: num.op, value: num.value };
    }
    if (w === 60) {
      const num = parseOpNum(m[1].trim());
      if (num) return { fact: "f.out_cnt_60m", op: num.op, value: num.value };
    }
  }

  // Failed logins in N minutes
  if (
    (m = /^(?:the\s+)?customer\s+has\s+failed\s+to\s+log\s+in\s+(.+?)\s+in\s+the\s+(\d+)\s+minutes\s+before\s+this\s+event$/i.exec(
      c
    ))
  ) {
    const w = Number(m[2]);
    const num = parseOpNum(m[1].trim());
    if (num) {
      if (w === 25) return { fact: "f.failed_25m", op: num.op, value: num.value };
      if ([20, 30, 45, 60].includes(w)) return { fact: `f.failed_logins_${w}m`, op: num.op, value: num.value };
    }
  }

  // Memo contains_any ignoring case
  if ((m = /^(?:the\s+)?memo\s+contains\s+any\s+of\s+these,\s*ignoring\s+case:\s*(.+)$/i.exec(c))) {
    const quoted = Array.from(m[1].matchAll(/"([^"]*)"/g)).map((x) => x[1]);
    if (quoted.length > 0) return { fact: "event.memo", op: "contains_any", value: quoted };
  }

  // Rail
  if ((m = /^(?:it(?:'s|\s+is)\s+)?sent\s+by\s+(NPSB|BEFTN|RTGS|INTERNAL)$/i.exec(c))) {
    return { fact: "event.rail", op: "eq", value: m[1].toUpperCase() };
  }

  // Customer segment
  if (/^(?:the\s+customer\s+is\s+(?:an?\s+)?elderly(?:\s+customer)?|elderly\s+customers?)$/i.test(c)) {
    return { fact: "event.customer.segment", op: "eq", value: "ELDERLY" };
  }

  // Age band 60+
  if (/^(?:the\s+customer\s+is\s+)?aged\s+60\s+or\s+more$/i.test(c)) {
    return { fact: "event.customer.age_band", op: "eq", value: "60+" };
  }

  return null;
}

function splitTopLevel(text: string, sepRe: RegExp): string[] {
  let depth = 0;
  let inQuotes = false;
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes) {
      if (ch === "(") depth++;
      else if (ch === ")" && depth > 0) depth--;
      else if (depth === 0) {
        const slice = text.slice(i);
        const m = sepRe.exec(slice);
        if (m && m.index === 0) {
          parts.push(text.slice(start, i));
          i += m[0].length - 1;
          start = i + 1;
        }
      }
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

function parseCondition(raw: string): ConditionNode | null {
  const s = raw.trim().replace(/^both\s+/i, "");

  // Handle "either X or Y" at top level
  if (/^either\s+/i.test(s)) {
    const inner = s.replace(/^either\s+/i, "");
    const orParts = splitTopLevel(inner, /\s+or\s+(?!more\b|less\b)/i);
    if (orParts.length >= 2) {
      const nodes = orParts.map(parseCondition);
      if (nodes.every((n): n is ConditionNode => n !== null)) return { any: nodes };
    }
  }

  // Split top-level AND connectors used by §1.7
  const andParts = splitTopLevel(
    s,
    /(?:,\s*and\s+on\s+top\s+of\s+both\s+of\s+those\s+|,\s*and\s+|,\s+(?=either\b|it's\b|the\s+|this\s+)|\s+and\s+)/i
  );
  if (andParts.length > 1) {
    const nodes = andParts.map(parseCondition);
    if (nodes.every((n): n is ConditionNode => n !== null)) return { all: nodes };
    return null;
  }

  return parseAtomic(s);
}

export function tryDeterministicCompile(text: string): ParsedRuleBody | null {
  const out = parseOutcome(text);
  if (!out) return null;
  if (/\bit is not the case that\b/i.test(out.condText)) return null;
  const when = parseCondition(out.condText);
  if (!when) return null;
  return { when, then: out.then, stop: out.stop };
}
