import tradeGlossary from '@/data/trade_glossary.json';
import {
  isDateWordToken,
  matchRelativeDayToken,
  matchWeekdayToken,
} from '@/lib/core/dates';
import { jaroWinkler, matchGlossaryPhrase } from '@/lib/core/glossary';
import { extractNumbersFromText, normalizeHindiScript } from '@/lib/core/numbers';
import { cleanTextForIntent } from '@/lib/core/stage1-clean';
import type {
  LineItem,
  ParsedIntent,
  Question,
  Slip,
  Trade,
} from '@/lib/core/types';

const CONFIRM_PHRASES = [
  ...tradeGlossary.intents.confirm,
  ...tradeGlossary.intents.telugu_UNVERIFIED.confirm,
  ...tradeGlossary.intents.tamil_UNVERIFIED.confirm,
].map((p) => normalizeHindiScript(p));
const CANCEL_PHRASES = [
  ...tradeGlossary.intents.cancel,
  ...tradeGlossary.intents.telugu_UNVERIFIED.cancel,
  ...tradeGlossary.intents.tamil_UNVERIFIED.cancel,
].map((p) => normalizeHindiScript(p));
const REPEAT_PHRASES = tradeGlossary.intents.repeat.map((p) => normalizeHindiScript(p));
const FIX_SET_VERBS = tradeGlossary.intents.fixSetVerbs.map((p) => normalizeHindiScript(p));
const ADD_VERBS = [...tradeGlossary.intents.addVerbs.map((p) => normalizeHindiScript(p)), 'add', 'daal do', 'dal do'];
const REMOVE_VERBS = [
  ...tradeGlossary.intents.removeVerbs.map((p) => normalizeHindiScript(p)),
  'remove',
  'hata de',
  'hata dena',
  'nikal de',
  'nikal dena',
];

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsWholePhrase(normalizedText: string, phrase: string): boolean {
  const escaped = escapeRegex(phrase);
  const regex = new RegExp(
    `(?:^|[\\s,.;:!?])${escaped}(?=$|[\\s,.;:!?])`,
    'i',
  );
  return regex.test(normalizedText);
}

function matchesAnyPhrase(normalizedText: string, phrases: string[]): boolean {
  for (const p of phrases) {
    if (containsWholePhrase(normalizedText, p)) return true;
  }
  return false;
}

function stripLeadingConnectors(cleaned: string): string {
  let working = cleaned.trim();
  const leadingRe =
    /^(?:nahi|nahin|ruko|wait|haan|han|haa|ha|ok|okay|theek\s+hai|thik\s+hai|arre|are|bhai|bhaiya|नहीं|रुको|हाँ|हां|अरे)[,\s]+(?:(?:lekin|par|magar|but|लेकिन|पर)[,\s]+)?/i;
  for (let pass = 0; pass < 3; pass++) {
    const next = working.replace(leadingRe, '').trim();
    if (next === working || !next) break;
    working = next;
  }
  return working.replace(/^(?:lekin|par|magar|but|लेकिन|पर)[,\s]+/i, '').trim();
}

function stripFixVerbs(text: string, verbs: string[]): string {
  let working = text;
  // Sort longest first so "kar do" strips before "kar"
  const sorted = [...verbs].sort((a, b) => b.length - a.length);
  for (const v of sorted) {
    const escaped = escapeRegex(v);
    working = working.replace(
      new RegExp(`(?:^|\\s)${escaped}(?=$|\\s|[,.;:!?])`, 'gi'),
      ' ',
    );
  }
  return working.replace(/\s+/g, ' ').trim();
}

const CASUAL_ITEM_SUFFIX_REGEX =
  /\b(?:charge|charges|item|items|paisa|paise|amount|rate|price|bill)\b/g;

