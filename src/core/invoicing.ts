import { db } from '../infrastructure/db/dexie';
import { calculateVatPiasters } from './taxAndQr';
import { getActiveCurrency, snapPiasters } from './money';

export function getDeviceCode(): string {
  const key = 'pos_device_code_v1';
  try {
    const existing = localStorage.getItem(key);
    if (existing && /^[A-Z0-9]{4}$/.test(existing)) return existing;
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = crypto.getRandomValues(new Uint8Array(4));
    const code = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
    localStorage.setItem(key, code);
    return code;
  } catch {
    return 'DEV0';
  }
}

export function formatInvoiceRef(sale: { id: string; invoice_no?: string | null }): string {
  return sale.invoice_no ? sale.invoice_no : `#${sale.id.slice(0, 8).toUpperCase()}`;
}

export async function reserveInvoiceNumber(storeId: string): Promise<string> {
  const id = `${storeId}:invoice`;
  const row = await db.counters.get(id);
  const next = (row?.value ?? 0) + 1;
  await db.counters.put({ id, value: next });
  return `${getDeviceCode()}-${String(next).padStart(6, '0')}`;
}

export interface TaxLineInput {
  id: string;
  pricePiasters: number;
  qty: number;
  vatPercent?: number | null;
}

export interface TaxLineResult {
  id: string;
  grossPiasters: number;
  discountShare: number;
  netPiasters: number;
  vatPercent: number;
  vatPiasters: number;
  totalPiasters: number;
}

export interface CartTaxResult {
  lines: TaxLineResult[];
  subtotalPiasters: number;
  discountPiasters: number;
  vatPiasters: number;
  grandTotalPiasters: number;
  byRate: { percent: number; vatPiasters: number }[];
}

export function computeCartTax(
  inputs: TaxLineInput[],
  discountPiasters: number,
  defaultVatPercent: number,
  vatIncludedInPrice: boolean,
): CartTaxResult {
  const currency = getActiveCurrency();
  const stepUnit = currency === 'EGP' ? 25 : 1;

  const grosses = inputs.map((l) => snapPiasters(l.pricePiasters * l.qty, currency));
  const subtotal = grosses.reduce((a, b) => a + b, 0);
  const discount = Math.min(Math.max(0, snapPiasters(discountPiasters, currency)), subtotal);

  const subtotalSteps = Math.round(subtotal / stepUnit);
  const discountSteps = Math.round(discount / stepUnit);
  const grossSteps = grosses.map((g) => Math.round(g / stepUnit));

  const shareSteps: number[] = grossSteps.map((gs) =>
    subtotalSteps > 0 ? Math.floor((gs * discountSteps) / subtotalSteps) : 0,
  );
  let remainderSteps = discountSteps - shareSteps.reduce((a, b) => a + b, 0);
  for (let i = shareSteps.length - 1; i >= 0 && remainderSteps > 0; i--) {
    const room = grossSteps[i] - shareSteps[i];
    const add = Math.min(room, remainderSteps);
    shareSteps[i] += add;
    remainderSteps -= add;
  }

  const rateTotals = new Map<number, number>();
  let vatTotal = 0;
  let grandTotal = 0;
  const lines: TaxLineResult[] = inputs.map((l, i) => {
    const percent =
      l.vatPercent === null || l.vatPercent === undefined ? defaultVatPercent : l.vatPercent;
    const discountShare = shareSteps[i] * stepUnit;
    const net = grosses[i] - discountShare;
    const calc = calculateVatPiasters(net, percent, vatIncludedInPrice);
    const lineVat = snapPiasters(calc.vatPiasters, currency);
    const lineTotal = vatIncludedInPrice ? net : net + lineVat;

    vatTotal += lineVat;
    grandTotal += lineTotal;
    if (lineVat > 0) {
      rateTotals.set(percent, (rateTotals.get(percent) ?? 0) + lineVat);
    }
    return {
      id: l.id,
      grossPiasters: grosses[i],
      discountShare,
      netPiasters: net,
      vatPercent: percent,
      vatPiasters: lineVat,
      totalPiasters: lineTotal,
    };
  });

  return {
    lines,
    subtotalPiasters: subtotal,
    discountPiasters: discount,
    vatPiasters: vatTotal,
    grandTotalPiasters: grandTotal,
    byRate: Array.from(rateTotals, ([percent, vatPiasters]) => ({ percent, vatPiasters })).sort(
      (a, b) => a.percent - b.percent,
    ),
  };
}
