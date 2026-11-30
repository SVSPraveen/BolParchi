import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STRINGS } from '@/lib/i18n/strings';
import type {
  BrowserSpeechRecognition,
  BrowserSpeechRecognitionErrorEvent,
  BrowserSpeechRecognitionEvent,
  BrowserSpeechRecognitionResult,
} from '@/lib/voice/browser-types';
import {
  createWakeLockController,
  NOISE_CONTROL_AUDIO_CONSTRAINTS,
  triggerHaptic,
} from '@/lib/voice/device';
import { computeNormalizedRms, createMicLevelMonitor } from '@/lib/voice/mic-level';
import { createDemoSttAdapter, getDemoCases } from '@/lib/voice/stt-demo';
import { createFlowFieldSttAdapter } from '@/lib/voice/stt-flowfield';
import { createRecordedSttAdapter } from '@/lib/voice/stt-recorded';
import {
  createWebSpeechSttAdapter,
  normalizeWebSpeechConfidence,
} from '@/lib/voice/stt-webspeech';
import {
  createTtsController,
  estimateTtsTimeoutMs,
  pickBestTtsVoice,
  selectTtsTextForVoices,
} from '@/lib/voice/tts';

class FakeSpeechRecognition
  extends EventTarget
  implements BrowserSpeechRecognition
{
  static instances: FakeSpeechRecognition[] = [];

  lang = '';
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  onstart: ((this: BrowserSpeechRecognition, ev: Event) => void) | null = null;
  onaudiostart: ((this: BrowserSpeechRecognition, ev: Event) => void) | null = null;
  onsoundstart: ((this: BrowserSpeechRecognition, ev: Event) => void) | null = null;
  onspeechstart: ((this: BrowserSpeechRecognition, ev: Event) => void) | null = null;
  onspeechend: ((this: BrowserSpeechRecognition, ev: Event) => void) | null = null;
  onresult:
    | ((this: BrowserSpeechRecognition, ev: BrowserSpeechRecognitionEvent) => void)
    | null = null;
  onerror:
    | ((this: BrowserSpeechRecognition, ev: BrowserSpeechRecognitionErrorEvent) => void)
    | null = null;
  onend: ((this: BrowserSpeechRecognition, ev: Event) => void) | null = null;

  started = false;
  stopped = false;
  aborted = false;

  constructor() {
    super();
    FakeSpeechRecognition.instances.push(this);
  }

  start(): void {
    this.started = true;
    this.onstart?.call(this, new Event('start'));
  }

  stop(): void {
    this.stopped = true;
    this.onend?.call(this, new Event('end'));
  }

  abort(): void {
    this.aborted = true;
  }

  emitResult(transcript: string, confidence: number, isFinal: boolean): void {
    const alt = { transcript, confidence };
    const result: BrowserSpeechRecognitionResult = {
      isFinal,
      length: 1,
      item: () => alt,
      0: alt,
    };
    const results = {
      length: 1,
      item: () => result,
      0: result,
    };
    const ev = {
      resultIndex: 0,
      results,
    } as unknown as BrowserSpeechRecognitionEvent;
    this.onresult?.call(this, ev);
  }

  emitError(error: string, message = ''): void {
    const ev = { error, message } as unknown as BrowserSpeechRecognitionErrorEvent;
    this.onerror?.call(this, ev);
    this.onend?.call(this, new Event('end'));
  }

  emitEnd(): void {
    this.onend?.call(this, new Event('end'));
  }
}

