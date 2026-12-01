import { z } from 'zod';
import { parseAndValidateJson } from '@/lib/llm/schema-utils';
import type { GenerateJSONOptions, GenerateJSONResult } from '@/lib/llm/types';

export const DEFAULT_OLLAMA_MODEL = 'qwen2.5:7b';
export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof Error && err.name === 'AbortError') ||
    (typeof DOMException !== 'undefined' &&
      err instanceof DOMException &&
      err.name === 'AbortError')
  );
}

/**
 * Local-only Ollama JSON adapter for 8 GB VRAM testing so cloud API quotas stay untouched.
 * Never configured in Vercel production deployment.
 */
export async function generateOllamaJSON<T>(
  opts: GenerateJSONOptions<T>,
): Promise<GenerateJSONResult<T>> {
  const baseUrl = (process.env.OLLAMA_BASE_URL?.trim() || DEFAULT_OLLAMA_BASE_URL).replace(
    /\/+$/,
    '',
  );
  const model =
    opts.model ?? (process.env.OLLAMA_MODEL?.trim() || process.env.LLM_MODEL?.trim() || DEFAULT_OLLAMA_MODEL);
  const jsonSchema = opts.jsonSchema ?? (z.toJSONSchema(opts.schema) as Record<string, unknown>);

  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(100, opts.timeoutMs));

  try {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model,
        stream: false,
        format: jsonSchema,
        options: {
          temperature: opts.temperature,
        },
        messages: [
          { role: 'system', content: opts.system },
          { role: 'user', content: opts.user },
        ],
      }),
      signal: controller.signal,
    });

    const elapsed = Math.max(1, Date.now() - startedAt);
    if (!response.ok) {
      return {
        ok: false,
        reason: 'error',
        ms: elapsed,
        error: `Ollama HTTP ${response.status}`,
      };
    }

    const payload = (await response.json()) as {
      message?: { content?: string };
    };
    const content = payload.message?.content ?? '';

    return parseAndValidateJson(content, opts.schema, {
      ms: elapsed,
      provider: 'ollama',
      model,
    });
  } catch (err) {
    const elapsed = Math.max(1, Date.now() - startedAt);
    if (isAbortError(err)) {
      return { ok: false, reason: 'timeout', ms: elapsed, error: 'Ollama request timed out' };
    }
    return { ok: false, reason: 'error', ms: elapsed, error: 'Ollama connection failure' };
  } finally {
    clearTimeout(timer);
  }
}

