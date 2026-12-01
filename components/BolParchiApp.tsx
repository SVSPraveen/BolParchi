'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { formatDueDayForSpeech, nowIST } from '@/lib/core/dates';
import { formatINR } from '@/lib/core/numbers';
import {
  buildParchiPassUrl,
  renderParchiPngBlob,
} from '@/lib/core/parchi-pass';
import { STRINGS } from '@/lib/i18n/strings';
import { SUPPORTED_STT_LANGS } from '@/lib/store/local-store';
import { useVoiceSession } from '@/lib/voice/use-voice-session';
import { AmberQuestion } from '@/components/AmberQuestion';
import { AnswerChips } from '@/components/AnswerChips';
import { DemoChips } from '@/components/DemoChips';
import { DueBanner } from '@/components/DueBanner';
import {
  CheckSvg,
  ChevronRightSvg,
  KeyboardSvg,
  MicSvg,
  SendSvg,
  SettingsSvg,
  ShareSvg,
  ShieldCheckSvg,
  SparkMicSvg,
  VolumeSvg,
} from '@/components/Icons';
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
    activeJobId,
    settings,
    slips,
    reminders,
    dueReminders,
    todayStats,
    pendingSummary,
    khataMatch,
    autoTradeNotice,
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
    speakDailyBriefing,
    selectChip,
    triggerDemoCase,
    switchInputMode,
    switchLang,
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

  const handleShareSlipImage = useCallback(async () => {
    if (!session.slip) return;
    const blob = await renderParchiPngBlob(session.slip, settings);
    if (!blob) return;
    const fileName = `${session.slip.slipNo ?? 'BolParchi'}.png`;
    try {
      const file = new File([blob], fileName, { type: 'image/png' });
      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        typeof navigator.canShare === 'function' &&
        navigator.canShare({ files: [file] })
      ) {
        await navigator.share({
          files: [file],
          title: `${STRINGS.app.name} · ${session.slip.slipNo ?? ''}`,
        });
        return;
      }
    } catch {
      // Fall back cleanly to PNG download if share sheet cancelled or unavailable
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setCopiedMsg(STRINGS.pass.shareCardDownloaded);
    setTimeout(() => setCopiedMsg(null), 2500);
  }, [session.slip, settings]);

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

  const autoTradeBadge = autoTradeNotice ? (
    <p
      data-testid="auto-trade-notice"
      className="w-fit rounded-full border border-[#14329E] bg-[#FFF2A8] px-3 py-1 text-sm font-extrabold text-[#14329E]"
    >
      {autoTradeNotice}
    </p>
  ) : null;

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
            className="flex min-h-[56px] min-w-[56px] cursor-pointer items-center justify-center rounded-xl border-2 border-[#14329E] bg-white text-[#14329E] transition-colors hover:bg-[#FFF2A8] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#14329E]/25 active:bg-[#FFF2A8]"
          >
            <SettingsSvg className="h-6 w-6" />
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
        <div className="flex flex-col gap-3.5">
          <section className="flex flex-col gap-2.5 rounded-xl border-2 border-[#14329E] bg-white p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <p className="tabular-nums text-[21px] font-extrabold text-[#14329E]">
                {STRINGS.home.todaySummary
                  .replace('{total}', formatINR(todayStats.totalAmount))
                  .replace('{count}', String(todayStats.slipCount))}
              </p>
              <Link
                href="/impact"
                data-testid="home-impact-link"
                className="flex min-h-[56px] shrink-0 cursor-pointer items-center justify-center gap-1 rounded-xl border-2 border-[#14329E] bg-[#FFF2A8] px-3.5 text-sm font-extrabold text-[#14329E] transition-colors hover:bg-[#FFC53D] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#14329E]/25"
              >
                <span>{STRINGS.home.impactLink.replace(' ▸', '')}</span>
                <ChevronRightSvg className="h-4 w-4" />
              </Link>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E4E7EB] pt-2">
              <button
                type="button"
                data-testid="home-briefing-btn"
                aria-label={STRINGS.home.briefingAria}
                onClick={speakDailyBriefing}
                className="inline-flex min-h-[48px] cursor-pointer items-center gap-1.5 rounded-lg border border-[#14329E] bg-[#EEF1F7] px-3 text-sm font-bold text-[#14329E] transition-colors hover:bg-[#FFF2A8]"
              >
                <VolumeSvg className="h-4 w-4 shrink-0" />
                <span>{STRINGS.home.briefingBtn}</span>
              </button>
              <span className="text-sm font-extrabold uppercase tracking-wide text-[#475569]">
                {`${STRINGS.home.langLabel}: ${STRINGS.languages[settings.preferredLang].short}`}
              </span>
            </div>
            <div
              role="group"
              aria-label={STRINGS.settings.preferredLang}
              className="grid grid-cols-5 gap-1.5"
            >
              {SUPPORTED_STT_LANGS.map((code) => {
                const active = settings.preferredLang === code;
                const info = STRINGS.languages[code];
                return (
                  <button
                    key={code}
                    type="button"
                    data-testid={`lang-pill-${code}`}
                    onClick={() => switchLang(code)}
                    title={info.name}
                    className={`min-h-[48px] w-full cursor-pointer rounded-lg border px-1.5 text-sm font-extrabold transition-colors ${
                      active
                        ? 'border-[#14329E] bg-[#14329E] text-white'
                        : 'border-[#9AA3B5] bg-[#EEF1F7] text-[#14329E] hover:bg-[#FFF2A8]'
                    }`}
                  >
                    {info.short}
                  </button>
                );
              })}
            </div>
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

          <SlipList
            slips={slips}
            activeJobId={
              session.status !== 'idle' &&
              session.status !== 'sent' &&
              session.status !== 'offline_saved'
                ? activeJobId
                : null
            }
            onReadSlip={readSavedSlip}
          />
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
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[24px] font-extrabold text-[#14329E]">
                  {STRINGS.listening.heading}
                </h2>
                <span className="rounded-full border border-[#14329E] bg-[#FFF2A8] px-2.5 py-0.5 text-sm font-extrabold text-[#14329E]">
                  {session.provider === 'recorded'
                    ? `${STRINGS.mic.whisperHd} · ${STRINGS.languages[session.lang].short}`
                    : `${STRINGS.mic.webspeechLabel} · ${STRINGS.languages[session.lang].short}`}
                </span>
              </div>
              <p className="tabular-nums text-sm font-bold text-[#B3121F]">
                {STRINGS.listening.timerLabel
                  .replace('{sec}', String(listeningSeconds))
                  .replace('{max}', '30')}
              </p>
            </div>
            <button
              type="button"
              onClick={cancelSession}
              className="flex min-h-[56px] cursor-pointer items-center justify-center rounded-xl border-2 border-[#B3121F] bg-white px-4 text-base font-extrabold text-[#B3121F]"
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
          className="flex flex-1 flex-col gap-3"
        >
          <AmberQuestion question={session.question} onReplay={repeatSpoken} />

          {autoTradeBadge}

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

          {session.interimText.trim() ? (
            <div className="rounded-xl border-2 border-[#14329E] bg-white px-3.5 py-2 shadow-xs">
              <TranscriptHighlight text={session.interimText} />
            </div>
          ) : null}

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
              className="flex min-h-[56px] cursor-pointer items-center gap-2 rounded-xl border-2 border-[#14329E] bg-white px-4 text-base font-bold text-[#14329E] transition-colors hover:bg-[#FFF2A8]"
            >
              <VolumeSvg className="h-5 w-5 shrink-0" />
              <span>{STRINGS.slip.replayCheck}</span>
            </button>
            <button
              type="button"
              onClick={() => setTraceOpen(true)}
              className="flex min-h-[56px] cursor-pointer items-center rounded-xl border-2 border-[#14329E] bg-white px-4 text-base font-bold text-[#14329E] transition-colors hover:bg-[#FFF2A8]"
            >
              {STRINGS.demo.traceButton}
            </button>
          </div>

          {autoTradeBadge}

          <ReceiptCard
            card={session.card}
            slip={session.slip}
            isConfirming={session.status === 'confirming'}
          />

          {khataMatch ? (
            <div
              data-testid="khata-memory-card"
              className="flex flex-col gap-1.5 rounded-xl border-2 border-[#14329E] bg-white px-3.5 py-2.5 shadow-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-extrabold uppercase tracking-wide text-[#14329E]">
                  {`${STRINGS.khata.title} · ${STRINGS.khata.visitsLabel.replace('{count}', String(khataMatch.visitCount))}`}
                </span>
                {khataMatch.lastVisitLabel ? (
                  <span className="text-sm font-bold text-[#475569]">
                    {STRINGS.khata.lastVisitLabel.replace('{date}', khataMatch.lastVisitLabel)}
                  </span>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-[#14329E]">
                {khataMatch.priorPendingAmount > 0 ? (
                  <span className="rounded-full border border-[#B3121F] bg-[#FFF2A8] px-2.5 py-0.5 font-extrabold text-[#B3121F]">
                    {STRINGS.khata.priorPendingLabel.replace(
                      '{amount}',
                      formatINR(khataMatch.priorPendingAmount),
                    )}
                  </span>
                ) : null}
                {khataMatch.savedPhone ? (
                  <span>
                    {STRINGS.khata.savedPhoneLabel.replace('{phone}', khataMatch.savedPhone)}
                  </span>
                ) : null}
                {khataMatch.activeWarrantyLabel ? (
                  <span className="text-[#0B7A4B]">
                    {STRINGS.khata.activeWarrantyLabel.replace(
                      '{date}',
                      khataMatch.activeWarrantyLabel,
                    )}
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}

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
          className="flex flex-1 flex-col items-center justify-center gap-3 text-center"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-[#0B7A4B] text-white shadow">
            <CheckSvg className="h-9 w-9" />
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

          {session.slip ? (
            <div className="grid w-full grid-cols-2 gap-2.5">
              <button
                type="button"
                data-testid="sent-share-image-btn"
                onClick={() => void handleShareSlipImage()}
                className="flex min-h-[56px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border-2 border-[#14329E] bg-white px-3 text-sm font-extrabold text-[#14329E]"
              >
                <ShareSvg className="h-5 w-5 shrink-0" />
                <span>{STRINGS.pass.shareCardBtn}</span>
              </button>
              <Link
                href={buildParchiPassUrl('', session.slip, settings)}
                data-testid="sent-digital-pass-link"
                className="flex min-h-[56px] items-center justify-center gap-1.5 rounded-xl border-2 border-[#0B7A4B] bg-[#FFF2A8] px-3 text-sm font-extrabold text-[#14329E]"
              >
                <ShieldCheckSvg className="h-5 w-5 shrink-0 text-[#0B7A4B]" />
                <span>{STRINGS.pass.digitalPassBtn}</span>
              </Link>
            </div>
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
              {settings.inputMode === 'recorded'
                ? `${STRINGS.mic.hint} · ${STRINGS.mic.whisperHd}`
                : STRINGS.mic.hint}
            </p>
            <p className="text-sm font-bold text-[#475569]">
              {STRINGS.mic.tapHint}
            </p>
            <div className="grid w-full grid-cols-3 gap-2">
              <button
                type="button"
                data-testid="webspeech-mode-btn"
                onClick={() => switchInputMode('webspeech')}
                className={`flex min-h-[56px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border-2 px-2 text-sm font-extrabold transition-colors ${
                  settings.inputMode === 'webspeech'
                    ? 'border-[#14329E] bg-[#14329E] text-white'
                    : 'border-[#9AA3B5] bg-white text-[#14329E]'
                }`}
              >
                <MicSvg className="h-4 w-4 shrink-0" />
                <span>{STRINGS.mic.webspeechLabel}</span>
              </button>
              <button
                type="button"
                data-testid="whisper-mode-btn"
                onClick={() => switchInputMode('recorded')}
                className={`flex min-h-[56px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border-2 px-2 text-sm font-extrabold transition-colors ${
                  settings.inputMode === 'recorded'
                    ? 'border-[#14329E] bg-[#14329E] text-white'
                    : 'border-[#9AA3B5] bg-white text-[#14329E]'
                }`}
              >
                <SparkMicSvg className="h-4 w-4 shrink-0" />
                <span>{STRINGS.mic.whisperHd}</span>
              </button>
              <button
                type="button"
                data-testid="flow-mode-btn"
                onClick={() => switchInputMode('flowfield')}
                className="flex min-h-[56px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border-2 border-[#14329E] bg-white px-2 text-sm font-extrabold text-[#14329E] transition-colors hover:bg-[#FFF2A8] active:bg-[#FFF2A8]"
              >
                <KeyboardSvg className="h-4 w-4 shrink-0" />
                <span>{STRINGS.mic.flow}</span>
              </button>
            </div>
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
                className="flex min-h-[64px] flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#0B7A4B] px-5 text-[20px] font-extrabold text-white shadow-sm active:opacity-90"
              >
                <CheckSvg className="h-6 w-6 shrink-0" />
                <span>{STRINGS.listening.done}</span>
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
            <div className="flex flex-col items-center gap-1.5">
              <div className="flex w-full items-center justify-center gap-3">
                <MicButton
                  mode={micVisualMode}
                  micLevel={session.micLevel}
                  label={STRINGS.ask.speakAnswer}
                  size="compact"
                  onPointerDown={startMicHoldOrTap}
                  onPointerUp={releaseMicHold}
                  onPointerCancel={cancelMicHold}
                  onClick={toggleMicTap}
                />
                {(session.question?.chips.length ?? 0) === 0 || session.autoMicBlocked ? (
                  <button
                    type="button"
                    data-testid="asking-flow-mode-btn"
                    onClick={() => switchInputMode('flowfield')}
                    className="flex min-h-[56px] cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-[#14329E] bg-white px-4 text-base font-bold text-[#14329E] active:bg-[#FFF2A8]"
                  >
                    <KeyboardSvg className="h-5 w-5 shrink-0" />
                    <span>{STRINGS.mic.flow}</span>
                  </button>
                ) : null}
              </div>
              <p className="text-sm font-bold text-[#14329E]">
                {STRINGS.ask.speakAnswer}
              </p>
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
                  className="flex min-h-[64px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#0B7A4B] px-5 text-[20px] font-extrabold text-white shadow-sm transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#0B7A4B]/30 disabled:cursor-not-allowed disabled:opacity-50 active:opacity-90"
                >
                  <SendSvg className="h-6 w-6 shrink-0" />
                  <span>{STRINGS.slip.send}</span>
                </button>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    data-testid="fix-voice-btn"
                    onClick={startFix}
                    className={`flex min-h-[56px] cursor-pointer items-center justify-center gap-2 rounded-xl border-2 px-4 text-[18px] font-extrabold transition-colors ${
                      session.micActive
                        ? 'border-[#B3121F] bg-[#B3121F] text-white'
                        : 'border-[#14329E] bg-white text-[#14329E] hover:bg-[#FFF2A8]'
                    }`}
                  >
                    <MicSvg className="h-5 w-5 shrink-0" />
                    <span>{STRINGS.slip.fix}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="cancel-slip-btn"
                    onClick={cancelSession}
                    className="flex min-h-[56px] cursor-pointer items-center justify-center rounded-xl border-2 border-[#B3121F] bg-white px-4 text-[18px] font-extrabold text-[#B3121F] transition-colors hover:bg-[#FFF2A8]"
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
