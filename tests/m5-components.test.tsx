import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import goldenCases from '@/data/golden_cases.json';
import { runPipeline } from '@/lib/core/pipeline';
import { STRINGS } from '@/lib/i18n/strings';
import { AmberQuestion } from '@/components/AmberQuestion';
import { AnswerChips } from '@/components/AnswerChips';
import { DemoChips } from '@/components/DemoChips';
import { DueBanner } from '@/components/DueBanner';
import { MicButton } from '@/components/MicButton';
import { OfflinePill } from '@/components/OfflinePill';
import { ReceiptCard } from '@/components/ReceiptCard';
import { ReceiptRow } from '@/components/ReceiptRow';
import { SlipList } from '@/components/SlipList';
import { SpeechBox } from '@/components/SpeechBox';
import { StageRail } from '@/components/StageRail';
import { Toast } from '@/components/Toast';
import { TraceDrawer } from '@/components/TraceDrawer';
import { Waveform } from '@/components/Waveform';

const FIXED_NOW = goldenCases._meta.fixedNow;
const SETTINGS = goldenCases._meta.settings;

describe('M5 UI Components (SSR & Design System Invariants)', () => {
  it('renders ReceiptCard with bill-book surface, serial number, heardAs, and green WhatsApp button for G01', async () => {
    const g01 = await runPipeline(
      {
        transcript:
          'Sharma ji flat 402, split AC kapasiter badla 450, gas top up 1200, service charge 500, teen mahine warranty, Friday ko 500 lena hai',
        provider: 'demo',
        trade: 'ac',
      },
      { now: FIXED_NOW, mode: 'rules', settings: SETTINGS },
    );

    const html = renderToStaticMarkup(
      <ReceiptCard
        card={g01.card!}
        slip={g01.slip!}
        isConfirming={false}
        revealAllImmediately={true}
      />,
    );

    expect(html).toContain('parchi-card');
    expect(html).toContain('BP-20261130-001');
    expect(html).toContain('Sharma ji');
    expect(html).toContain('Capacitor');
    expect(html).toContain('kapasiter');
    expect(html).toContain('2,150');
    expect(html).toContain('tabular-nums');
    expect(html).toContain('font-hand');
    expect(html).toContain('Warranty');
    // Non-confirming locked/immediate slip must not trigger row/underline write-in animations
    expect(html).not.toContain('parchi-row-reveal');
    expect(html).not.toContain('parchi-total-underline');

    const confirmingHtml = renderToStaticMarkup(
      <ReceiptCard card={g01.card!} slip={g01.slip!} isConfirming={true} />,
    );
    expect(confirmingHtml).toContain('parchi-row-reveal');
  });

  it('renders ReceiptRow amber state with ? badge for G03 and G05', async () => {
    const g03 = await runPipeline(
      {
        transcript: goldenCases.cases.find((c) => c.id === 'G03')!.transcript!,
        provider: 'demo',
        trade: 'electrician',
      },
      { now: FIXED_NOW, mode: 'rules', settings: SETTINGS },
    );

    const mcbRow = g03.card!.rows.find((r) => r.name === 'MCB')!;
    expect(mcbRow.isAmber).toBe(true);

    const rowHtml = renderToStaticMarkup(
      <ReceiptRow row={mcbRow} index={0} revealed={true} isPulsing={false} />,
    );
    expect(rowHtml).toContain('MCB');
    expect(rowHtml).toContain('#FFC53D');
    expect(rowHtml).toContain('#7A4100');
    expect(rowHtml).toContain('?');
  });

  it('renders AmberQuestion, AnswerChips, StageRail, TraceDrawer, DemoChips, SlipList, DueBanner, MicButton, SpeechBox, Waveform, OfflinePill, and Toast', () => {
    const qHtml = renderToStaticMarkup(
      <AmberQuestion
        question={{
          id: 'q1',
          type: 'magnitude_slip',
          item: 'Capacitor',
          display: 'Capacitor 4,500 rupaye? Ya 450?',
          tts: 'Capacitor 4,500 रुपये? या 450?',
          chips: ['450', '4,500'],
        }}
        onReplay={vi.fn()}
      />,
    );
    expect(qHtml).toContain('Capacitor 4,500 rupaye? Ya 450?');

    const chipsHtml = renderToStaticMarkup(
      <AnswerChips
        chips={['450', '4,500']}
        onSelect={vi.fn()}
        onSkip={vi.fn()}
        showSkip={true}
      />,
    );
    expect(chipsHtml).toContain('450');
    expect(chipsHtml).toContain('4,500');
    expect(chipsHtml).toContain(STRINGS.ask.chips.skip);

    const railHtml = renderToStaticMarkup(
      <StageRail
        trace={[
          { stage: 1, node: 'normalize', ms: 4, inputSummary: 'a', outputSummary: 'b' },
          { stage: 2, node: 'clerk', ms: 1200, inputSummary: 'c', outputSummary: 'd' },
          { stage: 3, node: 'verifier', ms: 3, inputSummary: 'e', outputSummary: 'f' },
          { stage: 4, node: 'builder', ms: 2, inputSummary: 'g', outputSummary: 'h' },
        ]}
        isFixing={false}
        onOpenTrace={vi.fn()}
      />,
    );
    expect(railHtml).toContain(STRINGS.stage[1]);
    expect(railHtml).toContain(STRINGS.stage[2]);
    expect(railHtml).toContain(STRINGS.stage[3]);
    expect(railHtml).toContain(STRINGS.stage[4]);
    expect(railHtml).toContain('1200 ms');

    const traceHtml = renderToStaticMarkup(
      <TraceDrawer
        open={true}
        trace={[
          { stage: 1, node: 'normalize', ms: 4, inputSummary: 'raw=10', outputSummary: 'clean=9' },
        ]}
        onClose={vi.fn()}
      />,
    );
    expect(traceHtml).toContain('font-mono');
    expect(traceHtml).toContain('normalize');

    const demoHtml = renderToStaticMarkup(
      <DemoChips open={true} onSelectCase={vi.fn()} onClose={vi.fn()} onOpenTrace={vi.fn()} />,
    );
    expect(demoHtml).toContain('G01');
    expect(demoHtml).toContain('G05');
    expect(demoHtml).toContain('G09');
    expect(demoHtml).toContain('demo-open-trace-btn');

    const emptyListHtml = renderToStaticMarkup(
      <SlipList slips={[]} onReadSlip={vi.fn()} />,
    );
    expect(emptyListHtml).toContain(STRINGS.empty.home);
    expect(emptyListHtml).toContain(STRINGS.home.heroSampleTranscript);

    const dueHtml = renderToStaticMarkup(
      <DueBanner
        pendingTotal={900}
        pendingCount={2}
        dueReminders={[
          {
            slipId: 's1',
            slipNo: 'BP-20261130-001',
            customer: 'Verma ji',
            customerPhone: null,
            amount: 400,
            dueDate: '2026-11-30',
            nudgeText: 'test',
            nudgeWhatsappLink: 'https://wa.me/?text=test',
          },
        ]}
        allReminders={[]}
        onOpenDueList={vi.fn()}
      />,
    );
    expect(dueHtml).toContain('Verma ji');
    expect(dueHtml).toContain('400');

    const micHtml = renderToStaticMarkup(
      <MicButton
        mode="idle"
        micLevel={0.4}
        onPointerDown={vi.fn()}
        onPointerUp={vi.fn()}
        onClick={vi.fn()}
      />,
    );
    expect(micHtml).toContain('min-h-[56px]');

    const flowHtml = renderToStaticMarkup(
      <SpeechBox
        value="Sharma ji capacitor 450"
        flowPendingSubmit={true}
        attachTextarea={() => () => undefined}
        onCancelPending={vi.fn()}
        onSubmitNow={vi.fn()}
        onSwitchToMic={vi.fn()}
      />,
    );
    expect(flowHtml).toContain(STRINGS.voice.flowSending);
    expect(flowHtml).toContain(STRINGS.voice.flowCancel);

    const waveHtml = renderToStaticMarkup(<Waveform level={0.5} active={true} />);
    expect(waveHtml).toContain('<svg');

    const offlineHtml = renderToStaticMarkup(<OfflinePill isOnline={false} />);
    expect(offlineHtml).toContain(STRINGS.offline.pill);

    const toastHtml = renderToStaticMarkup(<Toast message={STRINGS.sent.toast} />);
    expect(toastHtml).toContain(STRINGS.sent.toast);
  });

  it('enforces >=14px text (no text-xs/10-13px) and prefers-reduced-motion in M5 components & CSS', () => {
    const root = process.cwd();
    const css = readFileSync(path.join(root, 'app', 'globals.css'), 'utf8');
    expect(css).toContain('prefers-reduced-motion');

    const compDir = path.join(root, 'components');
    const compFiles = readdirSync(compDir)
      .filter((f) => f.endsWith('.tsx') && f !== 'SpikeConsole.tsx')
      .map((f) => path.join(compDir, f));
    const routeFiles = [
      path.join(root, 'app', 'page.tsx'),
      path.join(root, 'app', 'settings', 'page.tsx'),
      path.join(root, 'app', 'slip', '[id]', 'page.tsx'),
      path.join(root, 'app', 'v', 'page.tsx'),
      path.join(root, 'app', 'impact', 'page.tsx'),
      path.join(root, 'app', 'spike', 'page.tsx'),
    ];
    for (const filePath of [...compFiles, ...routeFiles]) {
      const src = readFileSync(filePath, 'utf8');
      const label = path.relative(root, filePath);
      expect(src, `${label} must not use text-xs`).not.toMatch(/\btext-xs\b/);
      expect(src, `${label} must not use sub-14px arbitrary font`).not.toMatch(
        /text-\[(?:[0-9]|1[0-3])px\]/,
      );
    }
  });
});
