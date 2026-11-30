'use client';

import { STRINGS } from '@/lib/i18n/strings';
import type { TraceEntry } from '@/lib/core/types';

export interface StageRailProps {
  trace: TraceEntry[];
  isFixing?: boolean;
  activeStage?: 1 | 2 | 3 | 4;
  onOpenTrace: () => void;
}

const STAGES: Array<{
  stage: 1 | 2 | 3 | 4;
  label: string;
  desc: string;
}> = [
  { stage: 1, label: STRINGS.stage[1], desc: STRINGS.processing.stageDesc1 },
  { stage: 2, label: STRINGS.stage[2], desc: STRINGS.processing.stageDesc2 },
  { stage: 3, label: STRINGS.stage[3], desc: STRINGS.processing.stageDesc3 },
  { stage: 4, label: STRINGS.stage[4], desc: STRINGS.processing.stageDesc4 },
];

export function StageRail({
  trace,
  isFixing = false,
  activeStage,
  onOpenTrace,
}: StageRailProps) {
  const msByStage = new Map<number, number>();
  for (const entry of trace) {
    if (typeof entry.stage === 'number') {
      msByStage.set(entry.stage, (msByStage.get(entry.stage) ?? 0) + entry.ms);
    }
  }

  return (
    <button
      type="button"
      onClick={onOpenTrace}
      className="flex w-full flex-col gap-3 rounded-xl border-2 border-[#14329E] bg-white p-4 text-left shadow-sm active:opacity-95"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[20px] font-extrabold text-[#14329E]">
          {isFixing ? STRINGS.processing.fixingTitle : STRINGS.processing.title}
        </span>
        <span className="text-sm font-bold text-[#14329E] underline">
          {STRINGS.demo.traceButton}
        </span>
      </div>

      <ol className="flex flex-col gap-3">
        {STAGES.map((stop) => {
          const ms = msByStage.get(stop.stage);
          const isDone = ms !== undefined;
          const isCurrent = !isDone && activeStage === stop.stage;

          return (
            <li key={stop.stage} className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span
                  aria-hidden="true"
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 text-base font-extrabold ${
                    isDone
                      ? 'border-[#0B7A4B] bg-[#0B7A4B] text-white'
                      : isCurrent
                        ? 'border-[#14329E] bg-[#FFF2A8] text-[#14329E]'
                        : 'border-[#9AA3B5] bg-[#EEF1F7] text-[#14329E]'
                  }`}
                >
                  {isDone ? '✓' : stop.stage}
                </span>
                <div>
                  <p className="text-base font-extrabold leading-tight text-[#14329E]">
                    {stop.label}
                  </p>
                  <p className="text-sm font-medium text-[#14329E]">{stop.desc}</p>
                </div>
              </div>

              <span className="tabular-nums text-sm font-bold text-[#14329E]">
                {ms !== undefined
                  ? STRINGS.processing.msUnit.replace('{ms}', String(ms))
                  : STRINGS.processing.pendingDot}
              </span>
            </li>
          );
        })}
      </ol>

      <p className="text-sm font-bold text-[#14329E] underline">
        {STRINGS.processing.tapForTrace}
      </p>
    </button>
  );
}
