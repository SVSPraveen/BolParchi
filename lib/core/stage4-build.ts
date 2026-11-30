import {
  formatDisplayDate,
  formatDueDateForWhatsApp,
  formatDueDayForSpeech,
} from '@/lib/core/dates';
import { getTradeLabel } from '@/lib/core/glossary';
import { formatINR, numberToHindiWords } from '@/lib/core/numbers';
import { STRINGS } from '@/lib/i18n/strings';
import type {
  BuiltOutput,
  PipelineState,
  ReceiptCardRow,
  ReceiptCardVM,
  Reminder,
  Slip,
  SpokenLines,
  WorkerSettings,
} from '@/lib/core/types';

export const DEFAULT_WORKER_SETTINGS: WorkerSettings = {
  workerName: 'Ramesh',
  businessName: 'BolParchi Repair',
  workerPhone: '',
  nextSlipNo: STRINGS.whatsapp.draftSlipNo,
  ttsNumberWords: false,
};

function formatTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const val = vars[key];
    return val !== undefined ? String(val) : `{${key}}`;
  });
}

function formatTtsNumber(n: number, useWords: boolean | undefined): string {
  return useWords ? numberToHindiWords(n) : formatINR(n);
}

export function buildSpokenCheck(
  slip: Slip,
  now: string,
  options?: { isFix?: boolean; ttsNumberWords?: boolean },
): SpokenLines {
  const total = slip.total ?? 0;
  const totalDisplay = formatINR(total);
  const totalTts = formatTtsNumber(total, options?.ttsNumberWords);

  let display = formatTemplate(STRINGS.spoken.s01.baseDisplay, { total: totalDisplay });
  let tts = formatTemplate(STRINGS.spoken.s01.baseTts, { total: totalTts });

  if (slip.pending !== null && slip.pending.amount !== null) {
    if (slip.pending.amount === 0) {
      display += STRINGS.spoken.s01.paidDisplay;
      tts += STRINGS.spoken.s01.paidTts;
    } else if (slip.pending.amount > 0) {
      const pendingDisplay = formatINR(slip.pending.amount);
      const pendingTts = formatTtsNumber(slip.pending.amount, options?.ttsNumberWords);
      if (slip.pending.dueDate) {
        const day = formatDueDayForSpeech(slip.pending.dueDate, now);
        display += formatTemplate(STRINGS.spoken.s01.pendingWithDayDisplay, {
          pending: pendingDisplay,
          day,
        });
        tts += formatTemplate(STRINGS.spoken.s01.pendingWithDayTts, {
          pending: pendingTts,
          day,
        });
      } else {
        display += formatTemplate(STRINGS.spoken.s01.pendingDisplay, {
          pending: pendingDisplay,
        });
        tts += formatTemplate(STRINGS.spoken.s01.pendingTts, {
          pending: pendingTts,
        });
      }
    }
  }

  if (slip.warranty) {
    if (slip.warranty.months && slip.warranty.months > 0) {
      display += formatTemplate(STRINGS.spoken.s01.warrantyMonthsDisplay, {
        m: slip.warranty.months,
      });
      tts += formatTemplate(STRINGS.spoken.s01.warrantyMonthsTts, {
        m: slip.warranty.months,
      });
    } else if (slip.warranty.days && slip.warranty.days > 0) {
      display += formatTemplate(STRINGS.spoken.s01.warrantyDaysDisplay, {
        d: slip.warranty.days,
      });
      tts += formatTemplate(STRINGS.spoken.s01.warrantyDaysTts, {
        d: slip.warranty.days,
      });
    }
  }

  const customerName = slip.customer.name || STRINGS.spoken.defaultCustomer;
  display += formatTemplate(STRINGS.spoken.s01.closeDisplay, { name: customerName });
  tts += formatTemplate(STRINGS.spoken.s01.closeTts, { name: customerName });

  if (options?.isFix) {
    display = `${STRINGS.spoken.s07.prefixDisplay}${display}`;
    tts = `${STRINGS.spoken.s07.prefixTts}${tts}`;
  }

  return { display, tts };
}

