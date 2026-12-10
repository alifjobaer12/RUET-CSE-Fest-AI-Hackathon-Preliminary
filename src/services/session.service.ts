import crypto from "node:crypto";
import { Collection } from "mongodb";
import { env } from "../config/env.config";
import { getSessionsCollection, SessionDoc } from "../config/mongo.config";
import { AccountState, CompiledRuleset, HoldRecord, ProcessedRecord, SessionState } from "../models/session.model";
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

function docToState(doc: SessionDoc): SessionState {
  const accounts = new Map<string, AccountState>();
  for (const [k, v] of Object.entries(doc.accounts)) accounts.set(k, { ...v });
  const processed = new Map<number, ProcessedRecord>();
  for (const [k, v] of Object.entries(doc.processed)) processed.set(Number(k), v);
  const openHolds = new Map<number, HoldRecord>();
  for (const [k, v] of Object.entries(doc.openHolds)) openHolds.set(Number(k), v);
  const holdsPerHour = new Map<number, number>();
  for (const [k, v] of Object.entries(doc.holdsPerHour)) holdsPerHour.set(Number(k), v);

  return {
    sessionId: doc._id,
    config: doc.config,
    accounts,
    ruleset: doc.ruleset as CompiledRuleset,
    nextSeq: doc.nextSeq,
    gapDeadlineMs: doc.gapDeadlineMs,
    processed,
    history: doc.history,
    openHolds,
    holdsPerHour,
    confirmedFraudPayees: new Set(doc.confirmedFraudPayees),
  };
}

function stateToDocUpdates(state: SessionState): Partial<SessionDoc> {
  const accounts: SessionDoc["accounts"] = {};
  for (const [k, v] of state.accounts) accounts[k] = v;
  const processed: SessionDoc["processed"] = {};
  for (const [k, v] of state.processed) processed[String(k)] = v;
  const openHolds: SessionDoc["openHolds"] = {};
  for (const [k, v] of state.openHolds) openHolds[String(k)] = v;
  const holdsPerHour: SessionDoc["holdsPerHour"] = {};
  for (const [k, v] of state.holdsPerHour) holdsPerHour[String(k)] = v;

  return {
    accounts,
    ruleset: state.ruleset,
    nextSeq: state.nextSeq,
    gapDeadlineMs: state.gapDeadlineMs,
    processed,
    history: state.history,
    openHolds,
    holdsPerHour,
    confirmedFraudPayees: Array.from(state.confirmedFraudPayees),
  };
}

async function acquireMongoLock(col: Collection<SessionDoc>, sessionId: string, owner: string): Promise<SessionDoc> {
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) {
    const now = Date.now();
    const doc = await col.findOneAndUpdate(
      {
        _id: sessionId,
        $or: [{ lockUntil: null }, { lockUntil: { $lt: now } }],
      },
      { $set: { lockUntil: now + 6000, lockOwner: owner } },
      { returnDocument: "after" }
    );
    if (doc) return doc;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Session lock timeout");
}

async function releaseMongoLock(col: Collection<SessionDoc>, sessionId: string, owner: string): Promise<void> {
  await col.updateOne(
    { _id: sessionId, lockOwner: owner },
    { $set: { lockUntil: null, lockOwner: null } }
  );
}

export async function getSession(sessionId: string): Promise<SessionState | undefined> {
  if (!env.MONGODB_URI) return sessions.get(sessionId);
  const col = await getSessionsCollection();
  const doc = await col.findOne({ _id: sessionId });
  return doc ? docToState(doc) : undefined;
}

