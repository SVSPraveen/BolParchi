import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parseIntent } from '@/lib/core/intents';
import { extractNumbersFromText } from '@/lib/core/numbers';
import { patchApiOutputToIntent } from '@/lib/core/patch';
import { FlagSchema, ItemKindSchema, PatchApiSchema, TradeSchema } from '@/lib/core/schemas';
import { cleanTextForIntent } from '@/lib/core/stage1-clean';
import type { ParsedIntent, PatchApiOutput, Slip } from '@/lib/core/types';
import { generateJSON } from '@/lib/llm';
import type { GenerateJSONFn } from '@/lib/llm';
import { checkRateLimit, getClientIp } from '@/lib/server/rate-limit';

export const PATCH_SYSTEM_PROMPT = `You convert ONE short spoken correction (in Hinglish or any Indian language) into a patch for a job slip.
Return JSON with: intent (set_amount|add_item|remove_item|set_pending|set_due|set_warranty|set_customer|confirm|cancel|repeat|unknown), itemId, name, amount, dueText, months, customerName.
Rules:
- Amounts are integer digits from the reply only. Never invent numbers or compute totals.
- Only set amount for set_amount, add_item, or set_pending; leave amount null for remove_item and all other intents.
- For set_amount or remove_item, match the itemId and name from the current slip when unambiguous, even with casual phrasing like "X wala", "X wala charge", or "list se"; if the user says an ambiguous partial name (like "pipe" when two pipes exist), put that spoken partial name in name and leave itemId null.
- For set_customer, strip polite filler/verbs ("rakh do", "likh do", "bhai", "yaar") and keep honorifics ("Sharma ji", "Reddy garu", "Patel sahab").
- For set_pending when fully paid ("poora mil gaya", "pending nahi", "paisa aaya"), set amount to 0.
- For set_warranty when removed ("warranty nahi", "no warranty"), set months to 0.
- Understand multilingual confirm ("haan bhejo", "avunu pampu", "aama anuppu", "pathva") and cancel ("ruko", "vaddu", "venam", "nako").
- If you are not sure, return intent "unknown".
Return JSON only.`;

const AMOUNT_INTENTS = new Set<PatchApiOutput['intent']>([
  'set_amount',
  'add_item',
  'set_pending',
]);

const PatchRequestSchema = z.object({
  utterance: z.string().trim().min(1).max(500),
  slip: z.object({
    trade: TradeSchema.optional(),
    customer: z.object({ name: z.string().nullable() }).optional(),
    items: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        kind: ItemKindSchema.optional(),
        qty: z.number().int().positive().optional(),
        amount: z.number().int().nullable(),
        heardAs: z.string().optional(),
        flags: z.array(FlagSchema).optional(),
      }),
    ),
    pending: z
      .object({
        amount: z.number().int().nullable(),
        dueDate: z.string().nullable().optional(),
        dueText: z.string().optional(),
      })
      .nullable()
      .optional(),
    warranty: z
      .object({
        months: z.number().int().nullable(),
        days: z.number().int().nullable().optional(),
        scope: z.string().nullable().optional(),
      })
      .nullable()
      .optional(),
  }),
});

export type PatchRequestInput = z.infer<typeof PatchRequestSchema>;

function parsedIntentToPatchApiOutput(intent: ParsedIntent): PatchApiOutput {
  switch (intent.intent) {
    case 'confirm':
      return { intent: 'confirm' };
    case 'cancel':
      return { intent: 'cancel' };
    case 'repeat':
      return { intent: 'repeat' };
    case 'fix.set_amount':
    case 'answer':
      if (intent.itemId || intent.itemName) {
        return {
          intent: 'set_amount',
          ...(intent.itemId ? { itemId: intent.itemId } : {}),
          ...(intent.itemName ? { name: intent.itemName } : {}),
          ...(intent.amount !== undefined ? { amount: intent.amount } : {}),
        };
      }
      if (intent.amount !== undefined) {
        return { intent: 'set_pending', amount: intent.amount };
      }
      return { intent: 'unknown' };
    case 'fix.add_item':
      return {
        intent: 'add_item',
        ...(intent.itemName ? { name: intent.itemName } : {}),
        ...(intent.amount !== undefined ? { amount: intent.amount } : {}),
      };
    case 'fix.remove_item':
      return {
        intent: 'remove_item',
        ...(intent.itemId ? { itemId: intent.itemId } : {}),
        ...(intent.itemName ? { name: intent.itemName } : {}),
      };
    case 'fix.pending':
      return {
        intent: 'set_pending',
        ...(intent.amount !== undefined ? { amount: intent.amount } : {}),
        ...(intent.dueText ? { dueText: intent.dueText } : {}),
      };
    case 'fix.due':
      return {
        intent: 'set_due',
        ...(intent.dueText ? { dueText: intent.dueText } : {}),
      };
    case 'fix.warranty':
      return {
        intent: 'set_warranty',
        months:
          intent.months !== undefined && intent.months !== null
            ? intent.months
            : intent.days
              ? Math.max(1, Math.ceil(intent.days / 30))
              : 0,
      };
    case 'fix.customer':
      return {
        intent: 'set_customer',
        ...(intent.customerName ? { customerName: intent.customerName } : {}),
      };
    default:
      return { intent: 'unknown' };
  }
}

