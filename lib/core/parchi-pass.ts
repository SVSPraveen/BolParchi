import { formatDisplayDate, parseISODate } from '@/lib/core/dates';
import { formatINR } from '@/lib/core/numbers';
import type { ItemKind, Slip, Trade, WorkerSettings } from '@/lib/core/types';
import { STRINGS } from '@/lib/i18n/strings';

export interface ParchiPassPayload {
  v: 1;
  n: string; // slipNo
  b: string; // businessName
  w: string; // workerName
  p?: string; // workerPhone
  u?: string; // workerUpiId
  c: string; // customerName
  l?: string; // place/vehicle
  t: Trade;
  d: string; // formatted date
  i: Array<[string, number, number | null, ItemKind]>;
  tot: number | null;
  pd: number | null;
  pen: number | null;
  due?: string | null;
  wm?: number | null;
  wd?: number | null;
  we?: string | null;
  ws?: string | null;
}

export function buildUpiPaymentLink(params: {
  upiId?: string;
  payeeName: string;
  amount: number;
  slipNo: string;
}): string | null {
  const pa = params.upiId?.trim() ?? '';
  if (!pa || !pa.includes('@') || !Number.isFinite(params.amount) || params.amount <= 0) {
    return null;
  }
  const pn = encodeURIComponent(params.payeeName.trim() || 'BolParchi Repair');
  const tn = encodeURIComponent(`BolParchi ${params.slipNo}`);
  const am = String(Math.round(params.amount));
  return `upi://pay?pa=${encodeURIComponent(pa)}&pn=${pn}&am=${am}&cu=INR&tn=${tn}`;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let idx = 0; idx < bytes.length; idx += 1) {
    binary += String.fromCharCode(bytes[idx]!);
  }
  const b64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(token: string): Uint8Array {
  const padded = token.replace(/-/g, '+').replace(/_/g, '/');
  const mod = padded.length % 4;
  const normalized = mod === 0 ? padded : `${padded}${'='.repeat(4 - mod)}`;
  if (typeof atob === 'function') {
    const binary = atob(normalized);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(normalized, 'base64'));
}

export function encodeParchiPassHash(
  slip: Slip,
  settings?: Partial<WorkerSettings>,
): string {
  const placeParts = [slip.place, slip.vehicle].filter((x): x is string => Boolean(x));
  const payload: ParchiPassPayload = {
    v: 1,
    n: slip.slipNo ?? settings?.nextSlipNo ?? STRINGS.whatsapp.draftSlipNo,
    b: settings?.businessName?.trim() || 'BolParchi Repair',
    w: settings?.workerName?.trim() || 'Ramesh',
    ...(settings?.workerPhone?.trim() ? { p: settings.workerPhone.trim() } : {}),
    ...(settings?.workerUpiId?.trim() ? { u: settings.workerUpiId.trim() } : {}),
    c: slip.customer.name || STRINGS.spoken.defaultCustomer,
    ...(placeParts.length > 0 ? { l: placeParts.join(' · ') } : {}),
    t: slip.trade,
    d: formatDisplayDate(slip.createdAt),
    i: slip.items.map((it) => [it.name, it.qty, it.amount, it.kind]),
    tot: slip.total,
    pd: slip.paid,
    pen: slip.pending?.amount ?? null,
    ...(slip.pending?.dueDate ? { due: slip.pending.dueDate } : {}),
    ...(slip.warranty
      ? {
          wm: slip.warranty.months,
          wd: slip.warranty.days,
          we: slip.warranty.endDate,
          ws: slip.warranty.scope,
        }
      : {}),
  };

  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  return bytesToBase64Url(bytes);
}

export function decodeParchiPassHash(rawHash: string): ParchiPassPayload | null {
  const cleaned = rawHash.replace(/^#/, '').trim();
  if (!cleaned) return null;
  try {
    const bytes = base64UrlToBytes(cleaned);
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json) as Partial<ParchiPassPayload>;
    if (parsed?.v !== 1 || typeof parsed.n !== 'string' || !Array.isArray(parsed.i)) {
      return null;
    }
    return parsed as ParchiPassPayload;
  } catch {
    return null;
  }
}

export function buildParchiPassUrl(
  origin: string,
  slip: Slip,
  settings?: Partial<WorkerSettings>,
): string {
  const hash = encodeParchiPassHash(slip, settings);
  const cleanOrigin = origin.replace(/\/+$/, '');
  return `${cleanOrigin}/v#${hash}`;
}

