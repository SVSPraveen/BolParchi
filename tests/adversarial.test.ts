import { describe, expect, it } from 'vitest';
import goldenCases from '@/data/golden_cases.json';
import { resolveDueDate } from '@/lib/core/dates';
import { findEntitiesInText, matchGlossaryPhrase } from '@/lib/core/glossary';
import { parseIntent } from '@/lib/core/intents';
import { extractNumbersFromText } from '@/lib/core/numbers';
import { applySlipPatch, applyVoiceReply, patchApiOutputToIntent } from '@/lib/core/patch';
import { cleanTranscript, stage1Clean } from '@/lib/core/stage1-clean';
import { stage2Rules } from '@/lib/core/stage2-rules';
import { stage3Verify, verifySlip } from '@/lib/core/stage3-verify';
import { stage4Build } from '@/lib/core/stage4-build';
import type { ExtractedSlip, PipelineState, Trade } from '@/lib/core/types';

const FIXED_NOW = goldenCases._meta.fixedNow;
const SETTINGS = goldenCases._meta.settings;

async function runDeterministic(transcript: string, trade: Trade): Promise<PipelineState> {
  let state: PipelineState = {
    now: FIXED_NOW,
    tz: 'Asia/Kolkata',
    input: { transcript, provider: 'demo', trade },
    settings: SETTINGS,
    trace: [],
  };
  state = { ...state, ...(await stage1Clean(state)) };
  if (state.cleaned?.needsRepeat) return state;
  state = { ...state, ...(await stage2Rules(state)) };
  state = { ...state, ...(await stage3Verify(state)) };
  state = { ...state, ...(await stage4Build(state)) };
  return state;
}

