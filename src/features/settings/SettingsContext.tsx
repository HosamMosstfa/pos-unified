import { useState, useCallback, useEffect, useRef, type ReactNode } from 'react';
import { db } from '../../infrastructure/db/dexie';
import type { StoreSettings } from '../../core/types';
import {
  SettingsContext,
  DEFAULT_STORE_SETTINGS,
  type SettingsContextValue,
} from './settings-context';

const STORAGE_KEY = 'unified_pos_store_settings_v1';

function loadInitialSettings(): StoreSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_STORE_SETTINGS;
    return { ...DEFAULT_STORE_SETTINGS, ...(JSON.parse(raw) as Partial<StoreSettings>) };
  } catch {
    return DEFAULT_STORE_SETTINGS;
  }
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<StoreSettings>(loadInitialSettings);

  // وضع اللمس الكبير يتطبق على كل الصفحات (مش صفحة الكاشير بس)
  useEffect(() => {
    document.documentElement.classList.toggle('touch-large', Boolean(settings.touchLargeMode));
  }, [settings.touchLargeMode]);

  const updateSettings = useCallback((patch: Partial<StoreSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const resetSettings = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY);
    setSettings(DEFAULT_STORE_SETTINGS);
  }, []);

  const audioCtxRef = useRef<AudioContext | null>(null);

  const playBeep = useCallback(() => {
    if (!settings.enableScannerBeep) return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      // سياق صوت واحد يُعاد استخدامه (المتصفح بيحدد عدد السياقات المفتوحة)
      const ctx = audioCtxRef.current ?? new AudioCtx();
      audioCtxRef.current = ctx;
      if (ctx.state === 'suspended') void ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1050, ctx.currentTime);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.08);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.08);
    } catch {
      // تجاهل حظر الصوت قبل تفاعل المستخدم
    }
  }, [settings.enableScannerBeep]);

  const exportBackupJson = useCallback(async () => {
    const payload = {
      exported_at: new Date().toISOString(),
      version: 3,
      products: await db.products.toArray(),
      sales: await db.sales.toArray(),
      sale_items: await db.sale_items.toArray(),
      sale_returns: await db.sale_returns.toArray(),
      payments: await db.payments.toArray(),
      stock_movements: await db.stock_movements.toArray(),
      customers: await db.customers.toArray(),
      customer_ledger: await db.customer_ledger.toArray(),
      suppliers: await db.suppliers.toArray(),
      purchase_invoices: await db.purchase_invoices.toArray(),
      supplier_ledger: await db.supplier_ledger.toArray(),
      shifts: await db.shifts.toArray(),
      shift_expenses: await db.shift_expenses.toArray(),
      audit_logs: await db.audit_logs.toArray(),
      held_carts: await db.held_carts.toArray(),
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pos-full-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const importBackupJson = useCallback(async (file: File) => {
    try {
      const text = await file.text();
      const data = JSON.parse(text) as Record<string, unknown[]>;
      if (!Array.isArray(data.products)) {
        return { ok: false, message: 'ملف النسخة الاحتياطية غير صالح أو تالف' };
      }

      await db.transaction(
        'rw',
        [
          db.products,
          db.sales,
          db.sale_items,
          db.sale_returns,
          db.payments,
          db.stock_movements,
          db.customers,
          db.customer_ledger,
          db.suppliers,
          db.purchase_invoices,
          db.supplier_ledger,
          db.shifts,
          db.shift_expenses,
          db.audit_logs,
          db.held_carts,
        ],
        async () => {
          if (Array.isArray(data.products)) await db.products.bulkPut(data.products as never[]);
          if (Array.isArray(data.sales)) await db.sales.bulkPut(data.sales as never[]);
          if (Array.isArray(data.sale_items))
            await db.sale_items.bulkPut(data.sale_items as never[]);
          if (Array.isArray(data.sale_returns))
            await db.sale_returns.bulkPut(data.sale_returns as never[]);
          if (Array.isArray(data.payments)) await db.payments.bulkPut(data.payments as never[]);
          if (Array.isArray(data.stock_movements))
            await db.stock_movements.bulkPut(data.stock_movements as never[]);
          if (Array.isArray(data.customers)) await db.customers.bulkPut(data.customers as never[]);
          if (Array.isArray(data.customer_ledger))
            await db.customer_ledger.bulkPut(data.customer_ledger as never[]);
          if (Array.isArray(data.suppliers)) await db.suppliers.bulkPut(data.suppliers as never[]);
          if (Array.isArray(data.purchase_invoices))
            await db.purchase_invoices.bulkPut(data.purchase_invoices as never[]);
          if (Array.isArray(data.supplier_ledger))
            await db.supplier_ledger.bulkPut(data.supplier_ledger as never[]);
          if (Array.isArray(data.shifts)) await db.shifts.bulkPut(data.shifts as never[]);
          if (Array.isArray(data.shift_expenses))
            await db.shift_expenses.bulkPut(data.shift_expenses as never[]);
          if (Array.isArray(data.audit_logs))
            await db.audit_logs.bulkPut(data.audit_logs as never[]);
          if (Array.isArray(data.held_carts))
            await db.held_carts.bulkPut(data.held_carts as never[]);
        },
      );

      return { ok: true, message: 'تمت استعادة كافة جداول النظام بنجاح!' };
    } catch {
      return { ok: false, message: 'تعذر قراءة الملف — تأكد أنه بصيغة JSON صحيحة' };
    }
  }, []);

  const value: SettingsContextValue = {
    settings,
    updateSettings,
    resetSettings,
    playBeep,
    exportBackupJson,
    importBackupJson,
  };

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}
