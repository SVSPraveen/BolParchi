import type {
  BuiltOutput,
  ParsedIntent,
  PipelineInput,
  PipelineResult,
  PipelineState,
  Question,
  ReceiptCardVM,
  Reminder,
  Slip,
  SpokenLines,
  TraceEntry,
  Trade,
  VoiceActionResult,
  WorkerSettings,
} from '@/lib/core/types';

export type SttProviderId = 'flowfield' | 'webspeech' | 'recorded' | 'demo';
export type SttLang =
  | 'hi-IN'
  | 'en-IN'
  | 'te-IN'
  | 'ta-IN'
  | 'kn-IN'
  | 'ml-IN'
  | 'mr-IN'
  | 'gu-IN'
  | 'bn-IN'
  | 'pa-IN';

export interface SttStartOptions {
  lang?: SttLang;
  fallbackLang?: SttLang;
  trade?: Trade;
  minChars?: number;
  continuous?: boolean;
  demoCaseId?: string;
}

export interface SttFinalResult {
  text: string;
  confidence?: number;
  audioBlobId?: string;
  audioBlob?: Blob;
  mimeType?: string;
  lang?: SttLang;
  provider?: SttProviderId;
}

export interface SttError {
  code: string;
  message: string;
  recoverable?: boolean;
  networkError?: boolean;
}

export interface SttAdapter {
  readonly id: SttProviderId;
  start(opts?: SttStartOptions): void | Promise<void>;
  stop(): void;
  abort?(): void;
  dispose?(): void;
  isSupported?(): boolean;
  onInterim(cb: (text: string) => void): () => void;
  onFinal(cb: (r: SttFinalResult) => void): () => void;
  onError(cb: (e: SttError) => void): () => void;
}

export type FlowFieldPhase = 'idle' | 'typing' | 'confirming' | 'submitted' | 'cancelled';

export interface FlowFieldStatus {
  phase: FlowFieldPhase;
  text: string;
  countdownMs: number;
}

export interface FlowFieldAdapter extends SttAdapter {
  readonly id: 'flowfield';
  attachTextarea(textarea: HTMLTextAreaElement | null): () => void;
  notifyInput(text: string, isComposing?: boolean): void;
  setMinChars?(minChars: number): void;
  cancelPending(): void;
  submitNow(): boolean;
  getText(): string;
  getPhase(): FlowFieldPhase;
  onStatusChange(cb: (status: FlowFieldStatus) => void): () => void;
}

export interface DemoCaseEntry {
  id: string;
  title: string;
  tags: string[];
  trade: Trade;
  transcript: string;
  sttConfidence?: number;
}

export interface DemoSttAdapter extends SttAdapter {
  readonly id: 'demo';
  triggerCase(caseId: string): boolean;
  triggerTranscript(
    text: string,
    opts?: { confidence?: number; lang?: SttLang },
  ): void;
  getCases(): DemoCaseEntry[];
}

export type TtsEndReason = 'ended' | 'cancelled' | 'error' | 'timeout' | 'unsupported';

export interface TtsSpeakOptions {
  rate?: number;
  lang?: SttLang;
  preferredVoiceName?: string;
  deadlockTimeoutMs?: number;
  onEnd?: (result: TtsSpeakResult) => void;
}

export interface TtsSpeakResult {
  id: string;
  reason: TtsEndReason;
  voiceName?: string;
  voiceLang?: string;
  durationMs: number;
}

export interface TtsController {
  isSupported(): boolean;
  isSpeaking(): boolean;
  getVoices(): SpeechSynthesisVoice[];
  speak(id: string, text: string, opts?: TtsSpeakOptions): Promise<TtsSpeakResult>;
  speakLines(
    id: string,
    spoken: SpokenLines,
    opts?: Omit<TtsSpeakOptions, 'lang'>,
  ): Promise<TtsSpeakResult>;
  cancel(): void;
  onEnd(cb: (result: TtsSpeakResult) => void): () => void;
  dispose(): void;
}

export interface MicLevelSample {
  level: number;
  isNearZero: boolean;
  silentForMs: number;
  showMicHint: boolean;
}

export interface MicLevelMonitor {
  start(existingStream?: MediaStream): Promise<boolean>;
  stop(): void;
  isRunning(): boolean;
  onLevel(cb: (sample: MicLevelSample) => void): () => void;
}

export interface WakeLockController {
  isSupported(): boolean;
  isActive(): boolean;
  acquire(): Promise<boolean>;
  release(): Promise<void>;
  onRelease(cb: () => void): () => void;
}

// ============================================================================
// Session State Machine (11 states per docs/02_VOICE_UX_SPEC.md)
// ============================================================================

export type SessionStateName =
  | 'idle'
  | 'listening'
  | 'processing'
  | 'noisy_retry'
  | 'asking'
  | 'confirming'
  | 'awaiting_reply'
  | 'fixing'
  | 'sending'
  | 'sent'
  | 'offline_saved';

export type SessionTimerId =
  | 'listening_max'
  | 'listening_silence'
  | 'processing_timeout'
  | 'tts_mic_guard'
  | 'asking_timeout'
  | 'awaiting_reply_timeout'
  | 'flow_settle'
  | 'flow_countdown'
  | 'sent_toast';

export interface WhatsAppFallbackState {
  url: string;
  text: string;
  popupBlocked: boolean;
}

export interface SessionContext {
  status: SessionStateName;
  provider: SttProviderId;
  lang: SttLang;
  trade: Trade;
  settings?: WorkerSettings;
  isOnline: boolean;

