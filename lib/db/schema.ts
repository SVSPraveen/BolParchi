import Dexie, { type Table } from 'dexie';
import { nowIST, toISTDateISO } from '@/lib/core/dates';
import type {
  BuiltOutput,
  Reminder,
  Slip,
  Trade,
  WorkerSettings,
} from '@/lib/core/types';
import {
  DEFAULT_APP_SETTINGS,
  normalizeSttLang,
  type AppSettings,
  type LocalStore,
  type PendingSummary,
  type ReminderRecord,
  type SavedSlipRecord,
  type TodayStats,
} from '@/lib/store/local-store';

export interface JobRecord {
  id: string;
  sessionId?: string;
  slipNo?: string;
  status: Slip['status'];
  sync: Slip['sync'];
  trade: Trade;
  transcript: string;
  provider: string;
  lang?: string;
  confidence?: number;
  audioId?: string;
  audioDataUrl?: string;
  slip?: Slip;
  built?: BuiltOutput;
  reminder?: Reminder;
  createdAt: string;
  updatedAt: string;
  lockedAt?: string;
  lastError?: string;
}

export interface AudioRecord {
  id: string;
  blob: Blob;
  mimeType: string;
  bytes: number;
  createdAt: string;
}

export interface OutboxPayload {
  transcript: string;
  provider: string;
  confidence?: number;
  lang?: string;
  trade?: Trade;
  audioId?: string;
  settings?: WorkerSettings;
}

export interface OutboxItem {
  id?: number;
  jobId: string;
  sessionId?: string;
  op: 'process';
  payload: OutboxPayload;
  status: 'pending' | 'processing' | 'failed';
  attempts: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DbReminderRecord extends ReminderRecord {
  settledAt?: string;
  updatedAt?: string;
}

export interface MetricEventRecord {
  id?: number;
  type: string;
  ts: string;
  sessionId?: string;
  slipId?: string;
  seeded?: boolean;
  data?: Record<string, unknown>;
}

export interface SettingsRecord {
  key: string;
  value: unknown;
  updatedAt: string;
}

export class BolParchiDB extends Dexie {
  jobs!: Table<JobRecord, string>;
  audio!: Table<AudioRecord, string>;
  outbox!: Table<OutboxItem, number>;
  reminders!: Table<DbReminderRecord, string>;
  events!: Table<MetricEventRecord, number>;
  settings!: Table<SettingsRecord, string>;

