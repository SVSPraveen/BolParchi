import { nowIST } from '@/lib/core/dates';
import { parseIntent } from '@/lib/core/intents';
import {
  lockAndBuildConfirmedSlip,
  runPipeline,
  runVoiceAction,
} from '@/lib/core/pipeline';
import { DEFAULT_WORKER_SETTINGS } from '@/lib/core/stage4-build';
import { STRINGS } from '@/lib/i18n/strings';
import type {
  PipelineInput,
  PipelineResult,
  PipelineState,
  SpokenLines,
  Trade,
  VoiceActionResult,
  WorkerSettings,
} from '@/lib/core/types';
import {
  createWakeLockController,
  openWhatsAppUrl,
  triggerHaptic,
} from '@/lib/voice/device';
import { createDemoSttAdapter } from '@/lib/voice/stt-demo';
import { createFlowFieldSttAdapter } from '@/lib/voice/stt-flowfield';
import { createRecordedSttAdapter } from '@/lib/voice/stt-recorded';
import { createWebSpeechSttAdapter } from '@/lib/voice/stt-webspeech';
import { createTtsController } from '@/lib/voice/tts';
import type {
  DemoSttAdapter,
  FlowFieldAdapter,
  MicLevelMonitor,
  SessionContext,
  SessionEffect,
  SessionEvent,
  SessionTimerId,
  SessionTransition,
  SttAdapter,
  SttLang,
  SttProviderId,
  TtsController,
  WakeLockController,
} from '@/lib/voice/types';

export const SESSION_TIMINGS = {
  ttsMicGuardMs: 300,
  listeningMaxMs: 30_000,
  listeningSilenceMs: 1_500,
  processingTimeoutMs: 6_000,
  askingTimeoutMs: 8_000,
  awaitingReplyTimeoutMs: 6_000,
  flowSettleMs: 900,
  flowCountdownMs: 1_000,
  sentToastMs: 2_000,
} as const;

export const MAX_NOISY_RETRIES = 2;

export interface InitialSessionOptions {
  provider?: SttProviderId;
  lang?: SttLang;
  trade?: Trade;
  settings?: WorkerSettings;
  isOnline?: boolean;
}

export function createInitialSessionState(
  opts: InitialSessionOptions = {},
): SessionContext {
  return {
    status: 'idle',
    provider: opts.provider ?? 'webspeech',
    lang: opts.lang ?? 'hi-IN',
    trade: opts.trade ?? 'ac',
    ...(opts.settings ? { settings: opts.settings } : {}),
    isOnline: opts.isOnline ?? true,

    micActive: false,
    ttsActive: false,
    ttsSpeakId: null,
    interimText: '',
    finalTranscript: '',
    flowPendingSubmit: false,
    micLevel: 0,
    showMicZeroHint: false,
    autoMicBlocked: false,

    noisyRetryCount: 0,
    repromptCount: 0,
    offerDemoChips: false,
    noiseHint: null,
    errorMessage: null,

    trace: [],
    showTapChips: false,
    showBigButtons: false,
    whatsappFallback: null,
    toastMessage: null,
  };
}

function getS02Variant(retryCount: number): SpokenLines {
  if (retryCount % 2 === 0) {
    return {
      display: STRINGS.spoken.s02.altDisplay,
      tts: STRINGS.spoken.s02.altTts,
    };
  }
  return {
    display: STRINGS.spoken.s02.display,
    tts: STRINGS.spoken.s02.tts,
  };
}

function resolveReplyActionUtterance(
  state: SessionContext,
  text: string,
  audioBlobId?: string,
  audioBlob?: Blob,
  mimeType?: string,
): SessionTransition {
  const trimmed = text.trim();
  const baseEffects: SessionEffect[] = [
    { type: 'CANCEL_TIMER', timer: 'listening_max' },
    { type: 'CANCEL_TIMER', timer: 'listening_silence' },
    { type: 'CANCEL_TIMER', timer: 'flow_settle' },
    { type: 'CANCEL_TIMER', timer: 'flow_countdown' },
    { type: 'CANCEL_TIMER', timer: 'asking_timeout' },
    { type: 'CANCEL_TIMER', timer: 'awaiting_reply_timeout' },
    { type: 'HAPTIC', kind: 'stop' },
    { type: 'WAKE_LOCK_RELEASE' },
  ];

  // Initial slip capture in `listening`
  if (state.status === 'listening') {
    if (!trimmed && !audioBlobId && !audioBlob) {
      return {
        state: {
          ...state,
          status: 'idle',
          micActive: false,
          flowPendingSubmit: false,
          interimText: '',
          errorMessage: STRINGS.spoken.s12.display,
          spoken: STRINGS.spoken.s12,
          ttsActive: true,
          ttsSpeakId: 's12-empty',
        },
        effects: [
          ...baseEffects,
          { type: 'HAPTIC', kind: 'error' },
          { type: 'SPEAK_TTS', id: 's12-empty', spoken: STRINGS.spoken.s12 },
        ],
      };
    }

    const saveDraftEffect: SessionEffect = {
      type: 'SAVE_DRAFT_BEFORE_NETWORK',
      transcript: trimmed,
      provider: state.provider,
      ...(audioBlobId ? { audioBlobId } : {}),
      ...(audioBlob ? { audioBlob } : {}),
      ...(mimeType ? { mimeType } : {}),
    };

    if (!state.isOnline || !trimmed) {
      return {
        state: {
          ...state,
          status: 'offline_saved',
          micActive: false,
          flowPendingSubmit: false,
          interimText: '',
          lastReplyText: undefined,
          finalTranscript: trimmed,
          audioBlobId,
          spoken: STRINGS.spoken.s09,
          ttsActive: true,
          ttsSpeakId: 's09-offline',
          toastMessage: STRINGS.offline.pill,
          errorMessage: null,
        },
        effects: [
          ...baseEffects,
          saveDraftEffect,
          {
            type: 'SAVE_OFFLINE_DRAFT',
            transcript: trimmed,
            provider: state.provider,
            ...(audioBlobId ? { audioBlobId } : {}),
            ...(audioBlob ? { audioBlob } : {}),
            ...(mimeType ? { mimeType } : {}),
          },
          { type: 'SPEAK_TTS', id: 's09-offline', spoken: STRINGS.spoken.s09 },
        ],
      };
    }

    const input: PipelineInput = {
      transcript: trimmed,
      provider: state.provider,
      ...(state.capturedConfidence !== undefined
        ? { confidence: state.capturedConfidence }
        : {}),
      lang: state.lang,
      trade: state.trade,
      ...(audioBlobId ? { audioId: audioBlobId } : {}),
    };

    return {
      state: {
        ...state,
        status: 'processing',
        micActive: false,
        flowPendingSubmit: false,
        interimText: '',
        lastReplyText: undefined,
        finalTranscript: trimmed,
        audioBlobId,
        errorMessage: null,
        noiseHint: null,
        offerDemoChips: false,
      },
      effects: [
        ...baseEffects,
        saveDraftEffect,
        { type: 'RUN_PIPELINE', input },
        {
          type: 'START_TIMER',
          timer: 'processing_timeout',
          ms: SESSION_TIMINGS.processingTimeoutMs,
        },
      ],
    };
  }

  // Reply / answer capture in `asking` or `awaiting_reply`
  if (state.status === 'asking' || state.status === 'awaiting_reply') {
    if (!trimmed) {
      if (state.status === 'asking' && state.question) {
        const speakId = `reask-empty-${state.repromptCount + 1}`;
        const spoken: SpokenLines = {
          display: state.question.display,
          tts: state.question.tts,
        };
        return {
          state: {
            ...state,
            micActive: false,
            flowPendingSubmit: false,
            showTapChips: true,
            ttsActive: true,
            ttsSpeakId: speakId,
            spoken,
          },
          effects: [
            ...baseEffects,
            { type: 'SPEAK_TTS', id: speakId, spoken },
          ],
        };
      }
      return {
        state: {
          ...state,
          micActive: false,
          flowPendingSubmit: false,
          showBigButtons: true,
          ttsActive: true,
          ttsSpeakId: 's10-empty',
          spoken: STRINGS.spoken.s10,
        },
        effects: [
          ...baseEffects,
          { type: 'SPEAK_TTS', id: 's10-empty', spoken: STRINGS.spoken.s10 },
        ],
      };
    }

    if (!state.pipelineState) {
      return {
        state: {
          ...state,
          status: 'idle',
          micActive: false,
          flowPendingSubmit: false,
        },
        effects: baseEffects,
      };
    }

    const preParsedIntent = parseIntent(trimmed, state.slip, state.question);
    return {
      state: {
        ...state,
        status: 'fixing',
        micActive: false,
        flowPendingSubmit: false,
        interimText: '',
        lastReplyText: trimmed,
        lastIntent: preParsedIntent,
        errorMessage: null,
      },
      effects: [
        ...baseEffects,
        {
          type: 'RUN_VOICE_ACTION',
          state: state.pipelineState,
          utterance: trimmed,
          preParsedIntent,
        },
      ],
    };
  }

  return { state, effects: [] };
}

