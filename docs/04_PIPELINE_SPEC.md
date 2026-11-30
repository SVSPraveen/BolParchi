# 04. Pipeline Spec (the heart of the product)

Fixed `now` for all examples and tests: **2026-11-30T14:30:00+05:30 (Monday, IST)**. Friday is therefore 2026-12-04.

## 0. Contracts
Every stage is `(state: PipelineState) => Promise<Partial<PipelineState>>`, pure apart from the Clerk's model call. Each appends to `state.trace`. Types are in `03_ARCHITECTURE.md`.

---

## Stage 1: Street-Noise and Dialect Cleaner (`stage1-clean.ts`, deterministic)

**Input:** raw transcript, STT provider, optional confidence.
**Output:** `cleaned { text, numberSpans[], entities[], quality, needsRepeat }`.

Steps, in order:
1. **normalize:** Unicode NFC, collapse whitespace, convert Devanagari digits (०-९) to 0-9, lower-case a copy for matching (keep original casing for names). Normalise "₹", "Rs", "Rs." and "रु" into the token `₹`.
2. **fillers:** remove standalone fillers from `glossary.fillers` ("matlab", "woh", "umm"). Collapse stutters ("badla badla" becomes "badla") but never collapse two identical numbers ("500 500" is kept and flagged `duplicate_amount` for the Verifier).
3. **numbers:** parse spoken number phrases into digits with `numbers.ts` and record `numberSpans[] = { start, end, rawText, value, role }`. `role` is `money`, `duration`, `date`, `qty`, or `unknown`, decided by neighbouring words:
   - followed by `mahine|mahina|saal|din|hafte|month|year|day|week` → `duration`
   - followed by `tareekh|date` or preceded by a weekday → `date`
   - near `rupaye|₹|rs` or directly after an item name → `money`
   - otherwise `unknown`
4. **entities:** map spoken trade words to canonical glossary entries. Order: exact alias → alias with Devanagari normalisation → fuzzy (Jaro-Winkler 0.88 or higher on tokens and bigrams, or a simple phonetic key). Never auto-replace when two candidates tie; keep both in `entities[].alternatives`. Always keep `heardAs` for display ("kapasiter" shown as Capacitor).
5. **qualityGate:** `quality` in [0,1] = weighted mix of STT confidence (if any), transcript length, proportion of unknown tokens, whether at least one `money` span exists, and noise markers (`[noise]`, `inaudible`, repeated garbage). `needsRepeat = quality < 0.45` OR (length under 4 tokens) OR (no number span AND no known entity). Never silently continue on garbage.

**`numbers.ts` rules** (see `data/trade_glossary.json` → `numberWords`):
- Units 0 to 99 are individual words in Hindi (not compositional). Use the table. Accept spelling variants.
- Multipliers: `sau` 100, `hazaar` 1000, `lakh` 100000. Compose left to right: "do hazaar paanch sau pachas" = 2550.
- **Hundreds idiom:** "barah sau" = 1200, "pandrah sau" = 1500, "bais sau" = 2200. A number from 11 to 99 followed by "sau" means n x 100.
- **Fractions:** `dedh` = 1.5x, `dhai` = 2.5x, `sawa X` = X + 0.25, `saade X` = X + 0.5, `paune X` = X - 0.25. Applied to the following multiplier: "dedh sau" = 150, "dhai hazaar" = 2500, "saade teen sau" = 350, "paune do sau" = 175, "sawa sau" = 125.
- **Hinglish English numbers:** "four fifty" = 450 (digit + tens word), "twelve hundred" = 1200, "fifteen hundred" = 1500.
- Bare "sau" = 100. "hazaar" alone = 1000.
- Round-trip: `formatINR(n)` uses Indian grouping (2,150 and 1,25,000). `numberToHindiWords(n)` for the optional TTS mode.

---

## Stage 2: Clerk (`stage2-extract.ts`, the only LLM call)

**Input:** `cleaned.text`, `numberSpans`, `entities`, trade hint (from settings), `now`.
**Output:** `extracted` (a partial Slip) with `missingFields[]`.

### 2a. LLM call
Temperature 0. Timeout 3.5 s. One retry on invalid JSON. Provide the glossary canonical names for the trade only (keep the prompt short).

**System prompt (use as written; keep it short and strict):**
```
You are the Clerk for BolParchi. You read ONE spoken job recap from an Indian repair
worker (Hinglish, sometimes Telugu-English or Tamil-English) and extract a structured slip.
Numbers are already converted to digits. Rules:
1. Extract only what was said. Never invent a customer, price, date or warranty.
2. Amounts are integer rupees. If an item has no price, set amount to null. NEVER compute totals.
3. Item kinds: part, labor, consumable (gas, oil), discount, other.
   "badla/badli/changed/replaced" means a part was replaced: keep the part name, kind=part.
   "service", "labour", "visit", "installation" are kind=labor.
4. Payment: "X lena hai / baaki X / pending X" => pending.amount = X.
   "pura mil gaya / cash mil gaya / paid" => pending.amount = 0.
   "advance X mila" => paidNow = X.
   "X kam kiya / discount X" => a discount item with kind=discount and amount X (positive
   number; the Verifier subtracts it).
5. Warranty: "teen mahine warranty" => months=3. "warranty nahi" => warranty=null.
   If it applies to one part only ("chain pe"), put it in scope.
6. Customer is the honorific + name at the start ("Sharma ji", "Khan sahab"). Place is the
   flat, floor, shop or vehicle after it. For bikes, put the model/number in vehicle.
7. dueText is the exact spoken phrase for the due day ("Friday", "kal", "15 tareekh"). Do not
   convert it to a date.
8. For every item and for pending, copy the exact words you used into sourceText.
Return JSON only, matching the schema.
```

