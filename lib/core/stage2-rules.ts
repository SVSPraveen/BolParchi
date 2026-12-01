import {
  isDateWordToken,
  matchRelativeDayToken,
  matchWeekdayToken,
  resolveDueDate,
  resolveWarrantyEndDate,
} from '@/lib/core/dates';
import { findEntitiesInText } from '@/lib/core/glossary';
import { extractNumbersFromText, normalizeHindiScript } from '@/lib/core/numbers';
import { cleanTranscript } from '@/lib/core/stage1-clean';
import type {
  CleanedTranscript,
  ExtractedSlip,
  ItemKind,
  LineItem,
  PendingPayment,
  PipelineState,
  Trade,
  WarrantyInfo,
} from '@/lib/core/types';

const HONORIFICS = new Set<string>([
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
  'uncle',
  'aunty',
  'जी',
  'साहब',
  'भाई',
  'भैया',
]);

const PLACE_KEYWORDS = new Set<string>([
  'flat',
  'block',
  'floor',
  'manzil',
  'sector',
  'room',
  'shop',
  'gali',
  'lane',
  'house',
  'plot',
  'wing',
  'tower',
  'phase',
  'nagar',
  'colony',
  'road',
  'society',
  'apt',
  'apartment',
  'bungalow',
  'chawl',
  'quarter',
  'फ्लैट',
  'ब्लॉक',
  'मंजिल',
  'कमरा',
  'दुकान',
  'सेक्टर',
]);

const VEHICLE_KEYWORDS = new Set<string>([
  'activa',
  'splendor',
  'pulsar',
  'apache',
  'access',
  'jupiter',
  'shine',
  'unicorn',
  'bullet',
  'classic',
  'platina',
  'passion',
  'glamour',
  'dio',
  'ntorq',
  'fz',
  'r15',
  'mt15',
  'ktm',
  'duke',
  'scooty',
  'scooter',
  'bike',
  'motorcycle',
  'yamaha',
  'honda',
  'hero',
  'bajaj',
  'tvs',
  'suzuki',
  'enfield',
  'chetak',
  'ola',
  'ather',
  'pep',
  'pleasure',
  'maestro',
  'destini',
  'cd',
  'hf',
  'deluxe',
  'avenger',
  'dominar',
  'burgman',
]);

const PART_VERBS_REGEX =
  /\b(?:badla|badli|badal\s+diya|badla\s+hai|change\s+kiya|replace\s+kiya|laga\s+diya|lagaya|laga|dala|daala|dal\s+diya|bharna|bhara|bharai)\b/i;

const LABOR_VERBS_REGEX =
  /\b(?:safai|saaf\s+kiya|saaf\s+ki|theek\s+kiya|theek\s+ki|thik\s+kiya|thik\s+ki|repair\s+kiya|service\s+kiya|fit\s+kiya|setting)\b/i;

const STRIP_ITEM_VERBS_REGEX =
  /\b(?:badla|badli|badal\s+diya|badla\s+hai|change\s+kiya|replace\s+kiya|laga\s+diya|lagaya|laga|dala|daala|dal\s+diya|bharna|bhara|bharai|theek\s+kiya|theek\s+ki|thik\s+kiya|thik\s+ki|saaf\s+kiya|saaf\s+ki|repair\s+kiya|service\s+kiya|fit\s+kiya|kiya|ki|ka|ke|rupaye|rupay|rupees|rupee)\b/gi;

const WARRANTY_NONE_REGEX =
  /\b(?:warranty\s+nahi|warranty\s+nahin|no\s+warranty|bina\s+warranty|guarantee\s+nahi|guarantee\s+nahin)\b|वारंटी\s*नहीं|गारंटी\s*नहीं|बिना\s*वारंटी/i;

const WARRANTY_WORD_REGEX =
  /\b(?:warranty|warrenty|guarantee|gyarantee|gurantee)\b|वारंटी|गारंटी/i;

const DISCOUNT_REGEX =
  /\b(?:kam\s+kiya|discount|chhoot|chhut|rebate|maaf\s+kiya)\b|छूट|कम\s*किया/i;

const TOTAL_CLAUSE_REGEX = /\b(?:total|kul)\b|टोटल|कुल/i;

const ADVANCE_REGEX = /\b(?:advance|pehle\s+(?:diya|mila))\b|एडवांस/i;

const PENDING_REGEX =
  /\b(?:lena\s+hai|lene\s+hain|baaki|baki|bakki|pending|udhaar|udhar|migatha|migata|baad\s+mein\s+dega)\b|बाकी|लेना\s*है|लेने\s*हैं/i;

