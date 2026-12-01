import { generateAnthropicJSON } from '@/lib/llm/anthropic';
import { generateGeminiJSON } from '@/lib/llm/gemini';
import { generateGroqJSON } from '@/lib/llm/groq';
import { generateOllamaJSON } from '@/lib/llm/ollama';
import { generateOpenAIJSON } from '@/lib/llm/openai';
import type { GenerateJSONOptions, GenerateJSONResult, LlmProvider } from '@/lib/llm/types';

export type {
  GenerateJSONFn,
  GenerateJSONOptions,
  GenerateJSONResult,
  LlmProvider,
  ThinkingLevel,
} from '@/lib/llm/types';

export function resolveLlmProvider(explicit?: LlmProvider): LlmProvider {
  const raw = (explicit ?? process.env.LLM_PROVIDER ?? 'gemini').toLowerCase().trim();
  if (
    raw === 'anthropic' ||
    raw === 'openai' ||
    raw === 'groq' ||
    raw === 'ollama' ||
    raw === 'gemini'
  ) {
    return raw;
  }
  return 'gemini';
}

function shouldFallbackGeminiToGroq<T>(res: GenerateJSONResult<T>): boolean {
  if (res.ok) return false;
  if (res.reason === 'timeout') return true;
  if (res.reason === 'invalid') return false;
  const err = res.error ?? '';
  return /429|503|502|500|Missing GEMINI_API_KEY|network/i.test(err);
}

export async function generateJSON<T>(
  opts: GenerateJSONOptions<T>,
): Promise<GenerateJSONResult<T>> {
  const provider = resolveLlmProvider(opts.provider);
  switch (provider) {
    case 'anthropic':
      return generateAnthropicJSON(opts);
    case 'openai':
      return generateOpenAIJSON(opts);
    case 'groq':
      return generateGroqJSON(opts);
    case 'ollama':
      return generateOllamaJSON(opts);
    case 'gemini':
    default: {
      const startedAt = Date.now();
      const geminiRes = await generateGeminiJSON(opts);
      if (
        !geminiRes.ok &&
        opts.fallbackModel !== null &&
        process.env.GROQ_API_KEY?.trim() &&
        shouldFallbackGeminiToGroq(geminiRes)
      ) {
        const remainingMs = Math.max(
          50,
          opts.timeoutMs - (Date.now() - startedAt),
        );
        const groqRes = await generateGroqJSON({
          ...opts,
          provider: 'groq',
          model: undefined,
          fallbackModel: undefined,
          timeoutMs: remainingMs,
        });
        if (groqRes.ok) {
          return groqRes;
        }
      }
      return geminiRes;
    }
  }
}
