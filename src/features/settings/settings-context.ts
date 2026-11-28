import { createContext, useContext } from 'react';
import type { StoreSettings } from '../../core/types';

export const DEFAULT_STORE_SETTINGS: StoreSettings = {
  customStoreName: '',
  storePhone: '01000000000',
  storeAddress: 'الشارع الرئيسي',
  receiptFooter: 'شكراً لتسوقكم معنا — البضاعة المباعة ترد وتستبدل خلال 14 يوماً',
  currencyCode: 'EGP',
  currencyLabel: 'ج.م',
  defaultCreditLimit: 500,
  enableScannerBeep: true,
  touchLargeMode: false,
  showQuickProducts: true,
  allowCashierShiftSummary: true,
  managerPinHash: '',
  requireShiftBeforeSale: true,
  scaleBarcodePrefix: '20',
  taxNumber: '',
  vatPercent: 0,
  vatIncludedInPrice: true,
  blindShiftClose: true,
  enableWholesaleAutoPrice: true,
  themeMode: 'light',
};

export interface SettingsContextValue {
  settings: StoreSettings;
  updateSettings: (patch: Partial<StoreSettings>) => void;
  resetSettings: () => void;
  playBeep: () => void;
  exportBackupJson: () => Promise<void>;
  importBackupJson: (file: File) => Promise<{ ok: boolean; message: string }>;
}

export const SettingsContext = createContext<SettingsContextValue | null>(null);

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error('useSettings must be used inside SettingsProvider');
  return ctx;
}
