import type { Trade } from '@/lib/core/types';
import type { SttLang } from '@/lib/voice/types';

export interface TranscribeClientOptions {
  trade?: Trade;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export async function transcribeAudioViaApi(
  blob: Blob,
  mimeType: string,
  lang: SttLang,
  options: TranscribeClientOptions = {},
): Promise<string | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 10_000);

  try {
    const form = new FormData();
    form.append('audio', blob, 'recording.webm');
    form.append('mimeType', mimeType || blob.type || 'audio/webm');
    form.append('lang', lang);
    form.append('trade', options.trade ?? 'ac');

    const res = await fetchImpl('/api/transcribe', {
      method: 'POST',
      body: form,
      signal: controller.signal,
    });
    if (!res.ok) {
      return null;
    }
    const payload = (await res.json()) as { ok?: boolean; transcript?: string };
    const text = typeof payload?.transcript === 'string' ? payload.transcript.trim() : '';
    return text.length > 0 ? text : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

