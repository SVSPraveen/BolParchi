import { z } from 'zod';
import { parseAndValidateJson } from '@/lib/llm/schema-utils';
import type { GenerateJSONOptions, GenerateJSONResult } from '@/lib/llm/types';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_GEMINI_FALLBACK_MODEL = 'gemini-3.1-flash-lite';

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof Error && err.name === 'AbortError') ||
    (typeof DOMException !== 'undefined' &&
      err instanceof DOMException &&
      err.name === 'AbortError')
  );
}

interface GeminiAttemptResult<T> {
  result: GenerateJSONResult<T>;
  retryable: boolean;
}

async function callGeminiOnce<T>(
  model: string,
  apiKey: string,
  jsonSchema: Record<string, unknown>,
  opts: GenerateJSONOptions<T>,
  attemptTimeoutMs: number,
  startedAt: number,
): Promise<GeminiAttemptResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, attemptTimeoutMs));

  try {
    const generationConfig: Record<string, unknown> = {
      temperature: opts.temperature,
      responseMimeType: 'application/json',
      responseJsonSchema: jsonSchema,
    };

    if (model.includes('gemini-3')) {
      generationConfig.thinkingConfig = {
        thinkingLevel: opts.thinkingLevel ?? 'MINIMAL',
      };
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: opts.system }] },
        contents: [{ role: 'user', parts: [{ text: opts.user }] }],
        generationConfig,
      }),
      signal: controller.signal,
    });

    const elapsed = Math.max(1, Date.now() - startedAt);
    if (!response.ok) {
      const retryable = response.status === 429 || response.status === 503;
      return {
        result: {
          ok: false,
          reason: 'error',
          ms: elapsed,
          error: `Gemini HTTP ${response.status}`,
        },
        retryable,
      };
    }

    const payload = (await response.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{ text?: string; thought?: boolean }>;
        };
      }>;
    };

    const parts = payload.candidates?.[0]?.content?.parts;
    const rawText = Array.isArray(parts)
      ? parts
          .filter((p) => p && !p.thought && typeof p.text === 'string')
          .map((p) => p.text)
          .join('')
      : '';

    const parsed = parseAndValidateJson(rawText, opts.schema, {
      ms: elapsed,
      provider: 'gemini',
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
          error: 'Gemini request timed out',
        },
        retryable: true,
      };
    }
    return {
      result: {
        ok: false,
        reason: 'error',
        ms: elapsed,
        error: 'Gemini network failure',
      },
      retryable: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function generateGeminiJSON<T>(
  opts: GenerateJSONOptions<T>,
): Promise<GenerateJSONResult<T>> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, reason: 'error', ms: 0, error: 'Missing GEMINI_API_KEY' };
  }

  const primaryModel = opts.model ?? (process.env.LLM_MODEL?.trim() || DEFAULT_GEMINI_MODEL);
  const envFallback = process.env.LLM_FALLBACK_MODEL?.trim();
  const configuredFallback =
    opts.fallbackModel !== undefined
      ? opts.fallbackModel
      : envFallback || (primaryModel === DEFAULT_GEMINI_MODEL ? DEFAULT_GEMINI_FALLBACK_MODEL : null);
  const fallbackModel =
    configuredFallback && configuredFallback !== primaryModel ? configuredFallback : null;

  const jsonSchema = opts.jsonSchema ?? (z.toJSONSchema(opts.schema) as Record<string, unknown>);
  const startedAt = Date.now();
  const deadline = startedAt + Math.max(50, opts.timeoutMs);

  const primaryBudget = fallbackModel
    ? Math.max(30, Math.floor(opts.timeoutMs * 0.75))
    : opts.timeoutMs;

  const first = await callGeminiOnce(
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

  const second = await callGeminiOnce(
    fallbackModel,
    apiKey,
    jsonSchema,
    opts,
    remainingMs,
    startedAt,
  );
  return second.result;
}
