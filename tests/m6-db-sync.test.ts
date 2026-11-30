import { describe, expect, it, vi } from 'vitest';
import goldenCases from '@/data/golden_cases.json';
import { runPipeline } from '@/lib/core/pipeline';
import {
  countPendingOutbox,
  enqueueOutboxItem,
  listAllOutboxItems,
  listPendingOutboxItems,
  recoverStuckOutboxItems,
} from '@/lib/db/outbox';
import {
  allocateNextSlipNoInDb,
  BolParchiDB,
  clearAllDbData,
  createMemoryDbAdapter,
  getAudioRecordFromDb,
  getDueRemindersFromDb,
  getJobAsSlipByIdFromDb,
  getPendingSummaryFromDb,
  getSettingsFromDb,
  getTodayStatsFromDb,
  listJobsAsSlipsFromDb,
  listRemindersFromDb,
  markReminderSettledInDb,
  dismissReminderInDb,
  peekNextSlipNoInDb,
  saveDraftBeforeNetworkToDb,
  saveSentJobToDb,
  saveSettingsInDb,
} from '@/lib/db/schema';
import { formatSlipReadyToast, syncOutbox } from '@/lib/db/sync';
import { STRINGS } from '@/lib/i18n/strings';

const FIXED_NOW = goldenCases._meta.fixedNow; // 2026-11-30T14:30:00+05:30
const SETTINGS = goldenCases._meta.settings;

