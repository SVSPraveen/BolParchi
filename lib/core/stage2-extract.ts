import {
  isAmbiguousDueText,
  resolveDueDate,
  resolveWarrantyEndDate,
} from '@/lib/core/dates';
import {
  findEntitiesInText,
  getCanonicalNamesForTrade,
  matchGlossaryPhrase,
} from '@/lib/core/glossary';
import { ClerkExtractionSchema } from '@/lib/core/schemas';
import { cleanTranscript } from '@/lib/core/stage1-clean';
import {
  canonicalizeWarrantyScope,
  capitalizeFirst,
  classifyPlaceOrVehicle,
  formatCustomerName,
  PER_UNIT_PRICE_REGEX,
  ruleExtract,
} from '@/lib/core/stage2-rules';
import { generateJSON } from '@/lib/llm';
import type { GenerateJSONFn } from '@/lib/llm';
import type {
  CleanedTranscript,
  ClerkExtractionOutput,
  ExtractedSlip,
  Flag,
  ItemKind,
  LineItem,
  PendingPayment,
  PipelineState,
  Trade,
  WarrantyInfo,
} from '@/lib/core/types';

export const CLERK_SYSTEM_PROMPT = `You are the Clerk for BolParchi. You read ONE spoken job recap from an Indian repair worker (Hinglish, sometimes Telugu-English or Tamil-English) and extract a structured slip.
Numbers are already converted to digits. Rules:
1. Extract only what was said. Never invent a customer, price, date or warranty.
2. Amounts are integer rupees (per-unit when qty > 1, since the Verifier computes qty * amount). If an item has no price, set amount to null. If the speaker states a lump-sum for multiple pieces ("4 hinge 400") without "each" or "per piece", set qty=1 and amount=400 (NEVER divide). NEVER compute totals. Only set statedTotal if the speaker explicitly said "total" or "kul" with an amount.
3. Item kinds: part, labor, consumable (gas, oil), discount, other.
   "badla/badli/changed/replaced" means a part was replaced: keep the part name, kind=part.
   "service", "labour", "visit", "installation" are kind=labor.
4. Payment: "X lena hai / baaki X / pending X" => pending = { amount: X, dueText, sourceText }.
   "pura mil gaya / cash mil gaya / paid / online mil gaya" => pending = { amount: 0, dueText: null, sourceText } and paidNow = null.
   "advance X mila" => paidNow = X (and if "baaki <day>" is also spoken without an amount, set pending = { amount: null, dueText: "<day>", sourceText }).
   "X kam kiya / discount X / chhoot X" => a discount item with kind=discount and amount X (positive integer; the Verifier subtracts it).
5. Warranty: "3 mahine warranty" => { months: 3, days: null, scope: null }. "1 saal warranty" => { months: 12, days: null, scope: null }. "warranty nahi" => warranty = null.
   If it applies to one part only ("chain pe"), put that part in scope.
6. Customer is the name + honorific at the start ("Sharma ji", "Khan sahab", "Ali bhai", "Reddy garu"); always keep the honorific. Place is the flat, floor, shop or address after it. For bikes/vehicles, put the model/number in vehicle (not place).
7. dueText is the exact spoken phrase for the due day ("Friday", "kal", "15 tareekh", "agle hafte"). Do not convert it to a date.
8. customerPhone is a 10-digit Indian mobile number if spoken, else null.
9. For every item and for pending, copy the exact words you used into sourceText.
Return JSON only, matching the schema.`;

export interface Stage2ExtractOptions {
  now: string;
  trade?: Trade;
  timeoutMs?: number;
  generateJSONFn?: GenerateJSONFn;
}

export function buildClerkUserPrompt(
  cleaned: Pick<CleanedTranscript, 'text'>,
  trade: Trade,
): string {
  const canonicalNames = getCanonicalNamesForTrade(trade);
  return [
    `Trade: ${trade}`,
    `Canonical item names: ${canonicalNames.join(', ')}`,
    `Transcript: ${cleaned.text}`,
  ].join('\n');
}

function canonicalizeClerkItem(
  rawName: string,
  rawKind: ItemKind,
  sourceText: string,
  trade: Trade,
): { name: string; kind: ItemKind } {
  if (rawKind === 'discount') {
    return { name: 'Discount', kind: 'discount' };
  }

  const trimmed = rawName.trim();
  if (trimmed) {
    const direct = matchGlossaryPhrase(trimmed, trade);
    if (direct) {
      return { name: direct.best.canonical, kind: direct.best.kind };
    }

    const fromNameEntities = findEntitiesInText(trimmed, trade);
    if (fromNameEntities.length > 0) {
      return { name: fromNameEntities[0]!.canonical, kind: fromNameEntities[0]!.kind };
    }
  }

  if (sourceText.trim()) {
    const fromSourceEntities = findEntitiesInText(sourceText, trade);
    const distinctCanonicals = new Set(fromSourceEntities.map((e) => e.canonical));
    if (distinctCanonicals.size === 1 && fromSourceEntities[0]) {
      return {
        name: fromSourceEntities[0].canonical,
        kind: fromSourceEntities[0].kind,
      };
    }
  }

  return {
    name: capitalizeFirst(trimmed || 'Other'),
    kind: rawKind,
  };
}

