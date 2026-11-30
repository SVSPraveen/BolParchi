import { describe, expect, it } from 'vitest';
import goldenCases from '@/data/golden_cases.json';
import { parseIntent, matchItemInSlip } from '@/lib/core/intents';
import { applySlipPatch, applyVoiceReply, patchApiOutputToIntent } from '@/lib/core/patch';
import { stage1Clean } from '@/lib/core/stage1-clean';
import { stage2Rules } from '@/lib/core/stage2-rules';
import { stage3Verify } from '@/lib/core/stage3-verify';
import {
  buildSentConfirmation,
  buildStage4Output,
  buildWhatsAppMessage,
  stage4Build,
} from '@/lib/core/stage4-build';
import { STRINGS } from '@/lib/i18n/strings';
import type { PipelineState, Slip } from '@/lib/core/types';

const NOW = goldenCases._meta.fixedNow;
const SETTINGS = goldenCases._meta.settings;

async function runDeterministicPipeline(transcript: string, trade: PipelineState['input']['trade'] = 'ac'): Promise<PipelineState> {
  let state: PipelineState = {
    now: NOW,
    tz: 'Asia/Kolkata',
    input: { transcript, provider: 'demo', trade },
    settings: SETTINGS,
    trace: [],
  };
  state = { ...state, ...(await stage1Clean(state)) };
  state = { ...state, ...(await stage2Rules(state)) };
  state = { ...state, ...(await stage3Verify(state)) };
  state = { ...state, ...(await stage4Build(state)) };
  return state;
}

