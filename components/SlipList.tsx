'use client';

import Link from 'next/link';
import { formatDueDayForSpeech, nowIST } from '@/lib/core/dates';
import { formatINR } from '@/lib/core/numbers';
import { STRINGS } from '@/lib/i18n/strings';
import type { SavedSlipRecord } from '@/lib/store/local-store';
import { VolumeSvg } from '@/components/Icons';

export interface SlipListProps {
  slips: SavedSlipRecord[];
  onReadSlip: (record: SavedSlipRecord) => void;
  now?: string;
  activeJobId?: string | null;
}

export function SlipList({ slips, onReadSlip, now, activeJobId }: SlipListProps) {
  const refNow = now ?? nowIST();
  const visibleSlips = slips.filter((rec) => {
    const isUnparsedDraft =
      rec.slip.status === 'draft' && rec.slip.items.length === 0;
    const isQueued = rec.sync === 'queued' || rec.slip.sync === 'queued';
    if (activeJobId && rec.id === activeJobId && isUnparsedDraft && !isQueued) {
      return false;
    }
    return true;
  });

  if (visibleSlips.length === 0) {
    return (
      <section className="parchi-card p-4">
        <p className="text-[18px] font-extrabold text-[#14329E]">
          {STRINGS.empty.home}
        </p>
        <div className="parchi-divider my-3" />
        <p className="text-sm font-bold text-[#B3121F]">
          {STRINGS.home.emptySampleTry}
        </p>
        <p className="font-hand mt-1 text-[18px] leading-snug text-[#14329E]">
          {STRINGS.home.heroSampleTranscript}
        </p>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="text-sm font-bold text-[#14329E]">
        {STRINGS.home.recentHeading}
      </h2>

      <ul className="flex flex-col gap-2.5">
        {visibleSlips.map((rec) => {
          const isUnparsedDraft =
            rec.slip.status === 'draft' && rec.slip.items.length === 0;
          const isQueued = rec.sync === 'queued' || rec.slip.sync === 'queued';
          const isOfflineDraft =
            isQueued || (isUnparsedDraft && Boolean(rec.audioId || rec.slip.audioId));
          const isNeedsInput = rec.slip.status === 'needs_input';
          const isSyncedReady =
            rec.sync === 'synced' && rec.slip.status === 'confirmed';

          const customer = rec.slip.customer.name || STRINGS.spoken.defaultCustomer;
          const placeParts = [rec.slip.place, rec.slip.vehicle].filter(Boolean);
          const subtitle = isUnparsedDraft
            ? (rec.transcript || rec.slip.transcript.raw || customer)
            : placeParts.length > 0
              ? `${customer} · ${placeParts.join(' · ')}`
              : customer;
          const pendingAmt = rec.slip.pending?.amount ?? null;
          const dueLabel = rec.slip.pending?.dueDate
            ? formatDueDayForSpeech(rec.slip.pending.dueDate, refNow)
            : '';

          return (
            <li
              key={rec.id}
              data-testid={`slip-list-item-${rec.id}`}
              className="parchi-card flex min-h-[72px] items-stretch justify-between gap-2 pl-3 pr-1 py-1"
            >
              <Link
                href={`/slip/${encodeURIComponent(rec.id)}`}
                aria-label={STRINGS.home.openSlipAria.replace('{name}', customer)}
                className="flex min-h-[56px] min-w-0 flex-1 flex-col justify-center py-1.5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-hand truncate text-[20px] font-bold leading-tight text-[#14329E]">
                    {subtitle}
                  </p>
                  {isOfflineDraft ? (
                    <span className="rounded-full border border-[#7A4100] bg-[#FFC53D] px-2.5 py-0.5 text-sm font-extrabold text-[#7A4100]">
                      {STRINGS.home.offlineDraftBadge}
                    </span>
                  ) : isUnparsedDraft ? (
                    <span className="rounded-full border border-[#7A4100] bg-[#FFC53D] px-2.5 py-0.5 text-sm font-extrabold text-[#7A4100]">
                      {STRINGS.slip.draftBadge}
                    </span>
                  ) : isNeedsInput ? (
                    <span className="rounded-full border border-[#7A4100] bg-[#FFC53D] px-2.5 py-0.5 text-sm font-extrabold text-[#7A4100]">
                      {STRINGS.slip.amberHint}
                    </span>
                  ) : isSyncedReady ? (
                    <span className="rounded-full bg-[#0B7A4B] px-2.5 py-0.5 text-sm font-extrabold text-white">
                      {STRINGS.home.slipReadyBadge}
                    </span>
                  ) : null}
                </div>

                <div className="mt-0.5 flex flex-wrap items-baseline gap-2.5">
                  <span className="font-hand tabular-nums text-[22px] font-bold leading-none text-[#14329E]">
                    {rec.slip.total !== null
                      ? `₹${formatINR(rec.slip.total)}`
                      : STRINGS.slip.unknownAmount}
                  </span>
                  {pendingAmt !== null && pendingAmt > 0 ? (
                    <span className="tabular-nums text-sm font-extrabold text-[#B3121F]">
                      {`${STRINGS.slip.pendingLabel.replace(
                        '{amount}',
                        formatINR(pendingAmt),
                      )}${dueLabel ? ` · ${dueLabel}` : ''}`}
                    </span>
                  ) : pendingAmt === 0 ? (
                    <span className="text-sm font-bold text-[#0B7A4B]">
                      {STRINGS.slip.paidFullLabel.replace(
                        '{amount}',
                        formatINR(rec.slip.total ?? 0),
                      )}
                    </span>
                  ) : null}
                  {rec.audioId || rec.slip.audioId ? (
                    <span className="text-sm font-bold text-[#14329E]">
                      {STRINGS.home.audioSavedBadge}
                    </span>
                  ) : null}
                </div>
              </Link>

              {!isUnparsedDraft ? (
                <button
                  type="button"
                  onClick={() => onReadSlip(rec)}
                  aria-label={STRINGS.home.readSlipAria.replace('{name}', customer)}
                  className="flex min-h-[56px] min-w-[56px] shrink-0 cursor-pointer items-center justify-center rounded-xl text-[#14329E] transition-colors hover:bg-[#14329E]/10 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#14329E]/25 active:opacity-70"
                >
                  <VolumeSvg className="h-6 w-6" />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
