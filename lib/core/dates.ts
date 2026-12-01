import tradeGlossary from '@/data/trade_glossary.json';
import { normalizeHindiScript, parseNumberPhrase } from '@/lib/core/numbers';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const FULL_WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const SHORT_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const WEEKDAY_INDEX_BY_KEY: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

const WEEKDAY_TOKEN_MAP = new Map<string, number>();
for (const [dayKey, variants] of Object.entries(tradeGlossary.weekdays)) {
  const idx = WEEKDAY_INDEX_BY_KEY[dayKey];
  if (idx === undefined) continue;
  for (const variant of variants) {
    WEEKDAY_TOKEN_MAP.set(normalizeHindiScript(variant), idx);
  }
}

const RELATIVE_DAY_MAP = new Map<string, number>(
  Object.entries(tradeGlossary.relativeDays).map(([k, v]) => [normalizeHindiScript(k), v]),
);

const DATE_WORD_SET = new Set<string>(
  tradeGlossary.dateWords.map((w) => normalizeHindiScript(w)),
);

const AMBIGUOUS_DATE_PATTERNS = [
  /\bagle\s+hafte\b/i,
  /\bagle\s+mahine\b/i,
  /\bnext\s+week\b/i,
  /\bnext\s+month\b/i,
  /\bbaad\s+me(?:in)?\b/i,
  /\bkabhi\b/i,
  /\bshighra\b/i,
  /अगले\s+हफ्ते/u,
  /अगले\s+महीने/u,
  /बाद\s+में/u,
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function nowIST(date: Date = new Date()): string {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  const year = String(ist.getUTCFullYear()).padStart(4, '0');
  const month = pad2(ist.getUTCMonth() + 1);
  const day = pad2(ist.getUTCDate());
  const hour = pad2(ist.getUTCHours());
  const min = pad2(ist.getUTCMinutes());
  const sec = pad2(ist.getUTCSeconds());
  return `${year}-${month}-${day}T${hour}:${min}:${sec}+05:30`;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function parseISODate(isoDate: string): { year: number; month: number; day: number } {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) {
    throw new Error(`Invalid ISO date string: ${isoDate}`);
  }
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

export function formatISODate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

export function tryToISTDateISO(now: string | Date): string | null {
  if (typeof now === 'string') {
    const trimmed = now.trim();
    const datePrefix = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T)/);
    if (datePrefix) {
      const year = Number(datePrefix[1]);
      const month = Number(datePrefix[2]);
      const day = Number(datePrefix[3]);
      if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
        return null;
      }
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
  }
  const dateObj = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(dateObj.getTime())) {
    return null;
  }
  const istShifted = new Date(dateObj.getTime() + IST_OFFSET_MS);
  return formatISODate(
    istShifted.getUTCFullYear(),
    istShifted.getUTCMonth() + 1,
    istShifted.getUTCDate(),
  );
}

export function toISTDateISO(now: string | Date): string {
  const iso = tryToISTDateISO(now);
  if (!iso) {
    throw new Error(`Invalid timestamp: ${String(now)}`);
  }
  return iso;
}

export function getWeekdayIndex(isoDate: string): number {
  const { year, month, day } = parseISODate(isoDate);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function diffDaysISO(fromISO: string, toISO: string): number {
  const a = parseISODate(fromISO);
  const b = parseISODate(toISO);
  const utcA = Date.UTC(a.year, a.month - 1, a.day);
  const utcB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((utcB - utcA) / MS_PER_DAY);
}

export function addDays(fromISO: string, days: number): string {
  const { year, month, day } = parseISODate(fromISO);
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return formatISODate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function addMonths(fromISO: string, months: number): string {
  const { year, month, day } = parseISODate(fromISO);
  const totalMonths = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12 + 1;
  const maxDay = daysInMonth(targetYear, targetMonth);
  const targetDay = Math.min(day, maxDay);
  return formatISODate(targetYear, targetMonth, targetDay);
}

export function matchWeekdayToken(token: string): number | null {
  const norm = normalizeHindiScript(token.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, ''));
  const idx = WEEKDAY_TOKEN_MAP.get(norm);
  return idx !== undefined ? idx : null;
}

export function matchRelativeDayToken(token: string): number | null {
  const norm = normalizeHindiScript(token.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, ''));
  const offset = RELATIVE_DAY_MAP.get(norm);
  return offset !== undefined ? offset : null;
}

export function isDateWordToken(token: string): boolean {
  const norm = normalizeHindiScript(token.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, ''));
  return DATE_WORD_SET.has(norm);
}

