import { Annotation, END, START, StateGraph } from '@langchain/langgraph/web';
import { nowIST, toISTDateISO } from '@/lib/core/dates';
import { parseIntent } from '@/lib/core/intents';
import { applySlipPatch } from '@/lib/core/patch';
import { ClerkExtractionSchema } from '@/lib/core/schemas';
import {
  cleanEntitiesAndRolesStep,
  cleanNumbersStep,
  cleanQualityStep,
  normalizeTranscriptText,
  stage1Clean,
  stripFillersAndStutters,
} from '@/lib/core/stage1-clean';
import type { AlignedNumberSpan } from '@/lib/core/stage1-clean';
import {
  buildClerkUserPrompt,
  CLERK_SYSTEM_PROMPT,
  extractWithClerk,
  postProcessClerkOutput,
} from '@/lib/core/stage2-extract';
import { ruleExtract, stage2Rules } from '@/lib/core/stage2-rules';
import { stage3Verify, verifySlip } from '@/lib/core/stage3-verify';
import {
  DEFAULT_WORKER_SETTINGS,
  buildReceiptCard,
  buildReminder,
  buildSentConfirmation,
  buildSpokenCheck,
  buildStage4Output,
  buildWhatsAppMessage,
  stage4Build,
} from '@/lib/core/stage4-build';
import { STRINGS } from '@/lib/i18n/strings';
import { generateJSON } from '@/lib/llm';
import type { GenerateJSONFn, GenerateJSONResult } from '@/lib/llm';
import type {
  BuiltOutput,
  CleanedTranscript,
  ClerkExtractionOutput,
  ExtractedSlip,
  Flag,
  ParsedIntent,
  PipelineExitReason,
  PipelineInput,
  PipelineResult,
  PipelineState,
  Question,
  ReceiptCardVM,
  Reminder,
  Slip,
  SpokenLines,
  TraceEntry,
  Trade,
  VoiceActionResult,
  WorkerSettings,
} from '@/lib/core/types';

export interface PipelineRunOptions {
  now?: string;
  settings?: WorkerSettings;
  timeoutMs?: number;
  mode?: 'auto' | 'rules';
  generateJSONFn?: GenerateJSONFn;
}

export interface VoiceActionOptions {
  now?: string;
  settings?: WorkerSettings;
  slipNo?: string;
  preParsedIntent?: ParsedIntent;
}

const traceReducer = (left: TraceEntry[], right: TraceEntry[]): TraceEntry[] => {
  if (!right || right.length === 0) return left;
  const seen = new Set(left);
  const additions = right.filter((entry) => !seen.has(entry));
  return additions.length > 0 ? [...left, ...additions] : left;
};

const PipelineGraphAnnotation = Annotation.Root({
  now: Annotation<string>(),
  tz: Annotation<'Asia/Kolkata'>(),
  input: Annotation<PipelineInput>(),
  settings: Annotation<WorkerSettings | undefined>(),
  // Stage 1 intermediate buffers
  normalizedText: Annotation<string | undefined>(),
  noiseMarkerCount: Annotation<number | undefined>(),
  withoutFillersText: Annotation<string | undefined>(),
  cleanedTextBuf: Annotation<string | undefined>(),
  alignedSpansBuf: Annotation<AlignedNumberSpan[] | undefined>(),
  cleaned: Annotation<CleanedTranscript | undefined>(),
  // Stage 2 intermediate buffers
  clerkOutcome: Annotation<GenerateJSONResult<ClerkExtractionOutput> | undefined>(),
  clerkStartedAtMs: Annotation<number | undefined>(),
  extracted: Annotation<ExtractedSlip | undefined>(),
  usedFallback: Annotation<boolean>({
    reducer: (_, next) => next,
    default: () => false,
  }),
  // Stage 3 & 4 outputs
  verified: Annotation<
    { slip: Slip; question?: Question; flags: Flag[] } | undefined
  >(),
  cardBuf: Annotation<ReceiptCardVM | undefined>(),
  spokenBuf: Annotation<SpokenLines | undefined>(),
  waBuf: Annotation<{ whatsappText: string; whatsappLink: string } | undefined>(),
  reminderBuf: Annotation<Reminder | undefined>(),
  built: Annotation<BuiltOutput | undefined>(),
  exit: Annotation<PipelineExitReason | undefined>(),
  trace: Annotation<TraceEntry[]>({
    reducer: traceReducer,
    default: () => [],
  }),
});

type GraphState = typeof PipelineGraphAnnotation.State;

function makeTrace(
  stage: TraceEntry['stage'],
  node: string,
  startedPerf: number,
  inputSummary: string,
  outputSummary: string,
): TraceEntry {
  return {
    stage,
    node,
    ms: Math.max(1, Math.round(performance.now() - startedPerf)),
    inputSummary,
    outputSummary,
  };
}

function toPipelineState(g: GraphState): PipelineState {
  return {
    now: g.now,
    tz: g.tz,
    input: g.input,
    ...(g.settings ? { settings: g.settings } : {}),
    ...(g.cleaned ? { cleaned: g.cleaned } : {}),
    ...(g.extracted ? { extracted: g.extracted } : {}),
    ...(g.verified ? { verified: g.verified } : {}),
    ...(g.built ? { built: g.built } : {}),
    trace: g.trace,
  };
}