export function buildSentConfirmation(
  slip: Slip,
  now: string,
  options?: { ttsNumberWords?: boolean },
): SpokenLines {
  const pendingAmt = slip.pending?.amount ?? null;
  if (pendingAmt === null || pendingAmt <= 0) {
    return {
      display: STRINGS.spoken.s08.settledDisplay,
      tts: STRINGS.spoken.s08.settledTts,
    };
  }

  const pendingDisplay = formatINR(pendingAmt);
  const pendingTts = formatTtsNumber(pendingAmt, options?.ttsNumberWords);

  if (slip.pending?.dueDate) {
    const day = formatDueDayForSpeech(slip.pending.dueDate, now);
    return {
      display: formatTemplate(STRINGS.spoken.s08.withDueDisplay, {
        day,
        pending: pendingDisplay,
      }),
      tts: formatTemplate(STRINGS.spoken.s08.withDueTts, {
        day,
        pending: pendingTts,
      }),
    };
  }

  return {
    display: formatTemplate(STRINGS.spoken.s08.noDueDisplay, {
      pending: pendingDisplay,
    }),
    tts: formatTemplate(STRINGS.spoken.s08.noDueTts, {
      pending: pendingTts,
    }),
  };
}

export function buildWhatsAppMessage(
  slip: Slip,
  now: string,
  settings?: WorkerSettings,
): { whatsappText: string; whatsappLink: string } {
  const cfg = settings ?? DEFAULT_WORKER_SETTINGS;
  const slipNo = slip.slipNo ?? cfg.nextSlipNo ?? STRINGS.whatsapp.draftSlipNo;
  const businessName = cfg.businessName || getTradeLabel(slip.trade);
  const workerName = cfg.workerName || DEFAULT_WORKER_SETTINGS.workerName;
  const workerPhone = cfg.workerPhone?.trim() ?? '';

  const customerDisplay = slip.customer.name || STRINGS.spoken.defaultCustomer;
  const contextParts = [slip.place, slip.vehicle].filter((x): x is string => Boolean(x));
  const customerLine =
    contextParts.length > 0 ? `${customerDisplay} · ${contextParts.join(' · ')}` : customerDisplay;

  const dateLine = `📅 ${formatDisplayDate(slip.createdAt || now)}`;

  const itemLines = slip.items.map((item) => {
    const qtySuffix = item.qty > 1 ? ` x${item.qty}` : '';
    if (item.amount === null) {
      return `• ${item.name}${qtySuffix} ?`;
    }
    const lineAmount = item.amount * item.qty;
    if (item.kind === 'discount') {
      return `• ${item.name}${qtySuffix} -₹${formatINR(lineAmount)}`;
    }
    return `• ${item.name}${qtySuffix} ₹${formatINR(lineAmount)}`;
  });

  const totalLine =
    slip.total !== null
      ? formatTemplate(STRINGS.whatsapp.totalLine, { total: formatINR(slip.total) })
      : STRINGS.whatsapp.totalUnknown;

  let paymentLine: string | null = null;
  if (slip.pending !== null && slip.pending.amount !== null) {
    if (slip.pending.amount === 0) {
      paymentLine = formatTemplate(STRINGS.whatsapp.paidFullLine, {
        total: formatINR(slip.total ?? 0),
      });
    } else if (slip.pending.amount > 0) {
      const base = formatTemplate(STRINGS.whatsapp.pendingLine, {
        paid: formatINR(slip.paid ?? 0),
        pending: formatINR(slip.pending.amount),
      });
      if (slip.pending.dueDate) {
        paymentLine = `${base} (${formatDueDateForWhatsApp(slip.pending.dueDate)})`;
      } else {
        paymentLine = base;
      }
    }
  }

  let warrantyLine: string | null = null;
  if (slip.warranty) {
    let durationLabel = '';
    if (slip.warranty.months && slip.warranty.months > 0) {
      durationLabel =
        slip.warranty.months === 1
          ? STRINGS.whatsapp.monthSingular
          : formatTemplate(STRINGS.whatsapp.monthPlural, { m: slip.warranty.months });
    } else if (slip.warranty.days && slip.warranty.days > 0) {
      durationLabel =
        slip.warranty.days === 1
          ? STRINGS.whatsapp.daySingular
          : formatTemplate(STRINGS.whatsapp.dayPlural, { d: slip.warranty.days });
    }
    if (durationLabel) {
      const scopePart = slip.warranty.scope ? ` · ${slip.warranty.scope}` : '';
      const endPart = slip.warranty.endDate
        ? ` (${formatTemplate(STRINGS.whatsapp.warrantyTill, {
            endDate: formatDisplayDate(slip.warranty.endDate),
          })})`
        : '';
      warrantyLine = `${STRINGS.whatsapp.warrantyPrefix}${durationLabel}${scopePart}${endPart}`;
    }
  }

  const footerBase = formatTemplate(STRINGS.whatsapp.footer, { workerName });
  const footerLine = workerPhone ? `${footerBase} · ${workerPhone}` : footerBase;

  const headerLine = formatTemplate(STRINGS.whatsapp.header, { slipNo, businessName });
  const renderBlocks = (lines: string[]): string => {
    const blocks: string[] = [
      [headerLine, customerLine, dateLine].join('\n'),
      [
        ...lines,
        STRINGS.whatsapp.divider,
        totalLine,
        ...(paymentLine ? [paymentLine] : []),
      ].join('\n'),
      ...(warrantyLine ? [warrantyLine] : []),
      footerLine,
    ];
    return blocks.join('\n\n');
  };

  let whatsappText = renderBlocks(itemLines);
  if (whatsappText.length > 1000 && itemLines.length > 0) {
    // Collapse middle items first so total, payment, warranty, and footer survive intact
    const totalCount = itemLines.length;
    for (let kept = totalCount - 1; kept >= 0; kept--) {
      const omitted = totalCount - kept;
      const headCount = Math.ceil(kept / 2);
      const tailCount = kept - headCount;
      const summaryLine = formatTemplate(STRINGS.whatsapp.collapsedItems, {
        count: omitted,
      });
      const candidateLines = [
        ...itemLines.slice(0, headCount),
        summaryLine,
        ...(tailCount > 0 ? itemLines.slice(totalCount - tailCount) : []),
      ];
      const candidate = renderBlocks(candidateLines);
      if (candidate.length <= 1000) {
        whatsappText = candidate;
        break;
      }
      if (kept === 0) {
        whatsappText = candidate;
      }
    }
  }
  if (whatsappText.length > 1000) {
    whatsappText = whatsappText.slice(0, 997) + '...';
  }

  const encoded = encodeURIComponent(whatsappText);
  const whatsappLink = slip.customer.phone
    ? `https://wa.me/91${slip.customer.phone}?text=${encoded}`
    : `https://wa.me/?text=${encoded}`;

  return { whatsappText, whatsappLink };
}

