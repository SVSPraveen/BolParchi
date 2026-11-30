import goldenCases from '@/data/golden_cases.json';
import type { Trade } from '@/lib/core/types';
import type {
  DemoCaseEntry,
  DemoSttAdapter,
  SttError,
  SttFinalResult,
  SttLang,
  SttStartOptions,
} from '@/lib/voice/types';

export function getDemoCases(options?: { onlyDemoTag?: boolean }): DemoCaseEntry[] {
  const cases: DemoCaseEntry[] = [];
  for (const raw of goldenCases.cases) {
    if (typeof raw.transcript !== 'string' || !raw.transcript.trim()) {
      continue;
    }
    const tags = Array.isArray(raw.tags) ? raw.tags : [];
    if (options?.onlyDemoTag && !tags.includes('demo')) {
      continue;
    }
    cases.push({
      id: raw.id,
      title: raw.title,
      tags,
      trade: (raw.trade as Trade | undefined) ?? 'other',
      transcript: raw.transcript,
      ...(typeof raw.sttConfidence === 'number'
        ? { sttConfidence: raw.sttConfidence }
        : {}),
    });
  }
  return cases;
}

export function createDemoSttAdapter(): DemoSttAdapter {
  const interimListeners = new Set<(text: string) => void>();
  const finalListeners = new Set<(r: SttFinalResult) => void>();
  const errorListeners = new Set<(e: SttError) => void>();
  let activeLang: SttLang = 'hi-IN';

  const emitFinal = (result: SttFinalResult) => {
    for (const cb of finalListeners) {
      cb(result);
    }
  };

  const emitError = (err: SttError) => {
    for (const cb of errorListeners) {
      cb(err);
    }
  };

  const triggerTranscript = (
    text: string,
    opts?: { confidence?: number; lang?: SttLang },
  ) => {
    emitFinal({
      text,
      ...(opts?.confidence !== undefined ? { confidence: opts.confidence } : {}),
      lang: opts?.lang ?? activeLang,
      provider: 'demo',
    });
  };

  const triggerCase = (caseId: string): boolean => {
    const found = getDemoCases().find((c) => c.id === caseId);
    if (!found) {
      emitError({
        code: 'demo_case_not_found',
        message: `Demo case ${caseId} not found`,
        recoverable: true,
      });
      return false;
    }
    triggerTranscript(found.transcript, {
      confidence: found.sttConfidence,
      lang: activeLang,
    });
    return true;
  };

  return {
    id: 'demo',
    isSupported: () => true,
    start(opts?: SttStartOptions) {
      activeLang = opts?.lang ?? 'hi-IN';
      if (opts?.demoCaseId) {
        triggerCase(opts.demoCaseId);
      }
    },
    stop() {
      // Demo adapter emits synchronously on triggerCase / triggerTranscript
    },
    abort() {
      // No-op
    },
    dispose() {
      interimListeners.clear();
      finalListeners.clear();
      errorListeners.clear();
    },
    triggerCase,
    triggerTranscript,
    getCases: () => getDemoCases(),
    onInterim(cb) {
      interimListeners.add(cb);
      return () => interimListeners.delete(cb);
    },
    onFinal(cb) {
      finalListeners.add(cb);
      return () => finalListeners.delete(cb);
    },
    onError(cb) {
      errorListeners.add(cb);
      return () => errorListeners.delete(cb);
    },
  };
}

