import { useState, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Search,
  ShoppingCart,
  Package,
  Warehouse,
  Users,
  BarChart3,
  Settings,
  X,
  ArrowLeft,
} from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { useAuth } from '../../features/auth/auth-context';
import { useSettings } from '../../features/settings/settings-context';
import { formatMoney } from '../../core/money';
import type { ActiveTab } from './AppShell';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (tab: ActiveTab, customerId?: string) => void;
  onOpenSettings: () => void;
}

export function CommandPaletteModal({
  open,
  onClose,
  onNavigate,
  onOpenSettings,
}: CommandPaletteProps) {
  const { storeId, permissions } = useAuth();
  const { settings } = useSettings();
  const [query, setQuery] = useState('');

  const products = useLiveQuery(
    () => db.products.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );
  const customers = useLiveQuery(
    () => db.customers.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();

    const quickScreens = [
      {
        id: 'pos' as ActiveTab,
        label: 'شاشة الكاشير ونقطة البيع (F1)',
        icon: ShoppingCart,
        visible: true,
      },
      {
        id: 'products' as ActiveTab,
        label: 'الأصناف والأسعار والباركود',
        icon: Package,
        visible: permissions.canViewCostAndPrices,
      },
      {
        id: 'inventory' as ActiveTab,
        label: 'المخزون والجرد السريع',
        icon: Warehouse,
        visible: permissions.canManageStock,
      },
      {
        id: 'customers' as ActiveTab,
        label: 'العملاء وحسابات الآجل (F8)',
        icon: Users,
        visible: true,
      },
      {
        id: 'reports' as ActiveTab,
        label: 'الورديات والتقارير والأرباح (F9)',
        icon: BarChart3,
        visible: true,
      },
    ].filter((s) => s.visible && (!q || s.label.toLowerCase().includes(q)));

    const matchedCustomers = q
      ? customers.filter((c) => c.name.toLowerCase().includes(q) || c.phone.includes(q)).slice(0, 5)
      : customers.slice(0, 3);

    const matchedProducts = q
      ? products
          .filter((p) => p.name.toLowerCase().includes(q) || p.barcode.includes(q))
          .slice(0, 5)
      : [];

    return { quickScreens, matchedCustomers, matchedProducts };
  }, [query, customers, products, permissions]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-start justify-center pt-16 p-4 z-50">
      <div className="bg-white rounded-2xl max-w-xl w-full shadow-2xl border border-slate-200 overflow-hidden">
        <div className="p-3.5 border-b border-slate-200 flex items-center gap-3">
          <Search className="w-5 h-5 text-emerald-600 shrink-0" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="اكتب للانتقال الفوري: اسم عميل، صنف، باركود، أو شاشة..."
            className="flex-1 text-sm focus:outline-none"
          />
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-3 max-h-96 overflow-y-auto space-y-4">
          {results.quickScreens.length > 0 && (
            <div>
              <p className="text-[11px] font-bold text-slate-400 px-2 mb-1.5">
                الانتقال السريع للشاشات
              </p>
              <div className="space-y-1">
                {results.quickScreens.map((sc) => {
                  const Icon = sc.icon;
                  return (
                    <button
                      key={sc.id}
                      type="button"
                      onClick={() => {
                        onNavigate(sc.id);
                        onClose();
                      }}
                      className="w-full p-2.5 rounded-xl hover:bg-emerald-50 text-right flex items-center justify-between text-xs font-bold text-slate-700"
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon className="w-4 h-4 text-emerald-600" />
                        {sc.label}
                      </span>
                      <ArrowLeft className="w-3.5 h-3.5 text-slate-400" />
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSettings();
                  }}
                  className="w-full p-2.5 rounded-xl hover:bg-slate-100 text-right flex items-center justify-between text-xs font-bold text-slate-700"
                >
                  <span className="flex items-center gap-2.5">
                    <Settings className="w-4 h-4 text-slate-600" />
                    إعدادات وتخصيص المتجر والنسخ الاحتياطي
                  </span>
                  <ArrowLeft className="w-3.5 h-3.5 text-slate-400" />
                </button>
              </div>
            </div>
          )}

          {results.matchedCustomers.length > 0 && (
            <div>
              <p className="text-[11px] font-bold text-slate-400 px-2 mb-1.5">
                فتح كشف حساب عميل مباشرة
              </p>
              <div className="space-y-1">
                {results.matchedCustomers.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      onNavigate('customers', c.id);
                      onClose();
                    }}
                    className="w-full p-2.5 rounded-xl hover:bg-indigo-50 text-right flex items-center justify-between text-xs"
                  >
                    <span className="font-bold text-slate-800">{c.name}</span>
                    <span className="text-slate-500">{c.phone}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {results.matchedProducts.length > 0 && (
            <div>
              <p className="text-[11px] font-bold text-slate-400 px-2 mb-1.5">الأصناف المطابقة</p>
              <div className="space-y-1">
                {results.matchedProducts.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      onNavigate('pos');
                      onClose();
                    }}
                    className="w-full p-2.5 rounded-xl hover:bg-slate-100 text-right flex items-center justify-between text-xs"
                  >
                    <span className="font-bold text-slate-800">{p.name}</span>
                    <span className="font-bold text-emerald-700">
                      {formatMoney(p.price_piasters)} {settings.currencyLabel}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
