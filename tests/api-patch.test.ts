import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/patch/route';
import goldenCases from '@/data/golden_cases.json';
import { cleanTranscript } from '@/lib/core/stage1-clean';
import { ruleExtract } from '@/lib/core/stage2-rules';
import { verifySlip } from '@/lib/core/stage3-verify';
import { applySlipPatch } from '@/lib/core/patch';
import { resetRateLimitForTests } from '@/lib/server/rate-limit';

const FIXED_NOW = goldenCases._meta.fixedNow;

function buildSampleSlip() {
  const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
  const cleaned = cleanTranscript({ transcript: g01.transcript!, trade: 'ac' });
  const extracted = ruleExtract(cleaned, { now: FIXED_NOW, trade: 'ac' });
  return verifySlip({ extracted, cleaned, now: FIXED_NOW, trade: 'ac' }).slip;
}

describe('/api/patch route', () => {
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

  it('returns 400 on malformed request body', async () => {
    const req = new Request('http://localhost/api/patch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '1.2.3.4' },
      body: JSON.stringify({ utterance: '' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it('parses natural Hinglish correction via LLM, resolves fuzzy/ambiguous items, checks provenance, and never logs PII', async () => {
    process.env.LLM_PROVIDER = 'gemini';
    process.env.LLM_MODEL = 'gemini-3.5-flash-lite';
    process.env.GEMINI_API_KEY = 'super-secret-api-key';

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const slip = {
      ...buildSampleSlip(),
      customer: { name: 'Sharma ji', phone: '9876543210' },
    };

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      intent: 'set_amount',
                      name: 'service',
                      amount: 600,
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    const req = new Request('http://localhost/api/patch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.1' },
      body: JSON.stringify({
        utterance: 'bhai service wala charge chhe sau kar dena',
        slip,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.patch).toMatchObject({ intent: 'set_amount', amount: 600 });
    expect(body.parsedIntent).toMatchObject({
      intent: 'fix.set_amount',
      itemId: 'item-3',
      itemName: 'Service charge',
      amount: 600,
    });
    expect(applySlipPatch(slip, body.parsedIntent, FIXED_NOW).slip.items[2]?.amount).toBe(600);

    // Ensure phone number was NEVER sent in outbound LLM payload or logged
    const outboundBody = ((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0]![1] as RequestInit)
      .body as string;
    expect(outboundBody).not.toContain('9876543210');

    const allLogs = [...logSpy.mock.calls, ...errSpy.mock.calls, ...warnSpy.mock.calls]
      .flat()
      .join(' ');
    expect(allLogs).not.toContain('Sharma ji');
    expect(allLogs).not.toContain('9876543210');
    expect(allLogs).not.toContain('super-secret-api-key');
    expect(allLogs).not.toContain('chhe sau');
  });

  it('rejects hallucinated amount from /api/patch LLM and returns intent=unknown', async () => {
    process.env.LLM_PROVIDER = 'gemini';
    process.env.LLM_MODEL = 'gemini-3.5-flash-lite';
    process.env.GEMINI_API_KEY = 'super-secret-api-key';

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      intent: 'set_amount',
                      name: 'Service charge',
                      amount: 9999,
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    const req = new Request('http://localhost/api/patch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.2' },
      body: JSON.stringify({
        utterance: 'bhai service ko 600 kar do',
        slip: buildSampleSlip(),
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.patch.intent).toBe('unknown');
    expect(body.parsedIntent.intent).toBe('unknown');
  });

  it('ignores echoed slip item amount on remove_item and validates warranty duration provenance', async () => {
    process.env.LLM_PROVIDER = 'gemini';
    process.env.LLM_MODEL = 'gemini-3.5-flash-lite';
    process.env.GEMINI_API_KEY = 'super-secret-api-key';

    // 1. remove_item with echoed amount 1200 from slipSummary should still remove Gas top-up
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      intent: 'remove_item',
                      itemId: 'item-2',
                      name: 'Gas top-up',
                      amount: 1200,
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    const removeReq = new Request('http://localhost/api/patch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.3' },
      body: JSON.stringify({
        utterance: 'isme se gas wala charge hata de list se',
        slip: buildSampleSlip(),
      }),
    });
    const removeRes = await POST(removeReq);
    expect(removeRes.status).toBe(200);
    const removeBody = await removeRes.json();
    expect(removeBody.patch.intent).toBe('remove_item');
    expect(removeBody.patch.amount).toBeNull();
    expect(removeBody.parsedIntent).toMatchObject({
      intent: 'fix.remove_item',
      itemId: 'item-2',
      itemName: 'Gas top-up',
    });

    // 2. set_warranty "ek saal" -> months: 12 allowed; hallucinated months: 99 rejected
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: JSON.stringify({ intent: 'set_warranty', months: 12 }) }],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: JSON.stringify({ intent: 'set_warranty', months: 99 }) }],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      ) as unknown as typeof fetch;

    const yearRes = await POST(
      new Request('http://localhost/api/patch', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.4' },
        body: JSON.stringify({
          utterance: 'warranty ek saal ki kar do bhai',
          slip: buildSampleSlip(),
        }),
      }),
    );
    const yearBody = await yearRes.json();
    expect(yearBody.parsedIntent).toMatchObject({ intent: 'fix.warranty', months: 12 });

    const hallucinatedWarrantyRes = await POST(
      new Request('http://localhost/api/patch', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.5' },
        body: JSON.stringify({
          utterance: 'warranty chhe mahine ki kar do',
          slip: buildSampleSlip(),
        }),
      }),
    );
    const hwBody = await hallucinatedWarrantyRes.json();
    expect(hwBody.patch.intent).toBe('unknown');
    expect(hwBody.parsedIntent.intent).toBe('unknown');
  });

  it('enforces per-IP rate limiting and degrades gracefully on LLM timeout', async () => {
    process.env.LLM_PROVIDER = 'gemini';
    process.env.LLM_MODEL = 'gemini-3.5-flash-lite';
    process.env.GEMINI_API_KEY = 'super-secret-api-key';

    globalThis.fetch = vi.fn().mockRejectedValue(new DOMException('Aborted', 'AbortError')) as unknown as typeof fetch;

    // First request times out gracefully -> HTTP 200 fallback intent=unknown
    const r1 = await POST(
      new Request('http://localhost/api/patch', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.5' },
        body: JSON.stringify({ utterance: 'kuch bhi aisa waisa bol diya', slip: buildSampleSlip() }),
      }),
    );
    expect(r1.status).toBe(200);
    const b1 = await r1.json();
    expect(b1.patch.intent).toBe('unknown');
    expect(b1.fallback).toBe(true);

    // Exhaust rate limit for 203.0.113.9
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"intent":"confirm"}' }] } }] }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    let hit429 = false;
    for (let i = 0; i < 40; i++) {
      const resp = await POST(
        new Request('http://localhost/api/patch', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
          body: JSON.stringify({ utterance: 'haan bhai bhej do', slip: buildSampleSlip() }),
        }),
      );
      if (resp.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
  });
});
