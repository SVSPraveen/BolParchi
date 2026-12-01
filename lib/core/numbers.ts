import tradeGlossary from '@/data/trade_glossary.json';

export interface ExtractedNumber {
  start: number;
  end: number;
  rawText: string;
  value: number;
}

const DEVANAGARI_DIGITS = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'] as const;

const INDIC_DIGIT_BASES = [
  0x0966, // Devanagari (Hindi, Marathi, Konkani)
  0x09e6, // Bengali / Assamese
  0x0a66, // Gurmukhi (Punjabi)
  0x0ae6, // Gujarati
  0x0b66, // Oriya / Odia
  0x0be6, // Tamil
  0x0c66, // Telugu
  0x0ce6, // Kannada
  0x0d66, // Malayalam
] as const;

export function normalizeIndianDigits(text: string): string {
  return text.replace(
    /[\u0966-\u096F\u09E6-\u09EF\u0A66-\u0A6F\u0AE6-\u0AEF\u0B66-\u0B6F\u0BE6-\u0BEF\u0C66-\u0C6F\u0CE6-\u0CEF\u0D66-\u0D6F]/g,
    (ch) => {
      const code = ch.charCodeAt(0);
      for (const base of INDIC_DIGIT_BASES) {
        if (code >= base && code <= base + 9) {
          return String(code - base);
        }
      }
      return ch;
    },
  );
}

export function normalizeDevanagariDigits(text: string): string {
  return text.replace(/[\u0966-\u096F]/g, (ch) => {
    const idx = ch.charCodeAt(0) - 0x0966;
    return String(idx);
  });
}

export function normalizeHindiScript(input: string): string {
  return normalizeIndianDigits(input.normalize('NFC'))
    .toLowerCase()
    .replace(/[ā]/g, 'a')
    .replace(/[ī]/g, 'i')
    .replace(/[ū]/g, 'u')
    .replace(/\u0933/g, '\u0932') // normalize Marathi/Devanagari ळ -> ल (e.g. मंगळवार -> मंगलवार)
    .replace(/\u093c/g, '') // strip Devanagari nukta (e.g. ज़ -> ज, ड़ -> ड, ढ़ -> ढ)
    .replace(/\u0901/g, '\u0902'); // normalize chandrabindu ँ -> anusvara ं
}

// Build lookup tables from trade_glossary.json
const HINDI_UNITS_MAP = new Map<string, number>();
const HINDI_PRIMARY_WORDS = new Map<number, string>();

for (const entry of tradeGlossary.numberWords.hindi0to100) {
  const [val, primary, variants, devanagari] = entry as [
    number,
    string,
    string[],
    string,
  ];
  if (val < 100) {
    HINDI_PRIMARY_WORDS.set(val, primary);
  }
  if (val < 100) {
    HINDI_UNITS_MAP.set(normalizeHindiScript(primary), val);
    for (const v of variants) {
      HINDI_UNITS_MAP.set(normalizeHindiScript(v), val);
    }
    if (devanagari) {
      HINDI_UNITS_MAP.set(normalizeHindiScript(devanagari), val);
    }
  }
}
// Common additional Hindi spoken variants
HINDI_UNITS_MAP.set('ik', 1);
HINDI_UNITS_MAP.set('paach', 5);
HINDI_UNITS_MAP.set('nauv', 9);
HINDI_UNITS_MAP.set('dus', 10);

const MULTIPLIER_MAP = new Map<string, number>();
for (const mult of Object.values(tradeGlossary.numberWords.multipliers)) {
  for (const variant of mult.variants) {
    MULTIPLIER_MAP.set(normalizeHindiScript(variant), mult.value);
  }
}

interface FractionDef {
  type: 'times' | 'plus' | 'minus';
  value: number;
}
const FRACTION_MAP = new Map<string, FractionDef>();
const fractionsRaw = tradeGlossary.numberWords.fractions;
for (const [key, def] of Object.entries(fractionsRaw)) {
  if (key.startsWith('_') || typeof def === 'string') continue;
  const typedDef = def as { type: 'times' | 'plus' | 'minus'; value: number; variants: string[] };
  for (const variant of typedDef.variants) {
    FRACTION_MAP.set(normalizeHindiScript(variant), {
      type: typedDef.type,
      value: typedDef.value,
    });
  }
}

