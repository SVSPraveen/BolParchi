import { describe, expect, it } from 'vitest';
import goldenCases from '@/data/golden_cases.json';
import { cleanTranscript, stage1Clean } from '@/lib/core/stage1-clean';
import type { PipelineState } from '@/lib/core/types';

describe('stage1-clean.ts', () => {
  it('normalizes currency tokens and Devanagari digits without corrupting words', () => {
    const out = cleanTranscript({
      transcript: 'Sharma ji flat 402, capacitor Rs.450, gas ₹१,२००, cars not touched 500 रु',
      trade: 'ac',
    });
    expect(out.text).toContain('₹ 450');
    expect(out.text).toContain('₹ 1200');
    expect(out.text).toContain('500 ₹');
    expect(out.text).toContain('cars');
    expect(out.numberSpans.map((s) => s.value)).toEqual([450, 1200, 500]);
  });

  it('removes fillers and collapses non-numeric stutters while keeping duplicate numbers and vocatives', () => {
    const out = cleanTranscript({
      transcript: 'umm matlab Rohit bhai Activa, chain badla badla 500 500',
      trade: 'bike',
    });
    expect(out.text).not.toContain('umm');
    expect(out.text).not.toContain('matlab');
    expect(out.text).toContain('Rohit bhai');
    expect(out.text).toContain('badla 500 500');
    expect(out.numberSpans.map((s) => s.value)).toEqual([500, 500]);
  });

  it('classifies G15 numberSpanRoles as ["money", "money", "duration"] excluding address flat 9', () => {
    const g15 = goldenCases.cases.find((c) => c.id === 'G15')!;
    const out = cleanTranscript({
      transcript: g15.transcript!,
      trade: 'electrician',
    });
    expect(out.numberSpans.map((s) => s.role)).toEqual(['money', 'money', 'duration']);
    expect(out.numberSpans.map((s) => s.value)).toEqual([300, 300, 3]);
  });

  it('assigns money role when weekday or relative day precedes payment amount (G01 / G18)', () => {
    const g01 = goldenCases.cases.find((c) => c.id === 'G01')!;
    const out1 = cleanTranscript({ transcript: g01.transcript!, trade: 'ac' });
    const g01Money = out1.numberSpans.filter((s) => s.value === 500);
    expect(g01Money.every((s) => s.role === 'money')).toBe(true);
    expect(out1.numberSpans.find((s) => s.value === 3)?.role).toBe('duration');

    const g18 = goldenCases.cases.find((c) => c.id === 'G18')!;
    const out18 = cleanTranscript({ transcript: g18.transcript!, trade: 'electrician' });
    expect(out18.numberSpans.map((s) => s.role)).toEqual(['money', 'money', 'money']);
  });

  it('classifies date and qty roles accurately', () => {
    const dateOut = cleanTranscript({
      transcript: 'Sharma ji flat 402, service 500, 15 tareekh ko lena hai',
      trade: 'ac',
    });
    expect(dateOut.numberSpans.map((s) => ({ v: s.value, r: s.role }))).toEqual([
      { v: 500, r: 'money' },
      { v: 15, r: 'date' },
    ]);

    const qtyOut = cleanTranscript({
      transcript: 'Khan sahab flat 11, do washer 20 ke',
      trade: 'plumber',
    });
    expect(qtyOut.numberSpans.map((s) => ({ v: s.value, r: s.role }))).toEqual([
      { v: 2, r: 'qty' },
      { v: 20, r: 'money' },
    ]);
  });

  it('applies trade-scoped glossary disambiguation and fuzzy/phonetic matching', () => {
    const acBoard = cleanTranscript({
      transcript: 'Sharma ji flat 1, board badla 2500, kamprasar 9000',
      trade: 'ac',
    });
    expect(acBoard.entities.map((e) => e.canonical)).toEqual([
      'PCB / control board',
      'Compressor',
    ]);

    const carpBoard = cleanTranscript({
      transcript: 'Verma ji flat 2, board badla 1500',
      trade: 'carpenter',
    });
    expect(carpBoard.entities.map((e) => e.canonical)).toEqual(['Plywood']);

    const elecPlug = cleanTranscript({
      transcript: 'Gupta ji flat 3, plug badla 150',
      trade: 'electrician',
    });
    expect(elecPlug.entities.map((e) => e.canonical)).toEqual(['Socket']);

    const bikePlug = cleanTranscript({
      transcript: 'Rohit bhai Splendor, plug badla 150, tyre puncture 80',
      trade: 'bike',
    });
    expect(bikePlug.entities.map((e) => e.canonical)).toEqual(['Spark plug', 'Puncture']);
  });

  it('keeps heardAs and preserves alternatives when candidates tie across same scope', () => {
    const g02 = goldenCases.cases.find((c) => c.id === 'G02')!;
    const out = cleanTranscript({ transcript: g02.transcript!, trade: 'ac' });
    const cap = out.entities.find((e) => e.canonical === 'Capacitor');
    expect(cap?.heardAs).toBe('kapasiter');

    // Ambiguous "kapasiter" when trade is 'other' ties AC Capacitor vs Electrician Fan capacitor
    const tied = cleanTranscript({
      transcript: 'Sharma ji kapasiter badla 300',
      trade: 'other',
    });
    expect(tied.entities[0]?.alternatives?.length).toBeGreaterThanOrEqual(2);
  });

  it('rejects heavy noise (G09) and empty/garbage inputs via qualityGate while passing valid recaps', async () => {
    const g09 = goldenCases.cases.find((c) => c.id === 'G09')!;
    const state: PipelineState = {
      now: goldenCases._meta.fixedNow,
      tz: 'Asia/Kolkata',
      input: {
        transcript: g09.transcript!,
        provider: 'webspeech',
        confidence: g09.sttConfidence,
        trade: 'ac',
      },
      trace: [],
    };
    const res = await stage1Clean(state);
    expect(res.cleaned?.needsRepeat).toBe(true);
    expect(res.cleaned?.quality).toBeLessThan(0.45);
    expect(res.trace?.[0]?.stage).toBe(1);

    expect(cleanTranscript({ transcript: '' }).needsRepeat).toBe(true);
    expect(cleanTranscript({ transcript: 'umm uhh matlab' }).needsRepeat).toBe(true);
    expect(cleanTranscript({ transcript: 'ka pa sa ma' }).needsRepeat).toBe(true);
    expect(cleanTranscript({ transcript: 'Capacitor 450 service 300', trade: 'ac' }).needsRepeat).toBe(false);
  });
});
