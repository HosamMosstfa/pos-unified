import { db } from '../infrastructure/db/dexie';
import { enqueueOutbox } from '../infrastructure/sync/outboxService';
import type { AuditAction, AuditLog, UserRole } from './types';

const DEFAULT_MANAGER_PIN = '1234';

export async function hashPin(pin: string): Promise<string> {
  const clean = pin.trim();
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const encoded = new TextEncoder().encode(clean);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  let hash = 2166136261;
  for (let i = 0; i < clean.length; i++) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv_${(hash >>> 0).toString(16)}`;
}

export async function verifyManagerPin(inputPin: string, storedHash: string): Promise<boolean> {
  const cleanInput = inputPin.trim();
  if (!cleanInput) return false;

  if (!storedHash) {
    return cleanInput === DEFAULT_MANAGER_PIN;
  }

  const inputHash = await hashPin(cleanInput);
  return inputHash === storedHash;
}

export async function recordAuditLog(params: {
  storeId: string;
  actorRole: UserRole;
  actorName: string;
  action: AuditAction;
  entityId?: string;
  details: string;
}): Promise<void> {
  const entry: AuditLog = {
    id: crypto.randomUUID(),
    store_id: params.storeId,
    actor_role: params.actorRole,
    actor_name: params.actorName || 'مستخدم النظام',
    action: params.action,
    entity_id: params.entityId,
    details: params.details,
    created_at: new Date().toISOString(),
  };

  await db.audit_logs.put(entry);
  await enqueueOutbox('audit_logs', entry.id, entry as unknown as Record<string, unknown>);
}
