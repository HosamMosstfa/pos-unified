import { db } from '../infrastructure/db/dexie';
import { enqueueOutbox } from '../infrastructure/sync/outboxService';
import type { AuditAction, AuditLog, UserRole } from './types';

/**
 * أمان رمز المدير (PIN):
 * - مفيش PIN افتراضي نهائياً. لو المتجر لسه مظبطش PIN، أي عملية محتاجة PIN بترفض
 *   لحد ما المالك يضبط PIN من الإعدادات (isPinConfigured).
 * - التشفير: PBKDF2-SHA256 مع salt عشوائي و150 ألف دورة.
 * - صيغة التخزين: pbkdf2$<iterations>$<saltHex>$<hashHex>
 * - الهاشات القديمة (SHA-256 عادي 64 حرف) لسه بتتقبل، وبتترقى تلقائياً لما PIN يتغير.
 * - قفل بعد 5 محاولات خاطئة، والمدة بتتضاعف (30ث، 60ث، 2د ... حد أقصى 15د).
 */

const PBKDF2_ITERATIONS = 150_000;
const PBKDF2_PREFIX = 'pbkdf2';
const MAX_FAILED_ATTEMPTS = 5;
const BASE_LOCK_MS = 30_000;
const MAX_LOCK_MS = 15 * 60_000;
const LOCK_STORAGE_KEY = 'pos_pin_lock_v1';

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function pbkdf2Hex(pin: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const saltCopy = new Uint8Array(salt);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: saltCopy, iterations },
    key,
    256,
  );
  return toHex(new Uint8Array(bits));
}

async function legacySha256Hex(pin: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pin));
  return toHex(new Uint8Array(digest));
}

/** يشفّر الـ PIN للتخزين في الإعدادات. */
export async function hashPin(pin: string): Promise<string> {
  const clean = pin.trim();
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('المتصفح لا يدعم التشفير الآمن (يلزم HTTPS أو localhost)');
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2Hex(clean, salt, PBKDF2_ITERATIONS);
  return `${PBKDF2_PREFIX}$${PBKDF2_ITERATIONS}$${toHex(salt)}$${hash}`;
}

/** هل المتجر ضابط PIN؟ لو لأ لازم المالك يضبطه قبل أي عملية حساسة. */
export function isPinConfigured(storedHash: string | undefined | null): boolean {
  return Boolean(storedHash && storedHash.trim());
}

/** يتأكد إن الـ PIN مقبول كرمز جديد (ضعيف جداً = مرفوض). */
export function validateNewPin(pin: string): string | null {
  const clean = pin.trim();
  if (!/^\d{4,12}$/.test(clean)) return 'الرمز لازم يكون أرقام فقط من 4 إلى 12 رقم';
  if (/^(\d)\1+$/.test(clean)) return 'الرمز ضعيف جداً (أرقام مكررة)';
  if ('0123456789'.includes(clean) || '9876543210'.includes(clean)) {
    return 'الرمز ضعيف جداً (أرقام متتابعة)';
  }
  if (clean === '1234' || clean === '0000' || clean === '1111')
    return 'الرمز ده شائع جداً، اختار غيره';
  return null;
}

interface LockState {
  failures: number;
  lockedUntil: number;
  lockLevel: number;
}

function readLock(): LockState {
  try {
    const raw = localStorage.getItem(LOCK_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LockState>;
      return {
        failures: Number(parsed.failures) || 0,
        lockedUntil: Number(parsed.lockedUntil) || 0,
        lockLevel: Number(parsed.lockLevel) || 0,
      };
    }
  } catch {
    /* تجاهل بيانات تالفة */
  }
  return { failures: 0, lockedUntil: 0, lockLevel: 0 };
}

function writeLock(state: LockState): void {
  try {
    localStorage.setItem(LOCK_STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* التخزين ممتلئ أو ممنوع */
  }
}

/** كم مللي ثانية فاضلة على فك قفل المحاولات (0 = مش مقفول). */
export function getPinLockRemainingMs(): number {
  return Math.max(0, readLock().lockedUntil - Date.now());
}

export type PinCheckResult =
  | { ok: true }
  | { ok: false; reason: 'not_configured' | 'locked' | 'wrong'; lockRemainingMs?: number };

/** نسخة مفصّلة بتقول سبب الرفض، علشان الواجهة تعرض رسالة مناسبة. */
export async function checkManagerPin(
  inputPin: string,
  storedHash: string,
): Promise<PinCheckResult> {
  const cleanInput = inputPin.trim();
  if (!isPinConfigured(storedHash)) return { ok: false, reason: 'not_configured' };

  const remaining = getPinLockRemainingMs();
  if (remaining > 0) return { ok: false, reason: 'locked', lockRemainingMs: remaining };
  if (!cleanInput) return { ok: false, reason: 'wrong' };

  let matched = false;
  try {
    if (storedHash.startsWith(`${PBKDF2_PREFIX}$`)) {
      const [, iterStr, saltHex, expected] = storedHash.split('$');
      const iterations = parseInt(iterStr, 10);
      if (iterations > 0 && saltHex && expected) {
        const actual = await pbkdf2Hex(cleanInput, fromHex(saltHex), iterations);
        matched = constantTimeEqual(actual, expected);
      }
    } else if (/^[0-9a-f]{64}$/i.test(storedHash)) {
      matched = constantTimeEqual(await legacySha256Hex(cleanInput), storedHash.toLowerCase());
    }
  } catch {
    matched = false;
  }

  if (matched) {
    writeLock({ failures: 0, lockedUntil: 0, lockLevel: 0 });
    return { ok: true };
  }

  const state = readLock();
  state.failures += 1;
  if (state.failures >= MAX_FAILED_ATTEMPTS) {
    const lockMs = Math.min(MAX_LOCK_MS, BASE_LOCK_MS * 2 ** state.lockLevel);
    state.lockLevel += 1;
    state.failures = 0;
    state.lockedUntil = Date.now() + lockMs;
    writeLock(state);
    return { ok: false, reason: 'locked', lockRemainingMs: lockMs };
  }
  writeLock(state);
  return { ok: false, reason: 'wrong' };
}

/** نفس الاسم القديم عشان باقي الكود يفضل شغال. */
export async function verifyManagerPin(inputPin: string, storedHash: string): Promise<boolean> {
  const res = await checkManagerPin(inputPin, storedHash);
  return res.ok;
}

export function describePinFailure(res: PinCheckResult): string {
  if (res.ok) return '';
  if (res.reason === 'not_configured') {
    return 'لسه مفيش PIN للمدير. اضبطه من الإعدادات (المالك) الأول.';
  }
  if (res.reason === 'locked') {
    const secs = Math.ceil((res.lockRemainingMs ?? 0) / 1000);
    return secs >= 60
      ? `محاولات كتير غلط. جرّب بعد ${Math.ceil(secs / 60)} دقيقة.`
      : `محاولات كتير غلط. جرّب بعد ${secs} ثانية.`;
  }
  return 'رمز PIN غير صحيح';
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
