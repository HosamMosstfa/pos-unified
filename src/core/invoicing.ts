import { db } from '../infrastructure/db/dexie';
import { calculateVatPiasters } from './taxAndQr';

/** كود قصير ثابت لكل جهاز، علشان أرقام الفواتير ما تتصادمش بين جهازين أوفلاين. */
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

/** المرجع اللي بيظهر للفاتورة: الرقم المتسلسل لو موجود، وإلا أول حروف من الـ id. */
export function formatInvoiceRef(sale: { id: string; invoice_no?: string | null }): string {
  return sale.invoice_no ? sale.invoice_no : `#${sale.id.slice(0, 8).toUpperCase()}`;
}

/**
 * يحجز رقم الفاتورة التالي. لازم يتنادى جوه نفس transaction بتاعة حفظ الفاتورة
 * (ومعاها جدول db.counters) علشان الرقم يتحجز ويتحفظ مع بعض، فمفيش فجوات.
 * الشكل: <كود الجهاز>-<رقم متسلسل 6 خانات> مثل K7QM-000042.
 * كل جهاز له تسلسل خاص به بدون فجوات.
 */
export async function reserveInvoiceNumber(storeId: string): Promise<string> {
  const id = `${storeId}:invoice`;
  const row = await db.counters.get(id);
  const next = (row?.value ?? 0) + 1;
  await db.counters.put({ id, value: next });
  return `${getDeviceCode()}-${String(next).padStart(6, '0')}`;
}

export interface TaxLineInput {
  id: string;
  /** سعر الوحدة بالقروش بعد تسعير الجملة/الكرتونة */
  pricePiasters: number;
  qty: number;
  /** نسبة ضريبة الصنف. null/undefined = النسبة العامة. 0 = معفي. */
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
  /** تجميع الضريبة حسب النسبة، للعرض على الإيصال */
  byRate: { percent: number; vatPiasters: number }[];
}

/**
 * حساب الضريبة لكل صنف بنسبته. الخصم بيتوزع على السطور بنسبة قيمة كل سطر
 * (والباقي من القروش على آخر سطر)، وبعدين الضريبة تتحسب على صافي كل سطر.
 */
export function computeCartTax(
  inputs: TaxLineInput[],
  discountPiasters: number,
  defaultVatPercent: number,
  vatIncludedInPrice: boolean,
): CartTaxResult {
  const grosses = inputs.map((l) => Math.round(l.pricePiasters * l.qty));
  const subtotal = grosses.reduce((a, b) => a + b, 0);
  const discount = Math.min(Math.max(0, Math.round(discountPiasters)), subtotal);

  const shares: number[] = grosses.map((g) =>
    subtotal > 0 ? Math.floor((g * discount) / subtotal) : 0,
  );
  let remainder = discount - shares.reduce((a, b) => a + b, 0);
  for (let i = shares.length - 1; i >= 0 && remainder > 0; i--) {
    const room = grosses[i] - shares[i];
    const add = Math.min(room, remainder);
    shares[i] += add;
    remainder -= add;
  }

  const rateTotals = new Map<number, number>();
  let vatTotal = 0;
  let grandTotal = 0;
  const lines: TaxLineResult[] = inputs.map((l, i) => {
    const percent =
      l.vatPercent === null || l.vatPercent === undefined ? defaultVatPercent : l.vatPercent;
    const net = grosses[i] - shares[i];
    const calc = calculateVatPiasters(net, percent, vatIncludedInPrice);
    vatTotal += calc.vatPiasters;
    grandTotal += calc.grandTotalPiasters;
    if (calc.vatPiasters > 0) {
      rateTotals.set(percent, (rateTotals.get(percent) ?? 0) + calc.vatPiasters);
    }
    return {
      id: l.id,
      grossPiasters: grosses[i],
      discountShare: shares[i],
      netPiasters: net,
      vatPercent: percent,
      vatPiasters: calc.vatPiasters,
      totalPiasters: calc.grandTotalPiasters,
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
