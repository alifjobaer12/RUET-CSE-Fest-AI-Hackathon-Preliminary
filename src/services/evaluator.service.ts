import { CompiledRule, ConditionNode, SessionState } from "../models/session.model";
import { BUILTIN_FACT_NAMES, KNOWN_FEATURE_NAMES, resolveFact } from "./features.service";

export function collectEnabledFacts(rules: CompiledRule[]): Set<string> {
  const out = new Set<string>();
  const walk = (node: ConditionNode) => {
    if ("fact" in node) {
      if (BUILTIN_FACT_NAMES.has(node.fact) || KNOWN_FEATURE_NAMES.has(node.fact)) {
        out.add(node.fact);
      }
    } else if ("all" in node) {
      node.all.forEach(walk);
    } else if ("any" in node) {
      node.any.forEach(walk);
    } else if ("not" in node) {
      walk(node.not);
    }
  };
  for (const r of rules) {
    if (r.enabled) walk(r.when);
  }
  return out;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

function evalLeaf(
  factName: string,
  op: string,
  value: unknown,
  event: Record<string, unknown>,
  session: SessionState,
  cache: Map<string, unknown>
): boolean {
  const factVal = resolveFact(factName, event, session, cache);

  if (op === "is_missing") {
    return factVal === null || factVal === undefined;
  }

  // Missing or null -> false for EVERY operator except is_missing
  if (factVal === null || factVal === undefined) return false;

  switch (op) {
    case "eq":
      return typeof factVal === typeof value && factVal === value;
    case "neq":
      return typeof factVal === typeof value && factVal !== value;
    case "gt":
      return isNum(factVal) && isNum(value) && factVal > value;
    case "gte":
      return isNum(factVal) && isNum(value) && factVal >= value;
    case "lt":
      return isNum(factVal) && isNum(value) && factVal < value;
    case "lte":
      return isNum(factVal) && isNum(value) && factVal <= value;
    case "in":
      return Array.isArray(value) && value.some((el) => typeof el === typeof factVal && el === factVal);
    case "not_in":
      return Array.isArray(value) && !value.some((el) => typeof el === typeof factVal && el === factVal);
    case "contains_any": {
      if (typeof factVal !== "string" || !Array.isArray(value)) return false;
      const normFact = factVal.normalize("NFC").toLowerCase();
      return value.some(
        (el) => typeof el === "string" && normFact.includes(el.normalize("NFC").toLowerCase())
      );
    }
    default:
      return false;
  }
}

export function evalCondition(
  node: ConditionNode,
  event: Record<string, unknown>,
  session: SessionState,
  cache: Map<string, unknown>
): boolean {
  if ("fact" in node) {
    return evalLeaf(node.fact, node.op, node.value, event, session, cache);
  }
  if ("all" in node) {
    return node.all.every((c) => evalCondition(c, event, session, cache));
  }
  if ("any" in node) {
    return node.any.some((c) => evalCondition(c, event, session, cache));
  }
  if ("not" in node) {
    return !evalCondition(node.not, event, session, cache);
  }
  return false;
}
