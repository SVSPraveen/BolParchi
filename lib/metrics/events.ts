import { nowIST } from '@/lib/core/dates';
import type { PipelineExitReason, TraceEntry, Trade } from '@/lib/core/types';
import {
  createJobId,
  logMetricEventToDb,
  sanitizeTelemetryData,
  type DbAdapter,
  type MetricEventRecord,
} from '@/lib/db/schema';
import type { SessionContext } from '@/lib/voice/types';

export { sanitizeTelemetryData };

export const METRIC_EVENT_NAMES = [
  'capture_started',
  'capture_ended',
  'stage_done',
  'noisy_retry',
  'question_asked',
  'check_spoken',
  'check_result',
  'fix_applied',
  'keyboard_edit',
  'slip_sent',
  'offline_saved',
  'synced',
] as const;

export type MetricEventName = (typeof METRIC_EVENT_NAMES)[number];

export const IMPACT_TARGETS = {
  sentWithin2MinZeroKeyboardPct: 70,
  firstTryCheckPassPct: 80,
  jobsPerWeek: 15,
  p50EndToCheckMs: 4000,
} as const;

const IMPACT_DEMO_SETTING_KEY = 'impact_demo_mode';
const DAY_MS = 86_400_000;
const TWO_MINUTES_MS = 120_000;

export interface StageTimingSummary {
  stage: TraceEntry['stage'];
  ms: number;
}

export interface MetricEventDataMap {
  capture_started: {
    provider?: string;
    trade?: Trade;
    isRetry?: boolean;
  };
  capture_ended: {
    provider?: string;
    hasTranscript?: boolean;
    durationMs?: number;
    outcome?: 'transcript' | 'empty' | 'error' | 'cancelled';
  };
  stage_done: {
    totalMs: number;
    exit?: PipelineExitReason;
    usedFallback?: boolean;
    engine?: 'langgraph' | 'plain';
    stages?: StageTimingSummary[];
    source?: 'live' | 'outbox_sync';
  };
  noisy_retry: {
    retryCount: number;
    maxExceeded?: boolean;
  };
  question_asked: {
    questionType?: string;
    hasChips?: boolean;
    chipCount?: number;
  };
  check_spoken: {
    speakId: string;
    isFirstTry: boolean;
    endToCheckMs?: number;
    total?: number | null;
  };
  check_result: {
    outcome: 'pass' | 'fix' | 'cancel';
    passed: boolean;
    firstTry: boolean;
    attempt?: number;
  };
  fix_applied: {
    intent: string;
    changedFields?: string[];
    source?: 'voice' | 'chip' | 'keyboard' | 'detail';
  };
  keyboard_edit: {
    source?: 'speech_box' | 'slip_detail' | 'other';
    field?: string;
  };
  slip_sent: {
    total?: number | null;
    pending?: number;
    trade?: Trade;
    durationMs?: number;
    keyboardEdits?: number;
  };
  offline_saved: {
    op?: string;
    hasTranscript?: boolean;
    hasAudio?: boolean;
  };
  synced: {
    total?: number | null;
    exit?: PipelineExitReason;
  };
}

export interface TypedMetricEventInput<T extends MetricEventName = MetricEventName> {
  type: T;
  ts?: string;
  sessionId?: string;
  slipId?: string;
  seeded?: boolean;
  data?: MetricEventDataMap[T] & Record<string, unknown>;
}

export interface ImpactMetricsSummary {
  hasData: boolean;
  isDemoData: boolean;
  realEventCount: number;
  seededEventCount: number;

  // Pilot metric 1: >= 70% sent within 2 min with zero keyboard edits
  sentWithin2MinZeroKeyboardPct: number | null;
  qualifyingSentCount: number;
  startedSessions: number;

  // Pilot metric 2: >= 80% first-try spoken check pass
  firstTryCheckPassPct: number | null;
  firstTryPasses: number;
  checksEvaluated: number;

  // Pilot metric 3: >= 15 jobs/week
  jobsPerWeek: number | null;
  last7DaysJobs: number;
  totalSentJobs: number;

  // Observed latencies
  p50StageMs: number | null;
  p50EndToCheckMs: number | null;
  stageSampleCount: number;
  checkLatencySampleCount: number;

  // Activity breakdown
  noisyRetryCount: number;
  questionAskedCount: number;
  fixAppliedCount: number;
  keyboardEditCount: number;
  offlineSavedCount: number;
  syncedCount: number;
}

