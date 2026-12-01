import { readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolvePatchViaLLM } from '@/app/api/patch/route';
import goldenCases from '@/data/golden_cases.json';
import { runPipeline } from '@/lib/core/pipeline';
import { cleanTranscript } from '@/lib/core/stage1-clean';
import { postProcessClerkOutput } from '@/lib/core/stage2-extract';
import { ruleExtract } from '@/lib/core/stage2-rules';
import type { ClerkExtractionOutput } from '@/lib/core/types';
import { enqueueOutboxItem } from '@/lib/db/outbox';
import {
  createMemoryDbAdapter,
  deleteDraftJobInDb,
  deleteTransientDraftIfUnqueuedInDb,
  saveDraftBeforeNetworkToDb,
} from '@/lib/db/schema';
import { vibratePattern } from '@/lib/voice/device';
import { ReceiptCard } from '@/components/ReceiptCard';
import { ReceiptRow } from '@/components/ReceiptRow';
import { SlipList } from '@/components/SlipList';
import { Toast } from '@/components/Toast';

const FIXED_NOW = goldenCases._meta.fixedNow; // 2026-11-30T14:30:00+05:30 (Monday)
const SETTINGS = goldenCases._meta.settings;

describe('Audit fixes & upgrade verification', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('1. Clears ungrounded statedTotal, paidNow, and pending.amount in postProcessClerkOutput without faking total_conflict', async () => {
    const cleaned = cleanTranscript({ transcript: 'Sharma ji, capacitor 450, service 500', trade: 'ac' });
    const raw: ClerkExtractionOutput = {
      customerName: 'Sharma ji',
      place: null,
      vehicle: null,
      items: [
        { name: 'Capacitor', kind: 'part', qty: 1, amount: 450, sourceText: 'capacitor 450' },
        { name: 'Service charge', kind: 'labor', qty: 1, amount: 500, sourceText: 'service 500' },
      ],
      statedTotal: 9999,
      paidNow: 777,
      pending: { amount: 888, dueText: 'Friday', sourceText: 'Friday ko' },
      warranty: null,
      customerPhone: null,
      notes: null,
    };

    const extracted = postProcessClerkOutput(raw, cleaned, {
      now: FIXED_NOW,
      trade: 'ac',
    });

    expect(extracted.flags).toContain('amount_not_in_transcript');
    expect(extracted.statedTotal).toBeNull();
    expect(extracted.paidNow).toBeNull();
    expect(extracted.pending?.amount).toBeNull();
    expect(extracted.pending?.dueDate).toBe('2026-12-04');

    // Stage 3 must NOT emit a bogus total_conflict or pending_gt_total
    const res = await runPipeline(
      { transcript: 'Sharma ji, capacitor 450, service 500', provider: 'demo', trade: 'ac' },
      { now: FIXED_NOW, mode: 'rules', settings: SETTINGS },
    );
    expect(res.slip?.total).toBe(950);
    expect(res.slip?.flags).not.toContain('total_conflict');
  });

  it('2a. Handles Devanagari partial payment & "बाकी कल" in ruleExtract and postProcessClerkOutput without inventing "मिल गया" item', async () => {
    const transcript =
      'रमेश जी फ्लैट 202, एसी गैस भराई 1200, सर्विस 500, ५०० मिल गया बाकी कल';
    const res = await runPipeline(
      { transcript, provider: 'webspeech', trade: 'ac', lang: 'hi-IN' },
      { now: FIXED_NOW, mode: 'rules', settings: SETTINGS },
    );

    const slip = res.slip!;
    expect(slip.items.map((i) => i.name)).not.toContain('मिल गया');
    expect(slip.items.length).toBe(2);
    expect(slip.total).toBe(1700);
    expect(slip.paid).toBe(500);
    expect(slip.pending?.amount).toBe(1200);
    expect(slip.pending?.dueDate).toBe('2026-12-01');

    // Also verify postProcessClerkOutput recovers "बाकी कल" dueDate even if Clerk omitted pending
    const cleaned = cleanTranscript({ transcript, trade: 'ac' });
    const clerkExtracted = postProcessClerkOutput(
      {
        customerName: 'रमेश जी',
        place: 'फ्लैट 202',
        vehicle: null,
        items: [
          { name: 'Gas top-up', kind: 'consumable', qty: 1, amount: 1200, sourceText: 'गैस भराई 1200' },
          { name: 'Service charge', kind: 'labor', qty: 1, amount: 500, sourceText: 'सर्विस 500' },
        ],
        statedTotal: null,
        paidNow: 500,
        pending: null,
        warranty: null,
        customerPhone: null,
        notes: null,
      },
      cleaned,
      { now: FIXED_NOW, trade: 'ac' },
    );
    expect(clerkExtracted.paidNow).toBe(500);
    expect(clerkExtracted.pending?.dueDate).toBe('2026-12-01');

    // Check Devanagari "परसों" matra/anusvara preservation
    const parsoRule = ruleExtract(
      cleanTranscript({ transcript: 'Verma ji, MCB 300, बाकी परसों', trade: 'electrician' }),
      { now: FIXED_NOW, trade: 'electrician' },
    );
    expect(parsoRule.pending?.dueDate).toBe('2026-12-02');
  });

  it('2b. Collapses compound phrases ("split AC service charge 500", "pipe fitting 450") without bogus missing_price', async () => {
    const acRes = await runPipeline(
      {
        transcript: 'Sharma ji, split AC service charge 500',
        provider: 'demo',
        trade: 'ac',
      },
      { now: FIXED_NOW, mode: 'rules', settings: SETTINGS },
    );
    expect(acRes.exit).toBe('ready');
    expect(acRes.slip?.items).toHaveLength(1);
    expect(acRes.slip?.items[0]).toMatchObject({ name: 'Service charge', amount: 500 });

    const plumberRes = await runPipeline(
      {
        transcript: 'Rao ji, pipe fitting 450',
        provider: 'demo',
        trade: 'plumber',
      },
      { now: FIXED_NOW, mode: 'rules', settings: SETTINGS },
    );
    expect(plumberRes.exit).toBe('ready');
    expect(plumberRes.slip?.items).toHaveLength(1);
    expect(plumberRes.slip?.items[0]).toMatchObject({ name: 'Installation', amount: 450 });
  });

  it('2c. Recognizes Telugu and Tamil payment phrases in rule fallback', async () => {
    const teRes = await runPipeline(
      {
        transcript: 'Reddy garu, MCB 350, fan regulator 400, 200 vachindi migatha 550',
        provider: 'webspeech',
        trade: 'electrician',
        lang: 'te-IN',
      },
      { now: FIXED_NOW, mode: 'rules', settings: SETTINGS },
    );
    expect(teRes.slip?.total).toBe(750);
    expect(teRes.slip?.paid).toBe(200);
    expect(teRes.slip?.pending?.amount).toBe(550);

    const taRes = await runPipeline(
      {
        transcript: 'Murugan sir, capacitor 150, service 250, 100 vanthuchu baaki 300',
        provider: 'webspeech',
        trade: 'ac',
        lang: 'ta-IN',
      },
      { now: FIXED_NOW, mode: 'rules', settings: SETTINGS },
    );
    expect(taRes.slip?.total).toBe(400);
    expect(taRes.slip?.paid).toBe(100);
    expect(taRes.slip?.pending?.amount).toBe(300);
  });

  it('3. Cleans up transient unqueued drafts while preserving queued offline drafts and hides activeJobId in SlipList', async () => {
    const db = createMemoryDbAdapter();
    await saveDraftBeforeNetworkToDb(db, {
      jobId: 'job-cancelled',
      transcript: 'Sharma ji capacitor 450',
      provider: 'demo',
      trade: 'ac',
    });
    await saveDraftBeforeNetworkToDb(db, {
      jobId: 'job-offline',
      transcript: 'Verma ji MCB 300',
      provider: 'webspeech',
      trade: 'electrician',
    });
    await enqueueOutboxItem(db, {
      jobId: 'job-offline',
      op: 'process',
      payload: {
        transcript: 'Verma ji MCB 300',
        provider: 'webspeech',
        trade: 'electrician',
      },
    });

    const deletedCancelled = await deleteTransientDraftIfUnqueuedInDb(db, 'job-cancelled');
    const deletedOffline = await deleteTransientDraftIfUnqueuedInDb(db, 'job-offline');
    expect(deletedCancelled).toBe(true);
    expect(deletedOffline).toBe(false);
    expect(await db.jobs.get('job-cancelled')).toBeUndefined();
    expect(await db.jobs.get('job-offline')).toBeDefined();

    // Explicit deleteDraftJobInDb deletes job + outbox
    await deleteDraftJobInDb(db, 'job-offline');
    expect(await db.jobs.get('job-offline')).toBeUndefined();
    expect(await db.outbox.list()).toHaveLength(0);

    // SlipList hides active in-progress unqueued draft matching activeJobId
    const res = await runPipeline(
      { transcript: 'Sharma ji capacitor 450', provider: 'demo', trade: 'ac' },
      { now: FIXED_NOW, mode: 'rules', settings: SETTINGS },
    );
    const listHtml = renderToStaticMarkup(
      <SlipList
        activeJobId="job-active"
        slips={[
          {
            id: 'job-active',
            slip: { ...res.slip!, id: 'job-active', status: 'draft', items: [], total: null, pending: null, sync: 'local_only' },
            transcript: 'in progress',
            sync: 'local_only',
            savedAt: FIXED_NOW,
          },
        ]}
        onReadSlip={() => undefined}
        now={FIXED_NOW}
      />,
    );
    expect(listHtml).not.toContain('in progress');
  });

  it('4 & 5. Renders SVG icons (zero raw 🛡/⚠ emojis) and Sent CSS settles at opacity 1', async () => {
    const g01 = await runPipeline(
      {
        transcript: goldenCases.cases[0]!.transcript!,
        provider: 'demo',
        trade: 'ac',
      },
      { now: FIXED_NOW, mode: 'rules', settings: SETTINGS },
    );
    const cardHtml = renderToStaticMarkup(
      <ReceiptCard card={g01.card!} slip={g01.slip!} revealAllImmediately={true} />,
    );
    expect(cardHtml).not.toContain('🛡');
    expect(cardHtml).toContain('<svg');

    const rowHtml = renderToStaticMarkup(
      <ReceiptRow
        row={{
          id: 'r1',
          kind: 'part',
          name: 'MCB',
          qty: 1,
          amount: null,
          flags: ['missing_price'],
          isAmber: true,
        }}
        index={0}
        revealed={true}
      />,
    );
    expect(rowHtml).not.toContain('⚠');
    expect(rowHtml).toContain('<svg');

    const toastHtml = renderToStaticMarkup(<Toast message="Error" tone="error" />);
    expect(toastHtml).not.toContain('⚠');
    expect(toastHtml).toContain('<svg');

    const css = readFileSync(path.join(process.cwd(), 'app', 'globals.css'), 'utf8');
    const foldBlock = css.match(/@keyframes\s+parchiFoldToList\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(foldBlock).toContain('opacity: 1');
    expect(foldBlock).toContain('translateY(0) scale(1)');
    expect(foldBlock).not.toContain('0.72');
  });

  it('6. Guards navigator.vibrate against non-user-gesture Chrome intervention errors', () => {
    const vibrateMock = vi.fn(() => true);
    vi.stubGlobal('navigator', {
      vibrate: vibrateMock,
      userActivation: { hasBeenActive: false },
    });
    expect(vibratePattern(20)).toBe(false);
    expect(vibrateMock).not.toHaveBeenCalled();

    vi.stubGlobal('navigator', {
      vibrate: vibrateMock,
      userActivation: { hasBeenActive: true },
    });
    expect(vibratePattern(20)).toBe(true);
    expect(vibrateMock).toHaveBeenCalledWith(20);
  });

  it('7 & 8. BolParchiApp renders autoTradeNotice on Asking screen and uses 5-col grid for 10 language pills', () => {
    const src = readFileSync(path.join(process.cwd(), 'components', 'BolParchiApp.tsx'), 'utf8');
    const badgeRefs = src.match(/\{autoTradeBadge\}/g) ?? [];
    expect(badgeRefs.length).toBe(2);
    expect(src).toContain('grid-cols-5');
    expect(src).not.toContain('overflow-x-auto pb-0.5');
  });

  it('9. POST /api/patch falls back deterministically to parseIntent when LLM fails/times out', async () => {
    const res = await resolvePatchViaLLM(
      {
        utterance: 'Service 600 karo',
        slip: {
          trade: 'ac',
          customer: { name: 'Sharma ji' },
          items: [
            { id: 'item-1', name: 'Capacitor', kind: 'part', qty: 1, amount: 450, flags: [] },
            { id: 'item-2', name: 'Service charge', kind: 'labor', qty: 1, amount: 500, flags: [] },
          ],
          pending: null,
          warranty: null,
        },
      },
      {
        generateJSONFn: async () => ({ ok: false, reason: 'timeout', ms: 3500 }),
      },
    );

    expect(res.fallback).toBe(true);
    expect(res.parsedIntent.intent).toBe('fix.set_amount');
    expect(res.parsedIntent.itemId).toBe('item-2');
    expect(res.parsedIntent.amount).toBe(600);
    expect(res.patch).toMatchObject({
      intent: 'set_amount',
      itemId: 'item-2',
      name: 'Service charge',
      amount: 600,
    });
  });
});
