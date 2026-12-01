import type { ZodType } from 'zod';

export type LlmProvider = 'gemini' | 'anthropic' | 'openai' | 'groq' | 'ollama';
export type ThinkingLevel = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';

export interface GenerateJSONOptions<T> {
  system: string;
  user: string;
  schema: ZodType<T>;
  jsonSchema?: Record<string, unknown>;
  timeoutMs: number;
  temperature: 0;
  provider?: LlmProvider;
  model?: string;
  fallbackModel?: string | null;
  thinkingLevel?: ThinkingLevel;
}

export type GenerateJSONResult<T> =
  | {
      ok: true;
      data: T;
      ms: number;
      provider?: LlmProvider;
      model?: string;
    }
  | {
      ok: false;
      reason: 'timeout' | 'invalid' | 'error';
      ms?: number;
      error?: string;
    };

export type GenerateJSONFn = <T>(
  opts: GenerateJSONOptions<T>,
) => Promise<GenerateJSONResult<T>>;
