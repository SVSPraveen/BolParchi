# 03. Architecture

## 1. Design idea in one paragraph
Use the LLM for *understanding* and deterministic code for *money, dates and safety*. Three of the four stages are plain TypeScript with no model call, so they are fast, testable and run offline in the browser. Only the Clerk calls an LLM, once, with a strict JSON schema and a rule-based fallback. The whole pipeline is wrapped in LangGraph.js as a parent graph with four subgraphs so the "four focused specialists" story is real and visible in a trace drawer.

## 2. Stack
| Layer | Choice | Notes |
|---|---|---|
| App | Next.js App Router, TypeScript strict, Tailwind | PWA: web manifest + service worker (use `serwist` or a small hand-written `sw.js`) |
| Orchestration | `@langchain/langgraph` (JS) | Parent graph + 4 subgraphs. Fallback: plain `runPipeline()` with identical stage functions |
| Validation | Zod | One schema per stage boundary |
| Storage | Dexie (IndexedDB) | `jobs`, `audio`, `outbox`, `reminders`, `events`, `settings` |
| LLM | Adapter in `lib/llm` | `LLM_PROVIDER=gemini | anthropic | openai` (default `gemini`: `gemini-3.5-flash-lite` `MINIMAL` primary, `gemini-3.1-flash-lite` fallback within 3.5 s). Pick a fast, cheap model; latency matters more than IQ here |
| Speech in | Wispr Flow dictation, Web Speech API, MediaRecorder | See section 5 |
| Speech out | `speechSynthesis` (hi-IN voice) | Voice availability varies; check in M0 |
| Tests | Vitest (unit + golden), optional Playwright | `npm run test:golden` runs `data/golden_cases.json` |
| Hosting | Vercel | HTTPS needed for mic and PWA install |

## 3. Folder layout
```
bolparchi/
  AGENTS.md
  app/
    layout.tsx  page.tsx                    # home
    spike/page.tsx                          # M0 real-phone hardware/browser capability spike
    slip/[id]/page.tsx                      # locked slip view
    settings/page.tsx
    impact/page.tsx                         # pilot metrics from local events
    api/process/route.ts                    # transcript -> PipelineResult
    api/patch/route.ts                      # slip + utterance -> Patch (fallback intent parser)
    api/transcribe/route.ts                 # stretch: audio blob -> text
  components/                               # MicButton, SpeechBox, Waveform, ReceiptCard, AmberRow,
                                            # StageRail, SlipList, TraceDrawer, DemoChips
  lib/
    core/                                   # PURE, isomorphic (runs in browser and server)
      glossary.ts  numbers.ts  dates.ts
      stage1-clean.ts
      stage2-extract.ts  stage2-rules.ts    # LLM call + rule-based fallback
      stage3-verify.ts
      stage4-build.ts
      intents.ts  patch.ts
      pipeline.ts                           # LangGraph parent + subgraphs, plus runPipeline()
      types.ts  schemas.ts
    llm/  index.ts gemini.ts anthropic.ts openai.ts
    voice/ session-machine.ts stt-webspeech.ts stt-flowfield.ts stt-recorded.ts tts.ts mic-level.ts
    db/    schema.ts outbox.ts sync.ts
    metrics/ events.ts
    i18n/  strings.ts
  data/  trade_glossary.json  golden_cases.json
  tests/ numbers.test.ts dates.test.ts stage1.test.ts stage3.test.ts intents.test.ts golden.test.ts
  public/ manifest.webmanifest  sw.js  icons/
  docs/
```

## 4. The pipeline as a graph

```
 transcript ─▶ [ 1 CLEANER ] ─▶ [ 2 CLERK ] ─▶ [ 3 VERIFIER ] ─▶ [ 4 BUILDER ] ─▶ PipelineResult
                  │ needsRepeat        │ (LLM, 3.5 s)    │ question
                  ▼                    ▼                  ▼
               END: S02            fallback rules      END: ask
```

Each box is a **compiled subgraph** with its own small internal steps:

