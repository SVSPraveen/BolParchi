import { describe, expect, it } from 'vitest';
import goldenCases from '@/data/golden_cases.json';
import { parseIntent } from '@/lib/core/intents';
import { applyVoiceReply } from '@/lib/core/patch';
import { stage1Clean } from '@/lib/core/stage1-clean';
import { stage2Rules } from '@/lib/core/stage2-rules';
import { stage3Verify } from '@/lib/core/stage3-verify';
import { stage4Build } from '@/lib/core/stage4-build';
import { STRINGS } from '@/lib/i18n/strings';
import type { PipelineState, Trade } from '@/lib/core/types';

const FIXED_NOW = goldenCases._meta.fixedNow;
const SETTINGS = goldenCases._meta.settings;

async function runM1Pipeline(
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

  state = { ...state, ...(await stage2Rules(state)) };
  state = { ...state, ...(await stage3Verify(state)) };
  state = { ...state, ...(await stage4Build(state)) };
  return state;
}

function getCase(id: string) {
  const found = goldenCases.cases.find((c) => c.id === id);
  if (!found) throw new Error(`Missing golden case ${id}`);
  return found;
}

describe('M0 golden dataset integrity', () => {
  it('uses the deterministic fixedNow timestamp in IST', () => {
    expect(goldenCases._meta.fixedNow).toBe('2026-11-30T14:30:00+05:30');
  });

  it('contains all 19 golden cases G01..G19', () => {
    const ids = goldenCases.cases.map((c) => c.id);
    expect(ids).toHaveLength(19);
    expect(ids[0]).toBe('G01');
    expect(ids[18]).toBe('G19');
  });

  it('includes number, format, date, warranty, and plausibility test tables', () => {
    expect(goldenCases.numberTests.length).toBeGreaterThanOrEqual(30);
    expect(goldenCases.formatTests.length).toBeGreaterThanOrEqual(4);
    expect(goldenCases.dateTests.length).toBeGreaterThanOrEqual(8);
    expect(goldenCases.warrantyTests.length).toBeGreaterThanOrEqual(6);
    expect(goldenCases.plausibilityTests.length).toBeGreaterThanOrEqual(6);
  });

  it('aligns golden plausibilityTests with trade_glossary bands', () => {
    const acTrade = tradeGlossary.trades.find((t) => t.id === 'ac');
    const capacitor = acTrade?.items.find((i) => i.canonical === 'Capacitor');
    expect(capacitor?.typicalPriceINR).toEqual([150, 1200]);

    const electricianTrade = tradeGlossary.trades.find((t) => t.id === 'electrician');
    const mcb = electricianTrade?.items.find((i) => i.canonical === 'MCB');
    expect(mcb?.typicalPriceINR).toEqual([120, 1200]);
  });
});

import tradeGlossary from '@/data/trade_glossary.json';

