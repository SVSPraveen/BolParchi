# Decisions & M0 Spike Record

This log records all Milestone M0 toolchain/compatibility findings, approved specification alignments, and the capability table for the real Android phone spike (`/spike`).

---

## 1. M0 Toolchain & Compatibility Findings (2026-11-30)

Environment tested: **Windows (`win32-x64`)**, **Node `v26.7.0`**, **npm `11.19.0`**, **Git `2.55.0`**.

| Package / Layer | Chosen Version | Finding & Rationale |
|---|---|---|
| Next.js + React | `next@16.4.6`, `react@19.3.1`, `react-dom@19.3.1` | Compiles cleanly with Turbopack (`npm run build`), including Google Fonts (`Mukta`, `Kalam`) and App Router static prerendering for `/` and `/spike`. |
| TypeScript | `typescript@5.9.3` | Pinned `< 6.1.0` instead of `7.0.2` (`latest`) because `eslint-config-next@16.4.6` depends on `typescript-eslint@^8.56.0`, whose peer dependency is `>=4.8.4 <6.1.0`. Strict mode (`strict: true`, `noUncheckedIndexedAccess: true`) passes `tsc --noEmit`. |
| ESLint | `eslint@9.39.5`, `eslint-config-next@16.4.6` | Pinned to ESLint v9 instead of v10 because `eslint-plugin-react@7.37.0` (bundled by `eslint-config-next`) specifies `eslint: ^9.7` max. Flat config (`eslint.config.mjs`) passes with zero warnings/errors. |
| Tailwind CSS | `tailwindcss@4.3.5`, `@tailwindcss/postcss@4.3.5` | Works cleanly with Next.js 16 Turbopack; `@tailwindcss/oxide` native binary loads normally and design tokens from `docs/05_UI_DESIGN_SYSTEM.md` live in `app/globals.css`. |
| Zod + LangGraph | `zod@4.6.7`, `@langchain/langgraph@1.7.5`, `@langchain/core@1.5.1` | `@langchain/core@1.5.1` depends directly on `zod@^4.6.6`, and `@langchain/langgraph@1.7.5` accepts `zod@^4.2.0`. Verified in Vitest (`tests/m0-smoke.test.ts`): `z.toJSONSchema()` and a compiled `StateGraph` using a Zod v4 schema both execute cleanly on Node `v26.7.0`. |
| Dexie | `dexie@4.4.7` | Imports cleanly under Node/Vitest and Next.js client bundles (IndexedDB usage starts in M6). |
| Vitest + Rollup WASM | `vitest@4.1.12`, `vite@7.3.8`, `rollup` overridden to `npm:@rollup/wasm-node@^4.69.0` | **Critical Windows finding:** This workstation enforces Windows Application Control (Smart App Control), which blocks unsigned native `.node` addons in `node_modules` (`@rolldown/binding-win32-x64-msvc` in `vitest@5` and `@rollup/rollup-win32-x64-msvc` in `rollup@4`) with `ERR_DLOPEN_FAILED`. Meanwhile `esbuild.exe` (`0.28.2`) and `@next/swc` / `@tailwindcss/oxide` are allowed. Pinning `vitest@^4.1.12` + `vite@^7.3.8` and overriding `rollup` to official cross-platform `@rollup/wasm-node@^4.69.0` eliminates native `.node` loading errors locally while remaining compatible with Linux/macOS/Vercel CI. |

### Vercel CLI Status (M0)
- Checked local environment read-only: global `vercel` CLI is **not installed** and no local Vercel auth token (`auth.json`) exists under `%APPDATA%\com.vercel.cli` or `%LOCALAPPDATA%\com.vercel.cli`.
- Interactive login was **not** attempted. To get the HTTPS URL for the Android spike, run `npx vercel login` and `npx vercel --prod` (or connect this Git repo in the Vercel dashboard), then open `https://<your-deployment>.vercel.app/spike` on the demo Android phone.

---

## 2. Approved Spec Alignments (M0 Baseline)

