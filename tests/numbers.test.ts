import { describe, expect, it } from 'vitest';
import goldenCases from '@/data/golden_cases.json';
import {
  extractNumbersFromText,
  formatINR,
  normalizeDevanagariDigits,
  numberToHindiWords,
  parseNumberPhrase,
} from '@/lib/core/numbers';

describe('numbers.ts', () => {
  it('parses every row in golden_cases.json numberTests', () => {
    for (const tc of goldenCases.numberTests) {
      expect(parseNumberPhrase(tc.say), `Failed for "${tc.say}"`).toBe(tc.value);
    }
  });

  it('formats every row in golden_cases.json formatTests with Indian grouping', () => {
    for (const tc of goldenCases.formatTests) {
      expect(formatINR(tc.n)).toBe(tc.indian);
    }
    expect(formatINR(0)).toBe('0');
    expect(formatINR(-2150)).toBe('-2,150');
    expect(formatINR(10000000)).toBe('1,00,00,000');
  });

  it('round-trips numberToHindiWords back through parseNumberPhrase', () => {
    const samples = [
      0, 1, 2, 7, 10, 15, 19, 25, 50, 75, 99, 100, 125, 150, 250, 350, 450,
      999, 1000, 1200, 1250, 2150, 2550, 9999, 25000, 100000, 125000, 125250,
    ];
    for (const n of samples) {
      const words = numberToHindiWords(n);
      expect(parseNumberPhrase(words), `Round-trip failed for ${n} -> "${words}"`).toBe(n);
    }
  });

  it('normalizes Devanagari digits and script variants (nukta / chandrabindu)', () => {
    expect(normalizeDevanagariDigits('₹४५० और १,२००')).toBe('₹450 और 1,200');
    expect(parseNumberPhrase('पांच सौ')).toBe(500);
    expect(parseNumberPhrase('डेढ सौ')).toBe(150);
    expect(parseNumberPhrase('एक हजार दो सौ')).toBe(1200);
    expect(parseNumberPhrase('4,500')).toBe(4500);
    expect(parseNumberPhrase('1,25,000')).toBe(125000);
  });

  it('distinguishes "sat" (7) from "Sat" (Saturday)', () => {
    expect(parseNumberPhrase('sat')).toBe(7);
    expect(extractNumbersFromText('sat sau').map((m) => m.value)).toEqual([700]);
    expect(extractNumbersFromText('sat mahine warranty').map((m) => m.value)).toEqual([7]);
    expect(extractNumbersFromText('Sat ko 500 lena hai').map((m) => m.value)).toEqual([500]);
    expect(extractNumbersFromText('sat ko 500 lena hai').map((m) => m.value)).toEqual([500]);
    expect(extractNumbersFromText('baaki Sat').map((m) => m.value)).toEqual([]);
  });

  it('distinguishes "do" (2) from Hindi imperative verb "do"', () => {
    expect(extractNumbersFromText('capacitor 400 kar do').map((m) => m.value)).toEqual([400]);
    expect(extractNumbersFromText('gas hata do').map((m) => m.value)).toEqual([]);
    expect(extractNumbersFromText('bhej do').map((m) => m.value)).toEqual([]);
    expect(extractNumbersFromText('rehne do').map((m) => m.value)).toEqual([]);
    expect(extractNumbersFromText('wiring 200 jodo').map((m) => m.value)).toEqual([200]);
    expect(extractNumbersFromText('do hazaar').map((m) => m.value)).toEqual([2000]);
    expect(extractNumbersFromText('ek hazar do sau').map((m) => m.value)).toEqual([1200]);
    expect(extractNumbersFromText('paune do sau').map((m) => m.value)).toEqual([175]);
    expect(extractNumbersFromText('do washer 20 ke').map((m) => m.value)).toEqual([2, 20]);
    expect(extractNumbersFromText('do mahine warranty').map((m) => m.value)).toEqual([2]);
  });

  it('preserves "ek" in "ek baar" idioms while converting "ek mahina"', () => {
    expect(extractNumbersFromText('ek baar aur').map((m) => m.value)).toEqual([]);
    expect(extractNumbersFromText('ek baar phir bolo').map((m) => m.value)).toEqual([]);
    expect(extractNumbersFromText('ek mahina warranty').map((m) => m.value)).toEqual([1]);
  });

  it('never merges adjacent independent numbers or numbers across noise ellipses', () => {
    expect(extractNumbersFromText('500 500').map((m) => m.value)).toEqual([500, 500]);
    expect(extractNumbersFromText('teen sau teen sau').map((m) => m.value)).toEqual([300, 300]);
    expect(extractNumbersFromText('two hundred two hundred').map((m) => m.value)).toEqual([200, 200]);
    expect(extractNumbersFromText('Das ji flat 4, switch 120').map((m) => m.value)).toEqual([4, 120]);
    expect(extractNumbersFromText('[noise] ... ka ... 450 ... ... sau [noise]').map((m) => m.value)).toEqual([450, 100]);
    expect(extractNumbersFromText('2nd floor').map((m) => m.value)).toEqual([]);
  });
});
