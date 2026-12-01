import tradeGlossary from '@/data/trade_glossary.json';
import {
  isDateWordToken,
  matchRelativeDayToken,
  matchWeekdayToken,
} from '@/lib/core/dates';
import { findEntitiesInText } from '@/lib/core/glossary';
import {
  extractNumbersFromText,
  normalizeHindiScript,
  normalizeIndianDigits,
} from '@/lib/core/numbers';
import type {
  CleanedTranscript,
  Entity,
  NumberRole,
  NumberSpan,
  PipelineState,
  Trade,
} from '@/lib/core/types';

const FILLER_SET = new Set<string>(
  tradeGlossary.fillers
    .filter((f) => !f.includes(' '))
    .map((f) => normalizeHindiScript(f)),
);

const MULTIWORD_FILLERS = tradeGlossary.fillers
  .filter((f) => f.includes(' '))
  .map((f) => normalizeHindiScript(f));

const DURATION_SET = new Set<string>([
  ...Object.values(tradeGlossary.durationUnits).flatMap((arr) =>
    arr.map((w) => normalizeHindiScript(w)),
  ),
  'nelalu',
  'nela',
  'maasam',
  'maadham',
  'madham',
  'varusham',
  'tingalu',
  'masam',
  'mahinyachi',
  'varshe',
  'divas',
]);

const CURRENCY_SET = new Set<string>([
  ...tradeGlossary.currencyMarkers.map((w) => normalizeHindiScript(w)),
  'roopay',
  'rupayalu',
  'rubai',
  'taka',
]);

const QTY_UNIT_SET = new Set<string>([
  'piece',
  'pieces',
  'pcs',
  'pc',
  'nos',
  'pair',
  'pairs',
  'set',
  'sets',
  'meter',
  'meters',
  'metre',
  'metres',
  'ft',
  'feet',
  'foot',
  'kg',
  'kilo',
  'litre',
  'litres',
  'liter',
  'liters',
  'packet',
  'packets',
  'bottle',
  'bottles',
]);

const ADDRESS_MARKERS = new Set<string>([
  'flat',
  'block',
  'sector',
  'room',
  'shop',
  'house',
  'plot',
  'gali',
  'lane',
  'wing',
  'tower',
  'phase',
  'quarter',
  'bungalow',
  'chawl',
  'floor',
  'manzil',
  'फ्लैट',
  'ब्लॉक',
  'मंजिल',
  'कमरा',
  'दुकान',
  'सेक्टर',
]);

const PAYMENT_CONTEXT_WORDS = new Set<string>([
  'lena',
  'lene',
  'baaki',
  'baki',
  'bakki',
  'pending',
  'udhaar',
  'udhar',
  'advance',
  'mila',
  'mil',
  'mile',
  'diya',
  'liye',
  'liya',
  'gaya',
  'gayi',
  'pura',
  'poora',
  'nakad',
  'total',
  'kul',
  'discount',
  'kam',
  'chhoot',
  'chhut',
  'rebate',
  'maaf',
  'paid',
  'cash',
  'paisa',
  'paise',
  'ke',
  'ka',
  'ki',
  'ko',
  'se',
  'me',
  'mein',
  'aur',
  'rupaye',
  'rupay',
  'rupee',
  'rupees',
  'vachindi',
  'vacchindi',
  'vachindhi',
  'migatha',
  'migata',
  'vanthuchu',
  'vandhuchu',
  'रुपये',
  'रुपया',
  'रुपए',
  'पैसे',
  'पैसा',
  'बाकी',
  'लेना',
  'टोटल',
  'कुल',
  'छूट',
  'एडवांस',
  'मिल',
  'मिला',
  'मिले',
  'दिया',
  'लिए',
  'लिया',
  'गया',
  'गई',
  'का',
  'की',
  'के',
  'को',
  'से',
  'में',
  'और',
  'कल',
  'आज',
  'परसों',
  'पूरा',
  'नकद',
  'कैश',
]);

const ITEM_VERB_WORDS = new Set<string>([
  'badla',
  'badli',
  'badal',
  'change',
  'replace',
  'laga',
  'lagaya',
  'dala',
  'daala',
  'bharna',
  'bhara',
  'bharai',
  'safai',
  'saaf',
  'theek',
  'thik',
  'repair',
  'service',
  'fit',
  'setting',
  'kiya',
  'ki',
  'karo',
  'kardo',
  'likho',
  'rakho',
]);

