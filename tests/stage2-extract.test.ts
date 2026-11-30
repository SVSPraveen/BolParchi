import { describe, expect, it, vi } from 'vitest';
import goldenCases from '@/data/golden_cases.json';
import { stage1Clean } from '@/lib/core/stage1-clean';
import { stage2Extract } from '@/lib/core/stage2-extract';
import { stage3Verify } from '@/lib/core/stage3-verify';
import { stage4Build } from '@/lib/core/stage4-build';
import type { ClerkExtractionOutput, PipelineState, Trade } from '@/lib/core/types';
import type { GenerateJSONOptions, GenerateJSONResult } from '@/lib/llm/types';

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

const GOLDEN_FIXTURES: Record<string, ClerkExtractionOutput> = {
  G01: makeFixture({
    customerName: 'Sharma ji',
    place: 'flat 402',
    items: [
      { name: 'split AC capacitor', kind: 'part', qty: 1, amount: 450, sourceText: 'split AC capacitor badla 450' },
      { name: 'gas top up', kind: 'consumable', qty: 1, amount: 1200, sourceText: 'gas top up 1200' },
      { name: 'service charge', kind: 'labor', qty: 1, amount: 500, sourceText: 'service charge 500' },
    ],
    pending: { amount: 500, dueText: 'Friday', sourceText: 'Friday ko 500 lena hai' },
    warranty: { months: 3, days: null, scope: null },
  }),
  G02: makeFixture({
    customerName: 'Verma ji',
    place: 'B block 12',
    items: [
      { name: 'kapasiter', kind: 'part', qty: 1, amount: 450, sourceText: 'kapasiter badla 450' },
      { name: 'gas bharai', kind: 'consumable', qty: 1, amount: 1200, sourceText: 'gas bharai 1200' },
      { name: 'service', kind: 'labor', qty: 1, amount: 500, sourceText: 'service 500' },
    ],
    pending: { amount: 0, dueText: null, sourceText: 'paisa pura mil gaya' },
    warranty: { months: 6, days: null, scope: null },
  }),
  G03: makeFixture({
    customerName: 'Gupta ji',
    place: 'teesri manzil',
    items: [
      { name: 'MCB', kind: 'part', qty: 1, amount: null, sourceText: 'MCB badla' },
      { name: 'wiring', kind: 'part', qty: 1, amount: 800, sourceText: 'wiring theek ki 800' },
      { name: 'visit charge', kind: 'labor', qty: 1, amount: 300, sourceText: 'visit charge 300' },
    ],
  }),
  G04: makeFixture({
    customerName: 'Khan sahab',
    place: 'Andheri flat 11',
    items: [
      { name: 'tap', kind: 'part', qty: 1, amount: 350, sourceText: 'tap badla 350' },
      { name: 'valve', kind: 'part', qty: 1, amount: 200, sourceText: 'valve 200' },
      { name: 'labour', kind: 'labor', qty: 1, amount: 300, sourceText: 'labour 300' },
    ],
    statedTotal: 900,
  }),
  G05: makeFixture({
    customerName: 'Patel ji',
    place: 'flat 7',
    items: [
      { name: 'capacitor', kind: 'part', qty: 1, amount: 4500, sourceText: 'capacitor 4500' },
      { name: 'service', kind: 'labor', qty: 1, amount: 300, sourceText: 'service 300' },
    ],
  }),
  G06: makeFixture({
    customerName: 'Iyer ji',
    place: 'flat 3',
    items: [
      { name: 'fan regulator', kind: 'part', qty: 1, amount: 300, sourceText: 'fan regulator 300' },
      { name: 'labour', kind: 'labor', qty: 1, amount: 100, sourceText: 'labour 100' },
    ],
    pending: { amount: 500, dueText: null, sourceText: '500 lena hai' },
  }),
  G10: makeFixture({
    customerName: 'Rohit bhai',
    vehicle: 'Activa',
    items: [
      { name: 'tappet setting', kind: 'labor', qty: 1, amount: 300, sourceText: 'tappet setting 300' },
      { name: 'chain set', kind: 'part', qty: 1, amount: 900, sourceText: 'chain set badla 900' },
      { name: 'engine oil', kind: 'consumable', qty: 1, amount: 450, sourceText: 'engine oil 450' },
    ],
    warranty: { months: 1, days: null, scope: 'chain pe' },
  }),
  G14: makeFixture({
    customerName: 'Joshi ji',
    place: '2nd floor',
    items: [
      { name: 'fan capacitor', kind: 'part', qty: 1, amount: 150, sourceText: 'fan capacitor 150' },
      { name: 'regulator', kind: 'part', qty: 1, amount: 350, sourceText: 'regulator 350' },
      { name: 'wiring', kind: 'part', qty: 1, amount: 175, sourceText: 'wiring 175' },
    ],
  }),
  G15: makeFixture({
    customerName: 'Nair ji',
    place: 'flat 9',
    items: [
      { name: 'MCB', kind: 'part', qty: 1, amount: 300, sourceText: 'MCB 300' },
      { name: 'service', kind: 'labor', qty: 1, amount: 300, sourceText: 'service 300' },
    ],
    warranty: { months: 3, days: null, scope: null },
  }),
  G16: makeFixture({
    customerName: 'Rao sahab',
    place: 'flat 21',
    items: [
      { name: 'tap', kind: 'part', qty: 1, amount: 400, sourceText: 'tap badla 400' },
      { name: 'labour', kind: 'labor', qty: 1, amount: 300, sourceText: 'labour 300' },
      { name: 'kam kiya', kind: 'discount', qty: 1, amount: 100, sourceText: '100 rupaye kam kiya' },
    ],
  }),
  G17: makeFixture({
    customerName: 'Singh ji',
    place: 'flat 12',
    items: [
      { name: 'geyser element', kind: 'part', qty: 1, amount: 900, sourceText: 'geyser element 900' },
      { name: 'labour', kind: 'labor', qty: 1, amount: 400, sourceText: 'labour 400' },
    ],
    paidNow: 1000,
    pending: { amount: null, dueText: 'Sunday', sourceText: 'baaki Sunday ko' },
  }),
  G18: makeFixture({
    customerName: 'Das ji',
    place: 'flat 4',
    items: [
      { name: 'switch', kind: 'part', qty: 1, amount: 120, sourceText: 'switch badla 120' },
      { name: 'labour', kind: 'labor', qty: 1, amount: 200, sourceText: 'labour 200' },
    ],
    pending: { amount: 320, dueText: 'kal', sourceText: 'kal 320 lena hai' },
  }),
  G19: makeFixture({
    customerName: 'Ali bhai',
    vehicle: 'Splendor',
    items: [
      { name: 'tyre puncture', kind: 'labor', qty: 1, amount: 80, sourceText: 'tyre puncture 80' },
      { name: 'tube', kind: 'part', qty: 1, amount: 250, sourceText: 'tube badla 250' },
    ],
    pending: { amount: 0, dueText: null, sourceText: 'cash mil gaya' },
    warranty: null,
  }),
};

