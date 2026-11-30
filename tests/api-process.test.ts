import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/process/route';
import goldenCases from '@/data/golden_cases.json';
import { STRINGS } from '@/lib/i18n/strings';
import { resetRateLimitForTests } from '@/lib/server/rate-limit';

const FIXED_NOW = goldenCases._meta.fixedNow;

function makeGeminiResponse(payload: Record<string, unknown>) {
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ text: JSON.stringify(payload) }],
          },
        },
      ],
    }),
    { status: 200 },
  );
}

describe('/api/process route', () => {
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    process.env = { ...originalEnv };
    resetRateLimitForTests();
  });

  afterEach(() => {
    process.env = originalEnv;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('returns 400 on malformed JSON or invalid request fields', async () => {
    const badJson = await POST(
      new Request('http://localhost/api/process', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.1' },
        body: '{not-json',
      }),
    );
    expect(badJson.status).toBe(400);

    const emptyTranscript = await POST(
      new Request('http://localhost/api/process', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.1' },
        body: JSON.stringify({ transcript: '   ', trade: 'ac' }),
      }),
    );
    expect(emptyTranscript.status).toBe(400);

    const badNow = await POST(
      new Request('http://localhost/api/process', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.1' },
        body: JSON.stringify({ transcript: 'Sharma ji AC 500', now: 'not-a-date' }),
      }),
    );
    expect(badNow.status).toBe(400);

    const weirdYearNow = await POST(
      new Request('http://localhost/api/process', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.1' },
        body: JSON.stringify({ transcript: 'Sharma ji AC 500', now: '+010000-01-01' }),
      }),
    );
    expect(weirdYearNow.status).toBe(400);

    const impossibleFullIsoNow = await POST(
      new Request('http://localhost/api/process', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.1' },
        body: JSON.stringify({
          transcript: 'Sharma ji AC 500',
          now: '2026-02-30T10:00:00+05:30',
        }),
      }),
    );
    expect(impossibleFullIsoNow.status).toBe(400);
  });

  it('returns full PipelineResult with 4-stage trace for hero transcript and never logs PII or secrets', async () => {
    process.env.LLM_PROVIDER = 'gemini';
    process.env.LLM_MODEL = 'gemini-3.5-flash-lite';
    process.env.GEMINI_API_KEY = 'super-secret-process-key';

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    globalThis.fetch = vi.fn().mockResolvedValue(
      makeGeminiResponse({
        customerName: 'Sharma ji',
        place: 'flat 402',
        vehicle: null,
        items: [
          { name: 'split AC capacitor', kind: 'part', qty: 1, amount: 450, sourceText: 'split AC capacitor badla 450' },
          { name: 'gas top up', kind: 'consumable', qty: 1, amount: 1200, sourceText: 'gas top up 1200' },
          { name: 'service charge', kind: 'labor', qty: 1, amount: 500, sourceText: 'service charge 500' },
        ],
        statedTotal: null,
        paidNow: null,
        pending: { amount: 500, dueText: 'Friday', sourceText: 'Friday ko 500 lena hai' },
        warranty: { months: 3, days: null, scope: null },
        customerPhone: '9876543210',
        notes: null,
      }),
    ) as unknown as typeof fetch;

    const req = new Request('http://localhost/api/process', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.10' },
      body: JSON.stringify({
        transcript: `${g01.transcript}, phone 9876543210`,
        trade: 'ac',
        provider: 'flowfield',
        now: FIXED_NOW,
        settings: goldenCases._meta.settings,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.engine).toBe('langgraph');
    expect(body.exit).toBe('ready');
    expect(body.usedFallback).toBe(false);
    expect(body.slip.total).toBe(2150);
    expect(body.slip.paid).toBe(1650);
    expect(body.slip.customer.name).toBe('Sharma ji');
    expect(body.slip.customer.phone).toBe('9876543210');
    expect(body.spoken.display).toBe(g01.expect!.spokenCheck);
    expect(body.built.whatsappText).toBe(g01.expect!.whatsappText);

    const stages = new Set((body.trace as Array<{ stage: number | string }>).map((t) => t.stage));
    expect(stages.has(1)).toBe(true);
    expect(stages.has(2)).toBe(true);
    expect(stages.has(3)).toBe(true);
    expect(stages.has(4)).toBe(true);

    // Ensure trace summaries and server logs never leak transcript/PII/secrets
    const serializedTrace = JSON.stringify(body.trace);
    expect(serializedTrace).not.toContain('Sharma');
    expect(serializedTrace).not.toContain('9876543210');
    expect(serializedTrace).not.toContain('capacitor');

    const allLogs = [
      ...logSpy.mock.calls,
      ...infoSpy.mock.calls,
      ...warnSpy.mock.calls,
      ...errSpy.mock.calls,
    ]
      .flat()
      .join(' ');
    expect(allLogs).not.toContain('Sharma');
    expect(allLogs).not.toContain('9876543210');
    expect(allLogs).not.toContain('super-secret-process-key');
    expect(allLogs).not.toContain('capacitor');
  });

  it('handles needsRepeat and LLM timeout fallback gracefully with HTTP 200', async () => {
    process.env.LLM_PROVIDER = 'gemini';
    process.env.LLM_MODEL = 'gemini-3.5-flash-lite';
    process.env.GEMINI_API_KEY = 'super-secret-process-key';

    const fetchSpy = vi
      .fn()
      .mockRejectedValue(new DOMException('Aborted', 'AbortError'));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    // 1. Noisy transcript -> exits at Stage 1, does not even call fetch
    const g09 = goldenCases.cases.find((c) => c.id === 'G09')!;
    const noiseRes = await POST(
      new Request('http://localhost/api/process', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.20' },
        body: JSON.stringify({
          transcript: g09.transcript,
          confidence: g09.sttConfidence,
          trade: 'ac',
          now: FIXED_NOW,
        }),
      }),
    );
    expect(noiseRes.status).toBe(200);
    const noiseBody = await noiseRes.json();
    expect(noiseBody.exit).toBe('needs_repeat');
    expect(noiseBody.spoken.display).toBe(STRINGS.spoken.s02.display);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. Hero transcript during LLM timeout -> falls back to stage2-rules cleanly
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const fallbackRes = await POST(
      new Request('http://localhost/api/process', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.21' },
        body: JSON.stringify({
          transcript: g01.transcript,
          trade: 'ac',
          now: FIXED_NOW,
        }),
      }),
    );
    expect(fallbackRes.status).toBe(200);
    const fallbackBody = await fallbackRes.json();
    expect(fallbackBody.exit).toBe('ready');
    expect(fallbackBody.usedFallback).toBe(true);
    expect(fallbackBody.slip.flags).toContain('low_confidence');
    expect(fallbackBody.slip.total).toBe(2150);
  });

  it('enforces per-IP rate limiting on POST and supports lightweight GET warm-up ping', async () => {
    process.env.LLM_PROVIDER = 'gemini';
    process.env.LLM_MODEL = 'gemini-3.5-flash-lite';
    process.env.GEMINI_API_KEY = 'super-secret-process-key';

    // GET health check without ?warm=1 does not call LLM
    const fetchSpy = vi.fn().mockResolvedValue(makeGeminiResponse({ ok: true }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const healthRes = await GET(
      new Request('http://localhost/api/process', {
        method: 'GET',
        headers: { 'x-forwarded-for': '198.51.100.30' },
      }),
    );
    expect(healthRes.status).toBe(200);
    const healthBody = await healthRes.json();
    expect(healthBody).toMatchObject({ ok: true, warmed: false });
    expect(fetchSpy).not.toHaveBeenCalled();

    // GET ?warm=1 fires tiny warm-up ping
    const warmRes = await GET(
      new Request('http://localhost/api/process?warm=1', {
        method: 'GET',
        headers: { 'x-forwarded-for': '198.51.100.30' },
      }),
    );
    expect(warmRes.status).toBe(200);
    const warmBody = await warmRes.json();
    expect(warmBody).toMatchObject({ ok: true, warmed: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Exhaust POST rate limit on one IP while another IP remains unaffected
    let hit429 = false;
    let retryAfter: string | null = null;
    for (let i = 0; i < 40; i++) {
      const resp = await POST(
        new Request('http://localhost/api/process', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.50' },
          body: JSON.stringify({
            transcript: 'Sharma ji, capacitor 450',
            trade: 'ac',
            mode: 'rules',
            now: FIXED_NOW,
          }),
        }),
      );
      if (resp.status === 429) {
        hit429 = true;
        retryAfter = resp.headers.get('Retry-After');
        break;
      }
    }
    expect(hit429).toBe(true);
    expect(retryAfter).toBe('60');

    // Different IP still succeeds (also test punctuation-only noise and engine='plain' + partial settings)
    const noisePunctRes = await POST(
      new Request('http://localhost/api/process', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.51' },
        body: JSON.stringify({
          transcript: '... ???',
          trade: 'ac',
          now: FIXED_NOW,
        }),
      }),
    );
    expect(noisePunctRes.status).toBe(200);
    const noisePunctBody = await noisePunctRes.json();
    expect(noisePunctBody.exit).toBe('needs_repeat');
    expect(noisePunctBody.spoken.display).toBe(STRINGS.spoken.s02.display);

    const otherIpRes = await POST(
      new Request('http://localhost/api/process', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.51' },
        body: JSON.stringify({
          transcript: 'Sharma ji, capacitor 450',
          trade: 'ac',
          mode: 'rules',
          engine: 'plain',
          settings: { workerName: 'Suresh' },
          now: FIXED_NOW,
        }),
      }),
    );
    expect(otherIpRes.status).toBe(200);
    const otherBody = await otherIpRes.json();
    expect(otherBody.engine).toBe('plain');
    expect(otherBody.built.whatsappText).toContain('Suresh');
  });
});
