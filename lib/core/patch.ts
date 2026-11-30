import { resolveDueDate, resolveWarrantyEndDate } from '@/lib/core/dates';
import { matchGlossaryPhrase } from '@/lib/core/glossary';
import {
  formatCustomerNameKeepHonorific,
  matchItemInSlip,
  parseIntent,
} from '@/lib/core/intents';
import { verifySlip } from '@/lib/core/stage3-verify';
import { buildStage4Output } from '@/lib/core/stage4-build';
import { STRINGS } from '@/lib/i18n/strings';
import type {
  LineItem,
  ParsedIntent,
  PatchApiOutput,
  PipelineState,
  Question,
  Slip,
} from '@/lib/core/types';

function formatTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const val = vars[key];
    return val !== undefined ? String(val) : `{${key}}`;
  });
}

function nextItemId(items: LineItem[]): string {
  let maxNum = items.length;
  for (const it of items) {
    const m = it.id.match(/(\d+)$/);
    if (m) {
      const n = Number.parseInt(m[1]!, 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return `item-${maxNum + 1}`;
}

export interface ApplyPatchResult {
  slip: Slip;
  patched: boolean;
  changedFields: string[];
  ambiguousQuestion?: Question;
}

export function applySlipPatch(
  slip: Slip,
  intent: ParsedIntent,
  now: string,
): ApplyPatchResult {
  if (intent.ambiguousItems && intent.ambiguousItems.length >= 2) {
    const a = intent.ambiguousItems[0]!;
    const b = intent.ambiguousItems[1]!;
    return {
      slip,
      patched: false,
      changedFields: [],
      ambiguousQuestion: {
        id: `q-ambiguous-${a.id}-${b.id}`,
        type: 'ambiguous_item',
        display: formatTemplate(STRINGS.spoken.ambiguousItem.display, {
          a: a.name,
          b: b.name,
        }),
        tts: formatTemplate(STRINGS.spoken.ambiguousItem.tts, {
          a: a.name,
          b: b.name,
        }),
        chips: [a.name, b.name],
      },
    };
  }

  switch (intent.intent) {
    case 'fix.set_amount':
    case 'answer': {
      if (intent.itemId || intent.itemName) {
        const targetIdx = slip.items.findIndex(
          (it) =>
            (intent.itemId && it.id === intent.itemId) ||
            (intent.itemName &&
              it.name.toLowerCase() === intent.itemName.toLowerCase()),
        );
        if (targetIdx === -1 || intent.amount === undefined) {
          return { slip, patched: false, changedFields: [] };
        }
        const target = slip.items[targetIdx]!;
        const wasPlausibilityFlagged =
          target.flags.includes('possible_magnitude_slip') ||
          target.flags.includes('out_of_typical_range');
        const isConfirmingAmount =
          Boolean(intent.confirmed) ||
          (wasPlausibilityFlagged && target.amount === intent.amount);
        const updatedItem: LineItem = {
          ...target,
          amount: intent.amount,
          ...(isConfirmingAmount
            ? { confirmedAmount: intent.amount }
            : { confirmedAmount: undefined }),
          flags: target.flags.filter(
            (f) =>
              f !== 'missing_price' &&
              f !== 'amount_not_in_transcript' &&
              f !== 'possible_magnitude_slip' &&
              f !== 'out_of_typical_range',
          ),
        };
        const updatedItems = slip.items.map((it, idx) =>
          idx === targetIdx ? updatedItem : it,
        );
        const anyUnverifiedItem = updatedItems.some((it) =>
          it.flags.includes('amount_not_in_transcript'),
        );
        return {
          slip: {
            ...slip,
            items: updatedItems,
            flags: anyUnverifiedItem
              ? slip.flags
              : slip.flags.filter((f) => f !== 'amount_not_in_transcript'),
          },
          patched: true,
          changedFields: [`items[${target.name}].amount`],
        };
      }

      // Answer without itemId -> pending amount update (e.g. G06 pending_gt_total)
      if (intent.amount !== undefined) {
        if (intent.amount === 0) {
          return {
            slip: {
              ...slip,
              paidNow: null,
              pending: { amount: 0, dueDate: null },
            },
            patched: true,
            changedFields: ['pending.amount'],
          };
        }
        return {
          slip: {
            ...slip,
            paidNow: null,
            pending: {
              amount: intent.amount,
              dueDate: slip.pending?.dueDate ?? null,
              ...(slip.pending?.dueText ? { dueText: slip.pending.dueText } : {}),
              derived: false,
            },
          },
          patched: true,
          changedFields: ['pending.amount'],
        };
      }

      return { slip, patched: false, changedFields: [] };
    }

    case 'fix.add_item': {
      if (!intent.itemName) {
        return { slip, patched: false, changedFields: [] };
      }
      const isDiscountName = /^(?:discount|chhoot|chhut|rebate|kam\s+kiya)$/i.test(
        intent.itemName.trim(),
      );
      const glossaryMatch = isDiscountName
        ? null
        : matchGlossaryPhrase(intent.itemName, slip.trade);
      const canonicalName = isDiscountName
        ? 'Discount'
        : (glossaryMatch?.best.canonical ?? intent.itemName);
      const kind = isDiscountName
        ? 'discount'
        : (glossaryMatch?.best.kind ?? 'other');
      const newItem: LineItem = {
        id: nextItemId(slip.items),
        kind,
        name: canonicalName,
        qty: 1,
        amount: intent.amount ?? null,
        flags: [],
      };
      return {
        slip: {
          ...slip,
          items: [...slip.items, newItem],
        },
        patched: true,
        changedFields: [`items[+${canonicalName}]`],
      };
    }

    case 'fix.remove_item': {
      const targetIdx = slip.items.findIndex(
        (it) =>
          (intent.itemId && it.id === intent.itemId) ||
          (intent.itemName &&
            it.name.toLowerCase() === intent.itemName.toLowerCase()),
      );
      if (targetIdx === -1) {
        return { slip, patched: false, changedFields: [] };
      }
      const removed = slip.items[targetIdx]!;
      return {
        slip: {
          ...slip,
          items: slip.items.filter((_, idx) => idx !== targetIdx),
        },
        patched: true,
        changedFields: [`items[-${removed.name}]`],
      };
    }

    case 'fix.pending': {
      if (intent.amount === undefined) {
        return { slip, patched: false, changedFields: [] };
      }
      if (intent.amount === 0) {
        return {
          slip: {
            ...slip,
            paidNow: null,
            pending: { amount: 0, dueDate: null },
          },
          patched: true,
          changedFields: ['pending'],
        };
      }
      const dueText = intent.dueText ?? slip.pending?.dueText;
      const dueDate = intent.dueText
        ? resolveDueDate(intent.dueText, now)
        : (slip.pending?.dueDate ?? null);
      return {
        slip: {
          ...slip,
          paidNow: null,
          pending: {
            amount: intent.amount,
            dueDate,
            ...(dueText ? { dueText } : {}),
            derived: false,
          },
        },
        patched: true,
        changedFields: ['pending.amount'],
      };
    }

    case 'fix.due': {
      if (!intent.dueText) {
        return { slip, patched: false, changedFields: [] };
      }
      const dueDate = resolveDueDate(intent.dueText, now);
      return {
        slip: {
          ...slip,
          pending: {
            amount: slip.pending?.amount ?? null,
            dueDate,
            dueText: intent.dueText,
            ...(slip.pending?.derived !== undefined
              ? { derived: slip.pending.derived }
              : {}),
          },
        },
        patched: true,
        changedFields: ['pending.dueDate'],
      };
    }

    case 'fix.warranty': {
      const months = intent.months ?? null;
      const days = intent.days ?? null;
      if ((months === null || months <= 0) && (days === null || days <= 0)) {
        return {
          slip: {
            ...slip,
            warranty: null,
          },
          patched: true,
          changedFields: ['warranty'],
        };
      }
      const endDate = resolveWarrantyEndDate({ months, days }, now);
      return {
        slip: {
          ...slip,
          warranty: {
            months,
            days,
            endDate,
            scope: slip.warranty?.scope ?? null,
          },
        },
        patched: true,
        changedFields: ['warranty'],
      };
    }

    case 'fix.customer': {
      if (!intent.customerName) {
        return { slip, patched: false, changedFields: [] };
      }
      return {
        slip: {
          ...slip,
          customer: {
            ...slip.customer,
            name: intent.customerName,
          },
        },
        patched: true,
        changedFields: ['customer.name'],
      };
    }

    case 'resolve.total': {
      if (intent.choice === 'computed') {
        return {
          slip: {
            ...slip,
            statedTotal: null,
          },
          patched: true,
          changedFields: ['statedTotal'],
        };
      }
      if (intent.choice === 'stated' && slip.statedTotal !== null) {
        let computedSum = 0;
        for (const it of slip.items) {
          if (it.amount === null) continue;
          const line = it.amount * it.qty;
          computedSum += it.kind === 'discount' ? -line : line;
        }
        const diff = slip.statedTotal - computedSum;
        if (diff === 0) {
          return { slip, patched: true, changedFields: [] };
        }
        const adjustmentItem: LineItem =
          diff > 0
            ? {
                id: nextItemId(slip.items),
                kind: 'other',
                name: 'Other',
                qty: 1,
                amount: diff,
                flags: [],
              }
            : {
                id: nextItemId(slip.items),
                kind: 'discount',
                name: 'Discount',
                qty: 1,
                amount: Math.abs(diff),
                flags: [],
              };
        return {
          slip: {
            ...slip,
            items: [...slip.items, adjustmentItem],
          },
          patched: true,
          changedFields: [`items[+${adjustmentItem.name}]`],
        };
      }
      return { slip, patched: false, changedFields: [] };
    }

    default:
      return { slip, patched: false, changedFields: [] };
  }
}

export interface VoiceReplyOutcome {
  action: 'confirm' | 'cancel' | 'repeat' | 'patched' | 'ask' | 'unknown';
  intent: ParsedIntent;
  changedFields: string[];
  state: PipelineState;
}

export function applyVoiceReply(
  state: PipelineState,
  utterance: string,
): VoiceReplyOutcome {
  const started = performance.now();
  const currentSlip = state.verified?.slip;
  const activeQuestion = state.verified?.question;
  const intent = parseIntent(utterance, currentSlip, activeQuestion);

  if (intent.intent === 'confirm') {
    if (currentSlip?.status === 'needs_input' || activeQuestion) {
      return { action: 'ask', intent, changedFields: [], state };
    }
    return { action: 'confirm', intent, changedFields: [], state };
  }
  if (intent.intent === 'cancel') {
    return { action: 'cancel', intent, changedFields: [], state };
  }
  if (intent.intent === 'repeat') {
    return { action: 'repeat', intent, changedFields: [], state };
  }
  if (intent.intent === 'unknown' || !currentSlip) {
    return { action: 'unknown', intent, changedFields: [], state };
  }

  const wasNeedsInput = currentSlip.status === 'needs_input';
  const patchResult = applySlipPatch(currentSlip, intent, state.now);

  if (patchResult.ambiguousQuestion) {
    const nextState: PipelineState = {
      ...state,
      verified: {
        slip: { ...currentSlip, status: 'needs_input' },
        question: patchResult.ambiguousQuestion,
        flags: currentSlip.flags,
      },
      trace: [
        ...state.trace,
        {
          stage: 'patch',
          node: 'ambiguousItem',
          ms: Math.max(1, Math.round(performance.now() - started)),
          inputSummary: utterance,
          outputSummary: patchResult.ambiguousQuestion.display,
        },
      ],
    };
    return {
      action: 'ask',
      intent,
      changedFields: [],
      state: nextState,
    };
  }

  if (!patchResult.patched) {
    return { action: 'unknown', intent, changedFields: [], state };
  }

  // Re-run Stage 3 (Verifier) and Stage 4 (Builder) ONLY — never Stage 1 or Stage 2!
  const newVerified = verifySlip({
    existingSlip: patchResult.slip,
    cleaned: state.cleaned,
    now: state.now,
    trade: patchResult.slip.trade,
    input: state.input,
  });

  const isFixAfterCheck = !wasNeedsInput && !newVerified.question;
  const newBuilt = buildStage4Output(newVerified.slip, state.now, {
    settings: state.settings,
    isFix: isFixAfterCheck,
  });

  if (newVerified.question) {
    newBuilt.spoken = {
      display: newVerified.question.display,
      tts: newVerified.question.tts,
    };
  }

  const ms = Math.max(1, Math.round(performance.now() - started));
  const nextState: PipelineState = {
    ...state,
    verified: newVerified,
    built: newBuilt,
    trace: [
      ...state.trace,
      {
        stage: 'patch',
        node: intent.intent,
        ms,
        inputSummary: utterance,
        outputSummary: `changed=${patchResult.changedFields.join(',')}, total=${newVerified.slip.total ?? 'null'}`,
      },
    ],
  };

  return {
    action: newVerified.question ? 'ask' : 'patched',
    intent,
    changedFields: patchResult.changedFields,
    state: nextState,
  };
}

export function patchApiOutputToIntent(
  apiOut: PatchApiOutput,
  raw: string,
  slip?: Slip,
): ParsedIntent {
  const cleaned = raw.trim();
  const trade = slip?.trade ?? 'other';

  const resolveSlipItem = (): {
    matched?: LineItem;
    ambiguous?: LineItem[];
    resolvedName?: string;
  } => {
    if (apiOut.itemId && slip) {
      const byId = slip.items.find((it) => it.id === apiOut.itemId);
      if (byId) {
        return { matched: byId, resolvedName: byId.name };
      }
    }
    if (apiOut.name) {
      const res = matchItemInSlip(apiOut.name, slip, trade);
      return {
        matched: res.best,
        ambiguous: res.ambiguous,
        resolvedName: res.resolvedName,
      };
    }
    return {};
  };

  switch (apiOut.intent) {
    case 'confirm':
      return { intent: 'confirm', raw, cleaned };
    case 'cancel':
      return { intent: 'cancel', raw, cleaned };
    case 'repeat':
      return { intent: 'repeat', raw, cleaned };
    case 'set_amount': {
      const { matched, ambiguous, resolvedName } = resolveSlipItem();
      if (ambiguous && ambiguous.length >= 2) {
        return {
          intent: 'fix.set_amount',
          raw,
          cleaned,
          ...(apiOut.amount != null ? { amount: apiOut.amount } : {}),
          ambiguousItems: ambiguous,
        };
      }
      const isFlaggedSameAmount = Boolean(
        matched &&
          apiOut.amount != null &&
          matched.amount === apiOut.amount &&
          (matched.flags.includes('possible_magnitude_slip') ||
            matched.flags.includes('out_of_typical_range')),
      );
      const hasConfirmCue = /\b(?:hi\s+hai|sahi\s+hai|pakka|confirm|theek\s+hai|thik\s+hai)\b/i.test(
        raw,
      );
      return {
        intent: 'fix.set_amount',
        raw,
        cleaned,
        ...(matched
          ? { itemId: matched.id, itemName: matched.name }
          : resolvedName
            ? { itemName: resolvedName }
            : apiOut.name
              ? { itemName: apiOut.name }
              : {}),
        ...(apiOut.amount != null ? { amount: apiOut.amount } : {}),
        ...(isFlaggedSameAmount || (matched && hasConfirmCue) ? { confirmed: true } : {}),
      };
    }
    case 'add_item': {
      const isDiscount = Boolean(
        apiOut.name && /^(?:discount|chhoot|chhut|rebate|kam\s+kiya)$/i.test(apiOut.name.trim()),
      );
      const glossaryMatch =
        apiOut.name && !isDiscount ? matchGlossaryPhrase(apiOut.name, trade) : null;
      const canonicalName = isDiscount
        ? 'Discount'
        : (glossaryMatch?.best.canonical ?? apiOut.name);
      return {
        intent: 'fix.add_item',
        raw,
        cleaned,
        ...(canonicalName ? { itemName: canonicalName } : {}),
        ...(apiOut.amount != null ? { amount: apiOut.amount } : {}),
      };
    }
    case 'remove_item': {
      const { matched, ambiguous, resolvedName } = resolveSlipItem();
      if (ambiguous && ambiguous.length >= 2) {
        return {
          intent: 'fix.remove_item',
          raw,
          cleaned,
          ambiguousItems: ambiguous,
        };
      }
      return {
        intent: 'fix.remove_item',
        raw,
        cleaned,
        ...(matched
          ? { itemId: matched.id, itemName: matched.name }
          : resolvedName
            ? { itemName: resolvedName }
            : apiOut.name
              ? { itemName: apiOut.name }
              : {}),
      };
    }
    case 'set_pending':
      if (apiOut.amount == null && apiOut.dueText) {
        return {
          intent: 'fix.due',
          raw,
          cleaned,
          dueText: apiOut.dueText,
        };
      }
      return {
        intent: 'fix.pending',
        raw,
        cleaned,
        ...(apiOut.amount != null ? { amount: apiOut.amount } : {}),
        ...(apiOut.dueText ? { dueText: apiOut.dueText } : {}),
      };
    case 'set_due':
      return {
        intent: 'fix.due',
        raw,
        cleaned,
        ...(apiOut.dueText ? { dueText: apiOut.dueText } : {}),
      };
    case 'set_warranty':
      return {
        intent: 'fix.warranty',
        raw,
        cleaned,
        months: apiOut.months ?? null,
        days: null,
      };
    case 'set_customer': {
      const formatted = apiOut.customerName?.trim()
        ? formatCustomerNameKeepHonorific(apiOut.customerName.trim())
        : '';
      return {
        intent: 'fix.customer',
        raw,
        cleaned,
        ...(formatted ? { customerName: formatted } : {}),
      };
    }
    default:
      return { intent: 'unknown', raw, cleaned };
  }
}
