import type { UserRole } from './types';

export interface RolePermissions {
  canViewCostAndPrices: boolean;
  canEditProducts: boolean;
  canManageStock: boolean;
  canManageCustomers: boolean;
  canViewFullReports: boolean;
}

const ROLE_MATRIX: Record<UserRole, RolePermissions> = {
  owner: {
    canViewCostAndPrices: true,
    canEditProducts: true,
    canManageStock: true,
    canManageCustomers: true,
    canViewFullReports: true,
  },
  manager: {
    canViewCostAndPrices: true,
    canEditProducts: true,
    canManageStock: true,
    canManageCustomers: true,
    canViewFullReports: true,
  },
  cashier: {
    canViewCostAndPrices: false,
    canEditProducts: false,
    canManageStock: false,
    canManageCustomers: true,
    canViewFullReports: false,
  },
};

export function getPermissions(role: UserRole): RolePermissions {
  return ROLE_MATRIX[role];
}
