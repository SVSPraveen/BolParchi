import { resolveWarrantyEndDate, toISTDateISO, tryToISTDateISO } from '@/lib/core/dates';
import { getTypicalPriceBand } from '@/lib/core/glossary';
import { formatINR } from '@/lib/core/numbers';
import { STRINGS } from '@/lib/i18n/strings';
import type {
  CleanedTranscript,
  ExtractedSlip,
  Flag,
  LineItem,
  PendingPayment,
  PipelineInput,
  PipelineState,
  Question,
  Slip,
  Trade,
} from '@/lib/core/types';

function formatTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const val = vars[key];
    return val !== undefined ? String(val) : `{${key}}`;
  });
}

export interface PlausibilityCheckResult {
  flags: Flag[];
  isBlocking: boolean;
  suggestedAmount?: number;
}

export function checkItemPlausibility(
  itemName: string,
  trade: Trade,
  amount: number | null,
  confirmedAmount?: number,
  kind: LineItem['kind'] = 'part',
): PlausibilityCheckResult {
  if (amount === null || kind === 'discount') {
    return { flags: [], isBlocking: false };
  }
  if (confirmedAmount !== undefined && confirmedAmount === amount) {
    return { flags: [], isBlocking: false };
  }

  const band = getTypicalPriceBand(itemName, trade);
  if (!band) {
    return { flags: [], isBlocking: false };
  }

  const [min, max] = band;
  const inBand = (v: number) => v >= min && v <= max;

  // 1. Magnitude slip (10x high or 10x low)
  const magnitudeTrigger = amount >= 2 * max || amount <= min / 2;
  const div10Valid = amount % 10 === 0 && inBand(amount / 10);
  const mul10Valid = inBand(amount * 10);

  if (magnitudeTrigger && (div10Valid || mul10Valid)) {
    let suggested: number;
    if (amount >= 2 * max && div10Valid) {
      suggested = amount / 10;
    } else if (amount <= min / 2 && mul10Valid) {
      suggested = amount * 10;
    } else {
      suggested = div10Valid ? amount / 10 : amount * 10;
    }
    return {
      flags: ['possible_magnitude_slip'],
      isBlocking: true,
      suggestedAmount: suggested,
    };
  }

  // 2. Hard out-of-range (> 3x max or < min / 3)
  if (amount > 3 * max || amount < min / 3) {
    return {
      flags: ['out_of_typical_range'],
      isBlocking: true,
    };
  }

  // 3. Soft out-of-range (outside [min, max] within [min/3, 3*max])
  if (amount > max || amount < min) {
    return {
      flags: ['out_of_typical_range'],
      isBlocking: false,
    };
  }

  return { flags: [], isBlocking: false };
}

function sanitizeIndianPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let digits = phone.replace(/[\s\-()]/g, '');
  if (digits.startsWith('+91')) {
    digits = digits.slice(3);
  } else if (digits.startsWith('91') && digits.length === 12) {
    digits = digits.slice(2);
  }
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

const COMPUTED_FLAGS = new Set<Flag>([
  'missing_price',
  'out_of_typical_range',
  'possible_magnitude_slip',
  'total_conflict',
  'pending_gt_total',
  'duplicate_amount',
]);

