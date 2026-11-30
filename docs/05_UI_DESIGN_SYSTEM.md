# 05. UI and Design System

## 1. Design concept: the slip pad that fills itself in
Every Indian tradesperson and shopkeeper knows the **bill book**: a pad of carbon-copy slips with a red cloth spine, perforated edges, a red serial number, and amounts written in blue ballpoint. BolParchi uses that vocabulary, because it is the thing users already trust. This is not decoration. A slip that looks like a real parchi reads as "proper bill" to both the worker and the customer.

**The one memorable thing:** when the spoken check plays, the slip *writes itself*. Each line appears as if pen-stroked in blue, in time with the voice reading the amounts, and the total gets underlined in red. Everything else stays quiet and plain.

Avoid: gradient washes, identical rounded cards everywhere, tracked all-caps eyebrow labels, generic SaaS chrome, scattered fade-in animations. Use sentence case. Use radius by meaning (the slip has none, the mic is a circle, chips are pills).

## 2. Tokens

| Name | Hex | Use |
|---|---|---|
| Ballpoint blue | `#14329E` | Primary text, handwritten amounts, links |
| Duplicate yellow | `#FFF2A8` | The slip surface (the carbon copy) |
| Stamp red | `#B3121F` | Serial number, total underline, PENDING stamp, spine |
| Desk grey | `#EEF1F7` | App background (cool, not cream) |
| WhatsApp green | `#0B7A4B` | Send button (white text, 5.4:1) |
| Flag amber | `#FFC53D` with `#7A4100` text/border | Rows that need a check |
| Perforation | `#9AA3B5` | Dashed edges, dividers |

Contrast: blue on yellow is about 10:1; all body text must meet 7:1 (sunlight). No dark mode in the prototype; optimise for outdoors.

**Type** (both support Devanagari and Latin):
- **Mukta** 500/700/800: all UI, labels, buttons.
- **Kalam** 400/700: only the handwritten fields on the slip (customer, place, item amounts, total). If digits like 4 and 9 look ambiguous at 28 px on the demo phone, switch amounts to Mukta 800 and keep Kalam for names.
- Scale: 14, 16, 20, 28 (amounts), 40 (total). Buttons 20 bold. Never smaller than 14. Use `font-variant-numeric: tabular-nums` where digits align.

**Layout:** base 360x800. Single column. Left-aligned text, right-aligned amounts. Bottom 30% of the screen is the thumb zone: the mic and all primary buttons live there. Respect `env(safe-area-inset-bottom)`. Touch targets at least 56 px. Spacing scale 4, 8, 12, 16, 24, 32.

## 3. Screens (ASCII wireframes)

### 3.1 Home
```
┌─────────────────────────────┐
│ BolParchi                ⚙  │  long-press logo: Demo chips / trace
│ Namaste, Ramesh             │
│ Aaj ₹6,850 · 4 parchi       │
│ Baaki ₹1,500 · 2 log   ▸    │  tap: due list
├─────────────────────────────┤
│▌ Sharma ji · Flat 402    🔊 │  slip rows: red spine, blue handwriting
│▌ ₹2,150    baaki ₹500 Fri   │
│▌ Verma ji · B-12         🔊 │
│▌ ₹2,150    poora mila       │
│   ...                       │
├─────────────────────────────┤
│                             │
│          (  🎤  )           │  96 to 120 px, bottom centre
│        Dabake bolo          │  hold = push-to-talk, tap = toggle
│      Flow se likho  ⌨       │  switches to the Speech Box
└─────────────────────────────┘
```
Empty state: one line, "Pehla parchi banane ke liye dabake bolo", plus a sample sentence the worker can read aloud.

### 3.2 Listening
Full-screen. Large live transcript with numbers highlighted in blue boxes. One pen-line waveform driven by `AnalyserNode`. Timer. Big "Ho gaya" button (releases push-to-talk). If level is near zero for 2 s: "Mic band hai? Phone ko paas rakho."

### 3.3 Processing: the stage rail
A vertical rail with four named stops that light up in order, each showing its milliseconds:
**Safai** (cleaner) → **Samajh** (clerk) → **Hisaab** (verifier) → **Parchi** (builder). It lasts about 2 seconds and doubles as the demo's "four specialists" moment. Tapping the rail opens the TraceDrawer.

