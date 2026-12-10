import { SessionState } from "../models/session.model";
import { getDhakaHour } from "../utils/time.util";
import { MONEY_IN_TYPES, MONEY_OUT_TYPES } from "../utils/validator.util";
import { collectEnabledFacts, evalCondition } from "./evaluator.service";
import { getDottedPath, resolveFact } from "./features.service";

const ACK_BODY = {
  decision: "ACK",
  reason_codes: ["NONE"],
  matched_rules: [],
  actions: [],
};

export function processValidEvent(
  event: Record<string, unknown>,
  session: SessionState
): Record<string, unknown> {
  const type = event.type as string;
  const seq = event.seq as number;

  if (type === "ANALYST_VERDICT") {
    const refSeq = event.ref_seq as number;
    const verdict = event.verdict as string;
    const hold = session.openHolds.get(refSeq);
    if (hold) {
      session.openHolds.delete(refSeq);
      if (verdict === "FRAUD") {
        const sender = session.accounts.get(hold.accountId);
        if (sender) sender.balance += hold.amount;
      } else if (verdict === "LEGIT" && hold.rail === "INTERNAL" && hold.counterpartyAccountId) {
        const receiver = session.accounts.get(hold.counterpartyAccountId);
        if (receiver) receiver.balance += hold.amount;
      }
    }
    if (verdict === "FRAUD") {
      const refEv = session.history.find((h) => h.seq === refSeq);
      if (refEv && refEv.type === "TRANSFER") {
        const cpAcc = getDottedPath(refEv, "counterparty.account_id");
        if (typeof cpAcc === "string") session.confirmedFraudPayees.add(cpAcc);
      }
    }
    return { ...ACK_BODY };
  }

  if (!MONEY_IN_TYPES.has(type) && !MONEY_OUT_TYPES.has(type)) {
    return { ...ACK_BODY };
  }

  const accountId = event.account_id as string;
  const amount = event.amount as number;
  const account = session.accounts.get(accountId)!;

  // Step 1: Money coming in
  if (MONEY_IN_TYPES.has(type)) {
    account.balance += amount;
    return {
      decision: "APPROVE",
      reason_codes: ["NONE"],
      matched_rules: [],
      actions: [],
      balance_after: account.balance,
      explanation: `APPROVE incoming ${type} of ${amount} Taka.`,
    };
  }

  // Step 2: Frozen account
  if (account.frozen) {
    return {
      decision: "DECLINE",
      reason_codes: ["ACCOUNT_FROZEN"],
      matched_rules: [],
      actions: [],
      balance_after: account.balance,
      explanation: "DECLINE because the account is frozen (ACCOUNT_FROZEN).",
    };
  }

  // Step 3: Insufficient funds
  if (account.balance < amount) {
    return {
      decision: "DECLINE",
      reason_codes: ["INSUFFICIENT_FUNDS"],
      matched_rules: [],
      actions: [],
      balance_after: account.balance,
      explanation: `DECLINE due to insufficient funds (balance ${account.balance} < amount ${amount}).`,
    };
  }

  // Step 4: Rule engine
  const enabledRules = session.ruleset.rules
    .filter((r) => r.enabled)
    .sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const factNames = collectEnabledFacts(enabledRules);
  const factCache = new Map<string, unknown>();
  const facts: Record<string, unknown> = {};
  for (const name of factNames) {
    facts[name] = resolveFact(name, event, session, factCache);
  }

  const matchedRules: string[] = [];
  let reasonCodes: string[] = [];
  let decision: "APPROVE" | "HOLD" | "DECLINE" = session.ruleset.default.decision;
  let shouldFreeze = false;
  const matchedDecisions: Array<"APPROVE" | "HOLD" | "DECLINE"> = [];

  for (const rule of enabledRules) {
    if (evalCondition(rule.when, event, session, factCache)) {
      matchedRules.push(rule.id);
      reasonCodes.push(rule.then.reason);
      matchedDecisions.push(rule.then.decision);
      if (rule.then.decision === "DECLINE" && rule.then.freeze) {
        shouldFreeze = true;
      }
      if (rule.stop) break;
    }
  }

  if (matchedRules.length === 0) {
    decision = session.ruleset.default.decision;
    reasonCodes = [session.ruleset.default.reason];
  } else if (matchedDecisions.includes("DECLINE")) {
    decision = "DECLINE";
  } else if (matchedDecisions.includes("HOLD")) {
    decision = "HOLD";
  } else {
    decision = "APPROVE";
  }

  // Step 5: Hold capacity
  if (decision === "HOLD") {
    const hour = getDhakaHour(event.ts as string);
    const used = session.holdsPerHour.get(hour) ?? 0;
    if (used >= session.config.holdCapacityPerHour) {
      decision = "APPROVE";
      reasonCodes = ["HOLD_CAPACITY_EXCEEDED"];
    } else {
      session.holdsPerHour.set(hour, used + 1);
    }
  }

  // Step 6: Freeze
  const actions: Array<{ type: string; account_id: string }> = [];
  if (decision === "DECLINE" && shouldFreeze) {
    actions.push({ type: "FREEZE", account_id: accountId });
    account.frozen = true;
  }

  // Step 7: Apply money effect
  if (decision === "APPROVE") {
    account.balance -= amount;
    if (type === "TRANSFER" && event.rail === "INTERNAL") {
      const cpAccId = getDottedPath(event, "counterparty.account_id") as string;
      const cpAcc = session.accounts.get(cpAccId);
      if (cpAcc) cpAcc.balance += amount;
    }
  } else if (decision === "HOLD") {
    account.balance -= amount;
    session.openHolds.set(seq, {
      accountId,
      amount,
      rail: event.rail as string | undefined,
      counterpartyAccountId: getDottedPath(event, "counterparty.account_id") as string | undefined,
    });
  }

  const factSummary = Object.entries(facts)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join(", ");
  const explanation = `${decision} (${reasonCodes.join(", ")}) matched=[${matchedRules.join(", ")}]${
    factSummary ? `; facts: ${factSummary}` : ""
  }`;

  return {
    decision,
    reason_codes: reasonCodes,
    matched_rules: matchedRules,
    actions,
    balance_after: account.balance,
    facts,
    explanation,
  };
}