  constructor(name = 'bolparchi-db') {
    super(name);
    this.version(1).stores({
      jobs: 'id, status, sync, createdAt, updatedAt, slipNo, audioId',
      audio: 'id, createdAt',
      outbox: '++id, jobId, op, status, createdAt',
      reminders: 'slipId, dueDate, settled, dismissed',
      events: '++id, type, ts, slipId',
      settings: 'key',
    });
  }
}

export interface DbAdapter {
  readonly isPersistent: boolean;
  jobs: {
    get(id: string): Promise<JobRecord | undefined>;
    put(record: JobRecord): Promise<string>;
    update(id: string, changes: Partial<JobRecord>): Promise<number>;
    list(): Promise<JobRecord[]>;
    delete(id: string): Promise<void>;
    clear(): Promise<void>;
  };
  audio: {
    get(id: string): Promise<AudioRecord | undefined>;
    put(record: AudioRecord): Promise<string>;
    list(): Promise<AudioRecord[]>;
    delete(id: string): Promise<void>;
    clear(): Promise<void>;
  };
  outbox: {
    get(id: number): Promise<OutboxItem | undefined>;
    add(item: Omit<OutboxItem, 'id'>): Promise<number>;
    put(item: OutboxItem): Promise<number>;
    update(id: number, changes: Partial<OutboxItem>): Promise<number>;
    list(): Promise<OutboxItem[]>;
    delete(id: number): Promise<void>;
    clear(): Promise<void>;
  };
  reminders: {
    get(slipId: string): Promise<DbReminderRecord | undefined>;
    put(record: DbReminderRecord): Promise<string>;
    update(slipId: string, changes: Partial<DbReminderRecord>): Promise<number>;
    list(): Promise<DbReminderRecord[]>;
    delete(slipId: string): Promise<void>;
    clear(): Promise<void>;
  };
  events: {
    add(record: Omit<MetricEventRecord, 'id'>): Promise<number>;
    bulkAdd?(records: Array<Omit<MetricEventRecord, 'id'>>): Promise<void>;
    list(): Promise<MetricEventRecord[]>;
    deleteSeeded(): Promise<number>;
    clear(): Promise<void>;
  };
  settings: {
    get(key: string): Promise<SettingsRecord | undefined>;
    put(record: SettingsRecord): Promise<string>;
    list(): Promise<SettingsRecord[]>;
    clear(): Promise<void>;
  };
  clearAll(): Promise<void>;
}

export function isIndexedDBAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

export function createDexieDbAdapter(db: BolParchiDB): DbAdapter {
  return {
    isPersistent: true,
    jobs: {
      get: (id) => db.jobs.get(id),
      put: (record) => db.jobs.put(record),
      update: (id, changes) => db.jobs.update(id, changes),
      list: () => db.jobs.toArray(),
      delete: (id) => db.jobs.delete(id),
      clear: () => db.jobs.clear(),
    },
    audio: {
      get: (id) => db.audio.get(id),
      put: (record) => db.audio.put(record),
      list: () => db.audio.toArray(),
      delete: (id) => db.audio.delete(id),
      clear: () => db.audio.clear(),
    },
    outbox: {
      get: (id) => db.outbox.get(id),
      add: (item) => db.outbox.add(item as OutboxItem),
      put: (item) => db.outbox.put(item),
      update: (id, changes) => db.outbox.update(id, changes),
      list: () => db.outbox.orderBy('id').toArray(),
      delete: (id) => db.outbox.delete(id),
      clear: () => db.outbox.clear(),
    },
    reminders: {
      get: (slipId) => db.reminders.get(slipId),
      put: (record) => db.reminders.put(record),
      update: (slipId, changes) => db.reminders.update(slipId, changes),
      list: () => db.reminders.toArray(),
      delete: (slipId) => db.reminders.delete(slipId),
      clear: () => db.reminders.clear(),
    },
    events: {
      add: (record) => db.events.add(record as MetricEventRecord),
      bulkAdd: async (records) => {
        if (records.length === 0) return;
        await db.events.bulkAdd(records as MetricEventRecord[]);
      },
      list: () => db.events.orderBy('id').toArray(),
      deleteSeeded: () => db.events.filter((e) => Boolean(e.seeded)).delete(),
      clear: () => db.events.clear(),
    },
    settings: {
      get: (key) => db.settings.get(key),
      put: (record) => db.settings.put(record),
      list: () => db.settings.toArray(),
      clear: () => db.settings.clear(),
    },
    clearAll: async () => {
      await db.transaction(
        'rw',
        [db.jobs, db.audio, db.outbox, db.reminders, db.events, db.settings],
        async () => {
          await Promise.all([
            db.jobs.clear(),
            db.audio.clear(),
            db.outbox.clear(),
            db.reminders.clear(),
            db.events.clear(),
            db.settings.clear(),
          ]);
        },
      );
    },
  };
}

export function createMemoryDbAdapter(): DbAdapter {
  const jobsMap = new Map<string, JobRecord>();
  const audioMap = new Map<string, AudioRecord>();
  const outboxMap = new Map<number, OutboxItem>();
  const remindersMap = new Map<string, DbReminderRecord>();
  const eventsList: MetricEventRecord[] = [];
  const settingsMap = new Map<string, SettingsRecord>();
  let outboxSeq = 0;
  let eventSeq = 0;

  return {
    isPersistent: false,
    jobs: {
      get: async (id) => jobsMap.get(id),
      put: async (record) => {
        jobsMap.set(record.id, { ...record });
        return record.id;
      },
      update: async (id, changes) => {
        const existing = jobsMap.get(id);
        if (!existing) return 0;
        jobsMap.set(id, { ...existing, ...changes });
        return 1;
      },
      list: async () => Array.from(jobsMap.values()),
      delete: async (id) => {
        jobsMap.delete(id);
      },
      clear: async () => {
        jobsMap.clear();
      },
    },
    audio: {
      get: async (id) => audioMap.get(id),
      put: async (record) => {
        audioMap.set(record.id, { ...record });
        return record.id;
      },
      list: async () => Array.from(audioMap.values()),
      delete: async (id) => {
        audioMap.delete(id);
      },
      clear: async () => {
        audioMap.clear();
      },
    },
    outbox: {
      get: async (id) => outboxMap.get(id),
      add: async (item) => {
        outboxSeq += 1;
        outboxMap.set(outboxSeq, { ...item, id: outboxSeq });
        return outboxSeq;
      },
      put: async (item) => {
        const id = item.id ?? ++outboxSeq;
        outboxMap.set(id, { ...item, id });
        return id;
      },
      update: async (id, changes) => {
        const existing = outboxMap.get(id);
        if (!existing) return 0;
        outboxMap.set(id, { ...existing, ...changes, id });
        return 1;
      },
      list: async () =>
        Array.from(outboxMap.values()).sort((a, b) => (a.id ?? 0) - (b.id ?? 0)),
      delete: async (id) => {
        outboxMap.delete(id);
      },
      clear: async () => {
        outboxMap.clear();
      },
    },
    reminders: {
      get: async (slipId) => remindersMap.get(slipId),
      put: async (record) => {
        remindersMap.set(record.slipId, { ...record });
        return record.slipId;
      },
      update: async (slipId, changes) => {
        const existing = remindersMap.get(slipId);
        if (!existing) return 0;
        remindersMap.set(slipId, { ...existing, ...changes });
        return 1;
      },
      list: async () => Array.from(remindersMap.values()),
      delete: async (slipId) => {
        remindersMap.delete(slipId);
      },
      clear: async () => {
        remindersMap.clear();
      },
    },
    events: {
      add: async (record) => {
        eventSeq += 1;
        eventsList.push({ ...record, id: eventSeq });
        return eventSeq;
      },
      bulkAdd: async (records) => {
        for (const record of records) {
          eventSeq += 1;
          eventsList.push({ ...record, id: eventSeq });
        }
      },
      list: async () => [...eventsList],
      deleteSeeded: async () => {
        const beforeCount = eventsList.length;
        const kept = eventsList.filter((ev) => !ev.seeded);
        eventsList.splice(0, eventsList.length, ...kept);
        return beforeCount - kept.length;
      },
      clear: async () => {
        eventsList.length = 0;
      },
    },
    settings: {
      get: async (key) => settingsMap.get(key),
      put: async (record) => {
        settingsMap.set(record.key, { ...record });
        return record.key;
      },
      list: async () => Array.from(settingsMap.values()),
      clear: async () => {
        settingsMap.clear();
      },
    },
    clearAll: async () => {
      jobsMap.clear();
      audioMap.clear();
      outboxMap.clear();
      remindersMap.clear();
      eventsList.length = 0;
      settingsMap.clear();
    },
  };
}

let browserDexieInstance: BolParchiDB | null = null;
let browserDbAdapter: DbAdapter | null = null;

export function getBrowserDb(): DbAdapter {
  if (typeof window === 'undefined' || !isIndexedDBAvailable()) {
    if (!browserDbAdapter) {
      browserDbAdapter = createMemoryDbAdapter();
    }
    return browserDbAdapter;
  }
  if (!browserDexieInstance) {
    browserDexieInstance = new BolParchiDB('bolparchi-db');
  }
  if (!browserDbAdapter || !browserDbAdapter.isPersistent) {
    browserDbAdapter = createDexieDbAdapter(browserDexieInstance);
  }
  return browserDbAdapter;
}

export function resetBrowserDbForTests(): void {
  browserDexieInstance = null;
  browserDbAdapter = null;
}

// ============================================================================
// High-level DB operations
// ============================================================================

export function createJobId(prefix = 'job'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatSlipNo(compactDate: string, seq: number): string {
  return `BP-${compactDate}-${String(seq).padStart(3, '0')}`;
}

export async function peekNextSlipNoInDb(
  db: DbAdapter,
  now = nowIST(),
): Promise<string> {
  const dateKey = toISTDateISO(now).replace(/-/g, '');
  const rec = await db.settings.get('seq');
  const seqObj = rec?.value as { dateKey?: string; seq?: number } | undefined;
  const seq = seqObj && seqObj.dateKey === dateKey ? (seqObj.seq ?? 0) : 0;
  return formatSlipNo(dateKey, seq + 1);
}

export async function allocateNextSlipNoInDb(
  db: DbAdapter,
  now = nowIST(),
): Promise<string> {
  const dateKey = toISTDateISO(now).replace(/-/g, '');
  const rec = await db.settings.get('seq');
  const seqObj = rec?.value as { dateKey?: string; seq?: number } | undefined;
  const prevSeq = seqObj && seqObj.dateKey === dateKey ? (seqObj.seq ?? 0) : 0;
  const nextSeq = prevSeq + 1;
  await db.settings.put({
    key: 'seq',
    value: { dateKey, seq: nextSeq },
    updatedAt: now,
  });
  return formatSlipNo(dateKey, nextSeq);
}

export async function saveAudioRecordToDb(
  db: DbAdapter,
  input: {
    id?: string;
    blob: Blob;
    mimeType?: string;
    now?: string;
  },
): Promise<AudioRecord> {
  const id = input.id ?? createJobId('audio');
  const mimeType = input.mimeType || input.blob.type || 'audio/webm';
  const record: AudioRecord = {
    id,
    blob: input.blob,
    mimeType,
    bytes: input.blob.size,
    createdAt: input.now ?? nowIST(),
  };
  await db.audio.put(record);
  return record;
}

export async function getAudioRecordFromDb(
  db: DbAdapter,
  audioId: string,
): Promise<AudioRecord | undefined> {
  return db.audio.get(audioId);
}

export async function saveDraftBeforeNetworkToDb(
  db: DbAdapter,
  input: {
    jobId?: string;
    sessionId?: string;
    transcript: string;
    provider: string;
    lang?: string;
    trade?: Trade;
    confidence?: number;
    audioBlobId?: string;
    audioBlob?: Blob;
    mimeType?: string;
    now?: string;
  },
): Promise<{ jobId: string; audioId?: string }> {
  const ts = input.now ?? nowIST();
  const jobId = input.jobId ?? createJobId('job');
  let audioId = input.audioBlobId;

  if (input.audioBlob) {
    const savedAudio = await saveAudioRecordToDb(db, {
      id: audioId,
      blob: input.audioBlob,
      mimeType: input.mimeType,
      now: ts,
    });
    audioId = savedAudio.id;
  }

  const existing = await db.jobs.get(jobId);
  const sessionId = input.sessionId ?? existing?.sessionId;
  const record: JobRecord = {
    id: jobId,
    ...(sessionId ? { sessionId } : {}),
    status: 'draft',
    sync: existing?.sync === 'queued' ? 'queued' : 'local_only',
    trade: input.trade ?? existing?.trade ?? 'ac',
    transcript: input.transcript,
    provider: input.provider,
    ...(input.lang ? { lang: input.lang } : {}),
    ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
    ...(audioId ? { audioId } : existing?.audioId ? { audioId: existing.audioId } : {}),
    createdAt: existing?.createdAt ?? ts,
    updatedAt: ts,
  };

  await db.jobs.put(record);
  return {
    jobId,
    ...(audioId ? { audioId } : {}),
  };
}

export async function saveSentJobToDb(
  db: DbAdapter,
  payload: {
    jobId?: string;
    slip: Slip;
    built?: BuiltOutput;
    reminder?: Reminder;
    audioDataUrl?: string;
    sessionId?: string;
    durationMs?: number;
    keyboardEdits?: number;
    now?: string;
  },
): Promise<JobRecord> {
  const ts = payload.now ?? payload.slip.lockedAt ?? payload.slip.updatedAt ?? nowIST();
  const jobId = payload.jobId ?? payload.slip.id;
  const existing = await db.jobs.get(jobId);
  const sessionId = payload.sessionId ?? existing?.sessionId;
  const audioId = payload.slip.audioId ?? existing?.audioId;
  const normalizedSlip: Slip = {
    ...payload.slip,
    id: jobId,
    status: 'sent',
    sync: 'synced',
    lockedAt: payload.slip.lockedAt ?? ts,
    updatedAt: ts,
    ...(audioId ? { audioId } : {}),
  };
  const normalizedReminder: Reminder | undefined = payload.reminder
    ? { ...payload.reminder, slipId: jobId }
    : undefined;

  const jobRecord: JobRecord = {
    id: jobId,
    ...(sessionId ? { sessionId } : {}),
    ...(normalizedSlip.slipNo ? { slipNo: normalizedSlip.slipNo } : {}),
    status: 'sent',
    sync: 'synced',
    trade: normalizedSlip.trade,
    transcript: normalizedSlip.transcript.raw || existing?.transcript || '',
    provider: normalizedSlip.transcript.provider || existing?.provider || 'demo',
    ...(audioId ? { audioId } : {}),
    ...(payload.audioDataUrl ? { audioDataUrl: payload.audioDataUrl } : {}),
    slip: normalizedSlip,
    ...(payload.built ? { built: payload.built } : {}),
    ...(normalizedReminder ? { reminder: normalizedReminder } : {}),
    createdAt: existing?.createdAt ?? normalizedSlip.createdAt ?? ts,
    updatedAt: ts,
    lockedAt: normalizedSlip.lockedAt,
  };

  await db.jobs.put(jobRecord);

  if (normalizedReminder && normalizedReminder.amount > 0) {
    const remRecord: DbReminderRecord = {
      ...normalizedReminder,
      slipNo: normalizedSlip.slipNo ?? (await peekNextSlipNoInDb(db, ts)),
      settled: false,
      dismissed: false,
      updatedAt: ts,
    };
    await db.reminders.put(remRecord);
  } else {
    await db.reminders.delete(jobId);
  }

  await logMetricEventToDb(db, {
    type: 'slip_sent',
    ts,
    ...(sessionId ? { sessionId } : {}),
    slipId: jobId,
    data: {
      total: normalizedSlip.total,
      pending: normalizedSlip.pending?.amount ?? 0,
      trade: normalizedSlip.trade,
      ...(payload.durationMs !== undefined ? { durationMs: Math.max(0, Math.round(payload.durationMs)) } : {}),
      keyboardEdits: payload.keyboardEdits ?? 0,
    },
  });

  return jobRecord;
}

export function jobRecordToSavedSlip(job: JobRecord): SavedSlipRecord {
  const slip: Slip = job.slip
    ? {
        ...job.slip,
        id: job.id,
        sync: job.sync,
        ...(job.audioId ? { audioId: job.audioId } : {}),
      }
    : {
        id: job.id,
        ...(job.slipNo ? { slipNo: job.slipNo } : {}),
        status: job.status,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        ...(job.lockedAt ? { lockedAt: job.lockedAt } : {}),
        trade: job.trade,
        customer: { name: null, phone: null },
        place: null,
        vehicle: null,
        items: [],
        statedTotal: null,
        total: null,
        totalDerived: true,
        paid: null,
        pending: null,
        warranty: null,
        flags: [],
        transcript: {
          raw: job.transcript,
          clean: job.transcript,
          provider: job.provider,
          ...(job.lang ? { lang: job.lang } : {}),
          quality: 1,
        },
        ...(job.audioId ? { audioId: job.audioId } : {}),
        sync: job.sync,
      };

  return {
    id: job.id,
    ...(job.sessionId ? { sessionId: job.sessionId } : {}),
    slip,
    ...(job.built ? { built: job.built } : {}),
    ...(job.reminder ? { reminder: job.reminder } : {}),
    ...(job.audioDataUrl ? { audioDataUrl: job.audioDataUrl } : {}),
    ...(job.audioId ? { audioId: job.audioId } : {}),
    transcript: job.transcript,
    sync: job.sync,
    createdAt: job.createdAt,
    savedAt: job.lockedAt ?? job.updatedAt ?? job.createdAt,
  };
}

export async function listJobsAsSlipsFromDb(db: DbAdapter): Promise<SavedSlipRecord[]> {
  const jobs = await db.jobs.list();
  return jobs
    .sort((a, b) =>
      (b.lockedAt ?? b.updatedAt ?? b.createdAt).localeCompare(
        a.lockedAt ?? a.updatedAt ?? a.createdAt,
      ),
    )
    .map(jobRecordToSavedSlip);
}

export async function getJobAsSlipByIdFromDb(
  db: DbAdapter,
  id: string,
): Promise<SavedSlipRecord | null> {
  const job = await db.jobs.get(id);
  return job ? jobRecordToSavedSlip(job) : null;
}

export async function listRemindersFromDb(db: DbAdapter): Promise<DbReminderRecord[]> {
  const all = await db.reminders.list();
  return all.sort((a, b) => {
    const aSettled = a.settled ? 1 : 0;
    const bSettled = b.settled ? 1 : 0;
    if (aSettled !== bSettled) return aSettled - bSettled;
    const aDue = a.dueDate ?? '9999-12-31';
    const bDue = b.dueDate ?? '9999-12-31';
    return aDue.localeCompare(bDue);
  });
}

export async function getDueRemindersFromDb(
  db: DbAdapter,
  now = nowIST(),
): Promise<DbReminderRecord[]> {
  const todayISO = toISTDateISO(now);
  const all = await listRemindersFromDb(db);
  return all.filter(
    (rem) =>
      !rem.settled &&
      !rem.dismissed &&
      rem.amount > 0 &&
      rem.dueDate !== null &&
      rem.dueDate <= todayISO,
  );
}

export async function getTodayStatsFromDb(
  db: DbAdapter,
  now = nowIST(),
): Promise<TodayStats> {
  const todayISO = toISTDateISO(now);
  const jobs = await db.jobs.list();
  let totalAmount = 0;
  let slipCount = 0;
  for (const job of jobs) {
    if (job.status !== 'sent' || !job.slip) continue;
    const recDate = toISTDateISO(job.slip.createdAt || job.lockedAt || job.createdAt);
    if (recDate === todayISO) {
      slipCount += 1;
      totalAmount += job.slip.total ?? 0;
    }
  }
  return { totalAmount, slipCount };
}

export async function getPendingSummaryFromDb(db: DbAdapter): Promise<PendingSummary> {
  const all = await db.reminders.list();
  const active = all.filter((r) => !r.settled && r.amount > 0);
  let totalPending = 0;
  for (const r of active) {
    totalPending += r.amount;
  }
  return {
    totalPending,
    customerCount: active.length,
  };
}

export async function markReminderSettledInDb(
  db: DbAdapter,
  slipId: string,
  now = nowIST(),
): Promise<void> {
  const existingRem = await db.reminders.get(slipId);
  if (existingRem) {
    await db.reminders.put({
      ...existingRem,
      settled: true,
      dismissed: true,
      settledAt: now,
      updatedAt: now,
    });
  }

  const job = await db.jobs.get(slipId);
  if (job?.slip) {
    const updatedSlip: Slip = {
      ...job.slip,
      paid: job.slip.total,
      pending: job.slip.total !== null ? { amount: 0, dueDate: null } : null,
      updatedAt: now,
    };
    const nextJob: JobRecord = {
      ...job,
      slip: updatedSlip,
      updatedAt: now,
    };
    delete nextJob.reminder;
    delete nextJob.built;
    await db.jobs.put(nextJob);
  }
}

export async function dismissReminderInDb(
  db: DbAdapter,
  slipId: string,
  now = nowIST(),
): Promise<void> {
  await db.reminders.update(slipId, {
    dismissed: true,
    updatedAt: now,
  });
}

export async function getSettingsFromDb(
  db: DbAdapter,
  fallback: AppSettings = DEFAULT_APP_SETTINGS,
): Promise<AppSettings> {
  const rec = await db.settings.get('app');
  const stored = (rec?.value as Partial<AppSettings> | undefined) ?? undefined;
  const nextSlipNo = await peekNextSlipNoInDb(db);
  return {
    ...fallback,
    ...(stored ?? {}),
    nextSlipNo,
  };
}

export async function saveSettingsInDb(
  db: DbAdapter,
  next: AppSettings,
  now = nowIST(),
): Promise<AppSettings> {
  const nextSlipNo = await peekNextSlipNoInDb(db, now);
  const sanitized: AppSettings = {
    workerName: next.workerName.trim() || DEFAULT_APP_SETTINGS.workerName,
    businessName: next.businessName.trim() || DEFAULT_APP_SETTINGS.businessName,
    workerPhone: next.workerPhone.trim(),
    nextSlipNo,
    ttsNumberWords: Boolean(next.ttsNumberWords),
    defaultTrade: next.defaultTrade ?? 'ac',
    inputMode:
      next.inputMode === 'flowfield' || next.inputMode === 'recorded'
        ? next.inputMode
        : 'webspeech',
    voiceSpeed:
      next.voiceSpeed === 1 || next.voiceSpeed === 1.05 || next.voiceSpeed === 1.1
        ? next.voiceSpeed
        : 1.05,
    demoMode: Boolean(next.demoMode),
    language: 'hinglish',
    preferredLang: normalizeSttLang(next.preferredLang),
    workerUpiId: (next.workerUpiId ?? '').trim(),
  };
  await db.settings.put({
    key: 'app',
    value: sanitized,
    updatedAt: now,
  });
  return sanitized;
}

const BLOCKED_TELEMETRY_PII_KEYS = new Set([
  'customer',
  'customername',
  'customerphone',
  'phone',
  'phonenumber',
  'mobile',
  'mobilenumber',
  'tel',
  'telephone',
  'transcript',
  'rawtranscript',
  'cleantranscript',
  'workerphone',
  'workername',
]);

const TELEMETRY_PHONE_REGEX = /(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}|\b\d{10,12}\b/g;

function sanitizeTelemetryValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(TELEMETRY_PHONE_REGEX, '[redacted]');
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeTelemetryValue(item));
  }
  if (value !== null && typeof value === 'object') {
    return sanitizeTelemetryData(value as Record<string, unknown>);
  }
  return value;
}