| Stage | Subgraph nodes | Model? | Typical time |
|---|---|---|---|
| 1 Street-Noise and Dialect Cleaner | `normalize` → `fillers` → `numbers` → `entities` → `qualityGate` | no | under 20 ms |
| 2 Clerk | `llmExtract` → `zodValidate` (retry once) → `provenance` → `resolveDates` ; on failure `ruleExtract` | **yes** | 0.8 to 1.8 s |
| 3 Math Verifier | `sum` → `plausibility` → `conflicts` → `pickOneQuestion` | no | under 10 ms |
| 4 Voice-Check and Slip Builder | `receiptCard` → `spokenCheck` → `whatsapp` → `reminder` | no | under 10 ms |

**Second graph: the voice-action loop.** `intent` → conditional edges: `confirm` → `lock` → `sendWhatsApp` → `saveReminder`; `fix` → `patch` → Stage 3 → Stage 4 → speak S07; `cancel`; `repeat`.

**Latency budget** (end of speech to first spoken word): STT final 0.3 s + Stage 1 0.02 s + Clerk 1.5 s + Stages 3 and 4 0.02 s + TTS start 0.4 s = about 2.3 s typical, 4 s ceiling. Warm the LLM (a tiny ping) when the app opens. Do not stream.

**Trace:** every node appends `{stage, node, ms, inputSummary, outputSummary}` to `state.trace`. The TraceDrawer shows it (`?debug=1` or long-press the logo). This is the demo's "four specialists" moment.

## 5. Voice I/O adapters
```ts
interface SttAdapter {
  id: 'flowfield' | 'webspeech' | 'recorded' | 'demo';
  start(opts: { lang: 'hi-IN' | 'en-IN' }): void;
  stop(): void;
  onInterim(cb: (text: string) => void): void;
  onFinal(cb: (r: { text: string; confidence?: number; audioBlobId?: string }) => void): void;
  onError(cb: (e: { code: string; message: string }) => void): void;
}
```
- **flowfield:** wraps a visible `<textarea>`. Focus it on mic press. Trigger processing 900 ms after the last `input` event if length is at least 10. Wispr Flow inserts text all at once, so this behaves like a final result.
- **webspeech:** `webkitSpeechRecognition`, `continuous=false`, `interimResults=true`, `lang='hi-IN'` first; if confidence is under 0.5 or result is empty, retry `en-IN`. Chrome on Android is the target. Do not promise Safari.
- **recorded:** `MediaRecorder` to a Blob in IndexedDB (`audio` table). Used offline, and as the fallback if recognition fails. Transcription later via `/api/transcribe` (stretch: Gemini audio input or an Indic-language ASR service).
- **demo:** returns a canned transcript from `golden_cases.json` instantly.

TTS (`tts.ts`): pick a `hi-IN` voice (fallback `en-IN`, then default). Expose `speak(id, text)`, `cancel()`, and `onend`. Queue nothing: a new `speak` cancels the old one.

## 6. Data model
Money is integer rupees. Dates are ISO strings in IST (`Asia/Kolkata`). Inject the clock (`now`) into every function that needs the date so tests are deterministic.

