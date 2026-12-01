import type { SpokenLines } from '@/lib/core/types';
import type {
  SttLang,
  TtsController,
  TtsEndReason,
  TtsSpeakOptions,
  TtsSpeakResult,
} from '@/lib/voice/types';

export interface TtsDeps {
  getSynth?: () => SpeechSynthesis | null;
  createUtterance?: (text: string) => SpeechSynthesisUtterance;
  defaultRate?: number;
}

const DEFAULT_TTS_RATE = 1.05;

export function estimateTtsTimeoutMs(text: string, rate = DEFAULT_TTS_RATE): number {
  const safeRate = Math.max(0.7, Math.min(1.5, rate || DEFAULT_TTS_RATE));
  const charEstimate = Math.ceil((text.length / 8) * (1000 / safeRate));
  return Math.max(4500, Math.min(12_000, charEstimate + 2500));
}

export function pickBestTtsVoice(
  voices: readonly SpeechSynthesisVoice[],
  preferredLang: SttLang = 'hi-IN',
  preferredVoiceName?: string,
): SpeechSynthesisVoice | undefined {
  if (voices.length === 0) return undefined;

  if (preferredVoiceName) {
    const named = voices.find((v) => v.name === preferredVoiceName);
    if (named) return named;
  }

  const lower = (v: SpeechSynthesisVoice) => v.lang.toLowerCase();
  const target = preferredLang.toLowerCase();
  const prefix = target.split('-')[0] ?? 'hi';

  if (preferredLang === 'en-IN') {
    return (
      voices.find((v) => lower(v) === 'en-in') ??
      voices.find((v) => lower(v).startsWith('en')) ??
      voices.find((v) => lower(v) === 'hi-in') ??
      voices.find((v) => lower(v).startsWith('hi')) ??
      voices.find((v) => v.default) ??
      voices[0]
    );
  }

  return (
    voices.find((v) => lower(v) === target) ??
    voices.find((v) => lower(v).startsWith(prefix)) ??
    voices.find((v) => lower(v) === 'hi-in') ??
    voices.find((v) => lower(v).startsWith('hi')) ??
    voices.find((v) => lower(v) === 'en-in') ??
    voices.find((v) => lower(v).startsWith('en')) ??
    voices.find((v) => v.default) ??
    voices[0]
  );
}

export function selectTtsTextForVoices(
  spoken: SpokenLines,
  voices: readonly SpeechSynthesisVoice[],
  preferredVoiceName?: string,
): { text: string; lang: SttLang; voice?: SpeechSynthesisVoice } {
  const voice = pickBestTtsVoice(voices, 'hi-IN', preferredVoiceName);
  if (!voice) {
    // Voices list may still be populating asynchronously; hi-IN accepts Devanagari
    return { text: spoken.tts, lang: 'hi-IN' };
  }
  const vLang = voice.lang.toLowerCase();
  if (vLang.startsWith('hi')) {
    return { text: spoken.tts, lang: 'hi-IN', voice };
  }
  return {
    text: spoken.display,
    lang: vLang.startsWith('en') ? 'en-IN' : 'hi-IN',
    voice,
  };
}

function defaultGetSynth(): SpeechSynthesis | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return null;
  }
  return window.speechSynthesis;
}

function defaultCreateUtterance(text: string): SpeechSynthesisUtterance {
  return new SpeechSynthesisUtterance(text);
}