The following refinements were agreed and applied across `docs/02_VOICE_UX_SPEC.md`, `docs/03_ARCHITECTURE.md`, and `docs/04_PIPELINE_SPEC.md` before M1 implementation:

1. **Default LLM Provider:** `LLM_PROVIDER=gemini` with primary `LLM_MODEL=gemini-3.5-flash-lite` (`thinkingConfig: { thinkingLevel: 'MINIMAL' }`, `responseJsonSchema: z.toJSONSchema(...)`) and fallback `gemini-3.1-flash-lite` (`MINIMAL`) on `429`/`503`/timeout within the 3.5 s Clerk budget before falling back to `stage2-rules`, keeping `lib/llm` pluggable for Anthropic and OpenAI. (Retired/404 `gemini-2.5-*` and `gemini-2.0-flash` are not used; `gemini-3.5-flash-lite` with `thinkingLevel: 'HIGH'` is used for LLM-as-a-judge in live evals.)
2. **Plausibility & Magnitude-Slip Thresholds:**
   - `possible_magnitude_slip` (blocking, S05): `(amount >= 2 * max || amount <= min / 2)` AND (`(amount % 10 === 0 && inBand(amount / 10)) || inBand(amount * 10)`).
   - `out_of_typical_range` (blocking): not a magnitude slip AND `(amount > 3 * max || amount < min / 3)`.
   - `out_of_typical_range` (soft/amber): not a magnitude slip AND outside `[min, max]` within `[min / 3, 3 * max]`.
3. **Preventing Re-Flagging Loops (`G05`):** Added `confirmedAmount?: number` on `LineItem`. When the worker confirms a flagged amount (e.g. `"4500 hi hai"`), `confirmedAmount` is set to that amount so subsequent single-field fixes do not re-trigger the same plausibility question unless the item's amount is changed again.
4. **`S05` Entered-First Phrasing:** `"{item} {entered} rupaye? Ya {suggested}?"` (Devanagari TTS: `"{item} {entered} रुपये? या {suggested}?"`) so both 10x-high (`4,500` vs `450`) and 10x-low (`45` vs `450`) slips read clearly.
5. **`G04` `"total sahi hai"` Below Sum:** When `statedTotal < computedTotal`, append a `Discount` item (`kind: 'discount'`, positive amount `computedTotal - statedTotal`) instead of a negative `Other` line; when `statedTotal > computedTotal`, append an `Other` item (`statedTotal - computedTotal`).
6. **`S08` & WhatsApp Null / Singular Branches:**
   - `S08`: `"Bhej diya."` when `pending === null` or `pending.amount === 0`; omit due date wording when `pending.amount > 0 && dueDate === null` (`"Bhej diya. {pending} pending save kar liya."`).
   - WhatsApp slip: `[place, vehicle].filter(Boolean)` subtitle (`vehicle` fallback when `place` is null); omit payment line when `pending === null`; `"Poora mila ₹{total}"` when `pending.amount === 0`; omit due date parentheses when `dueDate === null`; singular `"1 mahina"` vs `"{m} mahine"`.
7. **Aligned Data Model & State Machine:** `Flag` includes `'duplicate_amount'`; `Slip.total` and `Slip.paid` and `pending.amount` are nullable; `pending.derived`, `paidNow`, `notes`, `Slip.flags`, and `ExtractedSlip.missingFields` are explicit; `lib/voice/session-machine.ts` uses a typed reducer (no XState dependency).

---

## 3. Real-Phone Capability Spike (`/spike`)

Open `https://<your-deployment>.vercel.app/spike` on the demo Android phone in Chrome, run all 6 sections, tap **"Diagnostic Report Copy Karo"**, and fill in the observed results below before starting M4/M5 device tuning.

