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

/** حقول محلية بس، مش بتتبعت للسيرفر. التكلفة في بنود الفاتورة بيحسبها السيرفر. */
const LOCAL_ONLY_FIELDS: Partial<Record<OutboxTable, string[]>> = {
  sales: ['sync_status'],
  sale_items: ['cost_piasters'],
};

/** جداول بتتضاف بس: لو السجل موجود على السيرفر بنتجاهله (ON CONFLICT DO NOTHING). */
const APPEND_ONLY: ReadonlySet<OutboxTable> = new Set<OutboxTable>([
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
]);

/** يبعت مجموعة صفوف لجدول واحد بالطريقة الصح حسب نوعه. */
async function sendRows(
  table: OutboxTable,
  rows: Record<string, unknown>[],
): Promise<{ message: string } | null> {
  if (!supabase) return { message: 'Supabase not configured' };
  if (table === 'products') {
    const { error } = await supabase.rpc('upsert_products', { p_rows: rows });
    return error ? { message: error.message } : null;
  }
  const { error } = await supabase
    .from(table)
    .upsert(
      rows,
      APPEND_ONLY.has(table) ? { onConflict: 'id', ignoreDuplicates: true } : { onConflict: 'id' },
    );
  return error ? { message: error.message } : null;
}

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
    const error = await sendRows(
      table,
      chunk.map((c) => cleanPayload(table, c.payload)),
    );

    if (!error) {
      await markSuccess(table, chunk);
      continue;
    }

    // الدفعة فشلت: نجرب كل سجل لوحده علشان سجل واحد وحش ما يعطلش الباقي.
    for (const item of chunk) {
      const singleError = await sendRows(table, [cleanPayload(table, item.payload)]);
      if (!singleError) {
        await markSuccess(table, [item]);
      } else {
        allOk = false;
        await markFailure(item, singleError.message);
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
// المؤشر على synced_at (وقت السيرفر) + id، مش على وقت الجهاز.
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

interface PullSpec {
  table: OutboxTable;
  /** الجدول المحلي في Dexie */
  local: keyof typeof db;
}

const PULL_SPECS: PullSpec[] = [
  { table: 'products', local: 'products' },
  { table: 'customers', local: 'customers' },
  { table: 'suppliers', local: 'suppliers' },
  { table: 'shifts', local: 'shifts' },
  { table: 'sales', local: 'sales' },
  { table: 'sale_items', local: 'sale_items' },
  { table: 'sale_returns', local: 'sale_returns' },
  { table: 'payments', local: 'payments' },
  { table: 'stock_movements', local: 'stock_movements' },
  { table: 'customer_ledger', local: 'customer_ledger' },
  { table: 'purchase_invoices', local: 'purchase_invoices' },
  { table: 'supplier_ledger', local: 'supplier_ledger' },
  { table: 'shift_expenses', local: 'shift_expenses' },
  { table: 'audit_logs', local: 'audit_logs' },
];

/** أعمدة الأصناف المسموحة للكاشير (من غير التكلفة). */
const PRODUCT_PUBLIC_COLUMNS =
  'id,store_id,name,category,barcode,price_piasters,wholesale_price_piasters,wholesale_min_qty,' +
  'unit_name,pack_name,pack_barcode,pack_size,pack_price_piasters,expiry_date,' +
  'nearest_expiry_date,min_stock,is_active,vat_percent,sub_items,updated_at,synced_at';

interface Cursor {
  syncedAt: string | null;
  id: string | null;
}

function cursorKey(storeId: string, table: string): string {
  return `pos_sync_cursor_v3_${storeId}_${table}`;
}

function readCursor(key: string): Cursor {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { syncedAt: null, id: null };
    const parsed = JSON.parse(raw) as Cursor;
    return { syncedAt: parsed.syncedAt ?? null, id: parsed.id ?? null };
  } catch {
    return { syncedAt: null, id: null };
  }
}

const roleCache = new Map<string, string>();

async function getMyRole(storeId: string, userId: string): Promise<string | null> {
  const cacheKey = `${storeId}:${userId}`;
  const cached = roleCache.get(cacheKey);
  if (cached) return cached;
  if (!supabase) return null;
  const { data } = await supabase
    .from('store_members')
    .select('role')
    .eq('store_id', storeId)
    .eq('user_id', userId)
    .maybeSingle();
  const role = (data?.role as string | undefined) ?? null;
  if (role) roleCache.set(cacheKey, role);
  return role;
}

/** يسحب صفحة واحدة بعد المؤشر، مرتبة بـ (synced_at, id). */
async function fetchPage(
  table: OutboxTable,
  storeId: string,
  cursor: Cursor,
  canReadCost: boolean,
): Promise<Row[]> {
  if (!supabase) return [];

  if (table === 'products' && canReadCost) {
    const { data, error } = await supabase.rpc('get_products_with_cost', {
      p_store_id: storeId,
      p_since: cursor.syncedAt ?? '-infinity',
      p_after_id: cursor.id,
    });
    if (error) throw new Error(`products: ${error.message}`);
    return (data ?? []) as Row[];
  }

  let query = supabase
    .from(table)
    .select(table === 'products' ? PRODUCT_PUBLIC_COLUMNS : '*')
    .eq('store_id', storeId);
  if (cursor.syncedAt) {
    query = cursor.id
      ? query.or(
          `synced_at.gt.${cursor.syncedAt},and(synced_at.eq.${cursor.syncedAt},id.gt.${cursor.id})`,
        )
      : query.gt('synced_at', cursor.syncedAt);
  }
  const { data, error } = await query
    .order('synced_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(PULL_PAGE_SIZE);
  if (error) throw new Error(`${table}: ${error.message}`);
  return (data ?? []) as unknown as Row[];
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
    const role = await getMyRole(storeId, session.user.id);
    if (!role) return;
    const canReadCost = role === 'owner' || role === 'manager';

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

    for (const spec of PULL_SPECS) {
      try {
        const key = cursorKey(storeId, spec.table);
        let cursor = readCursor(key);

        for (let page = 0; page < PULL_MAX_PAGES; page++) {
          const rows = await fetchPage(spec.table, storeId, cursor, canReadCost);
          if (rows.length === 0) break;

          let toWrite = skipPending(spec.table, rows);
          if (spec.table === 'sales') {
            toWrite = toWrite.map((s) => ({ ...s, sync_status: 'synced' }));
          }
          if (toWrite.length) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            await (db[spec.local] as any).bulkPut(toWrite);
          }

          const last = rows[rows.length - 1];
          const lastSynced = last.synced_at;
          if (typeof lastSynced !== 'string') break;
          cursor = { syncedAt: lastSynced, id: String(last.id) };
          // نخزن آخر قيمة اتسحبت فعلاً من السيرفر (مش ساعة الجهاز)، فمفيش حاجة بتتفوّت.
          localStorage.setItem(key, JSON.stringify(cursor));

          if (rows.length < PULL_PAGE_SIZE) break;
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }

    if (errors.length > 0) {
      console.warn('pull sync errors:', errors);
    }
  } finally {
    isPulling = false;
  }
}

/** فرق ساعة الجهاز عن السيرفر بالمللي ثانية (موجب = الجهاز متقدم). null لو مش متاح. */
export async function getClockSkewMs(): Promise<number | null> {
  if (!supabase || !navigator.onLine) return null;
  const started = Date.now();
  const { data, error } = await supabase.rpc('get_server_time');
  if (error || typeof data !== 'string') return null;
  const finished = Date.now();
  const deviceMid = (started + finished) / 2;
  return deviceMid - new Date(data).getTime();
}
