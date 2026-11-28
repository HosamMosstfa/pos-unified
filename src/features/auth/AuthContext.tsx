import { useEffect, useState, type ReactNode } from 'react';
import type { UserRole } from '../../core/types';
import { getPermissions } from '../../core/permissions';
import { DEFAULT_STORE_ID } from '../../infrastructure/db/dexie';
import { supabase, isSupabaseConfigured } from '../../infrastructure/supabase/client';
import { AuthContext, type AuthContextValue } from './auth-context';

const ROLE_NAMES: Record<UserRole, string> = {
  owner: 'صاحب المحل (مدير عام)',
  manager: 'مدير الفرع',
  cashier: 'كاشير الوردية',
};

const MEMBERSHIP_CACHE_KEY = 'pos_membership_cache_v1';

interface CachedMembership {
  userId: string;
  storeId: string;
  role: UserRole;
  storeName: string;
}

function readCachedMembership(userId: string): CachedMembership | null {
  try {
    const raw = localStorage.getItem(MEMBERSHIP_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedMembership;
    return parsed.userId === userId ? parsed : null;
  } catch {
    return null;
  }
}

function writeCachedMembership(value: CachedMembership): void {
  try {
    localStorage.setItem(MEMBERSHIP_CACHE_KEY, JSON.stringify(value));
  } catch {
    /* التخزين غير متاح */
  }
}

function clearCachedMembership(): void {
  try {
    localStorage.removeItem(MEMBERSHIP_CACHE_KEY);
  } catch {
    /* التخزين غير متاح */
  }
}

function isUserRole(value: unknown): value is UserRole {
  return value === 'owner' || value === 'manager' || value === 'cashier';
}

export function AuthProvider({ children }: { children: ReactNode }) {
  // لو Supabase مفعّل: أقل صلاحية لحد ما العضوية تتحمّل من السيرفر (أو من الكاش لو أوفلاين).
  const [role, setRole] = useState<UserRole>(isSupabaseConfigured ? 'cashier' : 'owner');
  const [storeId, setStoreId] = useState<string>(isSupabaseConfigured ? '' : DEFAULT_STORE_ID);
  const [storeName, setStoreName] = useState<string>(
    isSupabaseConfigured ? '' : 'سوبر ماركت البركة',
  );
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [membershipLoaded, setMembershipLoaded] = useState(!isSupabaseConfigured);
  const [hasNoStore, setHasNoStore] = useState(false);
  const [isLoading, setIsLoading] = useState(isSupabaseConfigured);

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;
    const client = supabase;
    let cancelled = false;

    const applyMembership = (m: CachedMembership) => {
      setStoreId(m.storeId);
      setRole(m.role);
      setStoreName(m.storeName);
      setHasNoStore(false);
      setMembershipLoaded(true);
    };

    const loadMembership = async (userId: string, email: string | undefined) => {
      setUserEmail(email ?? null);
      const cached = readCachedMembership(userId);

      if (!navigator.onLine && cached) {
        if (!cancelled) applyMembership(cached);
        return;
      }

      const { data, error } = await client
        .from('store_members')
        .select('store_id, role, stores(name)')
        .eq('user_id', userId)
        .maybeSingle();
      if (cancelled) return;

      if (error) {
        // مشكلة اتصال: استخدم آخر عضوية معروفة بدل ما نقفل النظام على الكاشير.
        if (cached) applyMembership(cached);
        return;
      }

      if (data && isUserRole(data.role)) {
        const storeObj = data.stores as unknown as { name?: string } | null;
        const membership: CachedMembership = {
          userId,
          storeId: data.store_id as string,
          role: data.role,
          storeName: storeObj?.name ?? '',
        };
        writeCachedMembership(membership);
        applyMembership(membership);
      } else {
        clearCachedMembership();
        setHasNoStore(true);
        setMembershipLoaded(true);
      }
    };

    void client.auth.getSession().then(async ({ data }) => {
      const user = data.session?.user;
      if (user) await loadMembership(user.id, user.email);
      if (!cancelled) setIsLoading(false);
    });

    const { data: listener } = client.auth.onAuthStateChange((event, session) => {
      if (session?.user) {
        if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
          void loadMembership(session.user.id, session.user.email);
        }
      } else {
        setUserEmail(null);
        setStoreId('');
        setStoreName('');
        setRole('cashier');
        setHasNoStore(false);
        setMembershipLoaded(false);
      }
    });

    return () => {
      cancelled = true;
      listener.subscription.unsubscribe();
    };
  }, []);

  const signInWithSupabase = async (email: string, password: string) => {
    if (!isSupabaseConfigured || !supabase) {
      return {
        error:
          'مفاتيح Supabase غير مضافة في ملف .env بعد — النظام يعمل حاليًا في وضع العرض المحلي.',
      };
    }
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return { error: error ? error.message : null };
  };

  const signOut = async () => {
    if (isSupabaseConfigured && supabase) {
      await supabase.auth.signOut();
    }
    clearCachedMembership();
    setUserEmail(null);
  };

  const isAuthenticated = Boolean(userEmail);

  const value: AuthContextValue = {
    storeId,
    storeName,
    userName: userEmail ?? ROLE_NAMES[role],
    userEmail,
    role,
    permissions: getPermissions(role),
    isAuthenticated,
    isLoading,
    requiresLogin: isSupabaseConfigured && !isLoading && (!isAuthenticated || !membershipLoaded),
    hasNoStore,
    canSwitchRole: !isSupabaseConfigured,
    setRole,
    signInWithSupabase,
    signOut,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
