import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ClerkExtractionSchema, PatchApiSchema } from '@/lib/core/schemas';
import { generateJSON } from '@/lib/llm';
import { toAnthropicToolSchema, toOpenAIStrictSchema } from '@/lib/llm/schema-utils';

describe('lib/llm adapters & optional-field JSON schema handling', () => {
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('calls Gemini v1beta with x-goog-api-key, MINIMAL thinkingLevel, responseJsonSchema, and ignores thought parts', async () => {
    process.env.LLM_PROVIDER = 'gemini';
    process.env.LLM_MODEL = 'gemini-3.5-flash-lite';
    process.env.GEMINI_API_KEY = 'test-secret-key';

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { text: 'internal reasoning...', thought: true },
                  {
                    text: JSON.stringify({
                      intent: 'set_amount',
                      name: 'Service charge',
                      amount: 600,
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await generateJSON({
      system: 'Return JSON',
      user: 'service 600 karo',
      schema: PatchApiSchema,
      timeoutMs: 3500,
      temperature: 0,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data).toEqual({
        intent: 'set_amount',
        name: 'Service charge',
        amount: 600,
      });
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
    expect(url).not.toContain('test-secret-key');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-secret-key');

    const body = JSON.parse(init.body as string);
    expect(body.generationConfig.temperature).toBe(0);
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.responseJsonSchema).toBeDefined();
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'MINIMAL' });
  });

  it('falls back from gemini-3.5-flash-lite to gemini-3.1-flash-lite on 429 or 503 within 3.5s budget', async () => {
    process.env.LLM_PROVIDER = 'gemini';
    process.env.LLM_MODEL = 'gemini-3.5-flash-lite';
    process.env.GEMINI_API_KEY = 'test-secret-key';

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: JSON.stringify({ intent: 'confirm' }) }],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await generateJSON({
      system: 'Return JSON',
      user: 'haan bhejo',
      schema: PatchApiSchema,
      timeoutMs: 3500,
      temperature: 0,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.intent).toBe('confirm');
      expect(res.model).toBe('gemini-3.1-flash-lite');
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]![0])).toContain('gemini-3.5-flash-lite');
    expect(String(fetchMock.mock.calls[1]![0])).toContain('gemini-3.1-flash-lite');
  });

  it('falls back from gemini-3.5-flash-lite to gemini-3.1-flash-lite on primary timeout', async () => {
    process.env.LLM_PROVIDER = 'gemini';
    process.env.LLM_MODEL = 'gemini-3.5-flash-lite';
    process.env.GEMINI_API_KEY = 'test-secret-key';

    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes('gemini-3.5-flash-lite')) {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: JSON.stringify({ intent: 'cancel' }) }],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await generateJSON({
      system: 'Return JSON',
      user: 'mat bhejo',
      schema: PatchApiSchema,
      timeoutMs: 250,
      temperature: 0,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.intent).toBe('cancel');
      expect(res.model).toBe('gemini-3.1-flash-lite');
    }
  });

  it('does not silently fall back on 400 bad request and returns reason=invalid on Zod mismatch', async () => {
    process.env.LLM_PROVIDER = 'gemini';
    process.env.LLM_MODEL = 'gemini-3.5-flash-lite';
    process.env.GEMINI_API_KEY = 'test-secret-key';

    const fetchMock400 = vi.fn().mockResolvedValue(new Response('bad schema', { status: 400 }));
    globalThis.fetch = fetchMock400 as unknown as typeof fetch;
    const errRes = await generateJSON({
      system: 'Return JSON',
      user: 'x',
      schema: PatchApiSchema,
      timeoutMs: 3500,
      temperature: 0,
    });
    expect(errRes).toMatchObject({ ok: false, reason: 'error' });
    expect(fetchMock400).toHaveBeenCalledTimes(1);

    const fetchMockInvalid = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"intent":"not_an_intent"}' }] } }],
        }),
        { status: 200 },
      ),
    );
    globalThis.fetch = fetchMockInvalid as unknown as typeof fetch;
    const invRes = await generateJSON({
      system: 'Return JSON',
      user: 'x',
      schema: PatchApiSchema,
      timeoutMs: 3500,
      temperature: 0,
    });
    expect(invRes).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('prepares OpenAI strict JSON schemas safely for optional and non-nullable optional fields', async () => {
    process.env.LLM_PROVIDER = 'openai';
    process.env.LLM_MODEL = 'gpt-4.1-mini';
    process.env.OPENAI_API_KEY = 'openai-test-key';

    // PatchApiSchema has nullable().optional() fields
    const { schema: patchStrict } = toOpenAIStrictSchema(z.toJSONSchema(PatchApiSchema));
    const props = (patchStrict as Record<string, unknown>).properties as Record<string, unknown>;
    expect((patchStrict as Record<string, unknown>).$schema).toBeUndefined();
    expect((patchStrict as Record<string, unknown>).additionalProperties).toBe(false);
    expect((patchStrict as Record<string, unknown>).required).toEqual(Object.keys(props));

    // Clerk schema also strips $schema and range keywords unsupported in strict mode
    const { schema: clerkStrict } = toOpenAIStrictSchema(z.toJSONSchema(ClerkExtractionSchema));
    expect((clerkStrict as Record<string, unknown>).$schema).toBeUndefined();
    expect((clerkStrict as Record<string, unknown>).additionalProperties).toBe(false);

    // Arbitrary schema with plain .optional() (NOT .nullable()) still validates when OpenAI emits null
    const OptSchema = z.object({
      action: z.string(),
      note: z.string().optional(),
      nested: z.object({ tag: z.string().optional() }).optional(),
    });

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  action: 'keep',
                  note: null,
                  nested: { tag: null },
                }),
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await generateJSON({
      system: 'sys',
      user: 'usr',
      schema: OptSchema,
      timeoutMs: 3500,
      temperature: 0,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data).toEqual({ action: 'keep', nested: {} });
    }
    const reqBody = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(reqBody.response_format.json_schema.strict).toBe(true);
    expect(reqBody.response_format.json_schema.schema.required).toEqual([
      'action',
      'note',
      'nested',
    ]);
  });

  it('prepares Anthropic tool_use schema safely with optional fields and extracts tool input', async () => {
    process.env.LLM_PROVIDER = 'anthropic';
    process.env.LLM_MODEL = 'claude-haiku-4-5-20251001';
    process.env.ANTHROPIC_API_KEY = 'anthropic-test-key';

    const toolSchema = toAnthropicToolSchema(z.toJSONSchema(PatchApiSchema));
    expect((toolSchema as Record<string, unknown>).$schema).toBeUndefined();
    expect((toolSchema as Record<string, unknown>).required).toEqual(['intent']);

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          content: [
            {
              type: 'tool_use',
              name: 'emit_json',
              input: { intent: 'set_pending', amount: 300, dueText: 'Friday' },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await generateJSON({
      system: 'sys',
      user: 'usr',
      schema: PatchApiSchema,
      timeoutMs: 3500,
      temperature: 0,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data).toEqual({ intent: 'set_pending', amount: 300, dueText: 'Friday' });
    }
  });

  it('ignores empty LLM_MODEL env string across all providers and honors custom LLM_FALLBACK_MODEL in Gemini', async () => {
    // 1. OpenAI with empty LLM_MODEL=""
    process.env.LLM_PROVIDER = 'openai';
    process.env.LLM_MODEL = '   ';
    process.env.OPENAI_API_KEY = 'openai-test-key';
    const openaiFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ choices: [{ message: { content: '{"intent":"confirm"}' } }] }),
        { status: 200 },
      ),
    );
    globalThis.fetch = openaiFetch as unknown as typeof fetch;
    const oaiRes = await generateJSON({
      system: 'sys',
      user: 'usr',
      schema: PatchApiSchema,
      timeoutMs: 3500,
      temperature: 0,
    });
    expect(oaiRes.ok).toBe(true);
    expect(JSON.parse((openaiFetch.mock.calls[0]![1] as RequestInit).body as string).model).toBe(
      'gpt-4.1-mini',
    );

    // 2. Anthropic with empty LLM_MODEL=""
    process.env.LLM_PROVIDER = 'anthropic';
    process.env.LLM_MODEL = '';
    process.env.ANTHROPIC_API_KEY = 'anthropic-test-key';
    const antFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          content: [{ type: 'tool_use', name: 'emit_json', input: { intent: 'confirm' } }],
        }),
        { status: 200 },
      ),
    );
    globalThis.fetch = antFetch as unknown as typeof fetch;
    const antRes = await generateJSON({
      system: 'sys',
      user: 'usr',
      schema: PatchApiSchema,
      timeoutMs: 3500,
      temperature: 0,
    });
    expect(antRes.ok).toBe(true);
    expect(JSON.parse((antFetch.mock.calls[0]![1] as RequestInit).body as string).model).toBe(
      'claude-haiku-4-5-20251001',
    );

    // 3. Gemini with custom LLM_MODEL + explicit LLM_FALLBACK_MODEL
    process.env.LLM_PROVIDER = 'gemini';
    process.env.LLM_MODEL = 'gemini-3.1-flash-lite';
    process.env.LLM_FALLBACK_MODEL = 'gemini-3.5-flash-lite';
    process.env.GEMINI_API_KEY = 'gemini-test-key';
    const gemFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"intent":"confirm"}' }] } }],
          }),
          { status: 200 },
        ),
      );
    globalThis.fetch = gemFetch as unknown as typeof fetch;
    const gemRes = await generateJSON({
      system: 'sys',
      user: 'usr',
      schema: PatchApiSchema,
      timeoutMs: 3500,
      temperature: 0,
    });
    expect(gemRes.ok).toBe(true);
    expect(String(gemFetch.mock.calls[1]![0])).toContain('gemini-3.5-flash-lite');
  });
});
