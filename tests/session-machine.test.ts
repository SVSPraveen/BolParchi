import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import goldenCases from '@/data/golden_cases.json';
import type { PipelineResult } from '@/lib/core/types';
import { runPipeline, runVoiceAction } from '@/lib/core/pipeline';
import { STRINGS } from '@/lib/i18n/strings';
import {
  createInitialSessionState,
  createVoiceSessionDriver,
  reduceSession,
  SESSION_TIMINGS,
} from '@/lib/voice/session-machine';
import type {
  SttAdapter,
  SttError,
  SttFinalResult,
  SttProviderId,
  TtsController,
  TtsSpeakOptions,
  TtsSpeakResult,
} from '@/lib/voice/types';

const FIXED_NOW = goldenCases._meta.fixedNow;
const SETTINGS = goldenCases._meta.settings;

function createMockSttAdapter(id: SttProviderId): SttAdapter & {
  startMock: ReturnType<typeof vi.fn>;
  stopMock: ReturnType<typeof vi.fn>;
  abortMock: ReturnType<typeof vi.fn>;
  emitInterim: (t: string) => void;
  emitFinal: (r: SttFinalResult) => void;
  emitError: (e: SttError) => void;
} {
  const interims = new Set<(t: string) => void>();
  const finals = new Set<(r: SttFinalResult) => void>();
  const errors = new Set<(e: SttError) => void>();

  const startMock = vi.fn();
  const stopMock = vi.fn();
  const abortMock = vi.fn();

  return {
    id,
    startMock,
    stopMock,
    abortMock,
    isSupported: () => true,
    start(opts) {
      startMock(opts);
    },
    stop() {
      stopMock();
    },
    abort() {
      abortMock();
    },
    onInterim(cb) {
      interims.add(cb);
      return () => interims.delete(cb);
    },
    onFinal(cb) {
      finals.add(cb);
      return () => finals.delete(cb);
    },
    onError(cb) {
      errors.add(cb);
      return () => errors.delete(cb);
    },
    emitInterim(t: string) {
      for (const cb of interims) cb(t);
    },
    emitFinal(r: SttFinalResult) {
      for (const cb of finals) cb(r);
    },
    emitError(e: SttError) {
      for (const cb of errors) cb(e);
    },
  };
}

function createMockTts(): TtsController & {
  speakMock: ReturnType<typeof vi.fn>;
  cancelMock: ReturnType<typeof vi.fn>;
  finishCurrent: (reason?: TtsSpeakResult['reason']) => void;
  activeId: () => string | null;
} {
  const endListeners = new Set<(r: TtsSpeakResult) => void>();
  let currentId: string | null = null;
  let currentResolve: ((r: TtsSpeakResult) => void) | null = null;

  const speakMock = vi.fn();
  const cancelMock = vi.fn();

  const finishCurrent = (reason: TtsSpeakResult['reason'] = 'ended') => {
    if (!currentId) return;
    const id = currentId;
    const resolve = currentResolve;
    currentId = null;
    currentResolve = null;
    const res: TtsSpeakResult = { id, reason, durationMs: 200 };
    resolve?.(res);
    for (const cb of endListeners) cb(res);
  };

  return {
    speakMock,
    cancelMock,
    finishCurrent,
    activeId: () => currentId,
    isSupported: () => true,
    isSpeaking: () => currentId !== null,
    getVoices: () => [],
    speak(id: string, text: string, opts?: TtsSpeakOptions) {
      speakMock(id, text, opts);
      if (currentId) finishCurrent('cancelled');
      currentId = id;
      return new Promise<TtsSpeakResult>((resolve) => {
        currentResolve = resolve;
      });
    },
    speakLines(id, spoken, opts) {
      return this.speak(id, spoken.tts, opts);
    },
    cancel() {
      cancelMock();
      finishCurrent('cancelled');
    },
    onEnd(cb) {
      endListeners.add(cb);
      return () => endListeners.delete(cb);
    },
    dispose() {
      this.cancel();
      endListeners.clear();
    },
  };
}

