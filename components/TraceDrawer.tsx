'use client';

import type { TraceEntry } from '@/lib/core/types';
import { STRINGS } from '@/lib/i18n/strings';

export interface TraceDrawerProps {
  open: boolean;
  trace: TraceEntry[];
  onClose: () => void;
}

function formatStageTag(stage: TraceEntry['stage']): string {
  if (stage === 'intent') return STRINGS.trace.intentTag;
  if (stage === 'patch') return STRINGS.trace.patchTag;
  return `${STRINGS.trace.stagePrefix}${stage} · ${STRINGS.stage[stage]}`;
}

export function TraceDrawer({ open, trace, onClose }: TraceDrawerProps) {
  if (!open) return null;

  const totalMs = trace.reduce((sum, entry) => sum + entry.ms, 0);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={STRINGS.trace.title}
      data-testid="trace-drawer"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3"
    >
      <div className="flex max-h-[82vh] w-full max-w-[480px] flex-col rounded-2xl border-2 border-[#14329E] bg-white p-4 text-[#14329E] shadow-xl">
        <div className="flex items-center justify-between gap-3 border-b-2 border-[#9AA3B5] pb-3">
          <div>
            <h2 className="text-[20px] font-extrabold text-[#14329E]">
              {STRINGS.trace.title}
            </h2>
            <p className="text-sm font-medium text-[#14329E]">
              {STRINGS.trace.subtitle}
            </p>
            {trace.length > 0 ? (
              <p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-[#B3121F]">
                {STRINGS.trace.summaryLabel
                  .replace('{count}', String(trace.length))
                  .replace('{ms}', String(Math.round(totalMs)))}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[56px] rounded-xl border-2 border-[#14329E] bg-[#EEF1F7] px-4 text-base font-bold text-[#14329E]"
          >
            {STRINGS.trace.close}
          </button>
        </div>

        {trace.length === 0 ? (
          <p className="py-6 text-center text-base font-bold text-[#14329E]">
            {STRINGS.trace.empty}
          </p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2 overflow-y-auto font-mono text-sm">
            {trace.map((entry, idx) => (
              <li
                key={`${entry.stage}-${entry.node}-${idx}`}
                className="rounded-lg border border-[#9AA3B5] bg-[#EEF1F7] p-2.5 text-[#14329E]"
              >
                <div className="flex items-center justify-between gap-2 font-bold">
                  <span>{`${formatStageTag(entry.stage)} → ${entry.node}`}</span>
                  <span className="tabular-nums text-[#B3121F]">
                    {STRINGS.processing.msUnit.replace('{ms}', String(entry.ms))}
                  </span>
                </div>
                <p className="mt-1 break-words text-sm text-[#14329E]">
                  {entry.inputSummary}
                </p>
                <p className="break-words text-sm font-bold text-[#075735]">
                  {entry.outputSummary}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
