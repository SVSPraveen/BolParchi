export type Trade = 'ac' | 'electrician' | 'plumber' | 'carpenter' | 'bike' | 'other';
export type GlossaryTradeId = Trade | 'generic';

export type ItemKind = 'part' | 'labor' | 'consumable' | 'discount' | 'other';

export type Flag =
  | 'missing_price'
  | 'amount_not_in_transcript'
  | 'out_of_typical_range'
  | 'possible_magnitude_slip'
  | 'total_conflict'
  | 'pending_gt_total'
  | 'low_confidence'
  | 'duplicate_amount';

export type NumberRole = 'money' | 'duration' | 'date' | 'qty' | 'unknown';

export interface NumberSpan {
  start: number;
  end: number;
  rawText: string;
  value: number;
  role: NumberRole;
}

export interface EntityCandidate {
  canonical: string;
  kind: ItemKind;
  trade: GlossaryTradeId;
  score: number;
  matchType: 'exact' | 'normalized' | 'fuzzy' | 'phonetic';
}

export interface Entity {
  canonical: string;
  kind: ItemKind;
  trade: GlossaryTradeId;
  heardAs: string;
  start: number;
  end: number;
  score: number;
  matchType: 'exact' | 'normalized' | 'fuzzy' | 'phonetic';
  alternatives?: EntityCandidate[];
}

export interface CleanedTranscript {
  text: string;
  numberSpans: NumberSpan[];
  entities: Entity[];
  quality: number;
  needsRepeat: boolean;
}

export interface LineItem {
  id: string;
  kind: ItemKind;
  name: string;
  heardAs?: string;
  sourceText?: string;
  qty: number;
  amount: number | null;
  confirmedAmount?: number;
  flags: Flag[];
}

export interface PendingPayment {
  amount: number | null;
  dueDate: string | null;
  dueText?: string;
  derived?: boolean;
  sourceText?: string;
}

export interface WarrantyInfo {
  months: number | null;
  days: number | null;
  endDate: string | null;
  scope: string | null;
}

export interface Slip {
  id: string;
  slipNo?: string;
  status: 'draft' | 'needs_input' | 'confirmed' | 'sent';
  createdAt: string;
  updatedAt: string;
  lockedAt?: string;
  trade: Trade;
  customer: {
    name: string | null;
    phone: string | null;
  };
  place: string | null;
  vehicle: string | null;
  items: LineItem[];
  statedTotal: number | null;
  total: number | null;
  totalDerived: boolean;
  paid: number | null;
  paidNow?: number | null;
  pending: PendingPayment | null;
  warranty: WarrantyInfo | null;
  notes?: string | null;
  flags: Flag[];
  transcript: {
    raw: string;
    clean: string;
    provider: string;
    lang?: string;
    quality: number;
  };
  audioId?: string;
  sync: 'local_only' | 'queued' | 'synced';
  whatsappLink?: string;
}

export type ExtractedSlip = Partial<Slip> & {
  missingFields: string[];
  paidNow?: number | null;
  notes?: string | null;
};

export type QuestionType =
  | 'missing_price'
  | 'total_conflict'
  | 'pending_gt_total'
  | 'magnitude_slip'
  | 'out_of_typical_range'
  | 'invalid_total'
  | 'ambiguous_item';

export interface Question {
  id: string;
  type: QuestionType;
  itemId?: string;
  item?: string;
  display: string;
  tts: string;
  chips: string[];
  suggestedAmount?: number;
  impliedAmount?: number;
}

export interface ReceiptCardRow {
  id: string;
  kind: ItemKind;
  name: string;
  heardAs?: string;
  qty: number;
  amount: number | null;
  flags: Flag[];
  isAmber: boolean;
}

export interface ReceiptCardVM {
  slipNoPlaceholder: string;
  dateLabel: string;
  tradeLabel: string;
  customerName: string;
  placeLabel: string | null;
  rows: ReceiptCardRow[];
  total: number | null;
  totalDisplay: string;
  paid: number | null;
  pendingAmount: number | null;
  pendingDueDate: string | null;
  pendingDueLabel: string | null;
  warrantyMonths: number | null;
  warrantyDays: number | null;
  warrantyEndDate: string | null;
  warrantyEndLabel: string | null;
  warrantyScope: string | null;
  canConfirm: boolean;
  hasBlockingFlags: boolean;
}