export function summarizeTraceStages(trace: TraceEntry[]): StageTimingSummary[] {
  const byStage = new Map<TraceEntry['stage'], number>();
  for (const entry of trace) {
    byStage.set(entry.stage, (byStage.get(entry.stage) ?? 0) + entry.ms);
  }
  return Array.from(byStage.entries()).map(([stage, ms]) => ({
    stage,
    ms: Math.max(0, Math.round(ms)),
  }));
}

export async function logMetricEvent<T extends MetricEventName>(
  db: DbAdapter,
  event: TypedMetricEventInput<T>,
): Promise<number> {
  const sanitizedData = sanitizeTelemetryData(event.data);
  const record: Omit<MetricEventRecord, 'id'> = {
    type: event.type,
    ts: event.ts ?? nowIST(),
    ...(event.sessionId ? { sessionId: event.sessionId } : {}),
    ...(event.slipId ? { slipId: event.slipId } : {}),
    ...(event.seeded ? { seeded: true } : {}),
    ...(Object.keys(sanitizedData).length > 0 ? { data: sanitizedData } : {}),
  };
  return logMetricEventToDb(db, record);
}

function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return Math.round(sorted[mid]!);
  }
  return Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

function toTimestampMs(ts: string): number {
  const parsed = Date.parse(ts);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function computeImpactMetrics(
  events: MetricEventRecord[],
  options: { now?: string; demoMode?: boolean } = {},
): ImpactMetricsSummary {
  const nowMs = toTimestampMs(options.now ?? nowIST()) || Date.now();
  const realEvents = events.filter((e) => !e.seeded);
  const seededEvents = events.filter((e) => Boolean(e.seeded));
  const useDemo = Boolean(options.demoMode);
  const activeEvents = useDemo ? seededEvents : realEvents;

  const captureStartedByKey = new Map<string, number>();
  const slipIdToStartKey = new Map<string, string>();
  const keyboardSessions = new Set<string>();
  const sentSlipsByKey = new Map<
    string,
    { tsMs: number; sessionKey?: string; slipId?: string; durationMs?: number; keyboardEdits: number }
  >();
  const checkGroups = new Map<
    string,
    Array<{ tsMs: number; attempt?: number; passedFirstTry: boolean }>
  >();

  const stageMsValues: number[] = [];
  const checkLatencyValues: number[] = [];

  let noisyRetryCount = 0;
  let questionAskedCount = 0;
  let fixAppliedCount = 0;
  let keyboardEditCount = 0;
  let offlineSavedCount = 0;
  let syncedCount = 0;

  activeEvents.forEach((ev, idx) => {
    const tsMs = toTimestampMs(ev.ts);
    const data = ev.data ?? {};
    const groupKey = ev.sessionId ?? ev.slipId ?? `idx-${idx}`;
    if (ev.slipId && ev.sessionId && !slipIdToStartKey.has(ev.slipId)) {
      slipIdToStartKey.set(ev.slipId, ev.sessionId);
    }

    switch (ev.type) {
      case 'capture_started': {
        if (!captureStartedByKey.has(groupKey)) {
          captureStartedByKey.set(groupKey, tsMs);
        }
        break;
      }
      case 'keyboard_edit': {
        keyboardEditCount += 1;
        if (ev.sessionId) keyboardSessions.add(ev.sessionId);
        if (ev.slipId) keyboardSessions.add(ev.slipId);
        break;
      }
      case 'slip_sent': {
        const mappedSessionKey =
          ev.sessionId ?? (ev.slipId ? slipIdToStartKey.get(ev.slipId) : undefined);
        const sentKey = mappedSessionKey ?? ev.slipId ?? `sent-${idx}`;
        const existing = sentSlipsByKey.get(sentKey);
        if (!existing || tsMs >= existing.tsMs) {
          const rawDuration =
            typeof data.durationMs === 'number' && Number.isFinite(data.durationMs)
              ? data.durationMs
              : undefined;
          const rawKeyboardEdits =
            typeof data.keyboardEdits === 'number' && Number.isFinite(data.keyboardEdits)
              ? data.keyboardEdits
              : 0;
          sentSlipsByKey.set(sentKey, {
            tsMs,
            sessionKey: mappedSessionKey ?? ev.slipId,
            slipId: ev.slipId,
            durationMs: rawDuration,
            keyboardEdits: rawKeyboardEdits,
          });
        }
        break;
      }
      case 'check_result': {
        const checkKey = ev.sessionId ?? ev.slipId ?? `check-${idx}`;
        const attempt =
          typeof data.attempt === 'number' && Number.isFinite(data.attempt)
            ? data.attempt
            : undefined;
        const outcome = typeof data.outcome === 'string' ? data.outcome : undefined;
        const passed = outcome ? outcome === 'pass' : data.passed === true;
        const firstTryFlag = data.firstTry !== false;
        const passedFirstTry =
          passed && firstTryFlag && (attempt === undefined || attempt === 1);
        const list = checkGroups.get(checkKey) ?? [];
        list.push({ tsMs, attempt, passedFirstTry });
        checkGroups.set(checkKey, list);
        break;
      }
      case 'stage_done': {
        const ms =
          typeof data.totalMs === 'number' && Number.isFinite(data.totalMs)
            ? data.totalMs
            : typeof data.ms === 'number' && Number.isFinite(data.ms)
              ? data.ms
              : null;
        if (ms !== null && ms >= 0) {
          stageMsValues.push(ms);
        }
        break;
      }
      case 'check_spoken': {
        const ms =
          typeof data.endToCheckMs === 'number' && Number.isFinite(data.endToCheckMs)
            ? data.endToCheckMs
            : null;
        if (ms !== null && ms >= 0) {
          checkLatencyValues.push(ms);
        }
        break;
      }
      case 'noisy_retry':
        noisyRetryCount += 1;
        break;
      case 'question_asked':
        questionAskedCount += 1;
        break;
      case 'fix_applied':
        fixAppliedCount += 1;
        break;
      case 'offline_saved':
        offlineSavedCount += 1;
        break;
      case 'synced':
        syncedCount += 1;
        break;
      default:
        break;
    }
  });

  // Metric 1: Sent within 2 minutes with zero keyboard edits
  const sentEntries = Array.from(sentSlipsByKey.values());
  let qualifyingSentCount = 0;
  let extraSentNotInStarted = 0;
  for (const sent of sentEntries) {
    const startTs =
      sent.sessionKey !== undefined
        ? captureStartedByKey.get(sent.sessionKey)
        : undefined;
    if (sent.sessionKey === undefined || startTs === undefined) {
      extraSentNotInStarted += 1;
    }
    const elapsedMs =
      sent.durationMs !== undefined
        ? sent.durationMs
        : startTs !== undefined && sent.tsMs >= startTs
          ? sent.tsMs - startTs
          : undefined;
    const hadKeyboardEdit =
      sent.keyboardEdits > 0 ||
      (sent.sessionKey !== undefined && keyboardSessions.has(sent.sessionKey)) ||
      (sent.slipId !== undefined && keyboardSessions.has(sent.slipId));

    if (!hadKeyboardEdit && elapsedMs !== undefined && elapsedMs <= TWO_MINUTES_MS) {
      qualifyingSentCount += 1;
    }
  }

  const startedSessions =
    captureStartedByKey.size > 0
      ? captureStartedByKey.size + extraSentNotInStarted
      : sentEntries.length;

  const sentWithin2MinZeroKeyboardPct =
    startedSessions > 0
      ? Math.round((qualifyingSentCount / startedSessions) * 100)
      : null;

  // Metric 2: First-try voice check pass rate
  let checksEvaluated = 0;
  let firstTryPasses = 0;
  for (const attempts of checkGroups.values()) {
    checksEvaluated += 1;
    const sorted = [...attempts].sort((a, b) => {
      if (a.attempt !== undefined && b.attempt !== undefined && a.attempt !== b.attempt) {
        return a.attempt - b.attempt;
      }
      return a.tsMs - b.tsMs;
    });
    if (sorted[0]?.passedFirstTry) {
      firstTryPasses += 1;
    }
  }
  const firstTryCheckPassPct =
    checksEvaluated > 0
      ? Math.round((firstTryPasses / checksEvaluated) * 100)
      : null;

  // Metric 3: Jobs per week (after week two when span > 14 days)
  const totalSentJobs = sentEntries.length;
  const sevenDaysAgoMs = nowMs - 7 * DAY_MS;
  const last7DaysJobs = sentEntries.filter(
    (s) => s.tsMs >= sevenDaysAgoMs && s.tsMs <= nowMs + 60_000,
  ).length;

  const validSentMs = sentEntries.map((s) => s.tsMs).filter((ms) => ms > 0);
  let jobsPerWeek: number | null = null;
  if (totalSentJobs > 0) {
    const earliestSentMs = validSentMs.length > 0 ? Math.min(...validSentMs) : nowMs;
    const spanDays = Math.max(0, (nowMs - earliestSentMs) / DAY_MS);
    if (spanDays <= 7) {
      jobsPerWeek = totalSentJobs;
    } else if (spanDays <= 14) {
      jobsPerWeek = Math.round((totalSentJobs / (spanDays / 7)) * 10) / 10;
    } else {
      const week2EndMs = earliestSentMs + 14 * DAY_MS;
      const postWeek2 = sentEntries.filter((s) => s.tsMs >= week2EndMs);
      const postWeeks = Math.max(1, (nowMs - week2EndMs) / (7 * DAY_MS));
      if (postWeek2.length > 0) {
        jobsPerWeek = Math.round((postWeek2.length / postWeeks) * 10) / 10;
      } else {
        jobsPerWeek = Math.round((totalSentJobs / (spanDays / 7)) * 10) / 10;
      }
    }
  }

  return {
    hasData: activeEvents.length > 0,
    isDemoData: useDemo,
    realEventCount: realEvents.length,
    seededEventCount: seededEvents.length,

    sentWithin2MinZeroKeyboardPct,
    qualifyingSentCount,
    startedSessions,

    firstTryCheckPassPct,
    firstTryPasses,
    checksEvaluated,

    jobsPerWeek,
    last7DaysJobs,
    totalSentJobs,

    p50StageMs: computeMedian(stageMsValues),
    p50EndToCheckMs: computeMedian(checkLatencyValues),
    stageSampleCount: stageMsValues.length,
    checkLatencySampleCount: checkLatencyValues.length,

    noisyRetryCount,
    questionAskedCount,
    fixAppliedCount,
    keyboardEditCount,
    offlineSavedCount,
    syncedCount,
  };
}

function toISTIsoFromMs(ms: number): string {
  // Format with fixed +05:30 offset so IST calendar date stays deterministic
  const istMs = ms + 330 * 60_000;
  const d = new Date(istMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(
    d.getUTCHours(),
  )}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+05:30`;
}

export function generateSeeded60DayEvents(
  now = nowIST(),
): Array<Omit<MetricEventRecord, 'id'>> {
  const nowMs = toTimestampMs(now) || Date.now();
  const events: Array<Omit<MetricEventRecord, 'id'>> = [];
  const trades: Trade[] = ['ac', 'electrician', 'plumber', 'bike', 'carpenter'];

  let jobSeq = 0;

  for (let dayOffset = 59; dayOffset >= 0; dayOffset -= 1) {
    const dayIndex = 59 - dayOffset; // 0..59
    // Ramp up from ~10-12 jobs/week in weeks 1-2 to ~18 jobs/week in weeks 3-8
    let jobsToday: number;
    if (dayIndex < 14) {
      jobsToday = dayIndex % 7 === 6 ? 1 : dayIndex % 2 === 0 ? 2 : 1;
    } else {
      jobsToday = dayIndex % 7 === 6 ? 2 : dayIndex % 3 === 0 ? 3 : 2 + (dayIndex % 2);
    }

    for (let j = 0; j < jobsToday; j += 1) {
      jobSeq += 1;
      const sessionId = `demo-sess-${jobSeq}`;
      const slipId = `demo-slip-${jobSeq}`;
      const trade = trades[jobSeq % trades.length]!;
      const provider = jobSeq % 5 === 0 ? 'webspeech' : 'flowfield';

      const baseMs = nowMs - dayOffset * DAY_MS - (14 - j * 3) * 3_600_000;
      const startMs = Math.min(baseMs, nowMs - 180_000);

      const isAbandoned = jobSeq % 14 === 0; // ~7% abandoned before send
      const isSlow = !isAbandoned && jobSeq % 11 === 0; // ~9% over 2 min
      const hasKeyboardEdit = !isAbandoned && jobSeq % 13 === 0; // ~7.7% keyboard edit
      const hasNoisyRetry = jobSeq % 10 === 0; // ~10% noisy retry
      const hasQuestion = !isAbandoned && jobSeq % 8 === 0; // ~12.5% amber question
      const needsVoiceFix = !isAbandoned && !hasQuestion && jobSeq % 7 === 0; // ~14% check fix
      const isOfflineSync = !isAbandoned && jobSeq % 9 === 0; // ~11% offline -> synced

      const captureMs = 11_000 + (jobSeq % 6) * 2_000;
      const stageMs = 260 + (jobSeq % 9) * 45;
      const checkLatencyMs = 1_350 + (jobSeq % 8) * 180;
      const total = 450 + (jobSeq % 7) * 350;

      events.push({
        type: 'capture_started',
        ts: toISTIsoFromMs(startMs),
        sessionId,
        slipId,
        seeded: true,
        data: { provider, trade, isRetry: false },
      });

      if (hasNoisyRetry) {
        events.push({
          type: 'noisy_retry',
          ts: toISTIsoFromMs(startMs + captureMs + 200),
          sessionId,
          slipId,
          seeded: true,
          data: { retryCount: 1, maxExceeded: false },
        });
      }

      events.push({
        type: 'capture_ended',
        ts: toISTIsoFromMs(startMs + captureMs),
        sessionId,
        slipId,
        seeded: true,
        data: {
          provider,
          hasTranscript: !isAbandoned,
          durationMs: captureMs,
          outcome: isAbandoned ? 'cancelled' : 'transcript',
        },
      });

      if (isAbandoned) {
        continue;
      }

      if (isOfflineSync) {
        events.push({
          type: 'offline_saved',
          ts: toISTIsoFromMs(startMs + captureMs + 120),
          sessionId,
          slipId,
          seeded: true,
          data: { op: 'process', hasTranscript: true, hasAudio: true },
        });
        events.push({
          type: 'synced',
          ts: toISTIsoFromMs(startMs + captureMs + 4_500),
          sessionId,
          slipId,
          seeded: true,
          data: { total, exit: hasQuestion ? 'ask' : 'ready' },
        });
      }

      events.push({
        type: 'stage_done',
        ts: toISTIsoFromMs(startMs + captureMs + stageMs),
        sessionId,
        slipId,
        seeded: true,
        data: {
          totalMs: stageMs,
          exit: hasQuestion ? 'ask' : 'ready',
          usedFallback: false,
          engine: 'langgraph',
        },
      });

      if (hasQuestion) {
        events.push({
          type: 'question_asked',
          ts: toISTIsoFromMs(startMs + captureMs + stageMs + 150),
          sessionId,
          slipId,
          seeded: true,
          data: { questionType: 'magnitude_slip', hasChips: true, chipCount: 2 },
        });
        events.push({
          type: 'fix_applied',
          ts: toISTIsoFromMs(startMs + captureMs + stageMs + 4_000),
          sessionId,
          slipId,
          seeded: true,
          data: { intent: 'answer', changedFields: ['items'], source: 'chip' },
        });
      }

      events.push({
        type: 'check_spoken',
        ts: toISTIsoFromMs(startMs + captureMs + checkLatencyMs),
        sessionId,
        slipId,
        seeded: true,
        data: {
          speakId: 's01-check',
          isFirstTry: true,
          endToCheckMs: checkLatencyMs,
          total,
        },
      });

      if (needsVoiceFix) {
        events.push({
          type: 'check_result',
          ts: toISTIsoFromMs(startMs + captureMs + checkLatencyMs + 5_000),
          sessionId,
          slipId,
          seeded: true,
          data: { outcome: 'fix', passed: false, firstTry: false, attempt: 1 },
        });
        events.push({
          type: 'fix_applied',
          ts: toISTIsoFromMs(startMs + captureMs + checkLatencyMs + 7_500),
          sessionId,
          slipId,
          seeded: true,
          data: { intent: 'fix.set_amount', changedFields: ['items'], source: 'voice' },
        });
        events.push({
          type: 'check_spoken',
          ts: toISTIsoFromMs(startMs + captureMs + checkLatencyMs + 8_200),
          sessionId,
          slipId,
          seeded: true,
          data: {
            speakId: 's07-fixed',
            isFirstTry: false,
            total,
          },
        });
        events.push({
          type: 'check_result',
          ts: toISTIsoFromMs(startMs + captureMs + checkLatencyMs + 12_000),
          sessionId,
          slipId,
          seeded: true,
          data: { outcome: 'pass', passed: true, firstTry: false, attempt: 2 },
        });
      } else {
        events.push({
          type: 'check_result',
          ts: toISTIsoFromMs(startMs + captureMs + checkLatencyMs + 4_200),
          sessionId,
          slipId,
          seeded: true,
          data: { outcome: 'pass', passed: true, firstTry: true, attempt: 1 },
        });
      }

      if (hasKeyboardEdit) {
        events.push({
          type: 'keyboard_edit',
          ts: toISTIsoFromMs(startMs + captureMs + 14_000),
          sessionId,
          slipId,
          seeded: true,
          data: { source: 'speech_box' },
        });
      }

      const sendDurationMs = isSlow ? 148_000 : 28_000 + (jobSeq % 5) * 9_000;
      events.push({
        type: 'slip_sent',
        ts: toISTIsoFromMs(Math.min(startMs + sendDurationMs, nowMs)),
        sessionId,
        slipId,
        seeded: true,
        data: {
          total,
          pending: jobSeq % 3 === 0 ? 500 : 0,
          trade,
          durationMs: sendDurationMs,
          keyboardEdits: hasKeyboardEdit ? 1 : 0,
        },
      });
    }
  }

  return events;
}

export async function getImpactDemoMode(db: DbAdapter): Promise<boolean> {
  const rec = await db.settings.get(IMPACT_DEMO_SETTING_KEY);
  return Boolean(rec?.value === true);
}

export async function enableDemoImpactData(
  db: DbAdapter,
  now = nowIST(),
): Promise<void> {
  await db.events.deleteSeeded();
  const seeded = generateSeeded60DayEvents(now);
  if (db.events.bulkAdd) {
    await db.events.bulkAdd(seeded);
  } else {
    for (const ev of seeded) {
      await db.events.add(ev);
    }
  }
  await db.settings.put({
    key: IMPACT_DEMO_SETTING_KEY,
    value: true,
    updatedAt: now,
  });
}

export async function disableDemoImpactData(
  db: DbAdapter,
  now = nowIST(),
): Promise<void> {
  await db.events.deleteSeeded();
  await db.settings.put({
    key: IMPACT_DEMO_SETTING_KEY,
    value: false,
    updatedAt: now,
  });
}

export async function loadImpactSnapshot(
  db: DbAdapter,
  now = nowIST(),
): Promise<{ demoMode: boolean; metrics: ImpactMetricsSummary }> {
  const [demoMode, allEvents] = await Promise.all([
    getImpactDemoMode(db),
    db.events.list(),
  ]);
  return {
    demoMode,
    metrics: computeImpactMetrics(allEvents, { now, demoMode }),
  };
}

export interface SessionTelemetrySnapshot {
  sessionId: string;
  captureStartedAt: number;
  captureEndedAt: number | null;
  keyboardEdits: number;
  keyboardEditLogged: boolean;
  checksSpoken: number;
  checkResultLoggedForAttempt: number;
  hadFix: boolean;
  hadQuestion: boolean;
  lastInputSource: 'voice' | 'chip';
}

export interface SessionTelemetryTracker {
  getSnapshot(): SessionTelemetrySnapshot | null;
  setInputSource(source: 'voice' | 'chip'): void;
  clearPendingKeyboardEdit(): void;
  recordKeyboardEdit(
    status: SessionContext['status'] | undefined,
    slipId?: string,
  ): TypedMetricEventInput<'keyboard_edit'> | null;
  onTransition(
    prev: SessionContext,
    next: SessionContext,
    nowMs?: number,
    slipId?: string,
  ): Array<TypedMetricEventInput>;
}

export function createSessionTelemetryTracker(
  createId: (prefix?: string) => string = createJobId,
): SessionTelemetryTracker {
  let current: SessionTelemetrySnapshot | null = null;
  let pendingKeyboardEdit = false;

  return {
    getSnapshot: () => (current ? { ...current } : null),
    setInputSource(source) {
      if (current) {
        current.lastInputSource = source;
      }
    },
    clearPendingKeyboardEdit() {
      pendingKeyboardEdit = false;
    },
    recordKeyboardEdit(status, slipId) {
      if (
        status === 'idle' ||
        status === 'sent' ||
        status === 'offline_saved' ||
        !current
      ) {
        pendingKeyboardEdit = true;
        return null;
      }
      current.keyboardEdits += 1;
      if (!current.keyboardEditLogged) {
        current.keyboardEditLogged = true;
        return {
          type: 'keyboard_edit',
          sessionId: current.sessionId,
          ...(slipId ? { slipId } : {}),
          data: { source: 'speech_box' },
        };
      }
      return null;
    },
    onTransition(prev, next, nowMs = Date.now(), slipId) {
      const emitted: Array<TypedMetricEventInput> = [];

      // 1. Capture started (listening transition or direct demo/flow processing)
      if (prev.status !== 'listening' && next.status === 'listening') {
        const isRetry = prev.status === 'noisy_retry' && current !== null;
        if (!isRetry) {
          const hadPendingKb = pendingKeyboardEdit && next.provider === 'flowfield';
          pendingKeyboardEdit = false;
          current = {
            sessionId: createId('sess'),
            captureStartedAt: nowMs,
            captureEndedAt: null,
            keyboardEdits: hadPendingKb ? 1 : 0,
            keyboardEditLogged: hadPendingKb,
            checksSpoken: 0,
            checkResultLoggedForAttempt: 0,
            hadFix: false,
            hadQuestion: false,
            lastInputSource: 'voice',
          };
          if (hadPendingKb) {
            emitted.push({
              type: 'keyboard_edit',
              sessionId: current.sessionId,
              ...(slipId ? { slipId } : {}),
              data: { source: 'speech_box' },
            });
          }
        }
        emitted.push({
          type: 'capture_started',
          sessionId: current?.sessionId,
          ...(slipId ? { slipId } : {}),
          data: {
            provider: next.provider,
            trade: next.trade,
            isRetry,
          },
        });
      } else if (
        prev.status !== 'listening' &&
        prev.status !== 'processing' &&
        next.status === 'processing'
      ) {
        pendingKeyboardEdit = false;
        current = {
          sessionId: createId('sess'),
          captureStartedAt: nowMs,
          captureEndedAt: nowMs,
          keyboardEdits: 0,
          keyboardEditLogged: false,
          checksSpoken: 0,
          checkResultLoggedForAttempt: 0,
          hadFix: false,
          hadQuestion: false,
          lastInputSource: 'voice',
        };
        emitted.push({
          type: 'capture_started',
          sessionId: current.sessionId,
          ...(slipId ? { slipId } : {}),
          data: {
            provider: next.provider,
            trade: next.trade,
            isRetry: false,
          },
        });
        emitted.push({
          type: 'capture_ended',
          sessionId: current.sessionId,
          ...(slipId ? { slipId } : {}),
          data: {
            provider: next.provider,
            hasTranscript: Boolean(next.finalTranscript.trim()),
            durationMs: 0,
            outcome: 'transcript',
          },
        });
      }

      // 2. Capture ended
      if (prev.status === 'listening' && next.status !== 'listening') {
        if (current) {
          current.captureEndedAt = nowMs;
        }
        const durationMs = current ? Math.max(0, nowMs - current.captureStartedAt) : 0;
        const hasTranscript = Boolean(next.finalTranscript.trim());
        const outcome: 'transcript' | 'empty' | 'error' | 'cancelled' =
          next.status === 'processing' || next.status === 'offline_saved'
            ? hasTranscript
              ? 'transcript'
              : 'empty'
            : next.errorMessage
              ? 'error'
              : 'cancelled';
        emitted.push({
          type: 'capture_ended',
          sessionId: current?.sessionId,
          ...(slipId ? { slipId } : {}),
          data: {
            provider: next.provider,
            hasTranscript,
            durationMs,
            outcome,
          },
        });
      }

      // 3. Noisy retry
      if (
        prev.status === 'processing' &&
        (next.status === 'noisy_retry' ||
          (next.status === 'idle' && next.offerDemoChips))
      ) {
        emitted.push({
          type: 'noisy_retry',
          sessionId: current?.sessionId,
          ...(slipId ? { slipId } : {}),
          data: {
            retryCount: next.noisyRetryCount,
            maxExceeded: next.offerDemoChips,
          },
        });
      }

      // 4. Check result & Fix applied
      if (
        (prev.status === 'fixing' ||
          prev.status === 'confirming' ||
          prev.status === 'awaiting_reply') &&
        next.status === 'sending'
      ) {
        if (
          current &&
          current.checksSpoken > 0 &&
          current.checkResultLoggedForAttempt < current.checksSpoken
        ) {
          current.checkResultLoggedForAttempt = current.checksSpoken;
          emitted.push({
            type: 'check_result',
            sessionId: current.sessionId,
            ...(slipId ? { slipId } : {}),
            data: {
              outcome: 'pass',
              passed: true,
              firstTry: current.checksSpoken === 1 && !current.hadFix,
              attempt: current.checksSpoken,
            },
          });
        }
      } else if (
        prev.status === 'fixing' &&
        (next.status === 'confirming' || next.status === 'asking')
      ) {
        const isRepeat =
          next.ttsSpeakId === 's01-repeat' || next.ttsSpeakId === 'repeat-spoken';
        const isUnknown = next.lastIntent?.intent === 'unknown';
        if (!isRepeat && !isUnknown) {
          if (
            current &&
            current.checksSpoken > 0 &&
            current.checkResultLoggedForAttempt < current.checksSpoken
          ) {
            current.checkResultLoggedForAttempt = current.checksSpoken;
            current.hadFix = true;
            emitted.push({
              type: 'check_result',
              sessionId: current.sessionId,
              ...(slipId ? { slipId } : {}),
              data: {
                outcome: 'fix',
                passed: false,
                firstTry: false,
                attempt: current.checksSpoken,
              },
            });
          }
          emitted.push({
            type: 'fix_applied',
            sessionId: current?.sessionId,
            ...(slipId ? { slipId } : {}),
            data: {
              intent: next.lastIntent?.intent ?? 'fix',
              source: current?.lastInputSource ?? 'voice',
            },
          });
          if (current) {
            current.lastInputSource = 'voice';
          }
        }
      } else if (
        (prev.status === 'confirming' ||
          prev.status === 'awaiting_reply' ||
          prev.status === 'fixing') &&
        next.status === 'idle'
      ) {
        if (
          current &&
          current.checksSpoken > 0 &&
          current.checkResultLoggedForAttempt < current.checksSpoken
        ) {
          current.checkResultLoggedForAttempt = current.checksSpoken;
          emitted.push({
            type: 'check_result',
            sessionId: current.sessionId,
            ...(slipId ? { slipId } : {}),
            data: {
              outcome: 'cancel',
              passed: false,
              firstTry: false,
              attempt: current.checksSpoken,
            },
          });
        }
      }

      // 5. Question asked
      if (
        next.status === 'asking' &&
        next.question &&
        !next.ttsSpeakId?.startsWith('reask-') &&
        (prev.status !== 'asking' || prev.question?.id !== next.question.id)
      ) {
        if (current) {
          current.hadQuestion = true;
        }
        emitted.push({
          type: 'question_asked',
          sessionId: current?.sessionId,
          ...(slipId ? { slipId } : {}),
          data: {
            questionType: next.question.type,
            hasChips: next.question.chips.length > 0,
            chipCount: next.question.chips.length,
          },
        });
      }

      // 6. Check spoken (require non-null ttsSpeakId so TTS_ENDED clearing ttsSpeakId never re-fires)
      if (
        next.status === 'confirming' &&
        next.ttsSpeakId !== null &&
        (prev.status !== 'confirming' || prev.ttsSpeakId !== next.ttsSpeakId)
      ) {
        const speakId = next.ttsSpeakId;
        const isRepeatSpeak =
          speakId === 'repeat-spoken' || speakId === 's01-repeat';
        if (current && !isRepeatSpeak) {
          current.checksSpoken += 1;
        }
        const isFirstTry = current
          ? !isRepeatSpeak && current.checksSpoken === 1
          : !isRepeatSpeak;
        const endToCheckMs =
          !isRepeatSpeak &&
          current &&
          current.checksSpoken === 1 &&
          !current.hadQuestion &&
          current.captureEndedAt !== null
            ? Math.max(0, nowMs - current.captureEndedAt)
            : undefined;
        emitted.push({
          type: 'check_spoken',
          sessionId: current?.sessionId,
          ...(slipId ? { slipId } : {}),
          data: {
            speakId,
            isFirstTry,
            ...(endToCheckMs !== undefined ? { endToCheckMs } : {}),
            total: next.slip?.total ?? null,
          },
        });
      }

      return emitted;
    },
  };
}
