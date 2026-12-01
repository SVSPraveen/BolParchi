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
  extractDuePhraseFromClause,
  extractPendingDueFallback,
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

export const CLERK_SYSTEM_PROMPT = `You are the Clerk for BolParchi. Read ONE spoken repair job recap (Hinglish or any Indian language: Hindi, Marathi, Telugu, Tamil, Kannada, Malayalam, Gujarati, Bengali, Punjabi) and extract structured JSON.
Rules:
1. Extract ONLY what was explicitly spoken in Transcript. Never copy unused names from Canonical item names, and never invent prices, discounts, customers, dates, warranties, paidNow, or totals.
2. Include every charge, part, service charge, and discount actually spoken in Transcript ("service charge 500" => {kind:"labor",name:"Service charge",amount:500}; "discount 50" => {kind:"discount",name:"Discount",amount:50}; unpriced "compressor badla" => amount:null). Set item.name to the actual item name (e.g. "Mixer", "Chain set"), NEVER generic "part" or "labor".
3. Amounts are integer rupees. Each spoken rupee number belongs to at most ONE item; never reuse an adjacent item's price for an unpriced item (leave amount=null). For multiple items with ONE lump sum ("4 hinge 400") without "each"/"per piece", set qty=1 and amount=400. NEVER compute statedTotal unless "total X"/"kul X" was spoken.
4. Kinds: replaced/fitted parts ("badla/marchanu/maathinen") => "part"; labor ("service/visit/safai/tappet/puncture") => "labor"; gas/oil/glue => "consumable"; discount/kam kiya/chhoot => "discount".
5. Payment:
   - Paid in full ("pura mil gaya/poorthi cash/paid/online/upi") => pending={ amount:0, dueText:null, sourceText }, paidNow=null.
   - Balance due ("X lena hai/baaki X/pending X/migatha X") => pending={ amount:X, dueText, sourceText }, paidNow=null unless advance or partial payment was spoken.
   - Advance or partial payment ("advance X mila", "X mil gaya baaki...", "X vachindi") => paidNow=X; if remaining due day is spoken ("baaki kal"), set pending={ amount:null, dueText, sourceText }.
   - If NO payment/pending words were spoken, set pending=null and paidNow=null.
6. Customer = name + honorific at start ("Sharma ji", "Reddy garu", "Murugan anna", "Kulkarni kaka", "Das da", "Patel sheth", "Rao sir"). Flat/shop/locality => place. Bike/scooter model ("Activa", "Splendor", "Pulsar") => vehicle (not place).
7. Warranty: "3 mahine/nelalu" => {months:3,days:null,scope:null}. "6 maasam" => {months:6,days:null,scope:null}. "1 saal" => {months:12,days:null,scope:null}. Set scope=null unless one specific part was tied to warranty ("chain pe"). Set warranty=null if not spoken.
8. dueText = exact spoken due-day phrase ("Friday", "kal", "Mangalwar"). customerPhone = 10-digit Indian mobile if spoken, else null. Copy spoken phrase into sourceText.
Return JSON only.`;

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

  // Top-level monetary provenance checks (flag AND clear ungrounded numbers so they never leak)
  let statedTotal = raw.statedTotal;
  if (statedTotal !== null && !allowedAmounts.has(statedTotal)) {
    slipFlags.add('amount_not_in_transcript');
    statedTotal = null;
  }
  const hasExplicitAdvance = /\b(?:advance|pehle\s+(?:diya|mila)|munde)\b|एडवांस|पहले\s*(?:दिया|मिला)/i.test(
    cleaned.text,
  );
  let effectivePaidNow =
    raw.pending?.amount === 0 && !hasExplicitAdvance ? null : raw.paidNow;
  if (effectivePaidNow !== null && !allowedAmounts.has(effectivePaidNow)) {
    slipFlags.add('amount_not_in_transcript');
    effectivePaidNow = null;
  }

  // Step 3: resolve dates (pending + warranty)
  let pending: PendingPayment | null = null;
  if (
    raw.pending &&
    (raw.pending.amount !== null ||
      Boolean(raw.pending.dueText?.trim()) ||
      Boolean(raw.pending.sourceText?.trim()))
  ) {
    let pendingAmt = raw.pending.amount;
    if (pendingAmt !== null && pendingAmt !== 0 && !allowedAmounts.has(pendingAmt)) {
      slipFlags.add('amount_not_in_transcript');
      pendingAmt = null;
    }
    let dueText = pendingAmt === 0 ? undefined : raw.pending.dueText?.trim() || undefined;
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
      if (!dueText && dueDate !== null) {
        dueText = extractDuePhraseFromClause(sourceText) ?? undefined;
      }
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

  // Recover explicit pending due date (e.g. "बाकी कल") when Clerk omitted dueDate/pending
  if (!pending || (pending.amount !== 0 && pending.dueDate === null && !pending.dueText)) {
    const recoveredDue = extractPendingDueFallback(cleaned.text, now);
    if (recoveredDue) {
      pending = {
        amount: pending?.amount ?? null,
        dueDate: recoveredDue.dueDate,
        dueText: recoveredDue.dueText,
        sourceText: pending?.sourceText ?? recoveredDue.sourceText,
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
    statedTotal,
    paidNow: effectivePaidNow,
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
