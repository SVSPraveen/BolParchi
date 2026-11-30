import type {
  FlowFieldAdapter,
  FlowFieldPhase,
  FlowFieldStatus,
  SttError,
  SttFinalResult,
  SttLang,
  SttStartOptions,
} from '@/lib/voice/types';

export interface FlowFieldOptions {
  settleDelayMs?: number;
  confirmCountdownMs?: number;
  defaultMinChars?: number;
  autoActivateOnInput?: boolean;
}

export const FLOW_SETTLE_DELAY_MS = 900;
export const FLOW_CONFIRM_COUNTDOWN_MS = 1000;
export const FLOW_MIN_CHARS = 10;

export function createFlowFieldSttAdapter(
  options: FlowFieldOptions = {},
): FlowFieldAdapter {
  const settleDelayMs = options.settleDelayMs ?? FLOW_SETTLE_DELAY_MS;
  const confirmCountdownMs = options.confirmCountdownMs ?? FLOW_CONFIRM_COUNTDOWN_MS;
  const defaultMinChars = options.defaultMinChars ?? FLOW_MIN_CHARS;
  const autoActivateOnInput = options.autoActivateOnInput ?? false;

  const interimListeners = new Set<(text: string) => void>();
  const finalListeners = new Set<(r: SttFinalResult) => void>();
  const errorListeners = new Set<(e: SttError) => void>();
  const statusListeners = new Set<(status: FlowFieldStatus) => void>();

  let textareaEl: HTMLTextAreaElement | null = null;
  let active = false;
  let activeLang: SttLang = 'hi-IN';
  let activeMinChars = defaultMinChars;
  let currentText = '';
  let lastSubmittedText: string | null = null;
  let phase: FlowFieldPhase = 'idle';
  let composing = false;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let countdownTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimers = () => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    if (countdownTimer !== null) {
      clearTimeout(countdownTimer);
      countdownTimer = null;
    }
  };

  const emitStatus = (nextPhase: FlowFieldPhase, countdownMs = 0) => {
    phase = nextPhase;
    const snapshot: FlowFieldStatus = {
      phase: nextPhase,
      text: currentText,
      countdownMs,
    };
    for (const cb of statusListeners) {
      cb(snapshot);
    }
  };

  const emitInterim = (text: string) => {
    for (const cb of interimListeners) {
      cb(text);
    }
  };

  const emitFinal = (text: string) => {
    const result: SttFinalResult = {
      text,
      lang: activeLang,
      provider: 'flowfield',
    };
    for (const cb of finalListeners) {
      cb(result);
    }
  };

  const submitNow = (): boolean => {
    clearTimers();
    const trimmed = currentText.trim();
    if (!trimmed) {
      active = false;
      emitStatus('idle', 0);
      return false;
    }
    active = false;
    lastSubmittedText = trimmed;
    emitStatus('submitted', 0);
    currentText = '';
    emitFinal(trimmed);
    return true;
  };

  const scheduleSettle = () => {
    clearTimers();
    if (!active || composing) {
      return;
    }
    const trimmed = currentText.trim();
    if (trimmed.length < activeMinChars) {
      emitStatus(trimmed.length > 0 ? 'typing' : 'idle', 0);
      return;
    }

    emitStatus('typing', 0);
    settleTimer = setTimeout(() => {
      settleTimer = null;
      if (!active || composing || currentText.trim().length < activeMinChars) {
        return;
      }
      emitStatus('confirming', confirmCountdownMs);
      countdownTimer = setTimeout(() => {
        countdownTimer = null;
        if (!active) return;
        submitNow();
      }, confirmCountdownMs);
    }, settleDelayMs);
  };

  const notifyInput = (text: string, isComposing = false) => {
    lastSubmittedText = null;
    currentText = text;
    composing = isComposing;
    if (!active && autoActivateOnInput && text.trim().length > 0) {
      active = true;
    }
    emitInterim(text);
    if (active) {
      scheduleSettle();
    }
  };

  const setMinChars = (minChars: number) => {
    activeMinChars = Math.max(1, minChars);
    if (
      active &&
      !composing &&
      !settleTimer &&
      !countdownTimer &&
      currentText.trim().length >= activeMinChars
    ) {
      scheduleSettle();
    }
  };

  const cancelPending = () => {
    clearTimers();
    emitStatus('cancelled', 0);
  };

  const attachTextarea = (textarea: HTMLTextAreaElement | null): (() => void) => {
    textareaEl = textarea;
    if (!textarea) {
      return () => undefined;
    }

    const onInput = (ev: Event) => {
      const inputEv = ev as InputEvent;
      notifyInput(textarea.value, Boolean(inputEv.isComposing));
    };
    const onCompositionStart = () => {
      composing = true;
      clearTimers();
    };
    const onCompositionUpdate = () => {
      composing = true;
    };
    const onCompositionEnd = () => {
      notifyInput(textarea.value, false);
    };

    textarea.addEventListener('input', onInput);
    textarea.addEventListener('compositionstart', onCompositionStart);
    textarea.addEventListener('compositionupdate', onCompositionUpdate);
    textarea.addEventListener('compositionend', onCompositionEnd);

    return () => {
      textarea.removeEventListener('input', onInput);
      textarea.removeEventListener('compositionstart', onCompositionStart);
      textarea.removeEventListener('compositionupdate', onCompositionUpdate);
      textarea.removeEventListener('compositionend', onCompositionEnd);
      if (textareaEl === textarea) {
        textareaEl = null;
      }
    };
  };

  return {
    id: 'flowfield',
    isSupported: () => true,
    start(opts?: SttStartOptions) {
      clearTimers();
      const wasSubmitted = phase === 'submitted';
      active = true;
      composing = false;
      activeLang = opts?.lang ?? 'hi-IN';
      activeMinChars = opts?.minChars ?? defaultMinChars;
      if (wasSubmitted) {
        currentText = '';
      }
      if (textareaEl) {
        const taVal = textareaEl.value;
        if (!(wasSubmitted && lastSubmittedText !== null && taVal.trim() === lastSubmittedText)) {
          currentText = taVal;
        }
        try {
          textareaEl.focus();
        } catch {
          // ignore focus failures in non-interactive environments
        }
      }
      if (currentText.trim().length > 0) {
        scheduleSettle();
      } else {
        emitStatus('idle', 0);
      }
    },
    stop() {
      if (!active) {
        clearTimers();
        return;
      }
      if (currentText.trim().length > 0) {
        submitNow();
      } else {
        clearTimers();
        active = false;
        emitStatus('idle', 0);
      }
    },
    abort() {
      clearTimers();
      active = false;
      composing = false;
      currentText = '';
      lastSubmittedText = null;
      emitStatus('idle', 0);
    },
    dispose() {
      clearTimers();
      active = false;
      textareaEl = null;
      interimListeners.clear();
      finalListeners.clear();
      errorListeners.clear();
      statusListeners.clear();
    },
    attachTextarea,
    notifyInput,
    setMinChars,
    cancelPending,
    submitNow,
    getText: () => currentText,
    getPhase: () => phase,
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
    onStatusChange(cb) {
      statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
  };
}

