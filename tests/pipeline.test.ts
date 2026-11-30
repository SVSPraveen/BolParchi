import { describe, expect, it, vi } from 'vitest';
import goldenCases from '@/data/golden_cases.json';
import {
  createPipelineGraph,
  createVoiceActionGraph,
  runPipeline,
  runPipelineGraph,
  runVoiceAction,
  runVoiceActionGraph,
} from '@/lib/core/pipeline';
import { STRINGS } from '@/lib/i18n/strings';
import type { ClerkExtractionOutput, Trade } from '@/lib/core/types';
import type { GenerateJSONFn, GenerateJSONOptions, GenerateJSONResult } from '@/lib/llm/types';

const FIXED_NOW = goldenCases._meta.fixedNow;
const SETTINGS = goldenCases._meta.settings;

function makeFixture(
  overrides: Partial<ClerkExtractionOutput>,
): ClerkExtractionOutput {
  return {
    customerName: null,
    place: null,
    vehicle: null,
    items: [],
    statedTotal: null,
    paidNow: null,
    pending: null,
    warranty: null,
    customerPhone: null,
    notes: null,
    ...overrides,
  };
}

const G01_FIXTURE = makeFixture({
  customerName: 'Sharma ji',
  place: 'flat 402',
  items: [
    { name: 'split AC capacitor', kind: 'part', qty: 1, amount: 450, sourceText: 'split AC capacitor badla 450' },
    { name: 'gas top up', kind: 'consumable', qty: 1, amount: 1200, sourceText: 'gas top up 1200' },
    { name: 'service charge', kind: 'labor', qty: 1, amount: 500, sourceText: 'service charge 500' },
  ],
  pending: { amount: 500, dueText: 'Friday', sourceText: 'Friday ko 500 lena hai' },
  warranty: { months: 3, days: null, scope: null },
});

const G03_FIXTURE = makeFixture({
  customerName: 'Gupta ji',
  place: 'teesri manzil',
  items: [
    { name: 'MCB', kind: 'part', qty: 1, amount: null, sourceText: 'MCB badla' },
    { name: 'wiring', kind: 'part', qty: 1, amount: 800, sourceText: 'wiring theek ki 800' },
    { name: 'visit charge', kind: 'labor', qty: 1, amount: 300, sourceText: 'visit charge 300' },
  ],
});

const G05_FIXTURE = makeFixture({
  customerName: 'Patel ji',
  place: 'flat 7',
  items: [
    { name: 'capacitor', kind: 'part', qty: 1, amount: 4500, sourceText: 'capacitor 4500' },
    { name: 'service', kind: 'labor', qty: 1, amount: 300, sourceText: 'service 300' },
  ],
});

function mockOk(data: ClerkExtractionOutput, ms = 25): GenerateJSONFn {
  return async <T>(): Promise<GenerateJSONResult<T>> => ({
    ok: true,
    data: data as unknown as T,
    ms,
    provider: 'gemini',
    model: 'gemini-3.5-flash-lite',
  });
}