**Schema (zod / JSON Schema):**
```ts
{
  customerName: string | null,
  place: string | null,
  vehicle: string | null,
  items: { name: string; kind: 'part'|'labor'|'consumable'|'discount'|'other';
           qty: number; amount: number | null; sourceText: string }[],
  statedTotal: number | null,
  paidNow: number | null,
  pending: { amount: number | null; dueText: string | null; sourceText: string } | null,
  warranty: { months: number | null; days: number | null; scope: string | null } | null,
  customerPhone: string | null,
  notes: string | null
}
```

### 2b. Post-processing (deterministic)
1. **zodValidate:** invalid → retry once with the error message appended → else `ruleExtract`.
2. **provenance:** every `amount`, `statedTotal`, `paidNow`, `pending.amount` must equal some `money` or `unknown` span value from Stage 1. Otherwise add flag `amount_not_in_transcript` to that item (it means the model made it up or mis-converted). This is the guard against LLM hallucination.
3. **resolveDates** (`dates.ts`, IST, injected `now`):
   - weekday name → the next occurrence **strictly after today** (Friday said on Monday = 4 Dec 2026; "Monday" said on a Monday = next Monday unless "aaj" is spoken).
   - `aaj` today, `kal` tomorrow, `parso` day after tomorrow (in a due-date context it always means future).
   - "N tareekh" → that day of this month, or next month if already past (30 Nov + "15 tareekh" = 2026-12-15).
   - anything else ("agle hafte") → `dueDate = null` and a soft question later.
   - **warranty end:** `addMonths(jobDate, m)` clamped to the last day of the target month (30 Nov 2026 + 3 months = **2027-02-28**). `saal` = 12 months. `din` = days.
4. Map item names to canonical glossary names and kinds when the glossary is confident; otherwise keep the model's name.

### 2c. Rule-based fallback (`stage2-rules.ts`)
Used on model timeout, error or offline. A tokenizer that walks the cleaned text:
- Item = known glossary entity (or word before `badla|laga|dala|bharna|kiya`) followed by the nearest `money` span.
- `warranty` / `guarantee` + duration span → warranty.
- `lena hai|baaki|pending` + money span → pending; weekday or `kal|parso|tareekh` nearby → dueText.
- First capitalised token(s) ending in `ji|sahab|bhai|garu|sir` → customer; next token group with digits or `flat|floor|block|shop` → place.
Mark `low_confidence`. It must pass golden cases G01, G02, G10, G14 without a model; the others may degrade gracefully into a question.

---

## Stage 3: Math Verifier (`stage3-verify.ts`, deterministic)

**Output:** `verified { slip, question?, flags }`.

1. **sum:** `computedTotal = sum(item.amount x qty)` over items with amounts (discount items subtract). If any item has `amount = null`, mark it `missing_price` and set `total = null` (do not compute a final total).
2. **total rules:**
   - `statedTotal` null → `total = computedTotal`, `totalDerived = true`.
   - `statedTotal` present and equal → fine.
   - `statedTotal` present and not equal → `total_conflict` (blocking) with both numbers.
   - exactly one missing price AND `statedTotal` present → implied price = `statedTotal - sum(others)`; ask S03b ("Service charge 500 likhu?"). Never auto-fill it.
3. **payment:** if `total === null`, `paid = null`. Otherwise: if `paidNow != null` and `pending?.amount == null`, derive `pending = { amount: total - paidNow, dueDate: pending?.dueDate ?? null, dueText: pending?.dueText, derived: true }`. If `pending?.amount != null && pending.amount > total` → `pending_gt_total` (blocking). `paid = pending?.amount != null ? total - pending.amount : (paidNow ?? null)`. Pending 0 means fully paid.
4. **plausibility** (per glossary `typicalPriceINR` `[min, max]`, rough bands to be tuned with real technicians; skip if `typicalPriceINR === null`, `amount === null`, or `item.confirmedAmount === item.amount`):
   - `(amount >= 2 * max || amount <= min / 2)` AND (`(amount % 10 === 0 && inBand(amount / 10)) || inBand(amount * 10)`) → `possible_magnitude_slip` (blocking; ask S05 entered-first: `"{item} {entered} rupaye? Ya {suggested}?"`). This handles ₹4,500 vs ₹450 and ₹45 vs ₹450.
   - otherwise, if `amount > 3 * max || amount < min / 3` → `out_of_typical_range` (blocking; ask one question to confirm the amount).
   - otherwise, if `amount > max || amount < min` → `out_of_typical_range` (soft/amber, non-blocking).