const FULL_PAYMENT_MARKER_REGEX =
  /\b(?:pura|poora|poorthi|poorthy|mottham|motham|ellaam|ellam|full|poora\s+paisa)\b|पूरा|पूरी/i;

const PAID_FULL_REGEX =
  /\b(?:paisa\s+pura\s+mil\s+gaya|pura\s+mil\s+gaya|poora\s+mil\s+gaya|paisa\s+mil\s+gaya|cash\s+mil\s+gaya|cash\s+liya|payment\s+ho\s+gayi|online\s+mil\s+gaya|gpay\s+mil\s+gaya|phonepe\s+mil\s+gaya|upi\s+mil\s+gaya|paid)\b|पूरा\s*मिल\s*गया|पैसा\s*मिल\s*गया|कैश\s*मिल\s*गया/i;

const PARTIAL_PAYMENT_REGEX =
  /\b(?:mil\s+gay[aei]|mila|mile|diya|diye|liya|liye|paid|received|vachindi|vacchindi|vachindhi|vachayi|vachinai|vanthuchu|vandhuchu|vandhuduchu|bandide|bandithu|aaya|aayi)\b|मिल\s*गय[ाेई]|मिला|मिले|मिल|दिया|दिये|लिया|लिये/i;

const NON_FALLBACK_ITEM_WORDS = new Set<string>([
  'mila',
  'mil',
  'mile',
  'diya',
  'diye',
  'liya',
  'liye',
  'gaya',
  'gayi',
  'hua',
  'hai',
  'hain',
  'tha',
  'ka',
  'ki',
  'ke',
  'ko',
  'se',
  'me',
  'mein',
  'aur',
  'baki',
  'baaki',
  'bakki',
  'pending',
  'total',
  'kul',
  'lena',
  'lene',
  'dena',
  'cash',
  'nakad',
  'online',
  'gpay',
  'phonepe',
  'upi',
  'paid',
  'aaj',
  'kal',
  'parso',
  'pura',
  'poora',
  'received',
  'payment',
  'paisa',
  'paise',
  'rupaye',
  'rupay',
  'rupees',
  'rupee',
  'chhoot',
  'chhut',
  'discount',
  'vachindi',
  'vacchindi',
  'vachindhi',
  'migatha',
  'migata',
  'vanthuchu',
  'vandhuchu',
  'मिल',
  'मिला',
  'मिले',
  'दिया',
  'लिए',
  'लिया',
  'गया',
  'गई',
  'रुपये',
  'रुपया',
  'रुपए',
  'पैसे',
  'पैसा',
  'का',
  'की',
  'के',
  'को',
  'से',
  'में',
  'और',
  'बाकी',
  'कल',
  'आज',
  'परसों',
  'पूरा',
  'नकद',
  'कैश',
  'छूट',
]);

function extractIndianPhone(text: string): string | null {
  const match = text.match(/(?:^|[^\d])(?:\+91[\s-]?)?([6-9]\d{4})[\s-]?(\d{5})(?=$|[^\d])/);
  if (!match) return null;
  return `${match[1]!}${match[2]!}`;
}

