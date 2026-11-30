'use client';

import { getDemoCases } from '@/lib/voice/stt-demo';
import type { DemoCaseEntry } from '@/lib/voice/types';
import { STRINGS } from '@/lib/i18n/strings';

export interface DemoChipsProps {
  open: boolean;
  onSelectCase: (entry: DemoCaseEntry) => void;
  onClose?: () => void;
  onOpenTrace?: () => void;
  inline?: boolean;
}

export function DemoChips({
  open,
  onSelectCase,
  onClose,
  onOpenTrace,
  inline = false,
}: DemoChipsProps) {
  if (!open) return null;

  const cases = getDemoCases();

  const content = (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-[18px] font-extrabold text-[#14329E]">
            {STRINGS.demo.title}
          </h2>
          <p className="text-sm font-medium text-[#14329E]">
            {STRINGS.demo.subtitle}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {onOpenTrace ? (
            <button
              type="button"
              data-testid="demo-open-trace-btn"
              onClick={onOpenTrace}
              className="min-h-[56px] rounded-xl border-2 border-[#14329E] bg-white px-4 text-base font-bold text-[#14329E]"
            >
              {STRINGS.demo.traceButton}
            </button>
          ) : null}
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              className="min-h-[56px] rounded-xl border-2 border-[#14329E] bg-[#EEF1F7] px-4 text-base font-bold text-[#14329E]"
            >
              {STRINGS.demo.close}
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {cases.map((entry) => (
          <button
            key={entry.id}
            type="button"
            data-testid={`demo-chip-${entry.id}`}
            onClick={() => onSelectCase(entry)}
            className="flex min-h-[56px] items-center rounded-full border-2 border-[#14329E] bg-[#FFF2A8] px-4 py-2 text-left text-sm font-bold text-[#14329E] active:bg-[#FFC53D]"
          >
            {`${entry.id}: ${entry.title}`}
          </button>
        ))}
      </div>
    </div>
  );

  if (inline) {
    return (
      <section className="rounded-xl border-2 border-[#14329E] bg-white p-3 shadow-sm">
        {content}
      </section>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={STRINGS.demo.title}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3"
    >
      <div className="max-h-[82vh] w-full max-w-[480px] overflow-y-auto rounded-2xl border-2 border-[#14329E] bg-white p-4 shadow-xl">
        {content}
      </div>
    </div>
  );
}
