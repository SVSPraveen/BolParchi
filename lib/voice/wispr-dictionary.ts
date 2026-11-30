import tradeGlossary from '@/data/trade_glossary.json';
import type { Trade } from '@/lib/core/types';

export function buildWisprFlowDictionaryText(preferredTrade?: Trade): string {
  const terms = new Set<string>();

  const trades = [...tradeGlossary.trades].sort((a, b) => {
    if (a.id === preferredTrade) return -1;
    if (b.id === preferredTrade) return 1;
    if (a.id === 'generic') return -1;
    if (b.id === 'generic') return 1;
    return 0;
  });

  for (const tradeBlock of trades) {
    for (const item of tradeBlock.items) {
      terms.add(item.canonical);
      for (const alias of item.aliases) {
        if (!/[^\x00-\x7F]/.test(alias) && alias.length >= 2) {
          terms.add(alias);
        }
      }
    }
  }

  const commonVoiceTerms = [
    'Haan bhejo',
    'Service 600 karo',
    'Poora paisa mil gaya',
    'Baaki lena hai',
    'mahine warranty',
    'tareekh',
    'parchi',
    'BolParchi',
  ];
  for (const term of commonVoiceTerms) {
    terms.add(term);
  }

  return [...terms].join('\n');
}
