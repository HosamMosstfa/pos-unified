import { useEffect, useState, useCallback, type ReactNode } from 'react';
import type { StoreMembership, UserRole } from '../../core/types';
import { getPermissions } from '../../core/permissions';
import { DEFAULT_STORE_ID } from '../../infrastructure/db/dexie';
import { supabase, isSupabaseConfigured } from '../../infrastructure/supabase/client';
import { AuthContext, type AuthContextValue } from './auth-context';

const ROLE_NAMES: Record<UserRole, string> = {
  owner: 'صاحب المحل (مدير عام)',
  manager: 'مدير الفرع',
  cashier: 'كاشير الوردية',
};

const MEMBERSHIP_CACHE_KEY = 'pos_memberships_cache_v2';
const ACTIVE_STORE_KEY = 'pos_active_store_id_v1';

interface CachedUserMemberships {
  userId: string;
  memberships: StoreMembership[];
}

function hasRecoveryUrlParam(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.hash.includes('type=recovery') ||
    window.location.search.includes('type=recovery')
  );
}

function readCachedMemberships(userId: string): StoreMembership[] | null {
  try {
    const raw = localStorage.getItem(MEMBERSHIP_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedUserMemberships;
    return parsed.userId === userId && Array.isArray(parsed.memberships)
      ? parsed.memberships
      : null;
  } catch {
    return null;
  }
}

function writeCachedMemberships(userId: string, memberships: StoreMembership[]): void {
  try {
    localStorage.setItem(MEMBERSHIP_CACHE_KEY, JSON.stringify({ userId, memberships }));
  } catch {
    /* ignore */
  }
}

function clearCachedMemberships(): void {
  try {
    localStorage.removeItem(MEMBERSHIP_CACHE_KEY);
    localStorage.removeItem(ACTIVE_STORE_KEY);
  } catch {
    /* ignore */
  }
}

function isUserRole(value: unknown): value is UserRole {
  return value === 'owner' || value === 'manager' || value === 'cashier';
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [role, setRole] = useState<UserRole>(isSupabaseConfigured ? 'cashier' : 'owner');
  const [storeId, setStoreId] = useState<string>(isSupabaseConfigured ? '' : DEFAULT_STORE_ID);
  const [storeName, setStoreName] = useState<string>(
    isSupabaseConfigured ? '' : 'سوبر ماركت البركة',
  );
  const [memberships, setMemberships] = useState<StoreMembership[]>(
    isSupabaseConfigured
      ? []
      : [{ store_id: DEFAULT_STORE_ID, store_name: 'سوبر ماركت البركة', role: 'owner' }],
  );
  const [userId, setUserId] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [membershipLoaded, setMembershipLoaded] = useState(!isSupabaseConfigured);
  const [hasNoStore, setHasNoStore] = useState(false);
  const [isLoading, setIsLoading] = useState(isSupabaseConfigured);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState<boolean>(() =>
    hasRecoveryUrlParam(),
  );

  const clearPasswordRecovery = useCallback(() => {
    setIsPasswordRecovery(false);
    if (hasRecoveryUrlParam()) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, []);

  const selectActiveMembership = useCallback((list: StoreMembership[], preferredId?: string) => {
    if (list.length === 0) return;
    const savedId = preferredId ?? localStorage.getItem(ACTIVE_STORE_KEY) ?? '';
    const chosen = list.find((m) => m.store_id === savedId) ?? list[0];
    setStoreId(chosen.store_id);
    setStoreName(chosen.store_name);
    setRole(chosen.role);
    localStorage.setItem(ACTIVE_STORE_KEY, chosen.store_id);
  }, []);

  const loadMemberships = useCallback(
    async (uid: string, email: string | undefined) => {
      if (!supabase) return;
      setUserId(uid);
      setUserEmail(email ?? null);
      const cached = readCachedMemberships(uid);

      if (!navigator.onLine && cached && cached.length > 0) {
        setMemberships(cached);
        selectActiveMembership(cached);
        setHasNoStore(false);
        setMembershipLoaded(true);
        return;
      }

      const { data, error } = await supabase
        .from('store_members')
        .select('store_id, role, stores(name, parent_store_id)')
        .eq('user_id', uid)
        .order('created_at', { ascending: true });

      if (error) {
        if (cached && cached.length > 0) {
          setMemberships(cached);
          selectActiveMembership(cached);
          setHasNoStore(false);
          setMembershipLoaded(true);
        }
        return;
      }

      const parsed: StoreMembership[] = [];
      for (const row of data ?? []) {
        if (isUserRole(row.role)) {
          const storeObj = row.stores as unknown as {
            name?: string;
            parent_store_id?: string | null;
          } | null;
          parsed.push({
            store_id: String(row.store_id),
            store_name: storeObj?.name ?? 'فرع المتجر',
            role: row.role,
            parent_store_id: storeObj?.parent_store_id ?? null,
          });
        }
      }

      if (parsed.length > 0) {
        writeCachedMemberships(uid, parsed);
        setMemberships(parsed);
        selectActiveMembership(parsed);
        setHasNoStore(false);
        setMembershipLoaded(true);
      } else {
        clearCachedMemberships();
        setMemberships([]);
        setHasNoStore(true);
        setMembershipLoaded(true);
      }
    },
    [selectActiveMembership],
  );

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;
    const client = supabase;
    let cancelled = false;

    void client.auth.getSession().then(async ({ data }) => {
      const user = data.session?.user;
      if (user && !cancelled) await loadMemberships(user.id, user.email);
      if (!cancelled) setIsLoading(false);
    });

    const { data: listener } = client.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
      }

      if (session?.user) {
        if (event === 'SIGNED_IN' || event === 'USER_UPDATED' || event === 'PASSWORD_RECOVERY') {
          void loadMemberships(session.user.id, session.user.email);
        }
      } else {
        setIsPasswordRecovery(false);
        setUserId(null);
        setUserEmail(null);
        setStoreId('');
        setStoreName('');
        setMemberships([]);
        setRole('cashier');
        setHasNoStore(false);
        setMembershipLoaded(false);
      }
    });

    return () => {
      cancelled = true;
      listener.subscription.unsubscribe();
    };
  }, [loadMemberships]);

  const switchStore = useCallback(
    (targetStoreId: string) => {
      selectActiveMembership(memberships, targetStoreId);
    },
    [memberships, selectActiveMembership],
  );

  const refreshMemberships = useCallback(async () => {
    if (userId) {
      await loadMemberships(userId, userEmail ?? undefined);
    }
  }, [userId, userEmail, loadMemberships]);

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
    clearCachedMemberships();
    setIsPasswordRecovery(false);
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
    memberships,
    isAuthenticated,
    isLoading,
    isPasswordRecovery,
    requiresLogin: isSupabaseConfigured && !isLoading && (!isAuthenticated || !membershipLoaded),
    hasNoStore,
    canSwitchRole: !isSupabaseConfigured,
    setRole,
    switchStore,
    refreshMemberships,
    clearPasswordRecovery,
    signInWithSupabase,
    signOut,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
