import { createContext, useContext } from 'react';
import type { UserRole } from '../../core/types';
import type { RolePermissions } from '../../core/permissions';

export interface AuthContextValue {
  storeId: string;
  storeName: string;
  userName: string;
  userEmail: string | null;
  role: UserRole;
  permissions: RolePermissions;
  isAuthenticated: boolean;
  /** جاري فحص الجلسة المحفوظة. */
  isLoading: boolean;
  /** Supabase مفعّل، فلازم تسجيل دخول قبل استخدام النظام. */
  requiresLogin: boolean;
  /** المستخدم مسجل دخول لكن مش مضاف لأي متجر في store_members. */
  hasNoStore: boolean;
  /** تبديل الدور اليدوي متاح في وضع العرض المحلي فقط. */
  canSwitchRole: boolean;
  setRole: (role: UserRole) => void;
  signInWithSupabase: (email: string, password: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
