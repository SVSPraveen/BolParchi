import { readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import goldenCases from '@/data/golden_cases.json';
import { runPipeline } from '@/lib/core/pipeline';
import { enqueueOutboxItem } from '@/lib/db/outbox';
import {
  createMemoryDbAdapter,
  getJobAsSlipByIdFromDb,
  logMetricEventToDb,
  saveDraftBeforeNetworkToDb,
  saveSentJobToDb,
} from '@/lib/db/schema';
import { syncOutbox } from '@/lib/db/sync';
import { STRINGS } from '@/lib/i18n/strings';
import {
  computeImpactMetrics,
  createSessionTelemetryTracker,
  disableDemoImpactData,
  enableDemoImpactData,
  generateSeeded60DayEvents,
  getImpactDemoMode,
  logMetricEvent,
  METRIC_EVENT_NAMES,
  sanitizeTelemetryData,
} from '@/lib/metrics/events';
import { createVoiceSessionDriver } from '@/lib/voice/session-machine';
import { ImpactView } from '@/components/ImpactView';
import { TraceDrawer } from '@/components/TraceDrawer';

const FIXED_NOW = goldenCases._meta.fixedNow; // 2026-11-30T14:30:00+05:30
const SETTINGS = goldenCases._meta.settings;

describe('M7 Telemetry Events, PII Sanitization, Impact Metrics, and Demo Toggle', () => {
  it('supports all 12 required event names and strips customer PII before persistence', async () => {
    expect(METRIC_EVENT_NAMES).toEqual([
      'capture_started',
      'capture_ended',
      'stage_done',
      'noisy_retry',
      'question_asked',
      'check_spoken',
      'check_result',
      'fix_applied',
      'keyboard_edit',
      'slip_sent',
      'offline_saved',
      'synced',
    ]);

    const sanitized = sanitizeTelemetryData({
      customerName: 'Sharma ji',
      customerPhone: '+91 9876543210',
      phone: '9876543210',
      transcript: 'secret transcript',
      note: 'Call 9876543210 tomorrow',
      total: 2150,
      trade: 'ac',
    });

    expect(sanitized).not.toHaveProperty('customerName');
    expect(sanitized).not.toHaveProperty('customerPhone');
    expect(sanitized).not.toHaveProperty('phone');
    expect(sanitized).not.toHaveProperty('transcript');
    expect(String(sanitized.note)).not.toContain('9876543210');
    expect(sanitized.total).toBe(2150);
    expect(sanitized.trade).toBe('ac');

    const db = createMemoryDbAdapter();
    for (const type of METRIC_EVENT_NAMES) {
      await logMetricEvent(db, {
        type,
        ts: FIXED_NOW,
        sessionId: 'sess-1',
        slipId: 'slip-1',
        data: {
          customerName: 'Sharma ji',
          phone: '9876543210',
          trade: 'ac',
        },
      });
    }

    const stored = await db.events.list();
    expect(stored).toHaveLength(12);
    expect(stored.map((e) => e.type)).toEqual([...METRIC_EVENT_NAMES]);
    for (const row of stored) {
      const serialized = JSON.stringify(row);
      expect(serialized).not.toContain('Sharma ji');
      expect(serialized).not.toContain('9876543210');
    }
  });

  it('never stores customer names or phones in synced / slip_sent DB events', async () => {
    const db = createMemoryDbAdapter();
    const g01 = await runPipeline(
      {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      { now: FIXED_NOW, mode: 'rules', settings: SETTINGS },
    );

    await saveDraftBeforeNetworkToDb(db, {
      jobId: 'job-pii-1',
      transcript: goldenCases.cases[0]!.transcript!,
      provider: 'demo',
      trade: 'ac',
      now: FIXED_NOW,
    });
    await enqueueOutboxItem(db, {
      jobId: 'job-pii-1',
      op: 'process',
      payload: {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      sessionId: 'sess-offline-1',
      now: FIXED_NOW,
    });
    await syncOutbox({
      db,
      isOnline: () => true,
      now: () => FIXED_NOW,
      processTranscript: async () => g01,
    });

    await saveSentJobToDb(db, {
      jobId: 'job-pii-1',
      slip: {
        ...g01.slip!,
        id: 'job-pii-1',
        customer: { name: 'Sharma ji', phone: '9811122233' },
      },
      built: g01.built,
      sessionId: 'sess-offline-1',
      durationMs: 42_000,
      keyboardEdits: 0,
      now: FIXED_NOW,
    });

    const events = await db.events.list();
    const types = events.map((e) => e.type);
    expect(types).toContain('offline_saved');
    expect(types).toContain('stage_done');
    expect(types).toContain('synced');
    expect(types).toContain('slip_sent');

    for (const ev of events) {
      const json = JSON.stringify(ev);
      expect(json).not.toContain('Sharma ji');
      expect(json).not.toContain('9811122233');
    }
  });

  it('computes the three pilot metrics and observed p50 latencies accurately', async () => {
    const db = createMemoryDbAdapter();

    // Empty state
    const emptyMetrics = computeImpactMetrics([], { now: FIXED_NOW });
    expect(emptyMetrics.hasData).toBe(false);
    expect(emptyMetrics.sentWithin2MinZeroKeyboardPct).toBeNull();
    expect(emptyMetrics.firstTryCheckPassPct).toBeNull();
    expect(emptyMetrics.jobsPerWeek).toBeNull();
    expect(emptyMetrics.p50StageMs).toBeNull();
    expect(emptyMetrics.p50EndToCheckMs).toBeNull();

    // Build 5 started sessions over the last 7 days:
    // s1: fast (<2m), 0 keyboard, first-try pass
    // s2: fast (<2m), 0 keyboard, first-try pass
    // s3: fast (<2m), 0 keyboard, fix then pass (NOT first-try pass)
    // s4: slow (>2m), 0 keyboard, first-try pass
    // s5: fast (<2m), 1 keyboard edit, first-try pass
    const sessions = [
      { id: 's1', dur: 28_000, kb: 0, firstTry: true, stageMs: 320, checkMs: 1400 },
      { id: 's2', dur: 45_000, kb: 0, firstTry: true, stageMs: 410, checkMs: 1700 },
      { id: 's3', dur: 65_000, kb: 0, firstTry: false, stageMs: 520, checkMs: 2100 },
      { id: 's4', dur: 150_000, kb: 0, firstTry: true, stageMs: 380, checkMs: 1600 },
      { id: 's5', dur: 55_000, kb: 1, firstTry: true, stageMs: 900, checkMs: 2900 },
    ];

    for (const s of sessions) {
      await logMetricEvent(db, {
        type: 'capture_started',
        ts: '2026-11-29T10:00:00+05:30',
        sessionId: s.id,
      });
      await logMetricEvent(db, {
        type: 'stage_done',
        ts: '2026-11-29T10:00:01+05:30',
        sessionId: s.id,
        data: { totalMs: s.stageMs },
      });
      await logMetricEvent(db, {
        type: 'check_spoken',
        ts: '2026-11-29T10:00:02+05:30',
        sessionId: s.id,
        data: { speakId: 's01-check', isFirstTry: true, endToCheckMs: s.checkMs },
      });
      if (!s.firstTry) {
        await logMetricEvent(db, {
          type: 'check_result',
          ts: '2026-11-29T10:00:10+05:30',
          sessionId: s.id,
          data: { outcome: 'fix', passed: false, firstTry: false, attempt: 1 },
        });
        await logMetricEvent(db, {
          type: 'fix_applied',
          ts: '2026-11-29T10:00:15+05:30',
          sessionId: s.id,
          data: { intent: 'fix.set_amount', source: 'voice' },
        });
        await logMetricEvent(db, {
          type: 'check_result',
          ts: '2026-11-29T10:00:20+05:30',
          sessionId: s.id,
          data: { outcome: 'pass', passed: true, firstTry: false, attempt: 2 },
        });
      } else {
        await logMetricEvent(db, {
          type: 'check_result',
          ts: '2026-11-29T10:00:10+05:30',
          sessionId: s.id,
          data: { outcome: 'pass', passed: true, firstTry: true, attempt: 1 },
        });
      }
      if (s.kb > 0) {
        await logMetricEvent(db, {
          type: 'keyboard_edit',
          ts: '2026-11-29T10:00:25+05:30',
          sessionId: s.id,
          data: { source: 'speech_box' },
        });
      }
      await logMetricEvent(db, {
        type: 'slip_sent',
        ts: '2026-11-29T10:01:00+05:30',
        sessionId: s.id,
        slipId: `slip-${s.id}`,
        data: { durationMs: s.dur, keyboardEdits: s.kb, total: 2150 },
      });
    }

    const metrics = computeImpactMetrics(await db.events.list(), { now: FIXED_NOW });
    expect(metrics.hasData).toBe(true);
    // 3 qualifying (s1, s2, s3) out of 5 started = 60%
    expect(metrics.sentWithin2MinZeroKeyboardPct).toBe(60);
    expect(metrics.qualifyingSentCount).toBe(3);
    expect(metrics.startedSessions).toBe(5);
    // 4 first-try passes (s1, s2, s4, s5) out of 5 sessions = 80%
    expect(metrics.firstTryCheckPassPct).toBe(80);
    expect(metrics.checksEvaluated).toBe(5);
    expect(metrics.firstTryPasses).toBe(4);
    // All 5 sent within 7 days
    expect(metrics.jobsPerWeek).toBe(5);
    expect(metrics.last7DaysJobs).toBe(5);
    // Sorted stageMs: [320, 380, 410, 520, 900] -> median 410
    expect(metrics.p50StageMs).toBe(410);
    // Sorted checkMs: [1400, 1600, 1700, 2100, 2900] -> median 1700
    expect(metrics.p50EndToCheckMs).toBe(1700);
  });

  it('seeds 60-day demo data cleanly, isolates from real events, and restores real metrics on toggle off', async () => {
    const db = createMemoryDbAdapter();

    // Real user event before demo toggle
    await logMetricEvent(db, {
      type: 'capture_started',
      ts: FIXED_NOW,
      sessionId: 'real-1',
    });
    await logMetricEvent(db, {
      type: 'check_result',
      ts: FIXED_NOW,
      sessionId: 'real-1',
      data: { outcome: 'pass', passed: true, firstTry: true, attempt: 1 },
    });
    await logMetricEvent(db, {
      type: 'slip_sent',
      ts: FIXED_NOW,
      sessionId: 'real-1',
      slipId: 'real-slip-1',
      data: { durationMs: 32_000, keyboardEdits: 0, total: 1200 },
    });

    const seededOnly = generateSeeded60DayEvents(FIXED_NOW);
    expect(seededOnly.length).toBeGreaterThan(200);
    expect(seededOnly.every((e) => e.seeded === true)).toBe(true);
    const seededTypes = new Set(seededOnly.map((e) => e.type));
    for (const name of METRIC_EVENT_NAMES) {
      expect(seededTypes.has(name)).toBe(true);
    }

    // Enable demo toggle
    await enableDemoImpactData(db, FIXED_NOW);
    expect(await getImpactDemoMode(db)).toBe(true);

    const demoEvents = await db.events.list();
    const demoMetrics = computeImpactMetrics(demoEvents, {
      now: FIXED_NOW,
      demoMode: true,
    });
    expect(demoMetrics.isDemoData).toBe(true);
    expect(demoMetrics.realEventCount).toBe(3);
    expect(demoMetrics.seededEventCount).toBe(seededOnly.length);
    expect(demoMetrics.sentWithin2MinZeroKeyboardPct).toBeGreaterThanOrEqual(70);
    expect(demoMetrics.firstTryCheckPassPct).toBeGreaterThanOrEqual(80);
    expect(demoMetrics.jobsPerWeek).toBeGreaterThanOrEqual(15);
    expect(demoMetrics.p50EndToCheckMs).not.toBeNull();
    expect(demoMetrics.p50EndToCheckMs!).toBeLessThanOrEqual(4000);

    // Disable demo toggle -> real events restored untouched
    await disableDemoImpactData(db, FIXED_NOW);
    expect(await getImpactDemoMode(db)).toBe(false);

    const afterDisable = await db.events.list();
    expect(afterDisable).toHaveLength(3);
    expect(afterDisable.every((e) => !e.seeded)).toBe(true);

    const restoredMetrics = computeImpactMetrics(afterDisable, {
      now: FIXED_NOW,
      demoMode: false,
    });
    expect(restoredMetrics.isDemoData).toBe(false);
    expect(restoredMetrics.sentWithin2MinZeroKeyboardPct).toBe(100);
    expect(restoredMetrics.firstTryCheckPassPct).toBe(100);
    expect(restoredMetrics.jobsPerWeek).toBe(1);
    expect(restoredMetrics.totalSentJobs).toBe(1);
  });

  it('renders ImpactView with all three target lines, Demo data label, switch, and >=14px / >=56px invariants', () => {
    const seeded = generateSeeded60DayEvents(FIXED_NOW);
    const demoMetrics = computeImpactMetrics(seeded, {
      now: FIXED_NOW,
      demoMode: true,
    });

    const html = renderToStaticMarkup(
      <ImpactView
        metrics={demoMetrics}
        demoEnabled={true}
        loading={false}
        toggling={false}
        onToggleDemo={vi.fn()}
      />,
    );

    expect(html).toContain(STRINGS.impact.title);
    expect(html).toContain(STRINGS.impact.demoBadge);
    expect(html).toContain(STRINGS.impact.demoToggleLabel);
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('70%');
    expect(html).toContain('80%');
    expect(html).toContain('15');
    expect(html).toContain('min-h-[56px]');
    expect(html).toContain('tabular-nums');

    const root = process.cwd();
    const filesToCheck = [
      path.join(root, 'components', 'ImpactView.tsx'),
      path.join(root, 'app', 'impact', 'page.tsx'),
    ];
    for (const filePath of filesToCheck) {
      const src = readFileSync(filePath, 'utf8');
      const label = path.relative(root, filePath);
      expect(src, `${label} must not use text-xs`).not.toMatch(/\btext-xs\b/);
      expect(src, `${label} must not use sub-14px font`).not.toMatch(
        /text-\[(?:[0-9]|1[0-3])px\]/,
      );
    }

    const swSrc = readFileSync(path.join(root, 'public', 'sw.js'), 'utf8');
    expect(swSrc).toMatch(/APP_SHELL_URLS[\s\S]*'\/impact'/);

    const traceHtml = renderToStaticMarkup(
      <TraceDrawer
        open={true}
        trace={[
          { stage: 1, node: 'normalize', ms: 4, inputSummary: 'a', outputSummary: 'b' },
          { stage: 2, node: 'clerk', ms: 210, inputSummary: 'c', outputSummary: 'd' },
        ]}
        onClose={vi.fn()}
      />,
    );
    expect(traceHtml).toContain('214 ms');
  });

  it('tracks real voice session transitions cleanly across TTS_ENDED, voice fix, ask+chip, noisy_retry, and keyboard edit', async () => {
    vi.useFakeTimers();
    try {
      const db = createMemoryDbAdapter();
      const tracker = createSessionTelemetryTracker((p = 'id') => `${p}-${Math.random()}`);
      let mockNowMs = Date.parse(FIXED_NOW);

      let slipSeq = 0;
      const driver = createVoiceSessionDriver({
        initialState: { provider: 'demo', trade: 'ac', settings: SETTINGS, isOnline: true },
        processTranscript: async (input) =>
          runPipeline(input, { now: FIXED_NOW, mode: 'rules', settings: SETTINGS }),
        openWhatsApp: () => true,
        saveSentJob: async ({ slip }) => {
          slipSeq += 1;
          const snap = tracker.getSnapshot();
          await saveSentJobToDb(db, {
            jobId: `job-live-${slipSeq}`,
            slip: { ...slip, id: `job-live-${slipSeq}` },
            sessionId: snap?.sessionId,
            durationMs: snap ? mockNowMs - snap.captureStartedAt : 1000,
            keyboardEdits: snap?.keyboardEdits ?? 0,
            now: FIXED_NOW,
          });
        },
      });

      let prev = driver.getState();
      driver.subscribe((next) => {
        const events = tracker.onTransition(prev, next, mockNowMs, 'slip-live');
        prev = next;
        for (const ev of events) {
          void logMetricEvent(db, { ...ev, ts: FIXED_NOW });
        }
      });

      // 1) Happy path G01 with TTS_ENDED before CONFIRM_TAPPED -> MUST be 1 check_spoken & 100% first-try pass
      driver.getDemoAdapter().triggerCase('G01');
      mockNowMs += 1500;
      await vi.advanceTimersByTimeAsync(0);
      expect(driver.getState().status).toBe('confirming');
      const speakId1 = driver.getState().ttsSpeakId!;
      driver.dispatch({ type: 'TTS_ENDED', id: speakId1, reason: 'ended' });
      await vi.advanceTimersByTimeAsync(350);
      expect(driver.getState().status).toBe('awaiting_reply');

      mockNowMs += 5000;
      driver.dispatch({ type: 'CONFIRM_TAPPED' });
      await vi.advanceTimersByTimeAsync(0);
      expect(driver.getState().status).toBe('sent');
      driver.dispatch({ type: 'RESET' });

      // 2) Voice fix path: G01 -> FIX_TAPPED -> "Service 600 karo" -> confirm -> NOT first-try pass
      mockNowMs += 10_000;
      driver.getDemoAdapter().triggerCase('G01');
      mockNowMs += 1200;
      await vi.advanceTimersByTimeAsync(0);
      driver.dispatch({ type: 'FIX_TAPPED' });
      driver.dispatch({ type: 'STT_FINAL', text: 'Service 600 karo', provider: 'webspeech' });
      mockNowMs += 300;
      await vi.advanceTimersByTimeAsync(0);
      expect(driver.getState().status).toBe('confirming');
      driver.dispatch({ type: 'CONFIRM_TAPPED' });
      await vi.advanceTimersByTimeAsync(0);
      driver.dispatch({ type: 'RESET' });

      // 3) Ask + Chip path (G05 magnitude slip) + keyboard edit before FLOW_TEXT_INPUT
      const preKb = tracker.recordKeyboardEdit(driver.getState().status);
      expect(preKb).toBeNull();
      driver.dispatch({
        type: 'FLOW_TEXT_INPUT',
        text: goldenCases.cases.find((c) => c.id === 'G05')!.transcript!,
      });
      await vi.advanceTimersByTimeAsync(2000);
      expect(driver.getState().status).toBe('asking');
      tracker.setInputSource('chip');
      driver.dispatch({ type: 'CHIP_SELECTED', text: '450' });
      await vi.advanceTimersByTimeAsync(0);
      expect(driver.getState().status).toBe('confirming');
      driver.dispatch({ type: 'CONFIRM_TAPPED' });
      await vi.advanceTimersByTimeAsync(0);
      driver.dispatch({ type: 'RESET' });

      // 4) Noisy retry path (G09)
      driver.getDemoAdapter().triggerCase('G09');
      await vi.advanceTimersByTimeAsync(0);
      expect(driver.getState().status).toBe('noisy_retry');

      driver.dispose();
      await vi.advanceTimersByTimeAsync(0);

      const allEvents = await db.events.list();
      const checkSpokenCount = allEvents.filter((e) => e.type === 'check_spoken').length;
      // Session 1: 1 check_spoken; Session 2: 2 check_spoken (s01 + s07); Session 3: 1 check_spoken = 4 total
      expect(checkSpokenCount).toBe(4);
      expect(allEvents.some((e) => e.type === 'question_asked')).toBe(true);
      expect(allEvents.some((e) => e.type === 'fix_applied')).toBe(true);
      expect(allEvents.some((e) => e.type === 'noisy_retry')).toBe(true);
      expect(allEvents.some((e) => e.type === 'keyboard_edit')).toBe(true);

      const metrics = computeImpactMetrics(allEvents, { now: FIXED_NOW });
      // Session 1 passed first try, Session 2 fixed (not first try), Session 3 passed first try -> 2/3 = 67%
      expect(metrics.checksEvaluated).toBe(3);
      expect(metrics.firstTryPasses).toBe(2);
      expect(metrics.firstTryCheckPassPct).toBe(67);
      // Session 1 & 2 sent with 0 keyboard edits; Session 3 had 1 keyboard edit; Session 4 abandoned -> 2/4 = 50%
      expect(metrics.startedSessions).toBe(4);
      expect(metrics.qualifyingSentCount).toBe(2);
      expect(metrics.sentWithin2MinZeroKeyboardPct).toBe(50);
      // Only Session 1 & Session 2 initial s01-check record endToCheckMs (s07-fixed & post-question checks excluded)
      expect(metrics.checkLatencySampleCount).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hardens PII sanitization in logMetricEventToDb, offline->sync->detail session correlation, invalid ts, and tracker resets', async () => {
    const db = createMemoryDbAdapter();

    // 1) Direct logMetricEventToDb sanitizes PII even without logMetricEvent wrapper
    await logMetricEventToDb(db, {
      type: 'synced',
      ts: FIXED_NOW,
      slipId: 'job-direct-1',
      data: {
        customerName: 'Verma ji',
        nested: { customerPhone: '9876543210', info: 'Call +91 9876543210' },
        total: 1200,
      },
    });
    const directRow = (await db.events.list())[0]!;
    expect(JSON.stringify(directRow)).not.toContain('Verma ji');
    expect(JSON.stringify(directRow)).not.toContain('9876543210');
    expect(directRow.data?.total).toBe(1200);

    // 2) Offline -> Outbox -> Sync -> Slip Detail keeps sessionId & does NOT double-count startedSessions
    const corrDb = createMemoryDbAdapter();
    const g01 = await runPipeline(
      { transcript: goldenCases.cases[0]!.transcript!, provider: 'demo', trade: 'ac' },
      { now: FIXED_NOW, mode: 'rules', settings: SETTINGS },
    );
    await logMetricEvent(corrDb, {
      type: 'capture_started',
      ts: FIXED_NOW,
      sessionId: 'sess-off-1',
      slipId: 'job-off-1',
      data: { provider: 'webspeech', trade: 'ac' },
    });
    await saveDraftBeforeNetworkToDb(corrDb, {
      jobId: 'job-off-1',
      sessionId: 'sess-off-1',
      transcript: goldenCases.cases[0]!.transcript!,
      provider: 'webspeech',
      trade: 'ac',
      now: FIXED_NOW,
    });
    await enqueueOutboxItem(corrDb, {
      jobId: 'job-off-1',
      sessionId: 'sess-off-1',
      op: 'process',
      payload: {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'webspeech',
        trade: 'ac',
      },
      now: FIXED_NOW,
    });
    await syncOutbox({
      db: corrDb,
      isOnline: () => true,
      now: () => FIXED_NOW,
      processTranscript: async () => g01,
    });
    const savedRec = await getJobAsSlipByIdFromDb(corrDb, 'job-off-1');
    expect(savedRec?.sessionId).toBe('sess-off-1');
    expect(savedRec?.createdAt).toBe(FIXED_NOW);

    // Even if slip_sent omits sessionId (only slipId), slipId->sessionId mapping avoids double-counting
    await saveSentJobToDb(corrDb, {
      jobId: 'job-off-1',
      slip: { ...g01.slip!, id: 'job-off-1' },
      built: g01.built,
      durationMs: 45_000,
      keyboardEdits: 0,
      now: FIXED_NOW,
    });
    const corrEvents = await corrDb.events.list();
    expect(corrEvents.find((e) => e.type === 'synced')?.sessionId).toBe('sess-off-1');
    const corrMetrics = computeImpactMetrics(corrEvents, { now: FIXED_NOW });
    expect(corrMetrics.startedSessions).toBe(1);
    expect(corrMetrics.qualifyingSentCount).toBe(1);
    expect(corrMetrics.sentWithin2MinZeroKeyboardPct).toBe(100);

    // 3) Invalid timestamp in slip_sent does not corrupt jobsPerWeek to 0
    const badTsMetrics = computeImpactMetrics(
      [
        { type: 'slip_sent', ts: 'not-a-date', slipId: 'bad-1', data: { durationMs: 10_000 } },
        { type: 'slip_sent', ts: FIXED_NOW, slipId: 'good-1', data: { durationMs: 10_000 } },
      ],
      { now: FIXED_NOW },
    );
    expect(badTsMetrics.jobsPerWeek).toBe(2);

    // 4) Tracker resets pendingKeyboardEdit on non-flow capture & resets lastInputSource after chip fix
    const tracker = createSessionTelemetryTracker((p = 'id') => `${p}-1`);
    tracker.recordKeyboardEdit('idle');
    const wsStart = tracker.onTransition(
      { ...createVoiceSessionDriver().getState(), status: 'idle', provider: 'webspeech' },
      { ...createVoiceSessionDriver().getState(), status: 'listening', provider: 'webspeech' },
      1000,
      'job-ws-1',
    );
    expect(wsStart.some((e) => e.type === 'keyboard_edit')).toBe(false);
    expect(tracker.getSnapshot()?.keyboardEdits).toBe(0);

    // Chip fix -> resets lastInputSource back to 'voice' for subsequent voice fix
    tracker.setInputSource('chip');
    const baseState = createVoiceSessionDriver().getState();
    const chipFixEvents = tracker.onTransition(
      { ...baseState, status: 'fixing' },
      {
        ...baseState,
        status: 'confirming',
        ttsSpeakId: 's07-fixed',
        lastIntent: { intent: 'answer', raw: '450', cleaned: '450', amount: 450 },
      },
      2000,
      'job-ws-1',
    );
    expect(chipFixEvents.find((e) => e.type === 'fix_applied')?.data?.source).toBe('chip');
    const voiceFixEvents = tracker.onTransition(
      { ...baseState, status: 'fixing' },
      {
        ...baseState,
        status: 'confirming',
        ttsSpeakId: 's07-fixed-2',
        lastIntent: {
          intent: 'fix.set_amount',
          raw: 'Service 600 karo',
          cleaned: 'service 600 karo',
          itemName: 'Service',
          amount: 600,
        },
      },
      3000,
      'job-ws-1',
    );
    expect(voiceFixEvents.find((e) => e.type === 'fix_applied')?.data?.source).toBe('voice');
  });
});
