import { z } from 'zod';
import { parseAndValidateJson, toAnthropicToolSchema } from '@/lib/llm/schema-utils';
import type { GenerateJSONOptions, GenerateJSONResult } from '@/lib/llm/types';

const DEFAULT_ANTHROPIC_MODEL = 'claude-haiku-4-5-20251001';

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof Error && err.name === 'AbortError') ||
    (typeof DOMException !== 'undefined' &&
      err instanceof DOMException &&
      err.name === 'AbortError')
  );
}

export async function generateAnthropicJSON<T>(
  opts: GenerateJSONOptions<T>,
): Promise<GenerateJSONResult<T>> {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, reason: 'error', ms: 0, error: 'Missing ANTHROPIC_API_KEY' };
  }

  const model = opts.model ?? (process.env.LLM_MODEL?.trim() || DEFAULT_ANTHROPIC_MODEL);
  const rawSchema = opts.jsonSchema ?? (z.toJSONSchema(opts.schema) as Record<string, unknown>);
  const toolSchema = toAnthropicToolSchema(rawSchema);

  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, opts.timeoutMs));

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 1024,
        temperature: opts.temperature,
        system: opts.system,
        messages: [{ role: 'user', content: opts.user }],
        tools: [
          {
            name: 'emit_json',
            description: 'Emit structured JSON output matching the schema.',
            input_schema: toolSchema,
          },
        ],
        tool_choice: { type: 'tool', name: 'emit_json' },
      }),
      signal: controller.signal,
    });

    const elapsed = Math.max(1, Date.now() - startedAt);
    if (!response.ok) {
      return {
        ok: false,
        reason: 'error',
        ms: elapsed,
        error: `Anthropic HTTP ${response.status}`,
      };
    }

    const payload = (await response.json()) as {
      content?: Array<{ type?: string; name?: string; input?: unknown }>;
    };
    const toolBlock = payload.content?.find(
      (b) => b.type === 'tool_use' && b.name === 'emit_json',
    );
    if (!toolBlock || toolBlock.input === undefined) {
      return {
        ok: false,
        reason: 'invalid',
        ms: elapsed,
        error: 'Missing Anthropic tool_use block',
      };
    }

    return parseAndValidateJson(toolBlock.input, opts.schema, {
      ms: elapsed,
      provider: 'anthropic',
      model,
    });
  } catch (err) {
    const elapsed = Math.max(1, Date.now() - startedAt);
    if (isAbortError(err)) {
      return { ok: false, reason: 'timeout', ms: elapsed, error: 'Anthropic request timed out' };
    }
    return { ok: false, reason: 'error', ms: elapsed, error: 'Anthropic network failure' };
  } finally {
    clearTimeout(timer);
  }
}
