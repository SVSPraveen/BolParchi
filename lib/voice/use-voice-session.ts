'use client';

import { nowIST } from '@/lib/core/dates';
import { getTradeLabel } from '@/lib/core/glossary';
import {
  buildDailyBriefingSpoken,
  findCustomerKhataMatch,
  type CustomerKhataMatch,
} from '@/lib/core/khata';
import { buildSpokenCheck } from '@/lib/core/stage4-build';
import { detectTradeFromTranscript } from '@/lib/core/trade-detect';
import type { PipelineInput } from '@/lib/core/types';
import { enqueueOutboxItem } from '@/lib/db/outbox';
import {
  allocateNextSlipNoInDb,
  createJobId,
  deleteTransientDraftIfUnqueuedInDb,
  dismissReminderInDb,
  getBrowserDb,
  getDueRemindersFromDb,
  getPendingSummaryFromDb,
  getSettingsFromDb,
  getTodayStatsFromDb,
  listJobsAsSlipsFromDb,
  listRemindersFromDb,
  markReminderSettledInDb,
  migrateLocalStoreToDbIfEmpty,
  peekNextSlipNoInDb,
  saveAudioRecordToDb,
  saveDraftBeforeNetworkToDb,
  saveSentJobToDb,
  saveSettingsInDb,
} from '@/lib/db/schema';
import { formatSlipReadyToast, syncOutbox } from '@/lib/db/sync';
import { STRINGS } from '@/lib/i18n/strings';
import {
  createSessionTelemetryTracker,
  logMetricEvent,
  summarizeTraceStages,
  type SessionTelemetryTracker,
} from '@/lib/metrics/events';
import {
  DEFAULT_APP_SETTINGS,
  getBrowserLocalStore,
  normalizeSttLang,
  type AppSettings,
  type InputMode,
  type PendingSummary,
  type ReminderRecord,
  type SavedSlipRecord,
  type TodayStats,
} from '@/lib/store/local-store';
import {
  runClientPipeline,
  runClientVoiceAction,
  warmUpPipeline,
} from '@/lib/voice/client-pipeline';
import { createMicLevelMonitor } from '@/lib/voice/mic-level';
import { openWhatsAppUrl } from '@/lib/voice/device';
import {
  createInitialSessionState,
  createVoiceSessionDriver,
} from '@/lib/voice/session-machine';
import { createRecordedSttAdapter } from '@/lib/voice/stt-recorded';
import { transcribeAudioViaApi } from '@/lib/voice/transcribe-client';
import { createTtsController } from '@/lib/voice/tts';
import type {
  DemoCaseEntry,
  SessionContext,
  SttLang,
  SttProviderId,
  TtsController,
} from '@/lib/voice/types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface VoiceSessionViewModel {
  session: SessionContext;
  activeJobId: string | null;
  settings: AppSettings;
  slips: SavedSlipRecord[];
  reminders: ReminderRecord[];
  dueReminders: ReminderRecord[];
  todayStats: TodayStats;
  pendingSummary: PendingSummary;
  khataMatch: CustomerKhataMatch | null;
  autoTradeNotice: string | null;
  syncToast: string | null;
  dismissSyncToast: () => void;
  listeningSeconds: number;
  activeProcessingStage: 1 | 2 | 3 | 4;
  attachFlowTextarea: (el: HTMLTextAreaElement | null) => () => void;
  startMicHoldOrTap: () => void;
  releaseMicHold: () => void;
  cancelMicHold: () => void;
  toggleMicTap: () => void;
  finishListening: () => void;
  confirmSlip: () => void;
  startFix: () => void;
  cancelSession: () => void;
  repeatSpoken: () => void;
  speakDailyBriefing: () => void;
  selectChip: (text: string) => void;
  triggerDemoCase: (entry: DemoCaseEntry) => void;
  switchInputMode: (mode: InputMode) => void;
  switchLang: (lang: SttLang) => void;
  cancelFlowPending: () => void;
  submitFlowNow: () => void;
  openWhatsAppFallback: () => void;
  dismissWhatsAppFallback: () => void;
  readSavedSlip: (rec: SavedSlipRecord) => void;
  markReminderPaid: (slipId: string) => Promise<void>;
  dismissReminder: (slipId: string) => Promise<void>;
  recordKeyboardEdit: () => void;
  resetToIdle: () => void;
  refreshStore: () => void;
}

