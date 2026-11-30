'use client';

import { buildSpokenCheck } from '@/lib/core/stage4-build';
import { nowIST } from '@/lib/core/dates';
import {
  DEFAULT_APP_SETTINGS,
  getBrowserLocalStore,
  type AppSettings,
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
import {
  createInitialSessionState,
  createVoiceSessionDriver,
} from '@/lib/voice/session-machine';
import { createTtsController } from '@/lib/voice/tts';
import type {
  DemoCaseEntry,
  SessionContext,
  TtsController,
} from '@/lib/voice/types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface VoiceSessionViewModel {
  session: SessionContext;
  settings: AppSettings;
  slips: SavedSlipRecord[];
  reminders: ReminderRecord[];
  dueReminders: ReminderRecord[];
  todayStats: TodayStats;
  pendingSummary: PendingSummary;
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
  selectChip: (text: string) => void;
  triggerDemoCase: (entry: DemoCaseEntry) => void;
  switchInputMode: (mode: 'webspeech' | 'flowfield') => void;
  cancelFlowPending: () => void;
  submitFlowNow: () => void;
  openWhatsAppFallback: () => void;
  dismissWhatsAppFallback: () => void;
  readSavedSlip: (rec: SavedSlipRecord) => void;
  resetToIdle: () => void;
  refreshStore: () => void;
}