describe('Granular Adversarial Probes', () => {
  it('num-1: 500 rupaye do', () => {
    expect(extractNumbersFromText('500 rupaye do').map((m) => m.value)).toEqual([500]);
  });
  it('num-2: warranty badha do', () => {
    expect(extractNumbersFromText('warranty badha do').map((m) => m.value)).toEqual([]);
  });
  it('num-3: 100 kaat do', () => {
    expect(extractNumbersFromText('100 kaat do').map((m) => m.value)).toEqual([100]);
  });
  it('num-4: paanch sau do', () => {
    expect(extractNumbersFromText('paanch sau do').map((m) => m.value)).toEqual([502]);
  });
  it('num-5: sat 500 lena hai', () => {
    expect(extractNumbersFromText('sat 500 lena hai').map((m) => m.value)).toEqual([500]);
  });

  it('date-1: twenty five tareekh', () => {
    expect(resolveDueDate('twenty five tareekh', FIXED_NOW)).toBe('2026-12-25');
  });
  it('date-2: next Monday / aaj Monday / 31 tareekh in Feb', () => {
    expect(resolveDueDate('next Monday', FIXED_NOW)).toBe('2026-12-07');
    expect(resolveDueDate('aaj Monday', FIXED_NOW)).toBe('2026-11-30');
    expect(resolveDueDate('31 tareekh', '2027-02-10T10:00:00+05:30')).toBe('2027-02-28');
  });

  it('glossary-1: common customer names never collide with trade items', () => {
    const names = [
      'Pankaj', 'Tiwari', 'Kapoor', 'Kulkarni', 'Bhatia', 'Taneja', 'Rana', 'Bajaj',
      'Saini', 'Chawla', 'Sethi', 'Kabra', 'Nanda', 'Vyas', 'Mittal', 'Suresh', 'Ramesh',
    ];
    for (const name of names) {
      const cleaned = cleanTranscript({
        transcript: `${name} ji flat 5, switch badla 120, service 200`,
        trade: 'electrician',
      });
      expect(cleaned.entities.map((e) => e.canonical)).toEqual(['Switch', 'Service charge']);
    }
  });
  it('glossary-2: geyser thermostat 400 in electrician does not hijack AC Sensor', () => {
    expect(matchGlossaryPhrase('thermostat', 'electrician')).toBeNull();
    expect(findEntitiesInText('geyser thermostat 400', 'electrician')).toEqual([]);
    // Exact cross-trade match still works (e.g. "wiring" in AC trade for G12)
    expect(matchGlossaryPhrase('wiring', 'ac')?.best.canonical).toBe('Wiring');
  });

  it('stage1-1: flat no. 402', () => {
    const c1 = cleanTranscript({
      transcript: 'Sharma ji flat no. 402, capacitor 450, service 500',
      trade: 'ac',
    });
    expect(c1.numberSpans.map((s) => s.value)).toEqual([450, 500]);
  });
  it('stage1-2: block B 12', () => {
    const c2 = cleanTranscript({
      transcript: 'Verma ji block B 12, capacitor 450, service 500',
      trade: 'ac',
    });
    expect(c2.numberSpans.map((s) => s.value)).toEqual([450, 500]);
  });
  it('stage1-3: split phone 98765 43210', () => {
    const c3 = cleanTranscript({
      transcript: 'Sharma ji flat 402, phone 98765 43210, capacitor 450, service 500',
      trade: 'ac',
    });
    expect(c3.numberSpans.map((s) => ({ v: s.value, r: s.role }))).toEqual([
      { v: 98765, r: 'unknown' },
      { v: 43210, r: 'unknown' },
      { v: 450, r: 'money' },
      { v: 500, r: 'money' },
    ]);
  });

  it('stage2-1: Pankaj ji customer', async () => {
    const r = await runDeterministic('Pankaj ji flat 5, switch badla 120, service 200', 'electrician');
    expect(r.verified?.slip.customer.name).toBe('Pankaj ji');
    expect(r.verified?.slip.place).toBe('Flat 5');
  });
  it('stage2-2: comma between name and place', async () => {
    const r = await runDeterministic('Sharma ji, Andheri flat 11, tap badla 350', 'plumber');
    expect(r.verified?.slip.customer.name).toBe('Sharma ji');
    expect(r.verified?.slip.place).toBe('Andheri flat 11');
  });
  it('stage2-3: unknown item right after name without place', async () => {
    const r = await runDeterministic('Sharma ji cooler motor 650, service 500', 'ac');
    expect(r.verified?.slip.place).toBeNull();
    expect(r.verified?.slip.items.map((i) => ({ n: i.name, a: i.amount }))).toEqual([
      { n: 'Cooler motor', a: 650 },
      { n: 'Service charge', a: 500 },
    ]);
  });
  it('stage2-4: 500 mila not an item', async () => {
    const r = await runDeterministic('Sharma ji flat 402, capacitor 450, service 500, 500 mila', 'ac');
    expect(r.verified?.slip.items.some((i) => i.name.toLowerCase() === 'mila')).toBe(false);
  });
  it('stage2-5: split phone 98765 43210', async () => {
    const r = await runDeterministic(
      'Sharma ji flat 402, phone 98765 43210, capacitor 450, service 500',
      'ac',
    );
    expect(r.verified?.slip.customer.phone).toBe('9876543210');
  });
  it('stage2-6: comma between pending amount and Friday ko', async () => {
    const r = await runDeterministic(
      'Sharma ji flat 402, capacitor 450, service 500, 300 lena hai, Friday ko',
      'ac',
    );
    expect(r.verified?.slip.pending).toMatchObject({ amount: 300, dueDate: '2026-12-04' });
  });
  it('stage2-7: Devanagari recap', async () => {
    const r = await runDeterministic(
      'शर्मा जी फ्लैट 402, कैपेसिटर बदला 450, गैस भराई 1200, सर्विस 500, तीन महीने वारंटी, शुक्रवार को 500 लेना है',
      'ac',
    );
    expect(r.verified?.slip.customer.name).toBe('शर्मा जी');
    expect(r.verified?.slip.total).toBe(2150);
    expect(r.verified?.slip.pending).toMatchObject({ amount: 500, dueDate: '2026-12-04' });
    expect(r.verified?.slip.warranty).toMatchObject({ months: 3, endDate: '2027-02-28' });
  });

  it('stage2-cl: comma-less lowercase Web Speech variants of G02, G06, G10, G14, G15, G16, G17, G18, G19, and tareekh pending', async () => {
    const r02 = await runDeterministic(
      'verma ji b block 12 kapasiter badla char sau pachas gas bharai barah sau service paanch sau chhe mahine ki warranty paisa pura mil gaya',
      'ac',
    );
    expect(r02.verified?.slip.total).toBe(2150);
    expect(r02.verified?.slip.paid).toBe(2150);
    expect(r02.verified?.slip.warranty).toMatchObject({ months: 6, endDate: '2027-05-30' });

    const r06 = await runDeterministic(
      'iyer ji flat 3 fan regulator 300 labour 100 500 lena hai',
      'electrician',
    );
    expect(r06.verified?.slip.total).toBe(400);
    expect(r06.verified?.question?.type).toBe('pending_gt_total');

    const r10 = await runDeterministic(
      'rohit bhai activa tappet setting 300 chain set badla 900 engine oil 450 ek mahina warranty chain pe',
      'bike',
    );
    expect(r10.verified?.slip.total).toBe(1650);
    expect(r10.verified?.slip.warranty).toMatchObject({ months: 1, scope: 'Chain set' });

    const r14 = await runDeterministic(
      'joshi ji 2nd floor fan capacitor dedh sau regulator saade teen sau wiring paune do sau',
      'electrician',
    );
    expect(r14.verified?.slip.total).toBe(675);

    const r15 = await runDeterministic(
      'nair ji flat 9 mcb teen sau service teen sau teen mahine warranty',
      'electrician',
    );
    expect(r15.cleaned?.numberSpans.map((s) => s.role)).toEqual(['money', 'money', 'duration']);
    expect(r15.verified?.slip.total).toBe(600);

    const r16 = await runDeterministic(
      'rao sahab flat 21 tap badla 400 labour 300 100 rupaye kam kiya',
      'plumber',
    );
    expect(r16.verified?.slip.total).toBe(600);

    const r17 = await runDeterministic(
      'singh ji flat 12 geyser element 900 labour 400 advance 1000 mila baaki sunday ko',
      'electrician',
    );
    expect(r17.verified?.slip.total).toBe(1300);
    expect(r17.verified?.slip.pending).toMatchObject({ amount: 300, dueDate: '2026-12-06', derived: true });

    const r18 = await runDeterministic(
      'das ji flat 4 switch badla 120 labour 200 kal 320 lena hai',
      'electrician',
    );
    expect(r18.verified?.slip.total).toBe(320);
    expect(r18.verified?.slip.pending).toMatchObject({ amount: 320, dueDate: '2026-12-01' });

    const r19 = await runDeterministic(
      'ali bhai splendor tyre puncture 80 tube badla 250 warranty nahi cash mil gaya',
      'bike',
    );
    expect(r19.verified?.slip.total).toBe(330);
    expect(r19.verified?.slip.pending).toMatchObject({ amount: 0 });
    expect(r19.verified?.slip.warranty).toBeNull();

    const rTareekh = await runDeterministic(
      'sharma ji flat 402 capacitor 450 service 500 15 tareekh ko 300 lena hai',
      'ac',
    );
    expect(rTareekh.verified?.slip.total).toBe(950);
    expect(rTareekh.verified?.slip.pending).toMatchObject({ amount: 300, dueDate: '2026-12-15' });
  });

  it('stage3-1: malformed dueDate never throws', () => {
    const r = verifySlip({
      extracted: {
        trade: 'ac',
        customer: { name: 'Sharma ji', phone: null },
        items: [{ id: 'i1', kind: 'labor', name: 'Service charge', qty: 1, amount: 500, flags: [] }],
        pending: { amount: 200, dueDate: 'not-a-date' },
        missingFields: [],
      },
      now: FIXED_NOW,
      trade: 'ac',
    });
    expect(r.slip.pending?.dueDate).toBeNull();
  });
  it('stage3-2: invalid_total beats pending_gt_total', () => {
    const bad: ExtractedSlip = {
      trade: 'plumber',
      customer: { name: 'Rao sahab', phone: null },
      items: [
        { id: 'i1', kind: 'part', name: 'Tap', qty: 1, amount: 300, flags: [] },
        { id: 'i2', kind: 'discount', name: 'Discount', qty: 1, amount: 400, flags: [] },
      ],
      pending: { amount: 100, dueDate: null },
      missingFields: [],
    };
    expect(verifySlip({ extracted: bad, now: FIXED_NOW, trade: 'plumber' }).question?.type).toBe(
      'invalid_total',
    );
  });
  it('stage3-3: G17 fix recomputes derived pending', async () => {
    const g17 = goldenCases.cases.find((c) => c.id === 'G17')!;
    const s17 = await runDeterministic(g17.transcript!, 'electrician');
    const patched17 = applyVoiceReply(s17, 'Service 500 karo');
    expect(patched17.state.verified?.slip.total).toBe(1400);
    expect(patched17.state.verified?.slip.paid).toBe(1000);
    expect(patched17.state.verified?.slip.pending?.amount).toBe(400);
  });
  it('stage3-4: amount_not_in_transcript clears from slip.flags on patch', () => {
    const flaggedRes = verifySlip({
      extracted: {
        trade: 'ac',
        customer: { name: 'Sharma ji', phone: null },
        items: [
          { id: 'i1', kind: 'part', name: 'Capacitor', qty: 1, amount: 450, flags: ['amount_not_in_transcript'] },
        ],
        flags: ['amount_not_in_transcript'],
        missingFields: [],
      },
      now: FIXED_NOW,
      trade: 'ac',
    });
    const flaggedState: PipelineState = {
      now: FIXED_NOW,
      tz: 'Asia/Kolkata',
      input: { transcript: '', provider: 'demo', trade: 'ac' },
      settings: SETTINGS,
      verified: flaggedRes,
      trace: [],
    };
    const cleared = applyVoiceReply(flaggedState, 'Capacitor 450 karo');
    expect(cleared.state.verified?.slip.flags).not.toContain('amount_not_in_transcript');
  });

  it('intent-1: gas, 1000 karo', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const s01 = await runDeterministic(g01.transcript!, 'ac');
    const gasComma = parseIntent('gas, 1000 karo', s01.verified!.slip);
    expect(gasComma.itemName).toBe('Gas top-up');
  });
  it('intent-2: ruko, service 600 karo', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const s01 = await runDeterministic(g01.transcript!, 'ac');
    const rukoFix = parseIntent('ruko, service 600 karo', s01.verified!.slip);
    expect(rukoFix.itemName).toBe('Service charge');
  });
  it('intent-3: customer ka naam Verma ji', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const s01 = await runDeterministic(g01.transcript!, 'ac');
    expect(parseIntent('customer ka naam Verma ji', s01.verified!.slip).customerName).toBe('Verma ji');
  });
  it('intent-4: ek washer 20 jodo', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const s01 = await runDeterministic(g01.transcript!, 'ac');
    expect(parseIntent('ek washer 20 jodo', { ...s01.verified!.slip, trade: 'plumber' }).itemName).toBe(
      'Washer / teflon',
    );
  });
  it('intent-5: Monday kar do / 15 tareekh rakho', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const s01 = await runDeterministic(g01.transcript!, 'ac');
    expect(parseIntent('Monday kar do', s01.verified!.slip)).toMatchObject({
      intent: 'fix.due',
      dueText: 'Monday',
    });
    expect(parseIntent('15 tareekh rakho', s01.verified!.slip)).toMatchObject({
      intent: 'fix.due',
      dueText: '15 tareekh',
    });
  });
  it('intent-6: poora paisa mil gaya / online mil gaya', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const s01 = await runDeterministic(g01.transcript!, 'ac');
    expect(parseIntent('poora paisa mil gaya', s01.verified!.slip)).toMatchObject({
      intent: 'fix.pending',
      amount: 0,
    });
    expect(parseIntent('online mil gaya', s01.verified!.slip)).toMatchObject({
      intent: 'fix.pending',
      amount: 0,
    });
  });
  it('intent-7: G03 open question + "nahi, wiring 450" and G05 "nahi, 4500 hi hai" index alignment', async () => {
    const g03 = goldenCases.cases.find((c) => c.id === 'G03')!;
    const s03 = await runDeterministic(g03.transcript!, 'electrician');
    const wrongTargetReply = applyVoiceReply(s03, 'nahi, wiring 450');
    expect(wrongTargetReply.state.verified?.slip.items.find((i) => i.name === 'MCB')?.amount).toBeNull();
    expect(wrongTargetReply.state.verified?.slip.items.find((i) => i.name === 'Wiring')?.amount).toBe(450);

    const g05 = goldenCases.cases.find((c) => c.id === 'G05')!;
    const s05 = await runDeterministic(g05.transcript!, 'ac');
    const confirmFlagged = applyVoiceReply(s05, 'nahi, 4500 hi hai');
    expect(confirmFlagged.action).toBe('patched');
    expect(confirmFlagged.state.verified?.slip.items[0]?.confirmedAmount).toBe(4500);
    expect(confirmFlagged.state.verified?.slip.status).toBe('draft');
  });

  it('patch-1: multi-fix session chain G03 -> resolve MCB -> edit Visit -> add pending -> change warranty -> confirm', async () => {
    const g03 = goldenCases.cases.find((c) => c.id === 'G03')!;
    let state = await runDeterministic(g03.transcript!, 'electrician');
    expect(state.verified?.slip.status).toBe('needs_input');

    const r1 = applyVoiceReply(state, '250');
    expect(r1.action).toBe('patched');
    expect(r1.state.built?.spoken.display).toBe('Total 1,350 rupees. Gupta ji ko bheju?');
    state = r1.state;

    const r2 = applyVoiceReply(state, 'Visit 400 karo');
    expect(r2.action).toBe('patched');
    expect(r2.state.verified?.slip.total).toBe(1450);
    expect(r2.state.built?.spoken.display).toBe('Theek hai. Total 1,450 rupees. Gupta ji ko bheju?');
    state = r2.state;

    const r3 = applyVoiceReply(state, 'baaki 500 Monday ko');
    expect(r3.action).toBe('patched');
    expect(r3.state.verified?.slip.pending).toMatchObject({ amount: 500, dueDate: '2026-12-07' });
    expect(r3.state.verified?.slip.paid).toBe(950);
    state = r3.state;

    const r4 = applyVoiceReply(state, 'warranty 6 mahine');
    expect(r4.action).toBe('patched');
    expect(r4.state.verified?.slip.warranty).toMatchObject({ months: 6, endDate: '2027-05-30' });
    state = r4.state;

    const r5 = applyVoiceReply(state, 'haan bhejo');
    expect(r5.action).toBe('confirm');
  });

  it('patch-2: patchApiOutputToIntent covers all PatchApiOutput intents and applies cleanly', async () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const s01 = await runDeterministic(g01.transcript!, 'ac');
    const slip = s01.verified!.slip;

    const setAmt = patchApiOutputToIntent(
      { intent: 'set_amount', itemId: 'item-3', name: 'Service charge', amount: 750 },
      'service charge ko 750 kar do bhai',
      slip,
    );
    expect(applySlipPatch(slip, setAmt, FIXED_NOW).slip.items[2]?.amount).toBe(750);

    const addIt = patchApiOutputToIntent(
      { intent: 'add_item', name: 'Remote', amount: 350 },
      'ek remote bhi daal do 350 ka',
      slip,
    );
    expect(applySlipPatch(slip, addIt, FIXED_NOW).slip.items.at(-1)?.name).toBe('Remote');

    const remIt = patchApiOutputToIntent(
      { intent: 'remove_item', name: 'Gas top-up' },
      'bhai gas wala charge nikaal do list se',
      slip,
    );
    expect(applySlipPatch(slip, remIt, FIXED_NOW).slip.items.some((i) => i.name === 'Gas top-up')).toBe(
      false,
    );

    const setPend = patchApiOutputToIntent(
      { intent: 'set_pending', amount: 200, dueText: 'Sunday' },
      'baaki 200 sunday ko kar de',
      slip,
    );
    expect(applySlipPatch(slip, setPend, FIXED_NOW).slip.pending).toMatchObject({
      amount: 200,
      dueDate: '2026-12-06',
    });

    const setDue = patchApiOutputToIntent(
      { intent: 'set_due', dueText: 'kal' },
      'kal lena hai paise',
      slip,
    );
    expect(applySlipPatch(slip, setDue, FIXED_NOW).slip.pending?.dueDate).toBe('2026-12-01');

    const setWarr = patchApiOutputToIntent(
      { intent: 'set_warranty', months: 0 },
      'warranty mat likh bhai',
      slip,
    );
    expect(applySlipPatch(slip, setWarr, FIXED_NOW).slip.warranty).toBeNull();

    const setCust = patchApiOutputToIntent(
      { intent: 'set_customer', customerName: 'Mehta sahab' },
      'customer mehta sahab kar do',
      slip,
    );
    expect(applySlipPatch(slip, setCust, FIXED_NOW).slip.customer.name).toBe('Mehta sahab');

    expect(patchApiOutputToIntent({ intent: 'confirm' }, 'bhej do bhai', slip).intent).toBe('confirm');
    expect(patchApiOutputToIntent({ intent: 'cancel' }, 'abhi mat bhej', slip).intent).toBe('cancel');
    expect(patchApiOutputToIntent({ intent: 'repeat' }, 'ek baar phir sunao', slip).intent).toBe('repeat');
    expect(patchApiOutputToIntent({ intent: 'unknown' }, 'kuch aur', slip).intent).toBe('unknown');
  });
});
