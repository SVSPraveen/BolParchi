import { nowIST } from '@/lib/core/dates';
import {
  logMetricEventToDb,
  type DbAdapter,
  type OutboxItem,
  type OutboxPayload,
} from '@/lib/db/schema';

export interface EnqueueOutboxInput {
  jobId: string;
  op: OutboxItem['op'];
  payload: OutboxPayload;
  sessionId?: string;
  now?: string;
}

export async function enqueueOutboxItem(
  db: DbAdapter,
  input: EnqueueOutboxInput,
): Promise<OutboxItem> {
  const ts = input.now ?? nowIST();
  const existingAll = await db.outbox.list();
  const duplicate = existingAll.find(
    (item) =>
      item.jobId === input.jobId &&
      item.op === input.op &&
      (item.status === 'pending' || item.status === 'processing'),
  );

  await db.jobs.update(input.jobId, {
    sync: 'queued',
    updatedAt: ts,
  });

  if (duplicate && duplicate.id !== undefined) {
    const updated: OutboxItem = {
      ...duplicate,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      payload: input.payload,
      status: 'pending',
      updatedAt: ts,
    };
    await db.outbox.put(updated);
    return updated;
  }

  const newItem: Omit<OutboxItem, 'id'> = {
    jobId: input.jobId,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    op: input.op,
    payload: input.payload,
    status: 'pending',
    attempts: 0,
    createdAt: ts,
    updatedAt: ts,
  };
  const id = await db.outbox.add(newItem);

  await logMetricEventToDb(db, {
    type: 'offline_saved',
    ts,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    slipId: input.jobId,
    data: {
      op: input.op,
      hasTranscript: Boolean(input.payload.transcript.trim()),
      hasAudio: Boolean(input.payload.audioId),
    },
  });

  return { ...newItem, id };
}

export async function listPendingOutboxItems(db: DbAdapter): Promise<OutboxItem[]> {
  const all = await db.outbox.list();
  return all
    .filter((item) => item.status === 'pending')
    .sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
}

export async function listAllOutboxItems(db: DbAdapter): Promise<OutboxItem[]> {
  const all = await db.outbox.list();
  return all.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
}

export async function recoverStuckOutboxItems(
  db: DbAdapter,
  now = nowIST(),
): Promise<number> {
  const all = await db.outbox.list();
  let recovered = 0;
  for (const item of all) {
    if (item.status === 'processing' && item.id !== undefined) {
      await db.outbox.update(item.id, {
        status: 'pending',
        updatedAt: now,
      });
      recovered += 1;
    }
  }
  return recovered;
}

export async function markOutboxItemProcessing(
  db: DbAdapter,
  id: number,
  now = nowIST(),
): Promise<void> {
  const existing = await db.outbox.get(id);
  if (!existing) return;
  await db.outbox.update(id, {
    status: 'processing',
    attempts: existing.attempts + 1,
    updatedAt: now,
  });
}

export async function markOutboxItemRetryPending(
  db: DbAdapter,
  id: number,
  error: string,
  now = nowIST(),
): Promise<void> {
  await db.outbox.update(id, {
    status: 'pending',
    lastError: error,
    updatedAt: now,
  });
}

export async function markOutboxItemFailed(
  db: DbAdapter,
  id: number,
  error: string,
  now = nowIST(),
): Promise<void> {
  await db.outbox.update(id, {
    status: 'failed',
    lastError: error,
    updatedAt: now,
  });
}

export async function removeOutboxItem(db: DbAdapter, id: number): Promise<void> {
  await db.outbox.delete(id);
}

export async function countPendingOutbox(db: DbAdapter): Promise<number> {
  const pending = await listPendingOutboxItems(db);
  return pending.length;
}