export function buildReceiptCard(
  slip: Slip,
  now: string,
  settings?: WorkerSettings,
): ReceiptCardVM {
  const cfg = settings ?? DEFAULT_WORKER_SETTINGS;
  const rows: ReceiptCardRow[] = slip.items.map((item) => ({
    id: item.id,
    kind: item.kind,
    name: item.name,
    ...(item.heardAs ? { heardAs: item.heardAs } : {}),
    qty: item.qty,
    amount: item.amount,
    flags: item.flags,
    isAmber:
      item.flags.includes('missing_price') ||
      item.flags.includes('possible_magnitude_slip') ||
      item.flags.includes('out_of_typical_range') ||
      item.flags.includes('amount_not_in_transcript'),
  }));

  const contextParts = [slip.place, slip.vehicle].filter((x): x is string => Boolean(x));
  const hasBlockingFlags = slip.status === 'needs_input';

  return {
    slipNoPlaceholder: slip.slipNo ?? cfg.nextSlipNo ?? STRINGS.whatsapp.draftSlipNo,
    dateLabel: formatDisplayDate(slip.createdAt || now),
    tradeLabel: getTradeLabel(slip.trade),
    customerName: slip.customer.name || STRINGS.spoken.defaultCustomer,
    placeLabel: contextParts.length > 0 ? contextParts.join(' · ') : null,
    rows,
    total: slip.total,
    totalDisplay: slip.total !== null ? `₹${formatINR(slip.total)}` : '?',
    paid: slip.paid,
    pendingAmount: slip.pending?.amount ?? null,
    pendingDueDate: slip.pending?.dueDate ?? null,
    pendingDueLabel: slip.pending?.dueDate
      ? formatDueDateForWhatsApp(slip.pending.dueDate)
      : (slip.pending?.dueText ?? null),
    warrantyMonths: slip.warranty?.months ?? null,
    warrantyDays: slip.warranty?.days ?? null,
    warrantyEndDate: slip.warranty?.endDate ?? null,
    warrantyEndLabel: slip.warranty?.endDate
      ? formatDisplayDate(slip.warranty.endDate)
      : null,
    warrantyScope: slip.warranty?.scope ?? null,
    canConfirm: !hasBlockingFlags && slip.total !== null,
    hasBlockingFlags,
  };
}

