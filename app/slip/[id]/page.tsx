'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { nowIST } from '@/lib/core/dates';
import { formatINR } from '@/lib/core/numbers';
import { parseIntent } from '@/lib/core/intents';
import {
  buildParchiPassUrl,
  buildUpiPaymentLink,
  buildWarrantyIcs,
  renderParchiPngBlob,
} from '@/lib/core/parchi-pass';
import { applySlipPatch } from '@/lib/core/patch';
import { shouldShowDetailAnswerInput, verifySlip } from '@/lib/core/stage3-verify';
import {
  buildReceiptCard,
  buildReminder,
  buildStage4Output,
  buildWhatsAppMessage,
} from '@/lib/core/stage4-build';
import {
  allocateNextSlipNoInDb,
  deleteDraftJobInDb,
  getAudioRecordFromDb,
  getBrowserDb,
  getJobAsSlipByIdFromDb,
  getSettingsFromDb,
  peekNextSlipNoInDb,
  saveSentJobToDb,
} from '@/lib/db/schema';
import { STRINGS } from '@/lib/i18n/strings';
import { logMetricEvent } from '@/lib/metrics/events';
import {
  DEFAULT_APP_SETTINGS,
  getBrowserLocalStore,
  type AppSettings,
  type SavedSlipRecord,
} from '@/lib/store/local-store';
import { runClientPipeline } from '@/lib/voice/client-pipeline';
import { openWhatsAppUrl } from '@/lib/voice/device';
import { transcribeAudioViaApi } from '@/lib/voice/transcribe-client';
import { createTtsController } from '@/lib/voice/tts';
import type { SttLang } from '@/lib/voice/types';
import { AmberQuestion } from '@/components/AmberQuestion';
import { AnswerChips } from '@/components/AnswerChips';
import { CalendarSvg, ShareSvg, ShieldCheckSvg } from '@/components/Icons';
import { ReceiptCard } from '@/components/ReceiptCard';
import { Toast } from '@/components/Toast';