function scoreSlipItems(
  cleanPhrase: string,
  slip: Slip,
  trade: Trade,
): { scored: { item: LineItem; score: number }[]; glossaryMatch: ReturnType<typeof matchGlossaryPhrase> } {
  const glossaryMatch = matchGlossaryPhrase(cleanPhrase, trade);
  const scored: { item: LineItem; score: number }[] = [];

  for (const item of slip.items) {
    const canonNorm = normalizeHindiScript(item.name);
    const heardNorm = item.heardAs ? normalizeHindiScript(item.heardAs) : '';
    let score = 0;

    if (canonNorm === cleanPhrase || (heardNorm && heardNorm === cleanPhrase)) {
      score = 1.0;
    } else if (
      (glossaryMatch &&
        normalizeHindiScript(glossaryMatch.best.canonical) === canonNorm) ||
      canonNorm.split(/\s+/).includes(cleanPhrase) ||
      canonNorm.startsWith(cleanPhrase + ' ') ||
      (heardNorm && heardNorm.split(/\s+/).includes(cleanPhrase))
    ) {
      score = 0.94;
    } else {
      const jwCanon = jaroWinkler(cleanPhrase.replace(/\s+/g, ''), canonNorm.replace(/\s+/g, ''));
      const jwHeard = heardNorm
        ? jaroWinkler(cleanPhrase.replace(/\s+/g, ''), heardNorm.replace(/\s+/g, ''))
        : 0;
      score = Math.max(jwCanon, jwHeard);
    }

    if (score >= 0.84) {
      scored.push({ item, score });
    }
  }

  return { scored, glossaryMatch };
}

