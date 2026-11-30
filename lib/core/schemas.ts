import { z } from 'zod';

export const TradeSchema = z.enum([
  'ac',
  'electrician',
  'plumber',
  'carpenter',
  'bike',
  'other',
]);

export const GlossaryTradeIdSchema = z.enum([
  'generic',
  'ac',
  'electrician',
  'plumber',
  'carpenter',
  'bike',
  'other',
]);

export const ItemKindSchema = z.enum([
  'part',
  'labor',
  'consumable',
  'discount',
  'other',
]);

export const FlagSchema = z.enum([
  'missing_price',
  'amount_not_in_transcript',
  'out_of_typical_range',
  'possible_magnitude_slip',
  'total_conflict',
  'pending_gt_total',
  'low_confidence',
  'duplicate_amount',
]);

export const NumberRoleSchema = z.enum([
  'money',
  'duration',
  'date',
  'qty',
  'unknown',
]);

export const NumberSpanSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  rawText: z.string(),
  value: z.number(),
  role: NumberRoleSchema,
});

export const EntityCandidateSchema = z.object({
  canonical: z.string(),
  kind: ItemKindSchema,
  trade: GlossaryTradeIdSchema,
  score: z.number().min(0).max(1),
  matchType: z.enum(['exact', 'normalized', 'fuzzy', 'phonetic']),
});

export const EntitySchema = EntityCandidateSchema.extend({
  heardAs: z.string(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  alternatives: z.array(EntityCandidateSchema).optional(),
});

export const CleanedTranscriptSchema = z.object({
  text: z.string(),
  numberSpans: z.array(NumberSpanSchema),
  entities: z.array(EntitySchema),
  quality: z.number().min(0).max(1),
  needsRepeat: z.boolean(),
});

export const LineItemSchema = z.object({
  id: z.string().min(1),
  kind: ItemKindSchema,
  name: z.string().min(1),
  heardAs: z.string().optional(),
  sourceText: z.string().optional(),
  qty: z.number().int().positive(),
  amount: z.number().int().nullable(),
  confirmedAmount: z.number().int().optional(),
  flags: z.array(FlagSchema),
});

export const PendingPaymentSchema = z.object({
  amount: z.number().int().nullable(),
  dueDate: z.string().nullable(),
  dueText: z.string().optional(),
  derived: z.boolean().optional(),
  sourceText: z.string().optional(),
});

export const WarrantyInfoSchema = z.object({
  months: z.number().int().nullable(),
  days: z.number().int().nullable(),
  endDate: z.string().nullable(),
  scope: z.string().nullable(),
});

export const SlipSchema = z.object({
  id: z.string().min(1),
  slipNo: z.string().optional(),
  status: z.enum(['draft', 'needs_input', 'confirmed', 'sent']),
  createdAt: z.string(),
  updatedAt: z.string(),
  lockedAt: z.string().optional(),
  trade: TradeSchema,
  customer: z.object({
    name: z.string().nullable(),
    phone: z.string().nullable(),
  }),
  place: z.string().nullable(),
  vehicle: z.string().nullable(),
  items: z.array(LineItemSchema),
  statedTotal: z.number().int().nullable(),
  total: z.number().int().nullable(),
  totalDerived: z.boolean(),
  paid: z.number().int().nullable(),
  paidNow: z.number().int().nullable().optional(),
  pending: PendingPaymentSchema.nullable(),
  warranty: WarrantyInfoSchema.nullable(),
  notes: z.string().nullable().optional(),
  flags: z.array(FlagSchema),
  transcript: z.object({
    raw: z.string(),
    clean: z.string(),
    provider: z.string(),
    lang: z.string().optional(),
    quality: z.number().min(0).max(1),
  }),
  audioId: z.string().optional(),
  sync: z.enum(['local_only', 'queued', 'synced']),
  whatsappLink: z.string().optional(),
});

export const ExtractedSlipSchema = SlipSchema.partial().extend({
  missingFields: z.array(z.string()),
  paidNow: z.number().int().nullable().optional(),
  notes: z.string().nullable().optional(),
});

export const QuestionTypeSchema = z.enum([
  'missing_price',
  'total_conflict',
  'pending_gt_total',
  'magnitude_slip',
  'out_of_typical_range',
  'invalid_total',
  'ambiguous_item',
]);

export const QuestionSchema = z.object({
  id: z.string().min(1),
  type: QuestionTypeSchema,
  itemId: z.string().optional(),
  item: z.string().optional(),
  display: z.string(),
  tts: z.string(),
  chips: z.array(z.string()),
  suggestedAmount: z.number().int().optional(),
  impliedAmount: z.number().int().optional(),
});

export const ClerkItemOutputSchema = z.object({
  name: z.string(),
  kind: ItemKindSchema,
  qty: z.number().int().positive(),
  amount: z.number().int().nullable(),
  sourceText: z.string(),
});

export const ClerkExtractionSchema = z.object({
  customerName: z.string().nullable(),
  place: z.string().nullable(),
  vehicle: z.string().nullable(),
  items: z.array(ClerkItemOutputSchema),
  statedTotal: z.number().int().nullable(),
  paidNow: z.number().int().nullable(),
  pending: z
    .object({
      amount: z.number().int().nullable(),
      dueText: z.string().nullable(),
      sourceText: z.string(),
    })
    .nullable(),
  warranty: z
    .object({
      months: z.number().int().nullable(),
      days: z.number().int().nullable(),
      scope: z.string().nullable(),
    })
    .nullable(),
  customerPhone: z.string().nullable(),
  notes: z.string().nullable(),
});

export const PatchApiSchema = z.object({
  intent: z.enum([
    'set_amount',
    'add_item',
    'remove_item',
    'set_pending',
    'set_due',
    'set_warranty',
    'set_customer',
    'confirm',
    'cancel',
    'repeat',
    'unknown',
  ]),
  itemId: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  amount: z.number().int().nullable().optional(),
  dueText: z.string().nullable().optional(),
  months: z.number().int().nullable().optional(),
  customerName: z.string().nullable().optional(),
});
