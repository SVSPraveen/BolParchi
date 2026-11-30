import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import goldenCases from '@/data/golden_cases.json';
import { runPipeline } from '@/lib/core/pipeline';
import { STRINGS } from '@/lib/i18n/strings';
import { createVoiceSessionDriver, reduceSession, createInitialSessionState } from '@/lib/voice/session-machine';
import { DueBanner } from '@/components/DueBanner';
import { SlipList } from '@/components/SlipList';

const FIXED_NOW = goldenCases._meta.fixedNow;
const SETTINGS = goldenCases._meta.settings;

describe('M6 Session Driver Draft-Before-Network & UI Components', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('awaits async saveDraftBeforeNetwork before invoking processTranscript', async () => {
    const events: string[] = [];
    let resolveDraft!: () => void;

    const driver = createVoiceSessionDriver({
      initialState: { provider: 'demo', trade: 'ac', settings: SETTINGS, isOnline: true },
      saveDraftBeforeNetwork: () =>
        new Promise<void>((resolve) => {
          events.push('draft-start');
          resolveDraft = () => {
            events.push('draft-committed');
            resolve();
          };
        }),
      processTranscript: async (input) => {
        events.push('network-call');
        return runPipeline(input, { now: FIXED_NOW, mode: 'rules', settings: SETTINGS });
      },
    });

    driver.getDemoAdapter().triggerCase('G01');
    // Immediately after STT_FINAL, draft save started, network has NOT been called yet
    expect(events).toEqual(['draft-start']);

    resolveDraft();
    await vi.advanceTimersByTimeAsync(0);

    expect(events).toEqual(['draft-start', 'draft-committed', 'network-call']);
    expect(driver.getState().status).toBe('confirming');
    driver.dispose();
  });

  it('transitions to offline_saved + S09 + outbox when PIPELINE_OFFLINE fires', () => {
    const s0 = createInitialSessionState({ provider: 'webspeech', isOnline: true });
    const sListen = reduceSession(s0, { type: 'MIC_PRESSED' }).state;
    const sProc = reduceSession(sListen, {
      type: 'STT_FINAL',
      text: goldenCases.cases[0]!.transcript!,
      audioBlobId: 'audio-99',
    }).state;
    expect(sProc.status).toBe('processing');

    const tOff = reduceSession(sProc, { type: 'PIPELINE_OFFLINE' });
    expect(tOff.state.status).toBe('offline_saved');
    expect(tOff.state.isOnline).toBe(false);
    expect(tOff.state.toastMessage).toBe(STRINGS.offline.pill);
    expect(tOff.effects).toContainEqual({
      type: 'SAVE_OFFLINE_DRAFT',
      transcript: goldenCases.cases[0]!.transcript!,
      provider: 'webspeech',
      audioBlobId: 'audio-99',
    });
    expect(tOff.effects).toContainEqual({
      type: 'SPEAK_TTS',
      id: 's09-offline',
      spoken: STRINGS.spoken.s09,
    });

    // Going back online clears stale offline pill toast
    const tBackOnline = reduceSession(tOff.state, { type: 'SET_ONLINE', online: true });
    expect(tBackOnline.state.isOnline).toBe(true);
    expect(tBackOnline.state.toastMessage).toBeNull();
  });

  it('renders DueBanner with overdue/today tags, Yaad dilao, Mil gaya, and Chhodo actions', () => {
    const html = renderToStaticMarkup(
      <DueBanner
        pendingTotal={900}
        pendingCount={2}
        dueReminders={[
          {
            slipId: 'slip-overdue',
            slipNo: 'BP-20261128-001',
            customer: 'Verma ji',
            customerPhone: null,
            amount: 500,
            dueDate: '2026-11-28',
            nudgeText: 'test',
            nudgeWhatsappLink: 'https://wa.me/?text=verma',
          },
        ]}
        allReminders={[
          {
            slipId: 'slip-overdue',
            slipNo: 'BP-20261128-001',
            customer: 'Verma ji',
            customerPhone: null,
            amount: 500,
            dueDate: '2026-11-28',
            nudgeText: 'test',
            nudgeWhatsappLink: 'https://wa.me/?text=verma',
          },
          {
            slipId: 'slip-today',
            slipNo: 'BP-20261130-001',
            customer: 'Sharma ji',
            customerPhone: null,
            amount: 400,
            dueDate: '2026-11-30',
            nudgeText: 'test2',
            nudgeWhatsappLink: 'https://wa.me/?text=sharma',
          },
        ]}
        dueListOpen={true}
        onOpenDueList={vi.fn()}
        onCloseDueList={vi.fn()}
        onMarkPaid={vi.fn()}
        onDismiss={vi.fn()}
        now={FIXED_NOW}
      />,
    );

    expect(html).toContain('Verma ji');
    expect(html).toContain(STRINGS.home.dueOverdueTag);
    expect(html).toContain(STRINGS.home.dueTodayTag);
    expect(html).toContain(STRINGS.home.dueRemindAction);
    expect(html).toContain(STRINGS.home.dueMarkPaidAction);
    expect(html).toContain(STRINGS.home.dueDismissAction);
  });

  it('renders SlipList with Offline draft saved and Slip ready badges', async () => {
    const g01 = await runPipeline(
      {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      { now: FIXED_NOW, mode: 'rules', settings: SETTINGS },
    );

    const html = renderToStaticMarkup(
      <SlipList
        slips={[
          {
            id: 'job-queued',
            slip: {
              ...g01.slip!,
              id: 'job-queued',
              status: 'draft',
              items: [],
              total: null,
              pending: null,
              sync: 'queued',
            },
            transcript: 'Sharma ji split AC capacitor 450',
            sync: 'queued',
            audioId: 'audio-1',
            savedAt: FIXED_NOW,
          },
          {
            id: 'job-synced',
            slip: {
              ...g01.slip!,
              id: 'job-synced',
              status: 'confirmed',
              sync: 'synced',
            },
            sync: 'synced',
            savedAt: FIXED_NOW,
          },
        ]}
        onReadSlip={vi.fn()}
        now={FIXED_NOW}
      />,
    );

    expect(html).toContain(STRINGS.home.offlineDraftBadge);
    expect(html).toContain(STRINGS.home.slipReadyBadge);
    expect(html).toContain(STRINGS.home.audioSavedBadge);
  });

  it('renders SlipList with Check karo (not Slip ready) for needs_input and Draft for online unqueued drafts', async () => {
    const g03 = await runPipeline(
      {
        transcript: goldenCases.cases[2]!.transcript!,
        provider: 'demo',
        trade: 'electrician',
      },
      { now: FIXED_NOW, mode: 'rules', settings: SETTINGS },
    );

    const html = renderToStaticMarkup(
      <SlipList
        slips={[
          {
            id: 'job-needs-input',
            slip: {
              ...g03.slip!,
              id: 'job-needs-input',
              status: 'needs_input',
              sync: 'synced',
            },
            sync: 'synced',
            savedAt: FIXED_NOW,
          },
          {
            id: 'job-online-draft',
            slip: {
              ...g03.slip!,
              id: 'job-online-draft',
              status: 'draft',
              items: [],
              total: null,
              pending: null,
              sync: 'local_only',
            },
            transcript: 'cancelled online draft',
            sync: 'local_only',
            savedAt: FIXED_NOW,
          },
        ]}
        onReadSlip={vi.fn()}
        now={FIXED_NOW}
      />,
    );

    expect(html).toContain(STRINGS.slip.amberHint);
    expect(html).toContain(STRINGS.slip.draftBadge);
    expect(html).not.toContain(STRINGS.home.slipReadyBadge);
    expect(html).not.toContain(STRINGS.home.offlineDraftBadge);
  });
});
