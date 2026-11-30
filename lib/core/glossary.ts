import tradeGlossary from '@/data/trade_glossary.json';
import { normalizeHindiScript } from '@/lib/core/numbers';
import type {
  Entity,
  EntityCandidate,
  GlossaryTradeId,
  ItemKind,
  Trade,
} from '@/lib/core/types';

export interface GlossaryItemDef {
  canonical: string;
  kind: ItemKind;
  trade: GlossaryTradeId;
  typicalPriceINR: [number, number] | null;
  aliases: string[];
}

export interface TradeDisplayInfo {
  id: GlossaryTradeId;
  label: string;
}

const ALL_ITEMS: GlossaryItemDef[] = [];
const TRADE_LABELS = new Map<GlossaryTradeId, string>();

for (const tradeBlock of tradeGlossary.trades) {
  const tradeId = tradeBlock.id as GlossaryTradeId;
  TRADE_LABELS.set(tradeId, tradeBlock.label);
  for (const item of tradeBlock.items) {
    const aliases = [...item.aliases];
    // Compound phrase alias for G19 ("tyre puncture" -> Puncture rather than Tyre + Puncture)
    if (tradeId === 'bike' && item.canonical === 'Puncture') {
      aliases.push('tyre puncture', 'tire puncture', 'tyre pancher', 'tire pancher');
    }
    ALL_ITEMS.push({
      canonical: item.canonical,
      kind: item.kind as ItemKind,
      trade: tradeId,
      typicalPriceINR: item.typicalPriceINR as [number, number] | null,
      aliases,
    });
  }
}
TRADE_LABELS.set('other', 'Repair work');

// Words that are grammatical/control tokens and must not fuzzy/phonetic-match trade items
const NON_ENTITY_STOPWORDS = new Set<string>();
for (const w of tradeGlossary.fillers) NON_ENTITY_STOPWORDS.add(normalizeHindiScript(w));
for (const w of tradeGlossary.vocatives) NON_ENTITY_STOPWORDS.add(normalizeHindiScript(w));
for (const w of tradeGlossary.currencyMarkers) NON_ENTITY_STOPWORDS.add(normalizeHindiScript(w));
for (const w of tradeGlossary.dateWords) NON_ENTITY_STOPWORDS.add(normalizeHindiScript(w));
for (const w of Object.keys(tradeGlossary.relativeDays)) NON_ENTITY_STOPWORDS.add(normalizeHindiScript(w));
for (const arr of Object.values(tradeGlossary.durationUnits)) {
  for (const w of arr) NON_ENTITY_STOPWORDS.add(normalizeHindiScript(w));
}
for (const arr of Object.values(tradeGlossary.weekdays)) {
  for (const w of arr) NON_ENTITY_STOPWORDS.add(normalizeHindiScript(w));
}
for (const w of tradeGlossary.verbs.partReplaced) NON_ENTITY_STOPWORDS.add(normalizeHindiScript(w));
for (const w of tradeGlossary.verbs.laborDone) {
  const norm = normalizeHindiScript(w);
  if (norm !== 'safai') NON_ENTITY_STOPWORDS.add(norm);
}
for (const arr of Object.values(tradeGlossary.paymentPhrases)) {
  for (const w of arr) NON_ENTITY_STOPWORDS.add(normalizeHindiScript(w));
}
for (const arr of Object.values(tradeGlossary.warrantyPhrases)) {
  for (const w of arr) NON_ENTITY_STOPWORDS.add(normalizeHindiScript(w));
}
for (const [k, v] of Object.entries(tradeGlossary.intents)) {
  if (k.startsWith('_') || k.endsWith('_UNVERIFIED') || !Array.isArray(v)) continue;
  for (const w of v) NON_ENTITY_STOPWORDS.add(normalizeHindiScript(w));
}
for (const w of [
  'ji',
  'jee',
  'sahab',
  'saheb',
  'garu',
  'flat',
  'block',
  'floor',
  'manzil',
  'sector',
  'room',
  'shop',
  'gali',
  'nagar',
  'andheri',
  'teesri',
  'dusri',
  'pehli',
  'ko',
  'ka',
  'ki',
  'ke',
  'se',
  'me',
  'mein',
  'pe',
  'par',
  'aur',
  'ya',
  'hai',
  'hain',
  'tha',
  'hua',
  'theek',
  'thik',
  'badla',
  'badli',
  'dala',
  'daala',
  'laga',
  'lagaya',
  'kiya',
  'karna',
  'lena',
  'dena',
  'mila',
  'diya',
  'split',
  'ac',
  'hero',
  'jod',
  'sahi',
  'kaunsa',
  'kitna',
  'likhu',
  'naam',
  'customer',
  'number',
  'phone',
  'mobile',
  'liya',
  'received',
  'payment',
  'paisa',
  'paise',
  'मिला',
  'दिया',
  'लिया',
]) {
  NON_ENTITY_STOPWORDS.add(w);
}

