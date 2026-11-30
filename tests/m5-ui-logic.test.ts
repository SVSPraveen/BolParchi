import { describe, expect, it, vi } from 'vitest';
import goldenCases from '@/data/golden_cases.json';
import { runPipeline } from '@/lib/core/pipeline';
import { STRINGS } from '@/lib/i18n/strings';
import { createLocalStore, createMemoryStorage } from '@/lib/store/local-store';
import {
  runClientPipeline,
  runClientVoiceAction,
  warmUpPipeline,
} from '@/lib/voice/client-pipeline';
import { buildWisprFlowDictionaryText } from '@/lib/voice/wispr-dictionary';

const FIXED_NOW = goldenCases._meta.fixedNow; // 2026-11-30T14:30:00+05:30

describe('M5 Local Store (M6 Dexie-ready interface)', () => {
  it('manages worker settings, sequential slip numbers, drafts, sent slips, reminders, and wipe', () => {
    const store = createLocalStore(createMemoryStorage());

    const defaults = store.getSettings();
    expect(defaults.workerName).toBe('Ramesh');
    expect(defaults.inputMode).toBe('webspeech');
    expect(defaults.voiceSpeed).toBe(1.05);
    expect(defaults.ttsNumberWords).toBe(false);

    const updated = store.saveSettings({
      ...defaults,
      workerName: 'Suresh',
      businessName: 'Suresh Cool Care',
      defaultTrade: 'electrician',
      inputMode: 'flowfield',
      voiceSpeed: 1.1,
      ttsNumberWords: true,
      demoMode: true,
    });
    expect(updated.workerName).toBe('Suresh');
    expect(store.getSettings().defaultTrade).toBe('electrician');
    expect(store.getSettings().inputMode).toBe('flowfield');

    // Sequential slip numbers per IST day
    expect(store.peekNextSlipNo(FIXED_NOW)).toBe('BP-20261130-001');
    expect(store.allocateNextSlipNo(FIXED_NOW)).toBe('BP-20261130-001');
    expect(store.allocateNextSlipNo(FIXED_NOW)).toBe('BP-20261130-002');
    // New day resets sequence to 001
    expect(store.peekNextSlipNo('2026-12-01T09:00:00+05:30')).toBe('BP-20261201-001');

    // Draft before network & offline draft
    const draft = store.saveDraft({
      transcript: 'Sharma ji capacitor 450',
      provider: 'webspeech',
      offline: true,
      now: FIXED_NOW,
    });
    expect(draft.offline).toBe(true);
    expect(store.listDrafts()).toHaveLength(1);
    expect(store.listOfflineDrafts()).toHaveLength(1);
  });

  it('computes today summary, pending summary, due today reminders, and clears all data', async () => {
    const store = createLocalStore(createMemoryStorage());
    const g01 = await runPipeline(
      {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      { now: FIXED_NOW, mode: 'rules' },
    );

    const slipNo = store.allocateNextSlipNo(FIXED_NOW);
    const lockedSlip = {
      ...g01.slip!,
      id: 'slip-1',
      slipNo,
      status: 'sent' as const,
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
      lockedAt: FIXED_NOW,
    };

    store.saveSentSlip({
      slip: lockedSlip,
      built: g01.built,
      reminder: g01.built?.reminder,
    });

    // Save a second slip due TODAY (2026-11-30)
    const dueTodaySlip = {
      ...g01.slip!,
      id: 'slip-2',
      slipNo: store.allocateNextSlipNo(FIXED_NOW),
      status: 'sent' as const,
      customer: { name: 'Verma ji', phone: null },
      total: 1000,
      paid: 600,
      pending: { amount: 400, dueDate: '2026-11-30' },
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
      lockedAt: FIXED_NOW,
    };
    store.saveSentSlip({
      slip: dueTodaySlip,
      reminder: {
        slipId: 'slip-2',
        customer: 'Verma ji',
        customerPhone: null,
        amount: 400,
        dueDate: '2026-11-30',
        nudgeText: 'Namaste Verma ji, baaki 400',
        nudgeWhatsappLink: 'https://wa.me/?text=test',
      },
    });

    expect(store.getSlipById('slip-1')?.slip.slipNo).toBe('BP-20261130-001');
    expect(store.listSlips()).toHaveLength(2);

    const todayStats = store.getTodayStats(FIXED_NOW);
    expect(todayStats.totalAmount).toBe(3150);
    expect(todayStats.slipCount).toBe(2);

    const pendingSummary = store.getPendingSummary();
    expect(pendingSummary.totalPending).toBe(900);
    expect(pendingSummary.customerCount).toBe(2);

    const dueToday = store.getDueReminders(FIXED_NOW);
    expect(dueToday).toHaveLength(1);
    expect(dueToday[0]?.customer).toBe('Verma ji');
    expect(dueToday[0]?.amount).toBe(400);

    // Wipe everything
    store.clearAll();
    expect(store.listSlips()).toHaveLength(0);
    expect(store.listDrafts()).toHaveLength(0);
    expect(store.listReminders()).toHaveLength(0);
    expect(store.getSettings().workerName).toBe('Ramesh');
  });
});

describe('M5 Client Pipeline & /api/patch Bridge', () => {
  it('posts to /api/process when auto mode and falls back cleanly to rules on failure', async () => {
    const expected = await runPipeline(
      {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      { now: FIXED_NOW, mode: 'rules' },
    );

    const fetchOk = vi.fn(async () => ({
      ok: true,
      json: async () => expected,
    })) as unknown as typeof fetch;

    const okResult = await runClientPipeline(
      {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      { now: FIXED_NOW, fetchImpl: fetchOk },
    );
    expect(fetchOk).toHaveBeenCalledTimes(1);
    expect(okResult.slip?.total).toBe(2150);

    // Network failure -> deterministic local rules fallback
    const fetchFail = vi.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;

    const fallbackResult = await runClientPipeline(
      {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      { now: FIXED_NOW, fetchImpl: fetchFail },
    );
    expect(fallbackResult.slip?.total).toBe(2150);
    expect(fallbackResult.usedFallback).toBe(true);

    // Explicit rules mode skips network completely
    const fetchShouldNotRun = vi.fn() as unknown as typeof fetch;
    const rulesOnly = await runClientPipeline(
      {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      { now: FIXED_NOW, mode: 'rules', fetchImpl: fetchShouldNotRun },
    );
    expect(fetchShouldNotRun).not.toHaveBeenCalled();
    expect(rulesOnly.slip?.total).toBe(2150);
  });

  it('calls /api/patch only when deterministic intent is unknown and utterance > 3 words', async () => {
    const g01 = await runPipeline(
      {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      { now: FIXED_NOW, mode: 'rules' },
    );

    const fetchPatchSpy = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        fallback: false,
        parsedIntent: {
          intent: 'fix.set_amount',
          raw: 'woh service wala charge 600 kar dijiye bhai',
          cleaned: 'woh service wala charge 600 kar dijiye bhai',
          itemId: g01.slip!.items[2]!.id,
          itemName: 'Service charge',
          amount: 600,
        },
      }),
    })) as unknown as typeof fetch;

    // 1. Deterministic fix ("Service 600 karo") must NOT call /api/patch
    const directRes = await runClientVoiceAction(g01.state, 'Service 600 karo', {
      now: FIXED_NOW,
      fetchImpl: fetchPatchSpy,
    });
    expect(fetchPatchSpy).not.toHaveBeenCalled();
    expect(directRes.slip?.total).toBe(2250);

    // 2. Short unknown ("kuch bhi", 2 words) must NOT call /api/patch
    const shortUnknown = await runClientVoiceAction(g01.state, 'kuch bhi', {
      now: FIXED_NOW,
      fetchImpl: fetchPatchSpy,
    });
    expect(fetchPatchSpy).not.toHaveBeenCalled();
    expect(shortUnknown.action).toBe('unknown');

    // 3. Long unknown (> 3 words) calls /api/patch and applies returned parsedIntent
    const longUnknown = await runClientVoiceAction(
      g01.state,
      'please make the service charge six hundred only',
      {
        now: FIXED_NOW,
        fetchImpl: fetchPatchSpy,
      },
    );
    expect(fetchPatchSpy).toHaveBeenCalledTimes(1);
    expect(longUnknown.slip?.total).toBe(2250);
  });

  it('warms up pipeline silently without throwing on error', async () => {
    const okFetch = vi.fn(async () => ({ ok: true })) as unknown as typeof fetch;
    await expect(warmUpPipeline(okFetch)).resolves.toBeUndefined();
    expect(okFetch).toHaveBeenCalledWith('/api/process?warm=1', expect.any(Object));

    const failFetch = vi.fn(async () => {
      throw new Error('down');
    }) as unknown as typeof fetch;
    await expect(warmUpPipeline(failFetch)).resolves.toBeUndefined();
  });
});

describe('M5 Wispr Flow Dictionary Builder', () => {
  it('builds a non-empty trade dictionary containing trade terms and Hinglish billing words', () => {
    const dict = buildWisprFlowDictionaryText('ac');
    expect(dict).toContain('Capacitor');
    expect(dict).toContain('kapasiter');
    expect(dict).toContain('Service charge');
    expect(dict).toContain('Haan bhejo');
    expect(dict.split('\n').length).toBeGreaterThan(20);
    expect(STRINGS.settings.wisprCopyBtn).toBe('Trade dictionary for Wispr Flow');
  });
});
