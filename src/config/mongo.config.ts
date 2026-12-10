import { Collection, MongoClient } from "mongodb";
import { env } from "./env.config";

export interface SessionDoc {
  _id: string;
  lockUntil: number | null;
  lockOwner: string | null;
  config: {
    nightStart: string;
    nightEnd: string;
    holdCapacityPerHour: number;
    gapTimeoutMs: number;
  };
  accounts: Record<string, { customerId: string; balance: number; frozen: boolean }>;
  ruleset: unknown;
  nextSeq: number;
  gapDeadlineMs: number | null;
  pendingSeqs: number[];
  processed: Record<string, { canonicalPayload: string; status: number; body: Record<string, unknown> }>;
  history: Array<Record<string, unknown>>;
  openHolds: Record<string, { accountId: string; amount: number; rail?: string; counterpartyAccountId?: string }>;
  holdsPerHour: Record<string, number>;
  confirmedFraudPayees: string[];
}

let clientPromise: Promise<MongoClient> | null = null;

export async function getSessionsCollection(): Promise<Collection<SessionDoc>> {
  if (!clientPromise) {
    const client = new MongoClient(env.MONGODB_URI, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 3000,
    });
    clientPromise = client.connect();
  }
  const client = await clientPromise;
  return client.db("night_watch").collection<SessionDoc>("sessions");
}