// ============================================================================
// Subgraph 1: Street-Noise & Dialect Cleaner
// ============================================================================
function buildCleanerSubgraph() {
  return new StateGraph(PipelineGraphAnnotation)
    .addNode('normalize', (state) => {
      const started = performance.now();
      const { normalized, noiseMarkerCount } = normalizeTranscriptText(
        state.input.transcript,
      );
      return {
        normalizedText: normalized,
        noiseMarkerCount,
        trace: [
          makeTrace(
            1,
            'normalize',
            started,
            `rawLen=${state.input.transcript.length}`,
            `normLen=${normalized.length}, noise=${noiseMarkerCount}`,
          ),
        ],
      };
    })
    .addNode('fillers', (state) => {
      const started = performance.now();
      const normalized = state.normalizedText ?? '';
      const withoutFillers = stripFillersAndStutters(normalized);
      return {
        withoutFillersText: withoutFillers,
        trace: [
          makeTrace(
            1,
            'fillers',
            started,
            `normLen=${normalized.length}`,
            `cleanLen=${withoutFillers.length}`,
          ),
        ],
      };
    })
    .addNode('numbers', (state) => {
      const started = performance.now();
      const withoutFillers = state.withoutFillersText ?? '';
      const { cleanedText, alignedSpans } = cleanNumbersStep(withoutFillers);
      return {
        cleanedTextBuf: cleanedText,
        alignedSpansBuf: alignedSpans,
        trace: [
          makeTrace(
            1,
            'numbers',
            started,
            `cleanLen=${withoutFillers.length}`,
            `numSpans=${alignedSpans.length}`,
          ),
        ],
      };
    })
    .addNode('entities', (state) => {
      const started = performance.now();
      const trade: Trade = state.input.trade ?? 'other';
      const cleanedText = state.cleanedTextBuf ?? '';
      const alignedSpans = state.alignedSpansBuf ?? [];
      const { entities, numberSpans } = cleanEntitiesAndRolesStep(
        cleanedText,
        alignedSpans,
        trade,
      );
      const existingCleaned: CleanedTranscript = {
        text: cleanedText,
        numberSpans,
        entities,
        quality: 1,
        needsRepeat: false,
      };
      return {
        cleaned: existingCleaned,
        trace: [
          makeTrace(
            1,
            'entities',
            started,
            `trade=${trade}, spans=${numberSpans.length}`,
            `entities=${entities.length}`,
          ),
        ],
      };
    })
    .addNode('qualityGate', (state) => {
      const started = performance.now();
      const prev = state.cleaned!;
      const { quality, needsRepeat } = cleanQualityStep(
        prev.text,
        prev.numberSpans,
        prev.entities,
        state.noiseMarkerCount ?? 0,
        state.input.confidence,
      );
      const cleaned: CleanedTranscript = {
        ...prev,
        quality,
        needsRepeat,
      };
      return {
        cleaned,
        trace: [
          makeTrace(
            1,
            'qualityGate',
            started,
            `spans=${prev.numberSpans.length}, entities=${prev.entities.length}`,
            `q=${quality}, repeat=${needsRepeat}`,
          ),
        ],
      };
    })
    .addEdge(START, 'normalize')
    .addEdge('normalize', 'fillers')
    .addEdge('fillers', 'numbers')
    .addEdge('numbers', 'entities')
    .addEdge('entities', 'qualityGate')
    .addEdge('qualityGate', END)
    .compile();
}

// ============================================================================
// Subgraph 2: Clerk (LLM structured extraction + retry + provenance / rules fallback)
// ============================================================================
function buildClerkSubgraph(options: PipelineRunOptions) {
  const totalBudgetMs = options.timeoutMs ?? 3500;
  const llmCall = options.generateJSONFn ?? generateJSON;
  const forceRules = options.mode === 'rules';

  return new StateGraph(PipelineGraphAnnotation)
    .addNode('llmExtract', async (state) => {
      const started = performance.now();
      const cleaned = state.cleaned!;
      const trade: Trade = state.input.trade ?? 'other';

      if (forceRules) {
        return {
          clerkStartedAtMs: Date.now(),
          clerkOutcome: {
            ok: false,
            reason: 'error',
            ms: 0,
            error: 'rules_mode',
          } satisfies GenerateJSONResult<ClerkExtractionOutput>,
          trace: [
            makeTrace(
              2,
              'llmExtract',
              started,
              `mode=rules, spans=${cleaned.numberSpans.length}`,
              'skipped=rules_mode',
            ),
          ],
        };
      }

      const baseUserPrompt = buildClerkUserPrompt(cleaned, trade);

      const clerkStartedAtMs = Date.now();
      const res = await llmCall({
        system: CLERK_SYSTEM_PROMPT,
        user: baseUserPrompt,
        schema: ClerkExtractionSchema,
        timeoutMs: totalBudgetMs,
        temperature: 0,
        thinkingLevel: 'MINIMAL',
      });

      return {
        clerkStartedAtMs,
        clerkOutcome: res,
        trace: [
          makeTrace(
            2,
            'llmExtract',
            started,
            `textLen=${cleaned.text.length}, spans=${cleaned.numberSpans.length}`,
            res.ok
              ? `ok=true, model=${res.model ?? 'llm'}`
              : `ok=false, reason=${res.reason}`,
          ),
        ],
      };
    })
    .addNode('zodValidate', async (state) => {
      const started = performance.now();
      let res = state.clerkOutcome!;
      const cleaned = state.cleaned!;
      const trade: Trade = state.input.trade ?? 'other';
      let retried = false;

      if (!forceRules && !res.ok && res.reason === 'invalid') {
        const remainingMs =
          totalBudgetMs - (Date.now() - (state.clerkStartedAtMs ?? Date.now()));
        if (remainingMs >= 300) {
          retried = true;
          const baseUserPrompt = buildClerkUserPrompt(cleaned, trade);

          res = await llmCall({
            system: CLERK_SYSTEM_PROMPT,
            user: `${baseUserPrompt}\n\nPrevious JSON failed schema validation: ${res.error ?? 'invalid schema'}. Fix and return valid JSON only.`,
            schema: ClerkExtractionSchema,
            timeoutMs: remainingMs,
            temperature: 0,
            thinkingLevel: 'MINIMAL',
          });
        }
      }

      return {
        clerkOutcome: res,
        trace: [
          makeTrace(
            2,
            'zodValidate',
            started,
            `retried=${retried}`,
            `valid=${res.ok}`,
          ),
        ],
      };
    })
    .addNode('provenance', (state) => {
      const started = performance.now();
      const res = state.clerkOutcome!;
      if (!res.ok) {
        throw new Error('provenance node reached with non-ok clerkOutcome');
      }
      const trade: Trade = state.input.trade ?? 'other';
      const extracted = postProcessClerkOutput(res.data, state.cleaned!, {
        now: state.now,
        trade,
      });
      return {
        extracted,
        usedFallback: false,
        trace: [
          makeTrace(
            2,
            'provenance',
            started,
            `rawItems=${res.data.items.length}`,
            `items=${extracted.items?.length ?? 0}, flags=${extracted.flags?.length ?? 0}, dueResolved=${Boolean(extracted.pending?.dueDate)}`,
          ),
        ],
      };
    })
    .addNode('ruleExtract', (state) => {
      const started = performance.now();
      const trade: Trade = state.input.trade ?? 'other';
      const extracted = ruleExtract(state.cleaned!, {
        now: state.now,
        trade,
        markLowConfidence: true,
      });
      return {
        extracted,
        usedFallback: true,
        trace: [
          makeTrace(
            2,
            'ruleExtract',
            started,
            `textLen=${state.cleaned!.text.length}`,
            `mode=fallback, items=${extracted.items?.length ?? 0}, flags=${extracted.flags?.length ?? 0}`,
          ),
        ],
      };
    })
    .addConditionalEdges(
      START,
      () => (forceRules ? 'ruleExtract' : 'llmExtract'),
      {
        ruleExtract: 'ruleExtract',
        llmExtract: 'llmExtract',
      },
    )
    .addEdge('llmExtract', 'zodValidate')
    .addConditionalEdges(
      'zodValidate',
      (state) => (state.clerkOutcome?.ok ? 'provenance' : 'ruleExtract'),
      {
        provenance: 'provenance',
        ruleExtract: 'ruleExtract',
      },
    )
    .addEdge('provenance', END)
    .addEdge('ruleExtract', END)
    .compile();
}

