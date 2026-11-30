import { z } from 'zod';
import { parseAndValidateJson, toOpenAIStrictSchema } from '@/lib/llm/schema-utils';
import type { GenerateJSONOptions, GenerateJSONResult } from '@/lib/llm/types';

const DEFAULT_OPENAI_MODEL = 'gpt-4.1-mini';

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof Error && err.name === 'AbortError') ||
    (typeof DOMException !== 'undefined' &&
      err instanceof DOMException &&
      err.name === 'AbortError')
  );
}

export async function generateOpenAIJSON<T>(
  opts: GenerateJSONOptions<T>,
): Promise<GenerateJSONResult<T>> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, reason: 'error', ms: 0, error: 'Missing OPENAI_API_KEY' };
  }

  const model = opts.model ?? (process.env.LLM_MODEL?.trim() || DEFAULT_OPENAI_MODEL);
  const rawSchema = opts.jsonSchema ?? (z.toJSONSchema(opts.schema) as Record<string, unknown>);
  const { schema: strictSchema, coercedNullablePaths } = toOpenAIStrictSchema(rawSchema);

  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, opts.timeoutMs));

  try {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: opts.temperature,
        messages: [
          { role: 'system', content: opts.system },
          { role: 'user', content: opts.user },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'bolparchi_output',
            strict: true,
            schema: strictSchema,
          },
        },
      }),
      signal: controller.signal,
    });

    const elapsed = Math.max(1, Date.now() - startedAt);
    if (!response.ok) {
      return {
        ok: false,
        reason: 'error',
        ms: elapsed,
        error: `OpenAI HTTP ${response.status}`,
      };
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const content = payload.choices?.[0]?.message?.content ?? '';

    return parseAndValidateJson(
      content,
      opts.schema,
      { ms: elapsed, provider: 'openai', model },
      coercedNullablePaths,
    );
  } catch (err) {
    const elapsed = Math.max(1, Date.now() - startedAt);
    if (isAbortError(err)) {
      return { ok: false, reason: 'timeout', ms: elapsed, error: 'OpenAI request timed out' };
    }
    return { ok: false, reason: 'error', ms: elapsed, error: 'OpenAI network failure' };
  } finally {
    clearTimeout(timer);
  }
}
