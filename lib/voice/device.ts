import type {
  BrowserSpeechRecognitionConstructor,
  WindowWithSpeech,
} from '@/lib/voice/browser-types';
import type { WakeLockController } from '@/lib/voice/types';

export const NOISE_CONTROL_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  noiseSuppression: true,
  echoCancellation: true,
  autoGainControl: true,
};

export const HAPTIC_PATTERNS = {
  start: 20,
  stop: 40,
  error: [40, 60, 40] as number[],
} as const;

export function getSpeechRecognitionCtor(
  win?: WindowWithSpeech,
): BrowserSpeechRecognitionConstructor | null {
  const target =
    win ?? (typeof window !== 'undefined' ? (window as WindowWithSpeech) : undefined);
  if (!target) return null;
  return target.SpeechRecognition ?? target.webkitSpeechRecognition ?? null;
}

export function chooseRecorderMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

export function vibratePattern(pattern: number | number[]): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
    return false;
  }
  const userActivation = (
    navigator as Navigator & { userActivation?: { hasBeenActive?: boolean } }
  ).userActivation;
  if (userActivation && !userActivation.hasBeenActive) {
    return false;
  }
  try {
    return Boolean(navigator.vibrate(pattern));
  } catch {
    return false;
  }
}

export function triggerHaptic(kind: 'start' | 'stop' | 'error'): boolean {
  const pattern = HAPTIC_PATTERNS[kind];
  return vibratePattern(Array.isArray(pattern) ? [...pattern] : pattern);
}

export function openWhatsAppUrl(url: string): boolean {
  if (typeof window === 'undefined') return false;
  // Do not pass 'noopener' in windowFeatures because HTML spec requires window.open
  // to return null when noopener is set, which breaks popup-blocker detection.
  const opened = window.open(url, '_blank');
  if (opened) {
    try {
      opened.opener = null;
    } catch {
      // ignore cross-origin opener assignment restrictions
    }
    return true;
  }
  return false;
}

export function createWakeLockController(): WakeLockController {
  let sentinel: WakeLockSentinel | null = null;
  let active = false;
  let requestGen = 0;
  const releaseListeners = new Set<() => void>();

  const notifyRelease = () => {
    for (const cb of releaseListeners) {
      cb();
    }
  };

  const isSupported = (): boolean =>
    typeof navigator !== 'undefined' &&
    'wakeLock' in navigator &&
    typeof navigator.wakeLock?.request === 'function';

  const acquire = async (): Promise<boolean> => {
    if (!isSupported()) return false;
    if (sentinel && !sentinel.released) {
      active = true;
      return true;
    }

    const gen = ++requestGen;
    try {
      const next = await navigator.wakeLock.request('screen');
      if (gen !== requestGen) {
        // release() or a newer acquire() happened while waiting
        try {
          await next.release();
        } catch {
          // ignore
        }
        return false;
      }
      sentinel = next;
      active = !next.released;
      next.addEventListener?.('release', () => {
        if (sentinel === next) {
          sentinel = null;
          active = false;
          notifyRelease();
        }
      });
      return active;
    } catch {
      if (gen === requestGen) {
        sentinel = null;
        active = false;
      }
      return false;
    }
  };

  const release = async (): Promise<void> => {
    requestGen += 1;
    const current = sentinel;
    sentinel = null;
    active = false;
    if (!current) return;
    try {
      await current.release();
    } catch {
      // ignore if already released
    }
  };

  return {
    isSupported,
    isActive: () => active,
    acquire,
    release,
    onRelease(cb: () => void): () => void {
      releaseListeners.add(cb);
      return () => {
        releaseListeners.delete(cb);
      };
    },
  };
}

