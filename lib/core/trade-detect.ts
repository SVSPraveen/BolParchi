import tradeGlossary from '@/data/trade_glossary.json';
import { normalizeHindiScript } from '@/lib/core/numbers';
import type { Trade } from '@/lib/core/types';

export interface TradeDetectionResult {
  trade: Trade;
  switched: boolean;
  matchedAliases: string[];
}

const SPECIFIC_TRADES: Trade[] = ['ac', 'electrician', 'plumber', 'carpenter', 'bike'];

interface AliasEntry {
  trade: Trade;
  norm: string;
  wordCount: number;
}

const AMBIGUOUS_CROSS_TRADE_ALIASES = new Set<string>([
  'pipe',
  'board',
  'plug',
  'wire',
  'taar',
  'tar',
  'fan',
  'capacitor',
  'kapasiter',
  'filter',
  'battery',
  'fitting',
  'safai',
]);

const TRADE_ALIAS_ENTRIES: AliasEntry[] = [];
for (const block of tradeGlossary.trades) {
  const trade = block.id as Trade;
  if (!SPECIFIC_TRADES.includes(trade)) continue;
  for (const item of block.items) {
    for (const alias of item.aliases) {
      const norm = normalizeHindiScript(alias).trim();
      if (!norm || norm.length < 2 || AMBIGUOUS_CROSS_TRADE_ALIASES.has(norm)) continue;
      TRADE_ALIAS_ENTRIES.push({
        trade,
        norm,
        wordCount: norm.split(/\s+/).length,
      });
    }
  }
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Deterministically infers the repair trade when a multi-skilled worker speaks
 * unambiguous terms from another trade (only switching away from currentTrade
 * if currentTrade has 0 hits and another trade has stronger specific hits).
 */
export function detectTradeFromTranscript(
  transcript: string,
  currentTrade: Trade,
): TradeDetectionResult {
  const normalized = normalizeHindiScript(transcript);
  if (!normalized.trim()) {
    return { trade: currentTrade, switched: false, matchedAliases: [] };
  }

  const hitsByTrade = new Map<Trade, string[]>();
  for (const t of SPECIFIC_TRADES) {
    hitsByTrade.set(t, []);
  }

  for (const entry of TRADE_ALIAS_ENTRIES) {
    const escaped = escapeRegex(entry.norm);
    const re = new RegExp(`(?:^|[\\s,.;:!?])${escaped}(?=$|[\\s,.;:!?])`, 'i');
    if (re.test(normalized)) {
      hitsByTrade.get(entry.trade)!.push(entry.norm);
    }
  }

  const currentHits = hitsByTrade.get(currentTrade)?.length ?? 0;
  if (currentHits > 0) {
    return {
      trade: currentTrade,
      switched: false,
      matchedAliases: hitsByTrade.get(currentTrade) ?? [],
    };
  }

  let bestTrade: Trade = currentTrade;
  let bestMatches: string[] = [];
  let secondBestCount = 0;

  for (const t of SPECIFIC_TRADES) {
    if (t === currentTrade) continue;
    const matches = hitsByTrade.get(t) ?? [];
    if (matches.length > bestMatches.length) {
      secondBestCount = bestMatches.length;
      bestMatches = matches;
      bestTrade = t;
    } else if (matches.length > secondBestCount) {
      secondBestCount = matches.length;
    }
  }

  if (bestMatches.length > 0 && bestMatches.length > secondBestCount) {
    return {
      trade: bestTrade,
      switched: true,
      matchedAliases: bestMatches,
    };
  }

  return { trade: currentTrade, switched: false, matchedAliases: [] };
}

