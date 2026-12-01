'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { formatDisplayDate } from '@/lib/core/dates';
import { getTradeLabel } from '@/lib/core/glossary';
import { formatINR } from '@/lib/core/numbers';
import {
  buildUpiPaymentLink,
  buildWarrantyIcs,
  decodeParchiPassHash,
  type ParchiPassPayload,
} from '@/lib/core/parchi-pass';
import { STRINGS } from '@/lib/i18n/strings';
import { CalendarSvg, ShieldCheckSvg } from '@/components/Icons';

export default function VerifiedPassPage() {
  const [passData, setPassData] = useState<ParchiPassPayload | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    const syncFromHash = () => {
      setPassData(decodeParchiPassHash(window.location.hash));
      setChecked(true);
    };
    syncFromHash();
    window.addEventListener('hashchange', syncFromHash);
    return () => window.removeEventListener('hashchange', syncFromHash);
  }, []);

  const handleDownloadIcs = () => {
    if (!passData?.we) return;
    const ics = buildWarrantyIcs({
      slipNo: passData.n,
      businessName: passData.b,
      customerName: passData.c,
      endDate: passData.we,
      scope: passData.ws,
    });
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `BolParchi-${passData.n}-warranty.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const upiHref =
    passData && passData.pen && passData.pen > 0
      ? buildUpiPaymentLink({
          upiId: passData.u,
          payeeName: passData.b,
          amount: passData.pen,
          slipNo: passData.n,
        })
      : null;

  return (
    <div className="flex min-h-[calc(100dvh-2rem)] flex-col gap-4 pb-8">
      <header className="flex items-center justify-between gap-2 border-b-2 border-[#9AA3B5] pb-3">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#0B7A4B] px-3 py-1 text-sm font-extrabold text-white">
            <ShieldCheckSvg className="h-4 w-4" />
            <span>{STRINGS.pass.passVerifiedBadge}</span>
          </span>
          <h1 className="mt-1.5 text-[24px] font-extrabold text-[#14329E]">
            {STRINGS.pass.passTitle}
          </h1>
        </div>
        <Link
          href="/"
          className="flex min-h-[56px] items-center justify-center rounded-xl border-2 border-[#14329E] bg-white px-4 text-sm font-bold text-[#14329E]"
        >
          {STRINGS.pass.passOpenHome}
        </Link>
      </header>

      {!checked ? null : !passData ? (
        <section className="parchi-card p-5">
          <p className="text-lg font-extrabold text-[#14329E]">
            {STRINGS.pass.passInvalid}
          </p>
        </section>
      ) : (
        <>
          <section className="parchi-card flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="tabular-nums text-sm font-extrabold text-[#B3121F]">
                {`${STRINGS.slip.serialPrefix}${passData.n}`}
              </span>
              <span className="rounded-full border border-[#14329E] bg-white px-2.5 py-0.5 text-sm font-extrabold text-[#14329E]">
                {getTradeLabel(passData.t)}
              </span>
            </div>

            <div>
              <p className="text-base font-extrabold text-[#14329E]">
                {passData.b}
              </p>
              <p className="font-hand mt-1 text-[24px] font-bold leading-tight text-[#14329E]">
                {passData.c}
              </p>
              {passData.l ? (
                <p className="text-sm font-bold text-[#14329E]">{passData.l}</p>
              ) : null}
              <p className="text-sm font-bold text-[#475569]">{passData.d}</p>
            </div>

            <div className="parchi-divider" />

            <p className="text-sm font-extrabold uppercase tracking-wide text-[#475569]">
              {STRINGS.pass.passItemsHeading}
            </p>
            <ul className="flex flex-col gap-2">
              {passData.i.map(([name, qty, amount, kind], idx) => (
                <li
                  key={`${name}-${idx}`}
                  className="flex items-baseline justify-between gap-2 text-base font-bold text-[#14329E]"
                >
                  <span className="font-hand text-[20px]">
                    {qty > 1 ? `${name} x${qty}` : name}
                  </span>
                  <span className="font-hand tabular-nums text-[20px]">
                    {amount === null
                      ? '?'
                      : kind === 'discount'
                        ? `-₹${formatINR(amount * qty)}`
                        : `₹${formatINR(amount * qty)}`}
                  </span>
                </li>
              ))}
            </ul>

            <div className="border-t-2 border-[#B3121F] pt-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-lg font-extrabold text-[#14329E]">
                  {STRINGS.slip.totalLabel}
                </span>
                <span className="font-hand tabular-nums text-[28px] font-bold text-[#14329E]">
                  {passData.tot !== null ? `₹${formatINR(passData.tot)}` : '?'}
                </span>
              </div>

              {passData.pen !== null && passData.pen > 0 ? (
                <p className="mt-1 text-base font-extrabold text-[#B3121F]">
                  {`${STRINGS.slip.pendingLabel.replace('{amount}', formatINR(passData.pen))}${passData.due ? ` · ${formatDisplayDate(passData.due)}` : ''}`}
                </p>
              ) : passData.pen === 0 ? (
                <p className="mt-1 text-base font-extrabold text-[#0B7A4B]">
                  {STRINGS.slip.paidFullLabel.replace(
                    '{amount}',
                    formatINR(passData.tot ?? 0),
                  )}
                </p>
              ) : null}
            </div>

            {passData.we ? (
              <div className="mt-1 rounded-xl border-2 border-[#0B7A4B] bg-white p-3">
                <p className="flex items-center gap-1.5 text-sm font-extrabold text-[#0B7A4B]">
                  <ShieldCheckSvg className="h-4 w-4 shrink-0" />
                  <span>
                    {`${STRINGS.slip.warrantyLabel}: ${STRINGS.slip.warrantyTill.replace(
                      '{endDate}',
                      formatDisplayDate(passData.we),
                    )}${passData.ws ? ` (${passData.ws})` : ''}`}
                  </span>
                </p>
              </div>
            ) : null}
          </section>

          <div className="mt-auto flex flex-col gap-2.5 pt-2">
            {upiHref && passData.pen ? (
              <a
                href={upiHref}
                className="flex min-h-[56px] w-full items-center justify-center rounded-xl bg-[#0B7A4B] px-5 text-[18px] font-extrabold text-white shadow-sm"
              >
                {STRINGS.pass.upiPayBtn.replace('{amount}', formatINR(passData.pen))}
              </a>
            ) : null}

            {passData.we ? (
              <button
                type="button"
                data-testid="pass-download-ics-btn"
                onClick={handleDownloadIcs}
                className="flex min-h-[56px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-[#14329E] bg-white px-5 text-base font-extrabold text-[#14329E]"
              >
                <CalendarSvg className="h-5 w-5 shrink-0" />
                <span>{STRINGS.pass.calendarBtn}</span>
              </button>
            ) : null}

            {passData.p ? (
              <a
                href={`tel:${passData.p}`}
                className="flex min-h-[56px] w-full items-center justify-center rounded-xl border-2 border-[#14329E] bg-[#FFF2A8] px-5 text-base font-extrabold text-[#14329E]"
              >
                {`${STRINGS.pass.passCallWorker}: ${passData.w} (${passData.p})`}
              </a>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