// ============================================================================
// Subgraph 3: Math Verifier
// ============================================================================
function buildVerifierSubgraph() {
  return new StateGraph(PipelineGraphAnnotation)
    .addNode('verifier', (state) => {
      const started = performance.now();
      const verified = verifySlip({
        extracted: state.extracted,
        existingSlip: state.verified?.slip,
        cleaned: state.cleaned,
        now: state.now,
        trade: state.input.trade,
        input: state.input,
      });
      return {
        verified,
        trace: [
          makeTrace(
            3,
            'verifier',
            started,
            `items=${verified.slip.items.length}, stated=${verified.slip.statedTotal ?? 'null'}`,
            `status=${verified.slip.status}, total=${verified.slip.total ?? 'null'}, q=${verified.question?.type ?? 'none'}`,
          ),
        ],
      };
    })
    .addEdge(START, 'verifier')
    .addEdge('verifier', END)
    .compile();
}

// ============================================================================
// Subgraph 4: Voice-Check & Slip Builder
// ============================================================================
function buildBuilderSubgraph(options?: { isFix?: boolean }) {
  return new StateGraph(PipelineGraphAnnotation)
    .addNode('receiptCard', (state) => {
      const started = performance.now();
      const slip = state.verified!.slip;
      const card = buildReceiptCard(slip, state.now, state.settings);
      return {
        cardBuf: card,
        trace: [
          makeTrace(
            4,
            'receiptCard',
            started,
            `rows=${slip.items.length}`,
            `canConfirm=${card.canConfirm}`,
          ),
        ],
      };
    })
    .addNode('spokenCheck', (state) => {
      const started = performance.now();
      const slip = state.verified!.slip;
      const spoken = state.verified?.question
        ? {
            display: state.verified.question.display,
            tts: state.verified.question.tts,
          }
        : buildSpokenCheck(slip, state.now, {
            isFix: options?.isFix,
            ttsNumberWords: state.settings?.ttsNumberWords,
          });
      return {
        spokenBuf: spoken,
        trace: [
          makeTrace(
            4,
            'spokenCheck',
            started,
            `total=${slip.total ?? 'null'}`,
            `spokenLen=${spoken.display.length}`,
          ),
        ],
      };
    })
    .addNode('whatsapp', (state) => {
      const started = performance.now();
      const slip = state.verified!.slip;
      const wa = buildWhatsAppMessage(slip, state.now, state.settings);
      return {
        waBuf: wa,
        trace: [
          makeTrace(
            4,
            'whatsapp',
            started,
            `items=${slip.items.length}`,
            `waLen=${wa.whatsappText.length}`,
          ),
        ],
      };
    })
    .addNode('reminder', (state) => {
      const started = performance.now();
      const slip = state.verified!.slip;
      const reminder = buildReminder(slip, state.settings);
      const built: BuiltOutput = {
        card: state.cardBuf!,
        spoken: state.spokenBuf!,
        whatsappText: state.waBuf!.whatsappText,
        whatsappLink: state.waBuf!.whatsappLink,
        ...(reminder ? { reminder } : {}),
      };
      return {
        reminderBuf: reminder,
        built,
        exit: state.verified?.question ? 'ask' : 'ready',
        trace: [
          makeTrace(
            4,
            'reminder',
            started,
            `pending=${slip.pending?.amount ?? 'null'}`,
            `reminder=${Boolean(reminder)}`,
          ),
        ],
      };
    })
    .addEdge(START, 'receiptCard')
    .addEdge('receiptCard', 'spokenCheck')
    .addEdge('spokenCheck', 'whatsapp')
    .addEdge('whatsapp', 'reminder')
    .addEdge('reminder', END)
    .compile();
}

// ============================================================================
// Parent Graph: Cleaner -> Clerk -> Verifier -> Builder (with conditional exits)
// ============================================================================
export function createPipelineGraph(options: PipelineRunOptions = {}) {
  const cleanerGraph = buildCleanerSubgraph();
  const clerkGraph = buildClerkSubgraph(options);
  const verifierGraph = buildVerifierSubgraph();
  const builderGraph = buildBuilderSubgraph();

  return new StateGraph(PipelineGraphAnnotation)
    .addNode('cleaner', cleanerGraph)
    .addNode('noiseExit', (state) => {
      const started = performance.now();
      const spoken: SpokenLines = {
        display: STRINGS.spoken.s02.display,
        tts: STRINGS.spoken.s02.tts,
      };
      return {
        exit: 'needs_repeat' as const,
        spokenBuf: spoken,
        trace: [
          makeTrace(
            1,
            'noiseExit',
            started,
            `q=${state.cleaned?.quality ?? 0}`,
            'exit=needs_repeat',
          ),
        ],
      };
    })
    .addNode('clerk', clerkGraph)
    .addNode('verifier', verifierGraph)
    .addNode('questionExit', (state) => {
      const started = performance.now();
      const slip = state.verified!.slip;
      const question = state.verified!.question!;
      const card = buildReceiptCard(slip, state.now, state.settings);
      const spoken: SpokenLines = {
        display: question.display,
        tts: question.tts,
      };
      return {
        exit: 'ask' as const,
        cardBuf: card,
        spokenBuf: spoken,
        trace: [
          makeTrace(
            3,
            'questionExit',
            started,
            `q=${question.type}`,
            'exit=ask',
          ),
        ],
      };
    })
    .addNode('builder', builderGraph)
    .addEdge(START, 'cleaner')
    .addConditionalEdges(
      'cleaner',
      (state) => (state.cleaned?.needsRepeat ? 'noiseExit' : 'clerk'),
      {
        noiseExit: 'noiseExit',
        clerk: 'clerk',
      },
    )
    .addEdge('noiseExit', END)
    .addEdge('clerk', 'verifier')
    .addConditionalEdges(
      'verifier',
      (state) => (state.verified?.question ? 'questionExit' : 'builder'),
      {
        questionExit: 'questionExit',
        builder: 'builder',
      },
    )
    .addEdge('questionExit', END)
    .addEdge('builder', END)
    .compile();
}

export async function runPipelineGraph(
  input: PipelineInput,
  options: PipelineRunOptions = {},
): Promise<PipelineResult> {
  const startedAt = performance.now();
  const now = options.now ?? nowIST();
  const settings = options.settings ?? DEFAULT_WORKER_SETTINGS;

  const graph = createPipelineGraph({ ...options, now, settings });
  const final = await graph.invoke({
    now,
    tz: 'Asia/Kolkata',
    input: {
      ...input,
      trade: input.trade ?? 'other',
    },
    settings,
    trace: [],
    usedFallback: false,
  });

  const totalMs = Math.max(1, Math.round(performance.now() - startedAt));
  const exit: PipelineExitReason =
    final.exit ??
    (final.cleaned?.needsRepeat
      ? 'needs_repeat'
      : final.verified?.question
        ? 'ask'
        : 'ready');

  const spoken: SpokenLines =
    final.spokenBuf ??
    final.built?.spoken ?? {
      display: STRINGS.spoken.s02.display,
      tts: STRINGS.spoken.s02.tts,
    };

  const state = toPipelineState(final);
  const card = final.built?.card ?? final.cardBuf;

  return {
    exit,
    state,
    ...(final.verified?.slip ? { slip: final.verified.slip } : {}),
    ...(final.verified?.question ? { question: final.verified.question } : {}),
    ...(card ? { card } : {}),
    spoken,
    ...(final.built ? { built: final.built } : {}),
    trace: final.trace,
    totalMs,
    usedFallback: final.usedFallback,
    engine: 'langgraph',
  };
}