export async function resolvePatchViaLLM(
  input: PatchRequestInput,
  options?: { generateJSONFn?: GenerateJSONFn; timeoutMs?: number },
): Promise<{
  patch: PatchApiOutput;
  parsedIntent: ReturnType<typeof patchApiOutputToIntent>;
  fallback: boolean;
  ms: number;
  model?: string;
}> {
  const { utterance, slip } = input;
  const cleanedUtterance = cleanTextForIntent(utterance);
  const llmCall = options?.generateJSONFn ?? generateJSON;

  const slipSummary = {
    trade: slip.trade ?? 'other',
    customerName: slip.customer?.name ?? null,
    items: slip.items.map((it) => ({
      id: it.id,
      name: it.name,
      amount: it.amount,
    })),
    pending: slip.pending
      ? { amount: slip.pending.amount, dueText: slip.pending.dueText ?? null }
      : null,
    warrantyMonths: slip.warranty?.months ?? null,
  };

  const userPrompt = `Current slip: ${JSON.stringify(slipSummary)}\nReply: ${JSON.stringify(cleanedUtterance)}`;
  const res = await llmCall({
    system: PATCH_SYSTEM_PROMPT,
    user: userPrompt,
    schema: PatchApiSchema,
    timeoutMs: options?.timeoutMs ?? 3500,
    temperature: 0,
    thinkingLevel: 'MINIMAL',
  });

  // Minimal Slip shape solely for item matching in patchApiOutputToIntent (no PII stored/logged)
  const slipForMatch: Slip = {
    id: 'patch-ctx',
    status: 'draft',
    createdAt: '',
    updatedAt: '',
    trade: slip.trade ?? 'other',
    customer: { name: slip.customer?.name ?? null, phone: null },
    place: null,
    vehicle: null,
    items: slip.items.map((it) => ({
      id: it.id,
      kind: it.kind ?? 'other',
      name: it.name,
      ...(it.heardAs ? { heardAs: it.heardAs } : {}),
      qty: it.qty ?? 1,
      amount: it.amount,
      flags: it.flags ?? [],
    })),
    statedTotal: null,
    total: null,
    totalDerived: false,
    paid: null,
    pending: slip.pending
      ? {
          amount: slip.pending.amount,
          dueDate: slip.pending.dueDate ?? null,
          ...(slip.pending.dueText ? { dueText: slip.pending.dueText } : {}),
        }
      : null,
    warranty: slip.warranty
      ? {
          months: slip.warranty.months,
          days: slip.warranty.days ?? null,
          endDate: null,
          scope: slip.warranty.scope ?? null,
        }
      : null,
    flags: [],
    transcript: { raw: '', clean: '', provider: 'patch', quality: 1 },
    sync: 'local_only',
  };

  if (!res.ok) {
    const parsedIntent = parseIntent(utterance, slipForMatch);
    return {
      patch: parsedIntentToPatchApiOutput(parsedIntent),
      parsedIntent,
      fallback: true,
      ms: res.ms ?? 0,
    };
  }

  let patch = res.data;

  // Provenance guard on numeric amount / warranty months in patch reply
  const allowedNumbers = new Set<number>([
    ...extractNumbersFromText(utterance, { allowIsolatedSatDo: true }).map((n) => n.value),
    ...extractNumbersFromText(cleanedUtterance, { allowIsolatedSatDo: true }).map((n) => n.value),
  ]);

  if (patch.amount != null) {
    if (!AMOUNT_INTENTS.has(patch.intent)) {
      patch = { ...patch, amount: null };
    } else {
      const isZeroPending = patch.intent === 'set_pending' && patch.amount === 0;
      if (!isZeroPending && !allowedNumbers.has(patch.amount)) {
        patch = { intent: 'unknown' };
      }
    }
  }

  if (patch.intent === 'set_warranty' && patch.months != null && patch.months > 0) {
    const hasYearUnit = /\b(?:saal|sal|year|years)\b|साल/i.test(cleanedUtterance);
    const allowedMonths = new Set<number>(allowedNumbers);
    if (hasYearUnit) {
      for (const n of allowedNumbers) {
        allowedMonths.add(n * 12);
      }
    }
    if (!allowedMonths.has(patch.months)) {
      patch = { intent: 'unknown' };
    }
  }

  return {
    patch,
    parsedIntent: patchApiOutputToIntent(patch, utterance, slipForMatch),
    fallback: false,
    ms: res.ms,
    model: res.model,
  };
}

export async function POST(req: Request): Promise<NextResponse> {
  const clientIp = getClientIp(req);
  const rate = checkRateLimit(`patch:${clientIp}`, { limit: 30, windowMs: 60_000 });
  if (!rate.ok) {
    return NextResponse.json(
      { error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': '60' } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }

  const parsed = PatchRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_request' }, { status: 400 });
  }

  const result = await resolvePatchViaLLM(parsed.data);
  return NextResponse.json(result, { status: 200 });
}
