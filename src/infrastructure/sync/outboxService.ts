import { db } from '../db/dexie';
import { supabase, isSupabaseConfigured } from '../supabase/client';
import type { OutboxItem, OutboxTable } from '../../core/types';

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

let isFlushing = false;

export async function flushOutbox(forceOfflineSimulation = false): Promise<{
  syncedCount: number;
  remainingCount: number;
}> {
  if (isFlushing) {
    const remaining = await db.outbox.count();
    return { syncedCount: 0, remainingCount: remaining };
  }

  if (forceOfflineSimulation || !navigator.onLine) {
    const remaining = await db.outbox.count();
    return { syncedCount: 0, remainingCount: remaining };
  }

  isFlushing = true;
  let syncedCount = 0;

  try {
    const pendingItems = await db.outbox.orderBy('created_at').toArray();

    for (const item of pendingItems) {
      if (forceOfflineSimulation || !navigator.onLine) break;

      if (isSupabaseConfigured && supabase) {
        const { data: sessionData } = await supabase.auth.getSession();
        if (!sessionData.session) {
          break;
        }

        const cleanPayload = { ...item.payload };
        delete cleanPayload.sync_status;

        const { error } = await supabase
          .from(item.table)
          .upsert(cleanPayload, { onConflict: 'id', ignoreDuplicates: true });

        if (error) {
          await db.outbox.update(item.id, {
            retries: item.retries + 1,
            last_error: error.message,
          });
          continue;
        }
      }

      if (item.table === 'sales') {
        await db.sales.update(item.record_id, { sync_status: 'synced' });
      }
      await db.outbox.delete(item.id);
      syncedCount++;
    }
  } finally {
    isFlushing = false;
  }

  const remainingCount = await db.outbox.count();
  return { syncedCount, remainingCount };
}