function createOfflinePipelineError(): Error {
  const err = new Error('Device is offline');
  err.name = 'OfflinePipelineError';
  return err;
}

export function useVoiceSession(): VoiceSessionViewModel {
  const store = useMemo(() => getBrowserLocalStore(), []);
  const db = useMemo(() => getBrowserDb(), []);

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const settingsRef = useRef<AppSettings>(DEFAULT_APP_SETTINGS);

  const [slips, setSlips] = useState<SavedSlipRecord[]>([]);
  const [reminders, setReminders] = useState<ReminderRecord[]>([]);
  const [dueReminders, setDueReminders] = useState<ReminderRecord[]>([]);
  const [todayStats, setTodayStats] = useState<TodayStats>({
    totalAmount: 0,
    slipCount: 0,
  });
  const [pendingSummary, setPendingSummary] = useState<PendingSummary>({
    totalPending: 0,
    customerCount: 0,
  });
  const [syncToast, setSyncToast] = useState<string | null>(null);
  const [autoTradeNotice, setAutoTradeNotice] = useState<string | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);

  const [session, setSession] = useState<SessionContext>(() =>
    createInitialSessionState({
      provider: DEFAULT_APP_SETTINGS.inputMode,
      trade: DEFAULT_APP_SETTINGS.defaultTrade,
      settings: DEFAULT_APP_SETTINGS,
      isOnline: true,
    }),
  );
  const [listeningSeconds, setListeningSeconds] = useState(0);
  const [activeProcessingStage, setActiveProcessingStage] = useState<
    1 | 2 | 3 | 4
  >(1);

  const driverRef = useRef<ReturnType<typeof createVoiceSessionDriver> | null>(
    null,
  );
  const ttsReadbackRef = useRef<TtsController | null>(null);
  const pendingTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaDetachRef = useRef<(() => void) | null>(null);
  const holdStartedRef = useRef(false);
  const pointerDownAtRef = useRef(0);
  const suppressNextClickRef = useRef(false);
  const activeJobIdRef = useRef<string | null>(null);
  const telemetryTrackerRef = useRef<SessionTelemetryTracker | null>(null);
  const draftSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const syncToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showTimedSyncToast = useCallback((message: string | null, ms = 6000) => {
    if (syncToastTimerRef.current) {
      clearTimeout(syncToastTimerRef.current);
      syncToastTimerRef.current = null;
    }
    setSyncToast(message);
    if (message && ms > 0) {
      syncToastTimerRef.current = setTimeout(() => {
        syncToastTimerRef.current = null;
        setSyncToast(null);
      }, ms);
    }
  }, []);

  const dismissSyncToast = useCallback(() => {
    showTimedSyncToast(null, 0);
  }, [showTimedSyncToast]);

  const refreshStore = useCallback(async () => {
    const now = nowIST();
    const fallbackSettings = store.getSettings();
    const [nextSettings, nextSlips, nextReminders, nextDue, nextToday, nextPending] =
      await Promise.all([
        getSettingsFromDb(db, fallbackSettings),
        listJobsAsSlipsFromDb(db),
        listRemindersFromDb(db),
        getDueRemindersFromDb(db, now),
        getTodayStatsFromDb(db, now),
        getPendingSummaryFromDb(db),
      ]);

    settingsRef.current = nextSettings;
    setSettings(nextSettings);
    setSlips(nextSlips);
    setReminders(nextReminders);
    setDueReminders(nextDue);
    setTodayStats(nextToday);
    setPendingSummary(nextPending);
  }, [db, store]);

  const runOutboxSync = useCallback(async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return;
    }
    const res = await syncOutbox({
      db,
      isOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
      processTranscript: (input, opts) =>
        runClientPipeline(input, {
          now: opts?.now,
          settings: opts?.settings ?? settingsRef.current,
        }),
    });

    if (res.processed > 0 || res.synced.length > 0) {
      await refreshStore();
    }
    const toastText = formatSlipReadyToast(res.synced);
    if (toastText) {
      showTimedSyncToast(toastText, 7000);
    }
  }, [db, refreshStore, showTimedSyncToast]);

  useEffect(() => {
    let mounted = true;
    const initialSettings = store.getSettings();
    settingsRef.current = initialSettings;

    const baseTts = createTtsController({
      defaultRate: initialSettings.voiceSpeed,
    });
    const dynamicTts: TtsController = {
      isSupported: () => baseTts.isSupported(),
      isSpeaking: () => baseTts.isSpeaking(),
      getVoices: () => baseTts.getVoices(),
      speak: (id, text, opts) =>
        baseTts.speak(id, text, {
          rate: settingsRef.current.voiceSpeed,
          ...opts,
        }),
      speakLines: (id, spoken, opts) =>
        baseTts.speakLines(id, spoken, {
          rate: settingsRef.current.voiceSpeed,
          ...opts,
        }),
      cancel: () => baseTts.cancel(),
      onEnd: (cb) => baseTts.onEnd(cb),
      dispose: () => baseTts.dispose(),
    };

    const micMonitor = createMicLevelMonitor();
    const recordedAdapter = createRecordedSttAdapter({
      saveAudioBlob: async (blob, mimeType) => {
        const saved = await saveAudioRecordToDb(db, { blob, mimeType });
        return saved.id;
      },
      transcribeAudio: (blob, mimeType, lang) =>
        transcribeAudioViaApi(blob, mimeType, lang, {
          trade: settingsRef.current.defaultTrade,
        }),
    });

    const telemetry = createSessionTelemetryTracker(createJobId);
    telemetryTrackerRef.current = telemetry;

    const driver = createVoiceSessionDriver({
      initialState: {
        provider: initialSettings.inputMode,
        lang: initialSettings.preferredLang,
        trade: initialSettings.defaultTrade,
        settings: initialSettings,
        isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
      },
      adapters: {
        recorded: recordedAdapter,
      },
      tts: dynamicTts,
      micLevel: micMonitor,
      processTranscript: async (input: PipelineInput, opts) => {
        await draftSaveChainRef.current.catch(() => undefined);
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          driver.dispatch({ type: 'SET_ONLINE', online: false });
          throw createOfflinePipelineError();
        }
        const effectiveTrade =
          input.provider !== 'demo'
            ? detectTradeFromTranscript(input.transcript, input.trade ?? settingsRef.current.defaultTrade)
            : { trade: input.trade ?? settingsRef.current.defaultTrade, switched: false, matchedAliases: [] };
        if (effectiveTrade.switched) {
          driver.dispatch({ type: 'SET_TRADE', trade: effectiveTrade.trade });
          setAutoTradeNotice(
            STRINGS.home.autoTradeNotice.replace(
              '{trade}',
              getTradeLabel(effectiveTrade.trade),
            ),
          );
        } else {
          setAutoTradeNotice(null);
        }
        const enrichedInput: PipelineInput = {
          ...input,
          trade: effectiveTrade.trade,
        };
        const res = await runClientPipeline(enrichedInput, {
          mode: opts?.mode,
          settings: opts?.settings ?? settingsRef.current,
          fetchImpl: async (reqInfo, reqInit) => {
            try {
              return await fetch(reqInfo, reqInit);
            } catch (err) {
              if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                driver.dispatch({ type: 'SET_ONLINE', online: false });
                throw createOfflinePipelineError();
              }
              throw err;
            }
          },
        }).catch((err) => {
          if (err instanceof Error && err.name === 'OfflinePipelineError') {
            throw err;
          }
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            throw createOfflinePipelineError();
          }
          throw err;
        });

        void logMetricEvent(db, {
          type: 'stage_done',
          sessionId: telemetry.getSnapshot()?.sessionId,
          slipId: activeJobIdRef.current ?? undefined,
          data: {
            totalMs: res.totalMs,
            exit: res.exit,
            usedFallback: res.usedFallback,
            engine: res.engine,
            stages: summarizeTraceStages(res.trace),
            source: 'live',
          },
        });

        return res;
      },
      applyReply: async (pipelineState, utterance, opts) => {
        const nextSlipNo = await peekNextSlipNoInDb(db);
        return runClientVoiceAction(pipelineState, utterance, {
          slipNo: nextSlipNo,
          preParsedIntent: opts?.preParsedIntent,
          settings: opts?.settings ?? settingsRef.current,
        });
      },
      saveDraftBeforeNetwork: (payload) => {
        const jobId = activeJobIdRef.current ?? createJobId('job');
        activeJobIdRef.current = jobId;
        setActiveJobId(jobId);
        const current = driver.getState();

        store.saveDraft({
          transcript: payload.transcript,
          provider: payload.provider,
          audioBlobId: payload.audioBlobId,
          offline: false,
        });

        const work = saveDraftBeforeNetworkToDb(db, {
          jobId,
          sessionId: telemetry.getSnapshot()?.sessionId,
          transcript: payload.transcript,
          provider: payload.provider,
          lang: current.lang,
          trade: current.trade,
          confidence: current.capturedConfidence,
          audioBlobId: payload.audioBlobId,
          audioBlob: payload.audioBlob,
          mimeType: payload.mimeType,
        }).then(() => undefined);

        draftSaveChainRef.current = draftSaveChainRef.current
          .catch(() => undefined)
          .then(() => work);
        return draftSaveChainRef.current;
      },
      saveOfflineDraft: (payload) => {
        const current = driver.getState();
        const hadActiveJob = activeJobIdRef.current !== null;
        const jobId = activeJobIdRef.current ?? createJobId('job');
        activeJobIdRef.current = jobId;
        const currentSessionId = telemetry.getSnapshot()?.sessionId;

        if (!hadActiveJob) {
          store.saveDraft({
            transcript: payload.transcript,
            provider: payload.provider,
            audioBlobId: payload.audioBlobId,
            offline: true,
          });
        }

        const work = (async () => {
          await draftSaveChainRef.current.catch(() => undefined);
          const existingJob = await db.jobs.get(jobId);
          const ensured = existingJob
            ? { jobId: existingJob.id, audioId: existingJob.audioId ?? payload.audioBlobId }
            : await saveDraftBeforeNetworkToDb(db, {
                jobId,
                sessionId: currentSessionId,
                transcript: payload.transcript,
                provider: payload.provider,
                lang: current.lang,
                trade: current.trade,
                confidence: current.capturedConfidence,
                audioBlobId: payload.audioBlobId,
                audioBlob: payload.audioBlob,
                mimeType: payload.mimeType,
              });
          await enqueueOutboxItem(db, {
            jobId: ensured.jobId,
            op: 'process',
            sessionId: currentSessionId,
            payload: {
              transcript: payload.transcript,
              provider: payload.provider,
              ...(current.capturedConfidence !== undefined
                ? { confidence: current.capturedConfidence }
                : {}),
              lang: current.lang,
              trade: current.trade,
              ...(ensured.audioId ? { audioId: ensured.audioId } : {}),
              settings: settingsRef.current,
            },
          });
          if (mounted) {
            await refreshStore();
          }
        })();

        draftSaveChainRef.current = work.catch(() => undefined);
        return draftSaveChainRef.current;
      },
      saveSentJob: (payload) => {
        const currentDriverState = driver.getState();
        const jobId = activeJobIdRef.current ?? payload.slip.id;
        activeJobIdRef.current = null;
        setActiveJobId(null);
        const telemetrySnapshot = telemetry.getSnapshot();
        const durationMs = telemetrySnapshot
          ? Math.max(0, Date.now() - telemetrySnapshot.captureStartedAt)
          : undefined;

        const work = (async () => {
          await draftSaveChainRef.current.catch(() => undefined);
          const dbSlipNo = await allocateNextSlipNoInDb(db);
          store.allocateNextSlipNo();
          const hasRealSlipNo = Boolean(
            payload.slip.slipNo &&
              payload.slip.slipNo !== STRINGS.whatsapp.draftSlipNo,
          );
          const finalSlipNo = hasRealSlipNo ? payload.slip.slipNo! : dbSlipNo;
          const savedSlip = {
            ...payload.slip,
            id: jobId,
            slipNo: finalSlipNo,
            status: 'sent' as const,
            sync: 'synced' as const,
          };
          const savedReminder = payload.reminder
            ? { ...payload.reminder, slipId: jobId }
            : undefined;

          store.saveSentSlip({
            slip: savedSlip,
            built: currentDriverState.built,
            reminder: savedReminder,
          });

          await saveSentJobToDb(db, {
            jobId,
            slip: savedSlip,
            built: currentDriverState.built,
            reminder: savedReminder,
            sessionId: telemetrySnapshot?.sessionId,
            durationMs,
            keyboardEdits: telemetrySnapshot?.keyboardEdits ?? 0,
          });

          if (!mounted) return;
          await refreshStore();
          const nextCfg = await getSettingsFromDb(db, store.getSettings());
          if (!mounted) return;
          driver.dispatch({ type: 'SET_SETTINGS', settings: nextCfg });
        })();

        return work;
      },
    });

    driverRef.current = driver;
    let prevSession = driver.getState();
    const unsub = driver.subscribe((next) => {
      const prev = prevSession;
      prevSession = next;
      const cleanupTransientDraft = (jobId: string | null) => {
        if (!jobId) return;
        void draftSaveChainRef.current
          .catch(() => undefined)
          .then(() => deleteTransientDraftIfUnqueuedInDb(db, jobId))
          .then((deleted) => {
            if (deleted && mounted) {
              void refreshStore();
            }
          });
      };

      const isFreshListeningStart =
        prev.status !== 'listening' &&
        next.status === 'listening' &&
        prev.status !== 'noisy_retry';
      const isDirectProcessingStart =
        prev.status !== 'listening' &&
        prev.status !== 'processing' &&
        next.status === 'processing';
      if (isFreshListeningStart || isDirectProcessingStart) {
        const supersededJobId =
          prev.status !== 'sent' && prev.status !== 'offline_saved'
            ? activeJobIdRef.current
            : null;
        const nextJobId = createJobId('job');
        activeJobIdRef.current = nextJobId;
        setActiveJobId(nextJobId);
        cleanupTransientDraft(supersededJobId);
      }
      const emitted = telemetry.onTransition(
        prev,
        next,
        Date.now(),
        activeJobIdRef.current ?? undefined,
      );
      if (next.status === 'idle' && prev.status !== 'idle') {
        const finishedJobId = activeJobIdRef.current;
        activeJobIdRef.current = null;
        setActiveJobId(null);
        if (prev.status !== 'sent' && prev.status !== 'offline_saved') {
          cleanupTransientDraft(finishedJobId);
        }
      }
      for (const ev of emitted) {
        void logMetricEvent(db, ev);
      }
      setSession(next);
    });

    if (pendingTextareaRef.current) {
      textareaDetachRef.current?.();
      textareaDetachRef.current = driver
        .getFlowAdapter()
        .attachTextarea(pendingTextareaRef.current);
    }

    const syncSettingsAndData = async () => {
      await migrateLocalStoreToDbIfEmpty(db, store);
      const fresh = await getSettingsFromDb(db, store.getSettings());
      if (!mounted) return;
      settingsRef.current = fresh;
      setSettings(fresh);
      driver.dispatch({ type: 'SET_SETTINGS', settings: fresh });
      if (driver.getState().status === 'idle') {
        driver.dispatch({ type: 'SET_TRADE', trade: fresh.defaultTrade });
        driver.dispatch({ type: 'SET_PROVIDER', provider: fresh.inputMode });
        driver.dispatch({ type: 'SET_LANG', lang: fresh.preferredLang });
      }
      await refreshStore();
    };

    const initTimer = setTimeout(() => {
      void (async () => {
        await syncSettingsAndData();
        if (!mounted) return;
        setSession(driver.getState());
        if (typeof navigator === 'undefined' || navigator.onLine) {
          void warmUpPipeline();
          await runOutboxSync();
        }
      })();
    }, 0);

    const handleOnline = () => {
      driver.dispatch({ type: 'SET_ONLINE', online: true });
      void warmUpPipeline();
      void runOutboxSync();
    };
    const handleOffline = () => {
      driver.dispatch({ type: 'SET_ONLINE', online: false });
    };
    const handleForeground = () => {
      const onlineNow = typeof navigator === 'undefined' ? true : navigator.onLine;
      driver.dispatch({ type: 'SET_ONLINE', online: onlineNow });
      void (async () => {
        await syncSettingsAndData();
        if (onlineNow) {
          await runOutboxSync();
        }
      })();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        handleForeground();
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnline);
      window.addEventListener('offline', handleOffline);
      window.addEventListener('focus', handleForeground);
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      mounted = false;
      clearTimeout(initTimer);
      if (syncToastTimerRef.current) {
        clearTimeout(syncToastTimerRef.current);
        syncToastTimerRef.current = null;
      }
      unsub();
      textareaDetachRef.current?.();
      textareaDetachRef.current = null;
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnline);
        window.removeEventListener('offline', handleOffline);
        window.removeEventListener('focus', handleForeground);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      ttsReadbackRef.current?.dispose();
      driver.dispose();
      if (driverRef.current === driver) {
        driverRef.current = null;
      }
    };
  }, [db, refreshStore, runOutboxSync, store]);

  useEffect(() => {
    if (session.status !== 'listening' || !session.micActive) {
      return;
    }
    let secs = 0;
    const resetTimer = setTimeout(() => setListeningSeconds(0), 0);
    const id = setInterval(() => {
      secs += 1;
      setListeningSeconds(secs);
    }, 1000);
    return () => {
      clearTimeout(resetTimer);
      clearInterval(id);
    };
  }, [session.status, session.micActive]);

  useEffect(() => {
    if (session.status !== 'processing' && session.status !== 'fixing') {
      return;
    }
    let stage: 1 | 2 | 3 | 4 = 1;
    const resetTimer = setTimeout(() => setActiveProcessingStage(1), 0);
    const id = setInterval(() => {
      stage = stage < 4 ? ((stage + 1) as 1 | 2 | 3 | 4) : 4;
      setActiveProcessingStage(stage);
    }, 450);
    return () => {
      clearTimeout(resetTimer);
      clearInterval(id);
    };
  }, [session.status]);

  const attachFlowTextarea = useCallback((el: HTMLTextAreaElement | null) => {
    pendingTextareaRef.current = el;
    textareaDetachRef.current?.();
    textareaDetachRef.current = null;
    const driver = driverRef.current;
    if (driver && el) {
      const detach = driver.getFlowAdapter().attachTextarea(el);
      textareaDetachRef.current = detach;
      return () => {
        detach();
        if (textareaDetachRef.current === detach) {
          textareaDetachRef.current = null;
        }
        if (pendingTextareaRef.current === el) {
          pendingTextareaRef.current = null;
        }
      };
    }
    return () => {
      if (pendingTextareaRef.current === el) {
        pendingTextareaRef.current = null;
      }
    };
  }, []);

  const resolveActiveMicProvider = useCallback(
    (): SttProviderId => settingsRef.current.inputMode,
    [],
  );

  const startMicHoldOrTap = useCallback(() => {
    const driver = driverRef.current;
    if (!driver) return;
    telemetryTrackerRef.current?.setInputSource('voice');
    pointerDownAtRef.current = Date.now();
    const current = driver.getState();
    if (!current.micActive) {
      holdStartedRef.current = true;
      suppressNextClickRef.current = true;
      driver.dispatch({
        type: 'MIC_PRESSED',
        provider: resolveActiveMicProvider(),
        lang: settingsRef.current.preferredLang,
      });
    } else {
      holdStartedRef.current = false;
      suppressNextClickRef.current = false;
    }
  }, [resolveActiveMicProvider]);

  const releaseMicHold = useCallback(() => {
    const driver = driverRef.current;
    if (!driver) return;
    const heldMs = Date.now() - pointerDownAtRef.current;
    if (holdStartedRef.current && heldMs >= 750 && driver.getState().micActive) {
      driver.dispatch({ type: 'MIC_RELEASED' });
      suppressNextClickRef.current = true;
    }
    holdStartedRef.current = false;
  }, []);

  const cancelMicHold = useCallback(() => {
    const driver = driverRef.current;
    const heldMs = Date.now() - pointerDownAtRef.current;
    if (
      driver &&
      holdStartedRef.current &&
      heldMs >= 750 &&
      driver.getState().micActive
    ) {
      driver.dispatch({ type: 'MIC_RELEASED' });
    }
    holdStartedRef.current = false;
    // Keep suppressNextClickRef intact so any delayed synthetic click on pointerDown-started tap won't double-toggle
  }, []);

  const toggleMicTap = useCallback(() => {
    const driver = driverRef.current;
    if (!driver) return;
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    driver.dispatch({
      type: 'MIC_PRESSED',
      provider: resolveActiveMicProvider(),
      lang: settingsRef.current.preferredLang,
    });
  }, [resolveActiveMicProvider]);

  const finishListening = useCallback(() => {
    const driver = driverRef.current;
    if (!driver) return;
    const current = driver.getState();
    if (current.provider === 'flowfield') {
      driver.getFlowAdapter().submitNow();
      return;
    }
    if (current.micActive) {
      driver.dispatch({ type: 'MIC_RELEASED' });
    } else {
      driver.dispatch({ type: 'CANCEL_TAPPED' });
    }
  }, []);

  const confirmSlip = useCallback(() => {
    const driver = driverRef.current;
    if (!driver) return;
    const currentSettings = driver.getState().settings;
    if (
      !currentSettings?.nextSlipNo ||
      currentSettings.nextSlipNo === STRINGS.whatsapp.draftSlipNo
    ) {
      const localCfg = store.getSettings();
      const merged = {
        ...settingsRef.current,
        nextSlipNo:
          settingsRef.current.nextSlipNo &&
          settingsRef.current.nextSlipNo !== STRINGS.whatsapp.draftSlipNo
            ? settingsRef.current.nextSlipNo
            : localCfg.nextSlipNo,
      };
      driver.dispatch({ type: 'SET_SETTINGS', settings: merged });
    }
    driver.dispatch({ type: 'CONFIRM_TAPPED' });
  }, [store]);

  const startFix = useCallback(() => {
    telemetryTrackerRef.current?.setInputSource('voice');
    driverRef.current?.dispatch({ type: 'FIX_TAPPED' });
  }, []);

  const cancelSession = useCallback(() => {
    driverRef.current?.dispatch({ type: 'CANCEL_TAPPED' });
  }, []);

  const repeatSpoken = useCallback(() => {
    driverRef.current?.dispatch({ type: 'REPEAT_TAPPED' });
  }, []);

  const selectChip = useCallback((text: string) => {
    telemetryTrackerRef.current?.setInputSource('chip');
    driverRef.current?.dispatch({ type: 'CHIP_SELECTED', text });
  }, []);

  const recordKeyboardEdit = useCallback(() => {
    const ev = telemetryTrackerRef.current?.recordKeyboardEdit(
      driverRef.current?.getState().status,
      activeJobIdRef.current ?? undefined,
    );
    if (ev) {
      void logMetricEvent(db, ev);
    }
  }, [db]);

  const triggerDemoCase = useCallback((entry: DemoCaseEntry) => {
    const driver = driverRef.current;
    if (!driver) return;
    telemetryTrackerRef.current?.clearPendingKeyboardEdit();
    driver.dispatch({ type: 'SET_TRADE', trade: entry.trade });
    driver.getDemoAdapter().triggerCase(entry.id);
  }, []);

  const switchInputMode = useCallback(
    (mode: InputMode) => {
      telemetryTrackerRef.current?.clearPendingKeyboardEdit();
      const updated = store.saveSettings({
        ...settingsRef.current,
        inputMode: mode,
      });
      settingsRef.current = updated;
      setSettings(updated);
      void saveSettingsInDb(db, updated);
      driverRef.current?.dispatch({ type: 'SET_SETTINGS', settings: updated });
      driverRef.current?.dispatch({ type: 'SET_PROVIDER', provider: mode });
    },
    [db, store],
  );

  const switchLang = useCallback(
    (lang: SttLang) => {
      const normalized = normalizeSttLang(lang);
      const updated = store.saveSettings({
        ...settingsRef.current,
        preferredLang: normalized,
      });
      settingsRef.current = updated;
      setSettings(updated);
      void saveSettingsInDb(db, updated);
      driverRef.current?.dispatch({ type: 'SET_SETTINGS', settings: updated });
      driverRef.current?.dispatch({ type: 'SET_LANG', lang: normalized });
    },
    [db, store],
  );

  const cancelFlowPending = useCallback(() => {
    driverRef.current?.dispatch({ type: 'FLOW_CANCEL' });
  }, []);

  const submitFlowNow = useCallback(() => {
    const driver = driverRef.current;
    if (!driver) return;
    const flow = driver.getFlowAdapter();
    if (!flow.submitNow()) {
      const txt = driver.getState().interimText.trim();
      if (txt) {
        driver.dispatch({ type: 'FLOW_SUBMIT_NOW', text: txt });
      }
    }
  }, []);

  const openWhatsAppFallback = useCallback(() => {
    const driver = driverRef.current;
    if (!driver) return;
    const url = driver.getState().whatsappFallback?.url;
    if (url) {
      openWhatsAppUrl(url);
    }
    driver.dispatch({ type: 'WHATSAPP_FALLBACK_OPENED' });
  }, []);

  const dismissWhatsAppFallback = useCallback(() => {
    driverRef.current?.dispatch({ type: 'WHATSAPP_FALLBACK_DISMISSED' });
  }, []);

  const readSavedSlip = useCallback((rec: SavedSlipRecord) => {
    if (!ttsReadbackRef.current) {
      ttsReadbackRef.current = createTtsController({
        defaultRate: settingsRef.current.voiceSpeed,
      });
    }
    const spoken = buildSpokenCheck(rec.slip, nowIST(), {
      ttsNumberWords: settingsRef.current.ttsNumberWords,
    });
    void ttsReadbackRef.current.speakLines(`read-${rec.id}`, spoken, {
      rate: settingsRef.current.voiceSpeed,
    });
  }, []);

  const speakDailyBriefing = useCallback(() => {
    if (!ttsReadbackRef.current) {
      ttsReadbackRef.current = createTtsController({
        defaultRate: settingsRef.current.voiceSpeed,
      });
    }
    const spoken = buildDailyBriefingSpoken(
      todayStats,
      pendingSummary,
      dueReminders,
    );
    void ttsReadbackRef.current.speakLines(`briefing-${Date.now()}`, spoken, {
      rate: settingsRef.current.voiceSpeed,
    });
  }, [dueReminders, pendingSummary, todayStats]);

  const khataMatch = useMemo(
    () =>
      findCustomerKhataMatch(
        slips,
        reminders,
        session.slip?.customer.name,
        session.slip?.id,
      ),
    [reminders, session.slip?.customer.name, session.slip?.id, slips],
  );

  const markReminderPaid = useCallback(
    async (slipId: string) => {
      const target = reminders.find((r) => r.slipId === slipId);
      await markReminderSettledInDb(db, slipId);
      await refreshStore();
      if (target) {
        showTimedSyncToast(
          STRINGS.home.duePaidToast.replace('{name}', target.customer),
          4000,
        );
      }
    },
    [db, refreshStore, reminders, showTimedSyncToast],
  );

  const dismissReminder = useCallback(
    async (slipId: string) => {
      await dismissReminderInDb(db, slipId);
      await refreshStore();
    },
    [db, refreshStore],
  );

  const resetToIdle = useCallback(() => {
    driverRef.current?.dispatch({ type: 'RESET' });
  }, []);

  return {
    session,
    activeJobId,
    settings,
    slips,
    reminders,
    dueReminders,
    todayStats,
    pendingSummary,
    khataMatch,
    autoTradeNotice,
    syncToast,
    dismissSyncToast,
    listeningSeconds: session.status === 'listening' ? listeningSeconds : 0,
    activeProcessingStage:
      session.status === 'processing' || session.status === 'fixing'
        ? activeProcessingStage
        : 1,
    attachFlowTextarea,
    startMicHoldOrTap,
    releaseMicHold,
    cancelMicHold,
    toggleMicTap,
    finishListening,
    confirmSlip,
    startFix,
    cancelSession,
    repeatSpoken,
    speakDailyBriefing,
    selectChip,
    triggerDemoCase,
    switchInputMode,
    switchLang,
    cancelFlowPending,
    submitFlowNow,
    openWhatsAppFallback,
    dismissWhatsAppFallback,
    readSavedSlip,
    markReminderPaid,
    dismissReminder,
    recordKeyboardEdit,
    resetToIdle,
    refreshStore: () => {
      void refreshStore();
    },
  };
}
