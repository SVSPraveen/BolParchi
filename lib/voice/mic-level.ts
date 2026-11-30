import { NOISE_CONTROL_AUDIO_CONSTRAINTS } from '@/lib/voice/device';
import type { MicLevelMonitor, MicLevelSample } from '@/lib/voice/types';

export interface MicLevelDeps {
  createAudioContext?: () => AudioContext | null;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  sampleIntervalMs?: number;
  silenceThreshold?: number;
  nearZeroDurationMs?: number;
  nowMs?: () => number;
}

export const MIC_NEAR_ZERO_THRESHOLD = 0.02;
export const MIC_NEAR_ZERO_DURATION_MS = 2000;
export const MIC_SAMPLE_INTERVAL_MS = 100;

export function computeNormalizedRms(timeDomainBytes: Uint8Array): number {
  if (timeDomainBytes.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < timeDomainBytes.length; i += 1) {
    const centered = (timeDomainBytes[i]! - 128) / 128;
    sumSq += centered * centered;
  }
  const rms = Math.sqrt(sumSq / timeDomainBytes.length);
  return Math.max(0, Math.min(1, Number(rms.toFixed(4))));
}

interface WindowWithWebkitAudio extends Window {
  webkitAudioContext?: typeof AudioContext;
}

function defaultCreateAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as WindowWithWebkitAudio;
  const Ctor = window.AudioContext ?? w.webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

export function createMicLevelMonitor(deps: MicLevelDeps = {}): MicLevelMonitor {
  const sampleIntervalMs = deps.sampleIntervalMs ?? MIC_SAMPLE_INTERVAL_MS;
  const silenceThreshold = deps.silenceThreshold ?? MIC_NEAR_ZERO_THRESHOLD;
  const nearZeroDurationMs = deps.nearZeroDurationMs ?? MIC_NEAR_ZERO_DURATION_MS;
  const getNow = deps.nowMs ?? (() => Date.now());

  const listeners = new Set<(sample: MicLevelSample) => void>();

  let running = false;
  let startGen = 0;
  let audioCtx: AudioContext | null = null;
  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let analyser: AnalyserNode | null = null;
  let ownedStream: MediaStream | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let silentForMs = 0;
  let lastSampleAt = 0;

  const stop = () => {
    startGen += 1;
    running = false;
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    try {
      sourceNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      analyser?.disconnect();
    } catch {
      // ignore
    }
    sourceNode = null;
    analyser = null;

    const ctx = audioCtx;
    audioCtx = null;
    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => undefined);
    }

    if (ownedStream) {
      for (const track of ownedStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      ownedStream = null;
    }

    silentForMs = 0;
  };

  const start = async (existingStream?: MediaStream): Promise<boolean> => {
    stop();
    const gen = ++startGen;

    const createCtx = deps.createAudioContext ?? defaultCreateAudioContext;
    const ctx = createCtx();
    if (!ctx) return false;

    let stream = existingStream ?? null;
    let acquiredOwnStream = false;

    if (!stream) {
      const requestUserMedia =
        deps.getUserMedia ??
        ((c: MediaStreamConstraints) => navigator.mediaDevices?.getUserMedia(c));
      if (!requestUserMedia) {
        void ctx.close().catch(() => undefined);
        return false;
      }
      try {
        stream = await requestUserMedia({ audio: NOISE_CONTROL_AUDIO_CONSTRAINTS });
        acquiredOwnStream = true;
      } catch {
        void ctx.close().catch(() => undefined);
        return false;
      }
    }

    if (gen !== startGen) {
      if (acquiredOwnStream) {
        for (const t of stream.getTracks()) t.stop();
      }
      void ctx.close().catch(() => undefined);
      return false;
    }

    try {
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        await ctx.resume();
      }
      if (gen !== startGen) {
        if (acquiredOwnStream) {
          for (const t of stream.getTracks()) t.stop();
        }
        void ctx.close().catch(() => undefined);
        return false;
      }

      const nextAnalyser = ctx.createAnalyser();
      nextAnalyser.fftSize = 256;
      const nextSource = ctx.createMediaStreamSource(stream);
      nextSource.connect(nextAnalyser);

      audioCtx = ctx;
      analyser = nextAnalyser;
      sourceNode = nextSource;
      ownedStream = acquiredOwnStream ? stream : null;
      running = true;
      silentForMs = 0;
      lastSampleAt = getNow();

      const buffer = new Uint8Array(nextAnalyser.fftSize);

      pollTimer = setInterval(() => {
        if (!running || !analyser) return;
        const now = getNow();
        const dt = Math.max(0, now - lastSampleAt);
        lastSampleAt = now;

        analyser.getByteTimeDomainData(buffer);
        const level = computeNormalizedRms(buffer);
        const isNearZero = level <= silenceThreshold;
        silentForMs = isNearZero ? silentForMs + dt : 0;

        const sample: MicLevelSample = {
          level,
          isNearZero,
          silentForMs,
          showMicHint: silentForMs >= nearZeroDurationMs,
        };
        for (const cb of listeners) {
          cb(sample);
        }
      }, sampleIntervalMs);

      return true;
    } catch {
      if (acquiredOwnStream) {
        for (const t of stream.getTracks()) t.stop();
      }
      void ctx.close().catch(() => undefined);
      return false;
    }
  };

  return {
    start,
    stop,
    isRunning: () => running,
    onLevel(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

