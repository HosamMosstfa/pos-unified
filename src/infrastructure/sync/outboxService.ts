import { db } from '../db/dexie';
import { supabase } from '../supabase/client';
import type { OutboxItem, OutboxTable } from '../../core/types';

let isFlushing = false;

export async function enqueueOutbox(
  table: OutboxTable,
  recordId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const item: OutboxItem = {
    id: crypto.randomUUID(),
    table,
    record_id: recordId,
    payload,
    created_at: new Date().toISOString(),
    retries: 0,
  };
  await db.outbox.put(item);
}

export async function flushOutbox(offlineSimulated = false): Promise<void> {
  if (isFlushing || offlineSimulated || !navigator.onLine || !supabase) return;

  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return;

  isFlushing = true;
  try {
    const pending = await db.outbox.orderBy('created_at').limit(200).toArray();
    if (pending.length === 0) return;

    // تجميع العمليات حسب الجدول لتنفيذ Bulk Upsert بدلاً من طلبات فردية متتالية
    const groupedByTable = new Map<OutboxTable, OutboxItem[]>();
    for (const item of pending) {
      const list = groupedByTable.get(item.table) ?? [];
      list.push(item);
      groupedByTable.set(item.table, list);
    }

    for (const [table, items] of groupedByTable.entries()) {
      // إزالة التكرار لنفس السجل والاحتفاظ بأحدث نسخة فقط
      const latestByRecord = new Map<string, Record<string, unknown>>();
      for (const item of items) {
        latestByRecord.set(item.record_id, item.payload);
      }

      const payloads = Array.from(latestByRecord.values());
      const { error } = await supabase.from(table).upsert(payloads, { onConflict: 'id' });

      if (!error) {
        await db.outbox.bulkDelete(items.map((i) => i.id));
        if (table === 'sales') {
          const saleIds = Array.from(latestByRecord.keys());
          await db.sales.where('id').anyOf(saleIds).modify({ sync_status: 'synced' });
        }
      } else {
        await Promise.all(
          items.map((item) =>
            db.outbox.update(item.id, {
              retries: item.retries + 1,
              last_error: error.message,
            }),
          ),
        );
      }
    }
  } finally {
    isFlushing = false;
  }
}

/**
 * سحب تفاضلي (Delta Pull) يجلب البيانات المحدثة فقط منذ آخر مزامنة وبالتوازي
 */
export async function pullDeltaFromSupabase(storeId: string): Promise<void> {
  if (!navigator.onLine || !supabase) return;

  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return;

  const cursorKey = `pos_last_sync_${storeId}`;
  const lastSync = localStorage.getItem(cursorKey) ?? '1970-01-01T00:00:00.000Z';
  const nextSync = new Date().toISOString();

  const [productsRes, customersRes, suppliersRes, salesRes, returnsRes] = await Promise.all([
    supabase
      .from('products')
      .select(
        'id,store_id,name,category,barcode,cost_piasters,price_piasters,min_stock,is_active,updated_at',
      )
      .eq('store_id', storeId)
      .gt('updated_at', lastSync)
      .limit(500),
    supabase
      .from('customers')
      .select('id,store_id,name,phone,credit_limit_piasters,notes,created_at')
      .eq('store_id', storeId)
      .gt('created_at', lastSync)
      .limit(500),
    supabase
      .from('suppliers')
      .select('id,store_id,name,phone,company_name,notes,created_at')
      .eq('store_id', storeId)
      .gt('created_at', lastSync)
      .limit(500),
    supabase
      .from('sales')
      .select(
        'id,store_id,shift_id,customer_id,payment_method,subtotal_piasters,discount_piasters,total_piasters,client_created_at',
      )
      .eq('store_id', storeId)
      .gt('client_created_at', lastSync)
      .order('client_created_at', { ascending: false })
      .limit(200),
    supabase
      .from('sale_returns')
      .select(
        'id,store_id,sale_id,shift_id,customer_id,refund_method,return_total_piasters,exchange_sale_id,net_difference_piasters,items,note,created_at',
      )
      .eq('store_id', storeId)
      .gt('created_at', lastSync)
      .order('created_at', { ascending: false })
      .limit(200),
  ]);

  await db.transaction(
    'rw',
    [db.products, db.customers, db.suppliers, db.sales, db.sale_returns],
    async () => {
      if (productsRes.data?.length) await db.products.bulkPut(productsRes.data);
      if (customersRes.data?.length) await db.customers.bulkPut(customersRes.data);
      if (suppliersRes.data?.length) await db.suppliers.bulkPut(suppliersRes.data);
      if (salesRes.data?.length) {
        await db.sales.bulkPut(
          salesRes.data.map((s) => ({ ...s, sync_status: 'synced' as const })),
        );
      }
      if (returnsRes.data?.length) await db.sale_returns.bulkPut(returnsRes.data);
    },
  );

  localStorage.setItem(cursorKey, nextSync);
}
