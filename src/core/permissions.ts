import type { UserRole } from './types';

export interface RolePermissions {
  canViewCostAndPrices: boolean;
  canEditProducts: boolean;
  canManageStock: boolean;
  canManageCustomers: boolean;
  canViewFullReports: boolean;
  canManageSettings: boolean;
}

const ROLE_MATRIX: Record<UserRole, RolePermissions> = {
  owner: {
    canViewCostAndPrices: true,
    canEditProducts: true,
    canManageStock: true,
    canManageCustomers: true,
    canViewFullReports: true,
    canManageSettings: true,
  },
  manager: {
    canViewCostAndPrices: true,
    canEditProducts: true,
    canManageStock: true,
    canManageCustomers: true,
    canViewFullReports: true,
    canManageSettings: true,
  },
  cashier: {
    canViewCostAndPrices: false,
    canEditProducts: false,
    canManageStock: false,
    canManageCustomers: true,
    canViewFullReports: false,
    canManageSettings: false,
  },
};

export function getPermissions(role: UserRole): RolePermissions {
  return ROLE_MATRIX[role];
}
