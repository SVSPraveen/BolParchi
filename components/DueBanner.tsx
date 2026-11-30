'use client';

import { formatDueDateForWhatsApp } from '@/lib/core/dates';
import { formatINR } from '@/lib/core/numbers';
import { STRINGS } from '@/lib/i18n/strings';
import type { ReminderRecord } from '@/lib/store/local-store';

export interface DueBannerProps {
  pendingTotal: number;
  pendingCount: number;
  dueReminders: ReminderRecord[];
  allReminders: ReminderRecord[];
  onOpenDueList: () => void;
  dueListOpen?: boolean;
  onCloseDueList?: () => void;
}

export function DueBanner({
  pendingTotal,
  pendingCount,
  dueReminders,
  allReminders,
  onOpenDueList,
  dueListOpen = false,
  onCloseDueList,
}: DueBannerProps) {
  const topDue = dueReminders[0];

  return (
    <div className="flex flex-col gap-2">
      {topDue ? (
        <button
          type="button"
          onClick={onOpenDueList}
          className="flex min-h-[56px] w-full items-center justify-between gap-2 rounded-xl border-2 border-[#B3121F] bg-[#FFF2A8] px-3.5 py-2 text-left text-base font-extrabold text-[#B3121F] active:opacity-90"
        >
          <span>
            {`🔔 ${STRINGS.reminder.today
              .replace('{name}', topDue.customer)
              .replace('{amount}', formatINR(topDue.amount))}`}
          </span>
          <span aria-hidden="true">▸</span>
        </button>
      ) : null}

      <button
        type="button"
        aria-label={STRINGS.home.dueListAria}
        onClick={onOpenDueList}
        className="tabular-nums flex min-h-[56px] w-full items-center justify-between gap-2 rounded-xl border-2 border-[#14329E] bg-white px-3.5 py-2 text-left text-base font-bold text-[#14329E] active:bg-[#FFF2A8]"
      >
        <span>
          {STRINGS.home.pendingSummary
            .replace('{amount}', formatINR(pendingTotal))
            .replace('{count}', String(pendingCount))}
        </span>
        <span aria-hidden="true">▸</span>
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

            {allReminders.length === 0 ? (
              <p className="py-6 text-center text-base font-bold text-[#14329E]">
                {STRINGS.home.dueListEmpty}
              </p>
            ) : (
              <ul className="mt-3 flex max-h-[55vh] flex-col gap-2.5 overflow-y-auto">
                {allReminders.map((rem) => (
                  <li
                    key={rem.slipId}
                    className="parchi-card flex min-h-[64px] items-center justify-between gap-2 p-3"
                  >
                    <div className="min-w-0">
                      <p className="font-hand truncate text-[20px] font-bold text-[#14329E]">
                        {rem.customer}
                      </p>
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
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