export function reduceSession(
  state: SessionContext,
  event: SessionEvent,
): SessionTransition {
  switch (event.type) {
    case 'SET_ONLINE':
      return {
        state: {
          ...state,
          isOnline: event.online,
          ...(event.online && state.toastMessage === STRINGS.offline.pill
            ? { toastMessage: null }
            : {}),
        },
        effects: [],
      };

    case 'SET_PROVIDER': {
      const flowMinChars =
        state.status === 'asking' ||
        state.status === 'awaiting_reply' ||
        state.status === 'confirming'
          ? 1
          : 10;
      if (event.provider === 'webspeech') {
        return {
          state: {
            ...state,
            provider: 'webspeech',
            flowPendingSubmit: false,
          },
          effects: [
            { type: 'CANCEL_TIMER', timer: 'flow_settle' },
            { type: 'CANCEL_TIMER', timer: 'flow_countdown' },
            { type: 'CANCEL_FLOW_PENDING' },
          ],
        };
      }
      const stopActiveMicEffects: SessionEffect[] = state.micActive
        ? [
            { type: 'ABORT_STT' },
            { type: 'CANCEL_TIMER', timer: 'listening_max' },
            { type: 'CANCEL_TIMER', timer: 'listening_silence' },
            { type: 'WAKE_LOCK_RELEASE' },
          ]
        : [];
      return {
        state: {
          ...state,
          provider: event.provider,
          ...(state.micActive ? { micActive: false, autoMicBlocked: false } : {}),
        },
        effects: [
          ...stopActiveMicEffects,
          { type: 'SET_FLOW_MIN_CHARS', minChars: flowMinChars },
        ],
      };
    }

    case 'SET_TRADE':
      return {
        state: { ...state, trade: event.trade },
        effects: [],
      };

    case 'SET_LANG':
      return {
        state: { ...state, lang: event.lang },
        effects: [],
      };

    case 'SET_SETTINGS':
      return {
        state: { ...state, settings: event.settings },
        effects: [],
      };

    case 'RESET': {
      const fresh = createInitialSessionState({
        provider: state.provider,
        lang: state.lang,
        trade: state.trade,
        settings: state.settings,
        isOnline: state.isOnline,
      });
      return {
        state: fresh,
        effects: [
          { type: 'CANCEL_ALL_TIMERS' },
          { type: 'CANCEL_TTS' },
          { type: 'ABORT_STT' },
          { type: 'SET_FLOW_MIN_CHARS', minChars: 10 },
          { type: 'WAKE_LOCK_RELEASE' },
        ],
      };
    }

    case 'MIC_PRESSED': {
      const nextProvider = event.provider ?? state.provider;
      const nextLang = event.lang ?? state.lang;

      // Tap-to-toggle: pressing mic while already listening stops STT cleanly
      if (state.status === 'listening' && state.micActive) {
        if (nextProvider === 'flowfield') {
          return { state, effects: [] };
        }
        return {
          state: { ...state, micActive: false },
          effects: [
            { type: 'STOP_STT' },
            { type: 'CANCEL_TIMER', timer: 'listening_max' },
            { type: 'CANCEL_TIMER', timer: 'listening_silence' },
            { type: 'HAPTIC', kind: 'stop' },
            { type: 'WAKE_LOCK_RELEASE' },
          ],
        };
      }

      const bargeInEffects: SessionEffect[] = [];
      if (state.ttsActive) {
        bargeInEffects.push({ type: 'CANCEL_TTS' });
      }

      // Barge-in or reply mic inside `confirming` / `awaiting_reply`
      if (state.status === 'confirming' || state.status === 'awaiting_reply') {
        return {
          state: {
            ...state,
            status: 'awaiting_reply',
            provider: nextProvider,
            lang: nextLang,
            ttsActive: false,
            ttsSpeakId: null,
            micActive: true,
            autoMicBlocked: false,
            interimText: '',
            flowPendingSubmit: false,
            errorMessage: null,
          },
          effects: [
            ...bargeInEffects,
            { type: 'CANCEL_TIMER', timer: 'tts_mic_guard' },
            { type: 'CANCEL_TIMER', timer: 'awaiting_reply_timeout' },
            { type: 'HAPTIC', kind: 'start' },
            { type: 'WAKE_LOCK_ACQUIRE' },
            { type: 'START_STT', provider: nextProvider, lang: nextLang, minChars: 1 },
            {
              type: 'START_TIMER',
              timer: 'listening_max',
              ms: SESSION_TIMINGS.listeningMaxMs,
            },
          ],
        };
      }

      // Barge-in or answer mic inside `asking`
      if (state.status === 'asking') {
        return {
          state: {
            ...state,
            provider: nextProvider,
            lang: nextLang,
            ttsActive: false,
            ttsSpeakId: null,
            micActive: true,
            autoMicBlocked: false,
            interimText: '',
            flowPendingSubmit: false,
            errorMessage: null,
          },
          effects: [
            ...bargeInEffects,
            { type: 'CANCEL_TIMER', timer: 'tts_mic_guard' },
            { type: 'CANCEL_TIMER', timer: 'asking_timeout' },
            { type: 'HAPTIC', kind: 'start' },
            { type: 'WAKE_LOCK_ACQUIRE' },
            { type: 'START_STT', provider: nextProvider, lang: nextLang, minChars: 1 },
            {
              type: 'START_TIMER',
              timer: 'listening_max',
              ms: SESSION_TIMINGS.listeningMaxMs,
            },
          ],
        };
      }

      // Fresh listening capture from `idle`, `noisy_retry`, `sent`, `offline_saved`
      const preserveNoisyCount = state.status === 'noisy_retry' ? state.noisyRetryCount : 0;
      return {
        state: {
          ...state,
          status: 'listening',
          provider: nextProvider,
          lang: nextLang,
          micActive: true,
          ttsActive: false,
          ttsSpeakId: null,
          interimText: '',
          lastReplyText: undefined,
          finalTranscript: '',
          capturedConfidence: undefined,
          audioBlobId: undefined,
          flowPendingSubmit: false,
          micLevel: 0,
          showMicZeroHint: false,
          autoMicBlocked: false,
          noisyRetryCount: preserveNoisyCount,
          repromptCount: 0,
          offerDemoChips: false,
          noiseHint: null,
          errorMessage: null,
          pipelineState: undefined,
          slip: undefined,
          question: undefined,
          card: undefined,
          built: undefined,
          spoken: undefined,
          trace: [],
          lastIntent: undefined,
          lastReminder: undefined,
          showTapChips: false,
          showBigButtons: false,
          whatsappFallback: null,
          toastMessage: null,
        },
        effects: [
          { type: 'CANCEL_ALL_TIMERS' },
          ...bargeInEffects,
          { type: 'HAPTIC', kind: 'start' },
          { type: 'WAKE_LOCK_ACQUIRE' },
          {
            type: 'START_STT',
            provider: nextProvider,
            lang: nextLang,
            minChars: 10,
            continuous: true,
          },
          {
            type: 'START_TIMER',
            timer: 'listening_max',
            ms: SESSION_TIMINGS.listeningMaxMs,
          },
        ],
      };
    }

    case 'MIC_RELEASED': {
      if (!state.micActive || state.provider === 'flowfield') {
        return { state, effects: [] };
      }
      if (
        state.status !== 'listening' &&
        state.status !== 'asking' &&
        state.status !== 'awaiting_reply'
      ) {
        return { state, effects: [] };
      }
      return {
        state: { ...state, micActive: false },
        effects: [
          { type: 'STOP_STT' },
          { type: 'CANCEL_TIMER', timer: 'listening_max' },
          { type: 'CANCEL_TIMER', timer: 'listening_silence' },
          { type: 'HAPTIC', kind: 'stop' },
          { type: 'WAKE_LOCK_RELEASE' },
        ],
      };
    }

    case 'MIC_LEVEL': {
      if (
        state.micLevel === event.level &&
        state.showMicZeroHint === event.showMicHint
      ) {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          micLevel: event.level,
          showMicZeroHint: event.showMicHint,
        },
        effects: [],
      };
    }

    case 'STT_INTERIM': {
      const fromFlow = event.provider === 'flowfield' || state.provider === 'flowfield';
      const hasNonEmptyText = event.text.trim().length > 0;
      const shouldPromoteFlow =
        fromFlow &&
        (state.status === 'idle' || state.status === 'noisy_retry') &&
        hasNonEmptyText;
      const shouldPromoteConfirmingFlow =
        fromFlow && state.status === 'confirming' && hasNonEmptyText;
      const nextStatus = shouldPromoteFlow
        ? 'listening'
        : shouldPromoteConfirmingFlow
          ? 'awaiting_reply'
          : state.status;
      if (
        nextStatus !== 'listening' &&
        nextStatus !== 'asking' &&
        nextStatus !== 'awaiting_reply'
      ) {
        return { state, effects: [] };
      }
      const effects: SessionEffect[] = [];
      let cancelTts = false;
      if (fromFlow && hasNonEmptyText && state.ttsActive) {
        cancelTts = true;
        effects.push(
          { type: 'CANCEL_TTS' },
          { type: 'CANCEL_TIMER', timer: 'tts_mic_guard' },
        );
      }
      if (hasNonEmptyText && (nextStatus === 'asking' || nextStatus === 'awaiting_reply')) {
        effects.push(
          { type: 'CANCEL_TIMER', timer: 'asking_timeout' },
          { type: 'CANCEL_TIMER', timer: 'awaiting_reply_timeout' },
        );
      }
      if (!fromFlow && state.micActive && hasNonEmptyText && nextStatus !== 'listening') {
        effects.push({
          type: 'START_TIMER',
          timer: 'listening_silence',
          ms: SESSION_TIMINGS.listeningSilenceMs,
        });
      }
      return {
        state: {
          ...state,
          status: nextStatus,
          ...(shouldPromoteFlow || shouldPromoteConfirmingFlow
            ? { provider: 'flowfield' as const }
            : {}),
          ...(cancelTts ? { ttsActive: false, ttsSpeakId: null } : {}),
          interimText: event.text,
          errorMessage: null,
        },
        effects,
      };
    }

    case 'FLOW_TEXT_INPUT': {
      const nextStatus =
        state.status === 'idle' || state.status === 'noisy_retry'
          ? 'listening'
          : state.status;
      const activeForFlow =
        nextStatus === 'listening' ||
        nextStatus === 'asking' ||
        nextStatus === 'awaiting_reply';
      const minChars = nextStatus === 'listening' ? 10 : 1;
      const hasNonEmptyText = event.text.trim().length > 0;
      const effects: SessionEffect[] = [
        { type: 'CANCEL_TIMER', timer: 'flow_settle' },
        { type: 'CANCEL_TIMER', timer: 'flow_countdown' },
      ];
      if (hasNonEmptyText && (nextStatus === 'asking' || nextStatus === 'awaiting_reply')) {
        effects.push(
          { type: 'CANCEL_TIMER', timer: 'asking_timeout' },
          { type: 'CANCEL_TIMER', timer: 'awaiting_reply_timeout' },
        );
      }
      if (activeForFlow && !event.isComposing && event.text.trim().length >= minChars) {
        effects.push({
          type: 'START_TIMER',
          timer: 'flow_settle',
          ms: SESSION_TIMINGS.flowSettleMs,
        });
      }
      return {
        state: {
          ...state,
          status: nextStatus,
          provider: 'flowfield',
          interimText: event.text,
          flowPendingSubmit: false,
          errorMessage: null,
        },
        effects,
      };
    }

    case 'FLOW_SETTLED': {
      const nextStatus =
        state.status === 'idle' || state.status === 'noisy_retry'
          ? 'listening'
          : state.status;
      const text = event.text.trim();
      const minChars = nextStatus === 'listening' ? 10 : 1;
      if (text.length < minChars) {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          status: nextStatus,
          provider: 'flowfield',
          interimText: event.text,
          flowPendingSubmit: true,
        },
        effects: [],
      };
    }

    case 'FLOW_CANCEL': {
      return {
        state: {
          ...state,
          micActive: false,
          flowPendingSubmit: false,
        },
        effects: [
          { type: 'CANCEL_TIMER', timer: 'flow_settle' },
          { type: 'CANCEL_TIMER', timer: 'flow_countdown' },
          { type: 'CANCEL_TIMER', timer: 'listening_max' },
          { type: 'WAKE_LOCK_RELEASE' },
        ],
      };
    }

    case 'FLOW_SUBMIT_NOW': {
      const text = (event.text || state.interimText).trim();
      const nextStatus =
        state.status === 'idle' || state.status === 'noisy_retry'
          ? 'listening'
          : state.status;
      const resolved = resolveReplyActionUtterance(
        { ...state, status: nextStatus, provider: 'flowfield' },
        text,
      );
      return {
        state: resolved.state,
        effects: [{ type: 'CANCEL_FLOW_PENDING' }, ...resolved.effects],
      };
    }

    case 'STT_FINAL': {
      const shouldPromoteToListening =
        (state.status === 'idle' || state.status === 'noisy_retry') &&
        (event.provider === 'demo' || event.provider === 'flowfield');
      const nextState: SessionContext = {
        ...state,
        ...(shouldPromoteToListening ? { status: 'listening' as const } : {}),
        ...(event.provider ? { provider: event.provider } : {}),
        ...(event.lang ? { lang: event.lang } : {}),
        ...(event.confidence !== undefined
          ? { capturedConfidence: event.confidence }
          : {}),
      };
      return resolveReplyActionUtterance(
        nextState,
        event.text,
        event.audioBlobId,
        event.audioBlob,
        event.mimeType,
      );
    }

    case 'STT_ERROR': {
      const stopEffects: SessionEffect[] = [
        { type: 'CANCEL_TIMER', timer: 'listening_max' },
        { type: 'CANCEL_TIMER', timer: 'listening_silence' },
        { type: 'WAKE_LOCK_RELEASE' },
      ];

      // Offline `network` error during Web Speech -> automatic `recorded` fallback in listening
      if (
        (event.networkError || event.code === 'network') &&
        state.provider === 'webspeech' &&
        state.status === 'listening'
      ) {
        return {
          state: {
            ...state,
            provider: 'recorded',
            micActive: true,
            errorMessage: STRINGS.voice.networkFallbackRecorded,
          },
          effects: [
            ...stopEffects,
            {
              type: 'START_STT',
              provider: 'recorded',
              lang: state.lang,
            },
            {
              type: 'START_TIMER',
              timer: 'listening_max',
              ms: SESSION_TIMINGS.listeningMaxMs,
            },
          ],
        };
      }

      if (
        event.code === 'not-allowed' ||
        event.code === 'service-not-allowed' ||
        event.code === 'audio-capture'
      ) {
        if (state.status === 'awaiting_reply' || state.status === 'asking') {
          return {
            state: {
              ...state,
              micActive: false,
              autoMicBlocked: true,
              showBigButtons: state.status === 'awaiting_reply' ? true : state.showBigButtons,
              showTapChips: state.status === 'asking' ? true : state.showTapChips,
              errorMessage: STRINGS.voice.autoMicBlockedHint,
            },
            effects: [
              ...stopEffects,
              { type: 'CANCEL_TIMER', timer: 'asking_timeout' },
              { type: 'CANCEL_TIMER', timer: 'awaiting_reply_timeout' },
              { type: 'HAPTIC', kind: 'error' },
            ],
          };
        }

        return {
          state: {
            ...state,
            status: 'idle',
            micActive: false,
            errorMessage: STRINGS.error.mic,
          },
          effects: [...stopEffects, { type: 'HAPTIC', kind: 'error' }],
        };
      }

      // Web Speech unsupported -> fall back to Flow Speech Box + Demo chips
      if (event.code === 'unsupported' && state.provider === 'webspeech') {
        if (state.status === 'asking' || state.status === 'awaiting_reply') {
          return {
            state: {
              ...state,
              provider: 'flowfield',
              micActive: false,
              showTapChips: state.status === 'asking' ? true : state.showTapChips,
              showBigButtons:
                state.status === 'awaiting_reply' ? true : state.showBigButtons,
              errorMessage: STRINGS.voice.micUnsupported,
            },
            effects: [
              ...stopEffects,
              { type: 'CANCEL_TIMER', timer: 'asking_timeout' },
              { type: 'CANCEL_TIMER', timer: 'awaiting_reply_timeout' },
              { type: 'SET_FLOW_MIN_CHARS', minChars: 1 },
              { type: 'HAPTIC', kind: 'error' },
            ],
          };
        }

        return {
          state: {
            ...state,
            status: 'idle',
            provider: 'flowfield',
            micActive: false,
            offerDemoChips: true,
            errorMessage: STRINGS.voice.micUnsupported,
          },
          effects: [
            ...stopEffects,
            { type: 'SET_FLOW_MIN_CHARS', minChars: 10 },
            { type: 'HAPTIC', kind: 'error' },
          ],
        };
      }

      if (event.code === 'no-speech' || event.code === 'nomatch') {
        if (state.status === 'asking') {
          return {
            state: {
              ...state,
              micActive: false,
              showTapChips: true,
              errorMessage: event.message || STRINGS.spoken.s12.display,
            },
            effects: [...stopEffects, { type: 'HAPTIC', kind: 'error' }],
          };
        }
        if (state.status === 'awaiting_reply') {
          return {
            state: {
              ...state,
              micActive: false,
              showBigButtons: true,
              errorMessage: event.message || STRINGS.spoken.s12.display,
            },
            effects: [...stopEffects, { type: 'HAPTIC', kind: 'error' }],
          };
        }
        return {
          state: {
            ...state,
            status: 'idle',
            micActive: false,
            ttsActive: true,
            ttsSpeakId: 's12-nospeech',
            spoken: STRINGS.spoken.s12,
            errorMessage: STRINGS.spoken.s12.display,
          },
          effects: [
            ...stopEffects,
            { type: 'HAPTIC', kind: 'error' },
            { type: 'SPEAK_TTS', id: 's12-nospeech', spoken: STRINGS.spoken.s12 },
          ],
        };
      }

      // Generic error in listening / reply
      if (state.status === 'awaiting_reply' || state.status === 'asking') {
        return {
          state: {
            ...state,
            micActive: false,
            showBigButtons: state.status === 'awaiting_reply' ? true : state.showBigButtons,
            showTapChips: state.status === 'asking' ? true : state.showTapChips,
            errorMessage: event.message,
          },
          effects: [...stopEffects, { type: 'HAPTIC', kind: 'error' }],
        };
      }

      return {
        state: {
          ...state,
          status: 'idle',
          micActive: false,
          errorMessage: event.message,
        },
        effects: [...stopEffects, { type: 'HAPTIC', kind: 'error' }],
      };
    }

    case 'PIPELINE_RESULT': {
      if (state.status !== 'processing') {
        return { state, effects: [] };
      }
      const { result } = event;
      const clearTimer: SessionEffect = {
        type: 'CANCEL_TIMER',
        timer: 'processing_timeout',
      };

      if (result.exit === 'needs_repeat') {
        const nextRetry = state.noisyRetryCount + 1;
        if (nextRetry <= MAX_NOISY_RETRIES) {
          const spoken = getS02Variant(nextRetry);
          const speakId = `s02-retry-${nextRetry}`;
          return {
            state: {
              ...state,
              status: 'noisy_retry',
              interimText: '',
              lastReplyText: undefined,
              noisyRetryCount: nextRetry,
              ttsActive: true,
              ttsSpeakId: speakId,
              spoken,
              trace: result.trace,
              errorMessage: spoken.display,
            },
            effects: [
              clearTimer,
              { type: 'SET_FLOW_MIN_CHARS', minChars: 10 },
              { type: 'HAPTIC', kind: 'error' },
              { type: 'SPEAK_TTS', id: speakId, spoken },
            ],
          };
        }

        // Exceeded 2 retries -> offer Demo chips + "Thoda door jaake bolo"
        return {
          state: {
            ...state,
            status: 'idle',
            interimText: '',
            lastReplyText: undefined,
            noisyRetryCount: nextRetry,
            offerDemoChips: true,
            noiseHint: STRINGS.voice.noisyGiveUpHint,
            spoken: STRINGS.spoken.s02,
            trace: result.trace,
            errorMessage: STRINGS.spoken.s02.display,
          },
          effects: [
            clearTimer,
            { type: 'SET_FLOW_MIN_CHARS', minChars: 10 },
            { type: 'HAPTIC', kind: 'error' },
          ],
        };
      }

      if (result.exit === 'ask') {
        const speakId = `ask-${result.question?.id ?? 'q'}`;
        return {
          state: {
            ...state,
            status: 'asking',
            interimText: '',
            lastReplyText: undefined,
            noisyRetryCount: 0,
            repromptCount: 0,
            offerDemoChips: false,
            noiseHint: null,
            errorMessage: null,
            pipelineState: result.state,
            slip: result.slip,
            question: result.question,
            card: result.card,
            built: undefined,
            spoken: result.spoken,
            trace: result.trace,
            showTapChips: false,
            showBigButtons: false,
            ttsActive: true,
            ttsSpeakId: speakId,
          },
          effects: [
            clearTimer,
            { type: 'SET_FLOW_MIN_CHARS', minChars: 1 },
            { type: 'SPEAK_TTS', id: speakId, spoken: result.spoken },
          ],
        };
      }

      // exit === 'ready' -> confirming (spoken check S01)
      return {
        state: {
          ...state,
          status: 'confirming',
          interimText: '',
          lastReplyText: undefined,
          noisyRetryCount: 0,
          repromptCount: 0,
          offerDemoChips: false,
          noiseHint: null,
          errorMessage: null,
          pipelineState: result.state,
          slip: result.slip,
          question: undefined,
          card: result.card,
          built: result.built,
          spoken: result.spoken,
          trace: result.trace,
          showTapChips: false,
          showBigButtons: false,
          ttsActive: true,
          ttsSpeakId: 's01-check',
        },
        effects: [
          clearTimer,
          { type: 'SET_FLOW_MIN_CHARS', minChars: 1 },
          { type: 'SPEAK_TTS', id: 's01-check', spoken: result.spoken },
        ],
      };
    }

    case 'PIPELINE_OFFLINE': {
      if (state.status !== 'processing') {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          status: 'offline_saved',
          isOnline: false,
          micActive: false,
          flowPendingSubmit: false,
          interimText: '',
          spoken: STRINGS.spoken.s09,
          ttsActive: true,
          ttsSpeakId: 's09-offline',
          toastMessage: STRINGS.offline.pill,
          errorMessage: null,
        },
        effects: [
          { type: 'CANCEL_TIMER', timer: 'processing_timeout' },
          { type: 'SET_FLOW_MIN_CHARS', minChars: 10 },
          {
            type: 'SAVE_OFFLINE_DRAFT',
            transcript: state.finalTranscript,
            provider: state.provider,
            ...(state.audioBlobId ? { audioBlobId: state.audioBlobId } : {}),
          },
          { type: 'SPEAK_TTS', id: 's09-offline', spoken: STRINGS.spoken.s09 },
        ],
      };
    }

    case 'PIPELINE_FAILED': {
      if (state.status !== 'processing') {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          status: 'idle',
          micActive: false,
          interimText: '',
          lastReplyText: undefined,
          errorMessage: event.message,
        },
        effects: [
          { type: 'CANCEL_TIMER', timer: 'processing_timeout' },
          { type: 'SET_FLOW_MIN_CHARS', minChars: 10 },
          { type: 'HAPTIC', kind: 'error' },
        ],
      };
    }

    case 'CHIP_SELECTED': {
      if (
        (state.status !== 'asking' && state.status !== 'awaiting_reply') ||
        !state.pipelineState
      ) {
        return { state, effects: [] };
      }
      const preParsedIntent = parseIntent(event.text, state.slip, state.question);
      return {
        state: {
          ...state,
          status: 'fixing',
          ttsActive: false,
          ttsSpeakId: null,
          micActive: false,
          interimText: event.text,
          lastIntent: preParsedIntent,
          errorMessage: null,
        },
        effects: [
          { type: 'CANCEL_TTS' },
          { type: 'ABORT_STT' },
          { type: 'CANCEL_TIMER', timer: 'tts_mic_guard' },
          { type: 'CANCEL_TIMER', timer: 'asking_timeout' },
          { type: 'CANCEL_TIMER', timer: 'awaiting_reply_timeout' },
          { type: 'CANCEL_TIMER', timer: 'listening_max' },
          { type: 'CANCEL_TIMER', timer: 'listening_silence' },
          {
            type: 'RUN_VOICE_ACTION',
            state: state.pipelineState,
            utterance: event.text,
            preParsedIntent,
          },
        ],
      };
    }

    case 'CONFIRM_TAPPED': {
      const currentSlip = state.slip ?? state.pipelineState?.verified?.slip;
      if (
        (state.status !== 'confirming' && state.status !== 'awaiting_reply') ||
        !state.pipelineState ||
        !currentSlip ||
        currentSlip.status === 'needs_input' ||
        state.question ||
        state.card?.canConfirm === false
      ) {
        return { state, effects: [] };
      }
      const confirmUtterance = 'Haan bhejo';
      const preParsedIntent = parseIntent(confirmUtterance, currentSlip, state.question);
      const confirmNow = state.pipelineState.now || nowIST();
      const effectiveSettings =
        state.settings ?? state.pipelineState.settings ?? DEFAULT_WORKER_SETTINGS;
      const locked = lockAndBuildConfirmedSlip(state.pipelineState, {
        now: confirmNow,
        settings: effectiveSettings,
      });
      return {
        state: {
          ...state,
          status: 'sending',
          ttsActive: false,
          ttsSpeakId: null,
          micActive: false,
          pipelineState: locked.state,
          slip: locked.slip,
          question: undefined,
          card: locked.card,
          built: locked.built,
          spoken: locked.spoken,
          trace: locked.trace,
          lastIntent: preParsedIntent,
          lastReminder: locked.reminder,
          whatsappFallback: {
            url: locked.whatsappLink,
            text: locked.whatsappText,
            popupBlocked: false,
          },
          errorMessage: null,
        },
        effects: [
          { type: 'CANCEL_TTS' },
          { type: 'ABORT_STT' },
          { type: 'CANCEL_ALL_TIMERS' },
          {
            type: 'SAVE_SENT_JOB',
            slip: locked.slip,
            ...(locked.reminder ? { reminder: locked.reminder } : {}),
          },
          {
            type: 'OPEN_WHATSAPP',
            url: locked.whatsappLink,
            text: locked.whatsappText,
          },
        ],
      };
    }

    case 'FIX_TAPPED': {
      if (state.status !== 'confirming' && state.status !== 'awaiting_reply') {
        return { state, effects: [] };
      }
      if (
        state.status === 'awaiting_reply' &&
        state.micActive &&
        state.provider !== 'flowfield'
      ) {
        return {
          state: { ...state, micActive: false },
          effects: [
            { type: 'STOP_STT' },
            { type: 'CANCEL_TIMER', timer: 'listening_max' },
            { type: 'CANCEL_TIMER', timer: 'listening_silence' },
            { type: 'CANCEL_TIMER', timer: 'awaiting_reply_timeout' },
            { type: 'HAPTIC', kind: 'stop' },
            { type: 'WAKE_LOCK_RELEASE' },
          ],
        };
      }
      return {
        state: {
          ...state,
          status: 'awaiting_reply',
          ttsActive: false,
          ttsSpeakId: null,
          micActive: true,
          autoMicBlocked: false,
          showBigButtons: true,
          interimText: '',
          errorMessage: null,
        },
        effects: [
          { type: 'CANCEL_TTS' },
          { type: 'CANCEL_TIMER', timer: 'tts_mic_guard' },
          { type: 'CANCEL_TIMER', timer: 'awaiting_reply_timeout' },
          { type: 'HAPTIC', kind: 'start' },
          { type: 'WAKE_LOCK_ACQUIRE' },
          { type: 'START_STT', provider: state.provider, lang: state.lang, minChars: 1 },
          {
            type: 'START_TIMER',
            timer: 'listening_max',
            ms: SESSION_TIMINGS.listeningMaxMs,
          },
        ],
      };
    }

    case 'CANCEL_TAPPED': {
      if (
        state.status === 'idle' ||
        state.status === 'sent' ||
        state.status === 'offline_saved'
      ) {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          status: 'idle',
          micActive: false,
          interimText: '',
          lastReplyText: undefined,
          flowPendingSubmit: false,
          ttsActive: true,
          ttsSpeakId: 's11-cancel',
          spoken: STRINGS.spoken.s11,
          errorMessage: null,
        },
        effects: [
          { type: 'CANCEL_ALL_TIMERS' },
          { type: 'ABORT_STT' },
          { type: 'SET_FLOW_MIN_CHARS', minChars: 10 },
          { type: 'CANCEL_TTS' },
          { type: 'HAPTIC', kind: 'stop' },
          { type: 'WAKE_LOCK_RELEASE' },
          { type: 'SPEAK_TTS', id: 's11-cancel', spoken: STRINGS.spoken.s11 },
        ],
      };
    }

    case 'REPEAT_TAPPED': {
      if (state.status !== 'confirming' && state.status !== 'awaiting_reply' && state.status !== 'asking') {
        return { state, effects: [] };
      }
      const spoken = state.question
        ? { display: state.question.display, tts: state.question.tts }
        : state.built?.spoken ?? state.spoken;
      if (!spoken) return { state, effects: [] };
      const targetStatus = state.question ? 'asking' : 'confirming';
      return {
        state: {
          ...state,
          status: targetStatus,
          micActive: false,
          ttsActive: true,
          ttsSpeakId: 'repeat-spoken',
          spoken,
        },
        effects: [
          { type: 'CANCEL_ALL_TIMERS' },
          { type: 'ABORT_STT' },
          { type: 'CANCEL_TTS' },
          { type: 'SPEAK_TTS', id: 'repeat-spoken', spoken },
        ],
      };
    }

    case 'VOICE_ACTION_RESULT': {
      if (state.status !== 'fixing') {
        return { state, effects: [] };
      }
      const { result } = event;

      if (result.action === 'confirm' && result.slip && result.whatsappLink) {
        return {
          state: {
            ...state,
            status: 'sending',
            pipelineState: result.state,
            slip: result.slip,
            question: undefined,
            card: result.card,
            built: result.built,
            spoken: result.spoken,
            trace: result.trace,
            lastIntent: result.intent,
            lastReminder: result.reminder,
            whatsappFallback: {
              url: result.whatsappLink,
              text: result.whatsappText ?? '',
              popupBlocked: false,
            },
            errorMessage: null,
          },
          effects: [
            {
              type: 'SAVE_SENT_JOB',
              slip: result.slip,
              ...(result.reminder ? { reminder: result.reminder } : {}),
            },
            {
              type: 'OPEN_WHATSAPP',
              url: result.whatsappLink,
              text: result.whatsappText ?? '',
            },
          ],
        };
      }

      if (result.action === 'cancel') {
        return {
          state: {
            ...state,
            status: 'idle',
            micActive: false,
            interimText: '',
            lastReplyText: undefined,
            ttsActive: true,
            ttsSpeakId: 's11-cancel',
            spoken: result.spoken,
            trace: result.trace,
            lastIntent: result.intent,
          },
          effects: [
            { type: 'SET_FLOW_MIN_CHARS', minChars: 10 },
            { type: 'SPEAK_TTS', id: 's11-cancel', spoken: result.spoken },
          ],
        };
      }

      if (result.action === 'ask') {
        const speakId = `ask-${result.question?.id ?? 'q'}`;
        return {
          state: {
            ...state,
            status: 'asking',
            interimText: '',
            lastReplyText: undefined,
            repromptCount: 0,
            showTapChips: false,
            pipelineState: result.state,
            slip: result.slip,
            question: result.question,
            card: result.card,
            built: undefined,
            spoken: result.spoken,
            trace: result.trace,
            lastIntent: result.intent,
            ttsActive: true,
            ttsSpeakId: speakId,
          },
          effects: [
            { type: 'SET_FLOW_MIN_CHARS', minChars: 1 },
            { type: 'SPEAK_TTS', id: speakId, spoken: result.spoken },
          ],
        };
      }

      if (result.action === 'patched' || result.action === 'repeat') {
        const speakId = result.action === 'patched' ? 's07-fixed' : 's01-repeat';
        return {
          state: {
            ...state,
            status: 'confirming',
            interimText: '',
            repromptCount: 0,
            showBigButtons: false,
            pipelineState: result.state,
            slip: result.slip,
            question: undefined,
            card: result.card,
            built: result.built,
            spoken: result.spoken,
            trace: result.trace,
            lastIntent: result.intent,
            ttsActive: true,
            ttsSpeakId: speakId,
          },
          effects: [
            { type: 'SET_FLOW_MIN_CHARS', minChars: 1 },
            { type: 'SPEAK_TTS', id: speakId, spoken: result.spoken },
          ],
        };
      }

      // action === 'unknown' (preserve asking state if a blocking question is open)
      if (state.question) {
        const qSpoken: SpokenLines = {
          display: state.question.display,
          tts: state.question.tts,
        };
        return {
          state: {
            ...state,
            status: 'asking',
            interimText: '',
            showTapChips: true,
            spoken: qSpoken,
            trace: result.trace,
            lastIntent: result.intent,
            ttsActive: true,
            ttsSpeakId: `reask-unknown-${state.question.id}`,
          },
          effects: [
            { type: 'SET_FLOW_MIN_CHARS', minChars: 1 },
            { type: 'SPEAK_TTS', id: `reask-unknown-${state.question.id}`, spoken: qSpoken },
          ],
        };
      }

      return {
        state: {
          ...state,
          status: 'awaiting_reply',
          interimText: '',
          showBigButtons: true,
          spoken: result.spoken,
          trace: result.trace,
          lastIntent: result.intent,
          ttsActive: true,
          ttsSpeakId: 's10-unknown',
        },
        effects: [
          { type: 'SET_FLOW_MIN_CHARS', minChars: 1 },
          { type: 'SPEAK_TTS', id: 's10-unknown', spoken: result.spoken },
        ],
      };
    }

    case 'TTS_ENDED': {
      if (
        !state.ttsActive ||
        event.id !== state.ttsSpeakId ||
        event.reason === 'cancelled'
      ) {
        return { state, effects: [] };
      }

      const cleared: SessionContext = {
        ...state,
        ttsActive: false,
        ttsSpeakId: null,
      };

      if (
        state.status === 'confirming' ||
        state.status === 'asking' ||
        state.status === 'noisy_retry' ||
        (state.status === 'awaiting_reply' && state.repromptCount <= 1)
      ) {
        return {
          state: cleared,
          effects: [
            {
              type: 'START_TIMER',
              timer: 'tts_mic_guard',
              ms: SESSION_TIMINGS.ttsMicGuardMs,
            },
          ],
        };
      }

      if (state.status === 'offline_saved') {
        return {
          state: {
            ...cleared,
            status: 'idle',
          },
          effects: [],
        };
      }

      return { state: cleared, effects: [] };
    }

    case 'WHATSAPP_OPEN_SUCCEEDED':
    case 'WHATSAPP_FALLBACK_OPENED':
    case 'WHATSAPP_FALLBACK_DISMISSED': {
      if (state.status !== 'sending') {
        return { state, effects: [] };
      }
      const sentSpoken = state.spoken ?? {
        display: STRINGS.sent.toast,
        tts: STRINGS.spoken.s08.settledTts,
      };
      const cancelBlockedTts =
        state.ttsActive && state.ttsSpeakId === 'wa-blocked';
      const shouldSpeakS08 =
        (event.type === 'WHATSAPP_OPEN_SUCCEEDED' ||
          event.type === 'WHATSAPP_FALLBACK_OPENED') &&
        (!state.ttsActive || cancelBlockedTts);
      return {
        state: {
          ...state,
          status: 'sent',
          whatsappFallback: null,
          errorMessage: null,
          toastMessage: STRINGS.sent.toast,
          ...(shouldSpeakS08
            ? { ttsActive: true, ttsSpeakId: 's08-sent' }
            : cancelBlockedTts
              ? { ttsActive: false, ttsSpeakId: null }
              : {}),
        },
        effects: [
          { type: 'SET_FLOW_MIN_CHARS', minChars: 10 },
          ...(cancelBlockedTts ? [{ type: 'CANCEL_TTS' } satisfies SessionEffect] : []),
          ...(shouldSpeakS08
            ? [{ type: 'SPEAK_TTS', id: 's08-sent', spoken: sentSpoken } satisfies SessionEffect]
            : []),
          {
            type: 'START_TIMER',
            timer: 'sent_toast',
            ms: SESSION_TIMINGS.sentToastMs,
          },
        ],
      };
    }

    case 'WHATSAPP_OPEN_BLOCKED': {
      if (state.status !== 'sending') {
        return { state, effects: [] };
      }
      const blockedSpoken = {
        display: STRINGS.voice.whatsappPopupBlocked,
        tts: STRINGS.voice.whatsappPopupBlocked,
      };
      return {
        state: {
          ...state,
          whatsappFallback: state.whatsappFallback
            ? { ...state.whatsappFallback, popupBlocked: true }
            : {
                url: state.built?.whatsappLink ?? '',
                text: state.built?.whatsappText ?? '',
                popupBlocked: true,
              },
          errorMessage: STRINGS.voice.whatsappPopupBlocked,
          ttsActive: true,
          ttsSpeakId: 'wa-blocked',
        },
        effects: [
          { type: 'HAPTIC', kind: 'error' },
          { type: 'SPEAK_TTS', id: 'wa-blocked', spoken: blockedSpoken },
        ],
      };
    }

    case 'TIMER_EXPIRED': {
      switch (event.timer) {
        case 'tts_mic_guard': {
          if (state.ttsActive) {
            return { state, effects: [] };
          }
          const preserveFlowText =
            state.provider === 'flowfield' && state.interimText.trim().length > 0;
          if (state.status === 'confirming') {
            return {
              state: {
                ...state,
                status: 'awaiting_reply',
                micActive: true,
                autoMicBlocked: false,
                ...(preserveFlowText ? {} : { interimText: '' }),
              },
              effects: [
                {
                  type: 'START_STT',
                  provider: state.provider,
                  lang: state.lang,
                  minChars: 1,
                },
                {
                  type: 'START_TIMER',
                  timer: 'awaiting_reply_timeout',
                  ms: SESSION_TIMINGS.awaitingReplyTimeoutMs,
                },
                {
                  type: 'START_TIMER',
                  timer: 'listening_max',
                  ms: SESSION_TIMINGS.listeningMaxMs,
                },
              ],
            };
          }
          if (state.status === 'asking') {
            return {
              state: {
                ...state,
                micActive: true,
                autoMicBlocked: false,
                ...(preserveFlowText ? {} : { interimText: '' }),
              },
              effects: [
                {
                  type: 'START_STT',
                  provider: state.provider,
                  lang: state.lang,
                  minChars: 1,
                },
                {
                  type: 'START_TIMER',
                  timer: 'asking_timeout',
                  ms: SESSION_TIMINGS.askingTimeoutMs,
                },
                {
                  type: 'START_TIMER',
                  timer: 'listening_max',
                  ms: SESSION_TIMINGS.listeningMaxMs,
                },
              ],
            };
          }
          if (state.status === 'noisy_retry') {
            return {
              state: {
                ...state,
                status: 'listening',
                micActive: true,
                autoMicBlocked: false,
                interimText: '',
                errorMessage: null,
              },
              effects: [
                { type: 'HAPTIC', kind: 'start' },
                { type: 'WAKE_LOCK_ACQUIRE' },
                {
                  type: 'START_STT',
                  provider: state.provider,
                  lang: state.lang,
                  minChars: 10,
                },
                {
                  type: 'START_TIMER',
                  timer: 'listening_max',
                  ms: SESSION_TIMINGS.listeningMaxMs,
                },
              ],
            };
          }
          if (state.status === 'awaiting_reply') {
            return {
              state: {
                ...state,
                micActive: true,
                autoMicBlocked: false,
                ...(preserveFlowText ? {} : { interimText: '' }),
              },
              effects: [
                {
                  type: 'START_STT',
                  provider: state.provider,
                  lang: state.lang,
                  minChars: 1,
                },
                {
                  type: 'START_TIMER',
                  timer: 'awaiting_reply_timeout',
                  ms: SESSION_TIMINGS.awaitingReplyTimeoutMs,
                },
                {
                  type: 'START_TIMER',
                  timer: 'listening_max',
                  ms: SESSION_TIMINGS.listeningMaxMs,
                },
              ],
            };
          }
          return { state, effects: [] };
        }

        case 'listening_silence': {
          if (!state.micActive || state.provider === 'flowfield') {
            return { state, effects: [] };
          }
          if (
            state.status !== 'listening' &&
            state.status !== 'asking' &&
            state.status !== 'awaiting_reply'
          ) {
            return { state, effects: [] };
          }
          return {
            state: { ...state, micActive: false },
            effects: [
              { type: 'STOP_STT' },
              { type: 'CANCEL_TIMER', timer: 'listening_max' },
              { type: 'HAPTIC', kind: 'stop' },
              { type: 'WAKE_LOCK_RELEASE' },
            ],
          };
        }

        case 'listening_max': {
          if (!state.micActive && state.status !== 'listening') {
            return { state, effects: [] };
          }
          if (state.provider === 'flowfield') {
            return resolveReplyActionUtterance(state, state.interimText);
          }
          return {
            state: { ...state, micActive: false },
            effects: [
              { type: 'STOP_STT' },
              { type: 'CANCEL_TIMER', timer: 'listening_silence' },
              { type: 'HAPTIC', kind: 'stop' },
              { type: 'WAKE_LOCK_RELEASE' },
            ],
          };
        }

        case 'flow_settle': {
          const minChars = state.status === 'listening' ? 10 : 1;
          if (state.interimText.trim().length < minChars) {
            return { state, effects: [] };
          }
          return {
            state: { ...state, flowPendingSubmit: true },
            effects: [
              {
                type: 'START_TIMER',
                timer: 'flow_countdown',
                ms: SESSION_TIMINGS.flowCountdownMs,
              },
            ],
          };
        }

        case 'flow_countdown': {
          if (!state.flowPendingSubmit || !state.interimText.trim()) {
            return { state, effects: [] };
          }
          return resolveReplyActionUtterance(
            { ...state, provider: 'flowfield' },
            state.interimText,
          );
        }

        case 'processing_timeout': {
          if (state.status !== 'processing') {
            return { state, effects: [] };
          }
          const input: PipelineInput = {
            transcript: state.finalTranscript,
            provider: state.provider,
            ...(state.capturedConfidence !== undefined
              ? { confidence: state.capturedConfidence }
              : {}),
            lang: state.lang,
            trade: state.trade,
            ...(state.audioBlobId ? { audioId: state.audioBlobId } : {}),
          };
          return {
            state,
            effects: [{ type: 'RUN_PIPELINE', input, mode: 'rules' }],
          };
        }

        case 'asking_timeout': {
          if (state.status !== 'asking') {
            return { state, effects: [] };
          }
          const stopMicEffects: SessionEffect[] = [
            { type: 'ABORT_STT' },
            { type: 'CANCEL_TIMER', timer: 'listening_max' },
            { type: 'CANCEL_TIMER', timer: 'listening_silence' },
            { type: 'WAKE_LOCK_RELEASE' },
          ];
          if (state.repromptCount === 0 && state.question) {
            const spoken: SpokenLines = {
              display: state.question.display,
              tts: state.question.tts,
            };
            return {
              state: {
                ...state,
                micActive: false,
                showTapChips: true,
                repromptCount: 1,
                ttsActive: true,
                ttsSpeakId: 'reask-timeout',
                spoken,
              },
              effects: [
                ...stopMicEffects,
                { type: 'SPEAK_TTS', id: 'reask-timeout', spoken },
              ],
            };
          }
          return {
            state: {
              ...state,
              micActive: false,
              showTapChips: true,
              repromptCount: Math.max(2, state.repromptCount + 1),
            },
            effects: stopMicEffects,
          };
        }

        case 'awaiting_reply_timeout': {
          if (state.status !== 'awaiting_reply') {
            return { state, effects: [] };
          }
          const stopMicEffects: SessionEffect[] = [
            { type: 'ABORT_STT' },
            { type: 'CANCEL_TIMER', timer: 'listening_max' },
            { type: 'CANCEL_TIMER', timer: 'listening_silence' },
            { type: 'WAKE_LOCK_RELEASE' },
          ];
          if (state.repromptCount === 0) {
            return {
              state: {
                ...state,
                micActive: false,
                showBigButtons: true,
                repromptCount: 1,
                ttsActive: true,
                ttsSpeakId: 'reprompt-s10',
                spoken: STRINGS.spoken.s10,
              },
              effects: [
                ...stopMicEffects,
                {
                  type: 'SPEAK_TTS',
                  id: 'reprompt-s10',
                  spoken: STRINGS.spoken.s10,
                },
              ],
            };
          }
          return {
            state: {
              ...state,
              micActive: false,
              showBigButtons: true,
              repromptCount: Math.max(2, state.repromptCount + 1),
            },
            effects: stopMicEffects,
          };
        }

        case 'sent_toast': {
          if (state.status !== 'sent') {
            return { state, effects: [] };
          }
          return {
            state: {
              ...state,
              status: 'idle',
              toastMessage: null,
            },
            effects: [],
          };
        }
      }
    }
  }
}