### 3.4 Slip and spoken check (the hero screen)
```
┌─────────────────────────────┐
│▌ No. BP-20261130-001   (red)│
│▌ 30 Nov 2026                │
│▌ Sharma ji                  │  Kalam, blue
│▌ Flat 402 · Split AC        │
│▌ ┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈  │
│▌ Capacitor (badla)     450  │  heardAs shown small: "kapasiter"
│▌ Gas top-up           1,200 │
│▌ ⚠ Service charge       ?   │  amber row with ? badge when flagged
│▌ ┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈  │
│▌ Total             ₹2,150   │  40 px, red underline stroke
│▌ Mila ₹1,650                │
│▌ Baaki ₹500  · Fri 4 Dec    │  red stamp look
│▌ 🛡 Warranty 3 mahine       │
│▌    till 28 Feb 2027        │
├─────────────────────────────┤
│  [ 🟢 WhatsApp bhejo      ] │  green, 64 px, full width
│  [ 🎤 Fix bolke ]  [ Ruko ] │
└─────────────────────────────┘
```
While the check is spoken, lines write in one by one; the matching row pulses. When the worker speaks, show his words as a small caption under the slip.

### 3.5 Ask screen (one question)
The flagged row is amber and enlarged. The question is shown as large text and spoken. Under it: two to three answer chips (for example `450` and `4,500`) for tap-or-speak, plus the mic button.

### 3.6 Sent
Check mark, "Bhej diya". Line: "Friday ko ₹500 yaad dilaunga". The slip folds into the list on Home (a single transition that answers the tap).

### 3.7 Slip detail (locked)
Read-only slip with slip number. Actions: Resend on WhatsApp, "Yaad dilao" (pre-filled reminder to customer), play the original audio (if stored), share as image (stretch).

### 3.8 Settings
Worker name, business name, phone, trade (default), input mode (Flow Speech Box / Web Speech), voice speed, `ttsNumberWords` toggle, Demo mode, language (Hinglish default), "Trade dictionary for Wispr Flow" (copies the term list), "Sab delete karo".

### 3.9 Impact (`/impact`)
Three plain numbers computed from local events, with the target next to each: sent within 2 minutes with no keyboard edits (target 70%), first-try check pass (target 80%), jobs per week (target 15). A "Load demo data" switch fills 60 days of seeded events so the page is never empty on stage. Label seeded data as "Demo data" honestly.

### 3.10 Trace drawer
Bottom sheet listing each stage and node with time, input summary and output summary. Developer-style, monospace allowed here only.

## 4. Components
`MicButton` (states: idle, listening, locked-toggle, disabled), `SpeechBox`, `Waveform`, `StageRail`, `ReceiptCard`, `ReceiptRow` (normal, amber, editing), `AmberQuestion`, `AnswerChips`, `SlipList`, `DueBanner`, `TraceDrawer`, `DemoChips`, `Toast`, `OfflinePill`. Each has loading, empty, and error states.

## 5. Motion
- Allowed: the slip writing itself (clip-path reveal, 300 ms per line, synced to speech), the mic ring pulsing with input level, the slip folding into the list on send.
- Not allowed: entrance fades on every section, hover effects on every card.
- Respect `prefers-reduced-motion`: show lines instantly.
- Haptics: 20 ms on start, 40 ms on stop, double pulse on error (`navigator.vibrate`, guarded).

## 6. Microcopy (all in `lib/i18n/strings.ts`)
Rules: Hinglish in Roman script, sentence case, plain verbs, one job per string, errors say what happened and what to do.

| Key | Text |
|---|---|
| `mic.hint` | Dabake bolo |
| `mic.flow` | Flow se likho |
| `listening.done` | Ho gaya |
| `stage.1..4` | Safai · Samajh · Hisaab · Parchi |
| `slip.send` | WhatsApp bhejo |
| `slip.fix` | Fix bolke |
| `slip.cancel` | Ruko |
| `ask.chips.skip` | Baad me |
| `offline.pill` | Net nahi · save hai |
| `error.mic` | Mic band hai. Settings me mic chalu karo. |
| `error.noise` | Shor zyada hai. Ek baar phir bolo. |
| `sent.toast` | Bhej diya |
| `reminder.today` | Aaj {name} se ₹{amount} lena hai |
| `empty.home` | Pehla parchi banane ke liye dabake bolo |

## 7. PWA and device notes
- `manifest.webmanifest`: name "BolParchi", `display: standalone`, `theme_color #14329E`, `background_color #EEF1F7`, 192 and 512 px icons.
- Service worker caches the app shell so the app opens offline.
- Lock orientation to portrait where supported. Keep the screen awake while listening (`navigator.wakeLock`, guarded).
- Test on a real mid-range Android in direct sunlight at least once.

## 8. Design review checklist (run before the demo)
- Can the total be read from arm's length outdoors?
- Is the green button the single most obvious action on the slip screen?
- Is there any text below 14 px?
- Does every colour signal also have an icon or word?
- Does the amber row look like "needs you" rather than "error"?
- Does the slip look like something a customer would accept as a bill?