5. **dates:** a due date before today is an error. Warranty of 0 or negative is dropped. Phone, if present, must be exactly 10 digits (Indian mobile starts 6 to 9), else it is cleared and asked later (soft).
6. **pickOneQuestion:** apply the priority order in `02_VOICE_UX_SPEC.md` section 5. Output exactly one `Question { id, type, itemId?, display, tts, chips[] }` or none.
7. `status = needs_input` when there is a blocking flag; otherwise `draft`.

Verifier is where "the app never guesses" lives. Keep it boring and heavily tested.

---

## Stage 4: Voice-Check and Slip Builder (`stage4-build.ts`, deterministic)

**Output:** `built { card, spoken, whatsappText, whatsappLink, reminder }`.

1. **receiptCard:** a view model for the UI: header (slip number placeholder, date), customer, place, rows `{name, heardAs?, amount, flags}` (amber when flagged), total, paid, pending with `dueDate` and `dueText`, warranty with end date, and button states.
2. **spokenCheck:** choose S01, S01b or S01c (see doc 02). Display and TTS variants. Must be about 14 words or fewer.
3. **whatsapp:** build the message and link.
```
🧾 *Job Slip {slipNo}* · {tradeName}
{customer} · {place}
📅 {date}

• {item1} ₹{amount1}
• {item2} ₹{amount2}
• {item3} ₹{amount3}
━━━━━━━━
*Total ₹{total}*
Mila ₹{paid} · *Baaki ₹{pending}* ({dueDay}, {dueDate})

🛡️ Warranty: {m} mahine (till {endDate})

Dhanyavaad! — {workerName} · {workerPhone}
```
   - Link: `https://wa.me/91{customerPhone}?text={encodeURIComponent(text)}`. If the customer phone is unknown, use `https://wa.me/?text=...` so WhatsApp opens its contact picker.
   - Null/plural branches:
     - Customer line: `{customer || 'Customer'}` plus `[place, vehicle].filter(Boolean)` joined with `' · '` (omit separator when neither is present; falls back to `vehicle` when `place` is null).
     - Payment line: omit completely when `pending === null`; use `"Poora mila ₹{total}"` when `pending.amount === 0`; when `pending.amount > 0`, show `"Mila ₹{paid} · *Baaki ₹{pending}*"` and append ` ({dueDay}, {dueDate})` only when `dueDate` is non-null.
     - Warranty line: omit completely when `warranty === null`; use `"1 mahina"` singular when `warranty.months === 1`, `"{m} mahine"` when `m > 1`, or `"{d} din"` when only `days` is set.
   - Show amounts with Indian grouping. Keep the message under 1,000 characters.
4. **reminder:** `{ slipId, customer, amount: pending, dueDate }` stored on confirm. Also prepare a customer nudge text for the due day (button "Yaad dilao" opens a pre-filled WhatsApp message).
5. **P2:** UPI deep link in the nudge: `upi://pay?pa={vpa}&pn={name}&am={pending}&cu=INR&tn=Slip%20{slipNo}`.

---

## Voice-action loop (`intents.ts`, `patch.ts`)

1. Parse the reply deterministically (grammar in doc 02 section 4). Run it on the Stage-1-cleaned reply text.
2. If no rule matches and the reply has more than 3 words, call `/api/patch` (small LLM call) with the current slip summary and the reply; it returns `{ intent, field?, itemId?, value? }` validated by zod. Same rules: no arithmetic, no inventing.
3. Apply the patch to one field. Re-run Stage 3 and Stage 4 only. Speak S07.
4. `confirm` → set `status: confirmed`, assign `slipNo`, set `lockedAt`, write the job and reminder, open the WhatsApp link, speak S08, set `status: sent` when the link is opened.

**Patch examples (golden):** after G01, "Service 600 karo" → service charge becomes 600, total 2,250, pending stays 500, paid becomes 1,750, warranty unchanged.

---

## Patch prompt for fixes (`/api/patch`, used only when the regex grammar fails)
```
You convert ONE short spoken correction into a patch for a job slip. Current slip:
{items with ids, pending, dueText, warranty, customer}. Reply: "{utterance}".
Return {intent: set_amount|add_item|remove_item|set_pending|set_due|set_warranty|set_customer|confirm|cancel|repeat|unknown,
itemId?, name?, amount?, dueText?, months?, customerName?}. Amounts are digits from the reply
only. If you are not sure, return intent "unknown". JSON only.
```

---

## Error and edge-case policy
- Never throw to the UI. Every stage returns a result or a structured problem; the UI always has something to speak.
- Two identical numbers in a row: keep both, flag `duplicate_amount` softly, and read the total back as usual.
- A discount that makes total negative or zero: ask one question.
- Quantities ("do washer 20 ke") → `qty=2`, amount per unit 20 only if the glossary says unit pricing for that item; otherwise ask.
- Mixed scripts: the LLM handles Devanagari or Roman; the deterministic parts accept both forms of numbers and key words listed in the glossary.