export function matchItemInSlip(
  phrase: string,
  slip: Slip | undefined,
  trade: Trade,
): { best?: LineItem; ambiguous?: LineItem[]; resolvedName?: string } {
  const cleanPhrase = normalizeHindiScript(phrase)
    .replace(/[.,;:!?()[\]{}"'`]+/g, ' ')
    .replace(/\b(?:ka|ki|ke|the|wala|wali|wale)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleanPhrase) return {};

  const fallbackPhrase = cleanPhrase.replace(CASUAL_ITEM_SUFFIX_REGEX, ' ').replace(/\s+/g, ' ').trim();
  const hasDistinctFallback = Boolean(fallbackPhrase && fallbackPhrase !== cleanPhrase);

  if (!slip || slip.items.length === 0) {
    const gm = matchGlossaryPhrase(cleanPhrase, trade) ??
      (hasDistinctFallback ? matchGlossaryPhrase(fallbackPhrase, trade) : null);
    return {
      resolvedName: gm?.best.canonical ?? capitalizePhrase(hasDistinctFallback ? fallbackPhrase : cleanPhrase),
    };
  }

  let { scored, glossaryMatch } = scoreSlipItems(cleanPhrase, slip, trade);
  if (scored.length === 0 && hasDistinctFallback) {
    ({ scored, glossaryMatch } = scoreSlipItems(fallbackPhrase, slip, trade));
  }

  if (scored.length === 0) {
    const gm = glossaryMatch ?? (hasDistinctFallback ? matchGlossaryPhrase(fallbackPhrase, trade) : null);
    return {
      resolvedName: gm?.best.canonical ?? capitalizePhrase(cleanPhrase),
    };
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored[0]!;
  const tied = scored.filter((s) => Math.abs(s.score - top.score) <= 0.01);

  if (tied.length > 1) {
    return {
      best: top.item,
      ambiguous: tied.map((t) => t.item),
      resolvedName: top.item.name,
    };
  }

  return {
    best: top.item,
    resolvedName: top.item.name,
  };
}

function capitalizePhrase(s: string): string {
  const t = s.trim();
  if (!t) return t;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function formatCustomerNameKeepHonorific(rawSlice: string): string {
  const honorifics = new Set(['ji', 'jee', 'sahab', 'saheb', 'bhai', 'bhaiya', 'garu', 'sir', 'madam', 'didi']);
  return rawSlice
    .trim()
    .split(/\s+/)
    .map((tok, idx, arr) => {
      const lower = tok.toLowerCase();
      if (idx === arr.length - 1 && honorifics.has(lower)) {
        return lower;
      }
      if (tok === lower && /^[a-z]/.test(tok)) {
        return tok.charAt(0).toUpperCase() + tok.slice(1);
      }
      return tok;
    })
    .join(' ');
}

function extractDueTextCandidate(text: string): string | null {
  const tokens = text.split(/\s+/).filter(Boolean);
  for (let i = 1; i < tokens.length; i++) {
    if (isDateWordToken(tokens[i]!)) {
      const prev = tokens[i - 1]!.replace(/[^\d]/g, '');
      if (/^\d{1,2}$/.test(prev)) {
        return `${prev} ${tokens[i]}`;
      }
    }
  }
  for (const tok of tokens) {
    if (matchRelativeDayToken(tok) !== null || matchWeekdayToken(tok) !== null) {
      return tok.replace(/[,.;:!?]+$/, '');
    }
  }
  return null;
}

export function parseIntent(
  utterance: string,
  slip?: Slip,
  activeQuestion?: Question,
): ParsedIntent {
  const raw = utterance.trim();
  const cleaned = cleanTextForIntent(raw);
  const norm = normalizeHindiScript(cleaned);
  const trade: Trade = slip?.trade ?? 'other';

  if (!norm) {
    return { intent: 'unknown', raw, cleaned };
  }

  // 1. Resolve total conflict ("jod sahi hai" / "total sahi hai")
  if (/\b(?:jod|sum)\b/i.test(norm) && /\b(?:sahi|theek|thik)\b/i.test(norm)) {
    return {
      intent: 'resolve.total',
      raw,
      cleaned,
      choice: 'computed',
    };
  }
  if (/\b(?:total|kul)\b/i.test(norm) && /\b(?:sahi|theek|thik)\b/i.test(norm)) {
    return {
      intent: 'resolve.total',
      raw,
      cleaned,
      choice: 'stated',
    };
  }

  const fixCore = stripLeadingConnectors(cleaned);
  const fixNorm = normalizeHindiScript(fixCore);
  const numsInFixCore = extractNumbersFromText(fixCore);
  const numsInFull = extractNumbersFromText(cleaned);

  // 2. Fix intents (MUST beat confirm and cancel!)

  // 2a. fix.add_item ("wiring 200 jodo", "aur 150 ka washer laga do")
  if (matchesAnyPhrase(fixNorm, ADD_VERBS)) {
    const num = numsInFixCore[numsInFixCore.length - 1];
    const withoutNum = num
      ? `${fixCore.slice(0, num.start)} ${fixCore.slice(num.end)}`
      : fixCore;
    const itemText = stripFixVerbs(withoutNum, [...ADD_VERBS, ...FIX_SET_VERBS])
      .replace(/\b(?:aur|ek|ka|ki|ke|rupaye|rupay|₹)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (itemText) {
      const matched = matchGlossaryPhrase(itemText, trade);
      return {
        intent: 'fix.add_item',
        raw,
        cleaned,
        itemName: matched?.best.canonical ?? capitalizePhrase(itemText),
        ...(num ? { amount: num.value } : {}),
      };
    }
  }

  // 2b. fix.remove_item ("gas hata do", "visit charge nikalo", "gas delete karo")
  if (matchesAnyPhrase(fixNorm, REMOVE_VERBS)) {
    if (/\b(?:warranty|warrenty|guarantee)\b/i.test(fixNorm)) {
      return {
        intent: 'fix.warranty',
        raw,
        cleaned,
        months: null,
        days: null,
      };
    }
    const itemText = stripFixVerbs(fixCore, [...REMOVE_VERBS, ...FIX_SET_VERBS]);
    const matched = matchItemInSlip(itemText, slip, trade);
    if (matched.ambiguous) {
      return {
        intent: 'fix.remove_item',
        raw,
        cleaned,
        ambiguousItems: matched.ambiguous,
      };
    }
    return {
      intent: 'fix.remove_item',
      raw,
      cleaned,
      ...(matched.best ? { itemId: matched.best.id } : {}),
      itemName: matched.resolvedName ?? capitalizePhrase(itemText),
    };
  }

  // 2c. fix.warranty ("warranty chhe mahine", "warranty nahi")
  if (/\b(?:warranty|warrenty|guarantee|gyarantee|gurantee)\b|वारंटी|गारंटी/i.test(fixNorm)) {
    if (/\b(?:nahi|nahin|no|bina|zero)\b|नहीं/i.test(fixNorm)) {
      return {
        intent: 'fix.warranty',
        raw,
        cleaned,
        months: null,
        days: null,
      };
    }
    if (numsInFixCore.length > 0) {
      const val = numsInFixCore[0]!.value;
      if (/\b(?:saal|sal|year|years)\b|साल/i.test(fixNorm)) {
        return { intent: 'fix.warranty', raw, cleaned, months: val * 12, days: null };
      }
      if (/\b(?:din|day|days)\b|दिन/i.test(fixNorm)) {
        return { intent: 'fix.warranty', raw, cleaned, months: null, days: val };
      }
      if (/\b(?:hafte|hafta|week|weeks)\b|हफ्ते/i.test(fixNorm)) {
        return { intent: 'fix.warranty', raw, cleaned, months: null, days: val * 7 };
      }
      return { intent: 'fix.warranty', raw, cleaned, months: val, days: null };
    }
  }

  // 2d. fix.pending ("baaki 700 karo", "pending nahi", "poora mil gaya")
  if (
    /\b(?:pending\s+nahi|pending\s+nahin|no\s+pending|baaki\s+nahi|baki\s+nahi|udhaar\s+nahi|poora\s+mil\s+gaya|pura\s+mil\s+gaya|paisa\s+mil\s+gaya|cash\s+mil\s+gaya|online\s+mil\s+gaya|gpay\s+mil\s+gaya|phonepe\s+mil\s+gaya|upi\s+mil\s+gaya|payment\s+ho\s+gayi|paid)\b|पेंडिंग\s*नहीं|बाकी\s*नहीं|पूरा\s*मिल\s*गया|पैसा\s*मिल\s*गया/i.test(
      fixNorm,
    )
  ) {
    return {
      intent: 'fix.pending',
      raw,
      cleaned,
      amount: 0,
    };
  }
  if (/\b(?:baaki|baki|pending|udhaar|udhar)\b|बाकी/i.test(fixNorm) && numsInFixCore.length > 0) {
    const dueText = extractDueTextCandidate(fixCore);
    const moneyNum = numsInFixCore.find((n) => {
      const after = fixCore.slice(n.end).trim().split(/\s+/)[0] ?? '';
      return !isDateWordToken(after);
    });
    if (moneyNum) {
      return {
        intent: 'fix.pending',
        raw,
        cleaned,
        amount: moneyNum.value,
        ...(dueText ? { dueText } : {}),
      };
    }
  }

  // 2e. fix.customer ("naam Verma ji", "customer Khan sahab", "customer ka naam Verma ji")
  const customerMatch = raw.match(
    /(?:^|[,\s])(?:(?:customer\s+(?:ka\s+)?)(?:naam|name)|naam|name|customer|नाम)\s+(.+)$/i,
  );
  if (customerMatch && !/\b(?:nahi|kya|kitna)\b|नहीं|क्या|कितना/i.test(customerMatch[1]!)) {
    let working = customerMatch[1]!.replace(/[,.;:!?]+$/g, '').trim();
    const politeTailRe = /(?:^|\s)(?:yaar|yar|please|pls|zara|jara|na|abhi|यार|ज़रा|जरा)$/i;
    const vocativeAfterVerbRe = /(?:^|\s)(?:bhai|bhaiya|sir|भाई|भैया)$/i;
    const sortedFixVerbs = [...FIX_SET_VERBS].sort((a, b) => b.length - a.length);
    let strippedRequestVerb = false;
    for (let pass = 0; pass < 5; pass++) {
      const prev = working;
      working = working.replace(politeTailRe, '').trim();
      if (strippedRequestVerb) {
        working = working.replace(vocativeAfterVerbRe, '').trim();
      }
      const normWorking = normalizeHindiScript(working);
      for (const v of sortedFixVerbs) {
        const escaped = escapeRegex(v);
        const tailVerbRe = new RegExp(`(?:^|\\s)${escaped}$`, 'i');
        if (tailVerbRe.test(normWorking)) {
          // Strip the equivalent trailing tokens from original-cased `working`
          const verbWordCount = v.split(/\s+/).length;
          const words = working.split(/\s+/);
          working = words.slice(0, Math.max(0, words.length - verbWordCount)).join(' ').trim();
          strippedRequestVerb = true;
          break;
        }
      }
      if (working === prev || !working) break;
    }
    const wordCount = working ? working.split(/\s+/).length : 0;
    if (working && wordCount <= 3) {
      return {
        intent: 'fix.customer',
        raw,
        cleaned,
        customerName: formatCustomerNameKeepHonorific(working),
      };
    }
  }

  // 2f. Active Question bare answer handling (checked before generic fix.due / fix.set_amount / cancel)
  if (activeQuestion) {
    // Allow explicit cancel or repeat even during an open question
    if (
      numsInFull.length === 0 &&
      matchesAnyPhrase(norm, REPEAT_PHRASES)
    ) {
      return { intent: 'repeat', raw, cleaned };
    }
    if (
      numsInFull.length === 0 &&
      matchesAnyPhrase(norm, CANCEL_PHRASES) &&
      !matchesAnyPhrase(fixNorm, FIX_SET_VERBS)
    ) {
      return { intent: 'cancel', raw, cleaned };
    }

    if (activeQuestion.type === 'pending_gt_total' && numsInFixCore.length > 0) {
      const val = numsInFixCore[numsInFixCore.length - 1]!.value;
      return {
        intent: 'answer',
        raw,
        cleaned,
        amount: val,
      };
    }

    if (
      (activeQuestion.type === 'magnitude_slip' ||
        activeQuestion.type === 'out_of_typical_range' ||
        activeQuestion.type === 'missing_price' ||
        activeQuestion.type === 'invalid_total') &&
      numsInFixCore.length > 0
    ) {
      const num = numsInFixCore[numsInFixCore.length - 1]!;
      const beforeNum = fixCore.slice(0, num.start).trim();
      const withoutVerbs = stripFixVerbs(beforeNum, FIX_SET_VERBS);
      const afterNumText = stripFixVerbs(fixCore.slice(num.end).trim(), FIX_SET_VERBS);
      const isConfirmationWord = /^(?:hi\s+hai|sahi\s+hai|hai|haan|han|ok|yes)?$/i.test(
        afterNumText,
      );

      // If no other item was named (or the named item IS activeQuestion.item), treat as answer
      const itemCheck = withoutVerbs ? matchItemInSlip(withoutVerbs, slip, trade) : {};
      const targetsSameItem =
        !withoutVerbs ||
        !itemCheck.best ||
        itemCheck.best.id === activeQuestion.itemId ||
        itemCheck.resolvedName === activeQuestion.item;

      if (targetsSameItem) {
        return {
          intent: 'answer',
          raw,
          cleaned,
          ...(activeQuestion.itemId ? { itemId: activeQuestion.itemId } : {}),
          ...(activeQuestion.item ? { itemName: activeQuestion.item } : {}),
          amount: num.value,
          confirmed:
            activeQuestion.type === 'magnitude_slip' ||
            activeQuestion.type === 'out_of_typical_range' ||
            isConfirmationWord,
        };
      }
    }
  }

  // 2g. fix.due ("Monday ko lena hai", "kal", "15 tareekh", "Monday kar do")
  const dueTextCandidate = extractDueTextCandidate(fixCore);
  if (dueTextCandidate) {
    const hasNonDateNum = numsInFixCore.some((n) => {
      const after = fixCore.slice(n.end).trim().split(/\s+/)[0] ?? '';
      return !isDateWordToken(after);
    });
    if (!hasNonDateNum) {
      return {
        intent: 'fix.due',
        raw,
        cleaned,
        dueText: dueTextCandidate,
      };
    }
    if (hasNonDateNum && /\b(?:lena\s+hai|lene\s+hain)\b|लेना\s+है/i.test(fixNorm)) {
      const moneyNum = numsInFixCore.find((n) => {
        const after = fixCore.slice(n.end).trim().split(/\s+/)[0] ?? '';
        return !isDateWordToken(after);
      });
      if (moneyNum) {
        return {
          intent: 'fix.pending',
          raw,
          cleaned,
          amount: moneyNum.value,
          dueText: dueTextCandidate,
        };
      }
    }
  }

  // 2h. fix.set_amount ("Service 600 karo", "capacitor 400 kar do", "nahi, service 600 karo")
  if (numsInFixCore.length > 0) {
    const num = numsInFixCore[numsInFixCore.length - 1]!;
    const beforeNum = fixCore.slice(0, num.start).trim();
    const afterNum = fixCore.slice(num.end).trim();
    const rawItemPart = stripFixVerbs(`${beforeNum} ${afterNum}`.trim(), FIX_SET_VERBS)
      .replace(/[.,;:!?()[\]{}"'`₹]+/g, ' ')
      .replace(/\b(?:rupaye|rupay|rupees|rupee|ko|ka|ki|ke)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (rawItemPart) {
      const matched = matchItemInSlip(rawItemPart, slip, trade);
      const hasFixVerb = matchesAnyPhrase(fixNorm, FIX_SET_VERBS);
      if (matched.ambiguous) {
        return {
          intent: 'fix.set_amount',
          raw,
          cleaned,
          amount: num.value,
          ambiguousItems: matched.ambiguous,
        };
      }
      if (matched.best || hasFixVerb || matchGlossaryPhrase(rawItemPart, trade)) {
        return {
          intent: 'fix.set_amount',
          raw,
          cleaned,
          ...(matched.best ? { itemId: matched.best.id } : {}),
          itemName: matched.resolvedName ?? capitalizePhrase(rawItemPart),
          amount: num.value,
        };
      }
    }
  }

  // 3. Control intents: repeat, then cancel (beats confirm on "mat bhejo"), then confirm
  if (matchesAnyPhrase(norm, REPEAT_PHRASES)) {
    return { intent: 'repeat', raw, cleaned };
  }

  if (matchesAnyPhrase(norm, CANCEL_PHRASES)) {
    return { intent: 'cancel', raw, cleaned };
  }

  if (matchesAnyPhrase(norm, CONFIRM_PHRASES)) {
    return { intent: 'confirm', raw, cleaned };
  }

  return { intent: 'unknown', raw, cleaned };
}
