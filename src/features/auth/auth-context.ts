import { createContext, useContext } from 'react';
import type { StoreMembership, UserRole } from '../../core/types';
import type { RolePermissions } from '../../core/permissions';

export interface AuthContextValue {
  storeId: string;
  storeName: string;
  userName: string;
  userEmail: string | null;
  role: UserRole;
  permissions: RolePermissions;
  memberships: StoreMembership[];
  isAuthenticated: boolean;
  isLoading: boolean;
  isPasswordRecovery: boolean;
  requiresLogin: boolean;
  hasNoStore: boolean;
  canSwitchRole: boolean;
  setRole: (role: UserRole) => void;
  switchStore: (targetStoreId: string) => void;
  refreshMemberships: () => Promise<void>;
  clearPasswordRecovery: () => void;
  signInWithSupabase: (email: string, password: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
