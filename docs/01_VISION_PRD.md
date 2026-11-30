# 01. Vision and PRD

## 1. One-liner
BolParchi turns a 15-second spoken job recap into an itemised WhatsApp slip, a warranty note and a payment reminder, for people whose hands are never free.

**Tagline:** Bol do. Parchi ready.
(*Parchi* is the carbon-copy slip pad every Indian tradesperson already knows. The product is that pad, but it fills itself in when you talk.)

## 2. The problem
When an AC technician, electrician, plumber, carpenter or bike mechanic finishes a job, the money part is awkward. The customer wants a proper bill and a warranty date. The worker hates typing English item names and prices on a small keyboard with dirty hands, so he mutters a rough total. Two days later the customer thinks they were overcharged, or the worker realises he forgot a ₹450 part he paid for himself. Verbal deals cause arguments, unpaid balances and lost repeat customers.

**Frequency:** five to eight jobs a day, at the exact moment a job wraps up, with greasy or dusty hands and the next call already ringing.
**Who:** independent repair and home-service workers across Indian cities and towns. The team's working estimate is about 4 crore workers (see "Numbers to source" in `08_DEMO_AND_PITCH.md`).

## 3. Why voice is the main interface, not an add-on
- Hands are busy and dirty. Speaking while walking down the stairs is the only moment the worker will log the job.
- The words are spoken Hinglish or Telugu-English or Tamil-English with trade slang ("kapasiter", "tappet", "MCB") and Hindi numbers ("paanch sau"). Typing these on an English keyboard is the friction.
- The answer must also come back by voice: a worker on a ladder cannot read a screen, but he can hear "Total 2,150 rupees" and catch a wrong amount in two seconds.

## 4. Users
| Persona | Context | What they need |
|---|---|---|
| **Ramesh**, AC technician, Mumbai/Pune | Hinglish, mid-range Android, patchy 4G in basements, 6 jobs a day | Bill out in under 2 minutes without typing; no forgotten parts |
| **Murugan**, electrician, Chennai | Tamil-English, noisy streets | Same, in his own mix of language |
| **Srinivas**, bike mechanic, Hyderabad | Telugu-English, roadside garage with compressor noise | A slip that survives noise and does not embarrass him in front of the customer |
| **Sharma ji**, homeowner (secondary) | Wants an itemised bill and proof of warranty on WhatsApp | A clear slip he can search in three months |

## 5. Product principles
1. **Voice in, voice out.** Capture by voice, confirm by voice, fix by voice.
2. **Never guess money.** Ask one question instead.
3. **Read back before commit.** The spoken check is the safety net.
4. **Offline first.** A job entry is never lost.
5. **One question at a time**, always answerable in one or two words.
6. **Works with any voice input,** with Wispr Flow as the hero path on Android.
7. **Glanceable.** Big numbers, few words, readable in sunlight.
8. **Private by default.** Data lives on the device; the server only sees transcript text and keeps nothing.

## 6. Scope
### P0 (must be in the demo)
- Home: big Hold-to-Speak button at the bottom, recent slips above.
- Capture with pluggable input (Flow Speech Box, Web Speech, Demo chips).
- Four-stage pipeline: Cleaner, Clerk, Verifier, Builder.
- Spoken check (TTS) of total, pending with due day, warranty, plus "bheju?".
- Voice action loop: confirm, cancel, fix a single field, repeat.
- Receipt card with amber rows for problems; green WhatsApp Send; Fix-by-Voice.
- Noise handling: "Shor zyada hai, ek baar phir bolo".
- Plausibility check for amounts (the ₹450 vs ₹4,500 case).
- Offline draft and audio save; sync when online.
- Local job log and Friday payment reminder (in-app banner plus tap-to-send reminder message).
- Hinglish UI strings.

