import { generateAnthropicJSON } from '@/lib/llm/anthropic';
import { generateGeminiJSON } from '@/lib/llm/gemini';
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
  if (raw === 'anthropic' || raw === 'openai' || raw === 'gemini') {
    return raw;
  }
  return 'gemini';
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
    case 'gemini':
    default:
      return generateGeminiJSON(opts);
  }
}