export function useVoiceSession(): VoiceSessionViewModel {
  const store = useMemo(() => getBrowserLocalStore(), []);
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

  const refreshStore = useCallback(() => {
    const nextSettings = store.getSettings();
    settingsRef.current = nextSettings;
    setSettings(nextSettings);
    setSlips(store.listSlips());
    setReminders(store.listReminders());
    setDueReminders(store.getDueReminders());
    setTodayStats(store.getTodayStats());
    setPendingSummary(store.getPendingSummary());
  }, [store]);

  useEffect(() => {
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

    const driver = createVoiceSessionDriver({
      initialState: {
        provider: initialSettings.inputMode,
        trade: initialSettings.defaultTrade,
        settings: initialSettings,
        isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
      },
      tts: dynamicTts,
      micLevel: micMonitor,
      processTranscript: (input, opts) =>
        runClientPipeline(input, {
          mode: opts?.mode,
          settings: opts?.settings ?? settingsRef.current,
        }),
      applyReply: (pipelineState, utterance, opts) =>
        runClientVoiceAction(pipelineState, utterance, {
          slipNo: store.peekNextSlipNo(),
          preParsedIntent: opts?.preParsedIntent,
          settings: opts?.settings ?? settingsRef.current,
        }),
      saveDraftBeforeNetwork: (payload) => {
        store.saveDraft({
          transcript: payload.transcript,
          provider: payload.provider,
          audioBlobId: payload.audioBlobId,
          offline: false,
        });
      },
      saveOfflineDraft: (payload) => {
        store.saveDraft({
          transcript: payload.transcript,
          provider: payload.provider,
          audioBlobId: payload.audioBlobId,
          offline: true,
        });
      },
      saveSentJob: (payload) => {
        const currentDriverState = driver.getState();
        const assignedSlipNo = store.allocateNextSlipNo();
        const savedSlip = {
          ...payload.slip,
          slipNo: payload.slip.slipNo || assignedSlipNo,
          status: 'sent' as const,
        };
        store.saveSentSlip({
          slip: savedSlip,
          built: currentDriverState.built,
          reminder: payload.reminder,
        });
        refreshStore();
        const nextCfg = store.getSettings();
        driver.dispatch({ type: 'SET_SETTINGS', settings: nextCfg });
      },
    });

    driverRef.current = driver;
    const unsub = driver.subscribe((next) => {
      setSession(next);
    });

    if (pendingTextareaRef.current) {
      textareaDetachRef.current?.();
      textareaDetachRef.current = driver
        .getFlowAdapter()
        .attachTextarea(pendingTextareaRef.current);
    }

    const initTimer = setTimeout(() => {
      refreshStore();
      setSession(driver.getState());
    }, 0);

    const syncSettingsFromStorage = () => {
      const fresh = store.getSettings();
      settingsRef.current = fresh;
      setSettings(fresh);
      driver.dispatch({ type: 'SET_SETTINGS', settings: fresh });
      driver.dispatch({ type: 'SET_TRADE', trade: fresh.defaultTrade });
      driver.dispatch({ type: 'SET_PROVIDER', provider: fresh.inputMode });
    };

    const handleOnline = () => {
      driver.dispatch({ type: 'SET_ONLINE', online: true });
      void warmUpPipeline();
    };
    const handleOffline = () => {
      driver.dispatch({ type: 'SET_ONLINE', online: false });
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnline);
      window.addEventListener('offline', handleOffline);
      window.addEventListener('focus', syncSettingsFromStorage);
      if (navigator.onLine) {
        void warmUpPipeline();
      }
    }

    return () => {
      clearTimeout(initTimer);
      unsub();
      textareaDetachRef.current?.();
      textareaDetachRef.current = null;
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnline);
        window.removeEventListener('offline', handleOffline);
        window.removeEventListener('focus', syncSettingsFromStorage);
      }
      ttsReadbackRef.current?.dispose();
      driver.dispose();
      if (driverRef.current === driver) {
        driverRef.current = null;
      }
    };
  }, [refreshStore, store]);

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

  const startMicHoldOrTap = useCallback(() => {
    const driver = driverRef.current;
    if (!driver) return;
    pointerDownAtRef.current = Date.now();
    suppressNextClickRef.current = false;
    const current = driver.getState();
    if (!current.micActive) {
      holdStartedRef.current = true;
      suppressNextClickRef.current = true;
      driver.dispatch({
        type: 'MIC_PRESSED',
        provider:
          settingsRef.current.inputMode === 'flowfield'
            ? 'flowfield'
            : 'webspeech',
      });
    } else {
      holdStartedRef.current = false;
    }
  }, []);

  const releaseMicHold = useCallback(() => {
    const driver = driverRef.current;
    if (!driver) return;
    const heldMs = Date.now() - pointerDownAtRef.current;
    if (holdStartedRef.current && heldMs >= 350) {
      driver.dispatch({ type: 'MIC_RELEASED' });
      suppressNextClickRef.current = true;
    }
    holdStartedRef.current = false;
  }, []);

  const cancelMicHold = useCallback(() => {
    const driver = driverRef.current;
    const heldMs = Date.now() - pointerDownAtRef.current;
    if (driver && holdStartedRef.current && heldMs >= 350) {
      driver.dispatch({ type: 'MIC_RELEASED' });
    }
    holdStartedRef.current = false;
    suppressNextClickRef.current = false;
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
      provider:
        settingsRef.current.inputMode === 'flowfield' ? 'flowfield' : 'webspeech',
    });
  }, []);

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
    driverRef.current?.dispatch({ type: 'CONFIRM_TAPPED' });
  }, []);

  const startFix = useCallback(() => {
    driverRef.current?.dispatch({ type: 'FIX_TAPPED' });
  }, []);

  const cancelSession = useCallback(() => {
    driverRef.current?.dispatch({ type: 'CANCEL_TAPPED' });
  }, []);

  const repeatSpoken = useCallback(() => {
    driverRef.current?.dispatch({ type: 'REPEAT_TAPPED' });
  }, []);

  const selectChip = useCallback((text: string) => {
    driverRef.current?.dispatch({ type: 'CHIP_SELECTED', text });
  }, []);

  const triggerDemoCase = useCallback((entry: DemoCaseEntry) => {
    const driver = driverRef.current;
    if (!driver) return;
    driver.dispatch({ type: 'SET_TRADE', trade: entry.trade });
    driver.getDemoAdapter().triggerCase(entry.id);
  }, []);

  const switchInputMode = useCallback(
    (mode: 'webspeech' | 'flowfield') => {
      const updated = store.saveSettings({
        ...settingsRef.current,
        inputMode: mode,
      });
      settingsRef.current = updated;
      setSettings(updated);
      driverRef.current?.dispatch({ type: 'SET_SETTINGS', settings: updated });
      driverRef.current?.dispatch({ type: 'SET_PROVIDER', provider: mode });
    },
    [store],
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
    if (url && typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener,noreferrer');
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

  const resetToIdle = useCallback(() => {
    driverRef.current?.dispatch({ type: 'RESET' });
  }, []);

  return {
    session,
    settings,
    slips,
    reminders,
    dueReminders,
    todayStats,
    pendingSummary,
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
    selectChip,
    triggerDemoCase,
    switchInputMode,
    cancelFlowPending,
    submitFlowNow,
    openWhatsAppFallback,
    dismissWhatsAppFallback,
    readSavedSlip,
    resetToIdle,
    refreshStore,
  };
}
