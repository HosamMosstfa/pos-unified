import { db } from '../db/dexie';
import { supabase } from '../supabase/client';
import type { OutboxItem, OutboxTable } from '../../core/types';

let isFlushing = false;
let isPulling = false;

/** أقصى عدد محاولات قبل ما السجل يتعلم "ميت" (بيفضل ظاهر في العداد لحد ما حد يعيده). */
export const MAX_OUTBOX_RETRIES = 10;
const FLUSH_CHUNK_SIZE = 100;
const FLUSH_PAGE_SIZE = 200;
const FLUSH_MAX_ROUNDS = 10;
const PULL_PAGE_SIZE = 500;
const PULL_MAX_PAGES = 40;

/** ترتيب الرفع: الأب قبل الابن علشان الـ foreign keys. */
const TABLE_ORDER: OutboxTable[] = [
  'products',
  'customers',
  'suppliers',
  'shifts',
  'sales',
  'sale_items',
  'payments',
  'stock_movements',
  'customer_ledger',
  'sale_returns',
  'purchase_invoices',
  'supplier_ledger',
  'shift_expenses',
  'audit_logs',
];

/** لو الجدول ده فشل رفعه، الجداول اللي بتعتمد عليه بتتأجل في نفس الدورة. */
const DEPENDENTS: Partial<Record<OutboxTable, OutboxTable[]>> = {
  products: ['stock_movements', 'sale_items'],
  customers: ['customer_ledger', 'sales', 'payments'],
  suppliers: ['purchase_invoices', 'supplier_ledger'],
  shifts: ['sales', 'shift_expenses'],
  sales: ['sale_items', 'payments', 'sale_returns'],
  purchase_invoices: ['supplier_ledger'],
};

/** حقول محلية بس، مش بتتبعت للسيرفر. */
const LOCAL_ONLY_FIELDS: Partial<Record<OutboxTable, string[]>> = {
  sales: ['sync_status'],
};

/** الـ backoff في الذاكرة: لا نعيد سجل فشل قبل وقته. */
const nextAttemptAt = new Map<string, number>();

function backoffMs(retries: number): number {
  return Math.min(5 * 60_000, 2_000 * 2 ** Math.min(retries, 8));
}

function cleanPayload(
  table: OutboxTable,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const drop = LOCAL_ONLY_FIELDS[table];
  if (!drop) return payload;
  const copy = { ...payload };
  for (const key of drop) delete copy[key];
  return copy;
}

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

/** عدد السجلات اللي فشلت نهائياً وتحتاج تدخل. */
export async function countDeadOutbox(): Promise<number> {
  return db.outbox.filter((i) => i.retries >= MAX_OUTBOX_RETRIES).count();
}

/** يعيد المحاولة للسجلات الميتة (بعد إصلاح المشكلة في السيرفر مثلاً). */
export async function retryDeadOutbox(): Promise<number> {
  const dead = await db.outbox.filter((i) => i.retries >= MAX_OUTBOX_RETRIES).toArray();
  await Promise.all(dead.map((i) => db.outbox.update(i.id, { retries: 0 })));
  nextAttemptAt.clear();
  return dead.length;
}

async function markFailure(item: OutboxItem, message: string): Promise<void> {
  const retries = item.retries + 1;
  nextAttemptAt.set(item.id, Date.now() + backoffMs(retries));
  await db.outbox.update(item.id, { retries, last_error: message.slice(0, 300) });
  if (retries >= MAX_OUTBOX_RETRIES && item.table === 'sales') {
    await db.sales.update(item.record_id, { sync_status: 'failed' });
  }
}

async function markSuccess(table: OutboxTable, items: OutboxItem[]): Promise<void> {
  await db.outbox.bulkDelete(items.map((i) => i.id));
  for (const i of items) nextAttemptAt.delete(i.id);
  if (table === 'sales') {
    await db.sales
      .where('id')
      .anyOf(items.map((i) => i.record_id))
      .modify({ sync_status: 'synced' });
  }
}

