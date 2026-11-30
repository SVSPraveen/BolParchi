import Link from 'next/link';
import { STRINGS } from '@/lib/i18n/strings';

export default function HomePage() {
  return (
    <div className="flex flex-col gap-5">
      <header className="flex items-baseline justify-between border-b-2 border-[var(--color-perforation)] pb-3">
        <div>
          <h1 className="text-[28px] font-extrabold leading-tight text-[var(--color-ink-blue)]">
            {STRINGS.app.name}
          </h1>
          <p className="text-base font-bold text-[var(--color-stamp-red)]">
            {STRINGS.app.tagline}
          </p>
        </div>
        <span className="rounded-full bg-[var(--color-paper-yellow)] px-3 py-1 text-sm font-bold text-[var(--color-ink-blue)] ring-1 ring-[var(--color-ink-blue)]">
          {STRINGS.home.m0Badge}
        </span>
      </header>

      <section className="parchi-card p-4">
        <h2 className="text-[20px] font-extrabold text-[var(--color-ink-blue)]">
          {STRINGS.home.m0Headline}
        </h2>
        <p className="mt-2 text-base font-medium text-[var(--color-ink-blue)]">
          {STRINGS.home.m0Body}
        </p>

        <div className="parchi-divider my-4" />

        <p className="text-sm font-bold text-[var(--color-stamp-red)]">
          {STRINGS.home.heroSampleLabel}
        </p>
        <p className="font-hand mt-1 text-[18px] leading-snug text-[var(--color-ink-blue)]">
          {STRINGS.home.heroSampleTranscript}
        </p>

        <div className="parchi-divider my-4" />

        <p className="text-sm font-medium text-[var(--color-ink-blue)]">
          {STRINGS.home.stackSummary}
        </p>
      </section>

      <div className="mt-2 flex flex-col gap-3">
        <Link
          href="/spike"
          className="flex min-h-[56px] w-full items-center justify-center rounded-xl bg-[var(--color-wa-green)] px-5 py-3 text-center text-[20px] font-bold text-white shadow-sm active:opacity-90"
        >
          {STRINGS.home.openSpike}
        </Link>

        <p className="text-center text-sm font-medium text-[var(--color-ink-blue)]">
          {STRINGS.empty.home}
        </p>
      </div>
    </div>
  );
}