describe('M3 LangGraph pipeline + subgraphs + runPipeline parity', () => {
  it('compiles parent graph with 4 subgraphs and executes hero transcript cleanly with full 4-stage trace and zero PII', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const graph = createPipelineGraph({
      now: FIXED_NOW,
      settings: SETTINGS,
      generateJSONFn: mockOk(G01_FIXTURE),
    });
    expect(graph).toBeDefined();

    const result = await runPipelineGraph(
      {
        transcript: g01.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      {
        now: FIXED_NOW,
        settings: SETTINGS,
        generateJSONFn: mockOk(G01_FIXTURE),
      },
    );

    expect(result.engine).toBe('langgraph');
    expect(result.exit).toBe('ready');
    expect(result.usedFallback).toBe(false);
    expect(result.question).toBeUndefined();
    expect(result.slip?.total).toBe(2150);
    expect(result.slip?.paid).toBe(1650);
    expect(result.slip?.pending).toMatchObject({ amount: 500, dueDate: '2026-12-04' });
    expect(result.slip?.warranty).toMatchObject({ months: 3, endDate: '2027-02-28' });
    expect(result.spoken.display).toBe(g01.expect!.spokenCheck);
    expect(result.built?.whatsappText).toBe(g01.expect!.whatsappText);
    expect(result.built?.reminder).toBeDefined();
    expect(result.totalMs).toBeGreaterThanOrEqual(0);

    // Trace must include all 4 stages in ascending order with positive timings and sub-nodes
    const stagesSeen = result.trace.map((t) => t.stage);
    expect(stagesSeen).toContain(1);
    expect(stagesSeen).toContain(2);
    expect(stagesSeen).toContain(3);
    expect(stagesSeen).toContain(4);
    expect(result.trace.some((t) => t.stage === 1 && t.node === 'normalize')).toBe(true);
    expect(result.trace.some((t) => t.stage === 1 && t.node === 'qualityGate')).toBe(true);
    expect(result.trace.some((t) => t.stage === 2 && t.node === 'llmExtract')).toBe(true);
    expect(result.trace.some((t) => t.stage === 2 && t.node === 'provenance')).toBe(true);
    expect(result.trace.some((t) => t.stage === 3 && t.node === 'verifier')).toBe(true);
    expect(result.trace.some((t) => t.stage === 4 && t.node === 'whatsapp')).toBe(true);
    expect(result.trace.some((t) => t.stage === 4 && t.node === 'reminder')).toBe(true);
    for (const entry of result.trace) {
      expect(entry.ms).toBeGreaterThanOrEqual(1);
      // Zero PII or raw transcript leakage in trace summaries
      expect(entry.inputSummary).not.toContain('Sharma');
      expect(entry.outputSummary).not.toContain('Sharma');
      expect(entry.inputSummary).not.toContain('capacitor');
      expect(entry.outputSummary).not.toContain('capacitor');
    }
  });

  it('exits early at Stage 1 (needs_repeat -> S02) without invoking LLM or Stages 2/3/4', async () => {
    const g09 = goldenCases.cases.find((c) => c.id === 'G09')!;
    const llmSpy = vi.fn(mockOk(G01_FIXTURE));

    const result = await runPipelineGraph(
      {
        transcript: g09.transcript!,
        provider: 'webspeech',
        confidence: g09.sttConfidence,
        trade: 'ac',
      },
      {
        now: FIXED_NOW,
        settings: SETTINGS,
        generateJSONFn: llmSpy as unknown as GenerateJSONFn,
      },
    );

    expect(llmSpy).not.toHaveBeenCalled();
    expect(result.exit).toBe('needs_repeat');
    expect(result.slip).toBeUndefined();
    expect(result.question).toBeUndefined();
    expect(result.built).toBeUndefined();
    expect(result.spoken).toEqual({
      display: STRINGS.spoken.s02.display,
      tts: STRINGS.spoken.s02.tts,
    });
    expect(result.trace.every((t) => t.stage === 1)).toBe(true);
    expect(result.trace.some((t) => t.node === 'noiseExit')).toBe(true);
  });

  it('exits at Stage 3 (question -> ask) without running Stage 4 Builder, while exposing card + question', async () => {
    const g03 = goldenCases.cases.find((c) => c.id === 'G03')!;
    const result = await runPipelineGraph(
      {
        transcript: g03.transcript!,
        provider: 'demo',
        trade: 'electrician',
      },
      {
        now: FIXED_NOW,
        settings: SETTINGS,
        generateJSONFn: mockOk(G03_FIXTURE),
      },
    );

    expect(result.exit).toBe('ask');
    expect(result.slip?.status).toBe('needs_input');
    expect(result.question).toMatchObject({
      type: 'missing_price',
      item: 'MCB',
      display: 'MCB kitna likhu?',
    });
    expect(result.spoken.display).toBe('MCB kitna likhu?');
    expect(result.card?.hasBlockingFlags).toBe(true);
    expect(result.card?.canConfirm).toBe(false);
    expect(result.card?.rows[0]?.isAmber).toBe(true);
    expect(result.built).toBeUndefined();
    expect(result.trace.some((t) => t.stage === 4)).toBe(false);
    expect(result.trace.some((t) => t.node === 'questionExit')).toBe(true);
  });

  it('retries invalid JSON inside Clerk subgraph and falls back to stage2-rules on timeout', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;

    const retryMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: 'invalid', error: 'Bad schema', ms: 50 })
      .mockResolvedValueOnce({
        ok: true,
        data: G01_FIXTURE,
        ms: 60,
        provider: 'gemini',
        model: 'gemini-3.5-flash-lite',
      });

    const retried = await runPipelineGraph(
      { transcript: g01.transcript!, provider: 'demo', trade: 'ac' },
      {
        now: FIXED_NOW,
        settings: SETTINGS,
        generateJSONFn: retryMock as unknown as <T>(opts: GenerateJSONOptions<T>) => Promise<GenerateJSONResult<T>>,
      },
    );
    expect(retryMock).toHaveBeenCalledTimes(2);
    expect(retried.usedFallback).toBe(false);
    expect(retried.slip?.total).toBe(2150);
    expect(retried.slip?.flags).not.toContain('low_confidence');

    const timeoutRes = await runPipelineGraph(
      { transcript: g01.transcript!, provider: 'demo', trade: 'ac' },
      {
        now: FIXED_NOW,
        settings: SETTINGS,
        generateJSONFn: async () => ({ ok: false, reason: 'timeout', ms: 3500 }),
      },
    );
    expect(timeoutRes.usedFallback).toBe(true);
    expect(timeoutRes.exit).toBe('ready');
    expect(timeoutRes.slip?.flags).toContain('low_confidence');
    expect(timeoutRes.slip?.total).toBe(2150);
    expect(timeoutRes.trace.some((t) => t.stage === 2 && t.node === 'ruleExtract')).toBe(true);
  });

  it('maintains parity between LangGraph runPipelineGraph() and plain-composition runPipeline()', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const g03 = goldenCases.cases.find((c) => c.id === 'G03')!;
    const g05 = goldenCases.cases.find((c) => c.id === 'G05')!;
    const g09 = goldenCases.cases.find((c) => c.id === 'G09')!;

    const pairs: Array<{
      transcript: string;
      trade: Trade;
      confidence?: number;
      fixture: ClerkExtractionOutput;
      mode?: 'auto' | 'rules';
    }> = [
      { transcript: g01.transcript!, trade: 'ac', fixture: G01_FIXTURE },
      { transcript: g01.transcript!, trade: 'ac', fixture: G01_FIXTURE, mode: 'rules' },
      { transcript: g03.transcript!, trade: 'electrician', fixture: G03_FIXTURE },
      { transcript: g05.transcript!, trade: 'ac', fixture: G05_FIXTURE },
      {
        transcript: g09.transcript!,
        trade: 'ac',
        confidence: g09.sttConfidence,
        fixture: G01_FIXTURE,
      },
    ];

    for (const tc of pairs) {
      const opts = {
        now: FIXED_NOW,
        settings: SETTINGS,
        mode: tc.mode,
        generateJSONFn: mockOk(tc.fixture),
      };
      const lg = await runPipelineGraph(
        {
          transcript: tc.transcript,
          provider: 'demo',
          trade: tc.trade,
          ...(tc.confidence !== undefined ? { confidence: tc.confidence } : {}),
        },
        opts,
      );
      const plain = await runPipeline(
        {
          transcript: tc.transcript,
          provider: 'demo',
          trade: tc.trade,
          ...(tc.confidence !== undefined ? { confidence: tc.confidence } : {}),
        },
        opts,
      );

      expect(lg.engine).toBe('langgraph');
      expect(plain.engine).toBe('plain');
      expect(plain.exit).toBe(lg.exit);
      expect(plain.usedFallback).toBe(lg.usedFallback);
      expect(plain.spoken).toEqual(lg.spoken);
      expect(plain.question).toEqual(lg.question);
      expect(plain.slip).toEqual(lg.slip);
      expect(plain.card).toEqual(lg.card);
      expect(plain.built).toEqual(lg.built);
    }
  });

  it('supports the second LangGraph (voice-action loop) for fix, confirm, cancel, repeat, and unknown', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const base = await runPipelineGraph(
      { transcript: g01.transcript!, provider: 'demo', trade: 'ac' },
      { now: FIXED_NOW, settings: SETTINGS, generateJSONFn: mockOk(G01_FIXTURE) },
    );

    expect(createVoiceActionGraph({ now: FIXED_NOW, settings: SETTINGS })).toBeDefined();

    // 1. Fix ("Service 600 karo") -> runs patch + Stage 3 + Stage 4 ONLY (no Stage 1 or 2)
    const fixed = await runVoiceActionGraph(base.state, 'Service 600 karo', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    expect(fixed.action).toBe('patched');
    expect(fixed.slip?.total).toBe(2250);
    expect(fixed.spoken.display).toBe(g01.followUps![0]!.expect.spokenCheck);
    const fixStages = fixed.trace.slice(base.trace.length).map((t) => t.stage);
    expect(fixStages).not.toContain(1);
    expect(fixStages).not.toContain(2);
    expect(fixStages).toContain(3);
    expect(fixStages).toContain(4);

    // 2. Confirm ("Haan bhejo") -> lock -> sendWhatsApp -> saveReminder -> S08
    const confirmed = await runVoiceActionGraph(fixed.state, 'Haan bhejo', {
      now: FIXED_NOW,
      settings: SETTINGS,
      slipNo: 'BP-20261130-001',
    });
    expect(confirmed.action).toBe('confirm');
    expect(confirmed.slip?.status).toBe('confirmed');
    expect(confirmed.slip?.slipNo).toBe('BP-20261130-001');
    expect(confirmed.slip?.lockedAt).toBe(FIXED_NOW);
    expect(confirmed.whatsappLink).toContain('https://wa.me/');
    expect(confirmed.reminder).toMatchObject({
      amount: 500,
      dueDate: '2026-12-04',
    });
    expect(confirmed.spoken.display).toBe('Bhej diya. Friday ko 500 yaad dila dunga.');

    // Parity with plain runVoiceAction
    const confirmedPlain = await runVoiceAction(fixed.state, 'Haan bhejo', {
      now: FIXED_NOW,
      settings: SETTINGS,
      slipNo: 'BP-20261130-001',
    });
    expect(confirmedPlain.action).toBe(confirmed.action);
    expect(confirmedPlain.slip).toEqual(confirmed.slip);
    expect(confirmedPlain.spoken).toEqual(confirmed.spoken);
    expect(confirmedPlain.reminder).toEqual(confirmed.reminder);

    // 3. Cancel / Repeat / Unknown
    const cancelled = await runVoiceActionGraph(base.state, 'ruko mat bhejo', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    expect(cancelled.action).toBe('cancel');
    expect(cancelled.spoken.display).toBe(STRINGS.spoken.s11.display);

    const repeated = await runVoiceActionGraph(base.state, 'phir se bolo', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    expect(repeated.action).toBe('repeat');
    expect(repeated.spoken.display).toBe(base.spoken.display);

    const unknown = await runVoiceActionGraph(base.state, 'kuch random shabd', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    expect(unknown.action).toBe('unknown');
    expect(unknown.spoken.display).toBe(STRINGS.spoken.s10.display);

    // 4. Blocking open question rejects confirm and gibberish with action='ask' in both engines
    const g03 = goldenCases.cases.find((c) => c.id === 'G03')!;
    const askState = await runPipelineGraph(
      { transcript: g03.transcript!, provider: 'demo', trade: 'electrician' },
      { now: FIXED_NOW, settings: SETTINGS, generateJSONFn: mockOk(G03_FIXTURE) },
    );
    const blockedConfirmGraph = await runVoiceActionGraph(askState.state, 'haan bhejo', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    const blockedConfirmPlain = await runVoiceAction(askState.state, 'haan bhejo', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    expect(blockedConfirmGraph.action).toBe('ask');
    expect(blockedConfirmPlain.action).toBe('ask');
    expect(blockedConfirmGraph.spoken.display).toBe('MCB kitna likhu?');
    expect(blockedConfirmPlain.spoken.display).toBe('MCB kitna likhu?');

    const blockedUnknownGraph = await runVoiceActionGraph(askState.state, 'kuch bhi random', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    const blockedUnknownPlain = await runVoiceAction(askState.state, 'kuch bhi random', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    expect(blockedUnknownGraph.action).toBe('ask');
    expect(blockedUnknownPlain.action).toBe('ask');
    expect(blockedUnknownGraph.spoken.display).toBe('MCB kitna likhu?');
    expect(blockedUnknownPlain.spoken.display).toBe('MCB kitna likhu?');

    // 5. Transitioning from ready (built present) -> ask clears stale built & updates card in both engines
    const magSlipGraph = await runVoiceActionGraph(base.state, 'Capacitor 4500 karo', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    const magSlipPlain = await runVoiceAction(base.state, 'Capacitor 4500 karo', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    expect(magSlipGraph.action).toBe('ask');
    expect(magSlipPlain.action).toBe('ask');
    expect(magSlipGraph.question?.type).toBe('magnitude_slip');
    expect(magSlipPlain.question?.type).toBe('magnitude_slip');
    expect(magSlipGraph.built).toBeUndefined();
    expect(magSlipPlain.built).toBeUndefined();
    expect(magSlipGraph.state.built).toBeUndefined();
    expect(magSlipPlain.state.built).toBeUndefined();
    expect(magSlipGraph.card?.canConfirm).toBe(false);
    expect(magSlipPlain.card?.canConfirm).toBe(false);
    expect(magSlipGraph.card?.hasBlockingFlags).toBe(true);
    expect(magSlipGraph.card?.total).toBe(6200);
    expect(magSlipPlain.card?.total).toBe(6200);

    // 6. Unmatched fix while a blocking question is open preserves action='ask' and re-asks the question
    const unmatchedAskGraph = await runVoiceActionGraph(askState.state, 'gas hata do', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    const unmatchedAskPlain = await runVoiceAction(askState.state, 'gas hata do', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    expect(unmatchedAskGraph.action).toBe('ask');
    expect(unmatchedAskPlain.action).toBe('ask');
    expect(unmatchedAskGraph.spoken.display).toBe('MCB kitna likhu?');
    expect(unmatchedAskPlain.spoken.display).toBe('MCB kitna likhu?');

    // 7. Confirm with no slip in state returns action='unknown' in both engines
    const noSlipState = {
      now: FIXED_NOW,
      tz: 'Asia/Kolkata' as const,
      input: { transcript: '', provider: 'demo', trade: 'ac' as const },
      trace: [],
    };
    const noSlipConfirmGraph = await runVoiceActionGraph(noSlipState, 'haan bhejo', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    const noSlipConfirmPlain = await runVoiceAction(noSlipState, 'haan bhejo', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    expect(noSlipConfirmGraph.action).toBe('unknown');
    expect(noSlipConfirmPlain.action).toBe('unknown');
  });

  it('routes directly to ruleExtract in rules mode without emitting llmExtract/zodValidate trace entries', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const res = await runPipelineGraph(
      { transcript: g01.transcript!, provider: 'demo', trade: 'ac' },
      { now: FIXED_NOW, settings: SETTINGS, mode: 'rules' },
    );
    expect(res.usedFallback).toBe(true);
    expect(res.slip?.total).toBe(2150);
    const stage2Nodes = res.trace.filter((t) => t.stage === 2).map((t) => t.node);
    expect(stage2Nodes).toEqual(['ruleExtract']);
  });

  it('supports multi-turn ready -> ask -> answer -> confirm, ambiguous item ask, and concurrent offline runs', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const base = await runPipelineGraph(
      { transcript: g01.transcript!, provider: 'demo', trade: 'ac' },
      { now: FIXED_NOW, settings: SETTINGS, mode: 'rules' },
    );

    // 1. Multi-turn: ready -> pending_gt_total ask -> answer "500" -> confirm
    const askPendingGraph = await runVoiceActionGraph(base.state, 'Baaki 5000 karo', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    const askPendingPlain = await runVoiceAction(base.state, 'Baaki 5000 karo', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    expect(askPendingGraph.action).toBe('ask');
    expect(askPendingPlain.action).toBe('ask');
    expect(askPendingGraph.question?.type).toBe('pending_gt_total');
    expect(askPendingGraph.built).toBeUndefined();
    expect(askPendingGraph.card?.canConfirm).toBe(false);
    expect(askPendingPlain.card?.canConfirm).toBe(false);

    const recoveredGraph = await runVoiceActionGraph(askPendingGraph.state, '500', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    const recoveredPlain = await runVoiceAction(askPendingPlain.state, '500', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    expect(recoveredGraph.action).toBe('patched');
    expect(recoveredPlain.action).toBe('patched');
    expect(recoveredGraph.slip?.pending?.amount).toBe(500);
    expect(recoveredGraph.slip?.paid).toBe(1650);
    expect(recoveredGraph.card?.canConfirm).toBe(true);
    expect(recoveredGraph.spoken.display).toBe(g01.expect!.spokenCheck);
    expect(recoveredPlain.spoken.display).toBe(g01.expect!.spokenCheck);

    // 2. Ambiguous item clears stale built and sets action='ask' in both engines
    const twoPipes = await runPipelineGraph(
      { transcript: 'Sharma ji copper pipe 300 drain pipe 200', provider: 'demo', trade: 'ac' },
      {
        now: FIXED_NOW,
        settings: SETTINGS,
        generateJSONFn: mockOk(
          makeFixture({
            customerName: 'Sharma ji',
            items: [
              { name: 'Copper Pipe', kind: 'part', qty: 1, amount: 300, sourceText: 'copper pipe 300' },
              { name: 'Drain Pipe', kind: 'part', qty: 1, amount: 200, sourceText: 'drain pipe 200' },
            ],
          }),
        ),
      },
    );
    const ambigGraph = await runVoiceActionGraph(twoPipes.state, 'pipe 500 karo', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    const ambigPlain = await runVoiceAction(twoPipes.state, 'pipe 500 karo', {
      now: FIXED_NOW,
      settings: SETTINGS,
    });
    expect(ambigGraph.action).toBe('ask');
    expect(ambigPlain.action).toBe('ask');
    expect(ambigGraph.question?.type).toBe('ambiguous_item');
    expect(ambigPlain.question?.type).toBe('ambiguous_item');
    expect(ambigGraph.built).toBeUndefined();
    expect(ambigPlain.built).toBeUndefined();
    expect(ambigGraph.card?.canConfirm).toBe(false);
    expect(ambigPlain.card?.canConfirm).toBe(false);

    // 3. Concurrent runs across golden cases in offline rules mode have zero state cross-talk
    const ruleGoldenIds = ['G01', 'G02', 'G10', 'G14'];
    const concurrent = await Promise.all(
      ruleGoldenIds.map(async (id) => {
        const c = goldenCases.cases.find((x) => x.id === id)!;
        const [lg, pl] = await Promise.all([
          runPipelineGraph(
            { transcript: c.transcript!, provider: 'demo', trade: c.trade as Trade },
            { now: FIXED_NOW, settings: SETTINGS, mode: 'rules' },
          ),
          runPipeline(
            { transcript: c.transcript!, provider: 'demo', trade: c.trade as Trade },
            { now: FIXED_NOW, settings: SETTINGS, mode: 'rules' },
          ),
        ]);
        return { c, lg, pl };
      }),
    );
    for (const { c, lg, pl } of concurrent) {
      expect(lg.exit).toBe('ready');
      expect(pl.exit).toBe('ready');
      expect(lg.slip?.total).toBe(c.expect!.total);
      expect(pl.slip?.total).toBe(c.expect!.total);
      expect(pl.spoken).toEqual(lg.spoken);
    }
  });
});