describe('M6 Dexie Schema, Draft-Before-Network, Outbox, Sync, and Reminders', () => {
  it('defines BolParchiDB with all 6 required tables', () => {
    const db = new BolParchiDB('test-schema-only');
    const tableNames = db.tables.map((t) => t.name).sort();
    expect(tableNames).toEqual([
      'audio',
      'events',
      'jobs',
      'outbox',
      'reminders',
      'settings',
    ]);
  });

  it('persists audio Blob + transcript + draft job row BEFORE network processing', async () => {
    const db = createMemoryDbAdapter();
    const audioBlob = new Blob(['fake-webm-bytes'], { type: 'audio/webm' });

    const saved = await saveDraftBeforeNetworkToDb(db, {
      transcript: goldenCases.cases[0]!.transcript!,
      provider: 'recorded',
      trade: 'ac',
      audioBlobId: 'audio-draft-1',
      audioBlob,
      mimeType: 'audio/webm',
      now: FIXED_NOW,
    });

    expect(saved.audioId).toBe('audio-draft-1');
    const job = await db.jobs.get(saved.jobId);
    expect(job).toBeDefined();
    expect(job?.status).toBe('draft');
    expect(job?.sync).toBe('local_only');
    expect(job?.transcript).toBe(goldenCases.cases[0]!.transcript!);
    expect(job?.audioId).toBe('audio-draft-1');

    const storedAudio = await getAudioRecordFromDb(db, 'audio-draft-1');
    expect(storedAudio).toBeDefined();
    expect(storedAudio?.mimeType).toBe('audio/webm');
    expect(storedAudio?.bytes).toBe(audioBlob.size);
  });

  it('enqueues outbox items in FIFO order, deduplicates per jobId+op, and drains cleanly on online sync', async () => {
    const db = createMemoryDbAdapter();

    // Create 2 offline drafts in order
    const d1 = await saveDraftBeforeNetworkToDb(db, {
      jobId: 'job-1',
      transcript: goldenCases.cases[0]!.transcript!, // Sharma ji (2150)
      provider: 'demo',
      trade: 'ac',
      now: '2026-11-30T14:00:00+05:30',
    });
    await enqueueOutboxItem(db, {
      jobId: d1.jobId,
      op: 'process',
      payload: {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      now: '2026-11-30T14:00:00+05:30',
    });
    // Duplicate enqueue for same jobId must not double-queue
    await enqueueOutboxItem(db, {
      jobId: d1.jobId,
      op: 'process',
      payload: {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      now: '2026-11-30T14:00:01+05:30',
    });

    const d2 = await saveDraftBeforeNetworkToDb(db, {
      jobId: 'job-2',
      transcript: goldenCases.cases[1]!.transcript!, // Ali bhai (330)
      provider: 'demo',
      trade: 'plumber',
      now: '2026-11-30T14:05:00+05:30',
    });
    await enqueueOutboxItem(db, {
      jobId: d2.jobId,
      op: 'process',
      payload: {
        transcript: goldenCases.cases[1]!.transcript!,
        provider: 'demo',
        trade: 'plumber',
      },
      now: '2026-11-30T14:05:00+05:30',
    });

    expect(await countPendingOutbox(db)).toBe(2);
    const job1Queued = await db.jobs.get('job-1');
    expect(job1Queued?.sync).toBe('queued');

    // When still offline -> syncOutbox skips without touching queue
    const offlineSync = await syncOutbox({
      db,
      isOnline: () => false,
      now: () => FIXED_NOW,
    });
    expect(offlineSync.skippedOffline).toBe(true);
    expect(offlineSync.processed).toBe(0);
    expect(await countPendingOutbox(db)).toBe(2);

    // Go online -> drain FIFO and share concurrency lock across parallel calls
    const order: string[] = [];
    const processSpy = vi.fn(async (input) => {
      order.push(input.transcript);
      return runPipeline(input, { now: FIXED_NOW, mode: 'rules', settings: SETTINGS });
    });

    const [resA, resB] = await Promise.all([
      syncOutbox({
        db,
        isOnline: () => true,
        now: () => FIXED_NOW,
        processTranscript: processSpy,
      }),
      syncOutbox({
        db,
        isOnline: () => true,
        now: () => FIXED_NOW,
        processTranscript: processSpy,
      }),
    ]);

    expect(resA).toBe(resB);
    expect(processSpy).toHaveBeenCalledTimes(2);
    expect(order).toEqual([
      goldenCases.cases[0]!.transcript!,
      goldenCases.cases[1]!.transcript!,
    ]);
    expect(resA.synced).toHaveLength(2);
    expect(resA.synced[0]?.customerName).toBe('Sharma ji');
    expect(resA.synced[1]?.customerName).toBe('Verma ji');
    expect(await countPendingOutbox(db)).toBe(0);

    const job1Synced = await db.jobs.get('job-1');
    expect(job1Synced?.sync).toBe('synced');
    expect(job1Synced?.status).toBe('confirmed');
    expect(job1Synced?.slip?.total).toBe(2150);

    expect(formatSlipReadyToast([resA.synced[0]!])).toBe('Slip ready: Sharma ji');
    expect(formatSlipReadyToast(resA.synced)).toBe('Slip ready: Sharma ji (+1)');

    const events = await db.events.list();
    expect(events.filter((e) => e.type === 'offline_saved')).toHaveLength(2);
    expect(events.filter((e) => e.type === 'synced')).toHaveLength(2);
  });

  it('pauses mid-drain if connectivity drops and recovers stale processing items', async () => {
    const db = createMemoryDbAdapter();
    await saveDraftBeforeNetworkToDb(db, {
      jobId: 'job-a',
      transcript: goldenCases.cases[0]!.transcript!,
      provider: 'demo',
      trade: 'ac',
      now: FIXED_NOW,
    });
    await enqueueOutboxItem(db, {
      jobId: 'job-a',
      op: 'process',
      payload: {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      now: FIXED_NOW,
    });
    await saveDraftBeforeNetworkToDb(db, {
      jobId: 'job-b',
      transcript: goldenCases.cases[1]!.transcript!,
      provider: 'demo',
      trade: 'plumber',
      now: FIXED_NOW,
    });
    await enqueueOutboxItem(db, {
      jobId: 'job-b',
      op: 'process',
      payload: {
        transcript: goldenCases.cases[1]!.transcript!,
        provider: 'demo',
        trade: 'plumber',
      },
      now: FIXED_NOW,
    });

    // Simulate item 1 stuck in 'processing' from a crashed tab
    const items = await listAllOutboxItems(db);
    await db.outbox.update(items[0]!.id!, { status: 'processing' });
    expect(await recoverStuckOutboxItems(db, FIXED_NOW)).toBe(1);

    // Online for first call, drops offline right after
    let online = true;
    const res = await syncOutbox({
      db,
      isOnline: () => online,
      now: () => FIXED_NOW,
      processTranscript: async (input) => {
        const out = await runPipeline(input, { now: FIXED_NOW, mode: 'rules' });
        online = false; // drop connectivity mid-flight
        return out;
      },
    });

    expect(res.skippedOffline).toBe(true);
    // Item 1 was reverted to pending because online dropped before commit
    const remaining = await listPendingOutboxItems(db);
    expect(remaining).toHaveLength(2);
  });

  it('handles audio-only offline draft cleanly without spinning outbox forever', async () => {
    const db = createMemoryDbAdapter();
    const blob = new Blob(['audio-only-bytes'], { type: 'audio/webm' });
    const draft = await saveDraftBeforeNetworkToDb(db, {
      jobId: 'job-audio-only',
      transcript: '',
      provider: 'recorded',
      trade: 'ac',
      audioBlobId: 'audio-only-1',
      audioBlob: blob,
      now: FIXED_NOW,
    });
    await enqueueOutboxItem(db, {
      jobId: draft.jobId,
      op: 'process',
      payload: {
        transcript: '',
        provider: 'recorded',
        trade: 'ac',
        audioId: 'audio-only-1',
      },
      now: FIXED_NOW,
    });

    const res = await syncOutbox({
      db,
      isOnline: () => true,
      now: () => FIXED_NOW,
    });
    expect(res.synced).toHaveLength(0);
    expect(await countPendingOutbox(db)).toBe(0);

    const saved = await getJobAsSlipByIdFromDb(db, 'job-audio-only');
    expect(saved?.audioId).toBe('audio-only-1');
    expect(saved?.slip.status).toBe('draft');
  });

  it('manages due/overdue reminders, mark-paid, dismiss, slip numbers, settings, and full wipe', async () => {
    const db = createMemoryDbAdapter();
    const g01 = await runPipeline(
      {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      { now: FIXED_NOW, mode: 'rules', settings: SETTINGS },
    );

    const s1No = await allocateNextSlipNoInDb(db, FIXED_NOW);
    expect(s1No).toBe('BP-20261130-001');
    expect(await peekNextSlipNoInDb(db, FIXED_NOW)).toBe('BP-20261130-002');
    expect(await peekNextSlipNoInDb(db, '2026-12-01T08:00:00+05:30')).toBe('BP-20261201-001');

    // Due today (2026-11-30) and overdue (2026-11-28) and future (2026-12-04)
    await saveSentJobToDb(db, {
      jobId: 'job-due-today',
      slip: { ...g01.slip!, id: 'job-due-today', slipNo: s1No, customer: { name: 'Verma ji', phone: null } },
      built: g01.built,
      reminder: {
        slipId: 'job-due-today',
        customer: 'Verma ji',
        customerPhone: null,
        amount: 500,
        dueDate: '2026-11-30',
        nudgeText: 'Namaste Verma ji',
        nudgeWhatsappLink: 'https://wa.me/?text=verma',
      },
      now: FIXED_NOW,
    });

    const s2No = await allocateNextSlipNoInDb(db, FIXED_NOW);
    await saveSentJobToDb(db, {
      jobId: 'job-future',
      slip: { ...g01.slip!, id: 'job-future', slipNo: s2No, customer: { name: 'Sharma ji', phone: null } },
      built: g01.built,
      reminder: {
        slipId: 'job-future',
        customer: 'Sharma ji',
        customerPhone: null,
        amount: 400,
        dueDate: '2026-12-04',
        nudgeText: 'Namaste Sharma ji',
        nudgeWhatsappLink: 'https://wa.me/?text=sharma',
      },
      now: FIXED_NOW,
    });

    const due = await getDueRemindersFromDb(db, FIXED_NOW);
    expect(due).toHaveLength(1);
    expect(due[0]?.customer).toBe('Verma ji');
    expect(due[0]?.amount).toBe(500);

    const summary = await getPendingSummaryFromDb(db);
    expect(summary).toEqual({ totalPending: 900, customerCount: 2 });

    const todayStats = await getTodayStatsFromDb(db, FIXED_NOW);
    expect(todayStats.slipCount).toBe(2);
    expect(todayStats.totalAmount).toBe(4300);

    // Dismiss future reminder (when it becomes due on Dec 4) -> dismissed hides due banner, keeps pending
    await dismissReminderInDb(db, 'job-future', '2026-12-04T09:00:00+05:30');
    expect(await getDueRemindersFromDb(db, '2026-12-04T09:00:00+05:30')).toHaveLength(1); // only Verma ji still due

    // Mark Verma ji paid -> settled clears both due banner & pending total
    await markReminderSettledInDb(db, 'job-due-today', FIXED_NOW);
    expect(await getDueRemindersFromDb(db, FIXED_NOW)).toHaveLength(0);
    expect(await getPendingSummaryFromDb(db)).toEqual({
      totalPending: 400,
      customerCount: 1,
    });
    const updatedJob = await getJobAsSlipByIdFromDb(db, 'job-due-today');
    expect(updatedJob?.slip.pending?.amount).toBe(0);
    expect(updatedJob?.reminder).toBeUndefined();
    expect(updatedJob?.built).toBeUndefined();

    // Settings persistence
    const savedSettings = await saveSettingsInDb(db, {
      ...(await getSettingsFromDb(db)),
      workerName: 'Mahesh',
      inputMode: 'flowfield',
    });
    expect(savedSettings.workerName).toBe('Mahesh');
    expect((await getSettingsFromDb(db)).inputMode).toBe('flowfield');

    // Wipe all 6 tables ("Sab delete karo")
    await clearAllDbData(db);
    expect(await listJobsAsSlipsFromDb(db)).toHaveLength(0);
    expect(await listRemindersFromDb(db)).toHaveLength(0);
    expect(await listAllOutboxItems(db)).toHaveLength(0);
    expect(await db.audio.list()).toHaveLength(0);
    expect(await db.events.list()).toHaveLength(0);
    expect((await getSettingsFromDb(db)).workerName).toBe('Ramesh');
    expect(STRINGS.offline.slipReadyToast).toContain('{customer}');
  });

  it('normalizes synced reminder.slipId, distinguishes needs_input toast, and drains items enqueued mid-sync', async () => {
    const db = createMemoryDbAdapter();
    await saveDraftBeforeNetworkToDb(db, {
      jobId: 'job-mid-1',
      transcript: goldenCases.cases[0]!.transcript!,
      provider: 'demo',
      trade: 'ac',
      now: FIXED_NOW,
    });
    await enqueueOutboxItem(db, {
      jobId: 'job-mid-1',
      op: 'process',
      payload: {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      now: FIXED_NOW,
    });

    let enqueuedMid = false;
    const res = await syncOutbox({
      db,
      isOnline: () => true,
      now: () => FIXED_NOW,
      processTranscript: async (input) => {
        if (!enqueuedMid) {
          enqueuedMid = true;
          await saveDraftBeforeNetworkToDb(db, {
            jobId: 'job-mid-2',
            transcript: goldenCases.cases[2]!.transcript!, // G03 missing price -> needs_input
            provider: 'demo',
            trade: 'electrician',
            now: FIXED_NOW,
          });
          await enqueueOutboxItem(db, {
            jobId: 'job-mid-2',
            op: 'process',
            payload: {
              transcript: goldenCases.cases[2]!.transcript!,
              provider: 'demo',
              trade: 'electrician',
            },
            now: FIXED_NOW,
          });
        }
        return runPipeline(input, { now: FIXED_NOW, mode: 'rules', settings: SETTINGS });
      },
    });

    expect(res.synced).toHaveLength(2);
    expect(await countPendingOutbox(db)).toBe(0);

    const job1 = await db.jobs.get('job-mid-1');
    expect(job1?.reminder?.slipId).toBe('job-mid-1');

    const job2 = await db.jobs.get('job-mid-2');
    expect(job2?.status).toBe('needs_input');

    // Toast ignores needs_input for "Slip ready" count, or announces "Check karo" when only needs_input synced
    expect(formatSlipReadyToast(res.synced)).toBe('Slip ready: Sharma ji');
    expect(formatSlipReadyToast([res.synced[1]!])).toBe(
      STRINGS.offline.slipNeedsCheckToast.replace('{customer}', res.synced[1]!.customerName),
    );
  });
});
