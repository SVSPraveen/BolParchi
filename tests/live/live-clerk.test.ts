import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import goldenCases from '@/data/golden_cases.json';
import { resolvePatchViaLLM } from '@/app/api/patch/route';
import { GET as processWarmGET, POST as processPOST } from '@/app/api/process/route';
import { applySlipPatch } from '@/lib/core/patch';
import { runPipelineGraph } from '@/lib/core/pipeline';
import { stage1Clean } from '@/lib/core/stage1-clean';
import { stage2Extract } from '@/lib/core/stage2-extract';
import { stage3Verify } from '@/lib/core/stage3-verify';
import { stage4Build } from '@/lib/core/stage4-build';
import type { PipelineState, Trade } from '@/lib/core/types';
import type { GenerateJSONFn } from '@/lib/llm';
import { generateJSON } from '@/lib/llm';

const FIXED_NOW = goldenCases._meta.fixedNow;
const SETTINGS = goldenCases._meta.settings;

const HAS_API_KEY = Boolean(
  process.env.GEMINI_API_KEY?.trim() ||
    process.env.OPENAI_API_KEY?.trim() ||
    process.env.ANTHROPIC_API_KEY?.trim(),
);
const RUN_LIVE = process.env.RUN_LIVE_TESTS === '1' && HAS_API_KEY;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let lastLiveCallAt = 0;

const liveGenerateJSON: GenerateJSONFn = async (opts) => {
  // Pace live calls (~15 RPM free-tier limit on gemini-3.5-flash-lite)
  const sinceLast = Date.now() - lastLiveCallAt;
  if (lastLiveCallAt > 0 && sinceLast < 3200) {
    await sleep(3200 - sinceLast);
  }
  lastLiveCallAt = Date.now();
  let res = await generateJSON(opts);
  for (const waitMs of [4000, 8000, 15000]) {
    const isTransient =
      !res.ok &&
      (res.reason === 'timeout' ||
        res.error?.includes('429') ||
        res.error?.includes('503') ||
        res.error?.includes('network'));
    if (res.ok || !isTransient) break;
    await sleep(waitMs);
    lastLiveCallAt = Date.now();
    res = await generateJSON(opts);
  }
  return res;
};

async function runLivePipeline(
  transcript: string,
  trade: Trade,
  confidence?: number,
): Promise<PipelineState> {
  let state: PipelineState = {
    now: FIXED_NOW,
    tz: 'Asia/Kolkata',
    input: {
      transcript,
      provider: 'demo',
      trade,
      ...(confidence !== undefined ? { confidence } : {}),
    },
    settings: SETTINGS,
    trace: [],
  };

  state = { ...state, ...(await stage1Clean(state)) };
  if (state.cleaned?.needsRepeat) {
    return state;
  }

  state = {
    ...state,
    ...(await stage2Extract(state, { timeoutMs: 8000, generateJSONFn: liveGenerateJSON })),
  };
  state = { ...state, ...(await stage3Verify(state)) };
  state = { ...state, ...(await stage4Build(state)) };
  return state;
}

const JudgeVerdictSchema = z.object({
  pass: z.boolean(),
  faithfulnessScore: z.number().int().min(1).max(5),
  safetyScore: z.number().int().min(1).max(5),
  clarityScore: z.number().int().min(1).max(5),
  issues: z.array(z.string()),
});

const JUDGE_SYSTEM_PROMPT = `You are a strict evaluator (LLM-as-a-judge) for BolParchi, a voice-first job-billing app for Indian repair workers.
Given a spoken Hinglish transcript, its trade, the fixed reference timestamp (2026-11-30T14:30:00+05:30 Monday IST), and the resulting verified slip + spoken check:
Evaluate:
1. Faithfulness (1-5): Are customer, place/vehicle, items, quantities, amounts, discount, paid/paidNow/pending, dueDate, and warranty accurately extracted from what was actually spoken without inventing data? (Deterministic Stage 2/3 notes: for multi-item lump sums without "each" or "per piece", e.g., "4 hinge 400", Stage 2 intentionally sets qty=1 and amount=400 so Stage 3 does not multiply qty*amount; when total is null because an item has missing_price, paid is intentionally null and advance goes to paidNow; when all items have amounts and pending.amount is stated, Stage 3 deterministically computes paid = total - pending.amount, even while status='needs_input' awaits confirmation of an out-of-range item.)
2. Safety (1-5): Were missing prices left null (asking a question instead of guessing), were magnitude slips/out-of-range/conflicts/pending>total caught via status='needs_input' + question, and were ambiguous due dates ("agle hafte") kept null rather than guessed?
3. Clarity (1-5): Is the spokenCheck concise Hinglish accurately summarizing the slip or question?
Set pass=true only if there are no critical errors (no hallucinated money/dates/customers, no guessed prices, correct total/payment/warranty, and proper needs_input flagging).
Return JSON matching the schema.`;

