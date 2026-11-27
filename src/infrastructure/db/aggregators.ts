import Dexie from 'dexie';
import { db } from './dexie';

/**
 * يحسب رصيد المخزون لمجموعة محددة من الأصناف (مثلاً الـ 15 صنف المعروضة في الصفحة الحالية فقط)
 * بدلاً من تحميل جدول حركات المخزون بالكامل في الذاكرة.
 */
export async function getStockMapForProductIds(
  storeId: string,
  productIds: string[],
): Promise<Record<string, number>> {
  const stockMap: Record<string, number> = {};
  if (productIds.length === 0) return stockMap;

  const uniqueIds = Array.from(new Set(productIds));
  for (const id of uniqueIds) {
    stockMap[id] = 0;
  }

  const tuples: [string, string][] = uniqueIds.map((pid) => [storeId, pid]);
  await db.stock_movements
    .where('[store_id+product_id]')
    .anyOf(tuples)
    .each((mv) => {
      stockMap[mv.product_id] = (stockMap[mv.product_id] ?? 0) + mv.qty_delta;
    });

  return stockMap;
}

/**
 * يحسب رصيد المخزون لصنف واحد فقط (مفيد عند مسح الباركود في الكاشير)
 */
export async function getSingleProductStock(storeId: string, productId: string): Promise<number> {
  let total = 0;
  await db.stock_movements
    .where('[store_id+product_id]')
    .equals([storeId, productId])
    .each((mv) => {
      total += mv.qty_delta;
    });
  return total;
}

/**
 * يحسب رصيد المديونية لعميل واحد فقط عبر الفهرس المركب
 */
export async function getCustomerDebt(storeId: string, customerId: string): Promise<number> {
  let debt = 0;
  await db.customer_ledger
    .where('[store_id+customer_id+created_at]')
    .between([storeId, customerId, Dexie.minKey], [storeId, customerId, Dexie.maxKey])
    .each((entry) => {
      debt += entry.type === 'debit' ? entry.amount_piasters : -entry.amount_piasters;
    });
  return debt;
}

/**
 * يمر بمؤشر خفيف (Cursor) لحساب إجمالي ديون العملاء دون تخزين مصفوفة القيود في الذاكرة
 */
export async function getAllCustomersDebtSummary(storeId: string): Promise<{
  debtByCustomer: Record<string, number>;
  totalReceivables: number;
}> {
  const debtByCustomer: Record<string, number> = {};
  await db.customer_ledger
    .where('store_id')
    .equals(storeId)
    .each((entry) => {
      const delta = entry.type === 'debit' ? entry.amount_piasters : -entry.amount_piasters;
      debtByCustomer[entry.customer_id] = (debtByCustomer[entry.customer_id] ?? 0) + delta;
    });

  const totalReceivables = Object.values(debtByCustomer).reduce(
    (sum, val) => sum + Math.max(0, val),
    0,
  );

  return { debtByCustomer, totalReceivables };
}