export function clearAllSessions(): void {
  for (const s of sessions.values()) {
    if (s.gapTimer) clearTimeout(s.gapTimer);
  }
  sessions.clear();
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

async function handleMongoEvent(
  event: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const col = await getSessionsCollection();
  const sessionId = event.session_id as string;
  const seq = event.seq as number;
  const type = event.type as string;
  const canonical = JSON.stringify(canonicalize(event));
  const owner = crypto.randomUUID();

  if (type === "SESSION_START") {
    const cfg = event.config as Record<string, unknown>;
    const accounts: SessionDoc["accounts"] = {};
    for (const acc of cfg.accounts as Array<Record<string, unknown>>) {
      accounts[acc.account_id as string] = {
        customerId: acc.customer_id as string,
        balance: acc.balance as number,
        frozen: false,
      };
    }
    const rawRules = cfg.rules as Record<string, unknown>;
    const def = rawRules.default as { decision: "APPROVE" | "HOLD" | "DECLINE"; reason: string };

    const newDoc: SessionDoc = {
      _id: sessionId,
      lockUntil: Date.now() + 6000,
      lockOwner: owner,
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
      pendingSeqs: [],
      processed: {},
      history: [],
      openHolds: {},
      holdsPerHour: {},
      confirmedFraudPayees: [],
    };

    try {
      await col.insertOne(newDoc);
    } catch {
      const doc = await acquireMongoLock(col, sessionId, owner);
      try {
        const existing = doc.processed[String(seq)];
        if (existing) {
          return existing.canonicalPayload === canonical
            ? { status: existing.status, body: existing.body }
            : { status: 409, body: { error: "PAYLOAD_MISMATCH" } };
        }
        return { status: 409, body: { error: "STALE_SEQ" } };
      } finally {
        await releaseMongoLock(col, sessionId, owner);
      }
    }

    try {
      const state = docToState(newDoc);
      let status = 200;
      let body: Record<string, unknown>;
      try {
        state.ruleset = await compileRuleset(rawRules);
        body = processValidEvent(event, state);
        state.history.push(event);
      } catch (err) {
        if (err instanceof CompilationError) {
          status = 422;
          body = { error: "COMPILATION_FAILED" };
        } else {
          throw err;
        }
      }
      state.processed.set(seq, { canonicalPayload: canonical, status, body });
      state.nextSeq = 2;
      await col.updateOne(
        { _id: sessionId, lockOwner: owner },
        { $set: { ...stateToDocUpdates(state), lockUntil: null, lockOwner: null } }
      );
      return { status, body };
    } catch (err) {
      await releaseMongoLock(col, sessionId, owner);
      throw err;
    }
  }

  while (true) {
    const doc = await acquireMongoLock(col, sessionId, owner);
    const existing = doc.processed[String(seq)];
    if (existing) {
      await releaseMongoLock(col, sessionId, owner);
      return existing.canonicalPayload === canonical
        ? { status: existing.status, body: existing.body }
        : { status: 409, body: { error: "PAYLOAD_MISMATCH" } };
    }

    if (seq < doc.nextSeq) {
      await releaseMongoLock(col, sessionId, owner);
      return { status: 409, body: { error: "STALE_SEQ" } };
    }

    const now = Date.now();
    if (seq > doc.nextSeq) {
      const pending = Array.from(new Set([...(doc.pendingSeqs || []), seq])).sort((a, b) => a - b);
      let deadline = doc.gapDeadlineMs;
      if (deadline === null) {
        deadline = now + doc.config.gapTimeoutMs;
      }

      if (now >= deadline && pending[0] === seq) {
        doc.nextSeq = seq;
        doc.gapDeadlineMs = null;
      } else {
        await col.updateOne(
          { _id: sessionId, lockOwner: owner },
          { $set: { pendingSeqs: pending, gapDeadlineMs: deadline, lockUntil: null, lockOwner: null } }
        );
        await new Promise((r) => setTimeout(r, 35));
        continue;
      }
    }

    // My turn (seq === doc.nextSeq)
    try {
      const state = docToState(doc);
      let status = 200;
      let body: Record<string, unknown>;
      if (type === "RULES_UPDATE") {
        try {
          state.ruleset = await compileRuleset(event.rules as Record<string, unknown>);
          body = processValidEvent(event, state);
          state.history.push(event);
        } catch (err) {
          if (err instanceof CompilationError) {
            status = 422;
            body = { error: "COMPILATION_FAILED" };
          } else {
            throw err;
          }
        }
      } else {
        body = processValidEvent(event, state);
        state.history.push(event);
      }

      state.processed.set(seq, { canonicalPayload: canonical, status, body });
      state.nextSeq = seq + 1;
      const remainingPending = (doc.pendingSeqs || []).filter((s) => s > seq);
      state.gapDeadlineMs = remainingPending.length > 0 ? Date.now() + doc.config.gapTimeoutMs : null;

      await col.updateOne(
        { _id: sessionId, lockOwner: owner },
        {
          $set: {
            ...stateToDocUpdates(state),
            pendingSeqs: remainingPending,
            lockUntil: null,
            lockOwner: null,
          },
        }
      );
      return { status, body };
    } catch (err) {
      await releaseMongoLock(col, sessionId, owner);
      throw err;
    }
  }
}

export async function handleEvent(
  event: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (env.MONGODB_URI) {
    return handleMongoEvent(event);
  }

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
        return null;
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