const NAME_HONORIFICS = new Set<string>([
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

function normalizePhraseBasic(text: string): string {
  return normalizeHindiScript(text)
    .replace(/[-_]+/g, ' ')
    .replace(/[.,;:!?()[\]{}"'`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizePhraseCompact(text: string): string {
  return normalizePhraseBasic(text).replace(/\s+/g, '');
}

export function phoneticKey(word: string): string {
  const norm = normalizePhraseCompact(word);
  if (!norm || /[^\x00-\x7F]/.test(norm)) {
    return norm;
  }
  return norm
    .replace(/ph/g, 'f')
    .replace(/w/g, 'v')
    .replace(/q/g, 'k')
    .replace(/c(?=[aoukrl]|$)/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/z/g, 'j')
    .replace(/(.)\1+/g, '$1')
    .replace(/(?!^)[aeiouy]/g, '');
}

export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  const lenA = a.length;
  const lenB = b.length;
  if (lenA === 0 || lenB === 0) return 0;

  const matchDistance = Math.max(0, Math.floor(Math.max(lenA, lenB) / 2) - 1);
  const aMatched = new Array<boolean>(lenA).fill(false);
  const bMatched = new Array<boolean>(lenB).fill(false);

  let matches = 0;
  for (let i = 0; i < lenA; i++) {
    const start = Math.max(0, i - matchDistance);
    const end = Math.min(i + matchDistance + 1, lenB);
    for (let j = start; j < end; j++) {
      if (bMatched[j]) continue;
      if (a[i] !== b[j]) continue;
      aMatched[i] = true;
      bMatched[j] = true;
      matches++;
      break;
    }
  }

  if (matches === 0) return 0;

  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < lenA; i++) {
    if (!aMatched[i]) continue;
    while (!bMatched[k]) k++;
    if (a[i] !== b[k]) transpositions++;
    k++;
  }

  const jaro =
    (matches / lenA + matches / lenB + (matches - transpositions / 2) / matches) / 3;

  let prefix = 0;
  const maxPrefix = Math.min(4, lenA, lenB);
  for (let i = 0; i < maxPrefix; i++) {
    if (a[i] === b[i]) prefix++;
    else break;
  }

  return jaro + prefix * 0.1 * (1 - jaro);
}

interface IndexedAlias {
  item: GlossaryItemDef;
  aliasBasic: string;
  aliasCompact: string;
  aliasPhonetic: string;
  wordCount: number;
}

const INDEXED_ALIASES: IndexedAlias[] = [];
for (const item of ALL_ITEMS) {
  const seen = new Set<string>();
  const allStrings = [item.canonical.toLowerCase(), ...item.aliases];
  for (const rawAlias of allStrings) {
    const aliasBasic = normalizePhraseBasic(rawAlias);
    if (!aliasBasic || seen.has(aliasBasic)) continue;
    seen.add(aliasBasic);
    const aliasCompact = aliasBasic.replace(/\s+/g, '');
    INDEXED_ALIASES.push({
      item,
      aliasBasic,
      aliasCompact,
      aliasPhonetic: phoneticKey(aliasCompact),
      wordCount: aliasBasic.split(' ').length,
    });
  }
}

function getScopeRank(itemTrade: GlossaryTradeId, activeTrade: Trade): number {
  if (itemTrade === activeTrade) return 0;
  if (itemTrade === 'generic') return 1;
  return 2;
}

export function matchGlossaryPhrase(
  phrase: string,
  activeTrade: Trade = 'other',
  options?: { allowFuzzy?: boolean; preferActiveTrade?: boolean },
): { best: EntityCandidate; alternatives: EntityCandidate[] } | null {
  const basic = normalizePhraseBasic(phrase);
  if (!basic) return null;
  if (NON_ENTITY_STOPWORDS.has(basic)) return null;
  if (/^\d+$/.test(basic)) return null;

  const compact = basic.replace(/\s+/g, '');
  const allowFuzzy = options?.allowFuzzy ?? true;
  const preferActiveTrade = options?.preferActiveTrade ?? true;

  const candidatesByCanonical = new Map<string, EntityCandidate>();

  const recordCandidate = (
    item: GlossaryItemDef,
    score: number,
    matchType: EntityCandidate['matchType'],
  ) => {
    const key = `${item.trade}:${item.canonical}`;
    const existing = candidatesByCanonical.get(key);
    if (!existing || score > existing.score) {
      candidatesByCanonical.set(key, {
        canonical: item.canonical,
        kind: item.kind,
        trade: item.trade,
        score,
        matchType,
      });
    }
  };

  for (const entry of INDEXED_ALIASES) {
    if (entry.aliasBasic === basic) {
      recordCandidate(entry.item, 1.0, 'exact');
      continue;
    }
    if (entry.aliasCompact === compact && compact.length >= 3) {
      recordCandidate(entry.item, 0.96, 'normalized');
      continue;
    }
    if (allowFuzzy && compact.length >= 4 && entry.aliasCompact.length >= 4) {
      // Only fuzzy/phonetic-match within active trade or generic when trade is known
      const entryInScope =
        activeTrade === 'other' ||
        entry.item.trade === activeTrade ||
        entry.item.trade === 'generic';
      if (!entryInScope) continue;

      // Avoid matching across huge length differences
      if (Math.abs(compact.length - entry.aliasCompact.length) <= 3) {
        const jw = jaroWinkler(compact, entry.aliasCompact);
        if (jw >= 0.88) {
          recordCandidate(entry.item, jw, 'fuzzy');
          continue;
        }
      }
      if (
        compact.length >= 5 &&
        entry.aliasCompact.length >= 5 &&
        entry.aliasPhonetic.length >= 3 &&
        phoneticKey(compact) === entry.aliasPhonetic
      ) {
        recordCandidate(entry.item, 0.89, 'phonetic');
      }
    }
  }

  if (candidatesByCanonical.size === 0) return null;

  const allCandidates = [...candidatesByCanonical.values()];

  allCandidates.sort((a, b) => {
    // Prefer exact/normalized over fuzzy/phonetic
    const tierA = a.matchType === 'exact' || a.matchType === 'normalized' ? 0 : 1;
    const tierB = b.matchType === 'exact' || b.matchType === 'normalized' ? 0 : 1;
    if (tierA !== tierB) return tierA - tierB;

    if (preferActiveTrade) {
      const scopeA = getScopeRank(a.trade, activeTrade);
      const scopeB = getScopeRank(b.trade, activeTrade);
      // Active trade & generic stay ahead unless a cross-trade match is exact vs fuzzy
      if ((scopeA < 2) !== (scopeB < 2)) {
        return scopeA < 2 ? -1 : 1;
      }
      if (scopeA !== scopeB) return scopeA - scopeB;
    }

    if (Math.abs(b.score - a.score) > 0.001) {
      return b.score - a.score;
    }
    return a.canonical.localeCompare(b.canonical);
  });

  const best = allCandidates[0]!;
  const bestInScope = getScopeRank(best.trade, activeTrade) < 2;
  const tiedAlternatives = allCandidates.filter((c) => {
    if (c.canonical === best.canonical && c.trade === best.trade) return false;
    const cInScope = getScopeRank(c.trade, activeTrade) < 2;
    if (preferActiveTrade && bestInScope && !cInScope) return false;
    return Math.abs(c.score - best.score) <= 0.01;
  });

  return {
    best,
    alternatives: tiedAlternatives.length > 0 ? [best, ...tiedAlternatives] : [],
  };
}

interface WordSpan {
  raw: string;
  norm: string;
  start: number;
  end: number;
  breakBefore: boolean;
}

function tokenizeWordsForEntities(text: string): WordSpan[] {
  const spans: WordSpan[] = [];
  let i = 0;
  let hadBreak = false;

  while (i < text.length) {
    const ch = text[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const rest = text.slice(i);
    const match = rest.match(/^[\p{L}\p{M}\p{N}]+(?:[-'][\p{L}\p{M}\p{N}]+)*/u);
    if (match) {
      const raw = match[0];
      spans.push({
        raw,
        norm: normalizeHindiScript(raw),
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

  return spans;
}

export function findEntitiesInText(text: string, activeTrade: Trade = 'other'): Entity[] {
  const tokens = tokenizeWordsForEntities(text);
  const entities: Entity[] = [];
  let i = 0;

  while (i < tokens.length) {
    let matched: {
      spanLen: number;
      best: EntityCandidate;
      alternatives: EntityCandidate[];
    } | null = null;

    // Try 4-gram down to 1-gram
    for (let len = Math.min(4, tokens.length - i); len >= 1; len--) {
      // Multi-word candidate must not cross hard punctuation breaks
      let crossesBreak = false;
      for (let k = 1; k < len; k++) {
        if (tokens[i + k]!.breakBefore) {
          crossesBreak = true;
          break;
        }
      }
      if (crossesBreak) continue;

      const start = tokens[i]!.start;
      const end = tokens[i + len - 1]!.end;
      const slice = text.slice(start, end);

      const next1 = tokens[i + 1];
      const next2 = tokens[i + 2];
      const followedByHonorific =
        len === 1 &&
        ((next1 && !next1.breakBefore && NAME_HONORIFICS.has(next1.norm)) ||
          (next2 && !next1?.breakBefore && !next2.breakBefore && NAME_HONORIFICS.has(next2.norm)));

      // Multi-word phrases try exact/normalized first; unigrams allow fuzzy unless preceding an honorific
      const res = matchGlossaryPhrase(slice, activeTrade, {
        allowFuzzy: len === 1 && !followedByHonorific,
        preferActiveTrade: true,
      });

      if (res) {
        // Require multi-word matches to be exact/normalized (avoid fuzzy merging unrelated pairs)
        if (len > 1 && res.best.matchType !== 'exact' && res.best.matchType !== 'normalized') {
          continue;
        }
        matched = { spanLen: len, ...res };
        break;
      }
    }

    if (matched) {
      const start = tokens[i]!.start;
      const end = tokens[i + matched.spanLen - 1]!.end;
      entities.push({
        canonical: matched.best.canonical,
        kind: matched.best.kind,
        trade: matched.best.trade,
        heardAs: text.slice(start, end),
        start,
        end,
        score: matched.best.score,
        matchType: matched.best.matchType,
        ...(matched.alternatives.length > 1
          ? { alternatives: matched.alternatives }
          : {}),
      });
      i += matched.spanLen;
    } else {
      i++;
    }
  }

  return entities;
}

export function getGlossaryItem(
  canonicalName: string,
  activeTrade: Trade = 'other',
): GlossaryItemDef | null {
  const target = normalizePhraseBasic(canonicalName);
  const matches = ALL_ITEMS.filter((item) => normalizePhraseBasic(item.canonical) === target);
  if (matches.length === 0) return null;
  matches.sort((a, b) => getScopeRank(a.trade, activeTrade) - getScopeRank(b.trade, activeTrade));
  return matches[0] ?? null;
}

export function getTypicalPriceBand(
  canonicalName: string,
  activeTrade: Trade = 'other',
): [number, number] | null {
  const item = getGlossaryItem(canonicalName, activeTrade);
  return item ? item.typicalPriceINR : null;
}

export function getCanonicalNamesForTrade(activeTrade: Trade): string[] {
  const names = new Set<string>();
  for (const item of ALL_ITEMS) {
    if (item.trade === activeTrade || item.trade === 'generic') {
      names.add(item.canonical);
    }
  }
  return [...names];
}

export function getTradeLabel(trade: GlossaryTradeId): string {
  return TRADE_LABELS.get(trade) ?? 'Repair work';
}

export function getAllGlossaryItems(): readonly GlossaryItemDef[] {
  return ALL_ITEMS;
}
