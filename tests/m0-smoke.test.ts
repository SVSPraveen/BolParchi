import { END, START, StateGraph } from '@langchain/langgraph';
import Dexie from 'dexie';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import tradeGlossary from '@/data/trade_glossary.json';
import { STRINGS } from '@/lib/i18n/strings';
import {
  getPwaInstallState,
  initPwaInstallListener,
  promptPwaInstall,
  resetPwaInstallStateForTests,
} from '@/lib/voice/pwa-install';

describe('M0 stack smoke checks', () => {
  it('supports Zod v4 schema validation and JSON schema generation', () => {
    const SlipMiniSchema = z.object({
      customerName: z.string().nullable(),
      total: z.number().int().nullable(),
    });
    const parsed = SlipMiniSchema.parse({ customerName: 'Sharma ji', total: 2150 });
    expect(parsed).toEqual({ customerName: 'Sharma ji', total: 2150 });

    const jsonSchema = z.toJSONSchema(SlipMiniSchema);
    expect(jsonSchema).toMatchObject({
      type: 'object',
      properties: {
        customerName: {},
        total: {},
      },
    });
  });

  it('compiles and runs a minimal @langchain/langgraph StateGraph with Zod v4 state', async () => {
    const GraphState = z.object({
      count: z.number().int(),
      trace: z.array(z.string()),
    });

    const graph = new StateGraph(GraphState)
      .addNode('stepOne', (state) => ({
        count: state.count + 1,
        trace: [...state.trace, 'stepOne'],
      }))
      .addEdge(START, 'stepOne')
      .addEdge('stepOne', END)
      .compile();

    const result = await graph.invoke({ count: 0, trace: [] });
    expect(result).toEqual({ count: 1, trace: ['stepOne'] });
  });

  it('imports Dexie cleanly', () => {
    expect(typeof Dexie).toBe('function');
  });

  it('exposes all required UI microcopy keys in lib/i18n/strings.ts', () => {
    expect(STRINGS.mic.hint).toBe('Dabake bolo');
    expect(STRINGS.mic.flow).toBe('Flow se likho');
    expect(STRINGS.listening.done).toBe('Ho gaya');
    expect(STRINGS.stage[1]).toBe('Safai');
    expect(STRINGS.stage[2]).toBe('Samajh');
    expect(STRINGS.stage[3]).toBe('Hisaab');
    expect(STRINGS.stage[4]).toBe('Parchi');
    expect(STRINGS.slip.send).toBe('WhatsApp bhejo');
    expect(STRINGS.slip.fix).toBe('Fix bolke');
    expect(STRINGS.slip.cancel).toBe('Ruko');
    expect(STRINGS.ask.chips.skip).toBe('Baad me');
    expect(STRINGS.offline.pill).toBe('Net nahi · save hai');
    expect(STRINGS.sent.toast).toBe('Bhej diya');
    expect(STRINGS.empty.home).toBe('Pehla parchi banane ke liye dabake bolo');
  });

  it('loads data/trade_glossary.json with all trade buckets', () => {
    const tradeIds = tradeGlossary.trades.map((t) => t.id);
    expect(tradeIds).toEqual([
      'generic',
      'ac',
      'electrician',
      'plumber',
      'carpenter',
      'bike',
    ]);
    expect(tradeGlossary.numberWords.hindi0to100.length).toBeGreaterThanOrEqual(100);
    expect(tradeGlossary.intents.confirm.length).toBeGreaterThan(0);
  });

  it('safely handles PWA install helpers in non-browser Node environment', async () => {
    resetPwaInstallStateForTests();
    initPwaInstallListener();
    expect(getPwaInstallState()).toEqual({
      installPromptAvailable: false,
      installed: false,
    });
    expect(await promptPwaInstall()).toBe('unavailable');
  });

  it('exposes /spike diagnostic strings without missing labels', () => {
    expect(STRINGS.spike.p1.confLabel).toBeTruthy();
    expect(STRINGS.spike.p2.voiceLocal).toBeTruthy();
    expect(STRINGS.spike.p3.mimeLabel).toBeTruthy();
    expect(STRINGS.spike.p4.inputGapLabel).toBeTruthy();
    expect(STRINGS.spike.p5.registeredNoWorker).toBeTruthy();
  });
});
