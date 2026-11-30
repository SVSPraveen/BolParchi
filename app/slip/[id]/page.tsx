'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { nowIST } from '@/lib/core/dates';
import {
  buildReceiptCard,
  buildReminder,
  buildWhatsAppMessage,
} from '@/lib/core/stage4-build';
import {
  allocateNextSlipNoInDb,
  getAudioRecordFromDb,
  getBrowserDb,
  getJobAsSlipByIdFromDb,
  getSettingsFromDb,
  saveSentJobToDb,
} from '@/lib/db/schema';
import { STRINGS } from '@/lib/i18n/strings';
import {
  DEFAULT_APP_SETTINGS,
  getBrowserLocalStore,
  type AppSettings,
  type SavedSlipRecord,
} from '@/lib/store/local-store';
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

  const store = useMemo(() => getBrowserLocalStore(), []);
  const db = useMemo(() => getBrowserDb(), []);

  const [loaded, setLoaded] = useState(false);
  const [record, setRecord] = useState<SavedSlipRecord | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [playingAudio, setPlayingAudio] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);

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

  const handleConfirmAndSend = async () => {
    if (!record || record.slip.status === 'sent') return;
    const now = nowIST();
    const slipNo = record.slip.slipNo || (await allocateNextSlipNoInDb(db, now));
    store.allocateNextSlipNo(now);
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
    const nextReminder = record.reminder ?? buildReminder(lockedSlip, settings);
    const nextBuilt = {
      card: nextCard,
      spoken: record.built?.spoken ?? { display: '', tts: '' },
      whatsappText: nextWa.whatsappText,
      whatsappLink: nextWa.whatsappLink,
      ...(nextReminder ? { reminder: nextReminder } : {}),
    };

    await saveSentJobToDb(db, {
      jobId: record.id,
      slip: lockedSlip,
      built: nextBuilt,
      reminder: nextReminder,
      now,
    });
    store.saveSentSlip({
      slip: lockedSlip,
      built: nextBuilt,
      reminder: nextReminder,
    });

    setRecord({
      ...record,
      slip: lockedSlip,
      built: nextBuilt,
      reminder: nextReminder,
      sync: 'synced',
      savedAt: now,
    });
    if (typeof window !== 'undefined') {
      window.open(nextWa.whatsappLink, '_blank', 'noopener,noreferrer');
    }
    setToast(STRINGS.sent.toast);
    setTimeout(() => setToast(null), 2500);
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

          {audioUrl ? (
            <div className="mt-auto flex flex-col gap-2.5 pt-3">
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
            </div>
          ) : null}
        </>
      ) : (
        <>
          <ReceiptCard
            card={card}
            slip={record.slip}
            revealAllImmediately={true}
          />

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
                onClick={() => void handleConfirmAndSend()}
                className="flex min-h-[64px] w-full items-center justify-center rounded-xl bg-[#0B7A4B] px-5 text-[20px] font-extrabold text-white shadow-sm"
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