/**
 * Plain-composition fallback keeping identical `PipelineResult` interfaces and stage behavior.
 */
export async function runPipeline(
  input: PipelineInput,
  options: PipelineRunOptions = {},
): Promise<PipelineResult> {
  const startedAt = performance.now();
  const now = options.now ?? nowIST();
  const settings = options.settings ?? DEFAULT_WORKER_SETTINGS;
  const trade: Trade = input.trade ?? 'other';

  let state: PipelineState = {
    now,
    tz: 'Asia/Kolkata',
    input: { ...input, trade },
    settings,
    trace: [],
  };

  // Stage 1: Cleaner
  state = { ...state, ...(await stage1Clean(state)) };
  if (state.cleaned?.needsRepeat) {
    const noiseStart = performance.now();
    const spoken: SpokenLines = {
      display: STRINGS.spoken.s02.display,
      tts: STRINGS.spoken.s02.tts,
    };
    state = {
      ...state,
      trace: [
        ...state.trace,
        makeTrace(
          1,
          'noiseExit',
          noiseStart,
          `q=${state.cleaned.quality}`,
          'exit=needs_repeat',
        ),
      ],
    };
    return {
      exit: 'needs_repeat',
      state,
      spoken,
      trace: state.trace,
      totalMs: Math.max(1, Math.round(performance.now() - startedAt)),
      usedFallback: false,
      engine: 'plain',
    };
  }

  // Stage 2: Clerk (or deterministic rules when mode === 'rules')
  let usedFallback = false;
  if (options.mode === 'rules') {
    usedFallback = true;
    state = { ...state, ...(await stage2Rules(state)) };
  } else {
    const s2Start = performance.now();
    const clerkRes = await extractWithClerk(state.cleaned!, {
      now,
      trade,
      timeoutMs: options.timeoutMs,
      generateJSONFn: options.generateJSONFn,
    });
    usedFallback = clerkRes.usedFallback;
    state = {
      ...state,
      extracted: clerkRes.extracted,
      trace: [
        ...state.trace,
        makeTrace(
          2,
          usedFallback ? 'ruleExtract' : 'clerk',
          s2Start,
          `textLen=${state.cleaned!.text.length}, spans=${state.cleaned!.numberSpans.length}`,
          `mode=${usedFallback ? 'fallback' : (clerkRes.model ?? 'llm')}, items=${clerkRes.extracted.items?.length ?? 0}, flags=${clerkRes.extracted.flags?.length ?? 0}`,
        ),
      ],
    };
  }

  // Stage 3: Verifier
  state = { ...state, ...(await stage3Verify(state)) };
  const slip = state.verified!.slip;
  const question = state.verified?.question;

  if (question) {
    const askStart = performance.now();
    const card = buildReceiptCard(slip, now, settings);
    const spoken: SpokenLines = {
      display: question.display,
      tts: question.tts,
    };
    state = {
      ...state,
      trace: [
        ...state.trace,
        makeTrace(3, 'questionExit', askStart, `q=${question.type}`, 'exit=ask'),
      ],
    };
    return {
      exit: 'ask',
      state,
      slip,
      question,
      card,
      spoken,
      trace: state.trace,
      totalMs: Math.max(1, Math.round(performance.now() - startedAt)),
      usedFallback,
      engine: 'plain',
    };
  }

  // Stage 4: Builder
  state = { ...state, ...(await stage4Build(state)) };
  const built = state.built!;
  return {
    exit: 'ready',
    state,
    slip,
    card: built.card,
    spoken: built.spoken,
    built,
    trace: state.trace,
    totalMs: Math.max(1, Math.round(performance.now() - startedAt)),
    usedFallback,
    engine: 'plain',
  };
}

