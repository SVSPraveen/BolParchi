import { describe, expect, it } from 'vitest';
import goldenCases from '@/data/golden_cases.json';
import { z } from 'zod';
import {
  CleanedTranscriptSchema,
  ClerkExtractionSchema,
  ExtractedSlipSchema,
  PatchApiSchema,
  QuestionSchema,
  SlipSchema,
} from '@/lib/core/schemas';
import { cleanTranscript } from '@/lib/core/stage1-clean';
import { ruleExtract } from '@/lib/core/stage2-rules';
import { checkItemPlausibility, verifySlip } from '@/lib/core/stage3-verify';
import type { ExtractedSlip, Trade } from '@/lib/core/types';

const NOW = goldenCases._meta.fixedNow;

describe('stage3-verify.ts', () => {
  it('matches every row in golden_cases.json plausibilityTests', () => {
    for (const tc of goldenCases.plausibilityTests) {
      const res = checkItemPlausibility(tc.item, tc.trade as Trade, tc.amount);
      expect(res.flags, `Failed flags for ${tc.item} ${tc.amount}`).toEqual(tc.flags);
      if ('suggest' in tc && tc.suggest !== undefined) {
        expect(res.suggestedAmount).toBe(tc.suggest);
      }
    }
  });

  it('differentiates soft vs blocking out_of_typical_range and honors confirmedAmount', () => {
    // Capacitor band is [150, 1200] -> 1500 is > 1200 and <= 3600 (soft, non-blocking)
    const soft = checkItemPlausibility('Capacitor', 'ac', 1500);
    expect(soft.flags).toEqual(['out_of_typical_range']);
    expect(soft.isBlocking).toBe(false);

    // 4500 with confirmedAmount=4500 clears flag (prevents re-flagging loops)
    const confirmed = checkItemPlausibility('Capacitor', 'ac', 4500, 4500);
    expect(confirmed.flags).toEqual([]);
    expect(confirmed.isBlocking).toBe(false);

    // Null typicalPriceINR (Wiring) never flags plausibility
    const nullBand = checkItemPlausibility('Wiring', 'electrician', 95000);
    expect(nullBand.flags).toEqual([]);
  });

  it('enforces the one-question priority order: missing_price > total_conflict > pending_gt_total > magnitude_slip', () => {
    const multiProblem: ExtractedSlip = {
      trade: 'ac',
      customer: { name: 'Patel ji', phone: null },
      items: [
        { id: 'i1', kind: 'part', name: 'Capacitor', qty: 1, amount: 4500, flags: [] },
        { id: 'i2', kind: 'labor', name: 'Service charge', qty: 1, amount: null, flags: [] },
      ],
      statedTotal: 5000,
      pending: { amount: 9000, dueDate: null },
      warranty: null,
      missingFields: ['item_price'],
    };

    const r1 = verifySlip({ extracted: multiProblem, now: NOW, trade: 'ac' });
    expect(r1.question?.type).toBe('missing_price');
    expect(r1.question?.display).toBe('Service charge 500 likhu?'); // S03b implied price, never auto-filled!
    expect(r1.slip.total).toBeNull();
    expect(r1.slip.status).toBe('needs_input');

    // Fill Service charge as 400 -> now total=4900 vs statedTotal=5000 -> total_conflict beats pending_gt_total & magnitude_slip
    const r2 = verifySlip({
      existingSlip: {
        ...r1.slip,
        items: [
          r1.slip.items[0]!,
          { ...r1.slip.items[1]!, amount: 400 },
        ],
      },
      now: NOW,
      trade: 'ac',
    });
    expect(r2.question?.type).toBe('total_conflict');
    expect(r2.slip.status).toBe('needs_input');

    // Drop statedTotal -> now pending=9000 > total=4900 -> pending_gt_total beats magnitude_slip
    const r3 = verifySlip({
      existingSlip: { ...r2.slip, statedTotal: null },
      now: NOW,
      trade: 'ac',
    });
    expect(r3.question?.type).toBe('pending_gt_total');

    // Fix pending=500 -> now magnitude_slip surfaces
    const r4 = verifySlip({
      existingSlip: {
        ...r3.slip,
        pending: { amount: 500, dueDate: null },
      },
      now: NOW,
      trade: 'ac',
    });
    expect(r4.question?.type).toBe('magnitude_slip');
    expect(r4.question?.display).toBe('Capacitor 4,500 rupaye? Ya 450?');
  });

  it('handles duplicate amounts softly without blocking, and catches discount <= 0 total', () => {
    const dupSlip: ExtractedSlip = {
      trade: 'electrician',
      customer: { name: 'Nair ji', phone: null },
      items: [
        { id: 'i1', kind: 'part', name: 'MCB', qty: 1, amount: 300, flags: [] },
        { id: 'i2', kind: 'labor', name: 'Service charge', qty: 1, amount: 300, flags: [] },
      ],
      statedTotal: null,
      pending: null,
      warranty: null,
      missingFields: [],
    };
    const resDup = verifySlip({ extracted: dupSlip, now: NOW, trade: 'electrician' });
    expect(resDup.slip.status).toBe('draft');
    expect(resDup.question).toBeUndefined();
    expect(resDup.flags).toContain('duplicate_amount');
    expect(resDup.slip.total).toBe(600);

    const badDiscount: ExtractedSlip = {
      trade: 'plumber',
      customer: { name: 'Rao sahab', phone: null },
      items: [
        { id: 'i1', kind: 'part', name: 'Tap', qty: 1, amount: 300, flags: [] },
        { id: 'i2', kind: 'discount', name: 'Discount', qty: 1, amount: 400, flags: [] },
      ],
      statedTotal: null,
      pending: null,
      warranty: null,
      missingFields: [],
    };
    const resBad = verifySlip({ extracted: badDiscount, now: NOW, trade: 'plumber' });
    expect(resBad.slip.status).toBe('needs_input');
    expect(resBad.question?.type).toBe('invalid_total');
  });

  it('sanitizes Indian 10-digit phones, past due dates, and zero warranties', () => {
    const res = verifySlip({
      extracted: {
        trade: 'ac',
        customer: { name: 'Sharma ji', phone: '12345' },
        items: [{ id: 'i1', kind: 'labor', name: 'Service charge', qty: 1, amount: 500, flags: [] }],
        statedTotal: null,
        pending: { amount: 200, dueDate: '2026-11-29' }, // past date before fixedNow 2026-11-30
        warranty: { months: 0, days: 0, endDate: null, scope: null },
        missingFields: [],
      },
      now: NOW,
      trade: 'ac',
    });
    expect(res.slip.customer.phone).toBeNull();
    expect(res.slip.pending?.dueDate).toBeNull();
    expect(res.slip.warranty).toBeNull();

    const validPhone = verifySlip({
      extracted: {
        trade: 'ac',
        customer: { name: 'Sharma ji', phone: '+91 98765-43210' },
        items: [{ id: 'i1', kind: 'labor', name: 'Service charge', qty: 1, amount: 500, flags: [] }],
        missingFields: [],
      },
      now: NOW,
      trade: 'ac',
    });
    expect(validPhone.slip.customer.phone).toBe('9876543210');
  });

  it('validates all stage boundary Zod schemas and generates JSON schemas cleanly', () => {
    const g03 = goldenCases.cases.find((c) => c.id === 'G03')!;
    const cleaned = cleanTranscript({ transcript: g03.transcript!, trade: 'electrician' });
    expect(() => CleanedTranscriptSchema.parse(cleaned)).not.toThrow();

    const extracted = ruleExtract(cleaned, { now: NOW, trade: 'electrician' });
    expect(() => ExtractedSlipSchema.parse(extracted)).not.toThrow();

    const verified = verifySlip({ extracted, cleaned, now: NOW, trade: 'electrician' });
    expect(() => SlipSchema.parse(verified.slip)).not.toThrow();
    expect(() => QuestionSchema.parse(verified.question)).not.toThrow();

    expect(z.toJSONSchema(ClerkExtractionSchema)).toHaveProperty('type', 'object');
    expect(z.toJSONSchema(PatchApiSchema)).toHaveProperty('type', 'object');
  });

  it('handles place-only header without customer name cleanly', () => {
    const cleaned = cleanTranscript({
      transcript: 'flat 402, capacitor badla 450, service 500',
      trade: 'ac',
    });
    const extracted = ruleExtract(cleaned, { now: NOW, trade: 'ac' });
    expect(extracted.customer?.name).toBeNull();
    expect(extracted.place).toBe('Flat 402');
    expect(extracted.items?.map((i) => ({ name: i.name, amount: i.amount }))).toEqual([
      { name: 'Capacitor', amount: 450 },
      { name: 'Service charge', amount: 500 },
    ]);
  });
});
