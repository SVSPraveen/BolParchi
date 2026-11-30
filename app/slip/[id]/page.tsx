'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { nowIST } from '@/lib/core/dates';
import { buildReceiptCard, buildWhatsAppMessage } from '@/lib/core/stage4-build';
import { STRINGS } from '@/lib/i18n/strings';
import { getBrowserLocalStore } from '@/lib/store/local-store';
import { ReceiptCard } from '@/components/ReceiptCard';
import { Toast } from '@/components/Toast';

const noopSubscribe = () => () => undefined;

export default function SlipDetailPage() {
  const params = useParams<{ id: string }>();
  const slipId = typeof params?.id === 'string' ? decodeURIComponent(params.id) : '';
  const store = useMemo(() => getBrowserLocalStore(), []);

  const loaded = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
  const record = loaded ? store.getSlipById(slipId) : null;

  const [toast, setToast] = useState<string | null>(null);
  const [playingAudio, setPlayingAudio] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
    };
  }, []);

  const settings = store.getSettings();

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
    if (!record?.audioDataUrl) return;
    if (playingAudio && audioRef.current) {
      audioRef.current.pause();
      setPlayingAudio(false);
      return;
    }
    const audio = new Audio(record.audioDataUrl);
    audioRef.current = audio;
    audio.onended = () => setPlayingAudio(false);
    audio.onerror = () => setPlayingAudio(false);
    void audio.play();
    setPlayingAudio(true);
  };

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
            <a
              href={waPayload.whatsappLink}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-[64px] w-full items-center justify-center rounded-xl bg-[#0B7A4B] px-5 text-[20px] font-extrabold text-white shadow-sm"
            >
              {STRINGS.slipDetail.resendWhatsapp}
            </a>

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

            {record.audioDataUrl ? (
              <button
                type="button"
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