describe('intents.ts, patch.ts, and stage4-build.ts', () => {
  it('passes every row of golden_cases.json G13 intent_suite (fix beats confirm and cancel)', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const g01State = await runDeterministicPipeline(g01.transcript!, 'ac');
    const slip = g01State.verified!.slip;

    const g13 = goldenCases.cases.find((c) => c.id === 'G13')!;
    for (const tc of g13.tests!) {
      const parsed = parseIntent(tc.say, slip);
      expect(parsed.intent, `Failed intent for "${tc.say}"`).toBe(tc.intent);
      if ('item' in tc && tc.item) {
        expect(parsed.itemName).toBe(tc.item);
      }
      if ('amount' in tc && tc.amount !== undefined) {
        expect(parsed.amount).toBe(tc.amount);
      }
    }
  });

  it('handles cancel vs confirm precedence ("mat bhejo", "nahi bhejo") and Devanagari fixes', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const g01State = await runDeterministicPipeline(g01.transcript!, 'ac');
    const slip = g01State.verified!.slip;

    expect(parseIntent('mat bhejo', slip).intent).toBe('cancel');
    expect(parseIntent('nahi bhejo', slip).intent).toBe('cancel');
    expect(parseIntent('dobara bolo', slip).intent).toBe('repeat');
    expect(parseIntent('नहीं रुको', slip).intent).toBe('cancel');

    const devFix = parseIntent('सर्विस 600 करो', slip);
    expect(devFix.intent).toBe('fix.set_amount');
    expect(devFix.itemName).toBe('Service charge');
    expect(devFix.amount).toBe(600);

    const removeWithKaro = parseIntent('gas delete karo', slip);
    expect(removeWithKaro.intent).toBe('fix.remove_item');
    expect(removeWithKaro.itemName).toBe('Gas top-up');

    const removeWithHataDe = parseIntent('gas hata de', slip);
    expect(removeWithHataDe.intent).toBe('fix.remove_item');
    expect(removeWithHataDe.itemName).toBe('Gas top-up');

    const addWithVerb = parseIntent('aur 150 ka washer laga do', { ...slip, trade: 'plumber' });
    expect(addWithVerb.intent).toBe('fix.add_item');
    expect(addWithVerb.itemName).toBe('Washer / teflon');
    expect(addWithVerb.amount).toBe(150);
  });

  it('never confirms a slip that still has status=needs_input', async () => {
    const g03 = goldenCases.cases.find((c) => c.id === 'G03')!;
    const g03State = await runDeterministicPipeline(g03.transcript!, 'electrician');
    expect(g03State.verified?.slip.status).toBe('needs_input');

    const blocked = applyVoiceReply(g03State, 'haan bhejo');
    expect(blocked.action).toBe('ask');
    expect(blocked.state.verified?.slip.status).toBe('needs_input');
  });

  it('asks "Kaunsa, {a} ya {b}?" when two slip items tie on fuzzy match', () => {
    const slip: Slip = {
      id: 's-tie',
      status: 'draft',
      createdAt: NOW,
      updatedAt: NOW,
      trade: 'ac',
      customer: { name: 'Sharma ji', phone: null },
      place: null,
      vehicle: null,
      items: [
        { id: 'i1', kind: 'part', name: 'Copper pipe', qty: 1, amount: 800, flags: [] },
        { id: 'i2', kind: 'part', name: 'Drain pipe', qty: 1, amount: 250, flags: [] },
      ],
      statedTotal: null,
      total: 1050,
      totalDerived: true,
      paid: null,
      pending: null,
      warranty: null,
      flags: [],
      transcript: { raw: '', clean: '', provider: 'demo', quality: 1 },
      sync: 'local_only',
    };

    const intent = parseIntent('pipe 400 karo', slip);
    expect(intent.ambiguousItems?.map((i) => i.name)).toEqual(['Copper pipe', 'Drain pipe']);

    const patched = applySlipPatch(slip, intent, NOW);
    expect(patched.patched).toBe(false);
    expect(patched.ambiguousQuestion?.display).toBe('Kaunsa, Copper pipe ya Drain pipe?');
  });

  it('adds a Discount line item (not negative Other) when G04 statedTotal < computedTotal (DECISIONS.md)', () => {
    const slip: Slip = {
      id: 's-g04-lower',
      status: 'needs_input',
      createdAt: NOW,
      updatedAt: NOW,
      trade: 'plumber',
      customer: { name: 'Khan sahab', phone: null },
      place: 'Flat 11',
      vehicle: null,
      items: [
        { id: 'i1', kind: 'part', name: 'Tap', qty: 1, amount: 350, flags: [] },
        { id: 'i2', kind: 'part', name: 'Valve', qty: 1, amount: 200, flags: [] },
        { id: 'i3', kind: 'labor', name: 'Service charge', qty: 1, amount: 300, flags: [] },
      ],
      statedTotal: 800,
      total: 850,
      totalDerived: false,
      paid: null,
      pending: null,
      warranty: null,
      flags: ['total_conflict'],
      transcript: { raw: '', clean: '', provider: 'demo', quality: 1 },
      sync: 'local_only',
    };

    const state: PipelineState = {
      now: NOW,
      tz: 'Asia/Kolkata',
      input: { transcript: '', provider: 'demo', trade: 'plumber' },
      settings: SETTINGS,
      verified: { slip, flags: slip.flags },
      trace: [],
    };
    const outcome = applyVoiceReply(state, 'total sahi hai');
    expect(outcome.action).toBe('patched');
    expect(outcome.state.verified?.slip.total).toBe(800);
    const discountItem = outcome.state.verified?.slip.items.find((i) => i.kind === 'discount');
    expect(discountItem).toMatchObject({
      name: 'Discount',
      kind: 'discount',
      amount: 50,
    });
    expect(outcome.state.built?.whatsappText).toContain('• Discount -₹50');
  });

  it('prevents re-flagging loops after confirming G05 4500 hi hai and applying subsequent fix', async () => {
    const g05 = goldenCases.cases.find((c) => c.id === 'G05')!;
    const init = await runDeterministicPipeline(g05.transcript!, 'ac');
    expect(init.verified?.question?.type).toBe('magnitude_slip');

    const confirmed = applyVoiceReply(init, '4500 hi hai');
    expect(confirmed.action).toBe('patched');
    expect(confirmed.state.verified?.slip.status).toBe('draft');
    expect(confirmed.state.verified?.slip.items[0]?.confirmedAmount).toBe(4500);
    expect(confirmed.state.verified?.slip.items[0]?.flags).toEqual([]);

    // Subsequent unrelated fix must NOT re-trigger magnitude slip on Capacitor 4500
    const nextFix = applyVoiceReply(confirmed.state, 'Service 400 karo');
    expect(nextFix.action).toBe('patched');
    expect(nextFix.state.verified?.slip.status).toBe('draft');
    expect(nextFix.state.verified?.question).toBeUndefined();
    expect(nextFix.state.verified?.slip.total).toBe(4900);
  });

  it('covers Stage 4 null, singular, vehicle, phone wa.me, ttsNumberWords, and S08 branches', async () => {
    const g10 = goldenCases.cases.find((c) => c.id === 'G10')!;
    const g10State = await runDeterministicPipeline(g10.transcript!, 'bike');
    const g10Wa = g10State.built!.whatsappText;
    expect(g10Wa).toContain('Rohit bhai · Activa');
    expect(g10Wa).toContain('🛡️ Warranty: 1 mahina');
    expect(g10Wa).not.toContain('Mila ₹');
    expect(g10Wa).not.toContain('Poora mila');
    expect(g10Wa.length).toBeLessThan(1000);
    expect(g10State.built!.whatsappLink.startsWith('https://wa.me/?text=')).toBe(true);
    expect(buildSentConfirmation(g10State.verified!.slip, NOW).display).toBe('Bhej diya.');

    // Pending > 0 without dueDate -> S08 omits due day wording
    const noDueSlip: Slip = {
      ...g10State.verified!.slip,
      customer: { name: 'Rohit bhai', phone: '9876543210' },
      pending: { amount: 400, dueDate: null },
      paid: 1250,
    };
    const noDueBuilt = buildStage4Output(noDueSlip, NOW, {
      settings: { ...SETTINGS, ttsNumberWords: true },
    });
    expect(noDueBuilt.spoken.tts).toContain('ek hazaar chhe sau pachas');
    expect(noDueBuilt.whatsappLink.startsWith('https://wa.me/919876543210?text=')).toBe(true);
    expect(buildSentConfirmation(noDueSlip, NOW).display).toBe(
      'Bhej diya. 400 pending save kar liya.',
    );

    // Pending > 0 with dueDate -> S08 includes day
    const withDueSlip: Slip = {
      ...noDueSlip,
      pending: { amount: 400, dueDate: '2026-12-04' },
    };
    expect(buildSentConfirmation(withDueSlip, NOW).display).toBe(
      'Bhej diya. Friday ko 400 yaad dila dunga.',
    );
  });

  it('uses STRINGS.whatsapp header and collapses middle items before 1,000-char WhatsApp limit while preserving total and footer', () => {
    expect((STRINGS.whatsapp as Record<string, unknown>).header).toBeDefined();
    expect((STRINGS.whatsapp as Record<string, unknown>).collapsedItems).toBeDefined();

    const manyItems = Array.from({ length: 45 }, (_, i) => ({
      id: `item-${i + 1}`,
      kind: 'part' as const,
      name: `Replacement component number ${i + 1}`,
      qty: 1,
      amount: 100 + i,
      flags: [],
    }));
    const bigSlip: Slip = {
      id: 's-big',
      slipNo: 'BP-20261130-099',
      status: 'draft',
      createdAt: NOW,
      updatedAt: NOW,
      trade: 'ac',
      customer: { name: 'Sharma ji', phone: null },
      place: 'Flat 402',
      vehicle: null,
      items: manyItems,
      statedTotal: null,
      total: 5490,
      totalDerived: true,
      paid: 4990,
      pending: { amount: 500, dueDate: '2026-12-04' },
      warranty: { months: 3, days: null, endDate: '2027-02-28', scope: null },
      flags: [],
      transcript: { raw: '', clean: '', provider: 'demo', quality: 1 },
      sync: 'local_only',
    };

    const { whatsappText } = buildWhatsAppMessage(bigSlip, NOW, SETTINGS);
    expect(whatsappText.length).toBeLessThanOrEqual(1000);
    expect(whatsappText).toContain('🧾 *Job Slip BP-20261130-099* · Ramesh AC Repair');
    expect(whatsappText).toContain('• Replacement component number 1 ₹100');
    expect(whatsappText).toContain('more items');
    expect(whatsappText).toContain('*Total ₹5,490*');
    expect(whatsappText).toContain('Mila ₹4,990 · *Baaki ₹500* (Fri, 4 Dec 2026)');
    expect(whatsappText).toContain('🛡️ Warranty: 3 mahine (till 28 Feb 2027)');
    expect(whatsappText).toContain('Dhanyavaad! — Ramesh · 9800000010');
  });

  it('reuses exported matchItemInSlip in patchApiOutputToIntent for fuzzy names and ambiguousItems', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const g01State = await runDeterministicPipeline(g01.transcript!, 'ac');
    const slip = g01State.verified!.slip;

    expect(typeof matchItemInSlip).toBe('function');

    const fuzzySet = patchApiOutputToIntent(
      { intent: 'set_amount', name: 'service', amount: 650 },
      'service wala 650 kar de bhai',
      slip,
    );
    expect(fuzzySet.itemId).toBe('item-3');
    expect(fuzzySet.itemName).toBe('Service charge');
    expect(applySlipPatch(slip, fuzzySet, NOW).slip.items[2]?.amount).toBe(650);

    const aliasSet = patchApiOutputToIntent(
      { intent: 'set_amount', name: 'kapasiter', amount: 400 },
      'kapasiter 400 kar de bhai',
      slip,
    );
    expect(aliasSet.itemId).toBe('item-1');
    expect(aliasSet.itemName).toBe('Capacitor');

    const pipeSlip: Slip = {
      ...slip,
      items: [
        { id: 'item-1', kind: 'part', name: 'Copper pipe', qty: 1, amount: 800, flags: [] },
        { id: 'item-2', kind: 'part', name: 'Drain pipe', qty: 1, amount: 250, flags: [] },
      ],
    };
    const ambigSet = patchApiOutputToIntent(
      { intent: 'set_amount', name: 'pipe', amount: 400 },
      'pipe wala charge 400 karo',
      pipeSlip,
    );
    expect(ambigSet.ambiguousItems?.map((i) => i.name)).toEqual(['Copper pipe', 'Drain pipe']);
    const ambigOutcome = applySlipPatch(pipeSlip, ambigSet, NOW);
    expect(ambigOutcome.patched).toBe(false);
    expect(ambigOutcome.ambiguousQuestion?.display).toBe('Kaunsa, Copper pipe ya Drain pipe?');

    const ambigRem = patchApiOutputToIntent(
      { intent: 'remove_item', name: 'pipe' },
      'pipe wala hata do list se',
      pipeSlip,
    );
    expect(ambigRem.ambiguousItems?.map((i) => i.name)).toEqual(['Copper pipe', 'Drain pipe']);

    const pendingDueOnly = patchApiOutputToIntent(
      { intent: 'set_pending', amount: null, dueText: 'Monday' },
      'pending Monday ko le lenge',
      slip,
    );
    const duePatched = applySlipPatch(slip, pendingDueOnly, NOW);
    expect(duePatched.patched).toBe(true);
    expect(duePatched.slip.pending?.dueDate).toBe('2026-12-07');
  });

  it('matches casual "X wala charge" phrases in matchItemInSlip, normalizes customer casing, supports discount add_item, and confirms flagged amounts via /api/patch', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const g01State = await runDeterministicPipeline(g01.transcript!, 'ac');
    const slip = g01State.verified!.slip;

    const remGasCharge = parseIntent('gas wala charge hata do', slip);
    expect(remGasCharge.intent).toBe('fix.remove_item');
    expect(remGasCharge.itemId).toBe('item-2');
    expect(remGasCharge.itemName).toBe('Gas top-up');

    const remCapCharge = parseIntent('capacitor wala charge hata do', slip);
    expect(remCapCharge.intent).toBe('fix.remove_item');
    expect(remCapCharge.itemId).toBe('item-1');
    expect(remCapCharge.itemName).toBe('Capacitor');

    const llmGasCharge = patchApiOutputToIntent(
      { intent: 'remove_item', name: 'gas wala charge' },
      'isme se gas wala charge hata de list se',
      slip,
    );
    expect(llmGasCharge.itemId).toBe('item-2');
    expect(llmGasCharge.itemName).toBe('Gas top-up');

    const custLower = patchApiOutputToIntent(
      { intent: 'set_customer', customerName: 'mehta sahab' },
      'customer mehta sahab kar do',
      slip,
    );
    expect(custLower.customerName).toBe('Mehta sahab');

    const addDiscount = applySlipPatch(
      slip,
      { intent: 'fix.add_item', itemName: 'discount', amount: 100, raw: '100 discount jodo', cleaned: '100 discount jodo' },
      NOW,
    );
    expect(addDiscount.slip.items.at(-1)).toMatchObject({ name: 'Discount', kind: 'discount', amount: 100 });

    // Confirming flagged magnitude-slip item via /api/patch must set confirmedAmount so Stage 3 does not loop
    const g05 = goldenCases.cases.find((c) => c.id === 'G05')!;
    const g05State = await runDeterministicPipeline(g05.transcript!, 'ac');
    const g05Slip = g05State.verified!.slip;
    const confirmViaApi = patchApiOutputToIntent(
      { intent: 'set_amount', itemId: 'item-1', name: 'Capacitor', amount: 4500 },
      'haan bhai capacitor ka rate 4500 hi hai pakka',
      g05Slip,
    );
    expect(confirmViaApi.confirmed).toBe(true);
    const patchedG05 = applySlipPatch(g05Slip, confirmViaApi, NOW);
    expect(patchedG05.slip.items[0]?.confirmedAmount).toBe(4500);
    expect(patchedG05.slip.items[0]?.flags).toEqual([]);
  });

  it('strips trailing polite/request verbs from fix.customer and escalates complex >3 word customer clauses to unknown (/api/patch)', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const g01State = await runDeterministicPipeline(g01.transcript!, 'ac');
    const slip = g01State.verified!.slip;

    const rakhDeYaar = parseIntent('bhai customer ka naam Patel sahab rakh de yaar', slip);
    expect(rakhDeYaar.intent).toBe('fix.customer');
    expect(rakhDeYaar.customerName).toBe('Patel sahab');

    const likhDenaYaar = parseIntent('customer ka naam Mehta sahab likh dena yaar', slip);
    expect(likhDenaYaar.intent).toBe('fix.customer');
    expect(likhDenaYaar.customerName).toBe('Mehta sahab');

    const complexClause = parseIntent(
      'bhai customer ka naam Patel sahab jo andheri me rehte hain rakh de',
      slip,
    );
    expect(complexClause.intent).toBe('unknown');
  });
});
