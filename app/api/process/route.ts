import { NextResponse } from 'next/server';
import { z } from 'zod';
import { nowIST, tryToISTDateISO } from '@/lib/core/dates';
import { runPipeline, runPipelineGraph } from '@/lib/core/pipeline';
import { TradeSchema } from '@/lib/core/schemas';
import { DEFAULT_WORKER_SETTINGS } from '@/lib/core/stage4-build';
import { STRINGS } from '@/lib/i18n/strings';
import { generateJSON, resolveLlmProvider } from '@/lib/llm';
import type { LlmProvider } from '@/lib/llm';
import { checkRateLimit, getClientIp } from '@/lib/server/rate-limit';

const ISO_TIMESTAMP_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

const WorkerSettingsRequestSchema = z.object({
  workerName: z.string().trim().min(1).max(80).default(DEFAULT_WORKER_SETTINGS.workerName),
  businessName: z.string().trim().min(1).max(80).default(DEFAULT_WORKER_SETTINGS.businessName),
  workerPhone: z.string().trim().max(20).default(DEFAULT_WORKER_SETTINGS.workerPhone),
  nextSlipNo: z.string().trim().min(1).max(40).default(STRINGS.whatsapp.draftSlipNo),
  ttsNumberWords: z.boolean().optional(),
});

const ProcessRequestSchema = z.object({
  transcript: z.string().trim().min(1).max(2000),
  provider: z.string().trim().min(1).max(40).optional(),
  confidence: z.number().min(0).max(1).optional(),
  lang: z.string().trim().min(2).max(20).optional(),
  trade: TradeSchema.optional(),
  audioId: z.string().trim().min(1).max(120).optional(),
  now: z
    .string()
    .trim()
    .min(10)
    .max(40)
    .refine(
      (val) => ISO_TIMESTAMP_REGEX.test(val) && tryToISTDateISO(val) !== null,
      {
        message: 'Invalid ISO timestamp',
      },
    )
    .optional(),
  mode: z.enum(['auto', 'rules']).optional(),
  engine: z.enum(['langgraph', 'plain']).optional(),
  settings: WorkerSettingsRequestSchema.optional(),
});

const WarmPingSchema = z.object({
  ok: z.boolean(),
});

function hasProviderApiKey(provider: LlmProvider): boolean {
  if (provider === 'anthropic') return Boolean(process.env.ANTHROPIC_API_KEY?.trim());
  if (provider === 'openai') return Boolean(process.env.OPENAI_API_KEY?.trim());
  if (provider === 'groq') return Boolean(process.env.GROQ_API_KEY?.trim());
  if (provider === 'ollama') return true;
  return Boolean(
    process.env.GEMINI_API_KEY?.trim() || process.env.GROQ_API_KEY?.trim(),
  );
}

export async function GET(req: Request): Promise<NextResponse> {
  const clientIp = getClientIp(req);
  const rate = checkRateLimit(`warmup:${clientIp}`, { limit: 20, windowMs: 60_000 });
  if (!rate.ok) {
    return NextResponse.json(
      { error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': '60' } },
    );
  }

  const url = new URL(req.url);
  const shouldWarm = url.searchParams.get('warm') === '1';
  const provider = resolveLlmProvider();

  if (!shouldWarm || !hasProviderApiKey(provider)) {
    return NextResponse.json(
      { ok: true, warmed: false, provider },
      { status: 200 },
    );
  }

  const pingRes = await generateJSON({
    system: 'Return {"ok":true}. JSON only.',
    user: 'ping',
    schema: WarmPingSchema,
    timeoutMs: 3500,
    temperature: 0,
    thinkingLevel: 'MINIMAL',
  });

  return NextResponse.json(
    {
      ok: true,
      warmed: pingRes.ok,
      provider,
      ms: pingRes.ms,
    },
    { status: 200 },
  );
}

export async function POST(req: Request): Promise<NextResponse> {
  const clientIp = getClientIp(req);
  const rate = checkRateLimit(`process:${clientIp}`, { limit: 30, windowMs: 60_000 });
  if (!rate.ok) {
    return NextResponse.json(
      { error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': '60' } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }

  const parsed = ProcessRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_request' }, { status: 400 });
  }

  const data = parsed.data;
  const input = {
    transcript: data.transcript,
    provider: data.provider ?? 'api',
    ...(data.confidence !== undefined ? { confidence: data.confidence } : {}),
    ...(data.lang ? { lang: data.lang } : {}),
    ...(data.trade ? { trade: data.trade } : {}),
    ...(data.audioId ? { audioId: data.audioId } : {}),
  };

  const runOptions = {
    now: data.now ?? nowIST(),
    ...(data.settings ? { settings: data.settings } : {}),
    ...(data.mode ? { mode: data.mode } : {}),
    timeoutMs: 3500,
  };

  if (data.engine === 'plain') {
    try {
      const plainResult = await runPipeline(input, runOptions);
      return NextResponse.json(plainResult, { status: 200 });
    } catch {
      return NextResponse.json({ error: 'processing_failed' }, { status: 500 });
    }
  }

  try {
    const graphResult = await runPipelineGraph(input, runOptions);
    return NextResponse.json(graphResult, { status: 200 });
  } catch {
    try {
      const fallbackResult = await runPipeline(input, runOptions);
      return NextResponse.json(fallbackResult, { status: 200 });
    } catch {
      return NextResponse.json({ error: 'processing_failed' }, { status: 500 });
    }
  }
}