async function runWithMockClerk(
  transcript: string,
  trade: Trade,
  llmCall: <T>(opts: GenerateJSONOptions<T>) => Promise<GenerateJSONResult<T>>,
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
  if (state.cleaned?.needsRepeat) return state;
  state = { ...state, ...(await stage2Extract(state, { generateJSONFn: llmCall })) };
  state = { ...state, ...(await stage3Verify(state)) };
  state = { ...state, ...(await stage4Build(state)) };
  return state;
}

describe('M2 Stage 2 Clerk (mock-model fixtures, provenance, retry, fallback)', () => {
  it('passes all 13 non-stretch golden extraction cases with mock Clerk fixtures + canonicalization', async () => {
    for (const [id, fixture] of Object.entries(GOLDEN_FIXTURES)) {
      const tc = goldenCases.cases.find((c) => c.id === id)!;
      const res = await runWithMockClerk(
        tc.transcript!,
        tc.trade as Trade,
        async <T>() => ({ ok: true, data: fixture as unknown as T, ms: 42 }),
      );

      const slip = res.verified!.slip;
      const exp = tc.expect!;
      expect(slip.flags).not.toContain('low_confidence');
      expect(slip.flags).not.toContain('amount_not_in_transcript');
      if (exp.status) expect(slip.status, `${id} status`).toBe(exp.status);
      if (exp.customer) expect(slip.customer.name, `${id} customer`).toBe(exp.customer);
      if (exp.place) expect(slip.place, `${id} place`).toBe(exp.place);
      if (exp.vehicle) expect(slip.vehicle, `${id} vehicle`).toBe(exp.vehicle);
      if (exp.total !== undefined) expect(slip.total, `${id} total`).toBe(exp.total);
      if (exp.paid !== undefined) expect(slip.paid, `${id} paid`).toBe(exp.paid);
      if (exp.spokenCheck) expect(res.built?.spoken.display, `${id} spokenCheck`).toBe(exp.spokenCheck);
      if (exp.whatsappText) expect(res.built?.whatsappText, `${id} whatsappText`).toBe(exp.whatsappText);
      if (exp.items) {
        expect(slip.items.length, `${id} item count`).toBe(exp.items.length);
        for (let idx = 0; idx < exp.items.length; idx++) {
          expect(slip.items[idx], `${id} item ${idx}`).toMatchObject(exp.items[idx]!);
        }
      }
      if (exp.pending === null) expect(slip.pending).toBeNull();
      else if (exp.pending) expect(slip.pending).toMatchObject(exp.pending);
      if (exp.warranty === null) expect(slip.warranty).toBeNull();
      else if (exp.warranty) expect(slip.warranty).toMatchObject(exp.warranty);
    }

    // G02 preserves heardAs='kapasiter'
    const g02 = goldenCases.cases.find((c) => c.id === 'G02')!;
    const g02Res = await runWithMockClerk(
      g02.transcript!,
      'ac',
      async <T>() => ({ ok: true, data: GOLDEN_FIXTURES.G02 as unknown as T, ms: 20 }),
    );
    expect(g02Res.verified?.slip.items[0]?.heardAs).toBe('kapasiter');
  });

  it('flags hallucinated amounts (and duration/date numbers misused as prices) as amount_not_in_transcript', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const hallucinated = makeFixture({
      customerName: 'Sharma ji',
      place: 'flat 402',
      items: [
        { name: 'Capacitor', kind: 'part', qty: 1, amount: 999, sourceText: 'capacitor 450' }, // hallucinated
        { name: 'Gas top-up', kind: 'consumable', qty: 1, amount: 3, sourceText: '3 mahine' }, // duration misused as money
        { name: 'Service charge', kind: 'labor', qty: 1, amount: 500, sourceText: 'service 500' },
      ],
      paidNow: 777, // hallucinated
      pending: { amount: 888, dueText: 'Friday', sourceText: 'Friday ko 500 lena hai' }, // hallucinated
    });

    const res = await runWithMockClerk(
      g01.transcript!,
      'ac',
      async <T>() => ({ ok: true, data: hallucinated as unknown as T, ms: 30 }),
    );
    const slip = res.verified!.slip;
    expect(slip.items[0]?.flags).toContain('amount_not_in_transcript');
    expect(slip.items[1]?.flags).toContain('amount_not_in_transcript');
    expect(slip.items[2]?.flags).not.toContain('amount_not_in_transcript');
    expect(slip.flags).toContain('amount_not_in_transcript');
    expect(res.built?.card.rows[0]?.isAmber).toBe(true);
  });

  it('retries once with validation error when LLM returns invalid JSON, and falls back to stage2-rules on timeout/double failure', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const retryMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, reason: 'invalid', error: 'Expected array at items', ms: 100 })
      .mockResolvedValueOnce({ ok: true, data: GOLDEN_FIXTURES.G01, ms: 120 });

    const retried = await runWithMockClerk(
      g01.transcript!,
      'ac',
      retryMock as unknown as <T>(opts: GenerateJSONOptions<T>) => Promise<GenerateJSONResult<T>>,
    );
    expect(retryMock).toHaveBeenCalledTimes(2);
    expect(retryMock.mock.calls[1]![0].user).toContain('Expected array at items');
    expect(retried.verified?.slip.total).toBe(2150);
    expect(retried.verified?.slip.flags).not.toContain('low_confidence');

    // Timeout path -> usable low_confidence slip via stage2-rules
    const timeoutRes = await runWithMockClerk(
      g01.transcript!,
      'ac',
      async () => ({ ok: false, reason: 'timeout', ms: 3500 }),
    );
    expect(timeoutRes.verified?.slip.flags).toContain('low_confidence');
    expect(timeoutRes.verified?.slip.total).toBe(2150);
    expect(timeoutRes.verified?.slip.customer.name).toBe('Sharma ji');
    expect(timeoutRes.trace.some((t) => t.stage === 2 && t.node === 'ruleExtract')).toBe(true);
  });

  it('handles Stage 2b normalization edge cases (discount negative, bike vehicle in place, zero warranty, scope)', async () => {
    const messyFixture = makeFixture({
      customerName: 'rohit bhai',
      place: 'Activa',
      items: [
        { name: 'Chain set', kind: 'part', qty: 1, amount: 900, sourceText: 'chain set 900' },
        { name: 'Chhoot', kind: 'discount', qty: 1, amount: -100, sourceText: '100 kam kiya' },
      ],
      warranty: { months: 0, days: 0, scope: null },
    });

    const res = await runWithMockClerk(
      'Rohit bhai Activa, chain set 900, 100 kam kiya',
      'bike',
      async <T>() => ({ ok: true, data: messyFixture as unknown as T, ms: 20 }),
    );
    const slip = res.verified!.slip;
    expect(slip.customer.name).toBe('Rohit bhai');
    expect(slip.vehicle).toBe('Activa');
    expect(slip.place).toBeNull();
    expect(slip.items[1]).toMatchObject({ name: 'Discount', kind: 'discount', amount: 100 });
    expect(slip.total).toBe(800);
    expect(slip.warranty).toBeNull();
  });

  it('normalizes vacuous pending object (amount=null, dueText=null) from Clerk to null', async () => {
    const emptyPendingFixture = makeFixture({
      customerName: 'Verma ji',
      items: [{ name: 'MCB', kind: 'part', qty: 1, amount: 300, sourceText: 'MCB 300' }],
      pending: { amount: null, dueText: null, sourceText: '' },
    });

    const res = await runWithMockClerk(
      'Verma ji MCB 300',
      'electrician',
      async <T>() => ({ ok: true, data: emptyPendingFixture as unknown as T, ms: 20 }),
    );
    expect(res.verified?.slip.pending).toBeNull();
  });

  it('treats lump-sum multi-piece phrase ("4 hinge 400") as qty=1 total 400, while preserving per-unit ("4 hinge 100 each")', async () => {
    const lumpSumFixture = makeFixture({
      customerName: 'Saini ji',
      items: [
        { name: 'Lock', kind: 'part', qty: 1, amount: 1200, sourceText: 'lock 1200' },
        { name: 'Hinge', kind: 'part', qty: 4, amount: 400, sourceText: '4 hinge 400' },
        { name: 'Fevicol', kind: 'consumable', qty: 1, amount: 150, sourceText: 'fevicol 150' },
      ],
    });
    const lumpRes = await runWithMockClerk(
      'Saini ji, lock 1200, 4 hinge 400, fevicol 150',
      'carpenter',
      async <T>() => ({ ok: true, data: lumpSumFixture as unknown as T, ms: 20 }),
    );
    expect(lumpRes.verified?.slip.items[1]?.qty).toBe(1);
    expect(lumpRes.verified?.slip.total).toBe(1750);

    const perUnitFixture = makeFixture({
      customerName: 'Saini ji',
      items: [
        { name: 'Hinge', kind: 'part', qty: 4, amount: 100, sourceText: '4 hinge 100 each' },
      ],
    });
    const unitRes = await runWithMockClerk(
      'Saini ji, 4 hinge 100 each',
      'carpenter',
      async <T>() => ({ ok: true, data: perUnitFixture as unknown as T, ms: 20 }),
    );
    expect(unitRes.verified?.slip.items[0]?.qty).toBe(4);
    expect(unitRes.verified?.slip.total).toBe(400);

    // "4 pieces hinge 400" has "pieces" as a count unit, NOT per-unit pricing -> must stay qty=1 total 400
    const piecesLumpFixture = makeFixture({
      customerName: 'Saini ji',
      items: [
        { name: 'Hinge', kind: 'part', qty: 4, amount: 400, sourceText: '4 pieces hinge 400' },
      ],
    });
    const piecesLumpRes = await runWithMockClerk(
      'Saini ji, 4 pieces hinge 400',
      'carpenter',
      async <T>() => ({ ok: true, data: piecesLumpFixture as unknown as T, ms: 20 }),
    );
    expect(piecesLumpRes.verified?.slip.items[0]?.qty).toBe(1);
    expect(piecesLumpRes.verified?.slip.total).toBe(400);

    // Fallback stage2-rules must also treat "4 hinge 400" as qty=1 total 400 (never 4 * 400 = 1600)
    const fallbackLumpRes = await runWithMockClerk(
      'Saini ji, lock 1200, 4 hinge 400, fevicol 150',
      'carpenter',
      async () => ({ ok: false, reason: 'timeout', ms: 3500 }),
    );
    expect(fallbackLumpRes.verified?.slip.items[1]?.qty).toBe(1);
    expect(fallbackLumpRes.verified?.slip.total).toBe(1750);
  });

  it('omits spurious dueText when pending.amount is 0', async () => {
    const paidFixture = makeFixture({
      customerName: 'Verma ji',
      items: [{ name: 'MCB', kind: 'part', qty: 1, amount: 300, sourceText: 'MCB 300' }],
      pending: { amount: 0, dueText: 'aaj', sourceText: 'paid today' },
    });
    const res = await runWithMockClerk(
      'Verma ji MCB 300 paid today',
      'electrician',
      async <T>() => ({ ok: true, data: paidFixture as unknown as T, ms: 20 }),
    );
    expect(res.verified?.slip.pending).toEqual({
      amount: 0,
      dueDate: null,
      sourceText: 'paid today',
    });
  });

  it('resolves Marathi मंगळवार and falls back to pending.sourceText for mixed-script dueText like मंगalwar को', async () => {
    const u02Transcript =
      'पटेल भाई दुकान नंबर 4, ceiling fan 2400, regulator badla, wiring 450, advance 1500 mila baaki mangalwar ko';

    const marathiDueFixture = makeFixture({
      customerName: 'पटेल भाई',
      place: 'दुकान नंबर 4',
      items: [
        { name: 'Ceiling fan', kind: 'part', qty: 1, amount: 2400, sourceText: 'ceiling fan 2400' },
        { name: 'Fan regulator', kind: 'part', qty: 1, amount: null, sourceText: 'regulator badla' },
        { name: 'Wiring', kind: 'part', qty: 1, amount: 450, sourceText: 'wiring 450' },
      ],
      paidNow: 1500,
      pending: { amount: null, dueText: 'मंगळवार', sourceText: 'baaki mangalwar ko' },
    });
    const marathiRes = await runWithMockClerk(
      u02Transcript,
      'electrician',
      async <T>() => ({ ok: true, data: marathiDueFixture as unknown as T, ms: 20 }),
    );
    expect(marathiRes.verified?.slip.pending?.dueDate).toBe('2026-12-01');

    const mixedScriptFixture = makeFixture({
      ...marathiDueFixture,
      pending: { amount: null, dueText: 'मंगalwar को', sourceText: 'baaki mangalwar ko' },
    });
    const mixedRes = await runWithMockClerk(
      u02Transcript,
      'electrician',
      async <T>() => ({ ok: true, data: mixedScriptFixture as unknown as T, ms: 20 }),
    );
    expect(mixedRes.verified?.slip.pending?.dueDate).toBe('2026-12-01');

    const ambiguousFixture = makeFixture({
      customerName: 'Tiwari ji',
      items: [{ name: 'MCB', kind: 'part', qty: 1, amount: 300, sourceText: 'MCB 300' }],
      pending: { amount: 200, dueText: 'agle hafte', sourceText: 'kal wala agle hafte lena hai' },
    });
    const ambigRes = await runWithMockClerk(
      'Tiwari ji MCB 300 agle hafte 200 lena hai',
      'electrician',
      async <T>() => ({ ok: true, data: ambiguousFixture as unknown as T, ms: 20 }),
    );
    expect(ambigRes.verified?.slip.pending?.dueDate).toBeNull();
  });
});