```ts
type Trade = 'ac' | 'electrician' | 'plumber' | 'carpenter' | 'bike' | 'other';
type ItemKind = 'part' | 'labor' | 'consumable' | 'discount' | 'other';
type Flag =
  | 'missing_price' | 'amount_not_in_transcript' | 'out_of_typical_range'
  | 'possible_magnitude_slip' | 'total_conflict' | 'pending_gt_total'
  | 'low_confidence' | 'duplicate_amount';

interface LineItem {
  id: string; kind: ItemKind;
  name: string;            // canonical English, e.g. "Capacitor"
  heardAs?: string;        // raw spoken form, e.g. "kapasiter"
  sourceText?: string;     // exact words from transcript
  qty: number;             // default 1
  amount: number | null;   // rupees, null = unknown (blocking)
  confirmedAmount?: number; // set when worker confirms a flagged amount (prevents re-flagging loops)
  flags: Flag[];
}

interface Slip {
  id: string; slipNo?: string;              // BP-20261130-001, assigned at lock
  status: 'draft' | 'needs_input' | 'confirmed' | 'sent';
  createdAt: string; updatedAt: string; lockedAt?: string;
  trade: Trade;
  customer: { name: string | null; phone: string | null };
  place: string | null;                     // "Flat 402"
  vehicle: string | null;                   // bike mechanics
  items: LineItem[];
  statedTotal: number | null; total: number | null; totalDerived: boolean;
  paid: number | null;
  paidNow?: number | null;
  pending: { amount: number | null; dueDate: string | null; dueText?: string; derived?: boolean } | null;
  warranty: { months: number | null; days: number | null; endDate: string | null; scope: string | null } | null;
  notes?: string | null;
  flags: Flag[];
  transcript: { raw: string; clean: string; provider: string; lang?: string; quality: number };
  audioId?: string;
  sync: 'local_only' | 'queued' | 'synced';
  whatsappLink?: string;
}

type ExtractedSlip = Partial<Slip> & {
  missingFields: string[];
  paidNow?: number | null;
  notes?: string | null;
};

interface PipelineState {
  now: string; tz: 'Asia/Kolkata';
  input: { transcript: string; provider: string; confidence?: number };
  cleaned?: { text: string; numberSpans: NumberSpan[]; entities: Entity[]; quality: number; needsRepeat: boolean };
  extracted?: ExtractedSlip;
  verified?: { slip: Slip; question?: Question; flags: Flag[] };
  built?: { card: ReceiptCardVM; spoken: { display: string; tts: string }; whatsappText: string; whatsappLink: string; reminder?: Reminder };
  trace: TraceEntry[];
}
```

## 7. Offline-first and sync
1. On mic start: begin `MediaRecorder` if allowed (see conflict risk in doc 02).
2. On transcript (or on stop if offline): write a `jobs` row `{status:'draft', transcript?, audioId, sync:'local_only'}` **before** any network call.
3. Process online → update the row. Process offline → keep `draft`, push `{jobId, op:'process'}` to `outbox`, speak S09.
4. On `online` event and app foreground: drain `outbox` in order; show a toast "Slip ready: Sharma ji" and a badge.
5. Sending to WhatsApp is always a user-visible action (`wa.me` link), so it never needs a server queue.
6. Reminders live in `reminders`. On app open and on `visibilitychange`, show due and overdue banners (S14). Notifications API only when the page is open; do not promise background push in the prototype.

## 8. LLM adapter
```ts
generateJSON<T>(opts: {
  system: string; user: string;
  schema: ZodType<T>; jsonSchema: object;   // zod-to-json-schema
  timeoutMs: number;                        // 3500
  temperature: 0;
}): Promise<{ ok: true; data: T; ms: number } | { ok: false; reason: 'timeout' | 'invalid' | 'error' }>
```
Use each provider's native structured output (Gemini `responseJsonSchema`, Anthropic tool use, OpenAI `json_schema`). Env: `LLM_PROVIDER`, `LLM_MODEL`, provider API key. Never send API keys to the browser. Never log transcripts on the server (redact in logs).

## 9. Security and privacy
- Stateless API routes: no database, no transcript logging. Customer names and phones stay on the device.
- Basic rate limit on `/api/*` (per IP) so a public demo link cannot drain the API key.
- Tell the user in Settings: "Aapka data sirf is phone me hai." Be honest that transcript text is sent to a model provider for parsing.
- Customer names and phones are personal data. Keep a short consent line on first run and a "Sab delete karo" button in Settings.

## 10. Failure modes and fallbacks
| Failure | Behaviour |
|---|---|
| LLM timeout or invalid JSON | One retry, then `ruleExtract`; slip is marked `low_confidence`, so the spoken check reads more fields |
| Network offline | Save draft + audio, S09, process later |
| Web Speech not available | Flow Speech Box, then Demo chips |
| No hi-IN TTS voice | `en-IN` voice with Roman Hinglish text; show text prominently |
| Mic denied | Explain in one line with a "Settings kholo" hint; Speech Box still works |
| Everything fails at the demo | Demo chips + pre-recorded screen capture (see doc 08) |
