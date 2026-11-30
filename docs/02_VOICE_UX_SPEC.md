# 02. Voice UX Spec

The voice loop is the product. This file defines every state, every spoken line, and the grammar for replies. Implement the session as an explicit finite state machine using a typed reducer (no XState dependency) in `lib/voice/session-machine.ts`.

## 1. Session states

```
            hold / tap mic
   idle ───────────────────────▶ listening
    ▲                               │ release / silence 1.5 s / Flow text lands
    │                               ▼
    │                          processing ──(offline)──▶ offline_saved ─▶ idle
    │                               │
    │        ┌──────────────────────┼───────────────────────┐
    │        ▼                      ▼                       ▼
    │   noisy_retry             asking (1 question)     confirming (spoken check)
    │   "Shor zyada hai"            │ reply                 │ TTS ends
    │        │ (max 2, then         ▼                       ▼
    │        │  offer Demo/quiet)  fixing ─────────────▶ awaiting_reply (6 s window)
    │        ▼                                              │
    │   listening                         ┌─────────────────┼───────────────┬──────────────┐
    │                                     ▼                 ▼               ▼              ▼
    │                                  confirm            fix            cancel         repeat
    │                                     │                 │               │              │
    │                                     ▼                 ▼               ▼              ▼
    │                                  sending ──▶ sent   fixing          idle         confirming
    └─────────────────────────────────────┘
```

| State | Entry | Exit | Timeout |
|---|---|---|---|
| `idle` | app open, or after sent/cancel | mic pressed | none |
| `listening` | mic down (push-to-talk) or tap (toggle) | release, 1.5 s silence, Flow text lands, 30 s max | 30 s hard stop |
| `processing` | transcript final | pipeline result | 6 s, then fallback result |
| `noisy_retry` | quality gate fails | automatically back to `listening` | after 2 retries offer Demo chips or "Thoda door jaake bolo" |
| `asking` | verifier raised a question | reply captured | 8 s, then show tap chips and re-ask once |
| `confirming` | no blocking flags | TTS ends | none |
| `awaiting_reply` | TTS ended + 300 ms | reply captured or timeout | 6 s, then show big buttons and re-prompt once |
| `fixing` | fix intent parsed | patched slip re-verified | none |
| `sending` | confirm intent | WhatsApp link opened | none |
| `sent` | link opened | after 2 s toast | none |
| `offline_saved` | no network at processing | automatic | none |

**Turn-taking rules**
- Never open the mic while TTS is playing. Start listening 300 ms after `utterance.onend` so the recogniser does not hear the app.
- Tapping the mic during TTS stops TTS immediately (barge-in) and starts listening.
- If auto-starting recognition after TTS is blocked by the browser (no user gesture), show the pulsing mic button and the three big buttons. Voice still works with one tap.
- Always show the live transcript in large text. Highlight numbers so the worker can see what was heard.

## 2. Input modes
| Mode | How it works | When |
|---|---|---|
| **Flow Speech Box** (hero) | A large auto-focused text area. The worker uses the Wispr Flow bubble or keyboard mic; the text lands all at once. After 900 ms of no input and at least 10 characters, show "Bhej raha hoon... [Ruko]" for 1 s, then process. | Android with Flow installed |
| **Web Speech** | `SpeechRecognition` with `lang="hi-IN"` first, fallback `en-IN`. Interim results shown live. | Chrome on Android, default for judges |
| **Recorded audio** | `MediaRecorder` blob stored in IndexedDB; transcribed later (offline path) or via `/api/transcribe` (stretch). | Offline or recogniser failure |
| **Demo chips** | Tappable canned transcripts from `data/golden_cases.json`. Bypasses STT. | Noisy venue, STT failure, rehearsals. Must always be available behind a long-press on the logo. |

Known risk: on Android Chrome, running `SpeechRecognition` and a parallel `getUserMedia` recording may conflict. Test in M0. If they conflict, record audio only when offline or when Web Speech fails.

## 3. Spoken lines
Every line has a display text (Roman Hinglish) and a TTS text (Devanagari for the `hi-IN` voice, with English item names left in Latin script). Test both and keep whichever sounds natural on the demo phone. Target: 5 seconds or less, about 14 words. TTS rate 1.0 to 1.1.

Placeholders: `{total}`, `{pending}`, `{day}` (spoken as "Friday", "kal", "Sunday"), `{m}` (warranty months), `{name}`, `{item}`.