// ============================================================================
// Session Driver: wires reduceSession() to adapters, timers, TTS, and pipeline
// ============================================================================

export interface VoiceSessionDriverDeps {
  initialState?: InitialSessionOptions;
  adapters?: Partial<Record<SttProviderId, SttAdapter>>;
  tts?: TtsController;
  micLevel?: MicLevelMonitor;
  wakeLock?: WakeLockController;
  haptic?: (kind: 'start' | 'stop' | 'error') => boolean;
  processTranscript?: (
    input: PipelineInput,
    opts?: { mode?: 'auto' | 'rules'; settings?: WorkerSettings },
  ) => Promise<PipelineResult>;
  applyReply?: (
    state: PipelineState,
    utterance: string,
    opts?: {
      preParsedIntent?: SessionEvent extends never ? never : ReturnType<typeof parseIntent>;
      settings?: WorkerSettings;
    },
  ) => Promise<VoiceActionResult>;
  openWhatsApp?: (url: string, text: string) => boolean;
  saveDraftBeforeNetwork?: (payload: {
    transcript: string;
    provider: SttProviderId;
    audioBlobId?: string;
    audioBlob?: Blob;
    mimeType?: string;
  }) => void | Promise<void>;
  saveOfflineDraft?: (payload: {
    transcript: string;
    provider: SttProviderId;
    audioBlobId?: string;
    audioBlob?: Blob;
    mimeType?: string;
  }) => void | Promise<void>;
  saveSentJob?: (payload: {
    slip: NonNullable<SessionContext['slip']>;
    reminder?: SessionContext['lastReminder'];
  }) => void | Promise<void>;
}