export function sanitizeTelemetryData(
  data?: Record<string, unknown>,
): Record<string, unknown> {
  if (!data) return {};
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (BLOCKED_TELEMETRY_PII_KEYS.has(key.toLowerCase())) {
      continue;
    }
    if (value === undefined) continue;
    clean[key] = sanitizeTelemetryValue(value);
  }
  return clean;
}

export async function logMetricEventToDb(
  db: DbAdapter,
  event: Omit<MetricEventRecord, 'id'>,
): Promise<number> {
  const { data, ...rest } = event;
  const sanitized = data ? sanitizeTelemetryData(data) : undefined;
  return db.events.add({
    ...rest,
    ...(sanitized && Object.keys(sanitized).length > 0 ? { data: sanitized } : {}),
  });
}

export async function deleteTransientDraftIfUnqueuedInDb(
  db: DbAdapter,
  jobId: string,
): Promise<boolean> {
  const existing = await db.jobs.get(jobId);
  if (!existing) return false;
  if (existing.status !== 'draft') return false;
  if (existing.sync === 'queued') return false;
  if (existing.slip && existing.slip.items.length > 0) return false;
  const outboxItems = await db.outbox.list();
  const hasOutbox = outboxItems.some(
    (o) =>
      o.jobId === jobId &&
      (o.status === 'pending' || o.status === 'processing'),
  );
  if (hasOutbox) return false;
  await db.jobs.delete(jobId);
  if (existing.audioId) {
    await db.audio.delete(existing.audioId);
  }
  return true;
}