const ENGLISH_UNITS_MAP = new Map<string, number>(
  Object.entries(tradeGlossary.numberWords.englishUnits).map(([k, v]) => [k.toLowerCase(), v]),
);
const ENGLISH_TENS_MAP = new Map<string, number>(
  Object.entries(tradeGlossary.numberWords.englishTens).map(([k, v]) => [k.toLowerCase(), v]),
);
const ENGLISH_SCALE_MAP = new Map<string, number>(
  Object.entries(tradeGlossary.numberWords.englishScale).map(([k, v]) => [k.toLowerCase(), v]),
);
ENGLISH_UNITS_MAP.set('zero', 0);

const DURATION_FOLLOWERS = new Set<string>();
for (const variants of Object.values(tradeGlossary.durationUnits)) {
  for (const v of variants) {
    DURATION_FOLLOWERS.add(normalizeHindiScript(v));
  }
}

const DATE_FOLLOWERS = new Set<string>(
  tradeGlossary.dateWords.map((w) => normalizeHindiScript(w)),
);

const CURRENCY_MARKERS = new Set<string>(
  tradeGlossary.currencyMarkers.map((w) => normalizeHindiScript(w)),
);

const WEEKDAY_CONTEXT_PREDECESSORS = new Set<string>([
  'on',
  'by',
  'till',
  'until',
  'next',
  'baaki',
  'baki',
  'pending',
  'due',
]);

const DO_VERB_PREDECESSORS = new Set<string>([
  'kar',
  'bhej',
  'hata',
  'laga',
  'jod',
  'nikal',
  'rehne',
  'de',
  'bol',
  'mita',
  'bata',
  'dila',
  'bhar',
  'badal',
  'khol',
  'daal',
  'dal',
  'rakh',
  'likh',
  'bana',
  'chhod',
  'chod',
  'sun',
  'suna',
  'dikha',
  'samjha',
  'chala',
  'band',
  'saaf',
  'theek',
  'thik',
  'badha',
  'ghata',
  'kaat',
  'kat',
  'rok',
  'karwa',
  'karva',
  'lagwa',
  'lagva',
  'nikalwa',
  'bhejwa',
  'bula',
  'pakda',
  'gira',
  'utaar',
  'utar',
  'fix',
  'add',
  'delete',
  'change',
  'confirm',
  'send',
  'cancel',
  'save',
  'mat',
  'na',
  'nahi',
  'nahin',
  'karo',
  'कर',
  'भेज',
  'हटा',
  'लगा',
  'जोड़',
  'निकाल',
  'रहने',
  'दे',
  'बोल',
  'मिटा',
  'बता',
  'दिला',
  'भर',
  'बदल',
  'रख',
  'लिख',
  'छोड़',
  'रोक',
  'बढ़ा',
  'घटा',
  'काट',
]);

const DO_CLAUSE_END_NOUNS = new Set<string>([
  'bill',
  'paise',
  'paisa',
  'rupaye',
  'rupay',
  'rupee',
  'rupees',
  'discount',
  'chhoot',
  'chhut',
  'udhaar',
  'udhar',
  'time',
  'warranty',
  'guarantee',
  'slip',
  'parchi',
  'mujhko',
  'mujhe',
  'usko',
  'unko',
  'isko',
  'unka',
  'iska',
  'रुपये',
  'रुपए',
  'छूट',
  'पैसे',
  'पैसा',
]);

