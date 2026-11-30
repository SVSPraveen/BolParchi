# BolParchi: Agent Rules (always on)

You are building **BolParchi**, a voice-first job-billing and work-log web app (mobile-first PWA) for Indian repair workers: AC technicians, electricians, plumbers, carpenters, bike mechanics. It is for the Scaler x Wispr Flow "India Runs on Voice" hackathon (track: small businesses).

**Product in one line:** The worker speaks a 15-second Hinglish recap. The app speaks back a 4-second check. The worker says "Haan bhejo". An itemised WhatsApp slip, a warranty note and a payment reminder are created.

Tagline: *Bol do. Parchi ready.*

## Read order (open on demand, do not paste them all into context)
1. `docs/01_VISION_PRD.md`: what and why, scope, success metrics
2. `docs/02_VOICE_UX_SPEC.md`: state machine, every spoken line, fix-by-voice grammar
3. `docs/03_ARCHITECTURE.md`: stack, folders, data model, STT/TTS adapters, offline
4. `docs/04_PIPELINE_SPEC.md`: the four stages, prompts, rules (the heart of the product)
5. `docs/05_UI_DESIGN_SYSTEM.md`: screens, tokens, motion, microcopy
6. `docs/06_BUILD_PLAN.md`: milestones with acceptance tests. Work in this order.
7. `data/trade_glossary.json` and `data/golden_cases.json`: ground truth for tests

## Non-negotiables
1. **No LLM arithmetic, ever.** Money is integer rupees. Totals, pending, paid, warranty end dates and due dates come from deterministic code in `lib/core`.
2. **Never guess money.** A missing, conflicting or implausible amount gets an amber row and exactly ONE spoken question.
3. **Nothing is locked or sent before the spoken check is confirmed** (voice "Haan bhejo" or tapping the green button, which are equivalent).
4. **Offline first.** Raw audio, transcript and draft go to IndexedDB before any network call.
5. **Four stages in fixed order:** Cleaner, Clerk, Verifier, Builder, plus the voice-action loop. Each stage is a pure function over `PipelineState` and is unit-tested on its own.
6. **Only the Clerk calls an LLM.** One call, structured JSON, 3.5 s timeout, then a rule-based fallback.
7. **Voice input is pluggable:** Wispr Flow dictation into the Speech Box (hero path), Web Speech API, recorded-audio fallback, Demo chips. Wispr Flow has no public embed API. Never use unofficial or reverse-engineered Wispr SDKs and never claim an API integration that does not exist.
8. **Spoken replies are 5 seconds or less** (about 14 words), in plain Hinglish.
9. **Mobile first:** 360x800 base, Chrome on Android is the target, primary actions in the thumb zone, touch targets of at least 56 px, high contrast, readable in sunlight.
10. **No keyboard on the happy path.** Fixes are tap-or-speak.
11. **Secrets stay server-side in env vars.** Never commit `.env*`. Never log customer names or phone numbers on the server.
12. **All user-facing copy lives in `lib/i18n/strings.ts`.** No hardcoded strings in components.

## Stack (decided, do not re-litigate without asking)
Next.js (App Router) + TypeScript strict + Tailwind. Zod for schemas. Dexie (IndexedDB). Vitest for unit tests. LangGraph.js for the orchestrator (parent graph plus four subgraphs). LLM behind `lib/llm` adapter (Gemini, Anthropic or OpenAI, chosen by env). Deploy to Vercel (HTTPS is required for mic access and PWA).
If LangGraph wiring costs more than 45 minutes, compose the same stage functions in a plain `runPipeline()` and keep the interfaces identical.

## Commands
`npm run dev` | `npm run typecheck` | `npm run lint` | `npm test` | `npm run test:golden` | `npm run verify` (typecheck + lint + test). Run `npm run verify` before reporting any milestone done.

## Working style
- For each milestone: write a short plan artifact first, then implement in small diffs, then run `npm run verify`, then summarise what changed, what is untested and what is next.
- Test the real flow in the browser tool when available. For voice, use Demo chips to feed transcripts and say clearly what you could not test (real microphone, real Android device).
- Record decisions and spike results in `docs/DECISIONS.md` (create it at M0).
- Prefer boring, working code over clever code. Cut scope before cutting the cut-line items below.

## Cut line
Never cut: Cleaner, Verifier, spoken check, fix-by-voice, receipt card, WhatsApp share, offline draft save, Demo chips.
Cut first if short on time: Telugu/Tamil, UPI link, calendar export, Impact page polish.

## Ask me before
Adding a dependency that is not in the stack, changing the data model, changing a spoken line's meaning, or anything that touches money rules.
