import { db } from '../db/dexie';
import { supabase } from '../supabase/client';
import type { OutboxItem, OutboxTable } from '../../core/types';

let isFlushing = false;
let isPulling = false;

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

    const groupedByTable = new Map<OutboxTable, OutboxItem[]>();
    for (const item of pending) {
      const list = groupedByTable.get(item.table) ?? [];
      list.push(item);
      groupedByTable.set(item.table, list);
    }

    for (const [table, items] of groupedByTable.entries()) {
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

export async function pullDeltaFromSupabase(
  storeId: string,
  offlineSimulated = false,
): Promise<void> {
  if (isPulling || offlineSimulated || !navigator.onLine || !supabase) return;

  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return;

  isPulling = true;
  try {
    const cursorKey = `pos_last_sync_${storeId}`;
    const lastSync = localStorage.getItem(cursorKey) ?? '1970-01-01T00:00:00.000Z';
    const nextSync = new Date().toISOString();

    const [
      productsRes,
      customersRes,
      suppliersRes,
      salesRes,
      saleItemsRes,
      returnsRes,
      paymentsRes,
      movementsRes,
      custLedgerRes,
      purchaseRes,
      supLedgerRes,
      shiftsRes,
      expensesRes,
      auditsRes,
    ] = await Promise.all([
      supabase
        .from('products')
        .select('*')
        .eq('store_id', storeId)
        .gt('updated_at', lastSync)
        .limit(500),
      supabase
        .from('customers')
        .select('*')
        .eq('store_id', storeId)
        .gt('created_at', lastSync)
        .limit(500),
      supabase
        .from('suppliers')
        .select('*')
        .eq('store_id', storeId)
        .gt('created_at', lastSync)
        .limit(500),
      supabase
        .from('sales')
        .select('*')
        .eq('store_id', storeId)
        .gt('client_created_at', lastSync)
        .limit(300),
      supabase.from('sale_items').select('*').eq('store_id', storeId).limit(500),
      supabase
        .from('sale_returns')
        .select('*')
        .eq('store_id', storeId)
        .gt('created_at', lastSync)
        .limit(300),
      supabase
        .from('payments')
        .select('*')
        .eq('store_id', storeId)
        .gt('created_at', lastSync)
        .limit(500),
      supabase
        .from('stock_movements')
        .select('*')
        .eq('store_id', storeId)
        .gt('created_at', lastSync)
        .limit(500),
      supabase
        .from('customer_ledger')
        .select('*')
        .eq('store_id', storeId)
        .gt('created_at', lastSync)
        .limit(500),
      supabase
        .from('purchase_invoices')
        .select('*')
        .eq('store_id', storeId)
        .gt('created_at', lastSync)
        .limit(300),
      supabase
        .from('supplier_ledger')
        .select('*')
        .eq('store_id', storeId)
        .gt('created_at', lastSync)
        .limit(500),
      supabase
        .from('shifts')
        .select('*')
        .eq('store_id', storeId)
        .gt('opened_at', lastSync)
        .limit(200),
      supabase
        .from('shift_expenses')
        .select('*')
        .eq('store_id', storeId)
        .gt('created_at', lastSync)
        .limit(300),
      supabase
        .from('audit_logs')
        .select('*')
        .eq('store_id', storeId)
        .gt('created_at', lastSync)
        .limit(300),
    ]);

    await db.transaction(
      'rw',
      [
        db.products,
        db.customers,
        db.suppliers,
        db.sales,
        db.sale_items,
        db.sale_returns,
        db.payments,
        db.stock_movements,
        db.customer_ledger,
        db.purchase_invoices,
        db.supplier_ledger,
        db.shifts,
        db.shift_expenses,
        db.audit_logs,
      ],
      async () => {
        if (productsRes.data?.length) await db.products.bulkPut(productsRes.data);
        if (customersRes.data?.length) await db.customers.bulkPut(customersRes.data);
        if (suppliersRes.data?.length) await db.suppliers.bulkPut(suppliersRes.data);
        if (salesRes.data?.length) {
          await db.sales.bulkPut(
            salesRes.data.map((s) => ({ ...s, sync_status: 'synced' as const })),
          );
        }
        if (saleItemsRes.data?.length) await db.sale_items.bulkPut(saleItemsRes.data);
        if (returnsRes.data?.length) await db.sale_returns.bulkPut(returnsRes.data);
        if (paymentsRes.data?.length) await db.payments.bulkPut(paymentsRes.data);
        if (movementsRes.data?.length) await db.stock_movements.bulkPut(movementsRes.data);
        if (custLedgerRes.data?.length) await db.customer_ledger.bulkPut(custLedgerRes.data);
        if (purchaseRes.data?.length) await db.purchase_invoices.bulkPut(purchaseRes.data);
        if (supLedgerRes.data?.length) await db.supplier_ledger.bulkPut(supLedgerRes.data);
        if (shiftsRes.data?.length) await db.shifts.bulkPut(shiftsRes.data);
        if (expensesRes.data?.length) await db.shift_expenses.bulkPut(expensesRes.data);
        if (auditsRes.data?.length) await db.audit_logs.bulkPut(auditsRes.data);
      },
    );

    localStorage.setItem(cursorKey, nextSync);
  } finally {
    isPulling = false;
  }
}