export interface VoiceSessionDriver {
  getState(): SessionContext;
  dispatch(event: SessionEvent): void;
  subscribe(listener: (state: SessionContext) => void): () => void;
  getFlowAdapter(): FlowFieldAdapter;
  getDemoAdapter(): DemoSttAdapter;
  dispose(): void;
}

export function createVoiceSessionDriver(
  deps: VoiceSessionDriverDeps = {},
): VoiceSessionDriver {
  const flowAdapter =
    (deps.adapters?.flowfield as FlowFieldAdapter | undefined) ??
    createFlowFieldSttAdapter({ autoActivateOnInput: true });
  const demoAdapter =
    (deps.adapters?.demo as DemoSttAdapter | undefined) ?? createDemoSttAdapter();
  const adapters: Record<SttProviderId, SttAdapter> = {
    webspeech: deps.adapters?.webspeech ?? createWebSpeechSttAdapter(),
    flowfield: flowAdapter,
    recorded: deps.adapters?.recorded ?? createRecordedSttAdapter(),
    demo: demoAdapter,
  };

  const tts = deps.tts ?? createTtsController();
  const wakeLock = deps.wakeLock ?? createWakeLockController();
  const runHaptic = deps.haptic ?? triggerHaptic;
  const runProcess =
    deps.processTranscript ??
    ((input, opts) =>
      runPipeline(input, {
        mode: opts?.mode,
        settings: opts?.settings ?? DEFAULT_WORKER_SETTINGS,
      }));
  const runReply =
    deps.applyReply ??
    ((pipelineState, utterance, opts) =>
      runVoiceAction(pipelineState, utterance, {
        preParsedIntent: opts?.preParsedIntent,
        settings: opts?.settings ?? DEFAULT_WORKER_SETTINGS,
      }));
  const openWhatsAppWindow =
    deps.openWhatsApp ?? ((url: string) => openWhatsAppUrl(url));

  let state = createInitialSessionState(deps.initialState);
  let activeAdapter: SttAdapter | null = null;
  let pipelineRunGen = 0;
  let actionRunGen = 0;
  let pendingDraftPromise: Promise<void> | null = null;
  let disposed = false;

  const timers = new Map<SessionTimerId, ReturnType<typeof setTimeout>>();
  const listeners = new Set<(s: SessionContext) => void>();
  const unsubscribes: Array<() => void> = [];

  const clearTimer = (id: SessionTimerId) => {
    const handle = timers.get(id);
    if (handle !== undefined) {
      clearTimeout(handle);
      timers.delete(id);
    }
  };

  const clearAllTimers = () => {
    for (const handle of timers.values()) {
      clearTimeout(handle);
    }
    timers.clear();
  };

  const notify = () => {
    for (const cb of listeners) {
      cb(state);
    }
  };

  const runEffect = (effect: SessionEffect) => {
    if (disposed) return;

    switch (effect.type) {
      case 'START_TIMER': {
        clearTimer(effect.timer);
        const handle = setTimeout(() => {
          timers.delete(effect.timer);
          dispatch({ type: 'TIMER_EXPIRED', timer: effect.timer });
        }, effect.ms);
        timers.set(effect.timer, handle);
        break;
      }

      case 'CANCEL_TIMER':
        clearTimer(effect.timer);
        break;

      case 'CANCEL_ALL_TIMERS':
        clearAllTimers();
        break;

      case 'START_STT': {
        if (activeAdapter && activeAdapter.id !== effect.provider) {
          activeAdapter.abort?.();
        }
        const adapter = adapters[effect.provider];
        activeAdapter = adapter;
        void Promise.resolve(
          adapter.start({
            lang: effect.lang,
            trade: state.trade,
            ...(effect.minChars !== undefined ? { minChars: effect.minChars } : {}),
            ...(effect.continuous !== undefined
              ? { continuous: effect.continuous }
              : {}),
          }),
        );
        if (effect.provider === 'recorded') {
          void deps.micLevel?.start();
        } else {
          deps.micLevel?.stop();
        }
        break;
      }

      case 'SET_FLOW_MIN_CHARS':
        flowAdapter.setMinChars?.(effect.minChars);
        break;

      case 'STOP_STT':
        activeAdapter?.stop();
        deps.micLevel?.stop();
        break;

      case 'ABORT_STT':
        activeAdapter?.abort?.();
        activeAdapter = null;
        deps.micLevel?.stop();
        break;

      case 'CANCEL_FLOW_PENDING':
        flowAdapter.cancelPending();
        break;

      case 'SPEAK_TTS':
        void tts.speakLines(effect.id, effect.spoken);
        break;

      case 'CANCEL_TTS':
        tts.cancel();
        break;

      case 'HAPTIC':
        runHaptic(effect.kind);
        break;

      case 'WAKE_LOCK_ACQUIRE':
        void wakeLock.acquire();
        break;

      case 'WAKE_LOCK_RELEASE':
        void wakeLock.release();
        break;

      case 'SAVE_DRAFT_BEFORE_NETWORK':
        if (deps.saveDraftBeforeNetwork) {
          pendingDraftPromise = Promise.resolve(
            deps.saveDraftBeforeNetwork({
              transcript: effect.transcript,
              provider: effect.provider,
              ...(effect.audioBlobId ? { audioBlobId: effect.audioBlobId } : {}),
              ...(effect.audioBlob ? { audioBlob: effect.audioBlob } : {}),
              ...(effect.mimeType ? { mimeType: effect.mimeType } : {}),
            }),
          ).then(
            () => undefined,
            () => undefined,
          );
        }
        break;

      case 'SAVE_OFFLINE_DRAFT':
        void deps.saveOfflineDraft?.({
          transcript: effect.transcript,
          provider: effect.provider,
          ...(effect.audioBlobId ? { audioBlobId: effect.audioBlobId } : {}),
          ...(effect.audioBlob ? { audioBlob: effect.audioBlob } : {}),
          ...(effect.mimeType ? { mimeType: effect.mimeType } : {}),
        });
        break;

      case 'RUN_PIPELINE': {
        const gen = ++pipelineRunGen;
        const draftReady = pendingDraftPromise;
        pendingDraftPromise = null;

        const executePipeline = () =>
          runProcess(effect.input, {
            mode: effect.mode,
            settings: state.settings,
          })
            .then((result) => {
              if (disposed || gen !== pipelineRunGen) return;
              dispatch({ type: 'PIPELINE_RESULT', result });
            })
            .catch((err) => {
              if (disposed || gen !== pipelineRunGen) return;
              if (err instanceof Error && err.name === 'OfflinePipelineError') {
                dispatch({ type: 'PIPELINE_OFFLINE' });
                return;
              }
              dispatch({
                type: 'PIPELINE_FAILED',
                message: err instanceof Error ? err.message : String(err),
              });
            });

        if (draftReady) {
          void draftReady.then(() => {
            if (disposed || gen !== pipelineRunGen) return;
            return executePipeline();
          });
        } else {
          void executePipeline();
        }
        break;
      }

      case 'RUN_VOICE_ACTION': {
        const gen = ++actionRunGen;
        void runReply(effect.state, effect.utterance, {
          preParsedIntent: effect.preParsedIntent,
          settings: state.settings,
        })
          .then((result) => {
            if (disposed || gen !== actionRunGen) return;
            dispatch({ type: 'VOICE_ACTION_RESULT', result });
          })
          .catch(() => {
            if (disposed || gen !== actionRunGen) return;
            if (state.question) {
              dispatch({
                type: 'VOICE_ACTION_RESULT',
                result: {
                  action: 'ask',
                  intent:
                    effect.preParsedIntent ??
                    parseIntent(effect.utterance, state.slip, state.question),
                  changedFields: [],
                  state: effect.state,
                  slip: state.slip,
                  question: state.question,
                  card: state.card,
                  spoken: {
                    display: state.question.display,
                    tts: state.question.tts,
                  },
                  trace: effect.state.trace,
                  engine: 'plain',
                },
              });
              return;
            }
            dispatch({
              type: 'VOICE_ACTION_RESULT',
              result: {
                action: 'unknown',
                intent:
                  effect.preParsedIntent ??
                  parseIntent(effect.utterance, state.slip, state.question),
                changedFields: [],
                state: effect.state,
                spoken: STRINGS.spoken.s10,
                trace: effect.state.trace,
                engine: 'plain',
              },
            });
          });
        break;
      }

      case 'SAVE_SENT_JOB': {
        const slipWithAudio =
          state.audioBlobId && !effect.slip.audioId
            ? { ...effect.slip, audioId: state.audioBlobId }
            : effect.slip;
        void deps.saveSentJob?.({
          slip: slipWithAudio,
          ...(effect.reminder ? { reminder: effect.reminder } : {}),
        });
        break;
      }

      case 'OPEN_WHATSAPP': {
        const ok = openWhatsAppWindow(effect.url, effect.text);
        dispatch({
          type: ok ? 'WHATSAPP_OPEN_SUCCEEDED' : 'WHATSAPP_OPEN_BLOCKED',
        });
        break;
      }
    }
  };

  function dispatch(event: SessionEvent) {
    if (disposed) return;
    if (event.type === 'MIC_PRESSED' || event.type === 'RESET') {
      pipelineRunGen += 1;
      actionRunGen += 1;
    }
    if (event.type === 'FLOW_CANCEL') {
      flowAdapter.cancelPending();
    }
    const transition = reduceSession(state, event);
    state = transition.state;
    notify();
    for (const eff of transition.effects) {
      runEffect(eff);
    }
  }

  unsubscribes.push(
    flowAdapter.onStatusChange((flowStatus) => {
      if (flowStatus.phase === 'confirming') {
        dispatch({ type: 'FLOW_SETTLED', text: flowStatus.text });
      }
    }),
  );

  for (const adapter of Object.values(adapters)) {
    unsubscribes.push(
      adapter.onInterim((text) => {
        if (
          adapter.id !== 'flowfield' &&
          adapter.id !== state.provider &&
          adapter !== activeAdapter
        ) {
          return;
        }
        dispatch({ type: 'STT_INTERIM', text, provider: adapter.id });
      }),
    );
    unsubscribes.push(
      adapter.onFinal((res) => {
        if (
          adapter.id !== 'demo' &&
          adapter.id !== 'flowfield' &&
          adapter.id !== state.provider &&
          adapter !== activeAdapter
        ) {
          return;
        }
        dispatch({
          type: 'STT_FINAL',
          text: res.text,
          confidence: res.confidence,
          audioBlobId: res.audioBlobId,
          audioBlob: res.audioBlob,
          mimeType: res.mimeType,
          provider: res.provider ?? adapter.id,
          lang: res.lang,
        });
      }),
    );
    unsubscribes.push(
      adapter.onError((err) => {
        if (adapter.id !== state.provider && adapter !== activeAdapter) return;
        dispatch({
          type: 'STT_ERROR',
          code: err.code,
          message: err.message,
          recoverable: err.recoverable,
          networkError: err.networkError,
        });
      }),
    );
  }

  unsubscribes.push(
    tts.onEnd((res) => {
      if (res.reason === 'cancelled') return;
      dispatch({ type: 'TTS_ENDED', id: res.id, reason: res.reason });
    }),
  );

  if (deps.micLevel) {
    unsubscribes.push(
      deps.micLevel.onLevel((sample) => {
        dispatch({
          type: 'MIC_LEVEL',
          level: sample.level,
          showMicHint: sample.showMicHint,
        });
      }),
    );
  }

  return {
    getState: () => state,
    dispatch,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getFlowAdapter: () => flowAdapter,
    getDemoAdapter: () => demoAdapter,
    dispose() {
      disposed = true;
      clearAllTimers();
      for (const unsub of unsubscribes) {
        unsub();
      }
      for (const adapter of Object.values(adapters)) {
        adapter.dispose?.();
      }
      tts.dispose();
      deps.micLevel?.stop();
      void wakeLock.release();
      listeners.clear();
    },
  };
}
