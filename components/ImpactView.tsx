'use client';

import Link from 'next/link';
import { STRINGS } from '@/lib/i18n/strings';
import { IMPACT_TARGETS, type ImpactMetricsSummary } from '@/lib/metrics/events';

export interface ImpactViewProps {
  metrics: ImpactMetricsSummary;
  demoEnabled: boolean;
  loading: boolean;
  toggling: boolean;
  onToggleDemo: () => void;
}

function formatSeconds(ms: number): string {
  return (ms / 1000).toFixed(1);
}

interface MetricCardProps {
  testId: string;
  title: string;
  valueText: string;
  targetText: string;
  subText: string;
  hasValue: boolean;
  isMet: boolean;
}

function PilotMetricCard({
  testId,
  title,
  valueText,
  targetText,
  subText,
  hasValue,
  isMet,
}: MetricCardProps) {
  return (
    <section
      data-testid={testId}
      className="flex flex-col gap-2 rounded-xl border-2 border-[#14329E] bg-white p-4 shadow-sm"
    >
      <div className="flex items-start justify-between gap-2">
        <h2 className="text-[18px] font-extrabold leading-snug text-[#14329E]">
          {title}
        </h2>
        {hasValue ? (
          <span
            className={`shrink-0 rounded-full px-3 py-1 text-sm font-extrabold ${
              isMet
                ? 'bg-[#0B7A4B] text-white'
                : 'border border-[#7A4100] bg-[#FFC53D] text-[#7A4100]'
            }`}
          >
            {isMet ? `✓ ${STRINGS.impact.targetMet}` : `! ${STRINGS.impact.targetBelow}`}
          </span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="tabular-nums text-[36px] font-extrabold leading-none text-[#14329E]">
          {valueText}
        </p>
        <p className="tabular-nums text-base font-extrabold text-[#B3121F]">
          {targetText}
        </p>
      </div>

      <p className="tabular-nums text-sm font-bold text-[#14329E]">{subText}</p>
    </section>
  );
}

export function ImpactView({
  metrics,
  demoEnabled,
  loading,
  toggling,
  onToggleDemo,
}: ImpactViewProps) {
  const m1Met =
    metrics.sentWithin2MinZeroKeyboardPct !== null &&
    metrics.sentWithin2MinZeroKeyboardPct >=
      IMPACT_TARGETS.sentWithin2MinZeroKeyboardPct;

  const m2Met =
    metrics.firstTryCheckPassPct !== null &&
    metrics.firstTryCheckPassPct >= IMPACT_TARGETS.firstTryCheckPassPct;

  const m3Met =
    metrics.jobsPerWeek !== null &&
    metrics.jobsPerWeek >= IMPACT_TARGETS.jobsPerWeek;

  const checkLatencyMet =
    metrics.p50EndToCheckMs !== null &&
    metrics.p50EndToCheckMs <= IMPACT_TARGETS.p50EndToCheckMs;

  return (
    <div aria-busy={loading} className="flex flex-col gap-4 pb-8">
      <header className="flex items-center justify-between gap-2 border-b-2 border-[#9AA3B5] pb-3">
        <div className="min-w-0">
          <h1 className="text-[24px] font-extrabold leading-tight text-[#14329E]">
            {STRINGS.impact.title}
          </h1>
          <p className="text-sm font-bold text-[#14329E]">
            {STRINGS.impact.subtitle}
          </p>
        </div>
        <Link
          href="/"
          className="flex min-h-[56px] shrink-0 items-center justify-center rounded-xl border-2 border-[#14329E] bg-white px-4 text-base font-bold text-[#14329E] active:bg-[#FFF2A8]"
        >
          {STRINGS.impact.backHome}
        </Link>
      </header>

      {/* Dataset source banner + Load demo data toggle */}
      <section
        className={`flex flex-col gap-3 rounded-xl border-2 p-4 shadow-sm ${
          demoEnabled
            ? 'border-[#7A4100] bg-[#FFF2A8]'
            : 'border-[#14329E] bg-white'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            data-testid="impact-dataset-badge"
            className={`rounded-full px-3 py-1 text-sm font-extrabold ${
              demoEnabled
                ? 'border border-[#7A4100] bg-[#FFC53D] text-[#7A4100]'
                : 'bg-[#14329E] text-white'
            }`}
          >
            {demoEnabled ? STRINGS.impact.demoBadge : STRINGS.impact.realBadge}
          </span>
          <Link
            href="/settings"
            className="flex min-h-[56px] items-center justify-center rounded-xl border-2 border-[#14329E] bg-white px-4 text-sm font-bold text-[#14329E]"
          >
            {STRINGS.impact.settingsLink}
          </Link>
        </div>

        <p className="text-base font-bold text-[#14329E]">
          {demoEnabled ? STRINGS.impact.demoBanner : STRINGS.impact.realBanner}
        </p>

        {demoEnabled && metrics.realEventCount > 0 ? (
          <p className="tabular-nums text-sm font-bold text-[#14329E]">
            {STRINGS.impact.demoSavedNote.replace(
              '{count}',
              String(metrics.realEventCount),
            )}
          </p>
        ) : null}

        <button
          type="button"
          role="switch"
          aria-checked={demoEnabled}
          disabled={loading || toggling}
          data-testid="impact-demo-toggle"
          onClick={onToggleDemo}
          className="flex min-h-[56px] w-full items-center justify-between gap-3 rounded-xl border-2 border-[#14329E] bg-white px-4 py-2 text-left disabled:opacity-60"
        >
          <div>
            <p className="text-base font-extrabold text-[#14329E]">
              {STRINGS.impact.demoToggleLabel}
            </p>
            <p className="text-sm font-medium text-[#14329E]">
              {STRINGS.impact.demoToggleHint}
            </p>
          </div>
          <span
            className={`shrink-0 rounded-full px-3 py-1 text-sm font-extrabold ${
              demoEnabled
                ? 'bg-[#0B7A4B] text-white'
                : 'border border-[#14329E] bg-[#EEF1F7] text-[#14329E]'
            }`}
          >
            {demoEnabled ? STRINGS.impact.toggleOn : STRINGS.impact.toggleOff}
          </span>
        </button>
      </section>

      {!loading && !metrics.hasData ? (
        <section
          data-testid="impact-empty-state"
          className="parchi-card flex flex-col gap-2 p-4"
        >
          <p className="text-[18px] font-extrabold text-[#14329E]">
            {STRINGS.impact.emptyTitle}
          </p>
          <p className="text-base font-medium text-[#14329E]">
            {STRINGS.impact.emptyHint}
          </p>
        </section>
      ) : null}

      {/* Three Pilot Metrics */}
      <PilotMetricCard
        testId="impact-metric-fast-send"
        title={STRINGS.impact.metric1Title}
        valueText={
          metrics.sentWithin2MinZeroKeyboardPct !== null
            ? `${metrics.sentWithin2MinZeroKeyboardPct}%`
            : STRINGS.impact.noValueDash
        }
        targetText={STRINGS.impact.metric1Target}
        subText={STRINGS.impact.metric1Sub
          .replace('{ok}', String(metrics.qualifyingSentCount))
          .replace('{total}', String(metrics.startedSessions))}
        hasValue={metrics.sentWithin2MinZeroKeyboardPct !== null}
        isMet={m1Met}
      />

      <PilotMetricCard
        testId="impact-metric-first-try"
        title={STRINGS.impact.metric2Title}
        valueText={
          metrics.firstTryCheckPassPct !== null
            ? `${metrics.firstTryCheckPassPct}%`
            : STRINGS.impact.noValueDash
        }
        targetText={STRINGS.impact.metric2Target}
        subText={STRINGS.impact.metric2Sub
          .replace('{ok}', String(metrics.firstTryPasses))
          .replace('{total}', String(metrics.checksEvaluated))}
        hasValue={metrics.firstTryCheckPassPct !== null}
        isMet={m2Met}
      />

      <PilotMetricCard
        testId="impact-metric-jobs-week"
        title={STRINGS.impact.metric3Title}
        valueText={
          metrics.jobsPerWeek !== null
            ? `${metrics.jobsPerWeek} ${STRINGS.impact.jobsUnit}`
            : STRINGS.impact.noValueDash
        }
        targetText={STRINGS.impact.metric3Target}
        subText={STRINGS.impact.metric3Sub
          .replace('{week}', String(metrics.last7DaysJobs))
          .replace('{total}', String(metrics.totalSentJobs))}
        hasValue={metrics.jobsPerWeek !== null}
        isMet={m3Met}
      />

      {/* Observed p50 Latency */}
      <section
        data-testid="impact-latency-section"
        className="flex flex-col gap-3 rounded-xl border-2 border-[#14329E] bg-white p-4 shadow-sm"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[18px] font-extrabold text-[#14329E]">
            {STRINGS.impact.latencySectionTitle}
          </h2>
          {metrics.p50EndToCheckMs !== null ? (
            <span
              className={`rounded-full px-3 py-1 text-sm font-extrabold ${
                checkLatencyMet
                  ? 'bg-[#0B7A4B] text-white'
                  : 'border border-[#7A4100] bg-[#FFC53D] text-[#7A4100]'
              }`}
            >
              {STRINGS.impact.p50CheckTarget}
            </span>
          ) : null}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-lg border border-[#9AA3B5] bg-[#EEF1F7] p-3">
            <p className="text-sm font-bold text-[#14329E]">
              {STRINGS.impact.p50CheckLabel}
            </p>
            <p className="tabular-nums mt-1 text-[24px] font-extrabold text-[#14329E]">
              {metrics.p50EndToCheckMs !== null
                ? STRINGS.impact.secUnit.replace(
                    '{sec}',
                    formatSeconds(metrics.p50EndToCheckMs),
                  )
                : STRINGS.impact.noValueDash}
            </p>
            <p className="tabular-nums mt-0.5 text-sm font-medium text-[#14329E]">
              {STRINGS.impact.p50SamplesSub.replace(
                '{count}',
                String(metrics.checkLatencySampleCount),
              )}
            </p>
          </div>

          <div className="rounded-lg border border-[#9AA3B5] bg-[#EEF1F7] p-3">
            <p className="text-sm font-bold text-[#14329E]">
              {STRINGS.impact.p50PipelineLabel}
            </p>
            <p className="tabular-nums mt-1 text-[24px] font-extrabold text-[#14329E]">
              {metrics.p50StageMs !== null
                ? STRINGS.impact.msUnit.replace(
                    '{ms}',
                    String(metrics.p50StageMs),
                  )
                : STRINGS.impact.noValueDash}
            </p>
            <p className="tabular-nums mt-0.5 text-sm font-medium text-[#14329E]">
              {STRINGS.impact.p50SamplesSub.replace(
                '{count}',
                String(metrics.stageSampleCount),
              )}
            </p>
          </div>
        </div>
      </section>

      {/* Activity Breakdown */}
      <section className="flex flex-col gap-3 rounded-xl border-2 border-[#14329E] bg-white p-4 shadow-sm">
        <h2 className="text-[18px] font-extrabold text-[#14329E]">
          {STRINGS.impact.activityTitle}
        </h2>
        <div className="grid grid-cols-2 gap-2.5">
          {[
            { label: STRINGS.impact.statNoisyRetries, value: metrics.noisyRetryCount },
            { label: STRINGS.impact.statQuestionsAsked, value: metrics.questionAskedCount },
            { label: STRINGS.impact.statVoiceFixes, value: metrics.fixAppliedCount },
            { label: STRINGS.impact.statKeyboardEdits, value: metrics.keyboardEditCount },
            { label: STRINGS.impact.statOfflineSaved, value: metrics.offlineSavedCount },
            { label: STRINGS.impact.statSynced, value: metrics.syncedCount },
          ].map((item) => (
            <div
              key={item.label}
              className="flex items-center justify-between gap-2 rounded-lg border border-[#9AA3B5] bg-[#EEF1F7] px-3 py-2.5"
            >
              <span className="text-sm font-bold text-[#14329E]">
                {item.label}
              </span>
              <span className="tabular-nums text-[18px] font-extrabold text-[#14329E]">
                {item.value}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
