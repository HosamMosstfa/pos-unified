import { downloadCsvFile } from './exportCsv';
import { formatMoney } from './money';
import type { CurrencyCode, Product, StockMovement } from './types';

export type InventoryStockFilter = 'all' | 'low' | 'out' | 'expiring';

export interface InventoryValuationSummary {
  totalSkus: number;
  activeSkus: number;
  totalUnits: number;
  totalCostValuePiasters: number;
  totalRetailValuePiasters: number;
  potentialProfitPiasters: number;
  lowStockCount: number;
  outOfStockCount: number;
  expiredCount: number;
  expiringSoonCount: number;
}

export interface StocktakeDraftLine {
  product: Product;
  systemStock: number;
  countedStock: number;
  variance: number;
  varianceCostPiasters: number;
}

export function getProductExpiryDate(product: Product): string | undefined {
  return product.nearest_expiry_date ?? product.expiry_date;
}

export function getProductExpiryStatus(
  product: Product,
  todayIso: string,
  soonCutoffIso: string,
): 'none' | 'expired' | 'soon' | 'ok' {
  const expiry = getProductExpiryDate(product);
  if (!expiry) return 'none';
  if (expiry < todayIso) return 'expired';
  if (expiry <= soonCutoffIso) return 'soon';
  return 'ok';
}

export function calculateInventoryValuation(
  products: Product[],
  stockMap: Record<string, number>,
  todayIso: string,
  soonCutoffIso: string,
): InventoryValuationSummary {
  let activeSkus = 0;
  let totalUnits = 0;
  let totalCostValuePiasters = 0;
  let totalRetailValuePiasters = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;
  let expiredCount = 0;
  let expiringSoonCount = 0;

  for (const product of products) {
    const isActive = product.is_active !== false;
    if (isActive) activeSkus += 1;

    const rawStock = stockMap[product.id] ?? 0;
    const positiveStock = Math.max(0, rawStock);

    totalUnits = Number((totalUnits + positiveStock).toFixed(3));
    totalCostValuePiasters += Math.round(positiveStock * product.cost_piasters);
    totalRetailValuePiasters += Math.round(positiveStock * product.price_piasters);

    if (isActive) {
      if (rawStock <= 0) {
        outOfStockCount += 1;
      } else if (rawStock <= product.min_stock) {
        lowStockCount += 1;
      }

      const expStatus = getProductExpiryStatus(product, todayIso, soonCutoffIso);
      if (expStatus === 'expired') expiredCount += 1;
      else if (expStatus === 'soon') expiringSoonCount += 1;
    }
  }

  return {
    totalSkus: products.length,
    activeSkus,
    totalUnits,
    totalCostValuePiasters,
    totalRetailValuePiasters,
    potentialProfitPiasters: Math.max(0, totalRetailValuePiasters - totalCostValuePiasters),
    lowStockCount,
    outOfStockCount,
    expiredCount,
    expiringSoonCount,
  };
}

export function matchesInventoryFilter(
  product: Product,
  stock: number,
  filter: InventoryStockFilter,
  todayIso: string,
  soonCutoffIso: string,
): boolean {
  if (filter === 'all') return true;
  if (filter === 'out') return stock <= 0;
  if (filter === 'low') return stock > 0 && stock <= product.min_stock;
  const expStatus = getProductExpiryStatus(product, todayIso, soonCutoffIso);
  return expStatus === 'expired' || expStatus === 'soon';
}

export function buildStocktakeMovements(params: {
  storeId: string;
  lines: StocktakeDraftLine[];
  note?: string;
  createdAt?: string;
}): StockMovement[] {
  const timestamp = params.createdAt ?? new Date().toISOString();
  const baseNote = params.note?.trim();

  return params.lines
    .filter((line) => Number.isFinite(line.variance) && line.variance !== 0)
    .map((line) => {
      const delta = Number(line.variance.toFixed(3));
      const autoLabel =
        delta > 0
          ? `جرد فعلي: زيادة (+${delta}) — الفعلي ${line.countedStock} بدلاً من ${line.systemStock}`
          : `جرد فعلي: عجز (${delta}) — الفعلي ${line.countedStock} بدلاً من ${line.systemStock}`;

      return {
        id: crypto.randomUUID(),
        store_id: params.storeId,
        product_id: line.product.id,
        type: 'adjustment',
        qty_delta: delta,
        note: baseNote ? `${baseNote} | ${autoLabel}` : autoLabel,
        created_at: timestamp,
      };
    });
}

export function exportInventoryCsv(params: {
  products: Product[];
  stockMap: Record<string, number>;
  currencyCode: CurrencyCode;
  filename?: string;
}): void {
  const dateTag = new Date().toISOString().slice(0, 10);
  downloadCsvFile(
    params.filename ?? `inventory-valuation-${dateTag}.csv`,
    [
      'اسم الصنف',
      'التصنيف',
      'الباركود',
      'الرصيد الحالي',
      'حد الطلب',
      'تكلفة الوحدة',
      'قيمة المخزون بالتكلفة',
      'سعر البيع',
      'قيمة المخزون بسعر البيع',
      'تاريخ الصلاحية',
    ],
    params.products.map((p) => {
      const stock = params.stockMap[p.id] ?? 0;
      const positive = Math.max(0, stock);
      return [
        p.name,
        p.category,
        p.barcode,
        stock,
        p.min_stock,
        formatMoney(p.cost_piasters, params.currencyCode),
        formatMoney(Math.round(positive * p.cost_piasters), params.currencyCode),
        formatMoney(p.price_piasters, params.currencyCode),
        formatMoney(Math.round(positive * p.price_piasters), params.currencyCode),
        getProductExpiryDate(p) ?? '',
      ];
    }),
  );
}
