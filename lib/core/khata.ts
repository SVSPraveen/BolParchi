import { formatDisplayDate } from '@/lib/core/dates';
import { formatINR, normalizeHindiScript } from '@/lib/core/numbers';
import type { SpokenLines, Trade } from '@/lib/core/types';
import { STRINGS } from '@/lib/i18n/strings';
import type {
  PendingSummary,
  ReminderRecord,
  SavedSlipRecord,
  TodayStats,
} from '@/lib/store/local-store';

export interface CustomerKhataMatch {
  customerName: string;
  normalizedKey: string;
  visitCount: number;
  lastVisitLabel: string | null;
  lastTrade: Trade | null;
  savedPhone: string | null;
  savedPlace: string | null;
  savedVehicle: string | null;
  priorPendingAmount: number;
  activeWarrantyLabel: string | null;
}

const STRIP_HONORIFICS_REGEX =
  /\b(?:ji|jee|sahab|saheb|bhai|bhaiya|garu|anna|akka|chechi|sheth|babu|dada|sir|madam)\b/gi;

export function normalizeCustomerKhataKey(rawName: string | null | undefined): string {
  if (!rawName) return '';
  const stripped = normalizeHindiScript(rawName)
    .replace(STRIP_HONORIFICS_REGEX, ' ')
    .replace(/[^a-z0-9\u0900-\u0DFF\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped || stripped === 'customer') return '';
  return stripped;
}

/**
 * Pure deterministic lookup across local-device history (`SavedSlipRecord[]` + `ReminderRecord[]`)
 * to recall a returning customer's phone, location, prior visits, and open pending balance.
 */
export function findCustomerKhataMatch(
  slips: SavedSlipRecord[],
  reminders: ReminderRecord[],
  candidateName: string | null | undefined,
  excludeSlipId?: string,
): CustomerKhataMatch | null {
  const key = normalizeCustomerKhataKey(candidateName);
  if (key.length < 3) return null;

  const matchingSlips = slips.filter((rec) => {
    if (excludeSlipId && rec.id === excludeSlipId) return false;
    return normalizeCustomerKhataKey(rec.slip.customer.name) === key;
  });

  const matchingReminders = reminders.filter(
    (rem) =>
      !rem.settled &&
      rem.amount > 0 &&
      rem.slipId !== excludeSlipId &&
      normalizeCustomerKhataKey(rem.customer) === key,
  );

  if (matchingSlips.length === 0 && matchingReminders.length === 0) {
    return null;
  }

  let savedPhone: string | null = null;
  let savedPlace: string | null = null;
  let savedVehicle: string | null = null;
  let lastTrade: Trade | null = null;
  let lastVisitLabel: string | null = null;
  let activeWarrantyLabel: string | null = null;
  let displayCustomerName = candidateName?.trim() || STRINGS.spoken.defaultCustomer;

  for (const rec of matchingSlips) {
    if (!lastVisitLabel && (rec.slip.createdAt || rec.savedAt)) {
      lastVisitLabel = formatDisplayDate(rec.slip.createdAt || rec.savedAt);
    }
    if (!lastTrade) {
      lastTrade = rec.slip.trade;
    }
    if (rec.slip.customer.name && rec.slip.customer.name.trim()) {
      displayCustomerName = rec.slip.customer.name;
    }
    if (!savedPhone && rec.slip.customer.phone) {
      savedPhone = rec.slip.customer.phone;
    }
    if (!savedPlace && rec.slip.place) {
      savedPlace = rec.slip.place;
    }
    if (!savedVehicle && rec.slip.vehicle) {
      savedVehicle = rec.slip.vehicle;
    }
    if (!activeWarrantyLabel && rec.slip.warranty?.endDate) {
      activeWarrantyLabel = formatDisplayDate(rec.slip.warranty.endDate);
    }
  }

  for (const rem of matchingReminders) {
    if (!savedPhone && rem.customerPhone) {
      savedPhone = rem.customerPhone;
    }
  }

  const priorPendingAmount = matchingReminders.reduce(
    (sum, rem) => sum + (rem.amount > 0 ? rem.amount : 0),
    0,
  );

  return {
    customerName: displayCustomerName,
    normalizedKey: key,
    visitCount: matchingSlips.length,
    lastVisitLabel,
    lastTrade,
    savedPhone,
    savedPlace,
    savedVehicle,
    priorPendingAmount,
    activeWarrantyLabel,
  };
}

/**
 * Generates a <= 14-word spoken daily voice briefing for dirty-hands workshop mornings.
 */
export function buildDailyBriefingSpoken(
  todayStats: TodayStats,
  pendingSummary: PendingSummary,
  dueReminders: ReminderRecord[],
): SpokenLines {
  const topDue = dueReminders[0];
  if (topDue && dueReminders.length > 0) {
    const extraCount = dueReminders.length - 1;
    const dueTotal = pendingSummary.totalPending;
    const names = extraCount > 0 ? `${topDue.customer} +${extraCount}` : topDue.customer;
    return {
      display: `Aaj ₹${formatINR(dueTotal)} lena hai (${names}). Aaj kaam ₹${formatINR(todayStats.totalAmount)}.`,
      tts: `आज ${formatINR(dueTotal)} रुपये लेना है, ${topDue.customer} से। आज का काम ${formatINR(todayStats.totalAmount)} रुपये।`,
    };
  }

  if (pendingSummary.totalPending > 0) {
    return {
      display: `${pendingSummary.customerCount} customer se ₹${formatINR(pendingSummary.totalPending)} baaki hai. Aaj ₹${formatINR(todayStats.totalAmount)}.`,
      tts: `${pendingSummary.customerCount} ग्राहक से ${formatINR(pendingSummary.totalPending)} रुपये बाकी है। आज ${formatINR(todayStats.totalAmount)} रुपये।`,
    };
  }

  if (todayStats.slipCount > 0) {
    return {
      display: `Aaj ${todayStats.slipCount} parchi bani, total ₹${formatINR(todayStats.totalAmount)}. Koi baaki nahi.`,
      tts: `आज ${todayStats.slipCount} पर्ची बनी, कुल ${formatINR(todayStats.totalAmount)} रुपये। कोई बाकी नहीं।`,
    };
  }

  return {
    display: 'Abhi koi hisaab baaki nahi. Mic dabake nayi parchi banao.',
    tts: 'अभी कोई हिसाब बाकी नहीं है। माइक दबाकर नई पर्ची बनाओ।',
  };
}

