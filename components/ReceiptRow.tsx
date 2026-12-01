'use client';

import { formatINR } from '@/lib/core/numbers';
import type { ReceiptCardRow } from '@/lib/core/types';
import { STRINGS } from '@/lib/i18n/strings';
import { AlertSvg } from '@/components/Icons';

export interface ReceiptRowProps {
  row: ReceiptCardRow;
  index: number;
  revealed: boolean;
  animateReveal?: boolean;
  isPulsing?: boolean;
  isEditing?: boolean;
  enlarged?: boolean;
}

export function ReceiptRow({
  row,
  index,
  revealed,
  animateReveal = false,
  isPulsing = false,
  isEditing = false,
  enlarged = false,
}: ReceiptRowProps) {
  const showHeardAs =
    Boolean(row.heardAs) &&
    row.heardAs!.trim().toLowerCase() !== row.name.trim().toLowerCase();

  const amountDisplay =
    row.amount === null
      ? STRINGS.slip.unknownAmount
      : row.kind === 'discount'
        ? `${STRINGS.slip.discountPrefix}${formatINR(row.amount)}`
        : formatINR(row.amount * row.qty);

  const revealClass = !revealed
    ? 'parchi-row-hidden'
    : animateReveal
      ? 'parchi-row-reveal'
      : '';

  const rowClasses = row.isAmber
    ? 'bg-[#FFC53D] text-[#7A4100] border-2 border-[#7A4100] px-3 py-2.5'
    : isEditing || isPulsing
      ? 'bg-white/75 border-2 border-[#14329E] px-2 py-2'
      : 'py-1.5';

  return (
    <div
      data-testid={`receipt-row-${index}`}
      className={`flex items-start justify-between gap-3 transition-colors ${revealClass} ${rowClasses}`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {row.isAmber ? (
            <span
              aria-hidden="true"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#7A4100] text-sm font-extrabold text-[#FFC53D]"
            >
              {STRINGS.slip.amberBadge}
            </span>
          ) : null}
          <span
            className={`inline-flex items-center gap-1 font-bold leading-snug ${
              enlarged ? 'text-[20px]' : 'text-[18px]'
            } ${row.isAmber ? 'text-[#7A4100]' : 'text-[#14329E]'}`}
          >
            {row.isAmber ? (
              <AlertSvg className="h-4 w-4 shrink-0 text-[#7A4100]" />
            ) : null}
            <span>{row.name}</span>
          </span>
          {row.qty > 1 ? (
            <span
              className={`tabular-nums text-sm font-bold ${
                row.isAmber ? 'text-[#7A4100]' : 'text-[#14329E]'
              }`}
            >
              {STRINGS.slip.qtyPrefix.replace('{qty}', String(row.qty))}
            </span>
          ) : null}
        </div>

        {showHeardAs ? (
          <p
            className={`text-sm font-medium ${
              row.isAmber ? 'text-[#7A4100]' : 'text-[#14329E]'
            }`}
          >
            {`${STRINGS.slip.heardAsPrefix}${row.heardAs}${STRINGS.slip.heardAsSuffix}`}
          </p>
        ) : row.isAmber ? (
          <p className="text-sm font-bold text-[#7A4100]">{STRINGS.slip.amberHint}</p>
        ) : null}
      </div>

      <span
        className={`font-hand tabular-nums shrink-0 text-right font-bold leading-none ${
          enlarged ? 'text-[32px]' : 'text-[28px]'
        } ${row.isAmber ? 'text-[#7A4100]' : 'text-[#14329E]'}`}
      >
        {amountDisplay}
      </span>
    </div>
  );
}