export function postProcessClerkOutput(
  raw: ClerkExtractionOutput,
  cleaned: CleanedTranscript,
  options: { now: string; trade: Trade },
): ExtractedSlip {
  const { now, trade } = options;

  // Step 2 (provenance): only 'money' and 'unknown' numberSpans are valid monetary amounts
  const allowedAmounts = new Set<number>(
    cleaned.numberSpans
      .filter((s) => s.role === 'money' || s.role === 'unknown')
      .map((s) => s.value),
  );

  const slipFlags = new Set<Flag>();
  const usedEntityIdx = new Set<number>();

  // Step 4: canonicalize items + check per-item amount provenance
  const items: LineItem[] = raw.items.map((rawItem, idx) => {
    const isDiscount = rawItem.kind === 'discount';
    const itemFlags: Flag[] = [];
    let amount: number | null = rawItem.amount;

    if (amount !== null) {
      if (isDiscount && amount < 0) {
        const absVal = Math.abs(amount);
        if (!allowedAmounts.has(absVal)) {
          itemFlags.push('amount_not_in_transcript');
          slipFlags.add('amount_not_in_transcript');
        }
        amount = absVal;
      } else {
        if (!allowedAmounts.has(amount)) {
          itemFlags.push('amount_not_in_transcript');
          slipFlags.add('amount_not_in_transcript');
        }
      }
    }

    const { name, kind } = canonicalizeClerkItem(
      rawItem.name,
      rawItem.kind,
      rawItem.sourceText,
      trade,
    );

    let heardAs: string | undefined;
    if (!isDiscount) {
      const entityIdx = cleaned.entities.findIndex(
        (e, i) =>
          !usedEntityIdx.has(i) &&
          e.canonical === name &&
          e.heardAs.toLowerCase() !== name.toLowerCase(),
      );
      if (entityIdx !== -1) {
        usedEntityIdx.add(entityIdx);
        heardAs = cleaned.entities[entityIdx]!.heardAs;
      } else if (
        rawItem.name.trim() &&
        rawItem.name.trim().toLowerCase() !== name.toLowerCase() &&
        matchGlossaryPhrase(rawItem.name, trade)?.best.matchType !== 'exact'
      ) {
        // Keep raw slang word if model preserved a phonetic spelling not already in canonical aliases
        const m = matchGlossaryPhrase(rawItem.name, trade);
        if (m && (m.best.matchType === 'fuzzy' || m.best.matchType === 'phonetic')) {
          heardAs = rawItem.name.trim();
        }
      }
    }

    const normalizedQty =
      rawItem.qty > 1 &&
      amount !== null &&
      !isDiscount &&
      !PER_UNIT_PRICE_REGEX.test(rawItem.sourceText)
        ? 1
        : rawItem.qty > 0
          ? rawItem.qty
          : 1;

    return {
      id: `item-${idx + 1}`,
      kind,
      name,
      ...(heardAs ? { heardAs } : {}),
      ...(rawItem.sourceText ? { sourceText: rawItem.sourceText } : {}),
      qty: normalizedQty,
      amount,
      flags: itemFlags,
    };
  });

  // Top-level monetary provenance checks
  if (raw.statedTotal !== null && !allowedAmounts.has(raw.statedTotal)) {
    slipFlags.add('amount_not_in_transcript');
  }
  if (raw.paidNow !== null && !allowedAmounts.has(raw.paidNow)) {
    slipFlags.add('amount_not_in_transcript');
  }

  // Step 3: resolve dates (pending + warranty)
  let pending: PendingPayment | null = null;
  if (
    raw.pending &&
    (raw.pending.amount !== null ||
      Boolean(raw.pending.dueText?.trim()) ||
      Boolean(raw.pending.sourceText?.trim()))
  ) {
    const pendingAmt = raw.pending.amount;
    if (pendingAmt !== null && pendingAmt !== 0 && !allowedAmounts.has(pendingAmt)) {
      slipFlags.add('amount_not_in_transcript');
    }
    const dueText = pendingAmt === 0 ? undefined : raw.pending.dueText?.trim() || undefined;
    const sourceText = raw.pending.sourceText?.trim() || undefined;
    let dueDate =
      pendingAmt === 0 ? null : dueText ? resolveDueDate(dueText, now) : null;
    if (
      pendingAmt !== 0 &&
      dueDate === null &&
      sourceText &&
      (!dueText || !isAmbiguousDueText(dueText))
    ) {
      dueDate = resolveDueDate(sourceText, now);
    }
    if (pendingAmt !== null || dueText || dueDate !== null) {
      pending = {
        amount: pendingAmt,
        dueDate,
        ...(dueText ? { dueText } : {}),
        ...(sourceText ? { sourceText } : {}),
      };
    }
  }

  let warranty: WarrantyInfo | null = null;
  if (raw.warranty) {
    const months =
      raw.warranty.months !== null && raw.warranty.months > 0 ? raw.warranty.months : null;
    const days =
      raw.warranty.days !== null && raw.warranty.days > 0 ? raw.warranty.days : null;
    if (months !== null || days !== null) {
      warranty = {
        months,
        days,
        endDate: resolveWarrantyEndDate({ months, days }, now),
        scope: canonicalizeWarrantyScope(raw.warranty.scope, trade),
      };
    }
  }

  const customerName = raw.customerName?.trim()
    ? formatCustomerName(raw.customerName.trim().split(/\s+/))
    : null;
  const customerPhone = raw.customerPhone?.trim() || null;

  let place = raw.place?.trim() ? capitalizeFirst(raw.place.trim()) : null;
  let vehicle = raw.vehicle?.trim() ? capitalizeFirst(raw.vehicle.trim()) : null;
  if (trade === 'bike' && !vehicle && place) {
    const classified = classifyPlaceOrVehicle(place, 'bike');
    place = classified.place;
    vehicle = classified.vehicle;
  }

  const missingFields: string[] = [];
  if (!customerName) missingFields.push('customer');
  if (items.some((i) => i.amount === null)) missingFields.push('item_price');

  return {
    trade,
    customer: {
      name: customerName,
      phone: customerPhone,
    },
    place,
    vehicle,
    items,
    statedTotal: raw.statedTotal,
    paidNow: raw.paidNow,
    pending,
    warranty,
    notes: raw.notes?.trim() || null,
    flags: [...slipFlags],
    missingFields,
  };
}

