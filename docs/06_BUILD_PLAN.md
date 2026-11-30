# 06. Build Plan

Work in this order. Every milestone ends with `npm run verify` green and a short report (what works, what is untested, what is next). Time-boxes assume one person with an agent; halve them if two people split UI and core.

**Priority tags:** 🔴 demo-critical · 🟡 strong upgrade · ⚪ stretch.
**Rule of thumb:** a perfect 3-minute demo of the happy path, the fix, and the noise catch beats a half-working long list.

## Two tracks
- **Fast track (about 1 day):** M0, M1, M2 (rule-based only), M4 (Demo chips + Web Speech), M5 (Home, slip, ask), M6 (offline draft only), M8.
- **Full track (2 to 3 days):** everything through M7, then M8, then stretch.

---

## M0. Scaffold and real-phone spike 🔴 (1.5 h)
**Do**
- Scaffold Next.js + TS + Tailwind + Vitest + Dexie + Zod. Add scripts from `AGENTS.md`. Deploy to Vercel so you have an HTTPS URL; open it on the real Android phone.
- Spike page `/spike` that tests, on the phone: (1) `SpeechRecognition` `hi-IN` and `en-IN` with a Hinglish sentence; (2) `speechSynthesis.getVoices()` listing, and speaking S01 in Devanagari and Roman; (3) `MediaRecorder` and `SpeechRecognition` running at the same time; (4) the Wispr Flow bubble typing into a `<textarea>` and how the text arrives; (5) service worker and install prompt; (6) `navigator.vibrate` and wake lock.
- Create `docs/DECISIONS.md` and record every result plus the decision it implies.

**Accept**
- HTTPS URL works on the phone. `DECISIONS.md` has a table: capability, works yes/no, notes, decision (for example "TTS: hi-IN voice exists, use Devanagari text").
- If recognition + recorder conflict: decision recorded (record only when offline).

## M1. Core library, no UI, no LLM 🔴 (3 h)
**Do** (with unit tests first, using `data/golden_cases.json` and the glossary)
- `numbers.ts` (Hindi, hundreds idiom, fractions, English numbers, `formatINR`, `numberToHindiWords`), `dates.ts` (weekday, kal/parso, tareekh, `addMonths` clamp), `glossary.ts`.
- Stage 1, Stage 3, `intents.ts`, `patch.ts`, and Stage 4 builders (spoken strings, WhatsApp text and link).
- `stage2-rules.ts`: the rule-based extractor.

**Accept**
- `npm run test:golden` passes G01, G02, G10, G11, G12, G13, G14, G15, G16, G17, G18 with no model.
- Verifier tests: missing price, total conflict, pending greater than total, magnitude slip (G03 to G06) each produce exactly one question.
- Number tests cover every row in `numberTests` in the golden file.

## M2. LLM Clerk 🔴 (2 h)
**Do**
- `lib/llm` adapter for the provider you have a key for; `generateJSON` with zod and JSON schema; 3.5 s timeout; one retry; fall back to `stage2-rules`.
- Clerk prompt from doc 04; provenance check; `/api/patch` fallback parser.
- Mock-model tests (fixtures) and an opt-in live test: `npm run test:live` (skipped without a key).

**Accept**
- Golden suite passes with the mock model fixtures.
- Live test: at least 90% of field values correct on the non-stretch cases.
- A hallucinated amount (fixture) is flagged `amount_not_in_transcript`.
- Timeout path yields a usable `low_confidence` slip.

## M3. Pipeline graph and API 🔴 (1.5 h)
**Do** LangGraph parent graph with four subgraphs, conditional edges (noise exit, question exit), trace entries, `POST /api/process`. Keep `runPipeline()` available as the plain-composition fallback.
**Accept** Hero transcript returns a full `PipelineResult` in under 2.5 s (online); trace shows four stages with timings; `/api/process` has a per-IP rate limit and never logs transcripts.