function stripPhoneNumbers(text: string): string {
  return text
    .replace(/(?:^|(?<=[^\d]))(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?=$|[^\d])/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function capitalizeFirst(str: string): string {
  const trimmed = str.trim();
  if (!trimmed) return trimmed;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function formatCustomerName(tokens: string[]): string {
  if (tokens.length === 0) return '';
  const lastIdx = tokens.length - 1;
  return tokens
    .map((tok, idx) => {
      const norm = normalizeHindiScript(tok);
      if (idx === lastIdx && HONORIFICS.has(norm)) {
        return tok.toLowerCase() === tok ? norm : tok;
      }
      // Title-case all-lowercase name tokens (e.g. Web Speech "sharma" -> "Sharma")
      if (tok === tok.toLowerCase() && /^[a-z]/.test(tok)) {
        return tok.charAt(0).toUpperCase() + tok.slice(1);
      }
      return tok;
    })
    .join(' ');
}

const ATOMIC_CLAUSE_STARTER_REGEX = new RegExp(
  '\\s+(' +
    [
      '(?:total|kul|टोटल|कुल)\\s+\\d+',
      '(?:advance|एडवांस)\\s+\\d+',
      '\\d+\\s+(?:(?:rupaye|rupay|rupees|rupee|₹|रुपये)\\s+)?advance(?=\\s+(?:mila|mil|diya|hai)|$)',
      '(?:baaki|baki|bakki|pending|udhaar|udhar|migatha|migata)\\b|बाकी(?=$|\\s)',
      '(?:warranty\\s+nahi|no\\s+warranty|bina\\s+warranty|guarantee\\s+nahi)\\b|वारंटी\\s*नहीं|गारंटी\\s*नहीं|बिना\\s*वारंटी',
      '\\d+\\s+(?:mahine|mahina|mahinay|saal|sal|din|hafte|hafta|month|months|year|years|day|days|week|weeks|महीने|महीना|साल|दिन|हफ्ते)\\s+(?:(?:ki|ke|ka|की)\\s+)?(?:warranty|warrenty|guarantee|वारंटी|गारंटी)',
      '(?:paisa\\s+pura|pura|poora|cash|online|gpay|phonepe|upi)\\s+mil\\s+gaya|पूरा\\s*मिल\\s*गया|पैसा\\s*मिल\\s*गया',
      '(?:somvar|somwar|monday|mon|mangalvar|mangalwar|tuesday|tue|budhvar|budhwar|wednesday|wed|guruvar|guruwar|thursday|thu|shukravar|shukrawar|friday|fri|shanivar|shaniwar|saturday|sat|ravivar|raviwar|itwar|itwaar|sunday|sun|aaj|kal|parso|शुक्रवार|सोमवार|मंगलवार|बुधवार|गुरुवार|शनिवार|रविवार|आज|कल|परसों)\\s+(?:ko\\s+|को\\s+)?(?:\\d+\\s+(?:(?:rupaye|rupay|rupees|rupee|₹|रुपये)\\s+)?)?(?:lena\\s+hai|lene\\s+hain|लेना\\s+है)',
      '\\d{1,2}\\s+(?:tareekh|tarikh|date|तारीख)\\s+(?:ko\\s+|को\\s+)?(?:\\d+\\s+(?:(?:rupaye|rupay|rupees|rupee|₹|रुपये)\\s+)?)?(?:lena\\s+hai|lene\\s+hain|baaki|baki|pending|लेना\\s+है|बाकी)',
      '\\d+\\s+(?:(?:rupaye|rupay|rupees|rupee|₹|रुपये)\\s+)?(?:lena\\s+hai|lene\\s+hain|लेना\\s+है)',
      '\\d+\\s+(?:(?:rupaye|rupay|rupees|rupee|₹|रुपये)\\s+)?(?:kam\\s+kiya|discount|chhoot|chhut|rebate|maaf\\s+kiya|छूट|कम\\s*किया)',
      '(?:discount|chhoot|chhut|rebate)\\s+\\d+',
      '(?:phone|mobile|number)\\s+(?:\\+91[\\s-]?)?[6-9]\\d{4}[\\s-]?\\d{5}\\b',
    ].join('|') +
    ')',
  'gi',
);

function splitIntoClauses(text: string): string[] {
  // First split on explicit punctuation delimiters
  const roughClauses = text
    .split(/[,;\n]+|\.(?!\d)/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Also split comma-less runs at clear section boundaries (warranty/payment/total/discount)
  const refined: string[] = [];
  for (const clause of roughClauses) {
    const working = clause.replace(ATOMIC_CLAUSE_STARTER_REGEX, ' | $1');
    for (const part of working.split('|')) {
      const trimmed = part.trim();
      if (trimmed) refined.push(trimmed);
    }
  }

  return refined;
}

export function classifyPlaceOrVehicle(
  slice: string,
  trade: Trade,
): { place: string | null; vehicle: string | null } {
  const words = slice
    .split(/\s+/)
    .map((w) => normalizeHindiScript(w));
  const hasPlaceWord =
    words.some((w) => PLACE_KEYWORDS.has(w)) ||
    /\b\d+(?:st|nd|rd|th)\s+floor\b/i.test(slice);
  const hasVehicleWord =
    words.some((w) => VEHICLE_KEYWORDS.has(w)) ||
    /\b[A-Z]{2}\s*\d{1,2}\s*[A-Z]{1,2}\s*\d{3,4}\b/i.test(slice);

  if (hasVehicleWord || (trade === 'bike' && !hasPlaceWord)) {
    return { place: null, vehicle: capitalizeFirst(slice) };
  }
  return { place: capitalizeFirst(slice), vehicle: null };
}

function isPureContextClause(clause: string, trade: Trade): boolean {
  if (!clause.trim()) return false;
  if (
    WARRANTY_WORD_REGEX.test(clause) ||
    WARRANTY_NONE_REGEX.test(clause) ||
    PENDING_REGEX.test(clause) ||
    PAID_FULL_REGEX.test(clause) ||
    ADVANCE_REGEX.test(clause) ||
    TOTAL_CLAUSE_REGEX.test(clause) ||
    DISCOUNT_REGEX.test(clause) ||
    extractIndianPhone(clause) !== null
  ) {
    return false;
  }
  if (findEntitiesInText(clause, trade).length > 0) return false;
  const words = clause.split(/\s+/).filter(Boolean);
  if (words.length > 5) return false;

  const normWords = words.map((w) => normalizeHindiScript(w));
  const hasPlaceOrVehicle =
    normWords.some((w) => PLACE_KEYWORDS.has(w) || VEHICLE_KEYWORDS.has(w)) ||
    /\b\d+(?:st|nd|rd|th)\s+floor\b/i.test(clause) ||
    /\b[A-Z]{2}\s*\d{1,2}\s*[A-Z]{1,2}\s*\d{3,4}\b/i.test(clause);

  if (hasPlaceOrVehicle) return true;
  return extractNumbersFromText(clause).length === 0;
}

function extractCustomerAndContext(
  clauses: string[],
  trade: Trade,
): {
  customerName: string | null;
  place: string | null;
  vehicle: string | null;
  customerPhone: string | null;
  remainingClauses: string[];
} {
  if (clauses.length === 0) {
    return {
      customerName: null,
      place: null,
      vehicle: null,
      customerPhone: null,
      remainingClauses: [],
    };
  }

  let customerName: string | null = null;
  let place: string | null = null;
  let vehicle: string | null = null;
  let customerPhone: string | null = null;

  const firstClause = clauses[0]!;
  const restClauses = clauses.slice(1);

  // Extract 10-digit Indian phone number if present anywhere
  const allJoined = clauses.join(' , ');
  customerPhone = extractIndianPhone(allJoined);

  // Check if firstClause looks like an item/warranty/payment clause right away
  const firstEntities = findEntitiesInText(firstClause, trade);
  const firstIsPaymentOrWarranty =
    WARRANTY_WORD_REGEX.test(firstClause) ||
    WARRANTY_NONE_REGEX.test(firstClause) ||
    PENDING_REGEX.test(firstClause) ||
    PAID_FULL_REGEX.test(firstClause) ||
    ADVANCE_REGEX.test(firstClause) ||
    TOTAL_CLAUSE_REGEX.test(firstClause);

  const words = firstClause.split(/\s+/).filter(Boolean);

  // Locate honorific within first 4 tokens (skipping if after an item entity)
  let honorificIdx = -1;
  for (let i = 1; i < Math.min(words.length, 4); i++) {
    const norm = normalizeHindiScript(words[i]!);
    if (HONORIFICS.has(norm)) {
      // Ensure previous tokens are not pure numbers or trade entities (include honorific so fuzzy name guard applies)
      const prefixSlice = words.slice(0, i).join(' ');
      const prefixWithHonorific = words.slice(0, i + 1).join(' ');
      const prefixEntities = findEntitiesInText(prefixWithHonorific, trade).filter(
        (e) => e.start < prefixSlice.length,
      );
      if (prefixEntities.length === 0 && !/^\d+$/.test(words[i - 1]!)) {
        honorificIdx = i;
        break;
      }
    }
  }

  if (honorificIdx >= 1) {
    let startIdx = 0;
    const firstNorm = normalizeHindiScript(words[0]!);
    if ((firstNorm === 'naam' || firstNorm === 'customer' || firstNorm === 'नाम') && honorificIdx >= 2) {
      startIdx = 1;
    }
    const nameTokens = words.slice(Math.max(startIdx, honorificIdx - 2), honorificIdx + 1);
    customerName = formatCustomerName(nameTokens);

    const afterCustomer = words.slice(honorificIdx + 1).join(' ').trim();
    if (afterCustomer) {
      // Check if an item entity starts inside afterCustomer (comma-less Web Speech)
      const afterEntities = findEntitiesInText(afterCustomer, trade);
      let contextSlice = afterCustomer;
      let leftoverItemsSlice = '';

      if (afterEntities.length > 0) {
        const firstEnt = afterEntities[0]!;
        const beforeEnt = afterCustomer.slice(0, firstEnt.start).trim();
        // If "split AC capacitor" -> strip trailing "split AC" modifier that belongs to item
        const cleanedBefore = beforeEnt.replace(/\b(?:split\s+ac|window\s+ac)\s*$/i, '').trim();
        contextSlice = cleanedBefore;
        leftoverItemsSlice = afterCustomer.slice(cleanedBefore.length).trim();
      } else if (firstIsPaymentOrWarranty) {
        contextSlice = '';
        leftoverItemsSlice = afterCustomer;
      } else {
        // Guard against unknown item + price directly following customer name (e.g. "Sharma ji cooler motor 650")
        const afterNums = extractNumbersFromText(afterCustomer);
        const afterWords = afterCustomer.split(/\s+/).filter(Boolean);
        const normAfterWords = afterWords.map((w) => normalizeHindiScript(w));
        const hasContextMarker =
          normAfterWords.some((w) => PLACE_KEYWORDS.has(w) || VEHICLE_KEYWORDS.has(w)) ||
          /\b\d+(?:st|nd|rd|th)\s+floor\b/i.test(afterCustomer) ||
          /\b[A-Z]{2}\s*\d{1,2}\s*[A-Z]{1,2}\s*\d{3,4}\b/i.test(afterCustomer);

        if (afterNums.length > 0 && !hasContextMarker) {
          contextSlice = '';
          leftoverItemsSlice = afterCustomer;
        }
      }

      if (contextSlice) {
        const classified = classifyPlaceOrVehicle(contextSlice, trade);
        place = classified.place;
        vehicle = classified.vehicle;
      }

      if (leftoverItemsSlice) {
        return {
          customerName,
          place,
          vehicle,
          customerPhone,
          remainingClauses: [leftoverItemsSlice, ...restClauses],
        };
      }
    } else if (restClauses.length > 0 && isPureContextClause(restClauses[0]!, trade)) {
      // Comma directly after customer name: "Sharma ji, Andheri flat 11, ..."
      const classified = classifyPlaceOrVehicle(restClauses[0]!, trade);
      place = classified.place;
      vehicle = classified.vehicle;
      return {
        customerName,
        place,
        vehicle,
        customerPhone,
        remainingClauses: restClauses.slice(1),
      };
    }

    return {
      customerName,
      place,
      vehicle,
      customerPhone,
      remainingClauses: restClauses,
    };
  }

  // No honorific in first clause: check if firstClause is purely a place header (e.g. "flat 402, ...")
  const firstCtxWords = words.map((w) => normalizeHindiScript(w));
  if (
    !firstIsPaymentOrWarranty &&
    firstEntities.length === 0 &&
    words.length <= 4 &&
    firstCtxWords.some((w) => PLACE_KEYWORDS.has(w))
  ) {
    place = capitalizeFirst(firstClause);
    return {
      customerName,
      place,
      vehicle,
      customerPhone,
      remainingClauses: restClauses,
    };
  }

  return {
    customerName,
    place,
    vehicle,
    customerPhone,
    remainingClauses: clauses,
  };
}

export function extractDuePhraseFromClause(clause: string): string | null {
  // Prefer explicit "<N> tareekh" first
  const tokens = clause.split(/\s+/).filter(Boolean);
  for (let i = 1; i < tokens.length; i++) {
    if (isDateWordToken(tokens[i]!)) {
      const prev = tokens[i - 1]!.replace(/[^\d]/g, '');
      if (/^\d{1,2}$/.test(prev)) {
        return `${prev} ${tokens[i]}`;
      }
    }
  }

  if (/\bagle\s+hafte\b/i.test(clause)) return 'agle hafte';
  if (/\bnext\s+week\b/i.test(clause)) return 'next week';

  for (const tok of tokens) {
    if (matchRelativeDayToken(tok) !== null) {
      return tok.replace(/[,.;:!?]+$/, '');
    }
    if (matchWeekdayToken(tok) !== null) {
      return tok.replace(/[,.;:!?]+$/, '');
    }
  }

  return null;
}

export function extractPendingDueFallback(
  text: string,
  now: string,
): { dueText: string; dueDate: string | null; sourceText: string } | null {
  const clauses = splitIntoClauses(text);
  for (const clause of clauses) {
    if (!PENDING_REGEX.test(clause)) continue;
    const dueText = extractDuePhraseFromClause(clause);
    if (!dueText) continue;
    const dueDate = resolveDueDate(dueText, now);
    if (dueDate !== null) {
      return { dueText, dueDate, sourceText: clause };
    }
  }
  return null;
}

export function canonicalizeWarrantyScope(
  rawScope: string | null | undefined,
  trade: Trade,
): string | null {
  if (!rawScope) return null;
  const cleanedRaw = rawScope
    .replace(/\b(?:pe|par|only|sirf|ki|ka|ke)\b|पे|पर|के\s*लिए/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleanedRaw) return null;
  const scopeEntities = findEntitiesInText(cleanedRaw, trade);
  if (scopeEntities.length > 0) {
    return scopeEntities[0]!.canonical;
  }
  return capitalizeFirst(cleanedRaw);
}

function extractWarrantyFromClause(
  clause: string,
  trade: Trade,
  now: string,
): WarrantyInfo | null {
  if (WARRANTY_NONE_REGEX.test(clause)) {
    return null;
  }

  const nums = extractNumbersFromText(clause);
  let months: number | null = null;
  let days: number | null = null;

  const lower = normalizeHindiScript(clause);
  for (const num of nums) {
    const after = lower.slice(num.end).trim();
    if (/^(?:ki\s+|ke\s+|ka\s+|की\s+)?(?:mahine|mahina|mahinay|month|months|महीने|महीना)(?=$|[\s,.;:!?])/i.test(after)) {
      months = num.value;
      break;
    }
    if (/^(?:ki\s+|ke\s+|ka\s+|की\s+)?(?:saal|sal|year|years|साल)(?=$|[\s,.;:!?])/i.test(after)) {
      months = num.value * 12;
      break;
    }
    if (/^(?:ki\s+|ke\s+|ka\s+|की\s+)?(?:din|day|days|दिन)(?=$|[\s,.;:!?])/i.test(after)) {
      days = num.value;
      break;
    }
    if (/^(?:ki\s+|ke\s+|ka\s+|की\s+)?(?:hafte|hafta|week|weeks|हफ्ते)(?=$|[\s,.;:!?])/i.test(after)) {
      days = num.value * 7;
      break;
    }
  }

  if (months === null && days === null) {
    return null;
  }

  // Extract scope (e.g., "1 mahina warranty chain pe", "warranty on compressor")
  const scopeAfterPeMatch = clause.match(
    /(?:warranty|warrenty|guarantee|वारंटी|गारंटी)\s+(.+?)\s+(?:pe|par|ke\s+liye|पे|पर|के\s+लिए)(?=$|[\s,.;:!?])/i,
  );
  const scopeAfterOnMatch = clause.match(
    /(?:warranty|warrenty|guarantee|वारंटी|गारंटी)\s+(?:on|for)\s+(.+)$/i,
  );
  const scopeBeforePeMatch = clause.match(
    /^(.+?)\s+(?:pe|par)\s+.*?(?:warranty|warrenty|guarantee|वारंटी|गारंटी)/i,
  );
  const rawScope =
    scopeAfterPeMatch?.[1] ?? scopeAfterOnMatch?.[1] ?? scopeBeforePeMatch?.[1] ?? null;

  const scope = canonicalizeWarrantyScope(rawScope, trade);

  const endDate = resolveWarrantyEndDate({ months, days }, now);
  return {
    months,
    days,
    endDate,
    scope,
  };
}

function cleanFallbackItemName(rawSlice: string): string {
  const stripped = rawSlice
    .replace(STRIP_ITEM_VERBS_REGEX, ' ')
    .replace(/₹/g, ' ')
    .replace(/\b(?:split\s+ac|window\s+ac)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return '';
  const words = stripped.split(/\s+/).filter(Boolean);
  const meaningful = words.filter((w) => !NON_FALLBACK_ITEM_WORDS.has(normalizeHindiScript(w)));
  if (meaningful.length === 0) return '';
  return capitalizeFirst(stripped);
}

function inferFallbackKind(rawSlice: string): ItemKind {
  if (PART_VERBS_REGEX.test(rawSlice)) return 'part';
  if (LABOR_VERBS_REGEX.test(rawSlice)) return 'labor';
  return 'other';
}

export const PER_UNIT_PRICE_REGEX =
  /\b(?:each|per\s+(?:piece|pieces|pc|pcs|unit|item|meter|metre|ft|foot|kg|litre|liter|nos)|ek\s+k[aei]|prati|hisaab|hisab|rate|ka\s+(?:ek|piece|pc)|(?:piece|pc)\s+ka)\b|@/i;

function extractItemsFromClause(
  clause: string,
  trade: Trade,
  startItemIdx: number,
): LineItem[] {
  // Remove standalone 10-digit phone numbers (compact or 5+5 split) before extracting items
  const sanitized = stripPhoneNumbers(clause);
  if (!sanitized) return [];

  const entities = findEntitiesInText(sanitized, trade);
  const numbers = extractNumbersFromText(sanitized);

  if (entities.length === 0) {
    if (numbers.length === 1) {
      const num = numbers[0]!;
      const before = cleanFallbackItemName(sanitized.slice(0, num.start));
      const after = cleanFallbackItemName(sanitized.slice(num.end));
      const name = before || after;
      if (name) {
        return [
          {
            id: `item-${startItemIdx}`,
            kind: inferFallbackKind(sanitized),
            name,
            sourceText: clause,
            qty: 1,
            amount: num.value,
            flags: [],
          },
        ];
      }
    }
    return [];
  }

  const items: LineItem[] = [];
  let compoundSourceStart: number | null = null;
  for (let i = 0; i < entities.length; i++) {
    const ent = entities[i]!;
    const nextStart = i + 1 < entities.length ? entities[i + 1]!.start : sanitized.length;

    // Look for amount after this entity and before next entity
    const numsAfter = numbers.filter((n) => n.start >= ent.end && n.end <= nextStart);
    let amount: number | null = numsAfter[0]?.value ?? null;
    let qty = 1;

    // Check quantity before entity ("2 washer 20 ke")
    const prevEnd = i > 0 ? entities[i - 1]!.end : 0;
    const numsBefore = numbers.filter((n) => n.start >= prevEnd && n.end <= ent.start);
    if (numsBefore.length > 0) {
      const preNum = numsBefore[numsBefore.length - 1]!;
      if (amount !== null && preNum.value >= 1 && preNum.value <= 20) {
        if (PER_UNIT_PRICE_REGEX.test(sanitized)) {
          qty = preNum.value;
        }
      } else if (amount === null && numsAfter.length === 0) {
        // e.g. "450 ka capacitor badla"
        const betweenPreAndEnt = sanitized.slice(preNum.end, ent.start).trim();
        if (/^(?:ka|ki|ke|rupaye|₹)?$/i.test(betweenPreAndEnt) || preNum.value >= 25) {
          amount = preNum.value;
        }
      }
    }

    // Collapse compound noun + priced labor phrase ("split AC service charge 500", "pipe fitting 450")
    if (amount === null && i + 1 < entities.length) {
      const nextEnt = entities[i + 1]!;
      const gap = sanitized.slice(ent.end, nextEnt.start);
      const nextNextStart = i + 2 < entities.length ? entities[i + 2]!.start : sanitized.length;
      const nextHasPrice = numbers.some(
        (n) => n.start >= nextEnt.end && n.end <= nextNextStart,
      );
      if (/^\s*$/.test(gap) && nextEnt.kind === 'labor' && nextHasPrice) {
        if (compoundSourceStart === null) {
          compoundSourceStart = ent.start;
        }
        continue;
      }
    }

    const sourceStart = compoundSourceStart ?? ent.start;
    compoundSourceStart = null;

    const heardLower = ent.heardAs.toLowerCase();
    const canonLower = ent.canonical.toLowerCase();
    const keepHeardAs = heardLower !== canonLower ? ent.heardAs : undefined;

    items.push({
      id: `item-${startItemIdx + items.length}`,
      kind: ent.kind,
      name: ent.canonical,
      ...(keepHeardAs ? { heardAs: keepHeardAs } : {}),
      sourceText: sanitized.slice(sourceStart, nextStart).trim(),
      qty,
      amount,
      flags: [],
    });
  }

  return items;
}

function mergePending(
  prev: PendingPayment | null,
  amount: number | null,
  dueDate: string | null,
  dueText: string | null,
  sourceText: string,
): PendingPayment {
  return {
    amount: amount !== null ? amount : (prev?.amount ?? null),
    dueDate: dueDate ?? prev?.dueDate ?? null,
    ...(dueText ? { dueText } : prev?.dueText ? { dueText: prev.dueText } : {}),
    sourceText,
  };
}

export function ruleExtract(
  cleaned: CleanedTranscript,
  options: { now: string; trade?: Trade; markLowConfidence?: boolean },
): ExtractedSlip {
  const trade = options.trade ?? 'other';
  const markLowConfidence = options.markLowConfidence ?? true;
  const clauses = splitIntoClauses(cleaned.text);

  const {
    customerName,
    place,
    vehicle,
    customerPhone,
    remainingClauses,
  } = extractCustomerAndContext(clauses, trade);

  const items: LineItem[] = [];
  const discountItems: LineItem[] = [];
  let statedTotal: number | null = null;
  let paidNow: number | null = null;
  let pending: PendingPayment | null = null;
  let warranty: WarrantyInfo | null = null;
  let standaloneDue: { dueText: string; dueDate: string | null } | null = null;

  for (const clause of remainingClauses) {
    // 1. Warranty none
    if (WARRANTY_NONE_REGEX.test(clause)) {
      warranty = null;
      continue;
    }

    // 2. Warranty with duration
    if (WARRANTY_WORD_REGEX.test(clause)) {
      const parsedWarranty = extractWarrantyFromClause(clause, trade, options.now);
      if (parsedWarranty) {
        warranty = parsedWarranty;
      }
      continue;
    }

    // 3. Discount ("100 rupaye kam kiya")
    if (DISCOUNT_REGEX.test(clause)) {
      const nums = extractNumbersFromText(clause);
      if (nums.length > 0) {
        discountItems.push({
          id: `discount-${discountItems.length + 1}`,
          kind: 'discount',
          name: 'Discount',
          sourceText: clause,
          qty: 1,
          amount: nums[nums.length - 1]!.value,
          flags: [],
        });
      }
      continue;
    }

    // 4. Stated total ("total 900")
    if (TOTAL_CLAUSE_REGEX.test(clause) && findEntitiesInText(clause, trade).length === 0) {
      const nums = extractNumbersFromText(clause);
      if (nums.length > 0) {
        statedTotal = nums[nums.length - 1]!.value;
      }
      continue;
    }

    // 5. Advance ("advance 1000 mila")
    if (ADVANCE_REGEX.test(clause)) {
      const nums = extractNumbersFromText(clause);
      if (nums.length > 0) {
        paidNow = nums[0]!.value;
      }
      continue;
    }

    // 6. Pending ("Friday ko 500 lena hai", "baaki Sunday ko", "kal 320 lena hai")
    if (PENDING_REGEX.test(clause)) {
      const dueText = extractDuePhraseFromClause(clause);
      const dueDate = resolveDueDate(dueText, options.now);
      const nums = extractNumbersFromText(clause);

      // Exclude date numbers (e.g. "15" in "15 tareekh")
      const moneyNum = nums.find((n) => {
        const after = clause.slice(n.end).trim();
        const firstAfter = after.split(/\s+/)[0] ?? '';
        return !isDateWordToken(firstAfter);
      });

      pending = mergePending(
        pending,
        moneyNum ? moneyNum.value : null,
        dueDate,
        dueText,
        clause,
      );
      continue;
    }

    // 7. Full payment ("paisa pura mil gaya", "cash mil gaya") vs partial payment ("500 मिल गया", "200 vachindi")
    if (PAID_FULL_REGEX.test(clause)) {
      const nums = extractNumbersFromText(clause);
      if (nums.length === 0 || FULL_PAYMENT_MARKER_REGEX.test(clause)) {
        pending = {
          amount: 0,
          dueDate: null,
          sourceText: clause,
        };
        continue;
      }
      if (findEntitiesInText(clause, trade).length === 0) {
        paidNow = nums[0]!.value;
        continue;
      }
    }

    if (PARTIAL_PAYMENT_REGEX.test(clause) && findEntitiesInText(clause, trade).length === 0) {
      const nums = extractNumbersFromText(clause);
      if (nums.length > 0) {
        paidNow = nums[0]!.value;
        continue;
      }
    }

    // 8. Standalone phone clause
    if (/\b(?:phone|mobile|number)\b/i.test(clause) && extractIndianPhone(clause) !== null) {
      continue;
    }

    // 9. Line item(s) or standalone due-date clause (e.g. "Friday ko")
    const extractedItems = extractItemsFromClause(clause, trade, items.length + 1);
    if (extractedItems.length > 0) {
      items.push(...extractedItems);
    } else {
      const dueText = extractDuePhraseFromClause(clause);
      if (dueText) {
        standaloneDue = {
          dueText,
          dueDate: resolveDueDate(dueText, options.now),
        };
      }
    }
  }

  if (
    pending &&
    pending.amount !== 0 &&
    !pending.dueDate &&
    !pending.dueText &&
    standaloneDue
  ) {
    pending = {
      ...pending,
      dueDate: standaloneDue.dueDate,
      dueText: standaloneDue.dueText,
    };
  }

  // Append discount items at the end and ensure sequential IDs
  const allItems: LineItem[] = [...items, ...discountItems].map((it, idx) => ({
    ...it,
    id: `item-${idx + 1}`,
  }));

  const missingFields: string[] = [];
  if (!customerName) missingFields.push('customer');
  if (allItems.some((i) => i.amount === null)) missingFields.push('item_price');

  return {
    trade,
    customer: {
      name: customerName,
      phone: customerPhone,
    },
    place,
    vehicle,
    items: allItems,
    statedTotal,
    paidNow,
    pending,
    warranty,
    notes: null,
    flags: markLowConfidence ? ['low_confidence'] : [],
    missingFields,
  };
}

export async function stage2Rules(
  state: PipelineState,
  options?: { markLowConfidence?: boolean },
): Promise<Partial<PipelineState>> {
  const started = performance.now();
  const cleaned =
    state.cleaned ??
    cleanTranscript({
      transcript: state.input.transcript,
      confidence: state.input.confidence,
      trade: state.input.trade,
    });

  const extracted = ruleExtract(cleaned, {
    now: state.now,
    trade: state.input.trade ?? 'other',
    markLowConfidence: options?.markLowConfidence ?? true,
  });

  const ms = Math.max(1, Math.round(performance.now() - started));

  return {
    cleaned,
    extracted,
    trace: [
      ...state.trace,
      {
        stage: 2,
        node: 'ruleExtract',
        ms,
        inputSummary: `textLen=${cleaned.text.length}`,
        outputSummary: `customer=${extracted.customer?.name ?? 'null'}, items=${extracted.items?.length ?? 0}`,
      },
    ],
  };
}