| ID | When | Display (Roman) | TTS (hi-IN) |
|---|---|---|---|
| S01 | The spoken check (composable, see rule below) | "Total {total} rupees" + payment part + warranty part + ". {name} ko bheju?" | "कुल {total} रुपये" + payment part + warranty part + "। {name} को भेजूँ?" |
| S01-pay | Payment part, pending above 0 | ", {pending} pending {day}" (omit `{day}` if no due date) | ", {pending} बाकी {day} को" |
| S01-paid | Payment part, pending is 0 | ", poora paisa mil gaya" | ", पूरा पैसा मिल गया" |
| S01-warr | Warranty part, only if a warranty exists | ", {m}-month warranty" | ", {m} महीने की वारंटी" |
| S02 | Noise / low quality | "Shor zyada hai, ek baar phir bolo." | "शोर ज़्यादा है, एक बार फिर बोलो।" |
| S03 | Missing price | "{item} kitna likhu?" | "{item} कितना लिखूँ?" |
| S03b | Missing price, total known | "{item} {implied} likhu?" | "{item} {implied} लिखूँ?" |
| S04 | Total conflict | "Total {stated} bola, par jod {sum} hai. Kaunsa sahi?" | "टोटल {stated} बोला, पर जोड़ {sum} है। कौनसा सही?" |
| S05 | Magnitude slip | "{item} {entered} rupaye? Ya {suggested}?" | "{item} {entered} रुपये? या {suggested}?" |
| S06 | Pending greater than total | "Total {total} hai, par baaki {pending} bola. Baaki kitna likhu?" | "टोटल {total} है, पर बाकी {pending} बोला। बाकी कितना लिखूँ?" |
| S07 | Fix applied | "Theek hai." + S01 | "ठीक है।" + S01 |
| S08 | Sent | `pending === null \|\| pending.amount === 0`: "Bhej diya." · `pending.amount > 0` + `dueDate`: "Bhej diya. {day} ko {pending} yaad dila dunga." · `pending.amount > 0` + no `dueDate`: "Bhej diya. {pending} pending save kar liya." | `pending === null \|\| pending.amount === 0`: "भेज दिया।" · `pending.amount > 0` + `dueDate`: "भेज दिया। {day} को {pending} याद दिला दूँगा।" · `pending.amount > 0` + no `dueDate`: "भेज दिया। {pending} बाकी सेव कर लिया।" |
| S09 | Saved offline | "Net nahi hai. Save kar liya, net aate hi bhej dunga." | "नेट नहीं है। सेव कर लिया, नेट आते ही भेज दूँगा।" |
| S10 | Reply not understood | "Haan bhejo ya Fix bolo." | "हाँ भेजो या फ़िक्स बोलो।" |
| S11 | Cancelled | "Theek hai, rok diya." | "ठीक है, रोक दिया।" |
| S12 | Nothing heard | "Kuch sunai nahi diya, phir bolo." | "कुछ सुनाई नहीं दिया, फिर बोलो।" |
| S13 | Phone read-back (P1) | "Number {d1} {d2} {d3}... sahi hai?" (digits in groups of 2 to 3) | digits in Hindi, grouped |
| S14 | Reminder due (in-app) | "Aaj {name} se {pending} lena hai." | "आज {name} से {pending} लेना है।" |

**Composition rule for S01:** if payment was never mentioned (`pending = null`), say nothing about payment; never claim "paid" unless the worker said so. If the customer name is unknown, say "Customer ko bheju?". Examples (all in `data/golden_cases.json`): "Total 1,350 rupees. Gupta ji ko bheju?" · "Total 330 rupees, poora paisa mil gaya. Ali bhai ko bheju?" · "Total 1,300 rupees, 300 pending Sunday. Singh ji ko bheju?".
**`{day}` label:** weekday name if within 6 days ("Friday"), "kal" for tomorrow, "aaj" for today, otherwise "{d} Dec".

Number speaking: pass digits to the voice first (`2150`). If the demo phone mangles them, enable the `ttsNumberWords` setting and convert with `numberToHindiWords()` from `lib/core/numbers.ts`.

Variants to rotate (avoid sounding robotic, but keep meaning identical): S02 can alternate "Awaaz saaf nahi aayi, phir se bolo." Do not rotate S01.

