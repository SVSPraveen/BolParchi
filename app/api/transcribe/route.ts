import { NextResponse } from 'next/server';
import { getCanonicalNamesForTrade } from '@/lib/core/glossary';
import type { Trade } from '@/lib/core/types';
import { checkRateLimit, getClientIp } from '@/lib/server/rate-limit';

const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MB safety ceiling
const GROQ_TRANSCRIBE_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const GROQ_WHISPER_MODELS = ['whisper-large-v3-turbo', 'whisper-large-v3'] as const;

const VALID_TRADES = new Set<Trade>([
  'ac',
  'electrician',
  'plumber',
  'carpenter',
  'bike',
  'other',
]);

const STT_TO_ISO639: Record<string, string> = {
  'hi-in': 'hi',
  'en-in': 'en',
  'te-in': 'te',
  'ta-in': 'ta',
  'kn-in': 'kn',
  'ml-in': 'ml',
  'mr-in': 'mr',
  'gu-in': 'gu',
  'bn-in': 'bn',
  'pa-in': 'pa',
};

export function mapSttLangToWhisperIso(lang?: string | null): string | undefined {
  if (!lang) return undefined;
  return STT_TO_ISO639[lang.trim().toLowerCase()];
}

export function buildWhisperPrompt(trade: Trade): string {
  const canonicals = getCanonicalNamesForTrade(trade).slice(0, 14);
  const terms = [
    ...canonicals,
    'service charge',
    'capacitor',
    'warranty',
    'pending',
    'baaki',
    'advance',
    'discount',
    'Haan bhejo',
    'rupees',
  ];
  return `Indian repair job recap (${trade}): ${terms.join(', ')}.`;
}

function extensionForMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a';
  if (lower.includes('ogg')) return 'ogg';
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  return 'webm';
}

export interface TranscribeOptions {
  fetchFn?: typeof fetch;
  groqApiKey?: string;
}

export async function transcribeWithGroqWhisper(
  params: {
    audio: Blob;
    mimeType: string;
    lang?: string;
    trade: Trade;
  },
  options: TranscribeOptions = {},
): Promise<
  | { ok: true; transcript: string; model: string; ms: number }
  | { ok: false; status: number; error: string; ms: number }
> {
  const apiKey = options.groqApiKey ?? process.env.GROQ_API_KEY?.trim() ?? '';
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      error: 'GROQ_API_KEY not configured for Whisper transcription',
      ms: 1,
    };
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const startedAt = Date.now();
  const isoLang = mapSttLangToWhisperIso(params.lang);
  const prompt = buildWhisperPrompt(params.trade);
  const ext = extensionForMime(params.mimeType);

  let lastStatus = 502;
  let lastError = 'Whisper transcription failed';

  for (const model of GROQ_WHISPER_MODELS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const form = new FormData();
      form.append('file', params.audio, `recap.${ext}`);
      form.append('model', model);
      form.append('response_format', 'json');
      form.append('temperature', '0');
      form.append('prompt', prompt);
      if (isoLang) {
        form.append('language', isoLang);
      }

      const res = await fetchImpl(GROQ_TRANSCRIBE_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        body: form,
        signal: controller.signal,
      });

      const elapsed = Math.max(1, Date.now() - startedAt);
      if (!res.ok) {
        lastStatus = res.status === 429 ? 429 : 502;
        lastError = `Groq Whisper HTTP ${res.status}`;
        if (res.status === 429 || res.status === 503 || res.status === 404) {
          continue;
        }
        return { ok: false, status: lastStatus, error: lastError, ms: elapsed };
      }

      const data = (await res.json()) as { text?: string };
      const transcript = typeof data?.text === 'string' ? data.text.trim() : '';
      return {
        ok: true,
        transcript,
        model,
        ms: elapsed,
      };
    } catch (err) {
      lastStatus = err instanceof Error && err.name === 'AbortError' ? 504 : 502;
      lastError = err instanceof Error ? err.message : 'Network error';
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ok: false,
    status: lastStatus,
    error: lastError,
    ms: Math.max(1, Date.now() - startedAt),
  };
}

export async function POST(req: Request): Promise<NextResponse> {
  const clientIp = getClientIp(req);
  const rate = checkRateLimit(`transcribe:${clientIp}`, { limit: 20, windowMs: 60_000 });
  if (!rate.ok) {
    return NextResponse.json(
      { ok: false, error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': '60' } },
    );
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Expected multipart form-data with audio file' },
      { status: 400 },
    );
  }

  const fileEntry = formData.get('audio');
  if (!(fileEntry instanceof Blob) || fileEntry.size === 0) {
    return NextResponse.json(
      { ok: false, error: 'Missing non-empty audio blob' },
      { status: 400 },
    );
  }
  if (fileEntry.size > MAX_AUDIO_BYTES) {
    return NextResponse.json(
      { ok: false, error: 'Audio exceeds 10 MB limit' },
      { status: 413 },
    );
  }

  const rawTrade = String(formData.get('trade') ?? 'ac').trim();
  const trade: Trade = VALID_TRADES.has(rawTrade as Trade)
    ? (rawTrade as Trade)
    : 'ac';
  const rawLang = String(formData.get('lang') ?? '').trim() || undefined;
  const mimeType = fileEntry.type || String(formData.get('mimeType') ?? 'audio/webm');

  const outcome = await transcribeWithGroqWhisper({
    audio: fileEntry,
    mimeType,
    lang: rawLang,
    trade,
  });

  if (!outcome.ok) {
    return NextResponse.json(
      { ok: false, error: outcome.error, ms: outcome.ms },
      { status: outcome.status },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      transcript: outcome.transcript,
      model: outcome.model,
      ms: outcome.ms,
    },
    { status: 200 },
  );
}

