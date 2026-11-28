import { useState, useDeferredValue } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Search,
  X,
  ShoppingCart,
  RotateCcw,
  Package,
  Warehouse,
  Truck,
  Users,
  BarChart3,
  Settings,
} from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { useAuth } from '../../features/auth/auth-context';
import { formatInvoiceRef } from '../../core/invoicing';
import { useSettings } from '../../features/settings/settings-context';
import type { ActiveTab } from './AppShell';
import { formatMoney } from '../../core/money';

interface CommandPaletteModalProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (tab: ActiveTab, entityId?: string) => void;
  onOpenSettings: () => void;
}

export function CommandPaletteModal({
  open,
  onClose,
  onNavigate,
  onOpenSettings,
}: CommandPaletteModalProps) {
  const { storeId, permissions } = useAuth();
  const { settings } = useSettings();
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query.trim().toLowerCase());

  // استعلامات مقيدة بحد أقصى 5 نتائج لكل جدول حتى مع وجود عشرات الآلاف من السجلات
  const results = useLiveQuery(
    async () => {
      if (!open || deferredQuery.length === 0) {
        return { products: [], customers: [], sales: [] };
      }

      const [products, customers, sales] = await Promise.all([
        db.products
          .where('store_id')
          .equals(storeId)
          .filter(
            (p) =>
              p.name.toLowerCase().includes(deferredQuery) || p.barcode.includes(deferredQuery),
          )
          .limit(5)
          .toArray(),
        db.customers
          .where('store_id')
          .equals(storeId)
          .filter(
            (c) => c.name.toLowerCase().includes(deferredQuery) || c.phone.includes(deferredQuery),
          )
          .limit(5)
          .toArray(),
        db.sales
          .where('store_id')
          .equals(storeId)
          .filter(
            (s) =>
              s.id.toLowerCase().includes(deferredQuery) ||
              (s.invoice_no ?? '').toLowerCase().includes(deferredQuery),
          )
          .limit(5)
          .toArray(),
      ]);

      return { products, customers, sales };
    },
    [open, storeId, deferredQuery],
    { products: [], customers: [], sales: [] },
  );

  if (!open) return null;

  const quickScreens: {
    id: ActiveTab;
    label: string;
    icon: typeof ShoppingCart;
    hidden?: boolean;
  }[] = [
    { id: 'pos', label: 'شاشة الكاشير والبيع (F1)', icon: ShoppingCart },
    { id: 'returns', label: 'المرتجعات والاستبدال (F3)', icon: RotateCcw },
    {
      id: 'products',
      label: 'الأصناف والأسعار',
      icon: Package,
      hidden: !permissions.canViewCostAndPrices,
    },
    {
      id: 'inventory',
      label: 'المخزون والجرد',
      icon: Warehouse,
      hidden: !permissions.canManageStock,
    },
    {
      id: 'suppliers',
      label: 'الموردين والمشتريات (F10)',
      icon: Truck,
      hidden: !permissions.canManageStock,
    },
    { id: 'customers', label: 'العملاء والآجل (F8)', icon: Users },
    { id: 'reports', label: 'الورديات والتقارير (F9)', icon: BarChart3 },
  ];

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-start justify-center pt-16 p-4 z-50">
      <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden">
        <div className="p-3.5 border-b border-slate-200 flex items-center gap-2">
          <Search className="w-4 h-4 text-emerald-600" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="اكتب اسم صنف، باركود، اسم عميل، أو رقم فاتورة..."
            className="flex-1 text-xs focus:outline-none"
          />
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto p-3 space-y-3 text-xs">
          {deferredQuery.length === 0 ? (
            <div className="space-y-1">
              <p className="text-[0.7rem] font-bold text-slate-400 px-2">التنقل السريع</p>
              {quickScreens
                .filter((s) => !s.hidden)
                .map((screen) => {
                  const Icon = screen.icon;
                  return (
                    <button
                      key={screen.id}
                      type="button"
                      onClick={() => {
                        onNavigate(screen.id);
                        onClose();
                      }}
                      className="w-full text-right px-3 py-2.5 rounded-xl hover:bg-slate-100 flex items-center gap-2.5 font-bold text-slate-700"
                    >
                      <Icon className="w-4 h-4 text-emerald-600" />
                      <span>{screen.label}</span>
                    </button>
                  );
                })}
              {permissions.canManageSettings && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSettings();
                  }}
                  className="w-full text-right px-3 py-2.5 rounded-xl hover:bg-slate-100 flex items-center gap-2.5 font-bold text-slate-700"
                >
                  <Settings className="w-4 h-4 text-slate-500" />
                  <span>تخصيص المتجر والإعدادات</span>
                </button>
              )}
            </div>
          ) : (
            <>
              {results.products.length > 0 && (
                <div>
                  <p className="text-[0.7rem] font-bold text-slate-400 px-2 mb-1">الأصناف</p>
                  {results.products.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        onNavigate('products');
                        onClose();
                      }}
                      className="w-full text-right px-3 py-2 rounded-xl hover:bg-emerald-50 flex items-center justify-between"
                    >
                      <span className="font-bold text-slate-800">{p.name}</span>
                      <span className="text-emerald-700 font-bold">
                        {formatMoney(p.price_piasters)} {settings.currencyLabel}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {results.customers.length > 0 && (
                <div>
                  <p className="text-[0.7rem] font-bold text-slate-400 px-2 mb-1">العملاء</p>
                  {results.customers.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        onNavigate('customers', c.id);
                        onClose();
                      }}
                      className="w-full text-right px-3 py-2 rounded-xl hover:bg-emerald-50 flex items-center justify-between"
                    >
                      <span className="font-bold text-slate-800">{c.name}</span>
                      <span className="text-slate-400">{c.phone}</span>
                    </button>
                  ))}
                </div>
              )}

              {results.sales.length > 0 && (
                <div>
                  <p className="text-[0.7rem] font-bold text-slate-400 px-2 mb-1">
                    الفواتير (اضغط لفتح المرتجع)
                  </p>
                  {results.sales.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        onNavigate('returns', s.id);
                        onClose();
                      }}
                      className="w-full text-right px-3 py-2 rounded-xl hover:bg-rose-50 flex items-center justify-between"
                    >
                      <span className="font-mono font-bold text-slate-800">
                        {formatInvoiceRef(s)}
                      </span>
                      <span className="font-bold text-emerald-700">
                        {formatMoney(s.total_piasters)} {settings.currencyLabel}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {results.products.length === 0 &&
                results.customers.length === 0 &&
                results.sales.length === 0 && (
                  <p className="py-8 text-center text-slate-400">لا توجد نتائج مطابقة</p>
                )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