export function buildWarrantyIcs(params: {
  slipNo: string;
  businessName: string;
  customerName: string;
  endDate: string;
  scope?: string | null;
}): string {
  const { year, month, day } = parseISODate(params.endDate);
  const dtStart = `${String(year).padStart(4, '0')}${String(month).padStart(2, '0')}${String(day).padStart(2, '0')}`;
  const summary = `${params.businessName} Warranty Expiry (${params.slipNo})`;
  const desc = [
    `Customer: ${params.customerName}`,
    `Slip: ${params.slipNo}`,
    params.scope ? `Covered part: ${params.scope}` : 'Covered repair warranty',
  ]
    .join('\\n')
    .replace(/,/g, '\\,');

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//BolParchi//Warranty Pass//EN',
    'BEGIN:VEVENT',
    `UID:bolparchi-${params.slipNo}-${dtStart}@bolparchi`,
    `DTSTART;VALUE=DATE:${dtStart}`,
    `SUMMARY:${summary}`,
    `DESCRIPTION:${desc}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

/**
 * Renders a crisp high-contrast Indian Bill-Book PNG slip onto an offscreen canvas
 * for one-tap WhatsApp / Android Web Share Sheet image sharing or offline save.
 */
export async function renderParchiPngBlob(
  slip: Slip,
  settings?: Partial<WorkerSettings>,
): Promise<Blob | null> {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  const width = 720;
  const rowCount = Math.max(1, slip.items.length);
  const height = Math.max(640, 420 + rowCount * 56);
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Carbon paper yellow card + left stamp-red binding spine
  ctx.fillStyle = '#FFF2A8';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#B3121F';
  ctx.fillRect(0, 0, 20, height);

  ctx.fillStyle = '#14329E';
  ctx.font = 'bold 34px system-ui, sans-serif';
  ctx.fillText(settings?.businessName?.trim() || 'BolParchi Repair', 48, 64);

  const slipNo = slip.slipNo ?? settings?.nextSlipNo ?? STRINGS.whatsapp.draftSlipNo;
  ctx.font = 'bold 22px system-ui, sans-serif';
  ctx.fillText(`${slipNo}  ·  ${formatDisplayDate(slip.createdAt)}`, 48, 104);

  ctx.fillStyle = '#14329E';
  ctx.font = 'bold 28px system-ui, sans-serif';
  const customer = slip.customer.name || STRINGS.spoken.defaultCustomer;
  const placeParts = [slip.place, slip.vehicle].filter((x): x is string => Boolean(x));
  ctx.fillText(
    placeParts.length > 0 ? `${customer} (${placeParts.join(' · ')})` : customer,
    48,
    158,
  );

  // Dashed divider
  ctx.strokeStyle = '#9AA3B5';
  ctx.lineWidth = 3;
  ctx.setLineDash([10, 8]);
  ctx.beginPath();
  ctx.moveTo(48, 184);
  ctx.lineTo(width - 48, 184);
  ctx.stroke();
  ctx.setLineDash([]);

  let y = 236;
  ctx.font = 'bold 26px system-ui, sans-serif';
  for (const item of slip.items) {
    const qtyLabel = item.qty > 1 ? ` x${item.qty}` : '';
    const amountLabel =
      item.amount === null
        ? '?'
        : item.kind === 'discount'
          ? `-₹${formatINR(item.amount * item.qty)}`
          : `₹${formatINR(item.amount * item.qty)}`;
    ctx.fillStyle = item.kind === 'discount' ? '#0B7A4B' : '#14329E';
    ctx.fillText(`${item.name}${qtyLabel}`, 48, y);
    const metrics = ctx.measureText(amountLabel);
    ctx.fillText(amountLabel, width - 48 - metrics.width, y);
    y += 52;
  }

  ctx.strokeStyle = '#B3121F';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(48, y + 8);
  ctx.lineTo(width - 48, y + 8);
  ctx.stroke();

  y += 58;
  ctx.fillStyle = '#14329E';
  ctx.font = 'bold 38px system-ui, sans-serif';
  ctx.fillText('TOTAL', 48, y);
  const totText = slip.total !== null ? `₹${formatINR(slip.total)}` : '?';
  const totMetrics = ctx.measureText(totText);
  ctx.fillText(totText, width - 48 - totMetrics.width, y);

  if (slip.pending && slip.pending.amount !== null) {
    y += 46;
    ctx.font = 'bold 24px system-ui, sans-serif';
    ctx.fillStyle = slip.pending.amount === 0 ? '#0B7A4B' : '#B3121F';
    const statusText =
      slip.pending.amount === 0
        ? `Poora paisa mila · ₹${formatINR(slip.total ?? 0)}`
        : `Baaki ₹${formatINR(slip.pending.amount)}${slip.pending.dueDate ? ` · ${formatDisplayDate(slip.pending.dueDate)}` : ''}`;
    ctx.fillText(statusText, 48, y);
  }

  if (slip.warranty?.endDate) {
    y += 42;
    ctx.fillStyle = '#14329E';
    ctx.font = 'bold 22px system-ui, sans-serif';
    ctx.fillText(
      `Warranty till ${formatDisplayDate(slip.warranty.endDate)}${slip.warranty.scope ? ` (${slip.warranty.scope})` : ''}`,
      48,
      y,
    );
  }

  ctx.fillStyle = '#475569';
  ctx.font = 'bold 18px system-ui, sans-serif';
  ctx.fillText(`BolParchi · Bol do. Parchi ready. — ${settings?.workerName ?? 'Ramesh'}`, 48, height - 32);

  return new Promise<Blob | null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/png');
  });
}