describe('M1 golden pipeline suite (deterministic, no LLM; excludes UNVERIFIED stretch G07/G08)', () => {
  it('G01 & G11: passes hero case, exact WhatsApp text, and single-field voice fix', async () => {
    const g01 = getCase('G01');
    const res = await runM1Pipeline(g01.transcript!, g01.trade as Trade);
    const slip = res.verified!.slip;

    expect(slip.status).toBe('draft');
    expect(res.verified?.question).toBeUndefined();
    expect(slip.customer.name).toBe('Sharma ji');
    expect(slip.place).toBe('Flat 402');
    expect(slip.items.map((i) => ({ name: i.name, kind: i.kind, amount: i.amount }))).toEqual([
      { name: 'Capacitor', kind: 'part', amount: 450 },
      { name: 'Gas top-up', kind: 'consumable', amount: 1200 },
      { name: 'Service charge', kind: 'labor', amount: 500 },
    ]);
    expect(slip.total).toBe(2150);
    expect(slip.totalDerived).toBe(true);
    expect(slip.paid).toBe(1650);
    expect(slip.pending).toMatchObject({ amount: 500, dueDate: '2026-12-04' });
    expect(slip.warranty).toMatchObject({ months: 3, endDate: '2027-02-28' });
    expect(res.built?.spoken.display).toBe(g01.expect!.spokenCheck);
    expect(res.built?.whatsappText).toBe(g01.expect!.whatsappText);

    // G01 followUp[0] / G11: "Service 600 karo" changes only Service charge, total, and paid
    const follow = applyVoiceReply(res, g01.followUps![0]!.say);
    expect(follow.action).toBe('patched');
    expect(follow.changedFields).toEqual(['items[Service charge].amount']);
    const afterSlip = follow.state.verified!.slip;
    expect(afterSlip.items[0]).toEqual(slip.items[0]);
    expect(afterSlip.items[1]).toEqual(slip.items[1]);
    expect(afterSlip.items[2]?.amount).toBe(600);
    expect(afterSlip.customer).toEqual(slip.customer);
    expect(afterSlip.place).toBe(slip.place);
    expect(afterSlip.total).toBe(2250);
    expect(afterSlip.paid).toBe(1750);
    expect(afterSlip.pending).toMatchObject({ amount: 500, dueDate: '2026-12-04' });
    expect(afterSlip.warranty).toMatchObject({ months: 3, endDate: '2027-02-28' });
    expect(follow.state.built?.spoken.display).toBe(g01.followUps![0]!.expect.spokenCheck);
  });

  it('G01 lowercase comma-less Web Speech variant parses identically', async () => {
    const g01 = getCase('G01');
    const webSpeechTranscript =
      'sharma ji flat 402 split ac capacitor badla 450 gas top up 1200 service charge 500 teen mahine warranty friday ko 500 lena hai';
    const res = await runM1Pipeline(webSpeechTranscript, 'ac');
    const slip = res.verified!.slip;
    expect(slip.customer.name).toBe('Sharma ji');
    expect(slip.place).toBe('Flat 402');
    expect(slip.total).toBe(2150);
    expect(slip.paid).toBe(1650);
    expect(slip.pending).toMatchObject({ amount: 500, dueDate: '2026-12-04' });
    expect(slip.warranty).toMatchObject({ months: 3, endDate: '2027-02-28' });
    expect(res.built?.spoken.display).toBe(g01.expect!.spokenCheck);
  });

  it('G02: spoken Hindi number words, heardAs preserved, fully paid', async () => {
    const g02 = getCase('G02');
    const res = await runM1Pipeline(g02.transcript!, g02.trade as Trade);
    const slip = res.verified!.slip;

    expect(slip.status).toBe('draft');
    expect(slip.customer.name).toBe('Verma ji');
    expect(slip.place).toBe('B block 12');
    expect(slip.items.map((i) => ({ name: i.name, amount: i.amount }))).toEqual([
      { name: 'Capacitor', amount: 450 },
      { name: 'Gas top-up', amount: 1200 },
      { name: 'Service charge', amount: 500 },
    ]);
    expect(slip.items[0]?.heardAs).toBe('kapasiter');
    expect(slip.total).toBe(2150);
    expect(slip.paid).toBe(2150);
    expect(slip.pending).toMatchObject({ amount: 0, dueDate: null });
    expect(slip.warranty).toMatchObject({ months: 6, endDate: '2027-05-30' });
    expect(res.built?.spoken.display).toBe(g02.expect!.spokenCheck);
  });

  it('G03: missing price asks one question and resolves cleanly via follow-up', async () => {
    const g03 = getCase('G03');
    const res = await runM1Pipeline(g03.transcript!, g03.trade as Trade);
    const slip = res.verified!.slip;

    expect(slip.status).toBe('needs_input');
    expect(res.verified?.flags).toContain('missing_price');
    expect(slip.items.map((i) => ({ name: i.name, amount: i.amount }))).toEqual([
      { name: 'MCB', amount: null },
      { name: 'Wiring', amount: 800 },
      { name: 'Visit charge', amount: 300 },
    ]);
    expect(slip.items[0]?.flags).toContain('missing_price');
    expect(slip.total).toBeNull();
    expect(res.verified?.question).toMatchObject({
      type: 'missing_price',
      item: 'MCB',
      display: 'MCB kitna likhu?',
    });

    const fixed = applyVoiceReply(res, g03.followUps![0]!.say);
    expect(fixed.action).toBe('patched');
    expect(fixed.state.verified?.slip.status).toBe('draft');
    expect(fixed.state.verified?.slip.items[0]?.amount).toBe(250);
    expect(fixed.state.verified?.slip.total).toBe(1350);
    expect(fixed.state.verified?.slip.pending).toBeNull();
    expect(fixed.state.built?.spoken.display).toBe(g03.followUps![0]!.expect.spokenCheck);
  });

  it('G04: total conflict asks one question and resolves both "jod sahi" and "total sahi"', async () => {
    const g04 = getCase('G04');
    const res = await runM1Pipeline(g04.transcript!, g04.trade as Trade);
    const slip = res.verified!.slip;

    expect(slip.status).toBe('needs_input');
    expect(res.verified?.flags).toContain('total_conflict');
    expect(slip.statedTotal).toBe(900);
    expect(slip.items.map((i) => ({ name: i.name, amount: i.amount }))).toEqual([
      { name: 'Tap', amount: 350 },
      { name: 'Valve', amount: 200 },
      { name: 'Service charge', amount: 300 },
    ]);
    expect(res.verified?.question).toMatchObject({
      type: 'total_conflict',
      display: 'Total 900 bola, par jod 850 hai. Kaunsa sahi?',
      chips: ['Jod 850 sahi', 'Total 900 sahi'],
    });

    const f0 = applyVoiceReply(res, g04.followUps![0]!.say);
    expect(f0.state.verified?.slip.status).toBe('draft');
    expect(f0.state.verified?.slip.total).toBe(850);
    expect(f0.state.built?.spoken.display).toBe(g04.followUps![0]!.expect.spokenCheck);

    const f1 = applyVoiceReply(res, g04.followUps![1]!.say);
    expect(f1.state.verified?.slip.status).toBe('draft');
    expect(f1.state.verified?.slip.total).toBe(900);
    expect(f1.state.verified?.slip.items.at(-1)).toMatchObject({
      name: 'Other',
      kind: 'other',
      amount: 50,
    });
    expect(f1.state.built?.spoken.display).toBe(g04.followUps![1]!.expect.spokenCheck);
  });

  it('G05: magnitude slip 4500 vs 450 handles both correction and confirmation', async () => {
    const g05 = getCase('G05');
    const res = await runM1Pipeline(g05.transcript!, g05.trade as Trade);
    const slip = res.verified!.slip;

    expect(slip.status).toBe('needs_input');
    expect(res.verified?.flags).toContain('possible_magnitude_slip');
    expect(slip.items[0]?.flags).toContain('possible_magnitude_slip');
    expect(res.verified?.question).toMatchObject({
      type: 'magnitude_slip',
      item: 'Capacitor',
      display: 'Capacitor 4,500 rupaye? Ya 450?',
      chips: ['450', '4,500'],
    });

    const f0 = applyVoiceReply(res, g05.followUps![0]!.say);
    expect(f0.state.verified?.slip.status).toBe('draft');
    expect(f0.state.verified?.slip.items[0]?.amount).toBe(450);
    expect(f0.state.verified?.slip.total).toBe(750);
    expect(f0.state.built?.spoken.display).toBe(g05.followUps![0]!.expect.spokenCheck);

    const f1 = applyVoiceReply(res, g05.followUps![1]!.say);
    expect(f1.state.verified?.slip.status).toBe('draft');
    expect(f1.state.verified?.slip.items[0]?.amount).toBe(4500);
    expect(f1.state.verified?.slip.items[0]?.flags).toEqual([]);
    expect(f1.state.verified?.slip.total).toBe(4800);
    expect(f1.state.built?.spoken.display).toBe(g05.followUps![1]!.expect.spokenCheck);
  });

  it('G06: pending greater than total asks one question and updates pending cleanly', async () => {
    const g06 = getCase('G06');
    const res = await runM1Pipeline(g06.transcript!, g06.trade as Trade);
    const slip = res.verified!.slip;

    expect(slip.status).toBe('needs_input');
    expect(res.verified?.flags).toContain('pending_gt_total');
    expect(slip.total).toBe(400);
    expect(res.verified?.question).toMatchObject({
      type: 'pending_gt_total',
      display: 'Total 400 hai, par baaki 500 bola. Baaki kitna likhu?',
    });

    const fixed = applyVoiceReply(res, g06.followUps![0]!.say);
    expect(fixed.state.verified?.slip.status).toBe('draft');
    expect(fixed.state.verified?.slip.pending).toMatchObject({ amount: 100, dueDate: null });
    expect(fixed.state.verified?.slip.paid).toBe(300);
    expect(fixed.state.built?.spoken.display).toBe(g06.followUps![0]!.expect.spokenCheck);
  });

  it('G09: heavy noise triggers needsRepeat and S02', async () => {
    const g09 = getCase('G09');
    const res = await runM1Pipeline(g09.transcript!, g09.trade as Trade, g09.sttConfidence);
    expect(res.cleaned?.needsRepeat).toBe(true);
    expect(res.extracted).toBeUndefined();
    expect(STRINGS.spoken.s02.display).toBe(g09.expect!.spoken);
  });

  it('G10: bike mechanic with vehicle and scoped warranty ("chain pe")', async () => {
    const g10 = getCase('G10');
    const res = await runM1Pipeline(g10.transcript!, g10.trade as Trade);
    const slip = res.verified!.slip;

    expect(slip.status).toBe('draft');
    expect(slip.customer.name).toBe('Rohit bhai');
    expect(slip.vehicle).toBe('Activa');
    expect(slip.place).toBeNull();
    expect(slip.items.map((i) => ({ name: i.name, kind: i.kind, amount: i.amount }))).toEqual([
      { name: 'Tappet setting', kind: 'labor', amount: 300 },
      { name: 'Chain set', kind: 'part', amount: 900 },
      { name: 'Engine oil', kind: 'consumable', amount: 450 },
    ]);
    expect(slip.total).toBe(1650);
    expect(slip.pending).toBeNull();
    expect(slip.warranty).toMatchObject({
      months: 1,
      scope: 'Chain set',
      endDate: '2026-12-30',
    });
    expect(res.built?.spoken.display).toBe(g10.expect!.spokenCheck);
  });

  it('G12: executes all 8 single-field voice fixes independently on fresh G01 state', async () => {
    const g01 = getCase('G01');
    const g12 = getCase('G12');

    for (const fix of g12.fixes!) {
      const freshG01 = await runM1Pipeline(g01.transcript!, g01.trade as Trade);
      const outcome = applyVoiceReply(freshG01, fix.say);
      expect(outcome.action, `Fix failed: "${fix.say}"`).toBe('patched');
      const slip = outcome.state.verified!.slip;

      if (fix.expect.pending !== undefined) {
        if (fix.expect.pending === null) {
          expect(slip.pending).toBeNull();
        } else {
          expect(slip.pending).toMatchObject(fix.expect.pending);
        }
      }
      if (fix.expect.paid !== undefined) {
        expect(slip.paid).toBe(fix.expect.paid);
      }
      if (fix.expect.total !== undefined) {
        expect(slip.total).toBe(fix.expect.total);
      }
      if (fix.expect.warranty !== undefined) {
        if (fix.expect.warranty === null) {
          expect(slip.warranty).toBeNull();
        } else {
          expect(slip.warranty).toMatchObject(fix.expect.warranty);
        }
      }
      if (fix.expect.customer !== undefined) {
        expect(slip.customer.name).toBe(fix.expect.customer);
      }
      if (fix.expect.itemsRemoved) {
        for (const removedName of fix.expect.itemsRemoved) {
          expect(slip.items.some((i) => i.name === removedName)).toBe(false);
        }
      }
      if (fix.expect.items) {
        for (const expectedItem of fix.expect.items) {
          expect(slip.items).toEqual(
            expect.arrayContaining([expect.objectContaining(expectedItem)]),
          );
        }
      }
    }
  });

  it('G13: passes all reply intent classification rules', async () => {
    const g01 = getCase('G01');
    const g13 = getCase('G13');
    const g01State = await runM1Pipeline(g01.transcript!, g01.trade as Trade);
    const slip = g01State.verified!.slip;

    for (const tc of g13.tests!) {
      const parsed = parseIntent(tc.say, slip);
      expect(parsed.intent, `Intent mismatch for "${tc.say}"`).toBe(tc.intent);
      if ('item' in tc && tc.item) expect(parsed.itemName).toBe(tc.item);
      if ('amount' in tc && tc.amount !== undefined) expect(parsed.amount).toBe(tc.amount);
    }
  });

  it('G14: colloquial amounts dedh, saade, paune', async () => {
    const g14 = getCase('G14');
    const res = await runM1Pipeline(g14.transcript!, g14.trade as Trade);
    const slip = res.verified!.slip;

    expect(slip.status).toBe('draft');
    expect(slip.customer.name).toBe('Joshi ji');
    expect(slip.place).toBe('2nd floor');
    expect(slip.items.map((i) => ({ name: i.name, amount: i.amount }))).toEqual([
      { name: 'Fan capacitor', amount: 150 },
      { name: 'Fan regulator', amount: 350 },
      { name: 'Wiring', amount: 175 },
    ]);
    expect(slip.total).toBe(675);
    expect(slip.pending).toBeNull();
    expect(slip.warranty).toBeNull();
    expect(res.built?.spoken.display).toBe(g14.expect!.spokenCheck);
  });

  it('G15: same number word "teen" classified as money vs duration', async () => {
    const g15 = getCase('G15');
    const res = await runM1Pipeline(g15.transcript!, g15.trade as Trade);
    const slip = res.verified!.slip;

    expect(res.cleaned?.numberSpans.map((s) => s.role)).toEqual(['money', 'money', 'duration']);
    expect(slip.status).toBe('draft');
    expect(slip.items.map((i) => ({ name: i.name, amount: i.amount }))).toEqual([
      { name: 'MCB', amount: 300 },
      { name: 'Service charge', amount: 300 },
    ]);
    expect(slip.total).toBe(600);
    expect(slip.warranty).toMatchObject({ months: 3, endDate: '2027-02-28' });
    expect(res.built?.spoken.display).toBe(g15.expect!.spokenCheck);
  });

  it('G16: discount item subtracted from total', async () => {
    const g16 = getCase('G16');
    const res = await runM1Pipeline(g16.transcript!, g16.trade as Trade);
    const slip = res.verified!.slip;

    expect(slip.status).toBe('draft');
    expect(slip.customer.name).toBe('Rao sahab');
    expect(slip.items.map((i) => ({ name: i.name, kind: i.kind, amount: i.amount }))).toEqual([
      { name: 'Tap', kind: 'part', amount: 400 },
      { name: 'Service charge', kind: 'labor', amount: 300 },
      { name: 'Discount', kind: 'discount', amount: 100 },
    ]);
    expect(slip.total).toBe(600);
    expect(res.built?.spoken.display).toBe(g16.expect!.spokenCheck);
  });

  it('G17: advance received derives pending balance due Sunday', async () => {
    const g17 = getCase('G17');
    const res = await runM1Pipeline(g17.transcript!, g17.trade as Trade);
    const slip = res.verified!.slip;

    expect(slip.status).toBe('draft');
    expect(slip.items.map((i) => ({ name: i.name, amount: i.amount }))).toEqual([
      { name: 'Geyser element', amount: 900 },
      { name: 'Service charge', amount: 400 },
    ]);
    expect(slip.total).toBe(1300);
    expect(slip.paid).toBe(1000);
    expect(slip.pending).toMatchObject({
      amount: 300,
      dueDate: '2026-12-06',
      derived: true,
    });
    expect(res.built?.spoken.display).toBe(g17.expect!.spokenCheck);
  });

  it('G18: due tomorrow (kal) before money amount', async () => {
    const g18 = getCase('G18');
    const res = await runM1Pipeline(g18.transcript!, g18.trade as Trade);
    const slip = res.verified!.slip;

    expect(slip.status).toBe('draft');
    expect(slip.items.map((i) => ({ name: i.name, amount: i.amount }))).toEqual([
      { name: 'Switch', amount: 120 },
      { name: 'Service charge', amount: 200 },
    ]);
    expect(slip.total).toBe(320);
    expect(slip.paid).toBe(0);
    expect(slip.pending).toMatchObject({
      amount: 320,
      dueDate: '2026-12-01',
    });
    expect(res.built?.spoken.display).toBe(g18.expect!.spokenCheck);
  });

  it('G19: bike mechanic with "tyre puncture", no warranty, paid in cash', async () => {
    const g19 = getCase('G19');
    const res = await runM1Pipeline(g19.transcript!, g19.trade as Trade);
    const slip = res.verified!.slip;

    expect(slip.status).toBe('draft');
    expect(slip.vehicle).toBe('Splendor');
    expect(slip.items.map((i) => ({ name: i.name, amount: i.amount }))).toEqual([
      { name: 'Puncture', amount: 80 },
      { name: 'Tube', amount: 250 },
    ]);
    expect(slip.total).toBe(330);
    expect(slip.pending).toMatchObject({ amount: 0, dueDate: null });
    expect(slip.warranty).toBeNull();
    expect(res.built?.spoken.display).toBe(g19.expect!.spokenCheck);
  });
});