export function verifySlip(params: {
  extracted?: ExtractedSlip;
  existingSlip?: Slip;
  cleaned?: CleanedTranscript;
  now: string;
  trade?: Trade;
  input?: PipelineInput;
}): { slip: Slip; question?: Question; flags: Flag[] } {
  const { extracted, existingSlip, cleaned, now, input } = params;
  const source = existingSlip ?? extracted ?? { missingFields: [] };
  const trade: Trade = params.trade ?? source.trade ?? input?.trade ?? 'other';
  const todayISO = toISTDateISO(now);

  const rawItems: LineItem[] = (source.items ?? []).map((it, idx) => ({
    ...it,
    id: it.id || `item-${idx + 1}`,
    qty: it.qty > 0 ? it.qty : 1,
    flags: it.flags.filter((f) => !COMPUTED_FLAGS.has(f)),
  }));

  const slipFlags = new Set<Flag>(
    (source.flags ?? []).filter((f) => !COMPUTED_FLAGS.has(f)),
  );

  // Step 1 & 4: Check missing_price & plausibility per item, compute sum
  let computedSum = 0;
  let hasMissingPrice = false;
  const missingPriceItems: LineItem[] = [];
  let blockingRangeItem: {
    item: LineItem;
    type: 'magnitude_slip' | 'out_of_typical_range';
    suggestedAmount?: number;
  } | null = null;

  const verifiedItems: LineItem[] = rawItems.map((item) => {
    const itemFlags = new Set<Flag>(item.flags);

    if (item.amount === null || item.amount === undefined) {
      itemFlags.add('missing_price');
      slipFlags.add('missing_price');
      hasMissingPrice = true;
      const updated = { ...item, amount: null, flags: [...itemFlags] };
      missingPriceItems.push(updated);
      return updated;
    }

    const lineValue = item.amount * item.qty;
    if (item.kind === 'discount') {
      computedSum -= lineValue;
    } else {
      computedSum += lineValue;
    }

    const plaus = checkItemPlausibility(
      item.name,
      trade,
      item.amount,
      item.confirmedAmount,
      item.kind,
    );
    for (const f of plaus.flags) {
      itemFlags.add(f);
      slipFlags.add(f);
    }

    const updated = { ...item, flags: [...itemFlags] };
    if (plaus.isBlocking && !blockingRangeItem) {
      blockingRangeItem = {
        item: updated,
        type: plaus.flags.includes('possible_magnitude_slip')
          ? 'magnitude_slip'
          : 'out_of_typical_range',
        suggestedAmount: plaus.suggestedAmount,
      };
    }
    return updated;
  });

  // Detect consecutive duplicate positive amounts (soft flag)
  const nonDiscountItems = verifiedItems.filter(
    (it) => it.kind !== 'discount' && it.amount !== null && it.amount > 0,
  );
  for (let i = 1; i < nonDiscountItems.length; i++) {
    if (nonDiscountItems[i]!.amount === nonDiscountItems[i - 1]!.amount) {
      slipFlags.add('duplicate_amount');
      break;
    }
  }
  if (cleaned) {
    const moneyValues = cleaned.numberSpans
      .filter((s) => s.role === 'money' || s.role === 'unknown')
      .map((s) => s.value);
    for (let i = 1; i < moneyValues.length; i++) {
      if (moneyValues[i]! > 0 && moneyValues[i] === moneyValues[i - 1]) {
        slipFlags.add('duplicate_amount');
        break;
      }
    }
  }

  // Step 2: Total rules
  const statedTotal = source.statedTotal ?? null;
  let total: number | null = null;
  let totalDerived = false;
  let hasTotalConflict = false;
  let hasInvalidDiscountTotal = false;

  if (hasMissingPrice) {
    total = null;
    totalDerived = false;
  } else if (statedTotal === null) {
    total = computedSum;
    totalDerived = true;
  } else if (statedTotal === computedSum) {
    total = statedTotal;
    totalDerived = false;
  } else {
    total = computedSum;
    totalDerived = false;
    hasTotalConflict = true;
    slipFlags.add('total_conflict');
  }

  if (total !== null && total <= 0 && verifiedItems.some((it) => it.kind === 'discount')) {
    hasInvalidDiscountTotal = true;
    slipFlags.add('out_of_typical_range');
  }

  // Step 3: Payment rules
  const paidNow = source.paidNow ?? null;
  let pending: PendingPayment | null = source.pending ? { ...source.pending } : null;
  let paid: number | null = null;
  let hasPendingGtTotal = false;

  // Step 5a: Sanitize dueDate against today (never throw on malformed dates)
  if (pending?.dueDate) {
    const dueISO = tryToISTDateISO(pending.dueDate);
    if (!dueISO || dueISO < todayISO) {
      pending = { ...pending, dueDate: null };
    } else {
      pending = { ...pending, dueDate: dueISO };
    }
  }

  if (total === null) {
    paid = null;
  } else {
    if (
      paidNow !== null &&
      (pending === null || pending.amount === null || pending.derived === true)
    ) {
      const derivedPending = total - paidNow;
      pending = {
        amount: derivedPending,
        dueDate: pending?.dueDate ?? null,
        ...(pending?.dueText ? { dueText: pending.dueText } : {}),
        derived: true,
        ...(pending?.sourceText ? { sourceText: pending.sourceText } : {}),
      };
    }

    if (!hasInvalidDiscountTotal && pending !== null && pending.amount !== null) {
      if (pending.amount > total) {
        hasPendingGtTotal = true;
        slipFlags.add('pending_gt_total');
        paid = null;
      } else if (pending.amount < 0) {
        // Advance exceeded total; treat as conflict requiring clarification
        hasPendingGtTotal = true;
        slipFlags.add('pending_gt_total');
        paid = null;
      } else {
        paid = total - pending.amount;
      }
    } else {
      paid = paidNow;
    }
  }

  // Step 5b: Sanitize warranty & phone
  let warranty = source.warranty ? { ...source.warranty } : null;
  if (warranty) {
    const m = warranty.months ?? 0;
    const d = warranty.days ?? 0;
    if (m <= 0 && d <= 0) {
      warranty = null;
    } else {
      warranty = {
        months: m > 0 ? m : null,
        days: d > 0 ? d : null,
        endDate: resolveWarrantyEndDate({ months: warranty.months, days: warranty.days }, now),
        scope: warranty.scope ?? null,
      };
    }
  }

  const sanitizedCustomer = {
    name: source.customer?.name ?? null,
    phone: sanitizeIndianPhone(source.customer?.phone),
  };

  // Step 6: pickOneQuestion (strict priority order)
  let question: Question | undefined;

  if (missingPriceItems.length > 0) {
    const targetItem = missingPriceItems[0]!;
    if (missingPriceItems.length === 1 && statedTotal !== null) {
      const implied = statedTotal - computedSum;
      if (implied > 0) {
        question = {
          id: `q-missing_price-${targetItem.id}`,
          type: 'missing_price',
          itemId: targetItem.id,
          item: targetItem.name,
          display: formatTemplate(STRINGS.spoken.s03b.display, {
            item: targetItem.name,
            implied: formatINR(implied),
          }),
          tts: formatTemplate(STRINGS.spoken.s03b.tts, {
            item: targetItem.name,
            implied,
          }),
          chips: [formatINR(implied)],
          impliedAmount: implied,
        };
      }
    }
    if (!question) {
      question = {
        id: `q-missing_price-${targetItem.id}`,
        type: 'missing_price',
        itemId: targetItem.id,
        item: targetItem.name,
        display: formatTemplate(STRINGS.spoken.s03.display, {
          item: targetItem.name,
        }),
        tts: formatTemplate(STRINGS.spoken.s03.tts, {
          item: targetItem.name,
        }),
        chips: [],
      };
    }
  } else if (hasTotalConflict && statedTotal !== null) {
    const sumFormatted = formatINR(computedSum);
    const statedFormatted = formatINR(statedTotal);
    question = {
      id: 'q-total_conflict',
      type: 'total_conflict',
      display: formatTemplate(STRINGS.spoken.s04.display, {
        stated: statedFormatted,
        sum: sumFormatted,
      }),
      tts: formatTemplate(STRINGS.spoken.s04.tts, {
        stated: statedTotal,
        sum: computedSum,
      }),
      chips: [
        formatTemplate(STRINGS.spoken.s04.chipJod, { sum: sumFormatted }),
        formatTemplate(STRINGS.spoken.s04.chipTotal, { stated: statedFormatted }),
      ],
    };
  } else if (hasInvalidDiscountTotal) {
    const discountItem = verifiedItems.find((it) => it.kind === 'discount');
    const itemName = discountItem?.name ?? 'Discount';
    question = {
      id: 'q-invalid_total',
      type: 'invalid_total',
      ...(discountItem ? { itemId: discountItem.id } : {}),
      item: itemName,
      display: formatTemplate(STRINGS.spoken.invalidDiscount.display, { item: itemName }),
      tts: formatTemplate(STRINGS.spoken.invalidDiscount.tts, { item: itemName }),
      chips: [],
    };
  } else if (hasPendingGtTotal && total !== null && pending?.amount != null) {
    const pendingVal = pending.amount < 0 ? paidNow ?? Math.abs(pending.amount) : pending.amount;
    question = {
      id: 'q-pending_gt_total',
      type: 'pending_gt_total',
      display: formatTemplate(STRINGS.spoken.s06.display, {
        total: formatINR(total),
        pending: formatINR(pendingVal),
      }),
      tts: formatTemplate(STRINGS.spoken.s06.tts, {
        total,
        pending: pendingVal,
      }),
      chips: [
        formatTemplate(STRINGS.spoken.s06.chipMax, { total: formatINR(total) }),
        STRINGS.spoken.s06.chipPaid,
      ],
    };
  } else if (blockingRangeItem) {
    const { item, type, suggestedAmount } = blockingRangeItem;
    const entered = item.amount ?? 0;
    if (type === 'magnitude_slip' && suggestedAmount !== undefined) {
      question = {
        id: `q-magnitude_slip-${item.id}`,
        type: 'magnitude_slip',
        itemId: item.id,
        item: item.name,
        display: formatTemplate(STRINGS.spoken.s05.display, {
          item: item.name,
          entered: formatINR(entered),
          suggested: formatINR(suggestedAmount),
        }),
        tts: formatTemplate(STRINGS.spoken.s05.tts, {
          item: item.name,
          entered,
          suggested: suggestedAmount,
        }),
        chips: [formatINR(suggestedAmount), formatINR(entered)],
        suggestedAmount,
      };
    } else {
      question = {
        id: `q-out_of_typical_range-${item.id}`,
        type: 'out_of_typical_range',
        itemId: item.id,
        item: item.name,
        display: formatTemplate(STRINGS.spoken.s05Range.display, {
          item: item.name,
          entered: formatINR(entered),
        }),
        tts: formatTemplate(STRINGS.spoken.s05Range.tts, {
          item: item.name,
          entered,
        }),
        chips: [formatINR(entered)],
      };
    }
  }

  const finalFlags = [...slipFlags];
  const status: Slip['status'] =
    existingSlip?.status === 'confirmed' || existingSlip?.status === 'sent'
      ? existingSlip.status
      : question
        ? 'needs_input'
        : 'draft';

  const slip: Slip = {
    id: existingSlip?.id ?? `slip-${todayISO.replace(/-/g, '')}-draft`,
    ...(existingSlip?.slipNo ? { slipNo: existingSlip.slipNo } : {}),
    status,
    createdAt: existingSlip?.createdAt ?? now,
    updatedAt: now,
    ...(existingSlip?.lockedAt ? { lockedAt: existingSlip.lockedAt } : {}),
    trade,
    customer: sanitizedCustomer,
    place: source.place ?? null,
    vehicle: source.vehicle ?? null,
    items: verifiedItems,
    statedTotal,
    total,
    totalDerived,
    paid,
    paidNow,
    pending,
    warranty,
    notes: source.notes ?? null,
    flags: finalFlags,
    transcript: existingSlip?.transcript ?? {
      raw: input?.transcript ?? '',
      clean: cleaned?.text ?? input?.transcript ?? '',
      provider: input?.provider ?? 'rules',
      ...(input?.lang ? { lang: input.lang } : {}),
      quality: cleaned?.quality ?? 1,
    },
    ...(existingSlip?.audioId || input?.audioId
      ? { audioId: existingSlip?.audioId ?? input?.audioId }
      : {}),
    sync: existingSlip?.sync ?? 'local_only',
    ...(existingSlip?.whatsappLink ? { whatsappLink: existingSlip.whatsappLink } : {}),
  };

  return {
    slip,
    ...(question ? { question } : {}),
    flags: finalFlags,
  };
}

export function shouldShowDetailAnswerInput(question?: Question): boolean {
  return Boolean(question && question.type !== 'total_conflict');
}

export async function stage3Verify(state: PipelineState): Promise<Partial<PipelineState>> {
  const started = performance.now();
  const verified = verifySlip({
    extracted: state.extracted,
    existingSlip: state.verified?.slip,
    cleaned: state.cleaned,
    now: state.now,
    trade: state.input.trade,
    input: state.input,
  });
  const ms = Math.max(1, Math.round(performance.now() - started));

  return {
    verified,
    trace: [
      ...state.trace,
      {
        stage: 3,
        node: 'verifier',
        ms,
        inputSummary: `items=${verified.slip.items.length}, stated=${verified.slip.statedTotal ?? 'null'}`,
        outputSummary: `status=${verified.slip.status}, total=${verified.slip.total ?? 'null'}, q=${verified.question?.type ?? 'none'}`,
      },
    ],
  };
}
