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

export function AuthProvider({ children }: { children: ReactNode }) {
  const [role, setRole] = useState<UserRole>('owner');
  const [storeId, setStoreId] = useState<string>(DEFAULT_STORE_ID);
  const [storeName, setStoreName] = useState<string>('سوبر ماركت البركة');
  const [userEmail, setUserEmail] = useState<string | null>(null);

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;

    const loadMembership = async (userId: string, email: string | undefined) => {
      setUserEmail(email ?? null);
      const { data } = await supabase!
        .from('store_members')
        .select('store_id, role, stores(name)')
        .eq('user_id', userId)
        .maybeSingle();

      if (data) {
        setStoreId(data.store_id);
        setRole(data.role as UserRole);
        const storeObj = data.stores as unknown as { name?: string } | null;
        if (storeObj?.name) setStoreName(storeObj.name);
      }
    };

    void supabase.auth.getUser().then(({ data }) => {
      if (data.user) {
        void loadMembership(data.user.id, data.user.email);
      }
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.user) {
        void loadMembership(session.user.id, session.user.email);
      } else {
        setUserEmail(null);
        setStoreId(DEFAULT_STORE_ID);
        setStoreName('سوبر ماركت البركة');
      }
    });

    return () => listener.subscription.unsubscribe();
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
    setUserEmail(null);
  };

  const value: AuthContextValue = {
    storeId,
    storeName,
    userName: userEmail ?? ROLE_NAMES[role],
    userEmail,
    role,
    permissions: getPermissions(role),
    isAuthenticated: Boolean(userEmail),
    setRole,
    signInWithSupabase,
    signOut,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