export function buildReminder(
  slip: Slip,
  settings?: WorkerSettings,
): Reminder | undefined {
  if (!slip.pending || slip.pending.amount === null || slip.pending.amount <= 0) {
    return undefined;
  }
  const cfg = settings ?? DEFAULT_WORKER_SETTINGS;
  const customerName = slip.customer.name || STRINGS.spoken.defaultCustomer;
  const slipNo = slip.slipNo ?? cfg.nextSlipNo ?? STRINGS.whatsapp.draftSlipNo;
  const workerName = cfg.workerName || DEFAULT_WORKER_SETTINGS.workerName;

  const nudgeText = formatTemplate(STRINGS.whatsapp.reminderNudge, {
    name: customerName,
    slipNo,
    amount: formatINR(slip.pending.amount),
    workerName,
  });
  const encoded = encodeURIComponent(nudgeText);
  const nudgeWhatsappLink = slip.customer.phone
    ? `https://wa.me/91${slip.customer.phone}?text=${encoded}`
    : `https://wa.me/?text=${encoded}`;

  return {
    slipId: slip.id,
    customer: customerName,
    customerPhone: slip.customer.phone,
    amount: slip.pending.amount,
    dueDate: slip.pending.dueDate,
    ...(slip.pending.dueText ? { dueText: slip.pending.dueText } : {}),
    nudgeText,
    nudgeWhatsappLink,
  };
}

export function buildStage4Output(
  slip: Slip,
  now: string,
  options?: { settings?: WorkerSettings; isFix?: boolean },
): BuiltOutput {
  const settings = options?.settings;
  const card = buildReceiptCard(slip, now, settings);
  const spoken = buildSpokenCheck(slip, now, {
    isFix: options?.isFix,
    ttsNumberWords: settings?.ttsNumberWords,
  });
  const { whatsappText, whatsappLink } = buildWhatsAppMessage(slip, now, settings);
  const reminder = buildReminder(slip, settings);

  return {
    card,
    spoken,
    whatsappText,
    whatsappLink,
    ...(reminder ? { reminder } : {}),
  };
}

export async function stage4Build(
  state: PipelineState,
  options?: { isFix?: boolean },
): Promise<Partial<PipelineState>> {
  const started = performance.now();
  const slip = state.verified?.slip;
  if (!slip) {
    throw new Error('stage4Build requires state.verified.slip');
  }

  const built = buildStage4Output(slip, state.now, {
    settings: state.settings,
    isFix: options?.isFix,
  });

  if (state.verified?.question) {
    built.spoken = {
      display: state.verified.question.display,
      tts: state.verified.question.tts,
    };
  }

  const ms = Math.max(1, Math.round(performance.now() - started));

  return {
    built,
    trace: [
      ...state.trace,
      {
        stage: 4,
        node: 'builder',
        ms,
        inputSummary: `status=${slip.status}, total=${slip.total ?? 'null'}`,
        outputSummary: `waLen=${built.whatsappText.length}, reminder=${Boolean(built.reminder)}`,
      },
    ],
  };
}
