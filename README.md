# BolParchi — *Bol do. Parchi ready.*

Voice-first Hinglish job-billing, warranty-note, and payment-reminder PWA for Indian repair workers (AC technicians, electricians, plumbers, carpenters, bike mechanics). Built for the **Scaler x Wispr Flow "India Runs on Voice"** hackathon (Small Businesses track).

**Product in one line:** The worker speaks a 15-second Hinglish recap. The app speaks back a 4-second check. The worker says *"Haan bhejo"*. An itemised WhatsApp slip, a warranty note, and a payment reminder are created.

---

## Quick Start

### 1. Install dependencies
```bash
npm install
```

### 2. Configure environment variables (local only — never commit `.env*`)
Create `.env.local` in the project root:
```env
LLM_PROVIDER=gemini
LLM_MODEL=gemini-3.5-flash-lite
LLM_FALLBACK_MODEL=gemini-3.1-flash-lite
GEMINI_API_KEY=your_gemini_api_key_here
```
> **Security note:** Secrets stay server-side in environment variables. Transcripts and customer PII (names/phones) are never logged on the server, and all job records remain on the user's device in IndexedDB.

### 3. Run & Verify
```bash
npm run dev          # Start local Next.js dev server
npm run verify       # TypeScript strict check + ESLint + Vitest suite
npm run test:golden  # Deterministic golden suite (19 cases, no LLM needed)
npm run test:live    # Opt-in live Gemini Clerk + LLM-as-a-Judge + latency check (requires RUN_LIVE_TESTS=1 or script env + API key)
npm run build        # Production build (Next.js App Router)
npm run start        # Serve production build locally
```

### 4. One-Command Docker Start (Runs without any secret keys)
Without API keys configured, BolParchi starts cleanly using its deterministic rule-based extractor (`stage2-rules.ts`) and offline-first Demo chips / Web Speech / Wispr Flow Speech Box:
```bash
docker compose up --build
```
Then open `http://localhost:3000`. (Optionally pass `GEMINI_API_KEY` via `.env` or environment for live LLM Clerk mode.)

---

## Architecture: LangGraph 4-Subgraph Pipeline & Voice-Action Loop

**Core principle:** Use the LLM for *understanding* and deterministic TypeScript (`lib/core`) for *money, dates, math, and safety*.

```
transcript ─▶ [ 1 CLEANER ] ─▶ [ 2 CLERK ] ─▶ [ 3 VERIFIER ] ─▶ [ 4 BUILDER ] ─▶ PipelineResult
                  │ needsRepeat        │ (LLM, 3.5s)     │ question
                  ▼                    ▼                 ▼
               END: S02          stage2-rules         END: ask
             (no LLM call)      (low_confidence)    (1 question)
```

1. **Stage 1 — Street-Noise & Dialect Cleaner (`lib/core/stage1-clean.ts`)** *(deterministic, < 20 ms)*
   - Subgraph nodes: `normalize` → `fillers` → `numbers` → `entities` → `qualityGate`
   - Converts Devanagari digits (`०-९`), Hindi number words (*dedh sau*, *saade teen sau*, *barah sau*), and colloquial trade terms (*kapasiter* → `Capacitor`).
   - Exits early (`S02`: *"Shor zyada hai, ek baar phir bolo"*) when STT confidence or transcript quality is too low, without calling the LLM.
2. **Stage 2 — Clerk (`lib/core/stage2-extract.ts` + `stage2-rules.ts`)** *(only LLM stage, 3.5 s budget)*
   - Subgraph nodes: `llmExtract` → `zodValidate` (1 retry on invalid JSON) → `provenance` → `resolveDates`, with deterministic `ruleExtract` fallback (`low_confidence`).
   - Enforces numeric provenance (`amount_not_in_transcript` if any amount was hallucinated) and never asks the LLM to compute totals.
3. **Stage 3 — Math Verifier (`lib/core/stage3-verify.ts`)** *(deterministic, < 10 ms)*
   - Computes integer-rupee totals, `paid` / `pending`, warranty end dates (`Asia/Kolkata`, month-end clamped), and catches `missing_price`, `total_conflict`, `pending_gt_total`, and `possible_magnitude_slip` (`₹4,500` vs `₹450`).
   - Enforces the **one-question rule** (amber row + `?` badge + tap/voice chips).
4. **Stage 4 — Voice-Check & Slip Builder (`lib/core/stage4-build.ts`)** *(deterministic, < 10 ms)*
   - Subgraph nodes: `receiptCard` → `spokenCheck` → `whatsapp` → `reminder`.
   - Builds the bill-book `ReceiptCard`, composable Hinglish spoken check (`S01`, `≤ 5s`), `< 1000`-char `wa.me` WhatsApp slip, and due-date reminder.