export function isAmbiguousDueText(dueText: string | null | undefined): boolean {
  if (!dueText) return false;
  const trimmed = dueText.trim();
  if (!trimmed) return false;
  return AMBIGUOUS_DATE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function resolveDueDate(
  dueText: string | null | undefined,
  now: string | Date,
): string | null {
  if (!dueText) return null;
  const trimmed = dueText.trim();
  if (!trimmed) return null;

  const todayISO = toISTDateISO(now);

  // Direct ISO date
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }

  for (const pattern of AMBIGUOUS_DATE_PATTERNS) {
    if (pattern.test(trimmed)) {
      return null;
    }
  }

  const tokens = trimmed
    .split(/[\s,.;:!?()]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  // 1. Check relative days (aaj, kal, parso)
  for (const tok of tokens) {
    const offset = matchRelativeDayToken(tok);
    if (offset !== null) {
      return addDays(todayISO, offset);
    }
  }

  // 2. Check "<N> tareekh" / "<N> tarikh" / "<N> date"
  for (let i = 1; i < tokens.length; i++) {
    if (isDateWordToken(tokens[i]!)) {
      let dayNum: number | null = null;
      const prevNorm = normalizeHindiScript(tokens[i - 1]!);
      if (/^\d{1,2}$/.test(prevNorm)) {
        dayNum = Number.parseInt(prevNorm, 10);
      } else {
        if (i >= 2) {
          dayNum = parseNumberPhrase(`${tokens[i - 2]!} ${tokens[i - 1]!}`);
        }
        if (dayNum === null) {
          dayNum = parseNumberPhrase(tokens[i - 1]!);
        }
      }
      if (dayNum !== null && dayNum >= 1 && dayNum <= 31) {
        const { year, month, day: todayDay } = parseISODate(todayISO);
        if (dayNum >= todayDay) {
          const maxDay = daysInMonth(year, month);
          return formatISODate(year, month, Math.min(dayNum, maxDay));
        }
        const nextMonth = month === 12 ? 1 : month + 1;
        const nextYear = month === 12 ? year + 1 : year;
        const maxDay = daysInMonth(nextYear, nextMonth);
        return formatISODate(nextYear, nextMonth, Math.min(dayNum, maxDay));
      }
    }
  }

  // 3. Check weekday names (strictly after today)
  for (const tok of tokens) {
    const targetDow = matchWeekdayToken(tok);
    if (targetDow !== null) {
      const currentDow = getWeekdayIndex(todayISO);
      let delta = (targetDow - currentDow + 7) % 7;
      if (delta === 0) delta = 7;
      return addDays(todayISO, delta);
    }
  }

  return null;
}

export function resolveWarrantyEndDate(
  warranty: { months: number | null; days: number | null } | null | undefined,
  now: string | Date,
): string | null {
  if (!warranty) return null;
  const months = warranty.months ?? 0;
  const days = warranty.days ?? 0;
  if (months <= 0 && days <= 0) return null;

  let end = toISTDateISO(now);
  if (months > 0) {
    end = addMonths(end, months);
  }
  if (days > 0) {
    end = addDays(end, days);
  }
  return end;
}

export function formatDueDayForSpeech(dueDateISO: string, now: string | Date): string {
  const todayISO = toISTDateISO(now);
  const diff = diffDaysISO(todayISO, dueDateISO);
  if (diff === 0) return 'aaj';
  if (diff === 1) return 'kal';
  if (diff >= 2 && diff <= 6) {
    const dow = getWeekdayIndex(dueDateISO);
    return FULL_WEEKDAYS[dow] ?? dueDateISO;
  }
  const { month, day } = parseISODate(dueDateISO);
  const monLabel = SHORT_MONTHS[month - 1] ?? '';
  return `${day} ${monLabel}`;
}

export function formatDisplayDate(isoOrTimestamp: string): string {
  const iso = toISTDateISO(isoOrTimestamp);
  const { year, month, day } = parseISODate(iso);
  const monLabel = SHORT_MONTHS[month - 1] ?? '';
  return `${day} ${monLabel} ${year}`;
}

export function formatDueDateForWhatsApp(dueDateISO: string): string {
  const { year, month, day } = parseISODate(dueDateISO);
  const dow = getWeekdayIndex(dueDateISO);
  const wk = SHORT_WEEKDAYS[dow] ?? '';
  const monLabel = SHORT_MONTHS[month - 1] ?? '';
  return `${wk}, ${day} ${monLabel} ${year}`;
}