const KNOWN_CONTROL_WORDS = new Set<string>([
  ...DURATION_SET,
  ...CURRENCY_SET,
  ...ADDRESS_MARKERS,
  ...PAYMENT_CONTEXT_WORDS,
  ...ITEM_VERB_WORDS,
  'ji',
  'jee',
  'sahab',
  'saheb',
  'bhai',
  'bhaiya',
  'garu',
  'sir',
  'madam',
  'didi',
  'ko',
  'hai',
  'hain',
  'hua',
  'tha',
  'aur',
  'ya',
  'pe',
  'par',
  'me',
  'mein',
  'se',
  'warranty',
  'warrenty',
  'guarantee',
  'nahi',
  'nahin',
  'no',
  'bina',
  'gaya',
  'gayi',
  'pura',
  'poora',
  'paisa',
  'paise',
  'online',
  'gpay',
  'phonepe',
  'upi',
  'split',
  'ac',
]);

const MONTH_NAMES = new Set<string>([
  'jan',
  'january',
  'feb',
  'february',
  'mar',
  'march',
  'apr',
  'april',
  'may',
  'jun',
  'june',
  'jul',
  'july',
  'aug',
  'august',
  'sep',
  'sept',
  'september',
  'oct',
  'october',
  'nov',
  'november',
  'dec',
  'december',
]);

const NOISE_TAG_REGEX = /\[(?:noise|inaudible|unclear|music|laughter|crosstalk)\]/gi;
const ELLIPSIS_REGEX = /\.{2,}|…+/g;