**Second LangGraph — Voice-Action Loop (`lib/core/pipeline.ts`):**
`intent` (`fix` beats `confirm`/`cancel`) → `confirm` (`lock` → `sendWhatsApp` → `saveReminder` → `S08`) | `fix` (`patch` single field → Stage 3 → Stage 4 → `S07`) | `cancel` (`S11`) | `repeat` (`S01`).

Both graphs fall back cleanly to identical plain TypeScript compositions (`runPipeline()` / `runVoiceAction()`). Inspect live traces via `?debug=1` or long-pressing the BolParchi logo.

---

## Wispr Flow Integration Design

Wispr Flow has **no public embed SDK or API**, and BolParchi never uses unofficial APIs or claims an integration that does not exist. Instead, BolParchi treats Wispr Flow as the **system-level dictation input layer**:

1. **Flow Speech Box (`components/SpeechBox.tsx` + `lib/voice/stt-flowfield.ts`)**:
   - An auto-focused `<textarea>` where the Wispr Flow Android/desktop bubble dictates directly.
   - Waits `900 ms` after the final `InputEvent` / `compositionend` (minimum 10 characters on initial capture, 1 character on replies), shows *"Bhej raha hoon... [Ruko]"* for `1 s`, and submits to the pipeline automatically.
2. **Trade Dictionary Pack (`lib/voice/wispr-dictionary.ts`)**:
   - In `/settings`, *"Trade dictionary for Wispr Flow"* copies trade-specific terms from `data/trade_glossary.json` so the worker can paste them into Wispr Flow's personal dictionary for accurate spelling of *capacitor*, *MCB*, *tappet*, *geyser element*, etc.
3. **Pluggable Input Adapters (`lib/voice/`)**:
   - `flowfield` (Wispr Flow Speech Box), `webspeech` (`SpeechRecognition` `hi-IN` → `en-IN` fallback), `recorded` (`MediaRecorder` to IndexedDB when offline), and `demo` (canned transcripts behind logo long-press).

---

## Offline-First & Safety Guarantees

- **Draft-before-network:** Raw audio blobs and transcripts are written to Dexie/IndexedDB (`jobs`, `audio`) before any `/api/process` network request.
- **FIFO Outbox Sync:** Offline captures speak `S09` (*"Net nahi hai. Save kar liya, net aate hi bhej dunga."*), queue to `outbox`, and drain automatically when `online` or app foreground resumes.
- **Graceful Fallbacks (`docs/03_ARCHITECTURE.md` §10):**
  - LLM timeout/invalid JSON → 1 retry → `ruleExtract` (`low_confidence`).
  - Web Speech unsupported → switches to Flow Speech Box + Demo chips.
  - No `hi-IN` TTS voice → `en-IN` voice with Roman Hinglish + prominent on-screen check text.
  - Mic denied → one-line error with *"Settings kholo"* link while Flow Speech Box remains active.

---

## Deploying to Vercel (HTTPS Required for Mic & PWA)

1. Push the repository to GitHub (verify `.env.local` is untracked and never committed).
2. Import the repository in the Vercel dashboard (or run `npx vercel --prod` from CLI after `npx vercel login`).
3. Set environment variables in Vercel Project Settings (**Production** & **Preview**):
   - `LLM_PROVIDER=gemini`
   - `LLM_MODEL=gemini-3.5-flash-lite`
   - `LLM_FALLBACK_MODEL=gemini-3.1-flash-lite`
   - `GEMINI_API_KEY=<your-key>`
4. Verify `https://<your-deployment>.vercel.app/api/process?warm=1` returns `{"ok":true,"warmed":true,...}`.

---

## Physical Android Phone `/spike` & Outdoor Noise Test (M8)

Before a live stage or field test on Chrome for Android:

1. **Capability Spike (`/spike`):**
   - Open `https://<your-deployment>.vercel.app/spike` on the demo Android phone in Chrome.
   - Run all 6 probes:
     1. `SpeechRecognition` (`hi-IN` and `en-IN`) with the hero sentence.
     2. `speechSynthesis.getVoices()` + `S01` Devanagari vs Roman playback (`< 5 s`).
     3. Simultaneous `MediaRecorder` + `SpeechRecognition` conflict check.
     4. Wispr Flow bubble dictation into the `<textarea>` probe (`900 ms` settle).
     5. Service Worker (`/sw.js`) registration + offline reload + PWA install prompt.
     6. `navigator.vibrate` haptics + Screen Wake Lock.
   - Tap **"Diagnostic Report Copy Karo"** and record the observed table in `docs/DECISIONS.md`.
2. **Noise & Real-Person Test:**
   - Play a traffic or mixer-grinder audio track on a laptop **1 meter** from the phone; run 10 hero attempts and record how many pass on the first try vs trigger `S02` (*"Shor zyada hai"*).
   - Test with 2–3 people who did not build the app, including at least one non-native Hindi speaker.
   - Record a clean screen-capture backup video of the 5-part demo flow (happy path G01, voice fix G11, noise catch G09, magnitude slip G05 `4500 → 450`, offline capture + reconnect sync + `/impact`).
