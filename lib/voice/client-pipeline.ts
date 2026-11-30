import { nowIST } from '@/lib/core/dates';
import { parseIntent } from '@/lib/core/intents';
import { runPipeline, runVoiceAction } from '@/lib/core/pipeline';
import type {
  ParsedIntent,
  PipelineInput,
  PipelineResult,
  PipelineState,
  VoiceActionResult,
  WorkerSettings,
} from '@/lib/core/types';

export interface ClientPipelineOptions {
  now?: string;
  mode?: 'auto' | 'rules';
  settings?: WorkerSettings;
  fetchImpl?: typeof fetch;
}

export interface ClientVoiceActionOptions {
  now?: string;
  slipNo?: string;
  preParsedIntent?: ParsedIntent;
  settings?: WorkerSettings;
  fetchImpl?: typeof fetch;
}

function countWords(text: string): number {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

export async function warmUpPipeline(
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  try {
    await fetchImpl('/api/process?warm=1', { method: 'GET' });
  } catch {
    // Warm-up is best-effort only
  }
}

export async function runClientPipeline(
  input: PipelineInput,
  options: ClientPipelineOptions = {},
): Promise<PipelineResult> {
  const now = options.now ?? nowIST();
  const fetchFn = options.fetchImpl ?? fetch;

  if (options.mode === 'rules') {
    return runPipeline(input, {
      now,
      mode: 'rules',
      settings: options.settings,
    });
  }

  try {
    const response = await fetchFn('/api/process', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transcript: input.transcript,
        provider: input.provider,
        ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
        ...(input.lang ? { lang: input.lang } : {}),
        ...(input.trade ? { trade: input.trade } : {}),
        ...(input.audioId ? { audioId: input.audioId } : {}),
        now,
        ...(options.settings ? { settings: options.settings } : {}),
      }),
    });

    if (!response.ok) {
      return runPipeline(input, {
        now,
        mode: 'rules',
        settings: options.settings,
      });
    }

    const result = (await response.json()) as PipelineResult;
    if (!result || typeof result.exit !== 'string' || !result.state) {
      return runPipeline(input, {
        now,
        mode: 'rules',
        settings: options.settings,
      });
    }
    return result;
  } catch {
    return runPipeline(input, {
      now,
      mode: 'rules',
      settings: options.settings,
    });
  }
}

export async function runClientVoiceAction(
  pipelineState: PipelineState,
  utterance: string,
  options: ClientVoiceActionOptions = {},
): Promise<VoiceActionResult> {
  const now = options.now ?? pipelineState.now ?? nowIST();
  const currentSlip = pipelineState.verified?.slip;
  const currentQuestion = pipelineState.verified?.question;
  let intent =
    options.preParsedIntent ??
    parseIntent(utterance, currentSlip, currentQuestion);

  if (
    intent.intent === 'unknown' &&
    currentSlip &&
    countWords(utterance) > 3
  ) {
    const fetchFn = options.fetchImpl ?? fetch;
    try {
      const response = await fetchFn('/api/patch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          utterance,
          slip: {
            trade: currentSlip.trade,
            customer: { name: currentSlip.customer.name },
            items: currentSlip.items.map((item) => ({
              id: item.id,
              name: item.name,
              kind: item.kind,
              qty: item.qty,
              amount: item.amount,
              ...(item.heardAs ? { heardAs: item.heardAs } : {}),
              flags: item.flags,
            })),
            pending: currentSlip.pending
              ? {
                  amount: currentSlip.pending.amount,
                  dueDate: currentSlip.pending.dueDate,
                  ...(currentSlip.pending.dueText
                    ? { dueText: currentSlip.pending.dueText }
                    : {}),
                }
              : null,
            warranty: currentSlip.warranty
              ? {
                  months: currentSlip.warranty.months,
                  days: currentSlip.warranty.days,
                  scope: currentSlip.warranty.scope,
                }
              : null,
          },
        }),
      });
      if (response.ok) {
        const data = (await response.json()) as { parsedIntent?: ParsedIntent };
        if (data?.parsedIntent?.intent && data.parsedIntent.intent !== 'unknown') {
          intent = data.parsedIntent;
        }
      }
    } catch {
      // Fall back to deterministic unknown intent
    }
  }

  return runVoiceAction(pipelineState, utterance, {
    now,
    slipNo: options.slipNo,
    settings: options.settings,
    preParsedIntent: intent,
  });
}