### P1 (strong demo upgrades)
- Pipeline trace drawer (shows each specialist's input, output and milliseconds).
- Impact page computing the three pilot metrics from local events.
- Tap-or-speak fix for a single wrong number.
- Customer phone capture by voice with digit read-back.
- Slip numbers (BP-YYYYMMDD-NNN) and a locked, read-only slip view.

### P2 (the "think big" teasers)
- Telugu and Tamil mixes (see glossary; needs native-speaker verification).
- UPI pay link inside the slip for the pending amount.
- Calendar (.ics) export for reminders.
- Customer-side "warranty vault" page opened from the slip link.

### Non-goals (do not build)
Accounting software, GST invoicing, payments processing, multi-user accounts, desktop layouts, an iOS-specific build.

## 7. Success metrics (from the project brief; measured in a 60-day pilot)
1. At least **70%** of started voice logs end in a WhatsApp bill sent within **2 minutes** of finishing the repair, with **zero keyboard edits**.
2. Over **80%** of spoken bills pass the four-second voice check on the first try, even with mixed Hindi-English trade words and street noise.
3. Active technicians use the mic for at least **15 jobs a week** after week two, and report fewer payment disputes at month end.

**Engineering guardrails (what we can actually measure in the prototype):**
- p50 time from end of speech to first spoken word of the check: 4 s or less.
- Golden-set field accuracy (customer, items, amounts, pending, warranty): 90% or better before any live demo.
- Money accuracy on confirmed slips: 100%. Any wrong amount that reaches "sent" is a P0 bug.

## 8. The main risk and how the design answers it
**Risk:** loud traffic or heavy dialect makes the system mishear an amount or phone number, the worker looks careless in front of a customer, and after two misses he goes back to verbal quotes.
**Answer, layered:**
1. Quality gate before parsing ("Shor zyada hai, ek baar phir bolo").
2. Provenance check: every amount must trace to a number heard in the transcript.
3. Plausibility bands and magnitude-slip detection per item (₹4,500 vs ₹450).
4. Spoken read-back of the total before anything is sent.
5. Instant fix of just the wrong field, by voice or by tapping one of two suggested values.
6. Metrics track repeat misses, so we can see trust leaking before users leave.

## 9. Wispr Flow fit (be precise; judges will probe this)
- Wispr Flow is a dictation layer that works inside any text field, including on Android. It has a Hinglish model, and India is reportedly its second-largest market (TechCrunch, May 2026).
- It does **not** expose a public embed API. BolParchi therefore treats Flow as the *input layer*: the Speech Box is a large, auto-focused text area, and when Flow's dictation lands the pipeline starts. A Web Speech button is the fallback so the app also works for people who do not have Flow.
- BolParchi ships a **trade dictionary pack** (from `data/trade_glossary.json`) that a worker can add to Flow's personal dictionary, so Flow itself spells "capacitor", "MCB" and "tappet" correctly. That feeds Flow's accuracy on trade words and gives Wispr a reason to care.
- The pitch for Wispr: every slip a worker sends carries proof that speaking beats typing, in front of a household that is not in tech.

## 10. Hackathon alignment
- Event: "India Runs on Voice" by Scaler and Wispr Flow. Five tracks: civic services, healthcare, education, small businesses, everyday access. BolParchi is a **small-businesses** entry with an everyday-access angle (low literacy, any language).
- Press coverage says Round 2 gave every team one shared problem statement on 27 November and the finale is on campus on 13 December. **Check your dashboard**: if you are building for a round with a fixed problem statement, make sure the demo story maps to it (see `08_DEMO_AND_PITCH.md`, section 6).
- Prize eligibility requires using Wispr Flow for submissions. Dictate every submission text through Flow and keep the evidence.
- Judging criteria are published per round. Until you see them, assume these lenses: clarity of problem, voice as the primary interface, real-world impact, technical depth, demo polish, path to scale.

## 11. Open questions for the team
1. Which LLM key do you have (Gemini, Anthropic, OpenAI)? It decides the adapter default.
2. Which Android phone will you demo on, and does it have a Hindi (hi-IN) text-to-speech voice installed?
3. Do you have two or three real technicians (or relatives) willing to test with noise for 10 minutes?
4. What is the fixed problem statement for your current round, if any?
