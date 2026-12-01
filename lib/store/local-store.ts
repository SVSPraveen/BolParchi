import { nowIST, toISTDateISO } from '@/lib/core/dates';
import { DEFAULT_WORKER_SETTINGS } from '@/lib/core/stage4-build';
import type {
  BuiltOutput,
  Reminder,
  Slip,
  Trade,
  WorkerSettings,
} from '@/lib/core/types';
import type { SttLang, SttProviderId } from '@/lib/voice/types';

export type InputMode = 'webspeech' | 'recorded' | 'flowfield';
export type VoiceSpeed = 1 | 1.05 | 1.1;

export const SUPPORTED_STT_LANGS: readonly SttLang[] = [
  'hi-IN',
  'en-IN',
  'te-IN',
  'ta-IN',
  'kn-IN',
  'ml-IN',
  'mr-IN',
  'gu-IN',
  'bn-IN',
  'pa-IN',
] as const;

export function normalizeSttLang(lang: unknown): SttLang {
  return typeof lang === 'string' && SUPPORTED_STT_LANGS.includes(lang as SttLang)
    ? (lang as SttLang)
    : 'hi-IN';
}

export interface AppSettings extends WorkerSettings {
  defaultTrade: Trade;
  inputMode: InputMode;
  voiceSpeed: VoiceSpeed;
  demoMode: boolean;
  language: 'hinglish';
  preferredLang: SttLang;
}

export interface SavedSlipRecord {
  id: string;
  sessionId?: string;
  slip: Slip;
  built?: BuiltOutput;
  reminder?: Reminder;
  audioDataUrl?: string;
  audioId?: string;
  transcript?: string;
  sync?: 'local_only' | 'queued' | 'synced';
  createdAt?: string;
  savedAt: string;
}

export interface DraftRecord {
  id: string;
  transcript: string;
  provider: SttProviderId;
  audioBlobId?: string;
  offline: boolean;
  createdAt: string;
}