export function createTtsController(deps: TtsDeps = {}): TtsController {
  const resolveSynth = deps.getSynth ?? defaultGetSynth;
  const makeUtterance = deps.createUtterance ?? defaultCreateUtterance;
  const defaultRate = deps.defaultRate ?? DEFAULT_TTS_RATE;

  const endListeners = new Set<(result: TtsSpeakResult) => void>();

  let speakGen = 0;
  let speaking = false;
  let activeId: string | null = null;
  let activeStartedAt = 0;
  let deadlockTimer: ReturnType<typeof setTimeout> | null = null;
  let activeResolve: ((result: TtsSpeakResult) => void) | null = null;
  let activePerCallOnEnd: ((result: TtsSpeakResult) => void) | undefined;

  const clearDeadlockTimer = () => {
    if (deadlockTimer !== null) {
      clearTimeout(deadlockTimer);
      deadlockTimer = null;
    }
  };

  const getVoices = (): SpeechSynthesisVoice[] => {
    const synth = resolveSynth();
    if (!synth || typeof synth.getVoices !== 'function') return [];
    try {
      return synth.getVoices();
    } catch {
      return [];
    }
  };

  const finishActive = (
    gen: number,
    reason: TtsEndReason,
    voiceName?: string,
    voiceLang?: string,
  ) => {
    if (gen !== speakGen) return;
    clearDeadlockTimer();
    const id = activeId ?? '';
    const durationMs = Math.max(0, Math.round(Date.now() - activeStartedAt));
    speaking = false;
    activeId = null;
    const resolve = activeResolve;
    const perCallCb = activePerCallOnEnd;
    activeResolve = null;
    activePerCallOnEnd = undefined;

    const result: TtsSpeakResult = {
      id,
      reason,
      ...(voiceName ? { voiceName } : {}),
      ...(voiceLang ? { voiceLang } : {}),
      durationMs,
    };

    resolve?.(result);
    perCallCb?.(result);
    for (const cb of endListeners) {
      cb(result);
    }
  };

  const cancel = () => {
    const hadActive = speaking || activeResolve !== null;
    const prevGen = speakGen;
    const synth = resolveSynth();
    if (hadActive) {
      finishActive(prevGen, 'cancelled');
    }
    speakGen += 1;
    clearDeadlockTimer();
    speaking = false;
    activeId = null;
    try {
      synth?.cancel();
    } catch {
      // ignore synth cancel errors
    }
  };

  const speak = (
    id: string,
    text: string,
    opts: TtsSpeakOptions = {},
  ): Promise<TtsSpeakResult> => {
    cancel();
    const gen = ++speakGen;
    const synth = resolveSynth();

    if (!synth || typeof SpeechSynthesisUtterance === 'undefined' && !deps.createUtterance) {
      const result: TtsSpeakResult = {
        id,
        reason: 'unsupported',
        durationMs: 0,
      };
      opts.onEnd?.(result);
      for (const cb of endListeners) {
        cb(result);
      }
      return Promise.resolve(result);
    }

    const rate = opts.rate ?? defaultRate;
    const preferredLang = opts.lang ?? 'hi-IN';
    const voices = getVoices();
    const chosenVoice = pickBestTtsVoice(
      voices,
      preferredLang,
      opts.preferredVoiceName,
    );

    const utterance = makeUtterance(text);
    if (chosenVoice) {
      try {
        utterance.voice = chosenVoice;
      } catch {
        // Some WebViews reject assigning voice objects
      }
      utterance.lang = chosenVoice.lang || preferredLang;
    } else {
      utterance.lang = preferredLang;
    }
    utterance.rate = rate;

    const voiceName = chosenVoice?.name;
    const voiceLang = utterance.lang;
    const deadlockMs =
      opts.deadlockTimeoutMs ?? estimateTtsTimeoutMs(text, rate);

    return new Promise<TtsSpeakResult>((resolve) => {
      speaking = true;
      activeId = id;
      activeStartedAt = Date.now();
      activeResolve = resolve;
      activePerCallOnEnd = opts.onEnd;

      utterance.onend = () => {
        finishActive(gen, 'ended', voiceName, voiceLang);
      };

      utterance.onerror = () => {
        finishActive(gen, 'error', voiceName, voiceLang);
      };

      deadlockTimer = setTimeout(() => {
        if (gen !== speakGen) return;
        try {
          synth.cancel();
        } catch {
          // ignore
        }
        finishActive(gen, 'timeout', voiceName, voiceLang);
      }, deadlockMs);

      try {
        synth.speak(utterance);
      } catch {
        finishActive(gen, 'error', voiceName, voiceLang);
      }
    });
  };

  const speakLines = (
    id: string,
    spoken: SpokenLines,
    opts: Omit<TtsSpeakOptions, 'lang'> = {},
  ): Promise<TtsSpeakResult> => {
    const voices = getVoices();
    const selection = selectTtsTextForVoices(
      spoken,
      voices,
      opts.preferredVoiceName,
    );
    return speak(id, selection.text, {
      ...opts,
      lang: selection.lang,
    });
  };

  return {
    isSupported: () => resolveSynth() !== null,
    isSpeaking: () => speaking,
    getVoices,
    speak,
    speakLines,
    cancel,
    onEnd(cb) {
      endListeners.add(cb);
      return () => endListeners.delete(cb);
    },
    dispose() {
      cancel();
      endListeners.clear();
    },
  };
}