export function normalizeTranscriptText(raw: string): {
  normalized: string;
  noiseMarkerCount: number;
} {
  let text = normalizeIndianDigits(raw.normalize('NFC'));

  const noiseTagMatches = text.match(NOISE_TAG_REGEX);
  const ellipsisMatches = text.match(ELLIPSIS_REGEX);
  const noiseMarkerCount =
    (noiseTagMatches?.length ?? 0) + (ellipsisMatches?.length ?? 0);

  // Strip explicit bracket noise tags and standalone ellipses after counting them
  text = text.replace(NOISE_TAG_REGEX, ' ').replace(ELLIPSIS_REGEX, ' , ');

  // Normalise currency markers "Rs", "Rs.", "रु", "₹" into token "₹"
  text = text
    .replace(/₹\s*/g, '₹ ')
    .replace(/(?:^|(?<=[\s,(]))rs\.?(?=\s|\d|$|,)/gi, '₹ ')
    .replace(/(?<=\d)\s*rs\.?(?=$|[\s,.;!?])/gi, ' ₹')
    .replace(/(?:^|(?<=[\s,(0-9]))रु\.?(?=\s|\d|$|,)/g, ' ₹ ');

  // Clean up whitespace and orphan commas
  text = text
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*(?:,\s*)+/g, ', ')
    .replace(/^\s*,\s*|\s*,\s*$/g, '')
    .trim();

  return { normalized: text, noiseMarkerCount };
}

export function stripFillersAndStutters(text: string): string {
  let working = text;

  for (const mw of MULTIWORD_FILLERS) {
    const escaped = mw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    working = working.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), ' ');
  }

  // Split into whitespace-separated tokens while preserving attached trailing punctuation
  const rawTokens = working.split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  let prevNonNumWord: string | null = null;

  for (const tok of rawTokens) {
    const match = tok.match(/^([.,;:!?()]*)(.*?)([.,;:!?()]*)$/);
    const leadingPunct = match?.[1] ?? '';
    const core = match?.[2] ?? tok;
    const trailingPunct = match?.[3] ?? '';

    if (!core) {
      if (leadingPunct || trailingPunct) {
        kept.push(tok);
      }
      prevNonNumWord = null;
      continue;
    }

    const normCore = normalizeHindiScript(core);
    if (FILLER_SET.has(normCore)) {
      if (trailingPunct && kept.length > 0 && !/[.,;:!?]$/.test(kept[kept.length - 1]!)) {
        kept[kept.length - 1] += trailingPunct;
      }
      prevNonNumWord = null;
      continue;
    }

    // Never collapse identical numbers (either digits or Hindi/English number words)
    const isNumberLike =
      /^\d+(?:,\d+)*$/.test(normCore) ||
      extractNumbersFromText(core, { allowIsolatedSatDo: true }).length > 0;

    if (!isNumberLike && !leadingPunct && prevNonNumWord !== null && prevNonNumWord === normCore) {
      // Collapse consecutive non-numeric stutter ("badla badla" -> "badla")
      if (trailingPunct && kept.length > 0 && !/[.,;:!?]$/.test(kept[kept.length - 1]!)) {
        kept[kept.length - 1] += trailingPunct;
      }
      prevNonNumWord = trailingPunct ? null : normCore;
      continue;
    }

    kept.push(tok);
    prevNonNumWord = isNumberLike || trailingPunct ? null : normCore;
  }

  return kept
    .join(' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/,\s*(?:,\s*)+/g, ', ')
    .replace(/^\s*,\s*|\s*,\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface ClauseToken {
  norm: string;
  raw: string;
  start: number;
  end: number;
  breakBefore: boolean;
}

function tokenizeWordsWithBreaks(text: string): ClauseToken[] {
  const out: ClauseToken[] = [];
  let i = 0;
  let hadBreak = false;

  while (i < text.length) {
    const ch = text[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const rest = text.slice(i);
    if (ch === '₹') {
      out.push({ norm: '₹', raw: '₹', start: i, end: i + 1, breakBefore: hadBreak });
      hadBreak = false;
      i++;
      continue;
    }
    const wordMatch = rest.match(/^[\p{L}\p{M}\p{N}]+(?:[-'][\p{L}\p{M}\p{N}]+)*/u);
    if (wordMatch) {
      const raw = wordMatch[0];
      out.push({
        norm: normalizeHindiScript(raw),
        raw,
        start: i,
        end: i + raw.length,
        breakBefore: hadBreak,
      });
      hadBreak = false;
      i += raw.length;
      continue;
    }
    hadBreak = true;
    i++;
  }

  return out;
}

function isAddressBoundNumber(
  tokens: ClauseToken[],
  spanStart: number,
  spanEnd: number,
  sourceText: string,
): boolean {
  const beforeTokens = tokens.filter((t) => t.end <= spanStart);
  const prev1 = beforeTokens[beforeTokens.length - 1];
  const prev2 = beforeTokens[beforeTokens.length - 2];
  const spanFirstTok = tokens.find((t) => t.start >= spanStart && t.end <= spanEnd);

  // Allow abbreviation dot in "flat no. 402" / "room no. 5"
  if (
    prev1 &&
    (prev1.norm === 'no' || prev1.norm === 'number' || prev1.norm === 'num') &&
    prev2 &&
    !prev1.breakBefore &&
    ADDRESS_MARKERS.has(prev2.norm)
  ) {
    const gap = sourceText.slice(prev1.end, spanStart);
    if (/^\.?\s*$/.test(gap)) {
      return true;
    }
  }

  if (spanFirstTok?.breakBefore) return false;

  if (prev1 && ADDRESS_MARKERS.has(prev1.norm)) {
    return true;
  }

  // Allow single-letter tower/block/wing prefix: "block B 12", "wing A 304", "flat C 201"
  if (
    prev1 &&
    /^[a-z]$/i.test(prev1.norm) &&
    !prev1.breakBefore &&
    prev2 &&
    ADDRESS_MARKERS.has(prev2.norm)
  ) {
    return true;
  }

  return false;
}

function classifySpanRole(
  span: { start: number; end: number; value: number },
  allTokens: ClauseToken[],
  entities: Entity[],
  allSpans: { start: number; end: number; value: number }[],
): NumberRole {
  const before = allTokens.filter((t) => t.end <= span.start);
  const after = allTokens.filter((t) => t.start >= span.end);

  const prev1 = before[before.length - 1];
  const prev2 = before[before.length - 2];
  const next1 = after[0];
  const next2 = after[1];

  const firstInSpan = allTokens.find((t) => t.start >= span.start);
  const hasBreakBefore = firstInSpan?.breakBefore ?? false;
  const hasBreakAfter = next1?.breakBefore ?? true;

  // 1. Duration ("3 mahine", "6 mahine ki warranty", "1 saal")
  if (next1 && !hasBreakAfter) {
    if (DURATION_SET.has(next1.norm)) return 'duration';
    if (
      (next1.norm === 'ki' || next1.norm === 'ke' || next1.norm === 'ka') &&
      next2 &&
      !next2.breakBefore &&
      DURATION_SET.has(next2.norm)
    ) {
      return 'duration';
    }
  }

  // 2. Date ("15 tareekh", "4 Dec", "Friday 4" without payment/ko markers)
  if (span.value >= 1 && span.value <= 31) {
    if (
      next1 &&
      !hasBreakAfter &&
      (isDateWordToken(next1.raw) || MONTH_NAMES.has(next1.norm))
    ) {
      return 'date';
    }
    if (prev1 && !hasBreakBefore && MONTH_NAMES.has(prev1.norm)) {
      return 'date';
    }
    if (prev1 && !hasBreakBefore && matchWeekdayToken(prev1.raw) !== null) {
      const nextIsPayment =
        next1 &&
        !hasBreakAfter &&
        (PAYMENT_CONTEXT_WORDS.has(next1.norm) || CURRENCY_SET.has(next1.norm));
      if (!nextIsPayment) {
        return 'date';
      }
    }
  }

  // 3. Quantity ("2 washer 20 ke", "2 pcs")
  if (next1 && !hasBreakAfter && QTY_UNIT_SET.has(next1.norm)) {
    return 'qty';
  }
  if (span.value >= 1 && span.value <= 20 && next1 && !hasBreakAfter) {
    const nextEntity = entities.find((e) => e.start === next1.start);
    if (nextEntity) {
      const sameClauseAfterEntity = allSpans.some(
        (other) =>
          other.start >= nextEntity.end &&
          !allTokens.some(
            (t) => t.start > nextEntity.end && t.end <= other.start && t.breakBefore,
          ),
      );
      if (sameClauseAfterEntity) {
        return 'qty';
      }
    }
  }

  // 4. Money: adjacent currency marker, payment phrase, weekday/relativeDay + payment, or after entity/verb
  if (
    (next1 && !hasBreakAfter && CURRENCY_SET.has(next1.norm)) ||
    (prev1 && !hasBreakBefore && CURRENCY_SET.has(prev1.norm))
  ) {
    return 'money';
  }

  // Check tokens within the same clause (no punctuation break)
  const clauseBefore: ClauseToken[] = [];
  if (!hasBreakBefore) {
    for (let k = before.length - 1; k >= 0; k--) {
      clauseBefore.unshift(before[k]!);
      if (before[k]!.breakBefore) break;
    }
  }

  const clauseAfter: ClauseToken[] = [];
  if (!hasBreakAfter) {
    for (let k = 0; k < after.length; k++) {
      if (k > 0 && after[k]!.breakBefore) break;
      clauseAfter.push(after[k]!);
    }
  }

  // 10-digit Indian phone number (single or 5+5 split) is not money
  if (span.value >= 6000000000 && span.value <= 9999999999) {
    return 'unknown';
  }
  if (
    span.value >= 60000 &&
    span.value <= 99999 &&
    next1 &&
    !hasBreakAfter &&
    /^\d{5}$/.test(next1.norm)
  ) {
    return 'unknown';
  }
  if (
    prev1 &&
    !hasBreakBefore &&
    /^[6-9]\d{4}$/.test(prev1.norm) &&
    /^\d{5}$/.test(String(span.value).padStart(5, '0'))
  ) {
    const firstInSpanRaw = firstInSpan?.raw ?? '';
    if (/^\d{5}$/.test(firstInSpanRaw)) {
      return 'unknown';
    }
  }

  if (
    clauseAfter.some((t) => PAYMENT_CONTEXT_WORDS.has(t.norm)) ||
    clauseBefore.some((t) => PAYMENT_CONTEXT_WORDS.has(t.norm))
  ) {
    return 'money';
  }

  // Directly after an item entity or verb in the same clause
  const clauseStartPos = clauseBefore[0]?.start ?? span.start;
  const entityBeforeInClause = entities.some(
    (e) => e.end <= span.start && e.start >= clauseStartPos,
  );
  if (entityBeforeInClause) {
    return 'money';
  }

  if (
    (prev1 && !hasBreakBefore && ITEM_VERB_WORDS.has(prev1.norm)) ||
    (prev2 && !hasBreakBefore && !prev1?.breakBefore && ITEM_VERB_WORDS.has(prev2.norm))
  ) {
    return 'money';
  }

  // Preceded by weekday or relativeDay + payment context (G01 / G18)
  if (
    clauseBefore.some(
      (t) => matchWeekdayToken(t.raw) !== null || matchRelativeDayToken(t.raw) !== null,
    )
  ) {
    return 'money';
  }

  return 'unknown';
}

const INDIC_SCRIPT_REGEX = /[\u0900-\u0DFF]/;

function computeQuality(
  cleanedText: string,
  numberSpans: NumberSpan[],
  entities: Entity[],
  noiseMarkerCount: number,
  confidence?: number,
): { quality: number; needsRepeat: boolean } {
  const words = tokenizeWordsWithBreaks(cleanedText);
  const tokenCount = words.length;

  let knownCount = 0;
  let hasIndicUnicodeTokens = false;
  for (const w of words) {
    if (INDIC_SCRIPT_REGEX.test(w.raw)) {
      hasIndicUnicodeTokens = true;
    }
    const inNumber = numberSpans.some((s) => w.start >= s.start && w.end <= s.end);
    const inEntity = entities.some((e) => w.start >= e.start && w.end <= e.end);
    const isKnownControl =
      KNOWN_CONTROL_WORDS.has(w.norm) ||
      matchWeekdayToken(w.raw) !== null ||
      matchRelativeDayToken(w.raw) !== null ||
      isDateWordToken(w.raw) ||
      /^\d+$/.test(w.norm);

    if (inNumber || inEntity || isKnownControl) {
      knownCount++;
    }
  }

  const unknownRatio = tokenCount === 0 ? 1 : (tokenCount - knownCount) / tokenCount;
  const lenScore = Math.min(1, tokenCount / 8);
  // Regional Indic scripts carry non-English grammar tokens that are valid even if outside Hindi control list
  const effectiveUnknownWeight = hasIndicUnicodeTokens ? 0.35 : 0.7;
  const knownScore = Math.max(0, 1 - unknownRatio * effectiveUnknownWeight);
  const hasMoneySpan = numberSpans.some((s) => s.role === 'money');
  const hasNumberSpan = numberSpans.length > 0;
  const hasEntity = entities.length > 0;
  const signalScore = hasMoneySpan ? 1 : hasNumberSpan || hasEntity ? 0.5 : 0;
  const noisePenalty = Math.min(0.6, noiseMarkerCount * 0.22);

  const rawScore = 0.35 * lenScore + 0.35 * knownScore + 0.3 * signalScore - noisePenalty;
  const combined =
    typeof confidence === 'number'
      ? 0.45 * confidence + 0.55 * rawScore
      : rawScore;

  const quality = Math.max(0, Math.min(1, Number(combined.toFixed(3))));
  const minTokens = hasIndicUnicodeTokens && (hasNumberSpan || hasEntity) ? 3 : 4;
  const needsRepeat =
    quality < 0.45 ||
    tokenCount < minTokens ||
    (!hasNumberSpan && !hasEntity) ||
    (noiseMarkerCount >= 2 && quality < 0.6);

  return { quality, needsRepeat };
}

export interface AlignedNumberSpan {
  start: number;
  end: number;
  rawText: string;
  value: number;
}

export function cleanNumbersStep(withoutFillers: string): {
  cleanedText: string;
  alignedSpans: AlignedNumberSpan[];
} {
  // Extract number phrases and convert them to digits (skipping address-bound numbers)
  const rawTokens = tokenizeWordsWithBreaks(withoutFillers);
  const rawNumbers = extractNumbersFromText(withoutFillers);
  const activeNumbers = rawNumbers.filter(
    (num) => !isAddressBoundNumber(rawTokens, num.start, num.end, withoutFillers),
  );

  // Build cleaned.text with spoken numbers replaced by digits, tracking new offsets
  let rebuilt = '';
  let cursor = 0;
  const rewrittenSpans: AlignedNumberSpan[] = [];

  for (const num of activeNumbers) {
    rebuilt += withoutFillers.slice(cursor, num.start);
    const newStart = rebuilt.length;
    const digitText = String(num.value);
    rebuilt += digitText;
    const newEnd = rebuilt.length;
    rewrittenSpans.push({
      start: newStart,
      end: newEnd,
      rawText: num.rawText,
      value: num.value,
    });
    cursor = num.end;
  }
  rebuilt += withoutFillers.slice(cursor);
  const cleanedText = rebuilt.replace(/\s+/g, ' ').trim();

  // Re-align offsets if leading spaces were trimmed (shouldn't happen, but stay safe)
  const trimOffset = rebuilt.length - rebuilt.trimStart().length;
  const alignedSpans = rewrittenSpans.map((s) => ({
    ...s,
    start: Math.max(0, s.start - trimOffset),
    end: Math.max(0, s.end - trimOffset),
  }));

  return { cleanedText, alignedSpans };
}

export function cleanEntitiesAndRolesStep(
  cleanedText: string,
  alignedSpans: AlignedNumberSpan[],
  trade: Trade,
): { entities: Entity[]; numberSpans: NumberSpan[] } {
  const entities = findEntitiesInText(cleanedText, trade);
  const finalTokens = tokenizeWordsWithBreaks(cleanedText);
  const numberSpans: NumberSpan[] = alignedSpans.map((s) => ({
    start: s.start,
    end: s.end,
    rawText: s.rawText,
    value: s.value,
    role: classifySpanRole(s, finalTokens, entities, alignedSpans),
  }));
  return { entities, numberSpans };
}

export function cleanQualityStep(
  cleanedText: string,
  numberSpans: NumberSpan[],
  entities: Entity[],
  noiseMarkerCount: number,
  confidence?: number,
): { quality: number; needsRepeat: boolean } {
  return computeQuality(cleanedText, numberSpans, entities, noiseMarkerCount, confidence);
}

export function cleanTranscript(
  input: { transcript: string; confidence?: number; trade?: Trade },
): CleanedTranscript {
  const trade = input.trade ?? 'other';
  const { normalized, noiseMarkerCount } = normalizeTranscriptText(input.transcript);
  const withoutFillers = stripFillersAndStutters(normalized);
  const { cleanedText, alignedSpans } = cleanNumbersStep(withoutFillers);
  const { entities, numberSpans } = cleanEntitiesAndRolesStep(cleanedText, alignedSpans, trade);
  const { quality, needsRepeat } = cleanQualityStep(
    cleanedText,
    numberSpans,
    entities,
    noiseMarkerCount,
    input.confidence,
  );

  return {
    text: cleanedText,
    numberSpans,
    entities,
    quality,
    needsRepeat,
  };
}

export function cleanTextForIntent(raw: string): string {
  const { normalized } = normalizeTranscriptText(raw);
  const withoutFillers = stripFillersAndStutters(normalized);
  const numbers = extractNumbersFromText(withoutFillers);
  let rebuilt = '';
  let cursor = 0;
  for (const num of numbers) {
    rebuilt += withoutFillers.slice(cursor, num.start) + String(num.value);
    cursor = num.end;
  }
  rebuilt += withoutFillers.slice(cursor);
  return rebuilt.replace(/\s+/g, ' ').trim();
}

export async function stage1Clean(state: PipelineState): Promise<Partial<PipelineState>> {
  const started = performance.now();
  const cleaned = cleanTranscript({
    transcript: state.input.transcript,
    confidence: state.input.confidence,
    trade: state.input.trade,
  });
  const ms = Math.max(1, Math.round(performance.now() - started));

  return {
    cleaned,
    trace: [
      ...state.trace,
      {
        stage: 1,
        node: 'cleaner',
        ms,
        inputSummary: `rawLen=${state.input.transcript.length}`,
        outputSummary: `spans=${cleaned.numberSpans.length}, entities=${cleaned.entities.length}, q=${cleaned.quality}, repeat=${cleaned.needsRepeat}`,
      },
    ],
  };
}