  // Live capture state
  micActive: boolean;
  ttsActive: boolean;
  ttsSpeakId: string | null;
  interimText: string;
  lastReplyText?: string;
  finalTranscript: string;
  capturedConfidence?: number;
  audioBlobId?: string;
  flowPendingSubmit: boolean;
  micLevel: number;
  showMicZeroHint: boolean;
  autoMicBlocked: boolean;

  // Retry & prompt tracking
  noisyRetryCount: number;
  repromptCount: number;
  offerDemoChips: boolean;
  noiseHint: string | null;
  errorMessage: string | null;

  // Pipeline & slip state
  pipelineState?: PipelineState;
  slip?: Slip;
  question?: Question;
  card?: ReceiptCardVM;
  built?: BuiltOutput;
  spoken?: SpokenLines;
  trace: TraceEntry[];
  lastIntent?: ParsedIntent;
  lastReminder?: Reminder;

  // Action UI state
  showTapChips: boolean;
  showBigButtons: boolean;
  whatsappFallback: WhatsAppFallbackState | null;
  toastMessage: string | null;
}

export type SessionEvent =
  | { type: 'SET_ONLINE'; online: boolean }
  | { type: 'SET_PROVIDER'; provider: SttProviderId }
  | { type: 'SET_LANG'; lang: SttLang }
  | { type: 'SET_TRADE'; trade: Trade }
  | { type: 'SET_SETTINGS'; settings: WorkerSettings }
  | { type: 'MIC_PRESSED'; provider?: SttProviderId; lang?: SttLang }
  | { type: 'MIC_RELEASED' }
  | { type: 'STT_INTERIM'; text: string; provider?: SttProviderId }
  | {
      type: 'STT_FINAL';
      text: string;
      confidence?: number;
      audioBlobId?: string;
      audioBlob?: Blob;
      mimeType?: string;
      provider?: SttProviderId;
      lang?: SttLang;
    }
  | {
      type: 'STT_ERROR';
      code: string;
      message: string;
      recoverable?: boolean;
      networkError?: boolean;
    }
  | { type: 'MIC_LEVEL'; level: number; showMicHint: boolean }
  | { type: 'FLOW_TEXT_INPUT'; text: string; isComposing?: boolean }
  | { type: 'FLOW_SETTLED'; text: string }
  | { type: 'FLOW_CANCEL' }
  | { type: 'FLOW_SUBMIT_NOW'; text: string }
  | { type: 'PIPELINE_RESULT'; result: PipelineResult }
  | { type: 'PIPELINE_OFFLINE' }
  | { type: 'PIPELINE_FAILED'; message: string }
  | { type: 'VOICE_ACTION_RESULT'; result: VoiceActionResult }
  | { type: 'CHIP_SELECTED'; text: string }
  | { type: 'CONFIRM_TAPPED' }
  | { type: 'FIX_TAPPED' }
  | { type: 'CANCEL_TAPPED' }
  | { type: 'REPEAT_TAPPED' }
  | { type: 'TTS_ENDED'; id: string; reason: TtsEndReason }
  | { type: 'WHATSAPP_OPEN_SUCCEEDED' }
  | { type: 'WHATSAPP_OPEN_BLOCKED' }
  | { type: 'WHATSAPP_FALLBACK_OPENED' }
  | { type: 'WHATSAPP_FALLBACK_DISMISSED' }
  | { type: 'TIMER_EXPIRED'; timer: SessionTimerId }
  | { type: 'RESET' };

export type SessionEffect =
  | {
      type: 'START_STT';
      provider: SttProviderId;
      lang: SttLang;
      minChars?: number;
      continuous?: boolean;
    }
  | { type: 'SET_FLOW_MIN_CHARS'; minChars: number }
  | { type: 'STOP_STT' }
  | { type: 'ABORT_STT' }
  | { type: 'CANCEL_FLOW_PENDING' }
  | { type: 'SPEAK_TTS'; id: string; spoken: SpokenLines }
  | { type: 'CANCEL_TTS' }
  | { type: 'START_TIMER'; timer: SessionTimerId; ms: number }
  | { type: 'CANCEL_TIMER'; timer: SessionTimerId }
  | { type: 'CANCEL_ALL_TIMERS' }
  | { type: 'HAPTIC'; kind: 'start' | 'stop' | 'error' }
  | { type: 'WAKE_LOCK_ACQUIRE' }
  | { type: 'WAKE_LOCK_RELEASE' }
  | {
      type: 'SAVE_DRAFT_BEFORE_NETWORK';
      transcript: string;
      provider: SttProviderId;
      audioBlobId?: string;
      audioBlob?: Blob;
      mimeType?: string;
    }
  | { type: 'RUN_PIPELINE'; input: PipelineInput; mode?: 'auto' | 'rules' }
  | {
      type: 'RUN_VOICE_ACTION';
      state: PipelineState;
      utterance: string;
      preParsedIntent?: ParsedIntent;
    }
  | {
      type: 'SAVE_OFFLINE_DRAFT';
      transcript: string;
      provider: SttProviderId;
      audioBlobId?: string;
      audioBlob?: Blob;
      mimeType?: string;
    }
  | { type: 'OPEN_WHATSAPP'; url: string; text: string }
  | { type: 'SAVE_SENT_JOB'; slip: Slip; reminder?: Reminder };

export interface SessionTransition {
  state: SessionContext;
  effects: SessionEffect[];
}