export interface ReminderRecord extends Reminder {
  slipNo: string;
  settled?: boolean;
  dismissed?: boolean;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface TodayStats {
  totalAmount: number;
  slipCount: number;
}

export interface PendingSummary {
  totalPending: number;
  customerCount: number;
}

export interface LocalStore {
  getSettings(): AppSettings;
  saveSettings(next: AppSettings): AppSettings;
  peekNextSlipNo(now?: string): string;
  allocateNextSlipNo(now?: string): string;
  saveDraft(input: {
    transcript: string;
    provider: SttProviderId;
    audioBlobId?: string;
    offline?: boolean;
    now?: string;
  }): DraftRecord;
  listDrafts(): DraftRecord[];
  listOfflineDrafts(): DraftRecord[];
  saveSentSlip(payload: {
    slip: Slip;
    built?: BuiltOutput;
    reminder?: Reminder;
    audioDataUrl?: string;
  }): SavedSlipRecord;
  listSlips(): SavedSlipRecord[];
  getSlipById(id: string): SavedSlipRecord | null;
  listReminders(): ReminderRecord[];
  getDueReminders(now?: string): ReminderRecord[];
  getTodayStats(now?: string): TodayStats;
  getPendingSummary(): PendingSummary;
  clearAll(): void;
}

const KEYS = {
  settings: 'bolparchi.settings.v1',
  slips: 'bolparchi.slips.v1',
  drafts: 'bolparchi.drafts.v1',
  reminders: 'bolparchi.reminders.v1',
  seq: 'bolparchi.seq.v1',
} as const;

export const DEFAULT_APP_SETTINGS: AppSettings = {
  ...DEFAULT_WORKER_SETTINGS,
  defaultTrade: 'ac',
  inputMode: 'webspeech',
  voiceSpeed: 1.05,
  ttsNumberWords: false,
  demoMode: false,
  language: 'hinglish',
  preferredLang: 'hi-IN',
  workerUpiId: '',
};

export function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function getSafeStorage(explicit?: StorageLike): StorageLike {
  if (explicit) return explicit;
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return createMemoryStorage();
}

function readJson<T>(storage: StorageLike, key: string, fallback: T): T {
  try {
    const raw = storage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(storage: StorageLike, key: string, value: unknown): void {
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore quota errors gracefully
  }
}

function formatSlipNo(compactDate: string, seq: number): string {
  return `BP-${compactDate}-${String(seq).padStart(3, '0')}`;
}

export function createLocalStore(explicitStorage?: StorageLike): LocalStore {
  const storage = getSafeStorage(explicitStorage);

  const getSeqState = (now: string): { dateKey: string; seq: number } => {
    const dateKey = toISTDateISO(now).replace(/-/g, '');
    const stored = readJson<{ dateKey: string; seq: number } | null>(
      storage,
      KEYS.seq,
      null,
    );
    if (!stored || stored.dateKey !== dateKey) {
      return { dateKey, seq: 0 };
    }
    return stored;
  };

  const peekNextSlipNo = (now = nowIST()): string => {
    const state = getSeqState(now);
    return formatSlipNo(state.dateKey, state.seq + 1);
  };

  const allocateNextSlipNo = (now = nowIST()): string => {
    const state = getSeqState(now);
    const nextSeq = state.seq + 1;
    writeJson(storage, KEYS.seq, { dateKey: state.dateKey, seq: nextSeq });
    return formatSlipNo(state.dateKey, nextSeq);
  };

  const getSettings = (): AppSettings => {
    const stored = readJson<Partial<AppSettings> | null>(
      storage,
      KEYS.settings,
      null,
    );
    const merged: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      ...(stored ?? {}),
      nextSlipNo: peekNextSlipNo(),
    };
    return merged;
  };

  const saveSettings = (next: AppSettings): AppSettings => {
    const sanitized: AppSettings = {
      workerName: next.workerName.trim() || DEFAULT_APP_SETTINGS.workerName,
      businessName: next.businessName.trim() || DEFAULT_APP_SETTINGS.businessName,
      workerPhone: next.workerPhone.trim(),
      nextSlipNo: peekNextSlipNo(),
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
    writeJson(storage, KEYS.settings, sanitized);
    return sanitized;
  };

  const listDrafts = (): DraftRecord[] =>
    readJson<DraftRecord[]>(storage, KEYS.drafts, []);

  const listOfflineDrafts = (): DraftRecord[] =>
    listDrafts().filter((d) => d.offline);

  const saveDraft: LocalStore['saveDraft'] = (input) => {
    const record: DraftRecord = {
      id: `draft-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      transcript: input.transcript,
      provider: input.provider,
      ...(input.audioBlobId ? { audioBlobId: input.audioBlobId } : {}),
      offline: Boolean(input.offline),
      createdAt: input.now ?? nowIST(),
    };
    const existing = listDrafts();
    const updated = [record, ...existing].slice(0, 50);
    writeJson(storage, KEYS.drafts, updated);
    return record;
  };

  const listSlips = (): SavedSlipRecord[] =>
    readJson<SavedSlipRecord[]>(storage, KEYS.slips, []);

  const listReminders = (): ReminderRecord[] =>
    readJson<ReminderRecord[]>(storage, KEYS.reminders, []);

  const saveSentSlip: LocalStore['saveSentSlip'] = (payload) => {
    const savedAt = payload.slip.lockedAt ?? payload.slip.updatedAt ?? nowIST();
    const record: SavedSlipRecord = {
      id: payload.slip.id,
      slip: payload.slip,
      ...(payload.built ? { built: payload.built } : {}),
      ...(payload.reminder ? { reminder: payload.reminder } : {}),
      ...(payload.audioDataUrl ? { audioDataUrl: payload.audioDataUrl } : {}),
      savedAt,
    };

    const existing = listSlips().filter((item) => item.id !== record.id);
    writeJson(storage, KEYS.slips, [record, ...existing].slice(0, 100));

    if (payload.reminder && payload.reminder.amount > 0) {
      const remRecord: ReminderRecord = {
        ...payload.reminder,
        slipNo: payload.slip.slipNo ?? peekNextSlipNo(savedAt),
        settled: false,
      };
      const existingRems = listReminders().filter(
        (r) => r.slipId !== payload.reminder!.slipId,
      );
      writeJson(storage, KEYS.reminders, [remRecord, ...existingRems].slice(0, 100));
    } else {
      const filteredRems = listReminders().filter(
        (r) => r.slipId !== payload.slip.id,
      );
      writeJson(storage, KEYS.reminders, filteredRems);
    }

    return record;
  };

  const getSlipById = (id: string): SavedSlipRecord | null =>
    listSlips().find((item) => item.id === id) ?? null;

  const getDueReminders = (now = nowIST()): ReminderRecord[] => {
    const todayISO = toISTDateISO(now);
    return listReminders().filter(
      (rem) =>
        !rem.settled &&
        !rem.dismissed &&
        rem.amount > 0 &&
        rem.dueDate !== null &&
        rem.dueDate <= todayISO,
    );
  };

  const getTodayStats = (now = nowIST()): TodayStats => {
    const todayISO = toISTDateISO(now);
    let totalAmount = 0;
    let slipCount = 0;
    for (const rec of listSlips()) {
      const recDate = toISTDateISO(rec.slip.createdAt || rec.savedAt);
      if (recDate === todayISO) {
        slipCount += 1;
        totalAmount += rec.slip.total ?? 0;
      }
    }
    return { totalAmount, slipCount };
  };

  const getPendingSummary = (): PendingSummary => {
    const active = listReminders().filter((r) => !r.settled && r.amount > 0);
    let totalPending = 0;
    for (const r of active) {
      totalPending += r.amount;
    }
    return {
      totalPending,
      customerCount: active.length,
    };
  };

  const clearAll = (): void => {
    storage.removeItem(KEYS.settings);
    storage.removeItem(KEYS.slips);
    storage.removeItem(KEYS.drafts);
    storage.removeItem(KEYS.reminders);
    storage.removeItem(KEYS.seq);
  };

  return {
    getSettings,
    saveSettings,
    peekNextSlipNo,
    allocateNextSlipNo,
    saveDraft,
    listDrafts,
    listOfflineDrafts,
    saveSentSlip,
    listSlips,
    getSlipById,
    listReminders,
    getDueReminders,
    getTodayStats,
    getPendingSummary,
    clearAll,
  };
}

let browserStoreSingleton: LocalStore | null = null;

export function getBrowserLocalStore(): LocalStore {
  if (typeof window === 'undefined') {
    return createLocalStore(createMemoryStorage());
  }
  if (!browserStoreSingleton) {
    browserStoreSingleton = createLocalStore(window.localStorage);
  }
  return browserStoreSingleton;
}