describe('M4 Voice Adapters', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSpeechRecognition.instances = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('stt-webspeech', () => {
    it('treats confidence === 0 as undefined so valid Android Chrome transcripts are not rejected, and handles stop() trailing interim + duplicate resultIndex', () => {
      expect(normalizeWebSpeechConfidence(0)).toBeUndefined();
      expect(normalizeWebSpeechConfidence(Number.NaN)).toBeUndefined();
      expect(normalizeWebSpeechConfidence(0.8421)).toBe(0.842);

      const adapter = createWebSpeechSttAdapter({
        getConstructor: () => FakeSpeechRecognition,
      });
      const finals: Array<{ text: string; confidence?: number; lang?: string; provider?: string }> = [];
      const interims: string[] = [];
      adapter.onFinal((r) => finals.push(r));
      adapter.onInterim((t) => interims.push(t));

      adapter.start({ lang: 'hi-IN' });
      const rec = FakeSpeechRecognition.instances[0]!;
      expect(rec.lang).toBe('hi-IN');
      expect(rec.continuous).toBe(false);
      expect(rec.interimResults).toBe(true);

      rec.emitResult('Sharma ji capacitor', 0, false);
      expect(interims).toEqual(['Sharma ji capacitor']);

      rec.emitResult('Sharma ji capacitor badla 450', 0, true);
      rec.emitEnd();

      // Must NOT retry en-IN when confidence is 0 and transcript is non-empty!
      expect(FakeSpeechRecognition.instances).toHaveLength(1);
      expect(finals[0]).toEqual({
        text: 'Sharma ji capacitor badla 450',
        lang: 'hi-IN',
        provider: 'webspeech',
      });
      expect(finals[0]?.confidence).toBeUndefined();

      // Manual stop() preserves trailing unfinalized interim text
      adapter.start({ lang: 'hi-IN' });
      const rec2 = FakeSpeechRecognition.instances[1]!;
      rec2.emitResult('Sharma ji', 0, false);
      adapter.stop();
      expect(finals[1]).toEqual({
        text: 'Sharma ji',
        lang: 'hi-IN',
        provider: 'webspeech',
      });

      // Duplicate final delivery at same resultIndex does not duplicate words
      adapter.start({ lang: 'hi-IN' });
      const rec3 = FakeSpeechRecognition.instances[2]!;
      rec3.emitResult('capacitor 450', 0.9, true);
      rec3.emitResult('capacitor 450', 0.9, true);
      rec3.emitEnd();
      expect(finals[2]?.text).toBe('capacitor 450');
    });

    it('retries en-IN when hi-IN returns explicit low confidence (< 0.5) or empty result', () => {
      const adapter = createWebSpeechSttAdapter({
        getConstructor: () => FakeSpeechRecognition,
      });
      const finals: Array<{ text: string; confidence?: number; lang?: string }> = [];
      adapter.onFinal((r) => finals.push(r));

      adapter.start({ lang: 'hi-IN' });
      const hiRec = FakeSpeechRecognition.instances[0]!;
      hiRec.emitResult('capacitor something', 0.32, true);
      hiRec.emitEnd();

      expect(FakeSpeechRecognition.instances).toHaveLength(2);
      const enRec = FakeSpeechRecognition.instances[1]!;
      expect(enRec.lang).toBe('en-IN');

      enRec.emitResult('capacitor badla 450', 0.88, true);
      enRec.emitEnd();

      expect(finals).toEqual([
        {
          text: 'capacitor badla 450',
          confidence: 0.88,
          lang: 'en-IN',
          provider: 'webspeech',
        },
      ]);
    });

    it('falls back to first non-empty hi-IN transcript if en-IN retry yields no-speech', () => {
      const adapter = createWebSpeechSttAdapter({
        getConstructor: () => FakeSpeechRecognition,
      });
      const finals: Array<{ text: string; confidence?: number; lang?: string }> = [];
      const errors: Array<{ code: string }> = [];
      adapter.onFinal((r) => finals.push(r));
      adapter.onError((e) => errors.push(e));

      adapter.start({ lang: 'hi-IN' });
      const hiRec = FakeSpeechRecognition.instances[0]!;
      hiRec.emitResult('service 500', 0.41, true);
      hiRec.emitEnd();

      const enRec = FakeSpeechRecognition.instances[1]!;
      enRec.emitError('no-speech');

      expect(errors).toHaveLength(0);
      expect(finals).toHaveLength(1);
      expect(finals[0]?.text).toBe('service 500');
      expect(finals[0]?.lang).toBe('hi-IN');
    });

    it('surfaces network and permission errors accurately and suppresses aborted runs', () => {
      const adapter = createWebSpeechSttAdapter({
        getConstructor: () => FakeSpeechRecognition,
      });
      const errors: Array<{
        code: string;
        message: string;
        networkError?: boolean;
        recoverable?: boolean;
      }> = [];
      adapter.onError((e) => errors.push(e));

      adapter.start({ lang: 'hi-IN' });
      FakeSpeechRecognition.instances[0]!.emitError('network', 'offline');
      expect(errors[0]).toMatchObject({
        code: 'network',
        networkError: true,
        recoverable: true,
      });

      adapter.start({ lang: 'hi-IN' });
      FakeSpeechRecognition.instances[1]!.emitError('not-allowed');
      expect(errors[1]).toMatchObject({
        code: 'not-allowed',
        message: STRINGS.error.mic,
        recoverable: false,
      });

      // Explicit abort must not emit an error
      adapter.start({ lang: 'hi-IN' });
      const abortedRec = FakeSpeechRecognition.instances[2]!;
      adapter.abort?.();
      abortedRec.emitError('aborted');
      expect(errors).toHaveLength(2);
    });

    it('skips en-IN retry after manual stop() and recovers via fallback timer if browser never fires onend', () => {
      class HangingStopRecognition extends FakeSpeechRecognition {
        override stop(): void {
          this.stopped = true;
          // Intentionally never fires onend to simulate Android Chrome hang
        }
      }

      const adapter = createWebSpeechSttAdapter({
        getConstructor: () => HangingStopRecognition,
      });
      const finals: Array<{ text: string; confidence?: number; lang?: string }> = [];
      adapter.onFinal((r) => finals.push(r));

      // Low confidence after manual stop() must NOT open a second en-IN mic session
      adapter.start({ lang: 'hi-IN' });
      const rec1 = FakeSpeechRecognition.instances[0]!;
      rec1.emitResult('service 500', 0.3, true);
      adapter.stop();
      vi.advanceTimersByTime(1500);
      expect(FakeSpeechRecognition.instances).toHaveLength(1);
      expect(finals[0]).toMatchObject({
        text: 'service 500',
        confidence: 0.3,
        lang: 'hi-IN',
      });

      // Hanging stop() with only interim text finalizes cleanly at 1500ms
      adapter.start({ lang: 'hi-IN' });
      const rec2 = FakeSpeechRecognition.instances[1]!;
      rec2.emitResult('capacitor badla 450', 0, false);
      adapter.stop();
      expect(finals).toHaveLength(1);
      vi.advanceTimersByTime(1500);
      expect(finals[1]?.text).toBe('capacitor badla 450');
    });
  });

  describe('stt-flowfield', () => {
    it('enforces 900ms settle + 1s countdown when >= 10 chars and cancels cleanly on Ruko', () => {
      const adapter = createFlowFieldSttAdapter();
      const finals: string[] = [];
      const phases: string[] = [];
      adapter.onFinal((r) => finals.push(r.text));
      adapter.onStatusChange((s) => phases.push(s.phase));

      adapter.start();

      // Below 10 chars -> never triggers settle
      adapter.notifyInput('Sharma ji');
      vi.advanceTimersByTime(3000);
      expect(finals).toEqual([]);

      // >= 10 chars while composing -> waits until compositionend
      adapter.notifyInput('Sharma ji capacitor 450', true);
      vi.advanceTimersByTime(2000);
      expect(finals).toEqual([]);

      // Composition finished -> 900ms settle -> confirming -> 1000ms -> final
      adapter.notifyInput('Sharma ji capacitor 450', false);
      vi.advanceTimersByTime(899);
      expect(adapter.getPhase()).toBe('typing');
      vi.advanceTimersByTime(1);
      expect(adapter.getPhase()).toBe('confirming');
      expect(finals).toEqual([]);

      // User taps "Ruko" during 1s countdown -> cancels cleanly and keeps text
      vi.advanceTimersByTime(500);
      adapter.cancelPending();
      expect(adapter.getPhase()).toBe('cancelled');
      vi.advanceTimersByTime(1500);
      expect(finals).toEqual([]);
      expect(adapter.getText()).toBe('Sharma ji capacitor 450');

      // Further dictation re-arms 900ms + 1000ms and emits final
      adapter.notifyInput('Sharma ji capacitor 450, service 500');
      vi.advanceTimersByTime(900);
      expect(adapter.getPhase()).toBe('confirming');
      vi.advanceTimersByTime(1000);
      expect(finals).toEqual(['Sharma ji capacitor 450, service 500']);
      expect(phases).toContain('confirming');
      expect(phases).toContain('cancelled');
      expect(phases).toContain('submitted');
    });

    it('supports short reply minChars=1 and attachTextarea focus/events', () => {
      const adapter = createFlowFieldSttAdapter();
      const finals: string[] = [];
      adapter.onFinal((r) => finals.push(r.text));

      const listeners = new Map<string, Array<(ev: Event) => void>>();
      const focusMock = vi.fn();
      const fakeTextarea = {
        value: '',
        focus: focusMock,
        addEventListener(type: string, cb: (ev: Event) => void) {
          const list = listeners.get(type) ?? [];
          list.push(cb);
          listeners.set(type, list);
        },
        removeEventListener(type: string, cb: (ev: Event) => void) {
          const list = listeners.get(type) ?? [];
          listeners.set(
            type,
            list.filter((fn) => fn !== cb),
          );
        },
      } as unknown as HTMLTextAreaElement;

      const detach = adapter.attachTextarea(fakeTextarea);
      adapter.start({ minChars: 1 });
      expect(focusMock).toHaveBeenCalledTimes(1);

      fakeTextarea.value = '450';
      for (const fn of listeners.get('input') ?? []) {
        fn({ isComposing: false } as unknown as Event);
      }

      vi.advanceTimersByTime(1900);
      expect(finals).toEqual(['450']);

      // Subsequent start({ minChars: 1 }) must NOT re-use stale already-submitted text
      adapter.start({ minChars: 1 });
      expect(adapter.getText()).toBe('');
      adapter.stop();
      expect(finals).toEqual(['450']);

      detach();
    });

    it('auto-activates on input when autoActivateOnInput=true without prior start()', () => {
      const adapter = createFlowFieldSttAdapter({ autoActivateOnInput: true });
      const finals: string[] = [];
      adapter.onFinal((r) => finals.push(r.text));

      adapter.notifyInput('Sharma ji capacitor 450, service 500');
      vi.advanceTimersByTime(1900);
      expect(finals).toEqual(['Sharma ji capacitor 450, service 500']);
    });
  });

  describe('stt-recorded', () => {
    it('records audio with noise constraints, saves blob, and releases tracks on stop', async () => {
      const stopTrack = vi.fn();
      const fakeStream = {
        getTracks: () => [{ stop: stopTrack }],
      } as unknown as MediaStream;

      let recorderRef: {
        state: string;
        mimeType: string;
        ondataavailable: ((ev: BlobEvent) => void) | null;
        onstop: (() => void) | null;
        onerror: (() => void) | null;
        start: () => void;
        stop: () => void;
      } | null = null;

      const getUserMediaMock = vi.fn(async (c: MediaStreamConstraints) => {
        expect(c.audio).toEqual(NOISE_CONTROL_AUDIO_CONSTRAINTS);
        return fakeStream;
      });

      const saveAudioBlobMock = vi.fn(async () => 'audio-saved-1');

      const adapter = createRecordedSttAdapter({
        getUserMedia: getUserMediaMock,
        saveAudioBlob: saveAudioBlobMock,
        createRecorder: () => {
          recorderRef = {
            state: 'inactive',
            mimeType: 'audio/webm',
            ondataavailable: null,
            onstop: null,
            onerror: null,
            start() {
              this.state = 'recording';
            },
            stop() {
              this.state = 'inactive';
              this.ondataavailable?.({
                data: new Blob(['hello-audio'], { type: 'audio/webm' }),
              } as BlobEvent);
              this.onstop?.();
            },
          };
          return recorderRef as unknown as MediaRecorder;
        },
      });

      const finals: Array<{ audioBlobId?: string; mimeType?: string; text: string }> = [];
      adapter.onFinal((r) => finals.push(r));

      await adapter.start({ lang: 'hi-IN' });
      adapter.stop();
      await vi.runAllTimersAsync();

      expect(stopTrack).toHaveBeenCalledTimes(1);
      expect(saveAudioBlobMock).toHaveBeenCalledTimes(1);
      expect(finals).toHaveLength(1);
      expect(finals[0]).toMatchObject({
        text: '',
        audioBlobId: 'audio-saved-1',
        mimeType: 'audio/webm',
      });
    });

    it('cleans up late stream tracks if aborted while getUserMedia is pending', async () => {
      const stopTrack = vi.fn();
      let resolveMedia!: (s: MediaStream) => void;
      const adapter = createRecordedSttAdapter({
        getUserMedia: () =>
          new Promise<MediaStream>((resolve) => {
            resolveMedia = resolve;
          }),
        createRecorder: vi.fn() as unknown as () => MediaRecorder,
      });

      const startPromise = adapter.start();
      adapter.abort?.();
      resolveMedia({
        getTracks: () => [{ stop: stopTrack }],
      } as unknown as MediaStream);
      await startPromise;

      expect(stopTrack).toHaveBeenCalledTimes(1);
    });

    it('releases stream and emits no-speech if stop() is called while getUserMedia is pending', async () => {
      const stopTrack = vi.fn();
      let resolveMedia!: (s: MediaStream) => void;
      const createRecorderMock = vi.fn();
      const adapter = createRecordedSttAdapter({
        getUserMedia: () =>
          new Promise<MediaStream>((resolve) => {
            resolveMedia = resolve;
          }),
        createRecorder: createRecorderMock as unknown as () => MediaRecorder,
      });
      const errors: Array<{ code: string }> = [];
      adapter.onError((e) => errors.push(e));

      const startPromise = adapter.start();
      adapter.stop();
      resolveMedia({
        getTracks: () => [{ stop: stopTrack }],
      } as unknown as MediaStream);
      await startPromise;

      expect(stopTrack).toHaveBeenCalledTimes(1);
      expect(createRecorderMock).not.toHaveBeenCalled();
      expect(errors[0]?.code).toBe('no-speech');
    });
  });

  describe('stt-demo', () => {
    it('exposes golden transcript cases and triggers G01 and G09 immediately', () => {
      const cases = getDemoCases();
      expect(cases.some((c) => c.id === 'G01')).toBe(true);
      expect(cases.some((c) => c.id === 'G11')).toBe(false);

      const adapter = createDemoSttAdapter();
      const finals: Array<{ text: string; confidence?: number }> = [];
      const errors: Array<{ code: string }> = [];
      adapter.onFinal((r) => finals.push(r));
      adapter.onError((e) => errors.push(e));

      expect(adapter.triggerCase('G01')).toBe(true);
      expect(adapter.triggerCase('G09')).toBe(true);
      expect(adapter.triggerCase('MISSING')).toBe(false);

      expect(finals[0]?.text).toContain('Sharma ji');
      expect(finals[1]?.confidence).toBe(0.31);
      expect(errors[0]?.code).toBe('demo_case_not_found');
    });
  });

  describe('tts', () => {
    it('selects hi-IN voice + Devanagari when available, or en-IN + Roman fallback', () => {
      const hiVoice = { name: 'Google Hindi', lang: 'hi-IN', default: false } as SpeechSynthesisVoice;
      const enVoice = { name: 'Google Indian English', lang: 'en-IN', default: false } as SpeechSynthesisVoice;
      const usVoice = { name: 'US', lang: 'en-US', default: true } as SpeechSynthesisVoice;

      expect(pickBestTtsVoice([usVoice, enVoice, hiVoice], 'hi-IN')?.name).toBe('Google Hindi');
      expect(pickBestTtsVoice([usVoice, enVoice], 'hi-IN')?.name).toBe('Google Indian English');

      const spoken = {
        display: 'Total 2,150 rupees. Sharma ji ko bheju?',
        tts: 'कुल 2,150 रुपये। Sharma ji को भेजूँ?',
      };

      expect(selectTtsTextForVoices(spoken, [enVoice, hiVoice])).toMatchObject({
        text: spoken.tts,
        lang: 'hi-IN',
      });
      expect(selectTtsTextForVoices(spoken, [enVoice])).toMatchObject({
        text: spoken.display,
        lang: 'en-IN',
      });
    });

    it('recovers from utterance.onend deadlock via timeout, cancels previous speech, and supports barge-in', async () => {
      const cancelMock = vi.fn();
      const spokenUtterances: Array<{
        text: string;
        onend: (() => void) | null;
        onerror: (() => void) | null;
      }> = [];

      const fakeSynth = {
        getVoices: () => [{ name: 'Hindi', lang: 'hi-IN', default: true } as SpeechSynthesisVoice],
        cancel: cancelMock,
        speak: (u: SpeechSynthesisUtterance) => {
          spokenUtterances.push(u as unknown as (typeof spokenUtterances)[number]);
        },
      } as unknown as SpeechSynthesis;

      const tts = createTtsController({
        getSynth: () => fakeSynth,
        createUtterance: (text) =>
          ({ text, lang: '', rate: 1, onend: null, onerror: null }) as unknown as SpeechSynthesisUtterance,
      });

      const endEvents: Array<{ id: string; reason: string }> = [];
      tts.onEnd((r) => endEvents.push({ id: r.id, reason: r.reason }));

      // 1. Deadlock timeout triggers when browser never fires onend
      const p1 = tts.speak('s01', 'Total 2,150 rupees', { deadlockTimeoutMs: 4500 });
      expect(tts.isSpeaking()).toBe(true);
      vi.advanceTimersByTime(4500);
      const r1 = await p1;
      expect(r1.reason).toBe('timeout');
      expect(tts.isSpeaking()).toBe(false);

      // 2. Starting new speech cancels active speech (never queues)
      const p2 = tts.speak('s01-a', 'First line');
      const p3 = tts.speak('s01-b', 'Second line');
      expect(await p2).toMatchObject({ id: 's01-a', reason: 'cancelled' });

      // 3. Barge-in cancel resolves active speech immediately
      tts.cancel();
      expect(await p3).toMatchObject({ id: 's01-b', reason: 'cancelled' });
      expect(tts.isSpeaking()).toBe(false);
      expect(estimateTtsTimeoutMs('Total 100 rupees', 1.05)).toBeGreaterThanOrEqual(4500);
      expect(endEvents.some((e) => e.reason === 'timeout')).toBe(true);
    });
  });

  describe('mic-level & device helpers', () => {
    it('computes RMS and emits showMicHint after 2s of near-zero level, resetting on speech', async () => {
      expect(computeNormalizedRms(new Uint8Array([128, 128, 128, 128]))).toBe(0);
      expect(computeNormalizedRms(new Uint8Array([128, 255, 128, 1]))).toBeGreaterThan(0.5);

      let currentByte = 128; // silence
      const closeCtx = vi.fn(async () => undefined);
      const disconnectNode = vi.fn();
      const fakeCtx = {
        state: 'running',
        createAnalyser: () => ({
          fftSize: 256,
          disconnect: disconnectNode,
          getByteTimeDomainData: (arr: Uint8Array) => {
            arr.fill(currentByte);
          },
        }),
        createMediaStreamSource: () => ({
          connect: vi.fn(),
          disconnect: disconnectNode,
        }),
        close: closeCtx,
      } as unknown as AudioContext;

      const monitor = createMicLevelMonitor({
        createAudioContext: () => fakeCtx,
        sampleIntervalMs: 500,
        nearZeroDurationMs: 2000,
      });

      const samples: Array<{ showMicHint: boolean; silentForMs: number }> = [];
      monitor.onLevel((s) => samples.push({ showMicHint: s.showMicHint, silentForMs: s.silentForMs }));

      const existingStream = { getTracks: () => [] } as unknown as MediaStream;
      expect(await monitor.start(existingStream)).toBe(true);

      vi.advanceTimersByTime(1500);
      expect(samples[samples.length - 1]?.showMicHint).toBe(false);

      vi.advanceTimersByTime(500);
      expect(samples[samples.length - 1]).toEqual({
        showMicHint: true,
        silentForMs: 2000,
      });

      // Audio rises -> hint clears immediately
      currentByte = 200;
      vi.advanceTimersByTime(500);
      expect(samples[samples.length - 1]).toEqual({
        showMicHint: false,
        silentForMs: 0,
      });

      monitor.stop();
      expect(disconnectNode).toHaveBeenCalled();
      expect(closeCtx).toHaveBeenCalled();
    });

    it('guards haptics and wake-lock APIs safely across unsupported and racing states', async () => {
      // Missing navigator APIs -> safe false
      vi.stubGlobal('navigator', {});
      expect(triggerHaptic('start')).toBe(false);
      const noWake = createWakeLockController();
      expect(noWake.isSupported()).toBe(false);
      expect(await noWake.acquire()).toBe(false);

      // Present APIs
      const vibrateMock = vi.fn(() => true);
      const sentinelRelease = vi.fn(async () => undefined);
      const fakeSentinel = {
        released: false,
        release: sentinelRelease,
        addEventListener: vi.fn(),
      };
      const requestWakeLock = vi.fn(async () => fakeSentinel);
      vi.stubGlobal('navigator', {
        vibrate: vibrateMock,
        wakeLock: { request: requestWakeLock },
      });

      expect(triggerHaptic('start')).toBe(true);
      expect(vibrateMock).toHaveBeenCalledWith(20);
      expect(triggerHaptic('stop')).toBe(true);
      expect(vibrateMock).toHaveBeenCalledWith(40);
      expect(triggerHaptic('error')).toBe(true);
      expect(vibrateMock).toHaveBeenCalledWith([40, 60, 40]);

      const wake = createWakeLockController();
      expect(wake.isSupported()).toBe(true);
      expect(await wake.acquire()).toBe(true);
      expect(wake.isActive()).toBe(true);
      await wake.release();
      expect(wake.isActive()).toBe(false);
      expect(sentinelRelease).toHaveBeenCalledTimes(1);
    });
  });
});
