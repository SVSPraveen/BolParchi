import { STRINGS } from '@/lib/i18n/strings';
import type {
  BrowserSpeechRecognition,
  BrowserSpeechRecognitionConstructor,
  BrowserSpeechRecognitionErrorEvent,
  BrowserSpeechRecognitionEvent,
  WindowWithSpeech,
} from '@/lib/voice/browser-types';
import { getSpeechRecognitionCtor } from '@/lib/voice/device';
import type {
  SttAdapter,
  SttError,
  SttFinalResult,
  SttLang,
  SttStartOptions,
} from '@/lib/voice/types';

export interface WebSpeechAdapterOptions {
  getConstructor?: () => BrowserSpeechRecognitionConstructor | null;
  lowConfidenceThreshold?: number;
}

const DEFAULT_LOW_CONFIDENCE_THRESHOLD = 0.5;

/**
 * Many Android/Chromium Web Speech engines emit `confidence === 0` when
 * confidence scoring is unsupported rather than meaning 0% accuracy.
 * Treat <= 0 or non-finite values as unknown (`undefined`).
 */
export function normalizeWebSpeechConfidence(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return undefined;
  }
  return Math.min(1, Number(raw.toFixed(3)));
}

function mapSpeechErrorMessage(code: string): {
  message: string;
  recoverable: boolean;
  networkError: boolean;
} {
  switch (code) {
    case 'network':
      return {
        message: STRINGS.voice.networkFallbackRecorded,
        recoverable: true,
        networkError: true,
      };
    case 'not-allowed':
    case 'service-not-allowed':
    case 'audio-capture':
      return {
        message: STRINGS.error.mic,
        recoverable: false,
        networkError: false,
      };
    case 'no-speech':
    case 'nomatch':
      return {
        message: STRINGS.spoken.s12.display,
        recoverable: true,
        networkError: false,
      };
    default:
      return {
        message: STRINGS.error.noise,
        recoverable: true,
        networkError: false,
      };
  }
}