## M4. Voice I/O and session machine 🔴 (3 h)
**Do** `stt-webspeech`, `stt-flowfield`, `stt-recorded`, Demo adapter, `tts.ts`, `mic-level.ts`, `session-machine.ts` per doc 02. Turn-taking rules, barge-in, 6 s reply window, noisy retry.
**Accept** (on the real phone)
- Hero sentence by voice produces the S01 check spoken back within 4 s of end of speech (p50 over 10 tries).
- Saying "Service 600 karo" updates only that line and repeats the check.
- "Nahi, service 600 karo" is treated as a fix, not a cancel.
- Flow Speech Box path works with real Wispr Flow dictation.
- Garbled input triggers S02 and returns to listening (max two retries).

## M5. UI 🔴 (4 h)
**Do** Home, Listening, StageRail, Slip (with writing-itself animation), Ask screen with chips, Sent, Slip detail, Settings. Follow doc 05 exactly, including tokens, fonts and strings file.
**Accept**
- The whole happy path works with one hand and no keyboard.
- Amber rows appear for G03 to G06, with one question each.
- Total readable at arm's length outdoors; no text under 14 px; contrast 7:1 for body text.
- `prefers-reduced-motion` respected.

## M6. Offline, PWA, reminders 🔴 (2.5 h)
**Do** Dexie tables, draft-before-network rule, outbox and sync on `online`, service worker app shell, install prompt, reminders table with Home banners (S14), "Yaad dilao" message.
**Accept**
- Airplane mode: speak (or tap a Demo chip) → draft and audio saved, S09 spoken, offline pill shown. Go online → slip is processed automatically and a "Slip ready" toast appears.
- Reload offline: app opens and shows saved slips.
- Reminder due today appears on open.

## M7. Metrics, Impact page, trace drawer 🟡 (1.5 h)
**Do** event logger (`capture_started`, `capture_ended`, `stage_done`, `noisy_retry`, `question_asked`, `check_spoken`, `check_result`, `fix_applied`, `keyboard_edit`, `slip_sent`, `offline_saved`, `synced`) in IndexedDB; `/impact` computing the three pilot metrics; TraceDrawer; seeded demo data (labelled).
**Accept** `/impact` shows real numbers from your own test sessions and a seeded dataset toggle; the three target lines are visible.

## M8. Hardening and rehearsal 🔴 (3 h)
**Do**
- Noise test: play traffic or a mixer-grinder video on a laptop 1 m from the phone; run 10 hero attempts; record how many pass first try and how many hit S02.
- Real-person test: 2 to 3 people who are not you, including at least one non-native Hindi speaker.
- Performance: p50 under 4 s, p95 under 6 s. Warm the model on app open.
- Error states for every failure in doc 03 section 10.
- Rehearse the demo in doc 08 five times, including the fallback plan.
- Screen-record a clean full run as a backup video.

**Accept** The demo script runs three times in a row without intervention. Backup video exists.

## M9. Stretch ⚪
Telugu and Tamil mixes (G07, G08; verify with native speakers), UPI link in reminder, `.ics` export, customer-side warranty page, phone-number capture with digit read-back, `/api/transcribe` for recorded audio.

---

## Risks to watch (check on each milestone)
| Risk | Early signal | Response |
|---|---|---|
| Recognition + recorder conflict on Android | M0 spike | Record only offline; otherwise recognition only |
| No Hindi TTS voice on the demo phone | M0 spike | Use `en-IN` with Roman text; or choose a phone that has hi-IN |
| LLM too slow | p50 over 2 s in M2 | Smaller model, shorter prompt, warm-up ping, fewer glossary terms |
| Hallucinated amounts | `amount_not_in_transcript` flags in live tests | Tighten prompt; the provenance check is the safety net |
| Venue noise defeats STT | rehearsal failure | Flow Speech Box close to the mouth, Demo chips, backup video |
| Scope creep | M5 slips past its box | Apply the cut line in `AGENTS.md` |

## Definition of done for the whole project
- Golden suite green; live-model accuracy at or above 90% on non-stretch cases.
- Happy path, fix, noise catch, magnitude catch, and offline sync all demoable in under 3 minutes.
- Deployed HTTPS URL, installable PWA, README with run instructions and the architecture picture.
- Submission text dictated through Wispr Flow, with evidence saved.
