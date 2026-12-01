'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { formatINR } from '@/lib/core/numbers';
import type { ReceiptCardVM, Slip } from '@/lib/core/types';
import { STRINGS } from '@/lib/i18n/strings';
import { ShieldCheckSvg } from '@/components/Icons';
import { ReceiptRow } from '@/components/ReceiptRow';

export interface ReceiptCardProps {
  card: ReceiptCardVM;
  slip?: Slip;
  isConfirming?: boolean;
  highlightItemId?: string;
  revealAllImmediately?: boolean;
  foldingToList?: boolean;
}

function formatWarrantyDuration(
  months: number | null,
  days: number | null,
): string | null {
  if (months && months > 0) {
    return months === 1
      ? STRINGS.whatsapp.monthSingular
      : STRINGS.whatsapp.monthPlural.replace('{m}', String(months));
  }
  if (days && days > 0) {
    return days === 1
      ? STRINGS.whatsapp.daySingular
      : STRINGS.whatsapp.dayPlural.replace('{d}', String(days));
  }
  return null;
}

function subscribeReducedMotion(cb: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => undefined;
  }
  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}

function getReducedMotionSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function ReceiptCard({
  card,
  slip,
  isConfirming = false,
  highlightItemId,
  revealAllImmediately = false,
  foldingToList = false,
}: ReceiptCardProps) {
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    () => false,
  );
  const totalSteps = card.rows.length + 1;
  const revealKey = `${card.slipNoPlaceholder}:${card.rows.length}:${isConfirming ? 'c' : 's'}`;
  const [revealProgress, setRevealProgress] = useState<{
    key: string;
    count: number;
  }>({ key: revealKey, count: 1 });

  useEffect(() => {
    if (revealAllImmediately || reducedMotion || !isConfirming) {
      return;
    }

    let step = 1;
    const initTimer = setTimeout(() => {
      setRevealProgress({ key: revealKey, count: 1 });
    }, 0);
    const interval = setInterval(() => {
      step += 1;
      setRevealProgress({ key: revealKey, count: step });
      if (step >= totalSteps) {
        clearInterval(interval);
      }
    }, 300);

    return () => {
      clearTimeout(initTimer);
      clearInterval(interval);
    };
  }, [isConfirming, revealAllImmediately, reducedMotion, totalSteps, revealKey]);

  const shouldAnimateWriteIn = isConfirming && !revealAllImmediately && !reducedMotion;

  const effectiveRevealedCount = !shouldAnimateWriteIn
    ? totalSteps
    : revealProgress.key === revealKey
      ? revealProgress.count
      : 1;

  const warrantyDuration = formatWarrantyDuration(
    card.warrantyMonths,
    card.warrantyDays,
  );

  const isLocked = slip?.status === 'confirmed' || slip?.status === 'sent';

  return (
    <article
      data-testid="receipt-card"
      className={`parchi-card w-full p-4 text-[#14329E] ${
        foldingToList ? 'parchi-fold-sent' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="tabular-nums text-base font-extrabold text-[#B3121F]">
            {`${STRINGS.slip.serialPrefix}${card.slipNoPlaceholder}`}
          </p>
          <p className="text-sm font-bold text-[#14329E]">{card.tradeLabel}</p>
        </div>
        <div className="text-right">
          <p className="tabular-nums text-sm font-bold text-[#14329E]">
            {card.dateLabel}
          </p>
          <span className="inline-block border border-[#14329E] px-2 py-0.5 text-sm font-bold text-[#14329E]">
            {isLocked ? STRINGS.slip.lockedBadge : STRINGS.slip.draftBadge}
          </span>
        </div>
      </div>

      <div className="mt-3">
        <h2 className="font-hand text-[26px] font-bold leading-tight text-[#14329E]">
          {card.customerName}
        </h2>
        {card.placeLabel ? (
          <p className="text-base font-bold text-[#14329E]">{card.placeLabel}</p>
        ) : null}
      </div>

      <div className="parchi-divider my-3" />

      <div className="flex flex-col gap-1.5">
        {card.rows.map((row, index) => {
          const revealed = index < effectiveRevealedCount;
          const isPulsing =
            shouldAnimateWriteIn &&
            index === effectiveRevealedCount - 1 &&
            effectiveRevealedCount <= card.rows.length;

          return (
            <ReceiptRow
              key={row.id}
              row={row}
              index={index}
              revealed={revealed}
              animateReveal={shouldAnimateWriteIn}
              isPulsing={isPulsing}
              enlarged={highlightItemId === row.id}
            />
          );
        })}
      </div>

      <div className="parchi-divider my-3" />

      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[20px] font-extrabold text-[#14329E]">
          {STRINGS.slip.totalLabel}
        </span>
        <div className="relative inline-block">
          <span
            data-testid="receipt-total"
            className="font-hand tabular-nums text-[40px] font-bold leading-none text-[#14329E]"
          >
            {card.totalDisplay}
          </span>
          {effectiveRevealedCount >= totalSteps ? (
            <span
              aria-hidden="true"
              className={`${
                shouldAnimateWriteIn ? 'parchi-total-underline ' : ''
              }mt-1 block h-[4px] w-full bg-[#B3121F]`}
            />
          ) : null}
        </div>
      </div>

      {card.pendingAmount !== null ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-base font-bold">
          {card.pendingAmount === 0 ? (
            <span className="text-[#0B7A4B]">
              {STRINGS.slip.paidFullLabel.replace(
                '{amount}',
                formatINR(card.total ?? card.paid ?? 0),
              )}
            </span>
          ) : (
            <>
              <span className="tabular-nums text-[#14329E]">
                {STRINGS.slip.paidLabel.replace(
                  '{amount}',
                  formatINR(card.paid ?? 0),
                )}
              </span>
              <span className="tabular-nums border-2 border-[#B3121F] px-2 py-0.5 font-extrabold text-[#B3121F]">
                {`${STRINGS.slip.pendingLabel.replace(
                  '{amount}',
                  formatINR(card.pendingAmount),
                )}${card.pendingDueLabel ? ` · ${card.pendingDueLabel}` : ''}`}
              </span>
            </>
          )}
        </div>
      ) : null}

      {warrantyDuration ? (
        <div className="mt-3 flex items-start gap-2 border-t border-dashed border-[#9AA3B5] pt-2.5 text-base font-bold text-[#14329E]">
          <ShieldCheckSvg className="mt-0.5 h-5 w-5 shrink-0 text-[#14329E]" />
          <div>
            <span>
              {`${STRINGS.slip.warrantyLabel} ${warrantyDuration}${
                card.warrantyScope ? ` · ${card.warrantyScope}` : ''
              }`}
            </span>
            {card.warrantyEndLabel ? (
              <p className="tabular-nums text-sm font-bold text-[#14329E]">
                {STRINGS.slip.warrantyTill.replace('{endDate}', card.warrantyEndLabel)}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </article>
  );
}
