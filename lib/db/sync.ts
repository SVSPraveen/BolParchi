import { nowIST } from '@/lib/core/dates';
import type {
  BuiltOutput,
  PipelineInput,
  PipelineResult,
  Slip,
  WorkerSettings,
} from '@/lib/core/types';
import {
  listPendingOutboxItems,
  markOutboxItemFailed,
  markOutboxItemProcessing,
  markOutboxItemRetryPending,
  recoverStuckOutboxItems,
  removeOutboxItem,
} from '@/lib/db/outbox';
import {
  getBrowserDb,
  getSettingsFromDb,
  logMetricEventToDb,
  type DbAdapter,
} from '@/lib/db/schema';
import { STRINGS } from '@/lib/i18n/strings';
import { runClientPipeline } from '@/lib/voice/client-pipeline';

export interface SyncedSlipInfo {
  jobId: string;
  customerName: string;
  slip: Slip;
  built?: BuiltOutput;
}

export interface SyncOutboxOptions {
  db?: DbAdapter;
  processTranscript?: (
    input: PipelineInput,
    opts?: { now?: string; settings?: WorkerSettings },
  ) => Promise<PipelineResult>;
  isOnline?: () => boolean;
  now?: () => string;
  maxRetries?: number;
  onItemSynced?: (synced: SyncedSlipInfo) => void;
}

export interface SyncOutboxResult {
  processed: number;
  synced: SyncedSlipInfo[];
  failed: number;
  skippedOffline: boolean;
}

const activeSyncByDb = new WeakMap<DbAdapter, Promise<SyncOutboxResult>>();

function defaultIsOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

export function formatSlipReadyToast(synced: SyncedSlipInfo[]): string | null {
  if (synced.length === 0) return null;
  const firstCustomer = synced[0]!.customerName || STRINGS.spoken.defaultCustomer;
  if (synced.length === 1) {
    return STRINGS.offline.slipReadyToast.replace('{customer}', firstCustomer);
  }
  return STRINGS.offline.slipReadyMultiToast
    .replace('{customer}', firstCustomer)
    .replace('{more}', String(synced.length - 1));
}

async function runDrain(options: SyncOutboxOptions): Promise<SyncOutboxResult> {
  const db = options.db ?? getBrowserDb();
  const isOnline = options.isOnline ?? defaultIsOnline;
  const getNow = options.now ?? nowIST;
  const maxRetries = options.maxRetries ?? 3;
  const processFn =
    options.processTranscript ??
    ((input: PipelineInput, opts?: { now?: string; settings?: WorkerSettings }) =>
      runClientPipeline(input, {
        now: opts?.now,
        settings: opts?.settings,
      }));

  if (!isOnline()) {
    return { processed: 0, synced: [], failed: 0, skippedOffline: true };
  }

  await recoverStuckOutboxItems(db, getNow());
  const queue = await listPendingOutboxItems(db);
  if (queue.length === 0) {
    return { processed: 0, synced: [], failed: 0, skippedOffline: false };
  }

  const fallbackSettings = await getSettingsFromDb(db);
  const synced: SyncedSlipInfo[] = [];
  let processed = 0;
  let failed = 0;
  let skippedOffline = false;

  for (const item of queue) {
    if (!isOnline()) {
      skippedOffline = true;
      break;
    }
    if (item.id === undefined) continue;

    const tsStart = getNow();
    await markOutboxItemProcessing(db, item.id, tsStart);
    processed += 1;

    const transcript = item.payload.transcript.trim();
    if (!transcript) {
      // Audio-only offline draft (server audio transcription is M9 stretch)
      await db.jobs.update(item.jobId, {
        status: 'draft',
        sync: 'local_only',
        updatedAt: tsStart,
      });
      await removeOutboxItem(db, item.id);
      continue;
    }

    try {
      const result = await processFn(
        {
          transcript,
          provider: item.payload.provider,
          ...(item.payload.confidence !== undefined
            ? { confidence: item.payload.confidence }
            : {}),
          ...(item.payload.lang ? { lang: item.payload.lang } : {}),
          ...(item.payload.trade ? { trade: item.payload.trade } : {}),
          ...(item.payload.audioId ? { audioId: item.payload.audioId } : {}),
        },
        {
          now: getNow(),
          settings: item.payload.settings ?? fallbackSettings,
        },
      );

      if (!isOnline()) {
        await markOutboxItemRetryPending(db, item.id, 'offline_mid_sync', getNow());
        skippedOffline = true;
        break;
      }

      const tsDone = getNow();
      if (result.slip) {
        const nextStatus: Slip['status'] =
          result.exit === 'ask' ? 'needs_input' : 'confirmed';
        const updatedSlip: Slip = {
          ...result.slip,
          id: item.jobId,
          status: nextStatus,
          sync: 'synced',
          ...(item.payload.audioId ? { audioId: item.payload.audioId } : {}),
        };
        const customerName =
          updatedSlip.customer.name || STRINGS.spoken.defaultCustomer;

        await db.jobs.update(item.jobId, {
          status: nextStatus,
          sync: 'synced',
          slip: updatedSlip,
          ...(result.built ? { built: result.built } : {}),
          ...(result.built?.reminder ? { reminder: result.built.reminder } : {}),
          updatedAt: tsDone,
          lastError: undefined,
        });

        await logMetricEventToDb(db, {
          type: 'synced',
          ts: tsDone,
          slipId: item.jobId,
          data: {
            customerName,
            total: updatedSlip.total,
            exit: result.exit,
          },
        });

        const info: SyncedSlipInfo = {
          jobId: item.jobId,
          customerName,
          slip: updatedSlip,
          ...(result.built ? { built: result.built } : {}),
        };
        synced.push(info);
        options.onItemSynced?.(info);
      } else {
        await db.jobs.update(item.jobId, {
          status: 'draft',
          sync: 'synced',
          updatedAt: tsDone,
          lastError: result.spoken.display,
        });
      }

      await removeOutboxItem(db, item.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const tsErr = getNow();
      if (!isOnline()) {
        await markOutboxItemRetryPending(db, item.id, msg, tsErr);
        skippedOffline = true;
        break;
      }

      const currentAttempts = item.attempts + 1;
      if (currentAttempts >= maxRetries) {
        failed += 1;
        await markOutboxItemFailed(db, item.id, msg, tsErr);
        await db.jobs.update(item.jobId, {
          sync: 'local_only',
          lastError: msg,
          updatedAt: tsErr,
        });
      } else {
        await markOutboxItemRetryPending(db, item.id, msg, tsErr);
      }
    }
  }

  return {
    processed,
    synced,
    failed,
    skippedOffline,
  };
}

export function syncOutbox(options: SyncOutboxOptions = {}): Promise<SyncOutboxResult> {
  const db = options.db ?? getBrowserDb();
  const existing = activeSyncByDb.get(db);
  if (existing) {
    return existing;
  }

  const promise = runDrain(options).finally(() => {
    if (activeSyncByDb.get(db) === promise) {
      activeSyncByDb.delete(db);
    }
  });
  activeSyncByDb.set(db, promise);
  return promise;
}