export async function extractWithClerk(
  cleaned: CleanedTranscript,
  options: Stage2ExtractOptions,
): Promise<{ extracted: ExtractedSlip; usedFallback: boolean; model?: string }> {
  const trade = options.trade ?? 'other';
  const totalBudgetMs = options.timeoutMs ?? 3500;
  const llmCall = options.generateJSONFn ?? generateJSON;

  const baseUserPrompt = buildClerkUserPrompt(cleaned, trade);

  const startedAt = Date.now();
  let res = await llmCall({
    system: CLERK_SYSTEM_PROMPT,
    user: baseUserPrompt,
    schema: ClerkExtractionSchema,
    timeoutMs: totalBudgetMs,
    temperature: 0,
    thinkingLevel: 'MINIMAL',
  });

  // Step 1: retry once on invalid JSON / Zod error within the 3.5s budget
  if (!res.ok && res.reason === 'invalid') {
    const remainingMs = totalBudgetMs - (Date.now() - startedAt);
    if (remainingMs >= 300) {
      res = await llmCall({
        system: CLERK_SYSTEM_PROMPT,
        user: `${baseUserPrompt}\n\nPrevious JSON failed schema validation: ${res.error ?? 'invalid schema'}. Fix and return valid JSON only.`,
        schema: ClerkExtractionSchema,
        timeoutMs: remainingMs,
        temperature: 0,
        thinkingLevel: 'MINIMAL',
      });
    }
  }

  if (res.ok) {
    return {
      extracted: postProcessClerkOutput(res.data, cleaned, {
        now: options.now,
        trade,
      }),
      usedFallback: false,
      model: res.model,
    };
  }

  // Fallback to deterministic stage2-rules (marks low_confidence)
  return {
    extracted: ruleExtract(cleaned, {
      now: options.now,
      trade,
      markLowConfidence: true,
    }),
    usedFallback: true,
  };
}

export async function stage2Extract(
  state: PipelineState,
  options?: { timeoutMs?: number; generateJSONFn?: GenerateJSONFn },
): Promise<Partial<PipelineState>> {
  const started = performance.now();
  const trade = state.input.trade ?? 'other';
  const cleaned =
    state.cleaned ??
    cleanTranscript({
      transcript: state.input.transcript,
      confidence: state.input.confidence,
      trade,
    });

  const { extracted, usedFallback, model } = await extractWithClerk(cleaned, {
    now: state.now,
    trade,
    timeoutMs: options?.timeoutMs,
    generateJSONFn: options?.generateJSONFn,
  });

  const ms = Math.max(1, Math.round(performance.now() - started));

  return {
    cleaned,
    extracted,
    trace: [
      ...state.trace,
      {
        stage: 2,
        node: usedFallback ? 'ruleExtract' : 'clerk',
        ms,
        inputSummary: `textLen=${cleaned.text.length}, spans=${cleaned.numberSpans.length}`,
        outputSummary: `mode=${usedFallback ? 'fallback' : (model ?? 'llm')}, items=${extracted.items?.length ?? 0}, flags=${extracted.flags?.length ?? 0}`,
      },
    ],
  };
}