export default function SlipDetailPage() {
  const params = useParams<{ id: string }>();
  const paramId = typeof params?.id === 'string' ? decodeURIComponent(params.id) : '';
  const slipId = (() => {
    if (typeof window !== 'undefined' && window.location.pathname.startsWith('/slip/')) {
      const segment = window.location.pathname.slice('/slip/'.length).split('/')[0] ?? '';
      const decoded = decodeURIComponent(segment);
      if (decoded && decoded !== 'shell') {
        return decoded;
      }
    }
    return paramId;
  })();

  const router = useRouter();
  const store = useMemo(() => getBrowserLocalStore(), []);
  const db = useMemo(() => getBrowserDb(), []);

  const [loaded, setLoaded] = useState(false);
  const [record, setRecord] = useState<SavedSlipRecord | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [errorToast, setErrorToast] = useState<string | null>(null);
  const [processingDraft, setProcessingDraft] = useState(false);
  const [playingAudio, setPlayingAudio] = useState(false);
  const [whatsappPopupBlocked, setWhatsappPopupBlocked] = useState(false);
  const [answerDraft, setAnswerDraft] = useState('');
  const [keyboardEdits, setKeyboardEdits] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const ttsRef = useRef<ReturnType<typeof createTtsController> | null>(null);

  useEffect(() => {
    let active = true;

    const loadSlipAndAudio = async () => {
      const localCfg = store.getSettings();
      const [dbCfg, dbRec] = await Promise.all([
        getSettingsFromDb(db, localCfg),
        slipId ? getJobAsSlipByIdFromDb(db, slipId) : Promise.resolve(null),
      ]);

      if (!active) return;
      const resolvedRec = dbRec ?? (slipId ? store.getSlipById(slipId) : null);
      setSettings(dbCfg);
      setRecord(resolvedRec);

      const audioId = resolvedRec?.audioId ?? resolvedRec?.slip.audioId;
      if (audioId) {
        const audioRec = await getAudioRecordFromDb(db, audioId);
        if (!active) return;
        if (audioRec?.blob) {
          if (objectUrlRef.current) {
            URL.revokeObjectURL(objectUrlRef.current);
          }
          const created = URL.createObjectURL(audioRec.blob);
          objectUrlRef.current = created;
          setAudioUrl(created);
        } else {
          setAudioUrl(resolvedRec?.audioDataUrl ?? null);
        }
      } else {
        setAudioUrl(resolvedRec?.audioDataUrl ?? null);
      }
      setLoaded(true);
    };

    void loadSlipAndAudio();

    return () => {
      active = false;
      audioRef.current?.pause();
      ttsRef.current?.dispose();
      ttsRef.current = null;
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
    };
  }, [db, slipId, store]);

  const card = useMemo(() => {
    if (!record) return null;
    return (
      record.built?.card ?? buildReceiptCard(record.slip, nowIST(), settings)
    );
  }, [record, settings]);

  const pendingQuestion = useMemo(() => {
    if (!record || record.slip.status === 'sent') return undefined;
    if (record.slip.status === 'needs_input' || (card && !card.canConfirm)) {
      return verifySlip({ existingSlip: record.slip, now: nowIST() }).question;
    }
    return undefined;
  }, [card, record]);

  const waPayload = useMemo(() => {
    if (!record) return null;
    if (record.built?.whatsappText && record.built?.whatsappLink) {
      return {
        whatsappText: record.built.whatsappText,
        whatsappLink: record.built.whatsappLink,
      };
    }
    return buildWhatsAppMessage(record.slip, nowIST(), settings);
  }, [record, settings]);

  const handleCopy = async () => {
    if (!waPayload) return;
    try {
      await navigator.clipboard.writeText(waPayload.whatsappText);
      setToast(STRINGS.slipDetail.copiedToast);
      setTimeout(() => setToast(null), 2000);
    } catch {
      setToast(STRINGS.spike.copyFailed);
      setTimeout(() => setToast(null), 2500);
    }
  };

  const handleShareImage = async () => {
    if (!record) return;
    const blob = await renderParchiPngBlob(record.slip, settings);
    if (!blob) return;
    const fileName = `${record.slip.slipNo ?? record.id}.png`;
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
          title: `${STRINGS.app.name} · ${record.slip.slipNo ?? ''}`,
        });
        return;
      }
    } catch {
      // fall through to PNG download
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setToast(STRINGS.pass.shareCardDownloaded);
    setTimeout(() => setToast(null), 2500);
  };

  const handleDownloadIcs = () => {
    if (!record?.slip.warranty?.endDate) return;
    const slipNo = record.slip.slipNo ?? settings.nextSlipNo;
    const ics = buildWarrantyIcs({
      slipNo,
      businessName: settings.businessName,
      customerName: record.slip.customer.name || STRINGS.spoken.defaultCustomer,
      endDate: record.slip.warranty.endDate,
      scope: record.slip.warranty.scope,
    });
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `BolParchi-${slipNo}-warranty.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const toggleAudio = () => {
    if (!audioUrl) return;
    if (playingAudio && audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      setPlayingAudio(false);
      return;
    }
    const audio = new Audio(audioUrl);
    audioRef.current = audio;
    audio.onended = () => setPlayingAudio(false);
    audio.onerror = () => setPlayingAudio(false);
    void audio.play().catch(() => setPlayingAudio(false));
    setPlayingAudio(true);
  };

  const replayPendingQuestion = () => {
    if (!pendingQuestion) return;
    if (!ttsRef.current) {
      ttsRef.current = createTtsController({ defaultRate: settings.voiceSpeed });
    }
    void ttsRef.current.speakLines(
      `detail-q-${pendingQuestion.id}`,
      { display: pendingQuestion.display, tts: pendingQuestion.tts },
      { rate: settings.voiceSpeed },
    );
  };

  const handleAnswerQuestion = async (
    chipText: string,
    source: 'chip' | 'keyboard' = 'chip',
  ) => {
    if (!record || !pendingQuestion) return;
    const now = nowIST();
    if (source === 'keyboard') {
      setKeyboardEdits((c) => c + 1);
      void logMetricEvent(db, {
        type: 'keyboard_edit',
        ts: now,
        ...(record.sessionId ? { sessionId: record.sessionId } : {}),
        slipId: record.id,
        data: { source: 'slip_detail', field: pendingQuestion.type },
      });
    }
    const intent = parseIntent(chipText, record.slip, pendingQuestion);
    if (intent.intent === 'unknown') return;
    const patched = applySlipPatch(record.slip, intent, now);
    const verified = verifySlip({ existingSlip: patched.slip, now });
    const nextStatus = verified.question ? ('needs_input' as const) : ('confirmed' as const);
    const nextSlip = {
      ...verified.slip,
      id: record.id,
      status: nextStatus,
      sync: 'synced' as const,
      updatedAt: now,
    };
    const nextBuilt = verified.question
      ? undefined
      : buildStage4Output(nextSlip, now, { settings });
    const nextReminder = nextBuilt?.reminder
      ? { ...nextBuilt.reminder, slipId: record.id }
      : undefined;
    const normalizedBuilt = nextBuilt
      ? { ...nextBuilt, ...(nextReminder ? { reminder: nextReminder } : {}) }
      : undefined;

    await db.jobs.update(record.id, {
      status: nextStatus,
      sync: 'synced',
      slip: nextSlip,
      built: normalizedBuilt,
      reminder: nextReminder,
      updatedAt: now,
    });

    void logMetricEvent(db, {
      type: 'fix_applied',
      ts: now,
      ...(record.sessionId ? { sessionId: record.sessionId } : {}),
      slipId: record.id,
      data: {
        intent: intent.intent,
        changedFields: patched.changedFields,
        source: source === 'keyboard' ? 'keyboard' : 'chip',
      },
    });

    setRecord({
      ...record,
      slip: nextSlip,
      built: normalizedBuilt,
      reminder: nextReminder,
      sync: 'synced',
      savedAt: now,
    });
    setAnswerDraft('');
  };

  const handleConfirmAndSend = async () => {
    if (
      !record ||
      record.slip.status === 'sent' ||
      record.slip.status === 'needs_input' ||
      !card?.canConfirm
    ) {
      return;
    }
    const now = nowIST();
    const hasAllocatedSlipNo = Boolean(
      record.slip.slipNo && record.slip.slipNo !== STRINGS.whatsapp.draftSlipNo,
    );
    const prePeekedSlipNo =
      settings.nextSlipNo && settings.nextSlipNo !== STRINGS.whatsapp.draftSlipNo
        ? settings.nextSlipNo
        : store.peekNextSlipNo(now);
    const slipNo = hasAllocatedSlipNo ? record.slip.slipNo! : prePeekedSlipNo;

    const lockedSlip = {
      ...record.slip,
      slipNo,
      status: 'sent' as const,
      sync: 'synced' as const,
      lockedAt: now,
      updatedAt: now,
    };
    const nextWa = buildWhatsAppMessage(lockedSlip, now, settings);
    const nextCard = buildReceiptCard(lockedSlip, now, settings);
    const nextReminder = buildReminder(lockedSlip, settings);
    const nextBuilt = {
      card: nextCard,
      spoken: record.built?.spoken ?? { display: '', tts: '' },
      whatsappText: nextWa.whatsappText,
      whatsappLink: nextWa.whatsappLink,
      ...(nextReminder ? { reminder: nextReminder } : {}),
    };

    // Open WhatsApp synchronously inside the user tap gesture before any await
    if (typeof window !== 'undefined') {
      const opened = openWhatsAppUrl(nextWa.whatsappLink);
      setWhatsappPopupBlocked(!opened);
    }

    setRecord({
      ...record,
      slip: lockedSlip,
      built: nextBuilt,
      reminder: nextReminder,
      sync: 'synced',
      savedAt: now,
    });
    setToast(STRINGS.sent.toast);
    setTimeout(() => setToast(null), 2500);

    if (!hasAllocatedSlipNo) {
      await allocateNextSlipNoInDb(db, now);
      store.allocateNextSlipNo(now);
    }

    const createdMs = Date.parse(
      record.createdAt || record.slip.createdAt || record.savedAt,
    );
    const nowMs = Date.parse(now);
    const durationMs =
      Number.isFinite(createdMs) && Number.isFinite(nowMs) && nowMs >= createdMs
        ? nowMs - createdMs
        : undefined;

    await saveSentJobToDb(db, {
      jobId: record.id,
      slip: lockedSlip,
      built: nextBuilt,
      reminder: nextReminder,
      ...(record.sessionId ? { sessionId: record.sessionId } : {}),
      durationMs,
      keyboardEdits,
      now,
    });
    store.saveSentSlip({
      slip: lockedSlip,
      built: nextBuilt,
      reminder: nextReminder,
    });
    const nextPeeked = await peekNextSlipNoInDb(db, now);
    setSettings((prev) => ({ ...prev, nextSlipNo: nextPeeked }));
  };

  const handleProcessDraft = async () => {
    if (!record || processingDraft) return;
    setProcessingDraft(true);
    setErrorToast(null);
    try {
      const now = nowIST();
      const audioId = record.audioId ?? record.slip.audioId;
      let transcript = (record.transcript || record.slip.transcript.raw || '').trim();
      const lang = (record.slip.transcript.lang as SttLang | undefined) ?? settings.preferredLang;

      if (!transcript && audioId) {
        const audioRec = await getAudioRecordFromDb(db, audioId);
        if (audioRec?.blob && audioRec.blob.size > 0) {
          const transcribed = await transcribeAudioViaApi(
            audioRec.blob,
            audioRec.mimeType,
            lang,
            { trade: record.slip.trade },
          ).catch(() => null);
          if (transcribed && transcribed.trim()) {
            transcript = transcribed.trim();
          }
        }
      }

      if (!transcript) {
        setErrorToast(STRINGS.slipDetail.noTranscriptToProcess);
        return;
      }

      const result = await runClientPipeline(
        {
          transcript,
          provider: record.slip.transcript.provider || 'draft',
          lang,
          trade: record.slip.trade,
          ...(audioId ? { audioId } : {}),
        },
        { now, settings },
      );

      if (result.exit === 'needs_repeat' || !result.slip) {
        setErrorToast(result.spoken.display);
        return;
      }

      const nextStatus = result.question ? ('needs_input' as const) : ('confirmed' as const);
      const nextSlip = {
        ...result.slip,
        id: record.id,
        status: nextStatus,
        sync: 'synced' as const,
        createdAt: record.createdAt ?? record.slip.createdAt ?? now,
        updatedAt: now,
        ...(audioId ? { audioId } : {}),
      };
      const nextBuilt = result.question
        ? undefined
        : (result.built ?? buildStage4Output(nextSlip, now, { settings }));
      const nextReminder = nextBuilt?.reminder
        ? { ...nextBuilt.reminder, slipId: record.id }
        : undefined;
      const normalizedBuilt = nextBuilt
        ? { ...nextBuilt, ...(nextReminder ? { reminder: nextReminder } : {}) }
        : undefined;

      const existingJob = await db.jobs.get(record.id);
      await db.jobs.put({
        id: record.id,
        ...(existingJob?.sessionId ?? record.sessionId
          ? { sessionId: existingJob?.sessionId ?? record.sessionId }
          : {}),
        status: nextStatus,
        sync: 'synced',
        trade: nextSlip.trade,
        transcript,
        provider: nextSlip.transcript.provider,
        lang,
        ...(audioId ? { audioId } : {}),
        ...(record.audioDataUrl ? { audioDataUrl: record.audioDataUrl } : {}),
        slip: nextSlip,
        ...(normalizedBuilt ? { built: normalizedBuilt } : {}),
        ...(nextReminder ? { reminder: nextReminder } : {}),
        createdAt: existingJob?.createdAt ?? record.createdAt ?? now,
        updatedAt: now,
      });

      const outboxItems = await db.outbox.list();
      for (const item of outboxItems) {
        if (item.jobId === record.id && item.id !== undefined) {
          await db.outbox.delete(item.id);
        }
      }

      setRecord({
        ...record,
        transcript,
        slip: nextSlip,
        built: normalizedBuilt,
        reminder: nextReminder,
        sync: 'synced',
        savedAt: now,
      });
    } catch {
      setErrorToast(STRINGS.slipDetail.processFailed);
    } finally {
      setProcessingDraft(false);
    }
  };

  const handleDeleteDraft = async () => {
    if (!record || processingDraft) return;
    await deleteDraftJobInDb(db, record.id);
    router.push('/');
  };

  const isUnparsedDraft =
    Boolean(record) &&
    record!.slip.status === 'draft' &&
    record!.slip.items.length === 0;

  return (
    <div className="flex min-h-[calc(100dvh-2rem)] flex-col gap-4">
      <header className="flex items-center justify-between gap-2 border-b-2 border-[#9AA3B5] pb-3">
        <h1 className="text-[24px] font-extrabold text-[#14329E]">
          {STRINGS.slipDetail.title}
        </h1>
        <Link
          href="/"
          className="flex min-h-[56px] items-center justify-center rounded-xl border-2 border-[#14329E] bg-white px-4 text-base font-bold text-[#14329E]"
        >
          {STRINGS.slipDetail.backHome}
        </Link>
      </header>

      {toast ? <Toast message={toast} tone="success" /> : null}
      {errorToast ? <Toast message={errorToast} tone="error" /> : null}

      {!loaded ? null : !record || !card || !waPayload ? (
        <section className="parchi-card p-4">
          <p className="text-[18px] font-bold text-[#14329E]">
            {STRINGS.slipDetail.notFound}
          </p>
        </section>
      ) : isUnparsedDraft ? (
        <>
          <section className="parchi-card flex flex-col gap-3 p-4">
            <span className="w-fit rounded-full border border-[#7A4100] bg-[#FFC53D] px-3 py-1 text-sm font-extrabold text-[#7A4100]">
              {STRINGS.home.offlineDraftBadge}
            </span>
            <p className="font-hand text-[20px] font-bold text-[#14329E]">
              {record.transcript || record.slip.transcript.raw || STRINGS.spoken.defaultCustomer}
            </p>
          </section>

          <div className="mt-auto flex flex-col gap-2.5 pt-3">
            <button
              type="button"
              data-testid="process-draft-btn"
              disabled={processingDraft}
              onClick={() => void handleProcessDraft()}
              className="flex min-h-[64px] w-full cursor-pointer items-center justify-center rounded-xl bg-[#0B7A4B] px-5 text-[20px] font-extrabold text-white shadow-sm disabled:opacity-60"
            >
              {processingDraft
                ? STRINGS.slipDetail.processingDraft
                : STRINGS.slipDetail.processDraft}
            </button>

            {audioUrl ? (
              <button
                type="button"
                data-testid="play-stored-audio-btn"
                onClick={toggleAudio}
                className="flex min-h-[56px] w-full cursor-pointer items-center justify-center rounded-xl border-2 border-[#14329E] bg-white px-5 text-base font-bold text-[#14329E]"
              >
                {playingAudio
                  ? STRINGS.slipDetail.stopAudio
                  : STRINGS.slipDetail.playAudio}
              </button>
            ) : null}

            <button
              type="button"
              data-testid="delete-draft-btn"
              disabled={processingDraft}
              onClick={() => void handleDeleteDraft()}
              className="flex min-h-[56px] w-full cursor-pointer items-center justify-center rounded-xl border-2 border-[#B3121F] bg-white px-5 text-base font-extrabold text-[#B3121F] disabled:opacity-60"
            >
              {STRINGS.slipDetail.deleteDraft}
            </button>
          </div>
        </>
      ) : (
        <>
          {pendingQuestion ? (
            <AmberQuestion
              question={pendingQuestion}
              onReplay={replayPendingQuestion}
            />
          ) : null}

          <ReceiptCard
            card={card}
            slip={record.slip}
            highlightItemId={pendingQuestion?.itemId}
            revealAllImmediately={true}
          />

          {pendingQuestion ? (
            <div className="flex flex-col gap-2">
              <AnswerChips
                chips={pendingQuestion.chips}
                onSelect={(chipText) => void handleAnswerQuestion(chipText)}
                showSkip={false}
              />
              {shouldShowDetailAnswerInput(pendingQuestion) ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (answerDraft.trim()) {
                      void handleAnswerQuestion(answerDraft.trim(), 'keyboard');
                    }
                  }}
                  className="flex gap-2"
                >
                  <input
                    type="text"
                    inputMode="numeric"
                    data-testid="detail-answer-input"
                    value={answerDraft}
                    onChange={(e) => setAnswerDraft(e.target.value)}
                    placeholder={STRINGS.ask.enterAnswerPlaceholder}
                    className="tabular-nums min-h-[56px] flex-1 rounded-xl border-2 border-[#14329E] bg-white px-3 text-base font-bold text-[#14329E]"
                  />
                  <button
                    type="submit"
                    data-testid="detail-answer-submit"
                    className="flex min-h-[56px] items-center justify-center rounded-xl bg-[#14329E] px-5 text-base font-extrabold text-white"
                  >
                    {STRINGS.ask.applyAnswerBtn}
                  </button>
                </form>
              ) : null}
            </div>
          ) : null}

          <section className="rounded-xl border-2 border-[#14329E] bg-white p-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-extrabold text-[#14329E]">
                {STRINGS.slipDetail.whatsappPreview}
              </h2>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="flex min-h-[56px] items-center justify-center rounded-xl border-2 border-[#14329E] bg-[#EEF1F7] px-4 text-sm font-bold text-[#14329E]"
              >
                {STRINGS.slipDetail.copySlip}
              </button>
            </div>
            <pre className="mt-2 whitespace-pre-wrap break-words font-[inherit] text-sm font-medium text-[#14329E]">
              {waPayload.whatsappText}
            </pre>
          </section>

          {whatsappPopupBlocked ? (
            <div
              data-testid="detail-whatsapp-popup-fallback"
              className="flex flex-col gap-2.5 rounded-xl border-2 border-[#7A4100] bg-[#FFC53D] p-3.5 text-[#7A4100]"
            >
              <p className="text-base font-extrabold">
                {STRINGS.voice.whatsappPopupBlocked}
              </p>
              <div className="flex gap-2">
                <a
                  href={waPayload.whatsappLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setWhatsappPopupBlocked(false)}
                  className="flex min-h-[56px] flex-1 items-center justify-center rounded-xl bg-[#0B7A4B] px-4 text-[18px] font-bold text-white"
                >
                  {STRINGS.voice.whatsappOpenAction}
                </a>
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="flex min-h-[56px] items-center justify-center rounded-xl border-2 border-[#7A4100] bg-white px-4 text-base font-bold text-[#7A4100]"
                >
                  {STRINGS.voice.whatsappCopyAction}
                </button>
              </div>
            </div>
          ) : null}

          <div className="mt-auto flex flex-col gap-2.5 pt-3">
            {record.slip.status === 'sent' ? (
              <a
                href={waPayload.whatsappLink}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-[64px] w-full items-center justify-center rounded-xl bg-[#0B7A4B] px-5 text-[20px] font-extrabold text-white shadow-sm"
              >
                {STRINGS.slipDetail.resendWhatsapp}
              </a>
            ) : (
              <button
                type="button"
                data-testid="confirm-send-detail-btn"
                disabled={!card.canConfirm || record.slip.status === 'needs_input'}
                onClick={() => void handleConfirmAndSend()}
                className="flex min-h-[64px] w-full items-center justify-center rounded-xl bg-[#0B7A4B] px-5 text-[20px] font-extrabold text-white shadow-sm disabled:opacity-50"
              >
                {STRINGS.slip.send}
              </button>
            )}

            {record.reminder && record.reminder.amount > 0 ? (
              <a
                href={record.reminder.nudgeWhatsappLink}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-[56px] w-full items-center justify-center rounded-xl border-2 border-[#B3121F] bg-[#FFF2A8] px-5 text-[18px] font-extrabold text-[#B3121F]"
              >
                {STRINGS.slipDetail.remindCustomer}
              </a>
            ) : null}

            {record.slip.pending?.amount && record.slip.pending.amount > 0 ? (() => {
              const upiUrl = buildUpiPaymentLink({
                upiId: settings.workerUpiId,
                payeeName: settings.businessName,
                amount: record.slip.pending.amount,
                slipNo: record.slip.slipNo ?? settings.nextSlipNo,
              });
              return upiUrl ? (
                <a
                  href={upiUrl}
                  data-testid="detail-upi-pay-link"
                  className="flex min-h-[56px] w-full items-center justify-center rounded-xl border-2 border-[#0B7A4B] bg-white px-5 text-base font-extrabold text-[#0B7A4B]"
                >
                  {STRINGS.pass.upiPayBtn.replace(
                    '{amount}',
                    formatINR(record.slip.pending.amount),
                  )}
                </a>
              ) : null;
            })() : null}

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                data-testid="detail-share-image-btn"
                onClick={() => void handleShareImage()}
                className="flex min-h-[56px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border-2 border-[#14329E] bg-white px-3 text-sm font-extrabold text-[#14329E]"
              >
                <ShareSvg className="h-5 w-5 shrink-0" />
                <span>{STRINGS.pass.shareCardBtn}</span>
              </button>
              <Link
                href={buildParchiPassUrl('', record.slip, settings)}
                data-testid="detail-digital-pass-link"
                className="flex min-h-[56px] items-center justify-center gap-1.5 rounded-xl border-2 border-[#0B7A4B] bg-[#FFF2A8] px-3 text-sm font-extrabold text-[#14329E]"
              >
                <ShieldCheckSvg className="h-5 w-5 shrink-0 text-[#0B7A4B]" />
                <span>{STRINGS.pass.digitalPassBtn}</span>
              </Link>
            </div>

            {record.slip.warranty?.endDate ? (
              <button
                type="button"
                data-testid="detail-warranty-ics-btn"
                onClick={handleDownloadIcs}
                className="flex min-h-[56px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-[#14329E] bg-white px-5 text-base font-bold text-[#14329E]"
              >
                <CalendarSvg className="h-5 w-5 shrink-0" />
                <span>{STRINGS.pass.calendarBtn}</span>
              </button>
            ) : null}

            {audioUrl ? (
              <button
                type="button"
                data-testid="play-stored-audio-btn"
                onClick={toggleAudio}
                className="flex min-h-[56px] w-full items-center justify-center rounded-xl border-2 border-[#14329E] bg-white px-5 text-base font-bold text-[#14329E]"
              >
                {playingAudio
                  ? STRINGS.slipDetail.stopAudio
                  : STRINGS.slipDetail.playAudio}
              </button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