## 4. Reply grammar (confirm, cancel, fix, repeat)
Classification order matters: **fix beats confirm and cancel**. "Nahi, service 600 karo" is a fix, not a cancel. Deterministic regex first (in `lib/core/intents.ts`); if nothing matches and the utterance is longer than 3 words, make one small LLM call (`/api/patch`) that returns a patch. Phrase lists live in `data/trade_glossary.json` under `intents`.

| Intent | Examples | Effect |
|---|---|---|
| `confirm` | "haan", "haan bhejo", "bhej do", "theek hai bhejo", "ok send", "sahi hai" | lock slip, open WhatsApp link, save job and reminder |
| `cancel` | "nahi", "ruko", "mat bhejo", "rehne do", "cancel" | S11, return to idle, keep draft |
| `repeat` | "phir se bolo", "dobara", "kya bola" | repeat S01 |
| `fix.set_amount` | "Service 600 karo", "capacitor 400 kar do" | set that item's amount only |
| `fix.add_item` | "wiring 200 jodo", "aur 150 ka washer laga do" | add one line item |
| `fix.remove_item` | "gas hata do", "visit charge nikalo" | remove one line item |
| `fix.pending` | "baaki 700 karo", "pending nahi", "poora mil gaya" | set pending (0 for none) |
| `fix.due` | "Monday ko lena hai", "kal", "15 tareekh" | set due date |
| `fix.warranty` | "warranty chhe mahine", "warranty nahi" | set or clear warranty |
| `fix.customer` | "naam Verma ji", "customer Khan sahab" | set customer name |
| `answer` | a bare number ("450", "4500 hi hai") or a chip tap, while a question is open | fills the field the question asked about (price, pending, or keeps/changes a flagged amount; confirming a flagged amount sets `confirmedAmount` on that item to prevent re-flagging loops) |
| `resolve.total` | "jod sahi hai" / "total sahi hai" (answers S04) | "jod sahi": total = sum of items, stated total dropped. "total sahi": add an `Other` line (`statedTotal - computedTotal`) when `statedTotal > computedTotal`, or a `Discount` line (`kind: 'discount'`, positive `computedTotal - statedTotal`) when `statedTotal < computedTotal`, so the slip adds up to the stated total |

**Patch rule:** a fix changes exactly one field (or one line item). After a patch, re-run the Verifier and Builder only (not the Cleaner or Clerk), then speak S07. Never re-parse the whole transcript on a fix.

**Item matching for fixes:** fuzzy match the spoken item against existing line items by canonical name and aliases. If two items match equally, ask "Kaunsa, {a} ya {b}?" (one question).

## 5. One-question rule
At most one question per turn. Priority when several problems exist:
1. A line item has no price (blocking).
2. Total stated and sum disagree (blocking).
3. Pending is greater than total (blocking).
4. Amount out of plausible range or likely magnitude slip (blocking until confirmed).
5. Due date unclear (soft: pending is shown without a date; ask only after the check).
6. Customer name missing (soft: label the slip "Customer"; show a chip to speak the name).

Every question must be answerable in one or two words or one number, and always has tap chips as a fallback (for example `450` / `4,500` for a magnitude slip).

## 6. Noise handling
- Quality gate (Stage 1) returns `needsRepeat`. Speak S02 and go straight back to `listening`. Maximum two retries, then show Demo chips and the hint "Thoda door jaake bolo".
- The live waveform and a mic-level meter tell the worker the phone is hearing him. If the level is near zero for 2 s, show "Mic band hai? Phone ko paas rakho".
- Browser audio constraints for any recording: `noiseSuppression`, `echoCancellation`, `autoGainControl` all true.
- Honest limit: the Web Speech API does not accept a pre-filtered audio stream, so in the web prototype "noise filtering" means (a) browser constraints on our own recording, (b) text-level cleanup, (c) confidence gating. Say this plainly if asked; it is a strength, not a weakness, because the readback catches what filtering misses.

## 7. Accessibility and low literacy
- Every number on screen is large and also available by voice: a speaker icon on each slip reads it aloud.
- Colours always pair with an icon or word (amber row also shows a "?" badge).
- No required reading: the worker can complete the whole loop eyes-free.
- Haptics: short vibration on listening start and stop, double pulse on error.

## 8. Multilingual stretch (needs native-speaker review)
Add `intents` and number tables for Telugu and Tamil (see glossary). Keep the spoken lines in Hinglish for the demo; localising TTS per language is a P2 task. Never ship a language to real users without a native speaker checking the strings.