export function createWebSpeechSttAdapter(
  options: WebSpeechAdapterOptions = {},
): SttAdapter {
  const resolveCtor =
    options.getConstructor ??
    (() =>
      getSpeechRecognitionCtor(
        typeof window !== 'undefined' ? (window as WindowWithSpeech) : undefined,
      ));
  const lowConfidenceThreshold =
    options.lowConfidenceThreshold ?? DEFAULT_LOW_CONFIDENCE_THRESHOLD;

  const interimListeners = new Set<(text: string) => void>();
  const finalListeners = new Set<(r: SttFinalResult) => void>();
  const errorListeners = new Set<(e: SttError) => void>();

  let sessionGen = 0;
  let activeRec: BrowserSpeechRecognition | null = null;
  let abortedByUser = false;
  let stoppedByUser = false;
  let retriedFallback = false;
  let useContinuous = false;
  let primaryFallbackLang: SttLang | undefined;
  let firstAttemptResult: SttFinalResult | null = null;
  let stopFallbackTimer: ReturnType<typeof setTimeout> | null = null;

  const clearStopFallbackTimer = () => {
    if (stopFallbackTimer !== null) {
      clearTimeout(stopFallbackTimer);
      stopFallbackTimer = null;
    }
  };

  const emitInterim = (text: string) => {
    for (const cb of interimListeners) {
      cb(text);
    }
  };

  const emitFinal = (res: SttFinalResult) => {
    for (const cb of finalListeners) {
      cb(res);
    }
  };

  const emitError = (err: SttError) => {
    for (const cb of errorListeners) {
      cb(err);
    }
  };

  const startAttempt = (lang: SttLang, gen: number) => {
    const Ctor = resolveCtor();
    if (!Ctor) {
      emitError({
        code: 'unsupported',
        message: STRINGS.voice.micUnsupported,
        recoverable: false,
      });
      return;
    }

    const rec = new Ctor();
    rec.lang = lang;
    rec.continuous = useContinuous;
    rec.interimResults = true;
    rec.maxAlternatives = 3;
    activeRec = rec;

    const finalByIndex = new Map<number, { text: string; confidence?: number }>();
    let latestInterim = '';
    let errorHandled = false;

    const getOrderedFinals = (): { parts: string[]; confs: number[] } => {
      const entries = [...finalByIndex.entries()].sort((a, b) => a[0] - b[0]);
      const parts: string[] = [];
      const confs: number[] = [];
      for (const [, val] of entries) {
        if (val.text) parts.push(val.text);
        if (val.confidence !== undefined) confs.push(val.confidence);
      }
      return { parts, confs };
    };

    rec.onresult = (ev: BrowserSpeechRecognitionEvent) => {
      if (sessionGen !== gen || activeRec !== rec) return;

      const interimParts: string[] = [];
      for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
        const result = ev.results.item(i);
        const alt = result?.item(0);
        if (!alt) continue;

        if (result.isFinal) {
          const cleanPart = alt.transcript.trim();
          const conf = normalizeWebSpeechConfidence(alt.confidence);
          if (cleanPart) {
            finalByIndex.set(i, { text: cleanPart, confidence: conf });
          }
        } else if (alt.transcript) {
          interimParts.push(alt.transcript);
        }
      }

      latestInterim = interimParts.join(' ').trim();
      const { parts } = getOrderedFinals();
      const displayText = [...parts, latestInterim].filter(Boolean).join(' ');
      if (displayText) {
        emitInterim(displayText);
      }
    };

    rec.onerror = (ev: BrowserSpeechRecognitionErrorEvent) => {
      if (sessionGen !== gen || activeRec !== rec) return;
      clearStopFallbackTimer();
      if (ev.error === 'aborted' && abortedByUser) {
        errorHandled = true;
        return;
      }

      errorHandled = true;
      activeRec = null;

      // If fallback attempt failed with no-speech/nomatch but first attempt had text, emit first attempt
      if (
        retriedFallback &&
        firstAttemptResult &&
        firstAttemptResult.text.trim().length > 0 &&
        (ev.error === 'no-speech' || ev.error === 'nomatch')
      ) {
        const fallbackSaved = firstAttemptResult;
        firstAttemptResult = null;
        emitFinal(fallbackSaved);
        return;
      }

      const mapped = mapSpeechErrorMessage(ev.error);
      emitError({
        code: ev.error,
        message: ev.message || mapped.message,
        recoverable: mapped.recoverable,
        networkError: mapped.networkError,
      });
    };

    rec.onend = () => {
      if (sessionGen !== gen || activeRec !== rec) return;
      clearStopFallbackTimer();
      activeRec = null;

      if (abortedByUser || errorHandled) {
        return;
      }

      const { parts, confs } = getOrderedFinals();
      const text = [
        ...parts,
        ...(latestInterim && (stoppedByUser || parts.length === 0) ? [latestInterim] : []),
      ]
        .join(' ')
        .trim();
      const confidence =
        confs.length > 0
          ? Number(
              (confs.reduce((sum, c) => sum + c, 0) / confs.length).toFixed(3),
            )
          : undefined;

      const currentResult: SttFinalResult = {
        text,
        ...(confidence !== undefined ? { confidence } : {}),
        lang,
        provider: 'webspeech',
      };

      const isEmpty = text.length === 0;
      const isExplicitLowConfidence =
        confidence !== undefined && confidence < lowConfidenceThreshold;

      if (
        (isEmpty || isExplicitLowConfidence) &&
        !stoppedByUser &&
        !retriedFallback &&
        primaryFallbackLang &&
        primaryFallbackLang !== lang
      ) {
        retriedFallback = true;
        firstAttemptResult = text ? currentResult : null;
        startAttempt(primaryFallbackLang, gen);
        return;
      }

      if (isEmpty) {
        if (firstAttemptResult && firstAttemptResult.text.trim().length > 0) {
          const saved = firstAttemptResult;
          firstAttemptResult = null;
          emitFinal(saved);
          return;
        }
        emitError({
          code: 'no-speech',
          message: STRINGS.spoken.s12.display,
          recoverable: true,
        });
        return;
      }

      if (
        firstAttemptResult &&
        firstAttemptResult.text.trim().length > 0 &&
        confidence !== undefined &&
        firstAttemptResult.confidence !== undefined &&
        firstAttemptResult.confidence > confidence
      ) {
        const saved = firstAttemptResult;
        firstAttemptResult = null;
        emitFinal(saved);
        return;
      }

      firstAttemptResult = null;
      emitFinal(currentResult);
    };

    try {
      rec.start();
    } catch (err) {
      if (sessionGen !== gen || activeRec !== rec) return;
      activeRec = null;
      const msg = err instanceof Error ? err.message : String(err);
      const isPermissionBlock = /not[-_ ]?allowed|gesture|permission/i.test(msg);
      emitError({
        code: isPermissionBlock ? 'not-allowed' : 'start-failed',
        message: msg || STRINGS.error.mic,
        recoverable: !isPermissionBlock,
      });
    }
  };

  const abortInternal = () => {
    clearStopFallbackTimer();
    sessionGen += 1;
    abortedByUser = true;
    const prev = activeRec;
    activeRec = null;
    firstAttemptResult = null;
    try {
      prev?.abort();
    } catch {
      // ignore
    }
  };

  return {
    id: 'webspeech',
    isSupported: () => resolveCtor() !== null,
    start(opts?: SttStartOptions) {
      abortInternal();
      abortedByUser = false;
      stoppedByUser = false;
      retriedFallback = false;
      firstAttemptResult = null;

      const primaryLang: SttLang = opts?.lang ?? 'hi-IN';
      useContinuous = Boolean(opts?.continuous);
      primaryFallbackLang =
        opts?.fallbackLang ?? (primaryLang !== 'en-IN' ? 'en-IN' : undefined);

      const gen = sessionGen;
      startAttempt(primaryLang, gen);
    },
    stop() {
      stoppedByUser = true;
      const rec = activeRec;
      const gen = sessionGen;
      if (!rec) return;
      clearStopFallbackTimer();
      try {
        rec.stop();
      } catch {
        // ignore if already stopped
      }
      if (activeRec === rec && sessionGen === gen) {
        stopFallbackTimer = setTimeout(() => {
          stopFallbackTimer = null;
          if (sessionGen !== gen || activeRec !== rec) return;
          try {
            rec.abort();
          } catch {
            // ignore
          }
          rec.onend?.call(rec, new Event('end'));
        }, 1500);
      }
    },
    abort() {
      abortInternal();
    },
    dispose() {
      abortInternal();
      interimListeners.clear();
      finalListeners.clear();
      errorListeners.clear();
    },
    onInterim(cb) {
      interimListeners.add(cb);
      return () => interimListeners.delete(cb);
    },
    onFinal(cb) {
      finalListeners.add(cb);
      return () => finalListeners.delete(cb);
    },
    onError(cb) {
      errorListeners.add(cb);
      return () => errorListeners.delete(cb);
    },
  };
}
