import { describe, expect, it } from 'vitest';
import goldenCases from '@/data/golden_cases.json';
import {
  addMonths,
  formatDisplayDate,
  formatDueDateForWhatsApp,
  formatDueDayForSpeech,
  resolveDueDate,
  resolveWarrantyEndDate,
  toISTDateISO,
  tryToISTDateISO,
} from '@/lib/core/dates';

const FIXED_NOW = goldenCases._meta.fixedNow; // '2026-11-30T14:30:00+05:30'

describe('dates.ts', () => {
  it('resolves every row in golden_cases.json dateTests relative to fixedNow', () => {
    for (const tc of goldenCases.dateTests) {
      expect(resolveDueDate(tc.say, FIXED_NOW), `Failed for "${tc.say}"`).toBe(tc.expect);
    }
  });

  it('resolves every row in golden_cases.json warrantyTests with month-end clamping and leap years', () => {
    for (const tc of goldenCases.warrantyTests) {
      expect(
        addMonths(tc.from, tc.months),
        `Failed for ${tc.from} + ${tc.months} months`,
      ).toBe(tc.expect);
    }
  });

  it('handles IST timezone conversion accurately near UTC midnight', () => {
    // 2026-11-30T20:00:00Z is 2026-12-01T01:30:00+05:30 in IST
    expect(toISTDateISO('2026-11-30T20:00:00Z')).toBe('2026-12-01');
    expect(toISTDateISO(FIXED_NOW)).toBe('2026-11-30');
  });

  it('handles Hindi weekdays, Devanagari relative days, Sat, and tareekh edge cases', () => {
    expect(resolveDueDate('Sat', FIXED_NOW)).toBe('2026-12-05');
    expect(resolveDueDate('shaniwar', FIXED_NOW)).toBe('2026-12-05');
    expect(resolveDueDate('itwar', FIXED_NOW)).toBe('2026-12-06');
    expect(resolveDueDate('रविवार', FIXED_NOW)).toBe('2026-12-06');
    expect(resolveDueDate('मंगळवार', FIXED_NOW)).toBe('2026-12-01');
    expect(resolveDueDate('कल', FIXED_NOW)).toBe('2026-12-01');
    expect(resolveDueDate('30 tareekh', FIXED_NOW)).toBe('2026-11-30');
    expect(resolveDueDate('31 tareekh', FIXED_NOW)).toBe('2026-11-30');
    expect(resolveDueDate('5 tareekh', '2026-12-01T10:00:00+05:30')).toBe('2026-12-05');
    expect(resolveDueDate('2 tareekh', '2026-12-10T10:00:00+05:30')).toBe('2027-01-02');
    expect(resolveDueDate('', FIXED_NOW)).toBeNull();
    expect(resolveDueDate(null, FIXED_NOW)).toBeNull();
  });

  it('computes warranty end dates for months and days', () => {
    expect(resolveWarrantyEndDate({ months: 3, days: null }, FIXED_NOW)).toBe('2027-02-28');
    expect(resolveWarrantyEndDate({ months: null, days: 45 }, FIXED_NOW)).toBe('2027-01-14');
    expect(resolveWarrantyEndDate({ months: 0, days: 0 }, FIXED_NOW)).toBeNull();
    expect(resolveWarrantyEndDate(null, FIXED_NOW)).toBeNull();
  });

  it('formats spoken due day and WhatsApp dates per spec', () => {
    expect(formatDueDayForSpeech('2026-11-30', FIXED_NOW)).toBe('aaj');
    expect(formatDueDayForSpeech('2026-12-01', FIXED_NOW)).toBe('kal');
    expect(formatDueDayForSpeech('2026-12-04', FIXED_NOW)).toBe('Friday');
    expect(formatDueDayForSpeech('2026-12-06', FIXED_NOW)).toBe('Sunday');
    expect(formatDueDayForSpeech('2026-12-07', FIXED_NOW)).toBe('7 Dec');
    expect(formatDisplayDate(FIXED_NOW)).toBe('30 Nov 2026');
    expect(formatDueDateForWhatsApp('2026-12-04')).toBe('Fri, 4 Dec 2026');
  });

  it('rejects impossible calendar dates even in full ISO timestamps with time/offset', () => {
    expect(tryToISTDateISO('2026-02-30')).toBeNull();
    expect(tryToISTDateISO('2026-02-30T10:00:00+05:30')).toBeNull();
    expect(tryToISTDateISO('2026-02-29T10:00:00+05:30')).toBeNull();
    expect(tryToISTDateISO('2026-04-31T00:00:00Z')).toBeNull();
    expect(tryToISTDateISO('2028-02-29T10:00:00+05:30')).toBe('2028-02-29');
  });
});