// ============================================================================
// Second Graph: Voice-Action Loop (confirm / fix / cancel / repeat / unknown)
// ============================================================================
const VoiceActionAnnotation = Annotation.Root({
  now: Annotation<string>(),
  tz: Annotation<'Asia/Kolkata'>(),
  input: Annotation<PipelineInput>(),
  settings: Annotation<WorkerSettings | undefined>(),
  utterance: Annotation<string>(),
  slipNo: Annotation<string | undefined>(),
  wasNeedsInput: Annotation<boolean>({
    reducer: (_, next) => next,
    default: () => false,
  }),
  parsedIntent: Annotation<ParsedIntent | undefined>(),
  changedFields: Annotation<string[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  action: Annotation<VoiceActionResult['action'] | undefined>(),
  cleaned: Annotation<CleanedTranscript | undefined>(),
  extracted: Annotation<ExtractedSlip | undefined>(),
  verified: Annotation<
    { slip: Slip; question?: Question; flags: Flag[] } | undefined
  >(),
  cardBuf: Annotation<ReceiptCardVM | undefined>(),
  spokenBuf: Annotation<SpokenLines | undefined>(),
  waBuf: Annotation<{ whatsappText: string; whatsappLink: string } | undefined>(),
  reminderBuf: Annotation<Reminder | undefined>(),
  built: Annotation<BuiltOutput | undefined>(),
  trace: Annotation<TraceEntry[]>({
    reducer: traceReducer,
    default: () => [],
  }),
});

function resolveLockedSlipNo(
  slip: Slip,
  now: string,
  settings?: WorkerSettings,
  explicitSlipNo?: string,
): string {
  if (explicitSlipNo?.trim()) return explicitSlipNo.trim();
  if (slip.slipNo?.trim()) return slip.slipNo.trim();
  if (settings?.nextSlipNo && settings.nextSlipNo !== STRINGS.whatsapp.draftSlipNo) {
    return settings.nextSlipNo;
  }
  const compactDate = toISTDateISO(now).replace(/-/g, '');
  return `BP-${compactDate}-001`;
}

export function lockAndBuildConfirmedSlip(
  state: PipelineState,
  options: { now?: string; settings?: WorkerSettings; slipNo?: string } = {},
): {
  state: PipelineState;
  slip: Slip;
  card: ReceiptCardVM;
  spoken: SpokenLines;
  built: BuiltOutput;
  whatsappText: string;
  whatsappLink: string;
  reminder?: Reminder;
  trace: TraceEntry[];
} {
  const now = options.now ?? state.now ?? nowIST();
  const settings = options.settings ?? state.settings ?? DEFAULT_WORKER_SETTINGS;
  const currentSlip = state.verified!.slip;

  const lockStarted = performance.now();
  const slipNo = resolveLockedSlipNo(currentSlip, now, settings, options.slipNo);
  const lockedSlip: Slip = {
    ...currentSlip,
    slipNo,
    status: 'confirmed',
    updatedAt: now,
    lockedAt: now,
  };
  const lockTrace = makeTrace(
    4,
    'lock',
    lockStarted,
    `status=${currentSlip.status}`,
    `status=confirmed, slipNo=${slipNo}`,
  );

  const waStarted = performance.now();
  const wa = buildWhatsAppMessage(lockedSlip, now, settings);
  const finalSlip: Slip = { ...lockedSlip, whatsappLink: wa.whatsappLink };
  const spoken = buildSentConfirmation(finalSlip, now, {
    ttsNumberWords: settings.ttsNumberWords,
  });
  const waTrace = makeTrace(
    4,
    'sendWhatsApp',
    waStarted,
    `total=${finalSlip.total ?? 'null'}`,
    `waLen=${wa.whatsappText.length}`,
  );

  const remStarted = performance.now();
  const reminder = buildReminder(finalSlip, settings);
  const card = buildReceiptCard(finalSlip, now, settings);
  const built: BuiltOutput = {
    card,
    spoken,
    whatsappText: wa.whatsappText,
    whatsappLink: wa.whatsappLink,
    ...(reminder ? { reminder } : {}),
  };
  const remTrace = makeTrace(
    4,
    'saveReminder',
    remStarted,
    `pending=${finalSlip.pending?.amount ?? 'null'}`,
    `reminder=${Boolean(reminder)}`,
  );

  const trace = [...state.trace, lockTrace, waTrace, remTrace];
  const nextState: PipelineState = {
    ...state,
    now,
    settings,
    verified: { slip: finalSlip, flags: finalSlip.flags },
    built,
    trace,
  };
  return {
    state: nextState,
    slip: finalSlip,
    card,
    spoken,
    built,
    whatsappText: wa.whatsappText,
    whatsappLink: wa.whatsappLink,
    ...(reminder ? { reminder } : {}),
    trace,
  };
}

export function createVoiceActionGraph(options: VoiceActionOptions = {}) {
  return new StateGraph(VoiceActionAnnotation)
    .addNode('intent', (state) => {
      const started = performance.now();
      const currentSlip = state.verified?.slip;
      const activeQuestion = state.verified?.question;
      const parsedIntent =
        options.preParsedIntent ??
        parseIntent(state.utterance, currentSlip, activeQuestion);
      const wasNeedsInput = currentSlip?.status === 'needs_input';

      return {
        parsedIntent,
        wasNeedsInput,
        trace: [
          makeTrace(
            'intent',
            'intent',
            started,
            `utteranceLen=${state.utterance.length}`,
            `intent=${parsedIntent.intent}`,
          ),
        ],
      };
    })
    .addNode('lock', (state) => {
      const started = performance.now();
      const slip = state.verified!.slip;
      const slipNo = resolveLockedSlipNo(
        slip,
        state.now,
        state.settings,
        state.slipNo,
      );
      const lockedSlip: Slip = {
        ...slip,
        slipNo,
        status: 'confirmed',
        updatedAt: state.now,
        lockedAt: state.now,
      };
      return {
        verified: {
          ...state.verified!,
          slip: lockedSlip,
        },
        action: 'confirm' as const,
        trace: [
          makeTrace(
            4,
            'lock',
            started,
            `status=${slip.status}`,
            `status=confirmed, slipNo=${slipNo}`,
          ),
        ],
      };
    })
    .addNode('sendWhatsApp', (state) => {
      const started = performance.now();
      const slip = state.verified!.slip;
      const wa = buildWhatsAppMessage(slip, state.now, state.settings);
      const spoken = buildSentConfirmation(slip, state.now, {
        ttsNumberWords: state.settings?.ttsNumberWords,
      });
      const updatedSlip: Slip = {
        ...slip,
        whatsappLink: wa.whatsappLink,
      };
      return {
        verified: {
          ...state.verified!,
          slip: updatedSlip,
        },
        waBuf: wa,
        spokenBuf: spoken,
        trace: [
          makeTrace(
            4,
            'sendWhatsApp',
            started,
            `total=${updatedSlip.total ?? 'null'}`,
            `waLen=${wa.whatsappText.length}`,
          ),
        ],
      };
    })
    .addNode('saveReminder', (state) => {
      const started = performance.now();
      const slip = state.verified!.slip;
      const reminder = buildReminder(slip, state.settings);
      const card = buildReceiptCard(slip, state.now, state.settings);
      const built: BuiltOutput = {
        card,
        spoken: state.spokenBuf!,
        whatsappText: state.waBuf!.whatsappText,
        whatsappLink: state.waBuf!.whatsappLink,
        ...(reminder ? { reminder } : {}),
      };
      return {
        cardBuf: card,
        reminderBuf: reminder,
        built,
        trace: [
          makeTrace(
            4,
            'saveReminder',
            started,
            `pending=${slip.pending?.amount ?? 'null'}`,
            `reminder=${Boolean(reminder)}`,
          ),
        ],
      };
    })
    .addNode('patch', (state) => {
      const started = performance.now();
      const currentSlip = state.verified?.slip;
      const parsedIntent = state.parsedIntent!;
      if (!currentSlip) {
        return {
          action: 'unknown' as const,
          spokenBuf: {
            display: STRINGS.spoken.s10.display,
            tts: STRINGS.spoken.s10.tts,
          },
          trace: [makeTrace('patch', 'patch', started, 'slip=missing', 'action=unknown')],
        };
      }

      const patchRes = applySlipPatch(currentSlip, parsedIntent, state.now);
      if (patchRes.ambiguousQuestion) {
        const needsInputSlip: Slip = { ...currentSlip, status: 'needs_input' };
        const card = buildReceiptCard(needsInputSlip, state.now, state.settings);
        const spoken = {
          display: patchRes.ambiguousQuestion.display,
          tts: patchRes.ambiguousQuestion.tts,
        };
        return {
          action: 'ask' as const,
          changedFields: [],
          verified: {
            slip: needsInputSlip,
            question: patchRes.ambiguousQuestion,
            flags: currentSlip.flags,
          },
          cardBuf: card,
          spokenBuf: spoken,
          built: undefined,
          waBuf: undefined,
          reminderBuf: undefined,
          trace: [
            makeTrace(
              'patch',
              'ambiguousItem',
              started,
              `intent=${parsedIntent.intent}`,
              'action=ask',
            ),
          ],
        };
      }

      if (!patchRes.patched) {
        const activeQuestion = state.verified?.question;
        const isBlockingAsk = Boolean(
          activeQuestion || currentSlip.status === 'needs_input',
        );
        const card =
          isBlockingAsk || !state.built?.card
            ? buildReceiptCard(currentSlip, state.now, state.settings)
            : state.built.card;
        return {
          action: (isBlockingAsk ? 'ask' : 'unknown') as VoiceActionResult['action'],
          changedFields: [],
          cardBuf: card,
          spokenBuf:
            isBlockingAsk && activeQuestion
              ? { display: activeQuestion.display, tts: activeQuestion.tts }
              : {
                  display: STRINGS.spoken.s10.display,
                  tts: STRINGS.spoken.s10.tts,
                },
          trace: [
            makeTrace(
              'patch',
              'patch',
              started,
              `intent=${parsedIntent.intent}`,
              `patched=false, action=${isBlockingAsk ? 'ask' : 'unknown'}`,
            ),
          ],
        };
      }

      return {
        action: 'patched' as const,
        changedFields: patchRes.changedFields,
        verified: {
          slip: patchRes.slip,
          flags: patchRes.slip.flags,
        },
        trace: [
          makeTrace(
            'patch',
            parsedIntent.intent,
            started,
            `intent=${parsedIntent.intent}`,
            `changedCount=${patchRes.changedFields.length}`,
          ),
        ],
      };
    })
    .addNode('verifier', (state) => {
      const started = performance.now();
      const verified = verifySlip({
        existingSlip: state.verified!.slip,
        cleaned: state.cleaned,
        now: state.now,
        trade: state.verified!.slip.trade,
        input: state.input,
      });
      return {
        verified,
        action: verified.question ? ('ask' as const) : ('patched' as const),
        trace: [
          makeTrace(
            3,
            'verifier',
            started,
            `items=${verified.slip.items.length}`,
            `status=${verified.slip.status}, total=${verified.slip.total ?? 'null'}, q=${verified.question?.type ?? 'none'}`,
          ),
        ],
      };
    })
    .addNode('questionExit', (state) => {
      const started = performance.now();
      const slip = state.verified!.slip;
      const question = state.verified!.question!;
      const card = buildReceiptCard(slip, state.now, state.settings);
      const spoken: SpokenLines = {
        display: question.display,
        tts: question.tts,
      };
      return {
        action: 'ask' as const,
        cardBuf: card,
        spokenBuf: spoken,
        built: undefined,
        waBuf: undefined,
        reminderBuf: undefined,
        trace: [
          makeTrace(3, 'questionExit', started, `q=${question.type}`, 'action=ask'),
        ],
      };
    })
    .addNode('builder', (state) => {
      const started = performance.now();
      const slip = state.verified!.slip;
      const isFix = !state.wasNeedsInput && !state.verified?.question;
      const built = buildStage4Output(slip, state.now, {
        settings: state.settings,
        isFix,
      });
      return {
        action: 'patched' as const,
        built,
        cardBuf: built.card,
        spokenBuf: built.spoken,
        waBuf: {
          whatsappText: built.whatsappText,
          whatsappLink: built.whatsappLink,
        },
        reminderBuf: built.reminder,
        trace: [
          makeTrace(
            4,
            'builder',
            started,
            `isFix=${isFix}, total=${slip.total ?? 'null'}`,
            `waLen=${built.whatsappText.length}`,
          ),
        ],
      };
    })
    .addNode('cancelExit', (state) => {
      const started = performance.now();
      const spoken: SpokenLines = {
        display: STRINGS.spoken.s11.display,
        tts: STRINGS.spoken.s11.tts,
      };
      return {
        action: 'cancel' as const,
        spokenBuf: spoken,
        trace: [
          makeTrace(
            'intent',
            'cancelExit',
            started,
            `intent=${state.parsedIntent?.intent ?? 'cancel'}`,
            'action=cancel',
          ),
        ],
      };
    })
    .addNode('repeatExit', (state) => {
      const started = performance.now();
      const q = state.verified?.question;
      const slip = state.verified?.slip;
      const card =
        state.built?.card ??
        (slip ? buildReceiptCard(slip, state.now, state.settings) : undefined);
      const spoken: SpokenLines = q
        ? { display: q.display, tts: q.tts }
        : state.built?.spoken ??
          (slip
            ? buildSpokenCheck(slip, state.now, {
                ttsNumberWords: state.settings?.ttsNumberWords,
              })
            : { display: STRINGS.spoken.s02.display, tts: STRINGS.spoken.s02.tts });
      return {
        action: 'repeat' as const,
        ...(card ? { cardBuf: card } : {}),
        spokenBuf: spoken,
        trace: [
          makeTrace('intent', 'repeatExit', started, 'intent=repeat', 'action=repeat'),
        ],
      };
    })
    .addNode('unknownExit', (state) => {
      const started = performance.now();
      const q = state.verified?.question;
      const slip = state.verified?.slip;
      const isBlockingAsk = Boolean(q || slip?.status === 'needs_input');
      const card =
        state.built?.card ??
        (slip ? buildReceiptCard(slip, state.now, state.settings) : undefined);
      const spoken: SpokenLines =
        isBlockingAsk && q
          ? { display: q.display, tts: q.tts }
          : { display: STRINGS.spoken.s10.display, tts: STRINGS.spoken.s10.tts };
      return {
        action: (isBlockingAsk ? 'ask' : 'unknown') as VoiceActionResult['action'],
        ...(card ? { cardBuf: card } : {}),
        spokenBuf: spoken,
        trace: [
          makeTrace(
            'intent',
            isBlockingAsk ? 'askExit' : 'unknownExit',
            started,
            `intent=${state.parsedIntent?.intent ?? 'unknown'}`,
            `action=${isBlockingAsk ? 'ask' : 'unknown'}`,
          ),
        ],
      };
    })
    .addEdge(START, 'intent')
    .addConditionalEdges(
      'intent',
      (state) => {
        const intent = state.parsedIntent?.intent ?? 'unknown';
        const hasBlockingQuestion = Boolean(
          state.verified?.question || state.verified?.slip.status === 'needs_input',
        );
        if (intent === 'confirm') {
          return hasBlockingQuestion || !state.verified?.slip ? 'unknownExit' : 'lock';
        }
        if (intent === 'cancel') return 'cancelExit';
        if (intent === 'repeat') return 'repeatExit';
        if (intent === 'unknown') return 'unknownExit';
        return 'patch';
      },
      {
        lock: 'lock',
        patch: 'patch',
        cancelExit: 'cancelExit',
        repeatExit: 'repeatExit',
        unknownExit: 'unknownExit',
      },
    )
    .addEdge('lock', 'sendWhatsApp')
    .addEdge('sendWhatsApp', 'saveReminder')
    .addEdge('saveReminder', END)
    .addConditionalEdges(
      'patch',
      (state) => (state.action === 'patched' ? 'verifier' : 'done'),
      {
        verifier: 'verifier',
        done: END,
      },
    )
    .addConditionalEdges(
      'verifier',
      (state) => (state.verified?.question ? 'questionExit' : 'builder'),
      {
        questionExit: 'questionExit',
        builder: 'builder',
      },
    )
    .addEdge('questionExit', END)
    .addEdge('builder', END)
    .addEdge('cancelExit', END)
    .addEdge('repeatExit', END)
    .addEdge('unknownExit', END)
    .compile();
}

export async function runVoiceActionGraph(
  state: PipelineState,
  utterance: string,
  options: VoiceActionOptions = {},
): Promise<VoiceActionResult> {
  const now = options.now ?? state.now ?? nowIST();
  const settings = options.settings ?? state.settings ?? DEFAULT_WORKER_SETTINGS;
  const graph = createVoiceActionGraph({ ...options, now, settings });

  const final = await graph.invoke({
    now,
    tz: state.tz,
    input: state.input,
    settings,
    utterance,
    slipNo: options.slipNo,
    cleaned: state.cleaned,
    extracted: state.extracted,
    verified: state.verified,
    built: state.built,
    trace: state.trace,
    changedFields: [],
    wasNeedsInput: state.verified?.slip.status === 'needs_input',
  });

  const resolvedCard = final.cardBuf ?? final.built?.card;
  const effectiveBuilt = final.action === 'ask' ? undefined : final.built;

  const nextState: PipelineState = {
    now: final.now,
    tz: final.tz,
    input: final.input,
    ...(final.settings ? { settings: final.settings } : {}),
    ...(final.cleaned ? { cleaned: final.cleaned } : {}),
    ...(final.extracted ? { extracted: final.extracted } : {}),
    ...(final.verified ? { verified: final.verified } : {}),
    ...(effectiveBuilt ? { built: effectiveBuilt } : {}),
    trace: final.trace,
  };

  return {
    action: final.action ?? 'unknown',
    intent: final.parsedIntent ?? parseIntent(utterance, state.verified?.slip, state.verified?.question),
    changedFields: final.changedFields,
    state: nextState,
    ...(final.verified?.slip ? { slip: final.verified.slip } : {}),
    ...(final.verified?.question ? { question: final.verified.question } : {}),
    ...(resolvedCard ? { card: resolvedCard } : {}),
    spoken: final.spokenBuf ?? {
      display: STRINGS.spoken.s10.display,
      tts: STRINGS.spoken.s10.tts,
    },
    ...(effectiveBuilt ? { built: effectiveBuilt } : {}),
    ...(effectiveBuilt && final.waBuf?.whatsappText ? { whatsappText: final.waBuf.whatsappText } : {}),
    ...(effectiveBuilt && final.waBuf?.whatsappLink ? { whatsappLink: final.waBuf.whatsappLink } : {}),
    ...(effectiveBuilt && (final.reminderBuf ?? effectiveBuilt.reminder)
      ? { reminder: final.reminderBuf ?? effectiveBuilt.reminder }
      : {}),
    trace: final.trace,
    engine: 'langgraph',
  };
}

/**
 * Plain-composition fallback for the voice-action loop.
 */
export async function runVoiceAction(
  state: PipelineState,
  utterance: string,
  options: VoiceActionOptions = {},
): Promise<VoiceActionResult> {
  const started = performance.now();
  const now = options.now ?? state.now ?? nowIST();
  const settings = options.settings ?? state.settings ?? DEFAULT_WORKER_SETTINGS;
  const currentSlip = state.verified?.slip;
  const activeQuestion = state.verified?.question;
  const intent =
    options.preParsedIntent ?? parseIntent(utterance, currentSlip, activeQuestion);

  let trace = [
    ...state.trace,
    makeTrace(
      'intent',
      'intent',
      started,
      `utteranceLen=${utterance.length}`,
      `intent=${intent.intent}`,
    ),
  ];

  if (intent.intent === 'confirm') {
    if (!currentSlip) {
      const exitStarted = performance.now();
      const spoken = { display: STRINGS.spoken.s10.display, tts: STRINGS.spoken.s10.tts };
      trace = [
        ...trace,
        makeTrace('intent', 'unknownExit', exitStarted, 'intent=confirm', 'action=unknown'),
      ];
      return {
        action: 'unknown',
        intent,
        changedFields: [],
        state: { ...state, trace },
        spoken,
        trace,
        engine: 'plain',
      };
    }

    if (currentSlip.status === 'needs_input' || activeQuestion) {
      const exitStarted = performance.now();
      const card =
        state.built?.card ?? buildReceiptCard(currentSlip, now, settings);
      const spoken = activeQuestion
        ? { display: activeQuestion.display, tts: activeQuestion.tts }
        : { display: STRINGS.spoken.s10.display, tts: STRINGS.spoken.s10.tts };
      trace = [
        ...trace,
        makeTrace('intent', 'askExit', exitStarted, 'intent=confirm', 'action=ask'),
      ];
      return {
        action: 'ask',
        intent,
        changedFields: [],
        state: { ...state, trace },
        slip: currentSlip,
        ...(activeQuestion ? { question: activeQuestion } : {}),
        card,
        spoken,
        trace,
        engine: 'plain',
      };
    }

    const locked = lockAndBuildConfirmedSlip(
      { ...state, trace },
      { now, settings, slipNo: options.slipNo },
    );
    return {
      action: 'confirm',
      intent,
      changedFields: [],
      state: locked.state,
      slip: locked.slip,
      card: locked.card,
      spoken: locked.spoken,
      built: locked.built,
      whatsappText: locked.whatsappText,
      whatsappLink: locked.whatsappLink,
      ...(locked.reminder ? { reminder: locked.reminder } : {}),
      trace: locked.trace,
      engine: 'plain',
    };
  }

  if (intent.intent === 'cancel') {
    const cancelStarted = performance.now();
    const card =
      state.built?.card ??
      (currentSlip ? buildReceiptCard(currentSlip, now, settings) : undefined);
    const spoken = {
      display: STRINGS.spoken.s11.display,
      tts: STRINGS.spoken.s11.tts,
    };
    trace = [
      ...trace,
      makeTrace('intent', 'cancelExit', cancelStarted, 'intent=cancel', 'action=cancel'),
    ];
    return {
      action: 'cancel',
      intent,
      changedFields: [],
      state: { ...state, trace },
      ...(currentSlip ? { slip: currentSlip } : {}),
      ...(card ? { card } : {}),
      ...(state.built ? { built: state.built } : {}),
      spoken,
      trace,
      engine: 'plain',
    };
  }

  if (intent.intent === 'repeat') {
    const repeatStarted = performance.now();
    const card =
      state.built?.card ??
      (currentSlip ? buildReceiptCard(currentSlip, now, settings) : undefined);
    const spoken = activeQuestion
      ? { display: activeQuestion.display, tts: activeQuestion.tts }
      : state.built?.spoken ??
        (currentSlip
          ? buildSpokenCheck(currentSlip, now, {
              ttsNumberWords: settings.ttsNumberWords,
            })
          : { display: STRINGS.spoken.s02.display, tts: STRINGS.spoken.s02.tts });
    trace = [
      ...trace,
      makeTrace('intent', 'repeatExit', repeatStarted, 'intent=repeat', 'action=repeat'),
    ];
    return {
      action: 'repeat',
      intent,
      changedFields: [],
      state: { ...state, trace },
      ...(currentSlip ? { slip: currentSlip } : {}),
      ...(activeQuestion ? { question: activeQuestion } : {}),
      ...(card ? { card } : {}),
      ...(state.built ? { built: state.built } : {}),
      spoken,
      trace,
      engine: 'plain',
    };
  }

  if (intent.intent === 'unknown' || !currentSlip) {
    const exitStarted = performance.now();
    const isBlockingAsk = Boolean(
      activeQuestion || currentSlip?.status === 'needs_input',
    );
    const card =
      state.built?.card ??
      (currentSlip ? buildReceiptCard(currentSlip, now, settings) : undefined);
    const spoken =
      isBlockingAsk && activeQuestion
        ? { display: activeQuestion.display, tts: activeQuestion.tts }
        : {
            display: STRINGS.spoken.s10.display,
            tts: STRINGS.spoken.s10.tts,
          };
    const action: VoiceActionResult['action'] = isBlockingAsk ? 'ask' : 'unknown';
    trace = [
      ...trace,
      makeTrace(
        'intent',
        isBlockingAsk ? 'askExit' : 'unknownExit',
        exitStarted,
        `intent=${intent.intent}`,
        `action=${action}`,
      ),
    ];
    return {
      action,
      intent,
      changedFields: [],
      state: { ...state, trace },
      ...(currentSlip ? { slip: currentSlip } : {}),
      ...(isBlockingAsk && activeQuestion ? { question: activeQuestion } : {}),
      ...(card ? { card } : {}),
      ...(!isBlockingAsk && state.built ? { built: state.built } : {}),
      spoken,
      trace,
      engine: 'plain',
    };
  }

  const wasNeedsInput = currentSlip.status === 'needs_input';
  const patchStarted = performance.now();
  const patchRes = applySlipPatch(currentSlip, intent, now);
  if (patchRes.ambiguousQuestion) {
    const needsInputSlip: Slip = { ...currentSlip, status: 'needs_input' };
    const card = buildReceiptCard(needsInputSlip, now, settings);
    const spoken = {
      display: patchRes.ambiguousQuestion.display,
      tts: patchRes.ambiguousQuestion.tts,
    };
    trace = [
      ...trace,
      makeTrace('patch', 'ambiguousItem', patchStarted, `intent=${intent.intent}`, 'action=ask'),
    ];
    const { built: _staleBuilt, ...stateWithoutBuilt } = state;
    void _staleBuilt;
    const nextState: PipelineState = {
      ...stateWithoutBuilt,
      verified: {
        slip: needsInputSlip,
        question: patchRes.ambiguousQuestion,
        flags: currentSlip.flags,
      },
      trace,
    };
    return {
      action: 'ask',
      intent,
      changedFields: [],
      state: nextState,
      slip: nextState.verified!.slip,
      question: patchRes.ambiguousQuestion,
      card,
      spoken,
      trace,
      engine: 'plain',
    };
  }

  if (!patchRes.patched) {
    const isBlockingAsk = Boolean(
      activeQuestion || currentSlip.status === 'needs_input',
    );
    const card =
      isBlockingAsk || !state.built?.card
        ? buildReceiptCard(currentSlip, now, settings)
        : state.built.card;
    const spoken =
      isBlockingAsk && activeQuestion
        ? { display: activeQuestion.display, tts: activeQuestion.tts }
        : {
            display: STRINGS.spoken.s10.display,
            tts: STRINGS.spoken.s10.tts,
          };
    const action: VoiceActionResult['action'] = isBlockingAsk ? 'ask' : 'unknown';
    trace = [
      ...trace,
      makeTrace(
        'patch',
        'patch',
        patchStarted,
        `intent=${intent.intent}`,
        `patched=false, action=${action}`,
      ),
    ];
    return {
      action,
      intent,
      changedFields: [],
      state: { ...state, trace },
      slip: currentSlip,
      ...(isBlockingAsk && activeQuestion ? { question: activeQuestion } : {}),
      card,
      ...(!isBlockingAsk && state.built ? { built: state.built } : {}),
      spoken,
      trace,
      engine: 'plain',
    };
  }

  trace = [
    ...trace,
    makeTrace('patch', intent.intent, patchStarted, `intent=${intent.intent}`, `changedCount=${patchRes.changedFields.length}`),
  ];

  const verifyStarted = performance.now();
  const verified = verifySlip({
    existingSlip: patchRes.slip,
    cleaned: state.cleaned,
    now,
    trade: patchRes.slip.trade,
    input: state.input,
  });
  trace = [
    ...trace,
    makeTrace(
      3,
      'verifier',
      verifyStarted,
      `items=${verified.slip.items.length}`,
      `status=${verified.slip.status}, total=${verified.slip.total ?? 'null'}, q=${verified.question?.type ?? 'none'}`,
    ),
  ];

  if (verified.question) {
    const exitStarted = performance.now();
    const card = buildReceiptCard(verified.slip, now, settings);
    const spoken = {
      display: verified.question.display,
      tts: verified.question.tts,
    };
    trace = [
      ...trace,
      makeTrace(3, 'questionExit', exitStarted, `q=${verified.question.type}`, 'action=ask'),
    ];
    const { built: _staleBuilt, ...stateWithoutBuilt } = state;
    void _staleBuilt;
    return {
      action: 'ask',
      intent,
      changedFields: patchRes.changedFields,
      state: { ...stateWithoutBuilt, now, settings, verified, trace },
      slip: verified.slip,
      question: verified.question,
      card,
      spoken,
      trace,
      engine: 'plain',
    };
  }

  const buildStarted = performance.now();
  const built = buildStage4Output(verified.slip, now, {
    settings,
    isFix: !wasNeedsInput,
  });
  trace = [
    ...trace,
    makeTrace(4, 'builder', buildStarted, `isFix=${!wasNeedsInput}, total=${verified.slip.total ?? 'null'}`, `waLen=${built.whatsappText.length}`),
  ];

  return {
    action: 'patched',
    intent,
    changedFields: patchRes.changedFields,
    state: { ...state, now, settings, verified, built, trace },
    slip: verified.slip,
    card: built.card,
    spoken: built.spoken,
    built,
    whatsappText: built.whatsappText,
    whatsappLink: built.whatsappLink,
    ...(built.reminder ? { reminder: built.reminder } : {}),
    trace,
    engine: 'plain',
  };
}