const NON_MONEY_TRAILING_FOLLOWERS = new Set<string>([
  ...DURATION_FOLLOWERS,
  ...DATE_FOLLOWERS,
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

const SAT_CLAUSE_PAYMENT_WORDS = new Set<string>([
  'lena',
  'lene',
  'baaki',
  'baki',
  'pending',
  'udhaar',
  'udhar',
  'mil',
  'mila',
  'लेना',
  'बाकी',
]);

const HONORIFIC_FOLLOWERS = new Set<string>([
  'ji',
  'jee',
  'sahab',
  'saheb',
  'bhai',
  'bhaiya',
  'garu',
  'madam',
  'didi',
  'जी',
  'साहब',
  'भाई',
  'भैया',
]);

const EK_IDIOM_FOLLOWERS = new Set<string>(['baar', 'bar', 'बार्', 'बार']);

interface Token {
  raw: string;
  norm: string;
  start: number;
  end: number;
  breakBefore: boolean;
}

function tokenizeForNumbers(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let hadHardBreak = false;

  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Check comma-formatted or plain integer digit token (supports Devanagari digits too)
    const remaining = input.slice(i);
    const digitMatch = remaining.match(
      /^(?:[0-9\u0966-\u096F]+(?:,[0-9\u0966-\u096F]{2,3})+|[0-9\u0966-\u096F]+)(?=$|[\s,.;:!?()'"/\-\u20B9])/,
    );
    if (digitMatch) {
      const raw = digitMatch[0];
      tokens.push({
        raw,
        norm: normalizeHindiScript(raw),
        start: i,
        end: i + raw.length,
        breakBefore: hadHardBreak,
      });
      hadHardBreak = false;
      i += raw.length;
      continue;
    }

    // Word token (Latin, digits attached like 2nd, or Devanagari letters + matras/signs)
    const wordMatch = remaining.match(
      /^[\p{L}\p{M}\p{N}]+(?:[-'][\p{L}\p{M}\p{N}]+)*/u,
    );
    if (wordMatch) {
      const raw = wordMatch[0];
      tokens.push({
        raw,
        norm: normalizeHindiScript(raw),
        start: i,
        end: i + raw.length,
        breakBefore: hadHardBreak,
      });
      hadHardBreak = false;
      i += raw.length;
      continue;
    }

    // Currency symbol ₹ counts as its own token (does not act as phrase-breaker)
    if (ch === '₹') {
      tokens.push({
        raw: '₹',
        norm: '₹',
        start: i,
        end: i + 1,
        breakBefore: hadHardBreak,
      });
      hadHardBreak = false;
      i++;
      continue;
    }

    // Any other punctuation / symbol creates a hard phrase break
    hadHardBreak = true;
    i++;
  }

  return tokens;
}

function parsePlainDigits(normToken: string): number | null {
  if (!/^[0-9]+(?:,[0-9]{2,3})*$/.test(normToken)) return null;
  const cleaned = normToken.replace(/,/g, '');
  const n = Number.parseInt(cleaned, 10);
  return Number.isSafeInteger(n) ? n : null;
}

function isSatUsedAsSaturday(tokens: Token[], idx: number): boolean {
  const tok = tokens[idx];
  if (!tok || tok.norm !== 'sat') return false;

  const next = tokens[idx + 1];
  if (next && !next.breakBefore) {
    if (
      MULTIPLIER_MAP.has(next.norm) ||
      DURATION_FOLLOWERS.has(next.norm) ||
      DATE_FOLLOWERS.has(next.norm) ||
      CURRENCY_MARKERS.has(next.norm) ||
      ENGLISH_SCALE_MAP.has(next.norm)
    ) {
      return false;
    }
    if (next.norm === 'ko' || next.norm === 'tak' || next.norm === 'me' || next.norm === 'mein') {
      return true;
    }
    if (parsePlainDigits(next.norm) !== null || HINDI_UNITS_MAP.has(next.norm)) {
      for (let k = idx + 2; k < tokens.length; k++) {
        const after = tokens[k]!;
        if (after.breakBefore) break;
        if (SAT_CLAUSE_PAYMENT_WORDS.has(after.norm)) {
          return true;
        }
      }
    }
  }

  // Capitalized "Sat" or "SAT" without number followers indicates Saturday
  if (tok.raw === 'Sat' || tok.raw === 'SAT') {
    return true;
  }

  const prev = tokens[idx - 1];
  if (prev && !tok.breakBefore && WEEKDAY_CONTEXT_PREDECESSORS.has(prev.norm)) {
    return true;
  }

  return false;
}

function isDoUsedAsVerb(tokens: Token[], idx: number): boolean {
  const tok = tokens[idx];
  if (!tok) return false;
  if (tok.norm !== 'do' && tok.norm !== 'दो') return false;

  const next = tokens[idx + 1];
  if (next && !next.breakBefore) {
    if (
      MULTIPLIER_MAP.has(next.norm) ||
      DURATION_FOLLOWERS.has(next.norm) ||
      DATE_FOLLOWERS.has(next.norm) ||
      CURRENCY_MARKERS.has(next.norm)
    ) {
      return false;
    }
  }

  const prev = tokens[idx - 1];
  if (prev && !tok.breakBefore) {
    if (DO_VERB_PREDECESSORS.has(prev.norm)) {
      return true;
    }
    const atClauseEnd = !next || next.breakBefore;
    if (atClauseEnd && tokens.length > 1 && DO_CLAUSE_END_NOUNS.has(prev.norm)) {
      return true;
    }
  }

  return false;
}

function isEkUsedInIdiom(tokens: Token[], idx: number): boolean {
  const tok = tokens[idx];
  if (!tok) return false;
  if (tok.norm !== 'ek' && tok.norm !== 'एक') return false;
  const next = tokens[idx + 1];
  return Boolean(next && !next.breakBefore && EK_IDIOM_FOLLOWERS.has(next.norm));
}

function isNumberWordUsedAsName(tokens: Token[], idx: number): boolean {
  const tok = tokens[idx];
  if (!tok) return false;
  if (tok.norm !== 'das' && tok.norm !== 'दस' && tok.norm !== 'ek' && tok.norm !== 'एक') {
    return false;
  }
  const next = tokens[idx + 1];
  if (!next || next.breakBefore) return false;
  if (HONORIFIC_FOLLOWERS.has(next.norm)) {
    // "Das ji", "Das sahab", "Das bhai" -> surname, not number 10
    if (tok.norm === 'das' || tok.norm === 'दस') return true;
    // Capitalized "Ek ji" etc.
    if (tok.raw.charAt(0) !== tok.raw.charAt(0).toLowerCase()) return true;
  }
  return false;
}

function getUnitValue(
  tokens: Token[],
  idx: number,
  options?: { allowIsolatedSatDo?: boolean },
): number | null {
  const tok = tokens[idx];
  if (!tok) return null;

  const digitVal = parsePlainDigits(tok.norm);
  if (digitVal !== null) return digitVal;

  if (!options?.allowIsolatedSatDo) {
    if (isSatUsedAsSaturday(tokens, idx)) return null;
    if (isDoUsedAsVerb(tokens, idx)) return null;
    if (isEkUsedInIdiom(tokens, idx)) return null;
    if (isNumberWordUsedAsName(tokens, idx)) return null;
  }

  const hindiVal = HINDI_UNITS_MAP.get(tok.norm);
  if (hindiVal !== undefined) return hindiVal;

  const next = tokens[idx + 1];
  if (next && !next.breakBefore && MULTIPLIER_MAP.has(next.norm)) {
    const engUnit = ENGLISH_UNITS_MAP.get(tok.norm);
    if (engUnit !== undefined) return engUnit;
    const engTens = ENGLISH_TENS_MAP.get(tok.norm);
    if (engTens !== undefined) return engTens;
  }

  return null;
}

function tryParseEnglishPhrase(
  tokens: Token[],
  startIdx: number,
): { value: number; nextIdx: number } | null {
  const t0 = tokens[startIdx];
  if (!t0) return null;

  const d0 = parsePlainDigits(t0.norm);
  const u0 = ENGLISH_UNITS_MAP.get(t0.norm);
  const tens0 = ENGLISH_TENS_MAP.get(t0.norm);

  if (u0 === undefined && tens0 === undefined && d0 === null) {
    return null;
  }

  // Only let digits initiate English phrase if followed by English scale/tens
  if (d0 !== null) {
    const t1 = tokens[startIdx + 1];
    if (!t1 || t1.breakBefore || !ENGLISH_SCALE_MAP.has(t1.norm)) {
      return null;
    }
  }

  let idx = startIdx;
  let total = 0;
  let matched = false;
  let lastScale = Infinity;

  // Check English "four fifty" idiom: unit (1..19) + tens (20..90) [+ unit (1..9)]
  if (u0 !== undefined && u0 >= 1 && u0 <= 19) {
    const t1 = tokens[startIdx + 1];
    if (t1 && !t1.breakBefore) {
      const tens1 = ENGLISH_TENS_MAP.get(t1.norm);
      if (tens1 !== undefined) {
        let val = u0 * 100 + tens1;
        let nextIdx = startIdx + 2;
        const t2 = tokens[nextIdx];
        if (t2 && !t2.breakBefore) {
          const u2 = ENGLISH_UNITS_MAP.get(t2.norm);
          if (u2 !== undefined && u2 >= 1 && u2 <= 9) {
            val += u2;
            nextIdx++;
          }
        }
        return { value: val, nextIdx };
      }
    }
  }

  while (idx < tokens.length) {
    const tok = tokens[idx]!;
    if (idx > startIdx && tok.breakBefore) break;

    const unit = ENGLISH_UNITS_MAP.get(tok.norm);
    const tens = ENGLISH_TENS_MAP.get(tok.norm);
    const digit = parsePlainDigits(tok.norm);

    let chunk: number | null = null;
    let consumed = 0;

    if (tens !== undefined) {
      chunk = tens;
      consumed = 1;
      const next = tokens[idx + 1];
      if (next && !next.breakBefore) {
        const nextUnit = ENGLISH_UNITS_MAP.get(next.norm);
        if (nextUnit !== undefined && nextUnit >= 1 && nextUnit <= 9) {
          chunk += nextUnit;
          consumed = 2;
        }
      }
    } else if (unit !== undefined) {
      chunk = unit;
      consumed = 1;
    } else if (digit !== null && idx === startIdx && digit >= 1 && digit <= 99) {
      chunk = digit;
      consumed = 1;
    }

    if (chunk === null) break;

    const afterChunk = tokens[idx + consumed];
    const scale =
      afterChunk && !afterChunk.breakBefore
        ? ENGLISH_SCALE_MAP.get(afterChunk.norm)
        : undefined;

    if (scale !== undefined && scale < lastScale) {
      total += chunk * scale;
      lastScale = scale;
      idx += consumed + 1;
      matched = true;
      continue;
    }

    if (lastScale === Infinity) {
      // Standalone English unit/tens (avoid stealing "one"/"two" if followed by Hindi multiplier; handled elsewhere)
      total += chunk;
      idx += consumed;
      matched = true;
      break;
    }

    const nextStartsIdiom =
      unit !== undefined &&
      unit >= 1 &&
      unit <= 19 &&
      afterChunk &&
      !afterChunk.breakBefore &&
      ENGLISH_TENS_MAP.has(afterChunk.norm);

    const trailingNonMoneyFollower =
      afterChunk && !afterChunk.breakBefore && NON_MONEY_TRAILING_FOLLOWERS.has(afterChunk.norm);

    if (
      digit === null &&
      chunk < lastScale &&
      scale === undefined &&
      !nextStartsIdiom &&
      !trailingNonMoneyFollower
    ) {
      total += chunk;
      idx += consumed;
      matched = true;
      break;
    }

    break;
  }

  return matched ? { value: total, nextIdx: idx } : null;
}

function tryParseHindiPhrase(
  tokens: Token[],
  startIdx: number,
  options?: { allowIsolatedSatDo?: boolean },
): { value: number; nextIdx: number } | null {
  let idx = startIdx;
  let total = 0;
  let lastScale = Infinity;
  let matchedAny = false;

  while (idx < tokens.length) {
    const tok = tokens[idx]!;
    if (idx > startIdx && tok.breakBefore) break;

    // 1. Fraction prefix (dedh, dhai, sawa, saade, paune)
    const frac = FRACTION_MAP.get(tok.norm);
    if (frac) {
      const next = tokens[idx + 1];
      if (!next || next.breakBefore) break;

      if (frac.type === 'times') {
        const mult = MULTIPLIER_MAP.get(next.norm);
        if (mult !== undefined && mult < lastScale) {
          total += Math.round(frac.value * mult);
          lastScale = mult;
          idx += 2;
          matchedAny = true;
          continue;
        }
        break;
      }

      // plus / minus fraction: optional unit (1..99) + multiplier
      const nextMultDirect = MULTIPLIER_MAP.get(next.norm);
      if (nextMultDirect !== undefined && nextMultDirect < lastScale) {
        const factor = frac.type === 'plus' ? 1 + frac.value : 1 - frac.value;
        total += Math.round(factor * nextMultDirect);
        lastScale = nextMultDirect;
        idx += 2;
        matchedAny = true;
        continue;
      }

      const nextUnit = getUnitValue(tokens, idx + 1, { allowIsolatedSatDo: true });
      const afterUnit = tokens[idx + 2];
      if (
        nextUnit !== null &&
        nextUnit >= 1 &&
        nextUnit <= 99 &&
        afterUnit &&
        !afterUnit.breakBefore
      ) {
        const mult = MULTIPLIER_MAP.get(afterUnit.norm);
        if (mult !== undefined && mult < lastScale) {
          const factor = frac.type === 'plus' ? nextUnit + frac.value : nextUnit - frac.value;
          total += Math.round(factor * mult);
          lastScale = mult;
          idx += 3;
          matchedAny = true;
          continue;
        }
      }

      break;
    }

    // 2. Direct multiplier ("sau", "hazaar", "lakh")
    const directMult = MULTIPLIER_MAP.get(tok.norm);
    if (directMult !== undefined && directMult < lastScale) {
      total += directMult;
      lastScale = directMult;
      idx += 1;
      matchedAny = true;
      continue;
    }

    // 3. Hindi unit or integer digit
    const unitVal = getUnitValue(tokens, idx, {
      allowIsolatedSatDo: options?.allowIsolatedSatDo && tokens.length === 1,
    });
    if (unitVal === null) break;

    const next = tokens[idx + 1];
    const nextMult = next && !next.breakBefore ? MULTIPLIER_MAP.get(next.norm) : undefined;

    if (nextMult !== undefined && nextMult < lastScale && unitVal >= 1 && unitVal <= 99) {
      total += unitVal * nextMult;
      lastScale = nextMult;
      idx += 2;
      matchedAny = true;
      continue;
    }

    if (lastScale === Infinity) {
      total = unitVal;
      idx += 1;
      matchedAny = true;
      break;
    }

    const isTrailingDigit = parsePlainDigits(tok.norm) !== null;
    const followedByNonMoneyUnit =
      next && !next.breakBefore && NON_MONEY_TRAILING_FOLLOWERS.has(next.norm);

    if (
      !isTrailingDigit &&
      !followedByNonMoneyUnit &&
      unitVal < lastScale &&
      nextMult === undefined
    ) {
      total += unitVal;
      idx += 1;
      matchedAny = true;
      break;
    }

    break;
  }

  return matchedAny ? { value: total, nextIdx: idx } : null;
}

const REGIONAL_UNIT_MAP = new Map<string, number>([
  // Telugu
  ['okati', 1],
  ['rendu', 2],
  ['moodu', 3],
  ['naalugu', 4],
  ['aidu', 5],
  ['aaru', 6],
  ['eedu', 7],
  ['enimidi', 8],
  ['tommidi', 9],
  ['padi', 10],
  ['iravai', 20],
  ['muppai', 30],
  ['nalabhai', 40],
  ['yabhai', 50],
  ['aravai', 60],
  ['debbhai', 70],
  ['enabhai', 80],
  ['tombhai', 90],
  // Tamil
  ['onru', 1],
  ['onnu', 1],
  ['irandu', 2],
  ['moondru', 3],
  ['moonu', 3],
  ['naangu', 4],
  ['naalu', 4],
  ['aindhu', 5],
  ['anju', 5],
  ['ezhu', 7],
  ['ettu', 8],
  ['onbadhu', 9],
  ['pathu', 10],
  ['irubadhu', 20],
  ['muppadhu', 30],
  ['nalubadhu', 40],
  ['aimbadhu', 50],
  ['arubadhu', 60],
  ['irunnooru', 200],
  ['munnooru', 300],
  ['nannooru', 400],
  ['ainnooru', 500],
  ['aarnooru', 600],
  // Kannada / Malayalam / Marathi / Bengali / Gujarati / Punjabi common spoken forms
  ['ondu', 1],
  ['eradu', 2],
  ['mooru', 3],
  ['naalku', 4],
  ['moonnu', 3],
  ['randu', 2],
  ['shambhar', 100],
  ['pachshe', 500],
  ['paachshe', 500],
  ['eksho', 100],
  ['dusho', 200],
  ['tinsho', 300],
  ['panchsho', 500],
]);

const REGIONAL_SCALE_MAP = new Map<string, number>([
  ['nooru', 100],
  ['noor', 100],
  ['she', 100],
  ['sho', 100],
  ['veyyi', 1000],
  ['aayiram', 1000],
  ['savira', 1000],
  ['hajar', 1000],
  ['hajaar', 1000],
  ['hazaar', 1000],
]);

function tryParseRegionalPhrase(
  tokens: Array<{ norm: string; breakBefore: boolean }>,
  startIdx: number,
): { value: number; nextIdx: number } | null {
  const first = tokens[startIdx];
  if (!first) return null;

  const firstUnit = REGIONAL_UNIT_MAP.get(first.norm);
  const firstScale = REGIONAL_SCALE_MAP.get(first.norm);

  // Ambiguous short tokens like Gujarati "be" (2) only count when immediately paired with a regional scale
  if (first.norm === 'be') {
    const next = tokens[startIdx + 1];
    const scale = next && !next.breakBefore ? REGIONAL_SCALE_MAP.get(next.norm) : undefined;
    if (scale !== undefined) {
      return { value: 2 * scale, nextIdx: startIdx + 2 };
    }
    return null;
  }

  if (firstUnit !== undefined) {
    let idx = startIdx + 1;
    let total = firstUnit;
    const next = tokens[idx];
    const scale = next && !next.breakBefore ? REGIONAL_SCALE_MAP.get(next.norm) : undefined;
    if (scale !== undefined && firstUnit < 100) {
      total = firstUnit * scale;
      idx += 1;
      const tail = tokens[idx];
      const tailUnit = tail && !tail.breakBefore ? REGIONAL_UNIT_MAP.get(tail.norm) : undefined;
      if (tailUnit !== undefined && tailUnit < 100 && scale > 100) {
        total += tailUnit;
        idx += 1;
      }
    }
    return { value: total, nextIdx: idx };
  }

  if (firstScale !== undefined && firstScale >= 100 && first.norm !== 'she' && first.norm !== 'sho') {
    const next = tokens[startIdx + 1];
    const tailUnit = next && !next.breakBefore ? REGIONAL_UNIT_MAP.get(next.norm) : undefined;
    if (tailUnit !== undefined && tailUnit < 100) {
      return { value: firstScale + tailUnit, nextIdx: startIdx + 2 };
    }
    return { value: firstScale, nextIdx: startIdx + 1 };
  }

  return null;
}

export function extractNumbersFromText(
  text: string,
  options?: { allowIsolatedSatDo?: boolean },
): ExtractedNumber[] {
  const normalizedDigitsText = normalizeIndianDigits(text.normalize('NFC'));
  const tokens = tokenizeForNumbers(normalizedDigitsText);
  const results: ExtractedNumber[] = [];

  let i = 0;
  while (i < tokens.length) {
    const hindiMatch = tryParseHindiPhrase(tokens, i, options);
    const englishMatch = tryParseEnglishPhrase(tokens, i);
    const regionalMatch = tryParseRegionalPhrase(tokens, i);

    let chosen: { value: number; nextIdx: number } | null = null;
    if (hindiMatch && englishMatch) {
      chosen = englishMatch.nextIdx > hindiMatch.nextIdx ? englishMatch : hindiMatch;
    } else {
      chosen = hindiMatch ?? englishMatch;
    }
    if (regionalMatch && (!chosen || regionalMatch.nextIdx > chosen.nextIdx)) {
      chosen = regionalMatch;
    }

    if (chosen && chosen.nextIdx > i) {
      const firstTok = tokens[i]!;
      const lastTok = tokens[chosen.nextIdx - 1]!;
      results.push({
        start: firstTok.start,
        end: lastTok.end,
        rawText: normalizedDigitsText.slice(firstTok.start, lastTok.end),
        value: chosen.value,
      });
      i = chosen.nextIdx;
    } else {
      i++;
    }
  }

  return results;
}

export function parseNumberPhrase(phrase: string): number | null {
  const trimmed = phrase.trim();
  if (!trimmed) return null;
  const matches = extractNumbersFromText(trimmed, { allowIsolatedSatDo: true });
  if (matches.length !== 1) return null;
  const match = matches[0]!;
  // Ensure the entire phrase was consumed (ignoring surrounding punctuation/whitespace)
  const before = trimmed.slice(0, match.start).trim();
  const after = trimmed.slice(match.end).trim();
  if (before.length > 0 || after.length > 0) {
    return null;
  }
  return match.value;
}

export function formatINR(amount: number): string {
  if (!Number.isFinite(amount)) return '0';
  const rounded = Math.round(amount);
  const sign = rounded < 0 ? '-' : '';
  const digits = String(Math.abs(rounded));
  if (digits.length <= 3) return `${sign}${digits}`;
  const lastThree = digits.slice(-3);
  const prefix = digits.slice(0, -3);
  const groupedPrefix = prefix.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${sign}${groupedPrefix},${lastThree}`;
}

export function numberToHindiWords(n: number): string {
  if (!Number.isFinite(n)) return 'shunya';
  const rounded = Math.round(n);
  if (rounded < 0) {
    return `minus ${numberToHindiWords(Math.abs(rounded))}`;
  }
  if (rounded === 0) return 'shunya';
  if (rounded < 100) {
    return HINDI_PRIMARY_WORDS.get(rounded) ?? String(rounded);
  }
  if (rounded < 1000) {
    const hundreds = Math.floor(rounded / 100);
    const rem = rounded % 100;
    const base = `${HINDI_PRIMARY_WORDS.get(hundreds) ?? String(hundreds)} sau`;
    return rem > 0 ? `${base} ${numberToHindiWords(rem)}` : base;
  }
  if (rounded < 100000) {
    const thousands = Math.floor(rounded / 1000);
    const rem = rounded % 1000;
    const base = `${numberToHindiWords(thousands)} hazaar`;
    return rem > 0 ? `${base} ${numberToHindiWords(rem)}` : base;
  }
  if (rounded < 10000000) {
    const lakhs = Math.floor(rounded / 100000);
    const rem = rounded % 100000;
    const base = `${numberToHindiWords(lakhs)} lakh`;
    return rem > 0 ? `${base} ${numberToHindiWords(rem)}` : base;
  }
  const crores = Math.floor(rounded / 10000000);
  const rem = rounded % 10000000;
  const base = `${numberToHindiWords(crores)} crore`;
  return rem > 0 ? `${base} ${numberToHindiWords(rem)}` : base;
}

export function replaceDevanagariDigitsWithAscii(ch: string): string {
  const idx = DEVANAGARI_DIGITS.indexOf(ch as (typeof DEVANAGARI_DIGITS)[number]);
  return idx >= 0 ? String(idx) : ch;
}
