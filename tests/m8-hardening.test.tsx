import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as processGET } from '@/app/api/process/route';
import { Toast } from '@/components/Toast';
import goldenCases from '@/data/golden_cases.json';
import { runPipeline, runPipelineGraph, runVoiceAction } from '@/lib/core/pipeline';
import { STRINGS } from '@/lib/i18n/strings';
import { resetRateLimitForTests } from '@/lib/server/rate-limit';
import { warmUpPipeline } from '@/lib/voice/client-pipeline';
import { createInitialSessionState, createVoiceSessionDriver, reduceSession } from '@/lib/voice/session-machine';
import { createWebSpeechSttAdapter } from '@/lib/voice/stt-webspeech';
import { createTtsController, selectTtsTextForVoices } from '@/lib/voice/tts';
import type { BrowserSpeechRecognitionConstructor } from '@/lib/voice/browser-types';
import type { GenerateJSONFn, GenerateJSONResult } from '@/lib/llm/types';

const FIXED_NOW = goldenCases._meta.fixedNow;
const SETTINGS = goldenCases._meta.settings;

describe('M8 Hardening, Warm-up & Failure Mode Fallbacks (doc 03 §10)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.useFakeTimers();
    process.env = { ...originalEnv };
    resetRateLimitForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = originalEnv;
    vi.restoreAllMocks();
  });

  it('fires GET /api/process?warm=1 on warmUpPipeline() and swallows network errors gracefully', async () => {
    const fetchOk = vi.fn(async () => new Response(JSON.stringify({ ok: true, warmed: true }), { status: 200 }));
    await warmUpPipeline(fetchOk as unknown as typeof fetch);
    expect(fetchOk).toHaveBeenCalledWith('/api/process?warm=1', { method: 'GET' });

    const fetchFail = vi.fn(async () => {
      throw new Error('offline');
    });
    await expect(warmUpPipeline(fetchFail as unknown as typeof fetch)).resolves.toBeUndefined();

    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    const noKeyRes = await processGET(
      new Request('http://localhost/api/process?warm=1', {
        method: 'GET',
        headers: { 'x-forwarded-for': '203.0.113.10' },
      }),
    );
    expect(noKeyRes.status).toBe(200);
    expect(await noKeyRes.json()).toMatchObject({ ok: true, warmed: false });

    // Falls back to secondary model if primary returns 429 during warm=1
    process.env.LLM_PROVIDER = 'gemini';
    process.env.LLM_MODEL = 'gemini-3.5-flash-lite';
    process.env.GEMINI_API_KEY = 'warm-test-key';
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
          }),
          { status: 200 },
        ),
      ) as unknown as typeof fetch;
    try {
      const fallbackWarmRes = await processGET(
        new Request('http://localhost/api/process?warm=1', {
          method: 'GET',
          headers: { 'x-forwarded-for': '203.0.113.11' },
        }),
      );
      expect(fallbackWarmRes.status).toBe(200);
      expect(await fallbackWarmRes.json()).toMatchObject({ ok: true, warmed: true });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('doc 03 §10.1: retries once on invalid JSON and falls back to low_confidence ruleExtract on timeout', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const mockFail = vi.fn(async <T,>(): Promise<GenerateJSONResult<T>> => ({
      ok: false,
      reason: 'invalid',
      error: 'malformed json',
      ms: 40,
    }));

    const res = await runPipelineGraph(
      { transcript: g01.transcript!, provider: 'demo', trade: 'ac' },
      { now: FIXED_NOW, settings: SETTINGS, generateJSONFn: mockFail as unknown as GenerateJSONFn },
    );

    expect(mockFail).toHaveBeenCalledTimes(2);
    expect(res.usedFallback).toBe(true);
    expect(res.exit).toBe('ready');
    expect(res.slip?.flags).toContain('low_confidence');
    expect(res.slip?.total).toBe(2150);
  });

  it('doc 03 §10.3: switches to Flow Speech Box + Demo chips when Web Speech API is unavailable', async () => {
    const unsupportedWebSpeech = createWebSpeechSttAdapter({
      getConstructor: () => null as unknown as BrowserSpeechRecognitionConstructor,
    });

    const driver = createVoiceSessionDriver({
      initialState: { provider: 'webspeech', trade: 'ac', settings: SETTINGS },
      adapters: { webspeech: unsupportedWebSpeech },
      processTranscript: (input) =>
        runPipeline(input, { now: FIXED_NOW, settings: SETTINGS, mode: 'rules' }),
      applyReply: (pState, utt, opts) =>
        runVoiceAction(pState, utt, {
          now: FIXED_NOW,
          settings: SETTINGS,
          preParsedIntent: opts?.preParsedIntent,
        }),
    });

    driver.dispatch({ type: 'MIC_PRESSED', provider: 'webspeech' });
    const afterUnsupported = driver.getState();
    expect(afterUnsupported.status).toBe('idle');
    expect(afterUnsupported.provider).toBe('flowfield');
    expect(afterUnsupported.offerDemoChips).toBe(true);
    expect(afterUnsupported.errorMessage).toBe(STRINGS.voice.micUnsupported);

    // Flow Speech Box immediately works after fallback
    driver.getFlowAdapter().notifyInput(goldenCases.cases[0]!.transcript!);
    expect(driver.getState().status).toBe('listening');
    await vi.advanceTimersByTimeAsync(1900);
    await vi.advanceTimersByTimeAsync(0);
    expect(driver.getState().status).toBe('confirming');
    expect(driver.getState().slip?.total).toBe(2150);

    // Also preserves asking / awaiting_reply states if unsupported fires mid-session
    const askingState = {
      ...createInitialSessionState({ provider: 'webspeech' }),
      status: 'asking' as const,
      micActive: true,
    };
    const askingFallback = reduceSession(askingState, {
      type: 'STT_ERROR',
      code: 'unsupported',
      message: STRINGS.voice.micUnsupported,
    });
    expect(askingFallback.state.status).toBe('asking');
    expect(askingFallback.state.provider).toBe('flowfield');
    expect(askingFallback.state.showTapChips).toBe(true);
    expect(askingFallback.effects).toContainEqual({ type: 'SET_FLOW_MIN_CHARS', minChars: 1 });

    driver.dispose();
  });

  it('doc 03 §10.4: uses en-IN Roman Hinglish when no hi-IN TTS voice exists and resolves safely when synth unsupported', async () => {
    const enInVoice = { name: 'Google English India', lang: 'en-IN', default: false } as SpeechSynthesisVoice;
    const spoken = {
      display: 'Total 2,150 rupees, 500 pending Friday. Sharma ji ko bheju?',
      tts: 'कुल 2,150 रुपये, 500 बाकी Friday को। Sharma ji को भेजूँ?',
    };

    const selected = selectTtsTextForVoices(spoken, [enInVoice]);
    expect(selected.lang).toBe('en-IN');
    expect(selected.text).toBe(spoken.display);

    const noTts = createTtsController({ getSynth: () => null });
    const res = await noTts.speakLines('test-no-tts', spoken);
    expect(res.reason).toBe('unsupported');
  });

  it('doc 03 §10.5: shows one-line mic denied error with Settings kholo action while Flow Speech Box still works', async () => {
    const DeniedRecognition = class {
      lang = '';
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      onresult = null;
      onerror = null;
      onend = null;
      start() {
        throw new Error('not-allowed');
      }
      stop() {}
      abort() {}
    } as unknown as BrowserSpeechRecognitionConstructor;

    const micDeniedAdapter = createWebSpeechSttAdapter({
      getConstructor: () => DeniedRecognition,
    });

    const driver = createVoiceSessionDriver({
      initialState: { provider: 'webspeech', trade: 'ac', settings: SETTINGS },
      adapters: { webspeech: micDeniedAdapter },
      processTranscript: (input) =>
        runPipeline(input, { now: FIXED_NOW, settings: SETTINGS, mode: 'rules' }),
    });

    driver.dispatch({ type: 'MIC_PRESSED', provider: 'webspeech' });
    expect(driver.getState().status).toBe('idle');
    expect(driver.getState().errorMessage).toBe(STRINGS.error.mic);

    // UI Toast renders one-line error + Settings kholo link
    const toastHtml = renderToStaticMarkup(
      <Toast
        message={driver.getState().errorMessage}
        tone="error"
        actionHref="/settings"
        actionLabel={STRINGS.home.settingsAria}
      />,
    );
    expect(toastHtml).toContain(STRINGS.error.mic);
    expect(toastHtml).toContain(STRINGS.home.settingsAria);
    expect(toastHtml).toContain('/settings');
    expect(toastHtml).toContain('min-h-[56px]');

    // Flow Speech Box still works even though mic permission was denied
    driver.getFlowAdapter().notifyInput(goldenCases.cases[0]!.transcript!);
    await vi.advanceTimersByTimeAsync(1900);
    await vi.advanceTimersByTimeAsync(0);
    expect(driver.getState().status).toBe('confirming');
    expect(driver.getState().slip?.total).toBe(2150);

    // Asking state with mic blocked preserves tap chips and surfaces autoMicBlockedHint
    const askingBlocked = reduceSession(
      {
        ...createInitialSessionState({ provider: 'webspeech' }),
        status: 'asking',
        micActive: true,
      },
      {
        type: 'STT_ERROR',
        code: 'not-allowed',
        message: STRINGS.error.mic,
      },
    );
    expect(askingBlocked.state.autoMicBlocked).toBe(true);
    expect(askingBlocked.state.showTapChips).toBe(true);
    expect(askingBlocked.state.errorMessage).toBe(STRINGS.voice.autoMicBlockedHint);

    driver.dispose();
  });
});