| # | Capability | Works? (Yes / No) | Notes (Observed on Android Phone) | Decision |
|---|---|---|---|---|
| 1 | `SpeechRecognition` (`hi-IN` and `en-IN` with G01 Hinglish sentence) | _Pending real phone_ | Test `hi-IN` vs `en-IN` accuracy, confidence scores, and ms latency after `speechend`. | _Pending: confirm `hi-IN` primary + `< 0.5` confidence fallback to `en-IN` vs Flow Speech Box default._ |
| 2 | `speechSynthesis.getVoices()` & S01 (`Devanagari` vs `Roman`) | _Pending real phone_ | Record whether local/network `hi-IN` and `en-IN` voices exist, S01 duration (`< 5 s`), and digit pronunciation (`2,150`). | _Pending: choose `hi-IN` Devanagari vs `en-IN` Roman, and whether `ttsNumberWords` is needed by default._ |
| 3 | Simultaneous `MediaRecorder` + `SpeechRecognition` | _Pending real phone_ | Verify whether starting `getUserMedia` + `MediaRecorder` alongside `SpeechRecognition` succeeds or throws `audio-capture`/`aborted`. | _Pending: if conflict occurs, record audio only offline or when Web Speech fails._ |
| 4 | Wispr Flow `<textarea>` `InputEvent` probe & 900 ms settle | _Pending real phone_ | Record `inputType`, `data`, chunking, and timing when dictating via Wispr Flow bubble on Android. | _Pending: tune `stt-flowfield` settle window (`900 ms`) and bulk-insert detection._ |
| 5 | Service worker (`/sw.js`) & PWA install prompt (`beforeinstallprompt`) | _Pending real phone_ | Confirm HTTPS registration, active state, cache population, and standalone installability. | _Pending: confirm app-shell cache list and install banner trigger._ |
| 6 | `navigator.vibrate` & Screen Wake Lock (`wakeLock`) | _Pending real phone_ | Confirm haptic pulses (`20 ms`, `40 ms`, `[40,60,40]`) and screen `wakeLock.request('screen')` while listening. | _Pending: keep guarded fallbacks if OEM battery saver blocks either API._ |

### Local / Desktop Automated Smoke Status (M0)
- `npm run verify` (`typecheck` + `eslint` + `vitest run`): **Passed** (11/11 smoke & golden integrity tests).
- `npm run test:golden`: **Passed** (4/4 dataset integrity tests).
- `npm run build` (`next build`): **Passed** (`/` and `/spike` statically prerendered).
- Desktop headless Chrome (`360x800`) audit + probe smoke: **Passed** (`/` and `/spike` zero console/page errors, zero `< 14 px` text, zero `< 56 px` touch targets, Probe 3 conflict cleanup & mic release, Probe 4 `InputEvent` + `compositionend` 900 ms settle, Probe 5 SW activation + offline reload).

---

## 4. M2 LLM Model Selection & Structured Output Probe (2026-11-30)

- Live probe against `https://generativelanguage.googleapis.com/v1beta` with `x-goog-api-key`:
  - `gemini-2.5-*` returns `404` (retired/unavailable for new calls on this key); `gemini-3-flash-preview` is capped at 20 RPD free-tier.
  - `gemini-3.5-flash-lite` and `gemini-3.1-flash-lite` both support `generateContent` with `responseMimeType: 'application/json'`, `responseJsonSchema: z.toJSONSchema(...)`, and `thinkingConfig: { thinkingLevel: 'MINIMAL' | 'HIGH' }` (~1.0–1.5 s latency). Passing `thinkingBudget: 0` on `gemini-3.5-flash-lite` or `responseSchema` with `$schema` fails with `400`, so `lib/llm/gemini.ts` uses `responseJsonSchema` + `thinkingConfig.thinkingLevel`.
  - Gemini thinking-mode responses can include `{ thought: true }` parts alongside the JSON answer; `lib/llm/gemini.ts` filters out `part.thought` parts before JSON parsing.
  - `lib/llm/openai.ts` transforms optional fields (`required` = all keys + nullable coercion + stripping `$schema`/range keywords for `strict: true`) and restores `undefined` for coerced non-nullable optionals before Zod validation.
  - `npm run test:live` is gated behind `RUN_LIVE_TESTS=1` (skipped cleanly in `npm run verify` and when no API key is configured) with ~400 ms pacing between live calls.