/** يرفع مجموعة سجلات لجدول واحد. بيرجع true لو كلها نجحت. */
async function pushTableItems(table: OutboxTable, items: OutboxItem[]): Promise<boolean> {
  if (!supabase) return false;

  // آخر نسخة من كل سجل هي اللي بتتبعت، والسجلات الأقدم لنفس الـ id بتتمسح معاها.
  const latestByRecord = new Map<string, OutboxItem>();
  const supersededIds: string[] = [];
  for (const item of items) {
    const prev = latestByRecord.get(item.record_id);
    if (prev) supersededIds.push(prev.id);
    latestByRecord.set(item.record_id, item);
  }
  const latest = Array.from(latestByRecord.values());

  let allOk = true;
  for (let i = 0; i < latest.length; i += FLUSH_CHUNK_SIZE) {
    const chunk = latest.slice(i, i + FLUSH_CHUNK_SIZE);
    const { error } = await supabase.from(table).upsert(
      chunk.map((c) => cleanPayload(table, c.payload)),
      { onConflict: 'id' },
    );

    if (!error) {
      await markSuccess(table, chunk);
      continue;
    }

    // الدفعة فشلت: نجرب كل سجل لوحده علشان سجل واحد وحش ما يعطلش الباقي.
    for (const item of chunk) {
      const single = await supabase
        .from(table)
        .upsert([cleanPayload(table, item.payload)], { onConflict: 'id' });
      if (!single.error) {
        await markSuccess(table, [item]);
      } else {
        allOk = false;
        await markFailure(item, single.error.message);
      }
    }
  }

  if (allOk && supersededIds.length > 0) await db.outbox.bulkDelete(supersededIds);
  return allOk;
}

export async function flushOutbox(offlineSimulated = false): Promise<void> {
  if (isFlushing || offlineSimulated || !navigator.onLine || !supabase) return;

  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return;

  isFlushing = true;
  try {
    for (let round = 0; round < FLUSH_MAX_ROUNDS; round++) {
      const now = Date.now();
      const pending = (
        await db.outbox
          .orderBy('created_at')
          .limit(FLUSH_PAGE_SIZE * 3)
          .toArray()
      )
        .filter((i) => i.retries < MAX_OUTBOX_RETRIES && (nextAttemptAt.get(i.id) ?? 0) <= now)
        .slice(0, FLUSH_PAGE_SIZE);
      if (pending.length === 0) return;

      const byTable = new Map<OutboxTable, OutboxItem[]>();
      for (const item of pending) {
        const list = byTable.get(item.table) ?? [];
        list.push(item);
        byTable.set(item.table, list);
      }

      const blockedTables = new Set<OutboxTable>();
      let progressed = false;

      for (const table of TABLE_ORDER) {
        const items = byTable.get(table);
        if (!items || items.length === 0) continue;
        if (blockedTables.has(table)) continue;

        const before = await db.outbox.count();
        const ok = await pushTableItems(table, items);
        const after = await db.outbox.count();
        if (after < before) progressed = true;

        if (!ok) {
          for (const dep of DEPENDENTS[table] ?? []) blockedTables.add(dep);
        }
      }

      if (!progressed) return;
    }
  } finally {
    isFlushing = false;
  }
}

// ---------------------------------------------------------------------------
// السحب (Pull)
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

interface PullSpec {
  table: OutboxTable;
  /** عمود الوقت اللي بنمشي عليه. null = جدول صغير بيتسحب كامل كل مرة. */
  cursorColumn: string | null;
  /** الجدول المحلي في Dexie */
  local: keyof typeof db;
}

const PULL_SPECS: PullSpec[] = [
  { table: 'products', cursorColumn: 'updated_at', local: 'products' },
  { table: 'customers', cursorColumn: null, local: 'customers' },
  { table: 'suppliers', cursorColumn: null, local: 'suppliers' },
  { table: 'shifts', cursorColumn: 'opened_at', local: 'shifts' },
  { table: 'sales', cursorColumn: 'client_created_at', local: 'sales' },
  { table: 'sale_returns', cursorColumn: 'created_at', local: 'sale_returns' },
  { table: 'payments', cursorColumn: 'created_at', local: 'payments' },
  { table: 'stock_movements', cursorColumn: 'created_at', local: 'stock_movements' },
  { table: 'customer_ledger', cursorColumn: 'created_at', local: 'customer_ledger' },
  { table: 'purchase_invoices', cursorColumn: 'created_at', local: 'purchase_invoices' },
  { table: 'supplier_ledger', cursorColumn: 'created_at', local: 'supplier_ledger' },
  { table: 'shift_expenses', cursorColumn: 'created_at', local: 'shift_expenses' },
  { table: 'audit_logs', cursorColumn: 'created_at', local: 'audit_logs' },
];

