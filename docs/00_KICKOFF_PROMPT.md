# 00. Kickoff prompt for Antigravity

Use this first. Paste it into the Agent Manager, or dictate the short version with Wispr Flow (the hackathon wants you building by voice, so keep a screen recording of this).

Before you paste: `AGENTS.md` must be at the repo root and the `docs/` and `data/` folders must be inside the workspace.

---

## Version A: full prompt (paste)

I am building **BolParchi** for the Scaler x Wispr Flow "India Runs on Voice" hackathon. It is a mobile-first web app (PWA) that lets an Indian repair worker, such as an AC technician, electrician, plumber, carpenter or bike mechanic, finish a job and create an itemised bill by speaking for 15 seconds.

**The story you are building for:** Ramesh is on a balcony ladder, hands black with grease. The homeowner says "Bhaiya, total kitna hua? Bill WhatsApp kar dena." Today Ramesh mutters a rough number, forgets the ₹450 part he bought, and the customer disputes the bill two days later. With BolParchi he taps one button and says: "Sharma ji flat 402, split AC capacitor badla 450, gas top up 1200, service charge 500, teen mahine warranty, Friday ko 500 lena hai." Four seconds later the phone says: "Total 2,150 rupees, 500 pending Friday, 3-month warranty. Sharma ji ko bheju?" He says "Haan bhejo". A clean WhatsApp slip is sent, the warranty end date is stored, and a Friday payment reminder is set.

**What to build:** the full voice loop.
1. Capture: Hold-to-Speak button. Input is pluggable: Wispr Flow dictation into a Speech Box (hero path on Android), Web Speech API, or Demo chips.
2. Four pipeline stages in order: Street-Noise and Dialect Cleaner, Clerk (the only LLM call), Math Verifier (deterministic), Voice-Check and Slip Builder.
3. Spoken check in simple Hinglish, 5 seconds or less. Then voice action: "Haan bhejo" locks the slip, opens a pre-filled WhatsApp link and saves the job and a reminder. "Service 600 karo" updates only that line item and repeats the short check.
4. Offline first: audio and draft are saved to IndexedDB before any network call.
5. A high-contrast receipt card (customer, place, itemised rupees, total, pending with due date, warranty end date), a green WhatsApp Send button and a Fix-by-Voice button.

**The two ideas that make this different:**
- *The app never guesses money.* Missing prices, total mismatches, pending greater than total, and implausible amounts (₹4,500 for a capacitor that normally costs ₹450) all trigger an amber row and one spoken question.
- *Voice is the only thing that must work.* The worker never needs a keyboard on the happy path.

**How to work:**
1. Read `AGENTS.md`, then skim `docs/01` to `docs/06` and `data/*.json`. Do not start coding yet.
2. Reply with: (a) a 10-line summary of your understanding, (b) the three biggest technical risks you see, (c) any contradictions or gaps in the docs, (d) your plan for Milestone M0.
3. Wait for my go-ahead. After that, work milestone by milestone from `docs/06_BUILD_PLAN.md`, running `npm run verify` after each one and reporting what is tested and what is not.

---

## Version B: 30-second spoken version (dictate with Wispr Flow)

"Read agents dot m d and the docs folder. We're building Bol Parchi, a voice-first billing app for Indian repair workers. The worker speaks a Hinglish job recap, the app runs four stages, cleaner, clerk, verifier and builder, then speaks a short check back, and on 'Haan bhejo' it sends a WhatsApp slip and sets a payment reminder. Money is never guessed and never calculated by the LLM. Don't code yet. First summarise your understanding, list the three biggest risks, and propose the plan for milestone zero."

---

## What to do with Antigravity's answer
- If its summary misses "never guess money", "only the Clerk uses an LLM" or "offline first", correct it now. It is far cheaper than fixing code later.
- Ask it to run M0 as a *spike*: scaffold, deploy to an HTTPS URL, and write `docs/DECISIONS.md` with real-phone results before building anything else. See `docs/06_BUILD_PLAN.md`.
