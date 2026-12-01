import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SpeechBox } from '@/components/SpeechBox';
import { STRINGS } from '@/lib/i18n/strings';
import { createInitialSessionState } from '@/lib/voice/session-machine';
import { DEFAULT_APP_SETTINGS } from '@/lib/store/local-store';
import type { Question, ReceiptCardVM, Slip } from '@/lib/core/types';
import { computeImpactMetrics } from '@/lib/metrics/events';
import { openWhatsAppUrl } from '@/lib/voice/device';

const mockUseVoiceSession = vi.fn();

vi.mock('@/lib/voice/use-voice-session', () => ({
  useVoiceSession: () => mockUseVoiceSession(),
}));

import { BolParchiApp } from '@/components/BolParchiApp';
import { shouldShowDetailAnswerInput } from '@/lib/core/stage3-verify';

function makeQuestion(overrides: Partial<Question>): Question {
  return {
    id: 'q-test',
    type: 'missing_price',
    itemId: 'item-1',
    item: 'MCB',
    display: 'MCB kitna likhu?',
    tts: 'MCB कितना लिखूँ?',
    chips: [],
    ...overrides,
  };
}

describe('Regression tests for Bugs 3, 4, 6 & telemetry', () => {
  it('Bug 3: renders Flow fallback button on asking-screen in webspeech mode when chips are empty or autoMicBlocked', () => {
    const baseSession = createInitialSessionState({
      provider: 'webspeech',
      trade: 'electrician',
      settings: DEFAULT_APP_SETTINGS,
    });
    const card: ReceiptCardVM = {
      slipNoPlaceholder: 'BP-20261130-001',
      dateLabel: '30 Nov 2026',
      tradeLabel: 'Electrician',
      customerName: 'Gupta ji',
      placeLabel: 'Teesri manzil',
      rows: [
        {
          id: 'item-1',
          kind: 'part',
          name: 'MCB',
          qty: 1,
          amount: null,
          flags: ['missing_price'],
          isAmber: true,
        },
      ],
      total: null,
      totalDisplay: '?',
      paid: null,
      pendingAmount: null,
      pendingDueDate: null,
      pendingDueLabel: null,
      warrantyMonths: null,
      warrantyDays: null,
      warrantyEndDate: null,
      warrantyEndLabel: null,
      warrantyScope: null,
      canConfirm: false,
      hasBlockingFlags: true,
    };

    mockUseVoiceSession.mockReturnValue({
      session: {
        ...baseSession,
        status: 'asking',
        question: makeQuestion({ chips: [] }),
        card,
        slip: {
          id: 's1',
          status: 'needs_input',
          createdAt: '2026-11-30T14:30:00+05:30',
          updatedAt: '2026-11-30T14:30:00+05:30',
          trade: 'electrician',
          customer: { name: 'Gupta ji', phone: null },
          place: 'Teesri manzil',
          vehicle: null,
          items: [],
          statedTotal: null,
          total: null,
          totalDerived: false,
          paid: null,
          pending: null,
          warranty: null,
          flags: ['missing_price'],
          transcript: { raw: '', clean: '', provider: 'demo', quality: 1 },
          sync: 'local_only',
        } satisfies Slip,
      },
      settings: DEFAULT_APP_SETTINGS,
      slips: [],
      reminders: [],
      dueReminders: [],
      todayStats: { totalAmount: 0, slipCount: 0 },
      pendingSummary: { totalPending: 0, customerCount: 0 },
      syncToast: null,
      dismissSyncToast: vi.fn(),
      listeningSeconds: 0,
      activeProcessingStage: 1,
      attachFlowTextarea: () => () => undefined,
      startMicHoldOrTap: vi.fn(),
      releaseMicHold: vi.fn(),
      cancelMicHold: vi.fn(),
      toggleMicTap: vi.fn(),
      finishListening: vi.fn(),
      confirmSlip: vi.fn(),
      startFix: vi.fn(),
      cancelSession: vi.fn(),
      repeatSpoken: vi.fn(),
      selectChip: vi.fn(),
      triggerDemoCase: vi.fn(),
      switchInputMode: vi.fn(),
      cancelFlowPending: vi.fn(),
      submitFlowNow: vi.fn(),
      openWhatsAppFallback: vi.fn(),
      dismissWhatsAppFallback: vi.fn(),
      readSavedSlip: vi.fn(),
      markReminderPaid: vi.fn(),
      dismissReminder: vi.fn(),
      recordKeyboardEdit: vi.fn(),
      resetToIdle: vi.fn(),
      refreshStore: vi.fn(),
    });

    const html = renderToStaticMarkup(<BolParchiApp />);
    expect(html).toContain('asking-screen');
    expect(html).toContain('asking-flow-mode-btn');
    expect(html).toContain(STRINGS.mic.flow);
  });

  it('Bug 4: allows custom numeric input on /slip/[id] for out_of_typical_range even when chips are non-empty', () => {
    expect(
      shouldShowDetailAnswerInput(
        makeQuestion({ type: 'missing_price', chips: [] }),
      ),
    ).toBe(true);
    expect(
      shouldShowDetailAnswerInput(
        makeQuestion({ type: 'out_of_typical_range', chips: ['35,000'] }),
      ),
    ).toBe(true);
    expect(
      shouldShowDetailAnswerInput(
        makeQuestion({ type: 'magnitude_slip', chips: ['450', '4,500'] }),
      ),
    ).toBe(true);
    expect(
      shouldShowDetailAnswerInput(
        makeQuestion({
          type: 'total_conflict',
          chips: ['Jod 850 sahi', 'Total 900 sahi'],
        }),
      ),
    ).toBe(false);
  });

  it('Bug 6: SpeechBox uses a fixed-height top slot so flowPendingSubmit causes zero layout shift', () => {
    const idleHtml = renderToStaticMarkup(
      <SpeechBox
        value="Sharma ji capacitor 450"
        flowPendingSubmit={false}
        attachTextarea={() => () => undefined}
        onCancelPending={vi.fn()}
        onSubmitNow={vi.fn()}
        onSwitchToMic={vi.fn()}
      />,
    );
    const pendingHtml = renderToStaticMarkup(
      <SpeechBox
        value="Sharma ji capacitor 450"
        flowPendingSubmit={true}
        attachTextarea={() => () => undefined}
        onCancelPending={vi.fn()}
        onSubmitNow={vi.fn()}
        onSwitchToMic={vi.fn()}
      />,
    );
    // Both states share the fixed-height h-[60px] top slot so buttons below never shift
    expect(idleHtml).toContain('h-[60px]');
    expect(pendingHtml).toContain('h-[60px]');
    expect(pendingHtml).toContain(STRINGS.voice.flowSending);
    expect(pendingHtml).toContain(STRINGS.voice.flowCancel);
  });

  it('computes first-try check pass even when synchronous tap confirms directly from confirming/awaiting_reply -> sending', () => {
    // Verified via computeImpactMetrics when check_result is emitted on direct tap
    const summary = computeImpactMetrics([
      {
        type: 'capture_started',
        ts: '2026-11-30T14:30:00+05:30',
        sessionId: 'sess-tap-1',
        slipId: 'job-tap-1',
      },
      {
        type: 'check_spoken',
        ts: '2026-11-30T14:30:05+05:30',
        sessionId: 'sess-tap-1',
        slipId: 'job-tap-1',
        data: { speakId: 's01-check', isFirstTry: true },
      },
      {
        type: 'check_result',
        ts: '2026-11-30T14:30:08+05:30',
        sessionId: 'sess-tap-1',
        slipId: 'job-tap-1',
        data: { outcome: 'pass', passed: true, firstTry: true, attempt: 1 },
      },
      {
        type: 'slip_sent',
        ts: '2026-11-30T14:30:08+05:30',
        sessionId: 'sess-tap-1',
        slipId: 'job-tap-1',
        data: { total: 2150, durationMs: 8000, keyboardEdits: 0 },
      },
    ]);
    expect(summary.firstTryCheckPassPct).toBe(100);
    expect(summary.sentWithin2MinZeroKeyboardPct).toBe(100);
  });

  it('openWhatsAppUrl opens without noopener feature string and severs opener reference', () => {
    const fakePopup: { opener: unknown } = { opener: {} };
    const openSpy = vi.fn(() => fakePopup);
    vi.stubGlobal('window', { open: openSpy });
    try {
      expect(openWhatsAppUrl('https://wa.me/?text=hi')).toBe(true);
      expect(openSpy).toHaveBeenCalledWith('https://wa.me/?text=hi', '_blank');
      expect(fakePopup.opener).toBeNull();

      openSpy.mockReturnValueOnce(null as unknown as typeof fakePopup);
      expect(openWhatsAppUrl('https://wa.me/?text=blocked')).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
