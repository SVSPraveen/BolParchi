'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { formatDueDayForSpeech, nowIST } from '@/lib/core/dates';
import { formatINR } from '@/lib/core/numbers';
import { STRINGS } from '@/lib/i18n/strings';
import { useVoiceSession } from '@/lib/voice/use-voice-session';
import { AmberQuestion } from '@/components/AmberQuestion';
import { AnswerChips } from '@/components/AnswerChips';
import { DemoChips } from '@/components/DemoChips';
import { DueBanner } from '@/components/DueBanner';
import { MicButton, type MicButtonVisualMode } from '@/components/MicButton';
import { OfflinePill } from '@/components/OfflinePill';
import { ReceiptCard } from '@/components/ReceiptCard';
import { SlipList } from '@/components/SlipList';
import { SpeechBox } from '@/components/SpeechBox';
import { StageRail } from '@/components/StageRail';
import { Toast } from '@/components/Toast';
import { TraceDrawer } from '@/components/TraceDrawer';
import { TranscriptHighlight } from '@/components/TranscriptHighlight';
import { Waveform } from '@/components/Waveform';

const noopSubscribe = () => () => undefined;

function readDebugQueryParam(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('debug') === '1';
}

export function BolParchiApp() {
  const {
    session,
    settings,
    slips,
    reminders,
    dueReminders,
    todayStats,
    pendingSummary,
    syncToast,
    dismissSyncToast,
    listeningSeconds,
    activeProcessingStage,
    attachFlowTextarea,
    startMicHoldOrTap,
    releaseMicHold,
    cancelMicHold,
    toggleMicTap,
    finishListening,
    confirmSlip,
    startFix,
    cancelSession,
    repeatSpoken,
    selectChip,
    triggerDemoCase,
    switchInputMode,
    cancelFlowPending,
    submitFlowNow,
    openWhatsAppFallback,
    readSavedSlip,
    markReminderPaid,
    dismissReminder,
    recordKeyboardEdit,
    resetToIdle,
  } = useVoiceSession();

  const debugMode = useSyncExternalStore(
    noopSubscribe,
    readDebugQueryParam,
    () => false,
  );
  const [traceOpen, setTraceOpen] = useState(false);
  const [demoOpen, setDemoOpen] = useState(false);
  const [dueListOpen, setDueListOpen] = useState(false);
  const [copiedMsg, setCopiedMsg] = useState<string | null>(null);
  const logoHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (logoHoldTimerRef.current) {
        clearTimeout(logoHoldTimerRef.current);
      }
    };
  }, []);

  const handleLogoPointerDown = useCallback(() => {
    if (logoHoldTimerRef.current) {
      clearTimeout(logoHoldTimerRef.current);
    }
    logoHoldTimerRef.current = setTimeout(() => {
      logoHoldTimerRef.current = null;
      setDemoOpen(true);
    }, 500);
  }, []);

  const clearLogoHold = useCallback(() => {
    if (logoHoldTimerRef.current) {
      clearTimeout(logoHoldTimerRef.current);
      logoHoldTimerRef.current = null;
    }
  }, []);

  const handleCopySlipText = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMsg(STRINGS.slipDetail.copiedToast);
      setTimeout(() => setCopiedMsg(null), 2000);
    } catch {
      setCopiedMsg(STRINGS.spike.copyFailed);
      setTimeout(() => setCopiedMsg(null), 2500);
    }
  }, []);

  const isHomePhase =
    session.status === 'idle' || session.status === 'offline_saved';
  const isListeningPhase =
    session.status === 'listening' || session.status === 'noisy_retry';
  const isProcessingPhase =
    session.status === 'processing' || session.status === 'fixing';
  const isAskingPhase = session.status === 'asking';
  const isSlipPhase =
    session.status === 'confirming' ||
    session.status === 'awaiting_reply' ||
    session.status === 'sending';
  const isSentPhase = session.status === 'sent';

  const isFlowMode =
    settings.inputMode === 'flowfield' || session.provider === 'flowfield';
  const showToolsRow = debugMode || settings.demoMode || session.offerDemoChips;

  const micVisualMode: MicButtonVisualMode = session.micActive
    ? 'listening'
    : 'idle';

  const sentReminderNote = (() => {
    if (session.lastReminder && session.lastReminder.amount > 0) {
      if (session.lastReminder.dueDate) {
        const day = formatDueDayForSpeech(session.lastReminder.dueDate, nowIST());
        return STRINGS.sent.reminderScheduled
          .replace('{day}', day)
          .replace('{amount}', formatINR(session.lastReminder.amount));
      }
      return STRINGS.sent.reminderSaved.replace(
        '{amount}',
        formatINR(session.lastReminder.amount),
      );
    }
    return STRINGS.sent.settledNote;
  })();

  return (
    <div className="flex min-h-[calc(100dvh-2rem)] flex-col gap-4">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-[#9AA3B5] pb-3">
        <div className="min-w-0">
          <button
            type="button"
            onPointerDown={handleLogoPointerDown}
            onPointerUp={clearLogoHold}
            onPointerCancel={clearLogoHold}
            onPointerLeave={clearLogoHold}
            onContextMenu={(e) => {
              e.preventDefault();
              setDemoOpen(true);
            }}
            className="flex min-h-[56px] flex-col items-start justify-center text-left"
          >
            <span className="text-[28px] font-extrabold leading-none text-[#14329E]">
              {STRINGS.app.name}
            </span>
            <span className="mt-0.5 text-sm font-bold text-[#14329E]">
              {STRINGS.home.greeting.replace('{name}', settings.workerName)}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <OfflinePill isOnline={session.isOnline} />

          {showToolsRow ? (
            <>
              <button
                type="button"
                data-testid="open-demo-btn"
                onClick={() => setDemoOpen(true)}
                className="flex min-h-[56px] items-center justify-center rounded-xl border-2 border-[#14329E] bg-[#FFF2A8] px-3 text-sm font-bold text-[#14329E]"
              >
                {STRINGS.home.demoOpen}
              </button>
              <button
                type="button"
                data-testid="open-trace-btn"
                onClick={() => setTraceOpen(true)}
                className="flex min-h-[56px] items-center justify-center rounded-xl border-2 border-[#14329E] bg-white px-3 text-sm font-bold text-[#14329E]"
              >
                {STRINGS.home.traceOpen}
              </button>
            </>
          ) : null}

          <Link
            href="/settings"
            aria-label={STRINGS.home.settingsAria}
            className="flex min-h-[56px] min-w-[56px] items-center justify-center rounded-xl border-2 border-[#14329E] bg-white text-[22px] font-bold text-[#14329E] active:bg-[#FFF2A8]"
          >
            ⚙
          </Link>
        </div>
      </header>

      {/* Active feedback toast / error */}
      {copiedMsg ? <Toast message={copiedMsg} tone="success" /> : null}
      {syncToast ? (
        <Toast message={syncToast} tone="success" onDismiss={dismissSyncToast} />
      ) : null}
      {session.toastMessage && !isSentPhase ? (
        <Toast message={session.toastMessage} tone="info" />
      ) : null}
      {session.errorMessage &&
      !isListeningPhase &&
      !session.autoMicBlocked &&
      !session.whatsappFallback?.popupBlocked ? (
        <Toast
          message={session.errorMessage}
          tone="error"
          {...(session.errorMessage === STRINGS.error.mic
            ? {
                actionHref: '/settings',
                actionLabel: STRINGS.home.settingsAria,
              }
            : {})}
        />
      ) : null}

      {/* HOME CONTENT */}
      {isHomePhase ? (
        <div className="flex flex-col gap-4">
          <section className="flex items-center justify-between gap-2 rounded-xl border-2 border-[#14329E] bg-white p-3.5 shadow-sm">
            <p className="tabular-nums text-[22px] font-extrabold text-[#14329E]">
              {STRINGS.home.todaySummary
                .replace('{total}', formatINR(todayStats.totalAmount))
                .replace('{count}', String(todayStats.slipCount))}
            </p>
            <Link
              href="/impact"
              data-testid="home-impact-link"
              className="flex min-h-[56px] shrink-0 items-center justify-center rounded-xl border-2 border-[#14329E] bg-[#FFF2A8] px-3.5 text-sm font-extrabold text-[#14329E] active:bg-[#FFC53D]"
            >
              {STRINGS.home.impactLink}
            </Link>
          </section>

          <DueBanner
            pendingTotal={pendingSummary.totalPending}
            pendingCount={pendingSummary.customerCount}
            dueReminders={dueReminders}
            allReminders={reminders}
            dueListOpen={dueListOpen}
            onOpenDueList={() => setDueListOpen(true)}
            onCloseDueList={() => setDueListOpen(false)}
            onMarkPaid={(id) => void markReminderPaid(id)}
            onDismiss={(id) => void dismissReminder(id)}
          />

          {session.offerDemoChips ? (
            <div className="flex flex-col gap-2">
              {session.noiseHint ? (
                <Toast message={session.noiseHint} tone="error" />
              ) : null}
              <DemoChips
                open={true}
                inline={true}
                onOpenTrace={() => setTraceOpen(true)}
                onSelectCase={(entry) => {
                  setDemoOpen(false);
                  triggerDemoCase(entry);
                }}
              />
            </div>
          ) : null}

          <SlipList slips={slips} onReadSlip={readSavedSlip} />
        </div>
      ) : null}

      {/* LISTENING CONTENT */}
      {isListeningPhase ? (
        <section
          data-testid="listening-screen"
          className="flex flex-1 flex-col gap-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-[24px] font-extrabold text-[#14329E]">
                {STRINGS.listening.heading}
              </h2>
              <p className="tabular-nums text-sm font-bold text-[#B3121F]">
                {STRINGS.listening.timerLabel
                  .replace('{sec}', String(listeningSeconds))
                  .replace('{max}', '30')}
              </p>
            </div>
            <button
              type="button"
              onClick={cancelSession}
              className="flex min-h-[56px] items-center justify-center rounded-xl border-2 border-[#B3121F] bg-white px-4 text-base font-extrabold text-[#B3121F]"
            >
              {STRINGS.listening.cancel}
            </button>
          </div>

          {session.status === 'noisy_retry' || session.errorMessage ? (
            <Toast
              message={session.errorMessage ?? STRINGS.spoken.s02.display}
              tone="error"
            />
          ) : null}

          <div className="min-h-[150px] rounded-xl border-2 border-[#14329E] bg-white p-4 shadow-sm">
            <TranscriptHighlight text={session.interimText} />
          </div>

          <Waveform level={session.micLevel} active={session.micActive} />

          {session.showMicZeroHint ? (
            <Toast message={STRINGS.voice.micZeroLevelHint} tone="error" />
          ) : null}
        </section>
      ) : null}

      {/* PROCESSING CONTENT */}
      {isProcessingPhase ? (
        <section
          data-testid="processing-screen"
          className="flex flex-1 flex-col justify-center gap-4"
        >
          <StageRail
            trace={session.trace}
            isFixing={session.status === 'fixing'}
            activeStage={activeProcessingStage}
            onOpenTrace={() => setTraceOpen(true)}
          />
        </section>
      ) : null}

      {/* ASKING CONTENT */}
      {isAskingPhase && session.question && session.card ? (
        <section
          data-testid="asking-screen"
          className="flex flex-1 flex-col gap-4"
        >
          <AmberQuestion question={session.question} onReplay={repeatSpoken} />

          <ReceiptCard
            card={session.card}
            slip={session.slip}
            highlightItemId={session.question.itemId}
            revealAllImmediately={true}
          />

          <AnswerChips
            chips={session.question.chips}
            onSelect={selectChip}
            onSkip={cancelSession}
            showSkip={true}
          />

          {session.autoMicBlocked ? (
            <Toast message={STRINGS.voice.autoMicBlockedHint} tone="info" />
          ) : null}
        </section>
      ) : null}

      {/* SLIP & SPOKEN CHECK CONTENT */}
      {isSlipPhase && session.card ? (
        <section
          data-testid="slip-screen"
          className="flex flex-1 flex-col gap-3"
        >
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={repeatSpoken}
              className="flex min-h-[56px] items-center gap-2 rounded-xl border-2 border-[#14329E] bg-white px-4 text-base font-bold text-[#14329E]"
            >
              <span aria-hidden="true">🔊</span>
              <span>{STRINGS.slip.replayCheck}</span>
            </button>
            <button
              type="button"
              onClick={() => setTraceOpen(true)}
              className="flex min-h-[56px] items-center rounded-xl border-2 border-[#14329E] bg-white px-4 text-base font-bold text-[#14329E]"
            >
              {STRINGS.demo.traceButton}
            </button>
          </div>

          <ReceiptCard
            card={session.card}
            slip={session.slip}
            isConfirming={session.status === 'confirming'}
          />

          {session.spoken ? (
            <div className="rounded-xl border-2 border-[#14329E] bg-white px-3.5 py-2.5 text-base font-bold text-[#14329E]">
              <span>{`${STRINGS.slip.spokenCheckLabel} `}</span>
              <span>{session.spoken.display}</span>
            </div>
          ) : null}

          {(session.lastReplyText?.trim() || session.interimText.trim()) ? (
            <p className="rounded-lg bg-[#FFF2A8] px-3 py-2 text-sm font-bold text-[#14329E]">
              {`${STRINGS.slip.youSaidPrefix}${session.interimText.trim() || session.lastReplyText}`}
            </p>
          ) : null}

          {session.autoMicBlocked ? (
            <Toast message={STRINGS.voice.autoMicBlockedHint} tone="info" />
          ) : null}

          {session.whatsappFallback?.popupBlocked ? (
            <div
              data-testid="whatsapp-popup-fallback"
              className="flex flex-col gap-2.5 rounded-xl border-2 border-[#7A4100] bg-[#FFC53D] p-3.5 text-[#7A4100]"
            >
              <p className="text-base font-extrabold">
                {STRINGS.voice.whatsappPopupBlocked}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={openWhatsAppFallback}
                  className="flex min-h-[56px] flex-1 items-center justify-center rounded-xl bg-[#0B7A4B] px-4 text-[18px] font-bold text-white"
                >
                  {STRINGS.voice.whatsappOpenAction}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleCopySlipText(session.whatsappFallback?.text ?? '')
                  }
                  className="flex min-h-[56px] items-center justify-center rounded-xl border-2 border-[#7A4100] bg-white px-4 text-base font-bold text-[#7A4100]"
                >
                  {STRINGS.voice.whatsappCopyAction}
                </button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* SENT CONTENT */}
      {isSentPhase ? (
        <section
          data-testid="sent-screen"
          className="flex flex-1 flex-col items-center justify-center gap-4 text-center"
        >
          <div className="flex h-20 w-20 items-center justify-center rounded-full bg-[#0B7A4B] text-[40px] font-extrabold text-white shadow">
            ✓
          </div>
          <h2 className="text-[28px] font-extrabold text-[#0B7A4B]">
            {STRINGS.sent.toast}
          </h2>
          <p className="text-[18px] font-bold text-[#14329E]">
            {sentReminderNote}
          </p>

          {session.card ? (
            <ReceiptCard
              card={session.card}
              slip={session.slip}
              revealAllImmediately={true}
              foldingToList={true}
            />
          ) : null}
        </section>
      ) : null}

      {/* THUMB ZONE */}
      <div className="mt-auto flex flex-col gap-3 pt-3">
        {/* Stable SpeechBox slot across Home + Listening when Flow mode is active */}
        {(isHomePhase || isListeningPhase) && isFlowMode ? (
          <SpeechBox
            value={session.interimText}
            flowPendingSubmit={session.flowPendingSubmit}
            attachTextarea={attachFlowTextarea}
            onCancelPending={cancelFlowPending}
            onSubmitNow={submitFlowNow}
            onSwitchToMic={() => switchInputMode('webspeech')}
            onKeyboardEdit={recordKeyboardEdit}
          />
        ) : null}

        {isHomePhase && !isFlowMode ? (
          <div className="flex flex-col items-center gap-2.5">
            <MicButton
              mode={micVisualMode}
              micLevel={session.micLevel}
              onPointerDown={startMicHoldOrTap}
              onPointerUp={releaseMicHold}
              onPointerCancel={cancelMicHold}
              onClick={toggleMicTap}
            />
            <p className="text-base font-extrabold text-[#14329E]">
              {STRINGS.mic.hint}
            </p>
            <button
              type="button"
              data-testid="flow-mode-btn"
              onClick={() => switchInputMode('flowfield')}
              className="flex min-h-[56px] items-center justify-center gap-2 rounded-xl border-2 border-[#14329E] bg-white px-5 text-base font-bold text-[#14329E] active:bg-[#FFF2A8]"
            >
              <span>{`${STRINGS.mic.flow} ⌨`}</span>
            </button>
          </div>
        ) : null}

        {isListeningPhase && !isFlowMode ? (
          <div className="flex flex-col items-center gap-3">
            <p className="text-sm font-bold text-[#14329E]">
              {STRINGS.listening.hintHoldOrTap}
            </p>
            <div className="flex w-full items-center justify-center gap-3">
              <MicButton
                mode={micVisualMode}
                micLevel={session.micLevel}
                onPointerDown={startMicHoldOrTap}
                onPointerUp={releaseMicHold}
                onPointerCancel={cancelMicHold}
                onClick={toggleMicTap}
              />
              <button
                type="button"
                data-testid="listening-done-btn"
                onClick={finishListening}
                className="flex min-h-[64px] flex-1 items-center justify-center rounded-xl bg-[#0B7A4B] px-5 text-[20px] font-extrabold text-white shadow-sm active:opacity-90"
              >
                {STRINGS.listening.done}
              </button>
            </div>
          </div>
        ) : null}

        {isProcessingPhase ? (
          <button
            type="button"
            onClick={cancelSession}
            className="flex min-h-[56px] w-full items-center justify-center rounded-xl border-2 border-[#B3121F] bg-white px-5 text-[18px] font-extrabold text-[#B3121F]"
          >
            {STRINGS.slip.cancel}
          </button>
        ) : null}

        {isAskingPhase ? (
          isFlowMode ? (
            <SpeechBox
              value={session.interimText}
              flowPendingSubmit={session.flowPendingSubmit}
              attachTextarea={attachFlowTextarea}
              onCancelPending={cancelFlowPending}
              onSubmitNow={submitFlowNow}
              onSwitchToMic={() => switchInputMode('webspeech')}
              onKeyboardEdit={recordKeyboardEdit}
            />
          ) : (
            <div className="flex flex-col items-center gap-2">
              <MicButton
                mode={micVisualMode}
                micLevel={session.micLevel}
                label={STRINGS.ask.speakAnswer}
                onPointerDown={startMicHoldOrTap}
                onPointerUp={releaseMicHold}
                onPointerCancel={cancelMicHold}
                onClick={toggleMicTap}
              />
              <p className="text-sm font-bold text-[#14329E]">
                {STRINGS.ask.speakAnswer}
              </p>
              {(session.question?.chips.length ?? 0) === 0 || session.autoMicBlocked ? (
                <button
                  type="button"
                  data-testid="asking-flow-mode-btn"
                  onClick={() => switchInputMode('flowfield')}
                  className="flex min-h-[56px] items-center justify-center gap-2 rounded-xl border-2 border-[#14329E] bg-white px-5 text-base font-bold text-[#14329E] active:bg-[#FFF2A8]"
                >
                  <span>{`${STRINGS.mic.flow} ⌨`}</span>
                </button>
              ) : null}
            </div>
          )
        ) : null}

        {isSlipPhase && session.card ? (
          <div className="flex flex-col gap-2.5">
            {isFlowMode && session.status === 'awaiting_reply' ? (
              <SpeechBox
                value={session.interimText}
                flowPendingSubmit={session.flowPendingSubmit}
                attachTextarea={attachFlowTextarea}
                onCancelPending={cancelFlowPending}
                onSubmitNow={submitFlowNow}
                onKeyboardEdit={recordKeyboardEdit}
              />
            ) : null}

            {session.status === 'sending' ? (
              <button
                type="button"
                data-testid="cancel-slip-btn"
                onClick={cancelSession}
                className="flex min-h-[56px] w-full items-center justify-center rounded-xl border-2 border-[#B3121F] bg-white px-4 text-[18px] font-extrabold text-[#B3121F]"
              >
                {STRINGS.slip.cancel}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="whatsapp-send-btn"
                  disabled={!session.card.canConfirm}
                  onClick={confirmSlip}
                  className="flex min-h-[64px] w-full items-center justify-center gap-2 rounded-xl bg-[#0B7A4B] px-5 text-[20px] font-extrabold text-white shadow-sm disabled:opacity-50 active:opacity-90"
                >
                  <span aria-hidden="true">🟢</span>
                  <span>{STRINGS.slip.send}</span>
                </button>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    data-testid="fix-voice-btn"
                    onClick={startFix}
                    className={`flex min-h-[56px] items-center justify-center gap-2 rounded-xl border-2 px-4 text-[18px] font-extrabold ${
                      session.micActive
                        ? 'border-[#B3121F] bg-[#B3121F] text-white'
                        : 'border-[#14329E] bg-white text-[#14329E]'
                    }`}
                  >
                    <span aria-hidden="true">🎤</span>
                    <span>{STRINGS.slip.fix}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="cancel-slip-btn"
                    onClick={cancelSession}
                    className="flex min-h-[56px] items-center justify-center rounded-xl border-2 border-[#B3121F] bg-white px-4 text-[18px] font-extrabold text-[#B3121F]"
                  >
                    {STRINGS.slip.cancel}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : null}

        {isSentPhase ? (
          <button
            type="button"
            onClick={resetToIdle}
            className="flex min-h-[56px] w-full items-center justify-center rounded-xl border-2 border-[#14329E] bg-white px-5 text-[18px] font-extrabold text-[#14329E]"
          >
            {STRINGS.sent.backHome}
          </button>
        ) : null}
      </div>

      {/* Drawers */}
      <TraceDrawer
        open={traceOpen}
        trace={session.trace}
        onClose={() => setTraceOpen(false)}
      />

      <DemoChips
        open={demoOpen}
        onClose={() => setDemoOpen(false)}
        onOpenTrace={() => {
          setDemoOpen(false);
          setTraceOpen(true);
        }}
        onSelectCase={(entry) => {
          setDemoOpen(false);
          triggerDemoCase(entry);
        }}
      />
    </div>
  );
}