describe('M4 Session State Machine & Driver', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('Pure reducer transitions & edge cases', () => {
    it('enforces 300ms TTS->mic guard, barge-in cancel, 6s reply timeout, and 30s/1.5s listening limits', () => {
      const s0 = createInitialSessionState({ provider: 'webspeech', trade: 'ac' });
      expect(s0.status).toBe('idle');

      // 1. idle -> listening (starts 30s hard stop)
      const t1 = reduceSession(s0, { type: 'MIC_PRESSED' });
      expect(t1.state.status).toBe('listening');
      expect(t1.state.micActive).toBe(true);
      expect(t1.effects).toContainEqual({
        type: 'START_TIMER',
        timer: 'listening_max',
        ms: 30_000,
      });

      // 2. Interim text in main listening does NOT prematurely cut off on 1.5s breath pauses
      const t2 = reduceSession(t1.state, {
        type: 'STT_INTERIM',
        text: 'Sharma ji capacitor 450',
      });
      expect(
        t2.effects.some(
          (e) => e.type === 'START_TIMER' && e.timer === 'listening_silence',
        ),
      ).toBe(false);

      // In reply mode (`awaiting_reply`), non-empty interim text arms 1.5s silence finish timer
      const tReplyInterim = reduceSession(
        { ...t1.state, status: 'awaiting_reply' },
        { type: 'STT_INTERIM', text: 'service 600 karo' },
      );
      expect(tReplyInterim.effects).toContainEqual({
        type: 'START_TIMER',
        timer: 'listening_silence',
        ms: 1_500,
      });

      const tSilence = reduceSession(tReplyInterim.state, {
        type: 'TIMER_EXPIRED',
        timer: 'listening_silence',
      });
      expect(tSilence.state.micActive).toBe(false);
      expect(tSilence.effects).toContainEqual({ type: 'STOP_STT' });

      // 3. Also test 30s hard stop while mic is active
      const tHardStop = reduceSession(t1.state, {
        type: 'TIMER_EXPIRED',
        timer: 'listening_max',
      });
      expect(tHardStop.state.micActive).toBe(false);
      expect(tHardStop.effects).toContainEqual({ type: 'STOP_STT' });

      // 4. STT_FINAL -> saves draft before network + enters processing + 6s fallback timer
      const t3 = reduceSession(t1.state, {
        type: 'STT_FINAL',
        text: goldenCases.cases[0]!.transcript!,
      });
      expect(t3.state.status).toBe('processing');
      expect(t3.effects.some((e) => e.type === 'SAVE_DRAFT_BEFORE_NETWORK')).toBe(true);
      expect(t3.effects).toContainEqual({
        type: 'START_TIMER',
        timer: 'processing_timeout',
        ms: 6_000,
      });

      // 5. Processing timeout at 6s triggers deterministic rules fallback
      const tProcTimeout = reduceSession(t3.state, {
        type: 'TIMER_EXPIRED',
        timer: 'processing_timeout',
      });
      expect(tProcTimeout.effects).toContainEqual({
        type: 'RUN_PIPELINE',
        input: {
          transcript: goldenCases.cases[0]!.transcript!,
          provider: 'webspeech',
          lang: 'hi-IN',
          trade: 'ac',
        },
        mode: 'rules',
      });

      // 6. Barge-in during confirming TTS immediately cancels TTS and opens mic in awaiting_reply
      const confirmingState = {
        ...t3.state,
        status: 'confirming' as const,
        ttsActive: true,
        ttsSpeakId: 's01-check',
        spoken: {
          display: 'Total 2,150 rupees. Sharma ji ko bheju?',
          tts: 'कुल 2,150 रुपये। Sharma ji को भेजूँ?',
        },
      };
      const tBarge = reduceSession(confirmingState, { type: 'MIC_PRESSED' });
      expect(tBarge.state.status).toBe('awaiting_reply');
      expect(tBarge.state.ttsActive).toBe(false);
      expect(tBarge.state.micActive).toBe(true);
      expect(tBarge.effects).toContainEqual({ type: 'CANCEL_TTS' });
      expect(tBarge.effects).toContainEqual({
        type: 'START_STT',
        provider: 'webspeech',
        lang: 'hi-IN',
        minChars: 1,
      });

      // 7. Normal TTS_ENDED in confirming waits 300ms BEFORE entering awaiting_reply & opening mic
      const tTtsEnd = reduceSession(confirmingState, {
        type: 'TTS_ENDED',
        id: 's01-check',
        reason: 'ended',
      });
      expect(tTtsEnd.state.status).toBe('confirming');
      expect(tTtsEnd.state.micActive).toBe(false);
      expect(tTtsEnd.effects).toEqual([
        { type: 'START_TIMER', timer: 'tts_mic_guard', ms: 300 },
      ]);

      const tGuardDone = reduceSession(tTtsEnd.state, {
        type: 'TIMER_EXPIRED',
        timer: 'tts_mic_guard',
      });
      expect(tGuardDone.state.status).toBe('awaiting_reply');
      expect(tGuardDone.state.micActive).toBe(true);
      expect(tGuardDone.effects).toContainEqual({
        type: 'START_TIMER',
        timer: 'awaiting_reply_timeout',
        ms: 6_000,
      });

      // 8. 6s reply timeout -> shows big buttons & re-prompts once with S10, then stops looping
      const tReprompt1 = reduceSession(tGuardDone.state, {
        type: 'TIMER_EXPIRED',
        timer: 'awaiting_reply_timeout',
      });
      expect(tReprompt1.state.showBigButtons).toBe(true);
      expect(tReprompt1.state.repromptCount).toBe(1);
      expect(tReprompt1.effects).toContainEqual({
        type: 'SPEAK_TTS',
        id: 'reprompt-s10',
        spoken: STRINGS.spoken.s10,
      });

      const tRepromptDone = reduceSession(tReprompt1.state, {
        type: 'TTS_ENDED',
        id: 'reprompt-s10',
        reason: 'ended',
      });
      const tGuard2 = reduceSession(tRepromptDone.state, {
        type: 'TIMER_EXPIRED',
        timer: 'tts_mic_guard',
      });
      const tReprompt2 = reduceSession(tGuard2.state, {
        type: 'TIMER_EXPIRED',
        timer: 'awaiting_reply_timeout',
      });
      expect(tReprompt2.state.micActive).toBe(false);
      expect(tReprompt2.state.showBigButtons).toBe(true);
      expect(tReprompt2.effects.some((e) => e.type === 'SPEAK_TTS')).toBe(false);
    });

    it('routes offline Web Speech network error to recorded STT and saves offline_saved draft with S09', () => {
      const s0 = createInitialSessionState({
        provider: 'webspeech',
        isOnline: false,
      });
      const tListen = reduceSession(s0, { type: 'MIC_PRESSED' });

      // Web Speech emits `network` error when offline -> switches to `recorded`
      const tNetErr = reduceSession(tListen.state, {
        type: 'STT_ERROR',
        code: 'network',
        message: 'offline',
        networkError: true,
      });
      expect(tNetErr.state.status).toBe('listening');
      expect(tNetErr.state.provider).toBe('recorded');
      expect(tNetErr.state.micActive).toBe(true);
      expect(tNetErr.effects).toContainEqual({
        type: 'START_STT',
        provider: 'recorded',
        lang: 'hi-IN',
      });

      // Recorded STT finishes with audioBlobId while offline -> offline_saved + S09 -> idle
      const tFinal = reduceSession(tNetErr.state, {
        type: 'STT_FINAL',
        text: '',
        audioBlobId: 'audio-offline-1',
        provider: 'recorded',
      });
      expect(tFinal.state.status).toBe('offline_saved');
      expect(tFinal.state.toastMessage).toBe(STRINGS.offline.pill);
      expect(tFinal.effects).toContainEqual({
        type: 'SAVE_OFFLINE_DRAFT',
        transcript: '',
        provider: 'recorded',
        audioBlobId: 'audio-offline-1',
      });
      expect(tFinal.effects).toContainEqual({
        type: 'SPEAK_TTS',
        id: 's09-offline',
        spoken: STRINGS.spoken.s09,
      });

      const tDone = reduceSession(tFinal.state, {
        type: 'TTS_ENDED',
        id: 's09-offline',
        reason: 'ended',
      });
      expect(tDone.state.status).toBe('idle');
    });

    it('handles max-2 noisy_retry with S02 -> listening and offers Demo chips + hint on 3rd failure', () => {
      let state = createInitialSessionState({ provider: 'webspeech', trade: 'ac' });
      const noiseResult = {
        exit: 'needs_repeat' as const,
        state: {
          now: FIXED_NOW,
          tz: 'Asia/Kolkata' as const,
          input: { transcript: '[noise]', provider: 'webspeech' },
          trace: [],
        },
        spoken: STRINGS.spoken.s02,
        trace: [],
        totalMs: 5,
        usedFallback: false,
        engine: 'plain' as const,
      };

      // Attempt 1 fails -> noisy_retry #1 -> TTS ends -> 300ms -> listening
      state = reduceSession(state, { type: 'MIC_PRESSED' }).state;
      state = reduceSession(state, { type: 'STT_FINAL', text: 'ka noise' }).state;
      let tr = reduceSession(state, { type: 'PIPELINE_RESULT', result: noiseResult });
      expect(tr.state.status).toBe('noisy_retry');
      expect(tr.state.noisyRetryCount).toBe(1);
      expect(tr.state.spoken?.display).toBe(STRINGS.spoken.s02.display);

      tr = reduceSession(tr.state, {
        type: 'TTS_ENDED',
        id: tr.state.ttsSpeakId!,
        reason: 'ended',
      });
      tr = reduceSession(tr.state, { type: 'TIMER_EXPIRED', timer: 'tts_mic_guard' });
      expect(tr.state.status).toBe('listening');

      // Attempt 2 fails -> noisy_retry #2 (alt S02) -> TTS ends -> 300ms -> listening
      tr = reduceSession(tr.state, { type: 'STT_FINAL', text: 'noise again' });
      tr = reduceSession(tr.state, { type: 'PIPELINE_RESULT', result: noiseResult });
      expect(tr.state.status).toBe('noisy_retry');
      expect(tr.state.noisyRetryCount).toBe(2);
      expect(tr.state.spoken?.display).toBe(STRINGS.spoken.s02.altDisplay);

      tr = reduceSession(tr.state, {
        type: 'TTS_ENDED',
        id: tr.state.ttsSpeakId!,
        reason: 'ended',
      });
      tr = reduceSession(tr.state, { type: 'TIMER_EXPIRED', timer: 'tts_mic_guard' });
      expect(tr.state.status).toBe('listening');

      // Attempt 3 fails -> stops retrying, returns to idle offering Demo chips + hint
      tr = reduceSession(tr.state, { type: 'STT_FINAL', text: 'still noise' });
      tr = reduceSession(tr.state, { type: 'PIPELINE_RESULT', result: noiseResult });
      expect(tr.state.status).toBe('idle');
      expect(tr.state.noisyRetryCount).toBe(3);
      expect(tr.state.offerDemoChips).toBe(true);
      expect(tr.state.noiseHint).toBe(STRINGS.voice.noisyGiveUpHint);
    });

    it('handles Flow Speech Box 900ms + 1s settle and Ruko cancel cleanly in the reducer', () => {
      let state = createInitialSessionState({ provider: 'flowfield', trade: 'ac' });
      state = reduceSession(state, { type: 'MIC_PRESSED' }).state;

      // < 10 chars does not start settle
      let tr = reduceSession(state, { type: 'FLOW_TEXT_INPUT', text: 'Sharma ji' });
      expect(tr.effects.some((e) => e.type === 'START_TIMER' && e.timer === 'flow_settle')).toBe(
        false,
      );

      // >= 10 chars starts 900ms settle
      tr = reduceSession(tr.state, {
        type: 'FLOW_TEXT_INPUT',
        text: 'Sharma ji capacitor 450, service 500',
      });
      expect(tr.effects).toContainEqual({
        type: 'START_TIMER',
        timer: 'flow_settle',
        ms: SESSION_TIMINGS.flowSettleMs,
      });

      // 900ms expires -> flowPendingSubmit=true + 1s countdown
      tr = reduceSession(tr.state, { type: 'TIMER_EXPIRED', timer: 'flow_settle' });
      expect(tr.state.flowPendingSubmit).toBe(true);
      expect(tr.effects).toContainEqual({
        type: 'START_TIMER',
        timer: 'flow_countdown',
        ms: SESSION_TIMINGS.flowCountdownMs,
      });

      // Worker taps Ruko -> cancels countdown & preserves text
      tr = reduceSession(tr.state, { type: 'FLOW_CANCEL' });
      expect(tr.state.flowPendingSubmit).toBe(false);
      expect(tr.state.interimText).toBe('Sharma ji capacitor 450, service 500');
      expect(tr.effects).toContainEqual({
        type: 'CANCEL_TIMER',
        timer: 'flow_countdown',
      });

      // Manual submit or next settle+countdown transitions to processing
      tr = reduceSession(tr.state, {
        type: 'FLOW_SUBMIT_NOW',
        text: 'Sharma ji capacitor 450, service 500',
      });
      expect(tr.state.status).toBe('processing');
      expect(tr.effects.some((e) => e.type === 'RUN_PIPELINE')).toBe(true);
    });

    it('keeps auto-mic block fallback usable when browser blocks SpeechRecognition after TTS', () => {
      const state = {
        ...createInitialSessionState({ provider: 'webspeech' }),
        status: 'awaiting_reply' as const,
        micActive: true,
      };
      const tr = reduceSession(state, {
        type: 'STT_ERROR',
        code: 'not-allowed',
        message: 'User gesture required',
      });
      expect(tr.state.status).toBe('awaiting_reply');
      expect(tr.state.micActive).toBe(false);
      expect(tr.state.autoMicBlocked).toBe(true);
      expect(tr.state.showBigButtons).toBe(true);
      expect(tr.state.errorMessage).toBe(STRINGS.voice.autoMicBlockedHint);
    });
  });

  describe('Full driver integration with core pipeline & voice-action loop', () => {
    it('executes hero flow -> "Nahi, service 600 karo" (fix beats cancel) -> "Haan bhejo" -> popup-blocker fallback -> sent -> idle', async () => {
      const wsAdapter = createMockSttAdapter('webspeech');
      const tts = createMockTts();
      const saveDraftSpy = vi.fn();
      const saveSentSpy = vi.fn();
      const hapticSpy = vi.fn(() => true);

      let allowPopup = false;
      const openWhatsAppSpy = vi.fn(() => allowPopup);

      const driver = createVoiceSessionDriver({
        initialState: { provider: 'webspeech', trade: 'ac', settings: SETTINGS },
        adapters: { webspeech: wsAdapter },
        tts,
        haptic: hapticSpy,
        saveDraftBeforeNetwork: saveDraftSpy,
        saveSentJob: saveSentSpy,
        openWhatsApp: openWhatsAppSpy,
        processTranscript: (input, opts) =>
          runPipeline(input, { now: FIXED_NOW, settings: SETTINGS, mode: opts?.mode ?? 'rules' }),
        applyReply: (pState, utt, opts) =>
          runVoiceAction(pState, utt, {
            now: FIXED_NOW,
            settings: SETTINGS,
            preParsedIntent: opts?.preParsedIntent,
          }),
      });

      // 1. Start listening and speak G01 hero sentence
      driver.dispatch({ type: 'MIC_PRESSED' });
      expect(driver.getState().status).toBe('listening');
      expect(wsAdapter.startMock).toHaveBeenCalledTimes(1);

      wsAdapter.emitFinal({
        text: goldenCases.cases[0]!.transcript!,
        provider: 'webspeech',
        lang: 'hi-IN',
      });

      // Wait for async runPipeline to resolve
      await vi.advanceTimersByTimeAsync(0);
      expect(saveDraftSpy).toHaveBeenCalledTimes(1);
      expect(driver.getState().status).toBe('confirming');
      expect(driver.getState().slip?.total).toBe(2150);
      expect(tts.activeId()).toBe('s01-check');

      // 2. TTS ends -> wait 300ms guard -> mic opens in awaiting_reply
      tts.finishCurrent('ended');
      expect(driver.getState().status).toBe('confirming');
      expect(wsAdapter.startMock).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(300);
      expect(driver.getState().status).toBe('awaiting_reply');
      expect(wsAdapter.startMock).toHaveBeenCalledTimes(2);

      // 3. Worker says "Nahi, service 600 karo" -> fix MUST beat cancel!
      wsAdapter.emitFinal({
        text: 'Nahi, service 600 karo',
        provider: 'webspeech',
        lang: 'hi-IN',
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(driver.getState().lastIntent?.intent).toBe('fix.set_amount');
      expect(driver.getState().status).toBe('confirming');
      expect(driver.getState().slip?.total).toBe(2250);
      expect(driver.getState().spoken?.display).toBe(
        'Theek hai. Total 2,250 rupees, 500 pending Friday, 3-month warranty. Sharma ji ko bheju?',
      );

      // 4. Barge-in during S07 playback + confirm "Haan bhejo" while popup is blocked
      driver.dispatch({ type: 'MIC_PRESSED' });
      expect(tts.cancelMock).toHaveBeenCalled();
      expect(driver.getState().status).toBe('awaiting_reply');

      wsAdapter.emitFinal({
        text: 'Haan bhejo',
        provider: 'webspeech',
        lang: 'hi-IN',
      });
      await vi.advanceTimersByTimeAsync(0);

      // 5. Popup blocker stopped window.open -> stays in `sending` with manual WhatsApp fallback!
      expect(saveSentSpy).toHaveBeenCalledTimes(1);
      expect(openWhatsAppSpy).toHaveBeenCalledTimes(1);
      expect(driver.getState().status).toBe('sending');
      expect(driver.getState().whatsappFallback?.popupBlocked).toBe(true);
      expect(driver.getState().whatsappFallback?.url).toContain('https://wa.me/');
      // Must NOT prematurely claim "Bhej diya" while popup is blocked
      expect(driver.getState().ttsSpeakId).toBe('wa-blocked');

      // 6. Worker taps manual "WhatsApp kholo" fallback -> cancels blocked TTS, speaks S08, sent -> 2s toast -> idle
      allowPopup = true;
      driver.dispatch({ type: 'WHATSAPP_FALLBACK_OPENED' });
      expect(driver.getState().status).toBe('sent');
      expect(driver.getState().toastMessage).toBe(STRINGS.sent.toast);
      expect(tts.activeId()).toBe('s08-sent');

      await vi.advanceTimersByTimeAsync(2000);
      expect(driver.getState().status).toBe('idle');
      expect(driver.getState().toastMessage).toBeNull();
      driver.dispose();
    });

    it('handles asking state (G03 missing price) with 8s timeout reprompt and tap chip answer', async () => {
      const wsAdapter = createMockSttAdapter('webspeech');
      const tts = createMockTts();

      const driver = createVoiceSessionDriver({
        initialState: { provider: 'webspeech', trade: 'electrician', settings: SETTINGS },
        adapters: { webspeech: wsAdapter },
        tts,
        processTranscript: (input) =>
          runPipeline(input, { now: FIXED_NOW, settings: SETTINGS, mode: 'rules' }),
        applyReply: (pState, utt, opts) =>
          runVoiceAction(pState, utt, {
            now: FIXED_NOW,
            settings: SETTINGS,
            preParsedIntent: opts?.preParsedIntent,
          }),
      });

      const g03 = goldenCases.cases.find((c) => c.id === 'G03')!;
      driver.dispatch({ type: 'MIC_PRESSED' });
      wsAdapter.emitFinal({ text: g03.transcript!, provider: 'webspeech' });
      await vi.advanceTimersByTimeAsync(0);

      expect(driver.getState().status).toBe('asking');
      expect(driver.getState().question?.type).toBe('missing_price');

      // Question TTS ends + 300ms -> mic opens -> 8s timeout re-asks once
      tts.finishCurrent('ended');
      await vi.advanceTimersByTimeAsync(300);
      expect(driver.getState().micActive).toBe(true);

      await vi.advanceTimersByTimeAsync(8000);
      expect(driver.getState().showTapChips).toBe(true);
      expect(driver.getState().repromptCount).toBe(1);
      expect(tts.activeId()).toBe('reask-timeout');

      // User taps chip / speaks "250" while re-ask TTS is active -> resolves question -> confirming
      driver.dispatch({ type: 'CHIP_SELECTED', text: '250' });
      await vi.advanceTimersByTimeAsync(0);

      expect(driver.getState().status).toBe('confirming');
      expect(driver.getState().slip?.total).toBe(1350);
      expect(driver.getState().spoken?.display).toBe('Total 1,350 rupees. Gupta ji ko bheju?');
      driver.dispose();
    });

    it('supports Demo chip trigger from idle, tap buttons (REPEAT, FIX, CONFIRM, CANCEL), Flow Ruko cancel, and 6s processing fallback', async () => {
      const tts = createMockTts();
      const openWhatsAppSpy = vi.fn(() => true);
      const processSpy = vi.fn((input, opts) =>
        runPipeline(input, { now: FIXED_NOW, settings: SETTINGS, mode: opts?.mode ?? 'rules' }),
      );

      const driver = createVoiceSessionDriver({
        initialState: { provider: 'flowfield', trade: 'ac', settings: SETTINGS },
        tts,
        openWhatsApp: openWhatsAppSpy,
        processTranscript: processSpy,
        applyReply: (pState, utt, opts) =>
          runVoiceAction(pState, utt, {
            now: FIXED_NOW,
            settings: SETTINGS,
            preParsedIntent: opts?.preParsedIntent,
          }),
      });

      // 1. Demo chip works directly from idle without MIC_PRESSED
      expect(driver.getDemoAdapter().triggerCase('G01')).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(driver.getState().status).toBe('confirming');
      expect(driver.getState().slip?.total).toBe(2150);

      // 2. REPEAT_TAPPED replays S01, CONFIRM_TAPPED locks & sends SYNCHRONOUSLY in same tick without async applyReply
      driver.dispatch({ type: 'REPEAT_TAPPED' });
      expect(driver.getState().status).toBe('confirming');
      expect(tts.activeId()).toBe('repeat-spoken');

      driver.dispatch({ type: 'CONFIRM_TAPPED' });
      // Must have opened WhatsApp synchronously BEFORE any microtask/timer flush
      expect(openWhatsAppSpy).toHaveBeenCalledTimes(1);
      expect(driver.getState().status).toBe('sent');
      expect(driver.getState().slip?.slipNo).toBe('BP-20261130-001');
      await vi.advanceTimersByTimeAsync(0);

      // 3. Flow Speech Box settle + Ruko cancel in driver
      driver.dispatch({ type: 'RESET' });
      expect(driver.getState().status).toBe('idle');
      driver.dispatch({ type: 'MIC_PRESSED', provider: 'flowfield' });
      const flow = driver.getFlowAdapter();
      flow.notifyInput('Sharma ji capacitor 450, service 500');
      await vi.advanceTimersByTimeAsync(900);
      expect(driver.getState().flowPendingSubmit).toBe(true);

      driver.dispatch({ type: 'FLOW_CANCEL' });
      expect(driver.getState().flowPendingSubmit).toBe(false);
      await vi.advanceTimersByTimeAsync(35_000);
      expect(driver.getState().status).toBe('listening');

      // 3b. Direct dictation into Flow Speech Box from `idle` even when provider is `webspeech`
      driver.dispatch({ type: 'RESET' });
      driver.dispatch({ type: 'SET_PROVIDER', provider: 'webspeech' });
      expect(driver.getState().status).toBe('idle');
      driver.getFlowAdapter().notifyInput(goldenCases.cases[0]!.transcript!);
      expect(driver.getState().status).toBe('listening');
      await vi.advanceTimersByTimeAsync(1900);
      await vi.advanceTimersByTimeAsync(0);
      expect(driver.getState().status).toBe('confirming');
      expect(driver.getState().slip?.total).toBe(2150);

      // 4. Slow processing (> 6s) triggers rules fallback in driver
      driver.dispatch({ type: 'RESET' });
      const wsMock = createMockSttAdapter('webspeech');
      const neverResolvesDriver = createVoiceSessionDriver({
        initialState: { provider: 'webspeech', trade: 'ac', settings: SETTINGS },
        adapters: { webspeech: wsMock },
        tts,
        processTranscript: vi.fn((input, opts) => {
          if (opts?.mode === 'rules') {
            return runPipeline(input, { now: FIXED_NOW, settings: SETTINGS, mode: 'rules' });
          }
          return new Promise<PipelineResult>(() => {}); // hangs past 6s
        }),
      });
      neverResolvesDriver.dispatch({ type: 'MIC_PRESSED' });
      wsMock.emitFinal({
        text: goldenCases.cases[0]!.transcript!,
        provider: 'webspeech',
      });
      expect(neverResolvesDriver.getState().status).toBe('processing');

      await vi.advanceTimersByTimeAsync(6000);
      await vi.advanceTimersByTimeAsync(0);
      expect(neverResolvesDriver.getState().status).toBe('confirming');
      expect(neverResolvesDriver.getState().slip?.total).toBe(2150);

      // CANCEL_TAPPED speaks S11 and returns to idle keeping slip draft reference
      neverResolvesDriver.dispatch({ type: 'CANCEL_TAPPED' });
      expect(neverResolvesDriver.getState().status).toBe('idle');
      expect(neverResolvesDriver.getState().spoken?.display).toBe(STRINGS.spoken.s11.display);

      driver.dispose();
      neverResolvesDriver.dispose();
    });

    it('cancels awaiting_reply_timeout / asking_timeout when worker begins speaking (STT_INTERIM) and prevents autoMicBlocked loops', () => {
      const state = {
        ...createInitialSessionState({ provider: 'webspeech' }),
        status: 'awaiting_reply' as const,
        micActive: true,
      };
      const tInterim = reduceSession(state, {
        type: 'STT_INTERIM',
        text: 'Nahi, capacitor ka rate',
        provider: 'webspeech',
      });
      expect(tInterim.effects).toContainEqual({
        type: 'CANCEL_TIMER',
        timer: 'awaiting_reply_timeout',
      });
      expect(tInterim.effects).toContainEqual({
        type: 'START_TIMER',
        timer: 'listening_silence',
        ms: SESSION_TIMINGS.listeningSilenceMs,
      });

      const tBlocked = reduceSession(state, {
        type: 'STT_ERROR',
        code: 'not-allowed',
        message: 'User gesture required',
      });
      expect(tBlocked.state.autoMicBlocked).toBe(true);
      expect(tBlocked.effects).toContainEqual({
        type: 'CANCEL_TIMER',
        timer: 'awaiting_reply_timeout',
      });
    });

    it('clears stale interimText on asking/ready and auto-submits short Flow reply (<10 chars) even while TTS is active', async () => {
      const tts = createMockTts();
      const driver = createVoiceSessionDriver({
        initialState: { provider: 'flowfield', trade: 'electrician', settings: SETTINGS },
        tts,
        processTranscript: (input) =>
          runPipeline(input, { now: FIXED_NOW, settings: SETTINGS, mode: 'rules' }),
        applyReply: (pState, utt, opts) =>
          runVoiceAction(pState, utt, {
            now: FIXED_NOW,
            settings: SETTINGS,
            preParsedIntent: opts?.preParsedIntent,
          }),
      });

      const g03 = goldenCases.cases.find((c) => c.id === 'G03')!;
      const flow = driver.getFlowAdapter();

      // Dictate G03 in Flow mode -> settles & submits
      flow.notifyInput(g03.transcript!);
      await vi.advanceTimersByTimeAsync(1900);
      await vi.advanceTimersByTimeAsync(0);

      // Entering `asking` must clear stale transcript from interimText!
      expect(driver.getState().status).toBe('asking');
      expect(driver.getState().interimText).toBe('');
      expect(driver.getState().ttsActive).toBe(true);

      // User types short "250" (< 10 chars) while TTS is STILL speaking -> barges in & auto-submits with minChars=1!
      flow.notifyInput('250');
      expect(driver.getState().ttsActive).toBe(false);
      expect(driver.getState().interimText).toBe('250');

      await vi.advanceTimersByTimeAsync(900);
      expect(driver.getState().flowPendingSubmit).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      await vi.advanceTimersByTimeAsync(0);

      expect(driver.getState().status).toBe('confirming');
      expect(driver.getState().slip?.total).toBe(1350);
      expect(driver.getState().interimText).toBe('');
      expect(driver.getState().lastReplyText).toBe('250');
      driver.dispose();
    });

    it('cancels pending flowAdapter settle timers when switching provider to webspeech', async () => {
      const driver = createVoiceSessionDriver({
        initialState: { provider: 'flowfield', trade: 'ac', settings: SETTINGS },
        processTranscript: (input) =>
          runPipeline(input, { now: FIXED_NOW, settings: SETTINGS, mode: 'rules' }),
      });

      const flow = driver.getFlowAdapter();
      flow.notifyInput('Sharma ji capacitor 450, service 500');
      expect(driver.getState().status).toBe('listening');

      // Switch to webspeech BEFORE 900ms settle fires
      driver.dispatch({ type: 'SET_PROVIDER', provider: 'webspeech' });
      expect(driver.getState().provider).toBe('webspeech');
      expect(driver.getState().flowPendingSubmit).toBe(false);

      await vi.advanceTimersByTimeAsync(3000);
      expect(driver.getState().provider).toBe('webspeech');
      expect(driver.getState().flowPendingSubmit).toBe(false);
      expect(driver.getState().status).toBe('listening');
      driver.dispose();
    });
  });
});
