import { STRINGS } from '@/lib/i18n/strings';
import {
  chooseRecorderMimeType,
  NOISE_CONTROL_AUDIO_CONSTRAINTS,
} from '@/lib/voice/device';
import type {
  SttAdapter,
  SttError,
  SttFinalResult,
  SttLang,
  SttStartOptions,
} from '@/lib/voice/types';

export interface RecordedSttDeps {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  createRecorder?: (stream: MediaStream, mimeType?: string) => MediaRecorder;
  saveAudioBlob?: (blob: Blob, mimeType: string) => Promise<string>;
  transcribeAudio?: (blob: Blob, mimeType: string, lang: SttLang) => Promise<string | null>;
  timesliceMs?: number;
}

function defaultId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `audio-${crypto.randomUUID()}`;
  }
  return `audio-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createRecordedSttAdapter(deps: RecordedSttDeps = {}): SttAdapter {
  const interimListeners = new Set<(text: string) => void>();
  const finalListeners = new Set<(r: SttFinalResult) => void>();
  const errorListeners = new Set<(e: SttError) => void>();

  let sessionGen = 0;
  let activeStream: MediaStream | null = null;
  let activeRecorder: MediaRecorder | null = null;
  let activeLang: SttLang = 'hi-IN';
  let aborted = false;
  let stopRequested = false;
  let chunks: Blob[] = [];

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

  const releaseTracks = (stream: MediaStream | null) => {
    if (!stream) return;
    try {
      for (const track of stream.getTracks()) {
        track.stop();
      }
    } catch {
      // ignore cleanup failures
    }
  };

  const cleanupMedia = () => {
    const rec = activeRecorder;
    activeRecorder = null;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        // ignore
      }
    }
    releaseTracks(activeStream);
    activeStream = null;
  };

  const isSupported = (): boolean => {
    if (deps.getUserMedia && deps.createRecorder) return true;
    return (
      typeof MediaRecorder !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia)
    );
  };

  const start = async (opts?: SttStartOptions): Promise<void> => {
    sessionGen += 1;
    const gen = sessionGen;
    aborted = false;
    stopRequested = false;
    activeLang = opts?.lang ?? 'hi-IN';
    chunks = [];
    cleanupMedia();

    if (!isSupported()) {
      emitError({
        code: 'unsupported',
        message: STRINGS.voice.micUnsupported,
        recoverable: false,
      });
      return;
    }

    const requestUserMedia =
      deps.getUserMedia ??
      ((constraints: MediaStreamConstraints) =>
        navigator.mediaDevices.getUserMedia(constraints));

    let stream: MediaStream;
    try {
      stream = await requestUserMedia({
        audio: NOISE_CONTROL_AUDIO_CONSTRAINTS,
      });
    } catch (err) {
      if (sessionGen !== gen || aborted) return;
      const errName = err instanceof Error ? err.name : '';
      const isDenied =
        errName === 'NotAllowedError' ||
        errName === 'PermissionDeniedError' ||
        errName === 'SecurityError';
      emitError({
        code: isDenied ? 'not-allowed' : 'audio-capture',
        message: STRINGS.error.mic,
        recoverable: false,
      });
      return;
    }

    if (sessionGen !== gen || aborted) {
      releaseTracks(stream);
      return;
    }

    if (stopRequested) {
      releaseTracks(stream);
      emitError({
        code: 'no-speech',
        message: STRINGS.spoken.s12.display,
        recoverable: true,
      });
      return;
    }

    activeStream = stream;
    const preferredMime = chooseRecorderMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = deps.createRecorder
        ? deps.createRecorder(stream, preferredMime)
        : preferredMime
          ? new MediaRecorder(stream, { mimeType: preferredMime })
          : new MediaRecorder(stream);
    } catch {
      releaseTracks(stream);
      activeStream = null;
      emitError({
        code: 'recorder-init-failed',
        message: STRINGS.voice.recordingFailed,
        recoverable: false,
      });
      return;
    }

    activeRecorder = recorder;

    recorder.ondataavailable = (ev: BlobEvent) => {
      if (sessionGen !== gen || aborted) return;
      if (ev.data && ev.data.size > 0) {
        chunks.push(ev.data);
      }
    };

    recorder.onerror = () => {
      releaseTracks(stream);
      if (activeStream === stream) activeStream = null;
      if (activeRecorder === recorder) activeRecorder = null;
      if (sessionGen !== gen || aborted) return;
      emitError({
        code: 'recording-error',
        message: STRINGS.voice.recordingFailed,
        recoverable: true,
      });
    };

    recorder.onstop = () => {
      releaseTracks(stream);
      if (activeStream === stream) activeStream = null;
      if (activeRecorder === recorder) activeRecorder = null;
      if (sessionGen !== gen || aborted) return;

      const mimeType = recorder.mimeType || preferredMime || 'audio/webm';
      const blob = new Blob(chunks, { type: mimeType });
      chunks = [];

      if (blob.size === 0) {
        emitError({
          code: 'no-speech',
          message: STRINGS.spoken.s12.display,
          recoverable: true,
        });
        return;
      }

      void (async () => {
        let audioBlobId = defaultId();
        if (deps.saveAudioBlob) {
          try {
            audioBlobId = await deps.saveAudioBlob(blob, mimeType);
          } catch {
            // Keep generated fallback id; caller still receives audioBlob
          }
        }
        let transcribedText = '';
        if (deps.transcribeAudio) {
          try {
            transcribedText = (await deps.transcribeAudio(blob, mimeType, activeLang)) ?? '';
          } catch {
            transcribedText = '';
          }
        }
        if (sessionGen !== gen || aborted) return;
        emitFinal({
          text: transcribedText.trim(),
          audioBlobId,
          audioBlob: blob,
          mimeType,
          lang: activeLang,
          provider: 'recorded',
        });
      })();
    };

    try {
      recorder.start(deps.timesliceMs ?? 250);
    } catch {
      releaseTracks(stream);
      activeStream = null;
      activeRecorder = null;
      emitError({
        code: 'recording-start-failed',
        message: STRINGS.voice.recordingFailed,
        recoverable: false,
      });
    }
  };

  return {
    id: 'recorded',
    isSupported,
    start,
    stop() {
      stopRequested = true;
      const rec = activeRecorder;
      if (rec && rec.state !== 'inactive') {
        try {
          rec.stop();
          return;
        } catch {
          // fall through to cleanup
        }
      }
      releaseTracks(activeStream);
      activeStream = null;
    },
    abort() {
      sessionGen += 1;
      aborted = true;
      chunks = [];
      cleanupMedia();
    },
    dispose() {
      sessionGen += 1;
      aborted = true;
      chunks = [];
      cleanupMedia();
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