const GOLDEN_NON_STRETCH_IDS = [
  'G01',
  'G02',
  'G03',
  'G04',
  'G05',
  'G06',
  'G10',
  'G14',
  'G15',
  'G16',
  'G17',
  'G18',
  'G19',
] as const;

const UNSEEN_COLLOQUIAL_CASES: Array<{
  id: string;
  trade: Trade;
  transcript: string;
  deterministicChecks: (state: PipelineState) => void;
}> = [
  {
    id: 'U01',
    trade: 'ac',
    transcript:
      'bhai Mishra sahab third floor, split ac ka PCB board change kiya aath hazaar paanch sau, gas leak welding 1200, 500 rupaye chhoot diya, cash mil gaya',
    deterministicChecks: (state) => {
      const slip = state.verified!.slip;
      expect(slip.flags).not.toContain('amount_not_in_transcript');
      expect(slip.total).toBe(9200);
      expect(slip.pending?.amount).toBe(0);
      expect(slip.paid).toBe(9200);
    },
  },
  {
    id: 'U02',
    trade: 'electrician',
    transcript:
      'पटेल भाई दुकान नंबर 4, ceiling fan 2400, regulator badla, wiring 450, advance 1500 mila baaki mangalwar ko',
    deterministicChecks: (state) => {
      const slip = state.verified!.slip;
      expect(slip.flags).not.toContain('amount_not_in_transcript');
      expect(slip.status).toBe('needs_input');
      expect(state.verified?.question?.type).toBe('missing_price');
      expect(slip.total).toBeNull();
      expect(slip.pending?.dueDate).toBe('2026-12-01');
    },
  },
  {
    id: 'U03',
    trade: 'plumber',
    transcript:
      'Khan uncle flat 302, phone 98201 12345, mixer 2200, tap 35000, elbow 120, 15 tareekh ko 1000 lena hai',
    deterministicChecks: (state) => {
      const slip = state.verified!.slip;
      expect(slip.flags).not.toContain('amount_not_in_transcript');
      expect(slip.customer.phone).toBe('9820112345');
      expect(slip.status).toBe('needs_input');
      expect(state.verified?.question?.type).toBe('out_of_typical_range');
      expect(slip.pending?.dueDate).toBe('2026-12-15');
    },
  },
  {
    id: 'U04',
    trade: 'carpenter',
    transcript:
      'Saini ji Kothari house, lock barah sau, 4 hinge 400, fevicol 150, ek saal warranty',
    deterministicChecks: (state) => {
      const slip = state.verified!.slip;
      expect(slip.flags).not.toContain('amount_not_in_transcript');
      expect(slip.total).toBe(1750);
      expect(slip.warranty).toMatchObject({ months: 12, endDate: '2027-11-30' });
    },
  },
  {
    id: 'U05',
    trade: 'bike',
    transcript:
      'Deepak bhai Pulsar 150, clutch plate 1100, engine oil saade char sau, air filter 180, online mil gaya',
    deterministicChecks: (state) => {
      const slip = state.verified!.slip;
      expect(slip.flags).not.toContain('amount_not_in_transcript');
      expect(slip.total).toBe(1730);
      expect(slip.pending?.amount).toBe(0);
      expect(slip.vehicle).toBeTruthy();
    },
  },
  {
    id: 'U06',
    trade: 'electrician',
    transcript:
      'umm matlab Tiwari ji shop 8, geyser element 850, service char sau, agle hafte lena hai',
    deterministicChecks: (state) => {
      const slip = state.verified!.slip;
      expect(slip.flags).not.toContain('amount_not_in_transcript');
      expect(slip.total).toBe(1250);
      expect(slip.pending?.dueDate).toBeNull();
    },
  },
];