export interface SpokenLines {
  display: string;
  tts: string;
}

export interface Reminder {
  slipId: string;
  customer: string;
  customerPhone: string | null;
  amount: number;
  dueDate: string | null;
  dueText?: string;
  nudgeText: string;
  nudgeWhatsappLink: string;
}

export interface WorkerSettings {
  workerName: string;
  businessName: string;
  workerPhone: string;
  nextSlipNo: string;
  ttsNumberWords?: boolean;
  workerUpiId?: string;
}

export interface BuiltOutput {
  card: ReceiptCardVM;
  spoken: SpokenLines;
  whatsappText: string;
  whatsappLink: string;
  reminder?: Reminder;
}

export interface TraceEntry {
  stage: 1 | 2 | 3 | 4 | 'intent' | 'patch';
  node: string;
  ms: number;
  inputSummary: string;
  outputSummary: string;
}

export type PipelineExitReason = 'ready' | 'ask' | 'needs_repeat';

export interface PipelineResult {
  exit: PipelineExitReason;
  state: PipelineState;
  slip?: Slip;
  question?: Question;
  card?: ReceiptCardVM;
  spoken: SpokenLines;
  built?: BuiltOutput;
  trace: TraceEntry[];
  totalMs: number;
  usedFallback: boolean;
  engine: 'langgraph' | 'plain';
}

export interface VoiceActionResult {
  action: 'confirm' | 'cancel' | 'repeat' | 'patched' | 'ask' | 'unknown';
  intent: ParsedIntent;
  changedFields: string[];
  state: PipelineState;
  slip?: Slip;
  question?: Question;
  card?: ReceiptCardVM;
  spoken: SpokenLines;
  built?: BuiltOutput;
  whatsappText?: string;
  whatsappLink?: string;
  reminder?: Reminder;
  trace: TraceEntry[];
  engine: 'langgraph' | 'plain';
}

export interface PipelineInput {
  transcript: string;
  provider: string;
  confidence?: number;
  lang?: string;
  trade?: Trade;
  audioId?: string;
}

export interface PipelineState {
  now: string;
  tz: 'Asia/Kolkata';
  input: PipelineInput;
  settings?: WorkerSettings;
  cleaned?: CleanedTranscript;
  extracted?: ExtractedSlip;
  verified?: {
    slip: Slip;
    question?: Question;
    flags: Flag[];
  };
  built?: BuiltOutput;
  trace: TraceEntry[];
}

export type IntentKind =
  | 'confirm'
  | 'cancel'
  | 'repeat'
  | 'fix.set_amount'
  | 'fix.add_item'
  | 'fix.remove_item'
  | 'fix.pending'
  | 'fix.due'
  | 'fix.warranty'
  | 'fix.customer'
  | 'answer'
  | 'resolve.total'
  | 'unknown';

export interface ParsedIntent {
  intent: IntentKind;
  raw: string;
  cleaned: string;
  itemId?: string;
  itemName?: string;
  amount?: number;
  dueText?: string;
  months?: number | null;
  days?: number | null;
  customerName?: string;
  choice?: 'computed' | 'stated';
  confirmed?: boolean;
  ambiguousItems?: LineItem[];
}

export interface ClerkItemOutput {
  name: string;
  kind: ItemKind;
  qty: number;
  amount: number | null;
  sourceText: string;
}

export interface ClerkExtractionOutput {
  customerName: string | null;
  place: string | null;
  vehicle: string | null;
  items: ClerkItemOutput[];
  statedTotal: number | null;
  paidNow: number | null;
  pending: {
    amount: number | null;
    dueText: string | null;
    sourceText: string;
  } | null;
  warranty: {
    months: number | null;
    days: number | null;
    scope: string | null;
  } | null;
  customerPhone: string | null;
  notes: string | null;
}

export interface PatchApiOutput {
  intent:
    | 'set_amount'
    | 'add_item'
    | 'remove_item'
    | 'set_pending'
    | 'set_due'
    | 'set_warranty'
    | 'set_customer'
    | 'confirm'
    | 'cancel'
    | 'repeat'
    | 'unknown';
  itemId?: string | null;
  name?: string | null;
  amount?: number | null;
  dueText?: string | null;
  months?: number | null;
  customerName?: string | null;
}