function cursorKey(storeId: string, table: string): string {
  return `pos_sync_cursor_v2_${storeId}_${table}`;
}

async function fetchAllPages(
  table: OutboxTable,
  storeId: string,
  column: string | null,
  cursor: string | null,
): Promise<Row[]> {
  if (!supabase) return [];
  const rows: Row[] = [];
  let from = 0;

  for (let page = 0; page < PULL_MAX_PAGES; page++) {
    let query = supabase.from(table).select('*').eq('store_id', storeId);
    if (column) {
      if (cursor) query = query.gte(column, cursor);
      query = query.order(column, { ascending: true }).order('id', { ascending: true });
    } else {
      query = query.order('id', { ascending: true });
    }
    const { data, error } = await query.range(from, from + PULL_PAGE_SIZE - 1);
    if (error) throw new Error(`${table}: ${error.message}`);
    const batch = (data ?? []) as Row[];
    rows.push(...batch);
    if (batch.length < PULL_PAGE_SIZE) break;
    from += PULL_PAGE_SIZE;
  }
  return rows;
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
    // سجلات لسه معلّقة محلياً (تعديل أوفلاين): السحب ما يكتبش فوقها.
    const pendingItems = await db.outbox.toArray();
    const pendingIds = new Map<string, Set<string>>();
    for (const p of pendingItems) {
      const set = pendingIds.get(p.table) ?? new Set<string>();
      set.add(p.record_id);
      pendingIds.set(p.table, set);
    }
    const skipPending = (table: string, rows: Row[]) => {
      const set = pendingIds.get(table);
      return set ? rows.filter((r) => !set.has(String(r.id))) : rows;
    };

    const errors: string[] = [];
    const pulledSaleIds: string[] = [];

    for (const spec of PULL_SPECS) {
      try {
        const key = cursorKey(storeId, spec.table);
        const stored = spec.cursorColumn ? localStorage.getItem(key) : null;
        const rows = await fetchAllPages(spec.table, storeId, spec.cursorColumn, stored);
        if (rows.length === 0) continue;

        let toWrite = skipPending(spec.table, rows);
        if (spec.table === 'sales') {
          toWrite = toWrite.map((s) => ({ ...s, sync_status: 'synced' }));
          for (const s of rows) pulledSaleIds.push(String(s.id));
        }
        if (toWrite.length) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await (db[spec.local] as any).bulkPut(toWrite);
        }

        if (spec.cursorColumn) {
          // نخزن آخر قيمة اتسحبت فعلاً (مش ساعة الجهاز)، فمفيش حاجة بتتفوّت.
          const last = rows[rows.length - 1][spec.cursorColumn];
          if (typeof last === 'string') localStorage.setItem(key, last);
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }

    // بنود الفواتير: بس للفواتير اللي اتسحبت، على دفعات.
    if (supabase && pulledSaleIds.length > 0) {
      for (let i = 0; i < pulledSaleIds.length; i += 100) {
        const ids = pulledSaleIds.slice(i, i + 100);
        const { data, error } = await supabase
          .from('sale_items')
          .select('*')
          .eq('store_id', storeId)
          .in('sale_id', ids);
        if (error) {
          errors.push(`sale_items: ${error.message}`);
          continue;
        }
        const rows = skipPending('sale_items', (data ?? []) as Row[]);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (rows.length) await (db.sale_items as any).bulkPut(rows);
      }
    }

    if (errors.length > 0) {
      console.warn('pull sync errors:', errors);
    }
  } finally {
    isPulling = false;
  }
}
