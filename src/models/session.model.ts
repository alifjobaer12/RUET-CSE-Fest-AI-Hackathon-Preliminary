export type Decision = "APPROVE" | "HOLD" | "DECLINE" | "ACK";

export type ConditionNode =
  | { fact: string; op: string; value?: unknown }
  | { all: ConditionNode[] }
  | { any: ConditionNode[] }
  | { not: ConditionNode };

export interface CompiledRule {
  id: string;
  priority: number;
  enabled: boolean;
  when: ConditionNode;
  then: { decision: "APPROVE" | "HOLD" | "DECLINE"; reason: string; freeze: boolean };
  stop: boolean;
}

export interface CompiledRuleset {
  version: string;
  default: { decision: "APPROVE" | "HOLD" | "DECLINE"; reason: string };
  rules: CompiledRule[];
}

export interface AccountState {
  customerId: string;
  balance: number;
  frozen: boolean;
}

export interface HoldRecord {
  accountId: string;
  amount: number;
  rail?: string;
  counterpartyAccountId?: string;
}

export interface ProcessedRecord {
  canonicalPayload: string;
  status: number;
  body: Record<string, unknown>;
}

export interface SessionState {
  sessionId: string;
  config: {
    nightStart: string;
    nightEnd: string;
    holdCapacityPerHour: number;
    gapTimeoutMs: number;
  };
  accounts: Map<string, AccountState>;
  ruleset: CompiledRuleset;
  nextSeq: number;
  gapDeadlineMs: number | null;
  processed: Map<number, ProcessedRecord>;
  history: Array<Record<string, unknown>>;
  openHolds: Map<number, HoldRecord>;
  holdsPerHour: Map<number, number>;
  confirmedFraudPayees: Set<string>;
}