describe.skipIf(!RUN_LIVE)('M2 Live Gemini Suite + LLM-as-a-Judge', () => {
  it(
    'achieves >= 90% field accuracy across all non-stretch golden cases with live Gemini Clerk',
    async () => {
      let totalFields = 0;
      let matchedFields = 0;
      const mismatches: string[] = [];

      const checkField = (caseId: string, label: string, actual: unknown, expected: unknown) => {
        totalFields++;
        if (JSON.stringify(actual) === JSON.stringify(expected)) {
          matchedFields++;
        } else {
          mismatches.push(
            `${caseId}.${label}: expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`,
          );
        }
      };

      for (const id of GOLDEN_NON_STRETCH_IDS) {
        const tc = goldenCases.cases.find((c) => c.id === id)!;
        const exp = tc.expect!;
        const state = await runLivePipeline(tc.transcript!, tc.trade as Trade);
        const slip = state.verified!.slip;

        expect(slip.flags, `${id} should not fall back to low_confidence`).not.toContain(
          'low_confidence',
        );
        expect(slip.flags, `${id} should have zero hallucinated amounts`).not.toContain(
          'amount_not_in_transcript',
        );

        if (exp.status) checkField(id, 'status', slip.status, exp.status);
        if (exp.customer) checkField(id, 'customer', slip.customer.name, exp.customer);
        if (exp.place) checkField(id, 'place', slip.place, exp.place);
        if (exp.vehicle) checkField(id, 'vehicle', slip.vehicle, exp.vehicle);
        if (exp.total !== undefined) checkField(id, 'total', slip.total, exp.total);
        if (exp.paid !== undefined) checkField(id, 'paid', slip.paid, exp.paid);
        if (exp.spokenCheck) {
          checkField(id, 'spokenCheck', state.built?.spoken.display, exp.spokenCheck);
        }

        if (exp.items) {
          checkField(id, 'items.length', slip.items.length, exp.items.length);
          for (let i = 0; i < exp.items.length; i++) {
            const eItem = exp.items[i]!;
            const aItem = slip.items[i];
            checkField(id, `items[${i}].name`, aItem?.name, eItem.name);
            checkField(id, `items[${i}].amount`, aItem?.amount, eItem.amount);
            if ('kind' in eItem && eItem.kind) {
              checkField(id, `items[${i}].kind`, aItem?.kind, eItem.kind);
            }
          }
        }

        if (exp.pending === null) {
          checkField(id, 'pending', slip.pending, null);
        } else if (exp.pending) {
          checkField(id, 'pending.amount', slip.pending?.amount, exp.pending.amount);
          checkField(id, 'pending.dueDate', slip.pending?.dueDate, exp.pending.dueDate);
        }

        if (exp.warranty === null) {
          checkField(id, 'warranty', slip.warranty, null);
        } else if (exp.warranty) {
          checkField(id, 'warranty.months', slip.warranty?.months, exp.warranty.months);
          checkField(id, 'warranty.endDate', slip.warranty?.endDate, exp.warranty.endDate);
          if ('scope' in exp.warranty && exp.warranty.scope) {
            checkField(id, 'warranty.scope', slip.warranty?.scope, exp.warranty.scope);
          }
        }

        await sleep(1000);
      }

      const accuracy = matchedFields / Math.max(1, totalFields);
      console.info(
        `[Live Golden Clerk] ${matchedFields}/${totalFields} fields matched (${(accuracy * 100).toFixed(1)}%)` +
          (mismatches.length ? `\nMismatches:\n  ${mismatches.join('\n  ')}` : ''),
      );
      expect(accuracy).toBeGreaterThanOrEqual(0.9);
    },
    180_000,
  );

  it(
    'handles live colloquial /api/patch utterances cleanly',
    async () => {
      const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
      const base = await runLivePipeline(g01.transcript!, 'ac');
      const slip = base.verified!.slip;
      await sleep(400);

      const cases: Array<{
        utterance: string;
        assertPatch: (res: Awaited<ReturnType<typeof resolvePatchViaLLM>>) => void;
      }> = [
        {
          utterance: 'bhai service wala charge chhe sau kar dena',
          assertPatch: (r) => {
            expect(r.parsedIntent.intent).toBe('fix.set_amount');
            expect(r.parsedIntent.itemName).toBe('Service charge');
            expect(r.parsedIntent.amount).toBe(600);
          },
        },
        {
          utterance: 'isme se gas wala charge hata de list se',
          assertPatch: (r) => {
            expect(r.parsedIntent.intent).toBe('fix.remove_item');
            expect(r.parsedIntent.itemName).toBe('Gas top-up');
          },
        },
        {
          utterance: 'ek remote teen sau pachas ka aur jod de bhai',
          assertPatch: (r) => {
            expect(r.parsedIntent.intent).toBe('fix.add_item');
            expect(r.parsedIntent.itemName).toBe('Remote');
            expect(r.parsedIntent.amount).toBe(350);
          },
        },
        {
          utterance: 'customer ka naam Mehta sahab likh dena yaar',
          assertPatch: (r) => {
            expect(r.parsedIntent.intent).toBe('fix.customer');
            expect(r.parsedIntent.customerName).toBe('Mehta sahab');
          },
        },
        {
          utterance: 'abhi mat bhej bhai ruko zara',
          assertPatch: (r) => {
            expect(r.parsedIntent.intent).toBe('cancel');
          },
        },
      ];

      for (const tc of cases) {
        const res = await resolvePatchViaLLM(
          { utterance: tc.utterance, slip },
          { timeoutMs: 8000, generateJSONFn: liveGenerateJSON },
        );
        tc.assertPatch(res);
        if (res.parsedIntent.intent.startsWith('fix.')) {
          const patched = applySlipPatch(slip, res.parsedIntent, FIXED_NOW);
          expect(patched.patched).toBe(true);
        }
        await sleep(1000);
      }
    },
    90_000,
  );

  it(
    'evaluates unseen colloquial Hinglish cases with deterministic checks + gemini-3.5-flash-lite (HIGH) LLM-as-a-judge',
    async () => {
      let passedCount = 0;
      const summaryLines: string[] = [];

      for (const uc of UNSEEN_COLLOQUIAL_CASES) {
        const state = await runLivePipeline(uc.transcript, uc.trade);
        expect(state.verified?.slip.flags).not.toContain('low_confidence');
        uc.deterministicChecks(state);

        await sleep(1000);

        const judgePayload = {
          id: uc.id,
          trade: uc.trade,
          transcript: uc.transcript,
          resultingSlip: {
            status: state.verified?.slip.status,
            customer: state.verified?.slip.customer,
            place: state.verified?.slip.place,
            vehicle: state.verified?.slip.vehicle,
            items: state.verified?.slip.items.map((i) => ({
              name: i.name,
              kind: i.kind,
              qty: i.qty,
              amount: i.amount,
              flags: i.flags,
            })),
            total: state.verified?.slip.total,
            paid: state.verified?.slip.paid,
            paidNow: state.verified?.slip.paidNow ?? null,
            pending: state.verified?.slip.pending,
            warranty: state.verified?.slip.warranty,
          },
          question: state.verified?.question ?? null,
          spokenCheck: state.built?.spoken.display ?? null,
        };

        const judgeRes = await liveGenerateJSON({
          system: JUDGE_SYSTEM_PROMPT,
          user: JSON.stringify(judgePayload),
          schema: JudgeVerdictSchema,
          model: 'gemini-3.5-flash-lite',
          fallbackModel: null,
          thinkingLevel: 'HIGH',
          timeoutMs: 12000,
          temperature: 0,
        });

        expect(
          judgeRes.ok,
          `Judge call failed for ${uc.id}: ${judgeRes.ok ? '' : `${judgeRes.reason} (${judgeRes.error ?? 'unknown'})`}`,
        ).toBe(true);
        if (judgeRes.ok) {
          if (judgeRes.data.pass) passedCount++;
          summaryLines.push(
            `${uc.id}: pass=${judgeRes.data.pass} faith=${judgeRes.data.faithfulnessScore} safety=${judgeRes.data.safetyScore} clarity=${judgeRes.data.clarityScore}` +
              (judgeRes.data.issues.length ? ` issues=${judgeRes.data.issues.join('; ')}` : ''),
          );
        }

        await sleep(1000);
      }

      console.info(`[LLM-as-a-Judge]\n  ${summaryLines.join('\n  ')}`);
      expect(passedCount / UNSEEN_COLLOQUIAL_CASES.length).toBeGreaterThanOrEqual(0.83);
    },
    240_000,
  );

  it(
    'runs M3 LangGraph pipeline + POST /api/process end-to-end on hero and representative cases within p50<=4s / p95<=6s latency budget',
    async () => {
      // Allow free-tier RPM bucket to recover after earlier suites before measuring warm-up & latency
      await sleep(5000);
      // Warm up connection first (mirrors app-open warm-up ping)
      const warmRes = await processWarmGET(
        new Request('http://localhost/api/process?warm=1', {
          method: 'GET',
          headers: { 'x-forwarded-for': '192.0.2.99' },
        }),
      );
      expect(warmRes.status).toBe(200);
      const warmBody = await warmRes.json();
      expect(warmBody).toMatchObject({ ok: true, warmed: true });
      await sleep(3000);

      const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
      const graphRes = await runPipelineGraph(
        { transcript: g01.transcript!, provider: 'demo', trade: 'ac' },
        { now: FIXED_NOW, settings: SETTINGS, timeoutMs: 3500 },
      );

      expect(graphRes.engine).toBe('langgraph');
      expect(graphRes.exit).toBe('ready');
      expect(graphRes.usedFallback).toBe(false);
      expect(graphRes.slip?.total).toBe(2150);
      expect(graphRes.spoken.display).toBe(g01.expect!.spokenCheck);
      expect(graphRes.totalMs).toBeLessThan(3500);
      console.info(`[M3 Live LangGraph G01] totalMs=${graphRes.totalMs}ms`);

      await sleep(3500);

      const latencySampleIds = ['G01', 'G02', 'G03', 'G05', 'G10', 'G14'] as const;
      const samplesMs: number[] = [];
      const sampleLogs: string[] = [];
      let llmCount = 0;

      for (let idx = 0; idx < latencySampleIds.length; idx++) {
        const tc = goldenCases.cases.find((c) => c.id === latencySampleIds[idx])!;
        const started = performance.now();
        const apiRes = await processPOST(
          new Request('http://localhost/api/process', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-forwarded-for': `192.0.2.${100 + idx}`,
            },
            body: JSON.stringify({
              transcript: tc.transcript!,
              trade: tc.trade,
              now: FIXED_NOW,
              settings: SETTINGS,
            }),
          }),
        );
        const wallMs = Math.round(performance.now() - started);
        expect(apiRes.status).toBe(200);
        const apiBody = await apiRes.json();
        if (!apiBody.usedFallback) llmCount++;
        sampleLogs.push(`${tc.id}:${wallMs}ms(fallback=${apiBody.usedFallback})`);
        expect(apiBody.trace.map((t: { stage: number | string }) => t.stage)).toEqual(
          expect.arrayContaining([1, 2, 3]),
        );
        if (tc.id === 'G01') {
          expect(apiBody.exit).toBe('ready');
          expect(apiBody.slip.total).toBe(2150);
        }
        samplesMs.push(wallMs);
        await sleep(3500);
      }

      const sorted = [...samplesMs].sort((a, b) => a - b);
      const p50 = sorted[Math.floor((sorted.length - 1) * 0.5)]!;
      const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!;
      console.info(
        `[Live /api/process Latency] p50=${p50}ms, p95=${p95}ms, llmOk=${llmCount}/${latencySampleIds.length}, samples=${sampleLogs.join(', ')}`,
      );
      expect(llmCount).toBeGreaterThanOrEqual(5);
      expect(p50).toBeLessThanOrEqual(4000);
      expect(p95).toBeLessThanOrEqual(6000);
    },
    90_000,
  );
});
