import { AccountState, SessionState } from "../models/session.model";
import { CompilationError, compileRuleset } from "./compiler.service";
import { processValidEvent } from "./pipeline.service";

interface Waiter {
  seq: number;
  wake: () => void;
}

interface ManagedSession extends SessionState {
  waiters: Waiter[];
  gapTimer: NodeJS.Timeout | null;
  processingLock: Promise<void>;
}

const sessions = new Map<string, ManagedSession>();

export function getSession(sessionId: string): SessionState | undefined {
  return sessions.get(sessionId);
}

export function clearAllSessions(): void {
  for (const s of sessions.values()) {
    if (s.gapTimer) clearTimeout(s.gapTimer);
  }
  sessions.clear();
}

function canonicalize(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(canonicalize);
  if (typeof val === "object" && val !== null) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(val as Record<string, unknown>).sort()) {
      out[k] = canonicalize((val as Record<string, unknown>)[k]);
    }
    return out;
  }
  return val;
}

function armGapTimer(session: ManagedSession): void {
  if (session.gapTimer) {
    clearTimeout(session.gapTimer);
    session.gapTimer = null;
  }
  if (session.waiters.length === 0) return;

  const minWaiterSeq = Math.min(...session.waiters.map((w) => w.seq));
  if (minWaiterSeq <= session.nextSeq) return;

  session.gapTimer = setTimeout(() => {
    session.gapTimer = null;
    if (session.waiters.length === 0) return;
    const minSeq = Math.min(...session.waiters.map((w) => w.seq));
    if (minSeq > session.nextSeq) {
      session.nextSeq = minSeq;
    }
    wakeMatchingWaiters(session);
  }, session.config.gapTimeoutMs);
}

function wakeMatchingWaiters(session: ManagedSession): void {
  session.waiters.sort((a, b) => a.seq - b.seq);
  const ready: Waiter[] = [];
  const remaining: Waiter[] = [];
  for (const w of session.waiters) {
    if (w.seq <= session.nextSeq) ready.push(w);
    else remaining.push(w);
  }
  session.waiters = remaining;
  for (const w of ready) w.wake();
  if (session.waiters.length > 0 && !session.gapTimer) {
    armGapTimer(session);
  }
}

async function withSessionLock<T>(session: ManagedSession, fn: () => Promise<T>): Promise<T> {
  const prev = session.processingLock;
  let release!: () => void;
  session.processingLock = new Promise<void>((res) => {
    release = res;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

export async function handleEvent(
  event: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const sessionId = event.session_id as string;
  const seq = event.seq as number;
  const type = event.type as string;
  const canonical = JSON.stringify(canonicalize(event));

  if (type === "SESSION_START") {
    let session = sessions.get(sessionId);
    if (session) {
      const existing = session.processed.get(seq);
      if (existing) {
        if (existing.canonicalPayload === canonical) {
          return { status: existing.status, body: existing.body };
        }
        return { status: 409, body: { error: "PAYLOAD_MISMATCH" } };
      }
      return { status: 409, body: { error: "STALE_SEQ" } };
    }

    const cfg = event.config as Record<string, unknown>;
    const accounts = new Map<string, AccountState>();
    for (const acc of cfg.accounts as Array<Record<string, unknown>>) {
      accounts.set(acc.account_id as string, {
        customerId: acc.customer_id as string,
        balance: acc.balance as number,
        frozen: false,
      });
    }

    const rawRules = cfg.rules as Record<string, unknown>;
    const def = rawRules.default as { decision: "APPROVE" | "HOLD" | "DECLINE"; reason: string };

    session = {
      sessionId,
      config: {
        nightStart: cfg.night_start as string,
        nightEnd: cfg.night_end as string,
        holdCapacityPerHour: cfg.hold_capacity_per_hour as number,
        gapTimeoutMs: cfg.gap_timeout_ms as number,
      },
      accounts,
      ruleset: { version: String(rawRules.version ?? ""), default: def, rules: [] },
      nextSeq: 1,
      gapDeadlineMs: null,
      processed: new Map(),
      history: [],
      openHolds: new Map(),
      holdsPerHour: new Map(),
      confirmedFraudPayees: new Set(),
      waiters: [],
      gapTimer: null,
      processingLock: Promise.resolve(),
    };
    sessions.set(sessionId, session);

    return withSessionLock(session, async () => {
      let status = 200;
      let body: Record<string, unknown>;
      try {
        session!.ruleset = await compileRuleset(rawRules);
        body = processValidEvent(event, session!);
        session!.history.push(event);
      } catch (err) {
        if (err instanceof CompilationError) {
          status = 422;
          body = { error: "COMPILATION_FAILED" };
        } else {
          throw err;
        }
      }
      session!.processed.set(seq, { canonicalPayload: canonical, status, body });
      session!.nextSeq = 2;
      return { status, body };
    });
  }

  const session = sessions.get(sessionId)!;

  while (true) {
    // Fast-path idempotency / conflict / stale check before waiting
    const existing = session.processed.get(seq);
    if (existing) {
      if (existing.canonicalPayload === canonical) {
        return { status: existing.status, body: existing.body };
      }
      return { status: 409, body: { error: "PAYLOAD_MISMATCH" } };
    }
    if (seq < session.nextSeq) {
      return { status: 409, body: { error: "STALE_SEQ" } };
    }

    // Wait outside the processing lock if out of order (seq > nextSeq)
    if (seq > session.nextSeq) {
      await new Promise<void>((resolve) => {
        session.waiters.push({ seq, wake: resolve });
        if (!session.gapTimer) {
          armGapTimer(session);
        }
      });
      continue;
    }

    const res = await withSessionLock(session, async () => {
      const dup = session.processed.get(seq);
      if (dup) {
        if (dup.canonicalPayload === canonical) {
          return { status: dup.status, body: dup.body };
        }
        return { status: 409, body: { error: "PAYLOAD_MISMATCH" } };
      }
      if (seq < session.nextSeq) {
        return { status: 409, body: { error: "STALE_SEQ" } };
      }
      if (seq > session.nextSeq) {
        return null; // release lock and re-wait
      }

      let status = 200;
      let body: Record<string, unknown>;
      if (type === "RULES_UPDATE") {
        try {
          session.ruleset = await compileRuleset(event.rules as Record<string, unknown>);
          body = processValidEvent(event, session);
          session.history.push(event);
        } catch (err) {
          if (err instanceof CompilationError) {
            status = 422;
            body = { error: "COMPILATION_FAILED" };
          } else {
            throw err;
          }
        }
      } else {
        body = processValidEvent(event, session);
        session.history.push(event);
      }

      session.processed.set(seq, { canonicalPayload: canonical, status, body });
      session.nextSeq = seq + 1;
      if (session.gapTimer) {
        clearTimeout(session.gapTimer);
        session.gapTimer = null;
      }
      wakeMatchingWaiters(session);

      return { status, body };
    });

    if (res !== null) return res;
  }
}
