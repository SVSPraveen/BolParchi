'use client';

import { formatDueDateForWhatsApp, nowIST, toISTDateISO } from '@/lib/core/dates';
import { formatINR } from '@/lib/core/numbers';
import { STRINGS } from '@/lib/i18n/strings';
import type { ReminderRecord } from '@/lib/store/local-store';
import { BellSvg, ChevronRightSvg } from '@/components/Icons';

export interface DueBannerProps {
  pendingTotal: number;
  pendingCount: number;
  dueReminders: ReminderRecord[];
  allReminders: ReminderRecord[];
  onOpenDueList: () => void;
  dueListOpen?: boolean;
  onCloseDueList?: () => void;
  onMarkPaid?: (slipId: string) => void;
  onDismiss?: (slipId: string) => void;
  now?: string;
}

export function DueBanner({
  pendingTotal,
  pendingCount,
  dueReminders,
  allReminders,
  onOpenDueList,
  dueListOpen = false,
  onCloseDueList,
  onMarkPaid,
  onDismiss,
  now,
}: DueBannerProps) {
  const topDue = dueReminders[0];
  const todayISO = toISTDateISO(now ?? nowIST());
  const activeReminders = allReminders.filter((rem) => !rem.settled && rem.amount > 0);

  return (
    <div className="flex flex-col gap-2">
      {topDue ? (
        <button
          type="button"
          data-testid="due-today-banner"
          onClick={onOpenDueList}
          className="flex min-h-[56px] w-full cursor-pointer items-center justify-between gap-2 rounded-xl border-2 border-[#B3121F] bg-[#FFF2A8] px-3.5 py-2 text-left text-base font-extrabold text-[#B3121F] shadow-xs transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#B3121F]/25 active:opacity-90"
        >
          <span className="flex items-center gap-2">
            <BellSvg className="h-5 w-5 shrink-0" />
            <span>
              {STRINGS.reminder.today
                .replace('{name}', topDue.customer)
                .replace('{amount}', formatINR(topDue.amount))}
            </span>
          </span>
          <ChevronRightSvg className="h-5 w-5 shrink-0" />
        </button>
      ) : null}

      <button
        type="button"
        aria-label={STRINGS.home.dueListAria}
        onClick={onOpenDueList}
        className="tabular-nums flex min-h-[56px] w-full cursor-pointer items-center justify-between gap-2 rounded-xl border-2 border-[#14329E] bg-white px-3.5 py-2 text-left text-base font-bold text-[#14329E] shadow-xs transition-colors hover:bg-[#FFF2A8]/55 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#14329E]/25 active:bg-[#FFF2A8]"
      >
        <span>
          {STRINGS.home.pendingSummary
            .replace('{amount}', formatINR(pendingTotal))
            .replace('{count}', String(pendingCount))}
        </span>
        <ChevronRightSvg className="h-5 w-5 shrink-0" />
      </button>

      {dueListOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={STRINGS.home.dueListTitle}
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-3"
        >
          <div className="w-full max-w-[480px] rounded-2xl border-2 border-[#14329E] bg-[#EEF1F7] p-4 shadow-xl">
            <div className="flex items-center justify-between gap-2 border-b-2 border-[#9AA3B5] pb-2">
              <h2 className="text-[20px] font-extrabold text-[#14329E]">
                {STRINGS.home.dueListTitle}
              </h2>
              <button
                type="button"
                onClick={onCloseDueList}
                className="min-h-[56px] rounded-xl border-2 border-[#14329E] bg-white px-4 text-base font-bold text-[#14329E]"
              >
                {STRINGS.home.dueListClose}
              </button>
            </div>

            {activeReminders.length === 0 ? (
              <p className="py-6 text-center text-base font-bold text-[#14329E]">
                {STRINGS.home.dueListEmpty}
              </p>
            ) : (
              <ul className="mt-3 flex max-h-[55vh] flex-col gap-2.5 overflow-y-auto">
                {activeReminders.map((rem) => {
                  const isOverdue = Boolean(rem.dueDate && rem.dueDate < todayISO);
                  const isToday = Boolean(rem.dueDate && rem.dueDate === todayISO);

                  return (
                    <li
                      key={rem.slipId}
                      className="parchi-card flex flex-col gap-2.5 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-hand truncate text-[20px] font-bold text-[#14329E]">
                              {rem.customer}
                            </p>
                            {isOverdue ? (
                              <span className="rounded-full border border-[#B3121F] bg-white px-2.5 py-0.5 text-sm font-extrabold text-[#B3121F]">
                                {STRINGS.home.dueOverdueTag}
                              </span>
                            ) : isToday ? (
                              <span className="rounded-full border border-[#7A4100] bg-[#FFC53D] px-2.5 py-0.5 text-sm font-extrabold text-[#7A4100]">
                                {STRINGS.home.dueTodayTag}
                              </span>
                            ) : null}
                          </div>
                          <p className="tabular-nums text-base font-extrabold text-[#B3121F]">
                            {`₹${formatINR(rem.amount)}${rem.dueDate ? ` · ${formatDueDateForWhatsApp(rem.dueDate)}` : ''}`}
                          </p>
                        </div>

                        <a
                          href={rem.nudgeWhatsappLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex min-h-[56px] shrink-0 items-center justify-center rounded-xl bg-[#0B7A4B] px-4 text-base font-bold text-white"
                        >
                          {STRINGS.home.dueRemindAction}
                        </a>
                      </div>

                      {(onMarkPaid || (onDismiss && !rem.dismissed && (isToday || isOverdue))) ? (
                        <div className="flex flex-wrap gap-2">
                          {onMarkPaid ? (
                            <button
                              type="button"
                              data-testid={`mark-paid-${rem.slipId}`}
                              onClick={() => onMarkPaid(rem.slipId)}
                              className="flex min-h-[56px] flex-1 items-center justify-center rounded-xl border-2 border-[#14329E] bg-white px-3 text-base font-extrabold text-[#14329E]"
                            >
                              {STRINGS.home.dueMarkPaidAction}
                            </button>
                          ) : null}
                          {onDismiss && !rem.dismissed && (isToday || isOverdue) ? (
                            <button
                              type="button"
                              data-testid={`dismiss-rem-${rem.slipId}`}
                              onClick={() => onDismiss(rem.slipId)}
                              className="flex min-h-[56px] items-center justify-center rounded-xl border-2 border-[#9AA3B5] bg-white px-4 text-base font-bold text-[#14329E]"
                            >
                              {STRINGS.home.dueDismissAction}
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