export async function deleteDraftJobInDb(
  db: DbAdapter,
  jobId: string,
): Promise<void> {
  const existing = await db.jobs.get(jobId);
  const outboxItems = await db.outbox.list();
  for (const item of outboxItems) {
    if (item.jobId === jobId && item.id !== undefined) {
      await db.outbox.delete(item.id);
    }
  }
  await db.jobs.delete(jobId);
  if (existing?.audioId) {
    await db.audio.delete(existing.audioId);
  }
}

export async function clearAllDbData(db: DbAdapter): Promise<void> {
  await db.clearAll();
}

export async function migrateLocalStoreToDbIfEmpty(
  db: DbAdapter,
  localStore: LocalStore,
): Promise<boolean> {
  const [existingJobs, existingReminders, existingSettings] = await Promise.all([
    db.jobs.list(),
    db.reminders.list(),
    db.settings.get('app'),
  ]);

  let migrated = false;

  if (existingJobs.length === 0) {
    const legacySlips = localStore.listSlips();
    for (const rec of legacySlips) {
      await db.jobs.put({
        id: rec.id,
        ...(rec.slip.slipNo ? { slipNo: rec.slip.slipNo } : {}),
        status: rec.slip.status,
        sync: rec.slip.sync ?? 'synced',
        trade: rec.slip.trade,
        transcript: rec.slip.transcript?.raw ?? rec.transcript ?? '',
        provider: rec.slip.transcript?.provider ?? 'demo',
        ...(rec.audioId || rec.slip.audioId
          ? { audioId: rec.audioId ?? rec.slip.audioId }
          : {}),
        ...(rec.audioDataUrl ? { audioDataUrl: rec.audioDataUrl } : {}),
        slip: rec.slip,
        ...(rec.built ? { built: rec.built } : {}),
        ...(rec.reminder ? { reminder: rec.reminder } : {}),
        createdAt: rec.slip.createdAt || rec.savedAt,
        updatedAt: rec.slip.updatedAt || rec.savedAt,
        ...(rec.slip.lockedAt ? { lockedAt: rec.slip.lockedAt } : {}),
      });
      migrated = true;
    }
  }

  if (existingReminders.length === 0) {
    const legacyRems = localStore.listReminders();
    for (const rem of legacyRems) {
      await db.reminders.put({
        ...rem,
        updatedAt: nowIST(),
      });
      migrated = true;
    }
  }

  if (!existingSettings) {
    const legacySettings = localStore.getSettings();
    await saveSettingsInDb(db, legacySettings);
    migrated = true;
  }

  return migrated;
}
