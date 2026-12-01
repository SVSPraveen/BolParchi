import { z } from 'zod';
import { parseAndValidateJson } from '@/lib/llm/schema-utils';
import type { GenerateJSONOptions, GenerateJSONResult } from '@/lib/llm/types';

export const DEFAULT_GROQ_MODEL = 'qwen/qwen3.6-27b';
export const DEFAULT_GROQ_FALLBACK_MODEL = 'openai/gpt-oss-20b';

const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof Error && err.name === 'AbortError') ||
    (typeof DOMException !== 'undefined' &&
      err instanceof DOMException &&
      err.name === 'AbortError')
  );
}

function stripThinkingTags(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

interface GroqAttemptResult<T> {
  result: GenerateJSONResult<T>;
  retryable: boolean;
}

async function callGroqOnce<T>(
  model: string,
  apiKey: string,
  jsonSchema: Record<string, unknown>,
  opts: GenerateJSONOptions<T>,
  attemptTimeoutMs: number,
  startedAt: number,
): Promise<GroqAttemptResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, attemptTimeoutMs));

  const systemWithSchema = `${opts.system}\n\nJSON Schema (return valid JSON matching this schema only):\n${JSON.stringify(jsonSchema)}`;

  const body: Record<string, unknown> = {
    model,
    temperature: opts.temperature,
    messages: [
      { role: 'system', content: systemWithSchema },
      { role: 'user', content: opts.user },
    ],
    response_format: { type: 'json_object' },
  };

  if (model.startsWith('qwen/')) {
    body.reasoning_effort = 'none';
  }

  try {
    const response = await fetch(GROQ_CHAT_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const elapsed = Math.max(1, Date.now() - startedAt);
    if (!response.ok) {
      const retryable =
        response.status === 429 ||
        response.status === 503 ||
        response.status === 502 ||
        response.status === 404;
      return {
        result: {
          ok: false,
          reason: 'error',
          ms: elapsed,
          error: `Groq HTTP ${response.status}`,
        },
        retryable,
      };
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const rawContent = payload.choices?.[0]?.message?.content ?? '';
    const cleaned = stripThinkingTags(rawContent);

    const parsed = parseAndValidateJson(cleaned, opts.schema, {
      ms: elapsed,
      provider: 'groq',
      model,
    });

    return { result: parsed, retryable: false };
  } catch (err) {
    const elapsed = Math.max(1, Date.now() - startedAt);
    if (isAbortError(err)) {
      return {
        result: {
          ok: false,
          reason: 'timeout',
          ms: elapsed,
          error: 'Groq request timed out',
        },
        retryable: true,
      };
    }
    return {
      result: {
        ok: false,
        reason: 'error',
        ms: elapsed,
        error: 'Groq network failure',
      },
      retryable: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function generateGroqJSON<T>(
  opts: GenerateJSONOptions<T>,
): Promise<GenerateJSONResult<T>> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, reason: 'error', ms: 0, error: 'Missing GROQ_API_KEY' };
  }

  const primaryModel = opts.model ?? (process.env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL);
  const envFallback = process.env.GROQ_FALLBACK_MODEL?.trim();
  const configuredFallback =
    opts.fallbackModel !== undefined
      ? opts.fallbackModel
      : envFallback || (primaryModel === DEFAULT_GROQ_MODEL ? DEFAULT_GROQ_FALLBACK_MODEL : null);
  const fallbackModel =
    configuredFallback && configuredFallback !== primaryModel ? configuredFallback : null;

  const jsonSchema = opts.jsonSchema ?? (z.toJSONSchema(opts.schema) as Record<string, unknown>);
  const startedAt = Date.now();
  const deadline = startedAt + Math.max(50, opts.timeoutMs);

  const primaryBudget = fallbackModel
    ? Math.max(30, Math.floor(opts.timeoutMs * 0.65))
    : opts.timeoutMs;

  const first = await callGroqOnce(
    primaryModel,
    apiKey,
    jsonSchema,
    opts,
    primaryBudget,
    startedAt,
  );

  if (first.result.ok || !first.retryable || !fallbackModel) {
    return first.result;
  }

  const remainingMs = deadline - Date.now();
  if (remainingMs <= 30) {
    return first.result;
  }

  const second = await callGroqOnce(
    fallbackModel,
    apiKey,
    jsonSchema,
    opts,
    remainingMs,
    startedAt,
  );
  return second.result;
}

