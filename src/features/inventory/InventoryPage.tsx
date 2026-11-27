import { useState, type FormEvent } from 'react';
import Dexie from 'dexie';
import { useLiveQuery } from 'dexie-react-hooks';
import { Warehouse, Search, SlidersHorizontal, History, CheckCircle2, X } from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { getStockMapForProductIds } from '../../infrastructure/db/aggregators';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import { usePaginatedDexie } from '../../shared/hooks/usePaginatedQuery';
import { PaginationBar } from '../../shared/components/PaginationBar';
import { useAuth } from '../auth/auth-context';
import { useSettings } from '../settings/settings-context';
import type { Product, StockMovement } from '../../core/types';
import { formatMoney } from '../../core/money';

export function InventoryPage() {
  const { storeId } = useAuth();
  const { settings } = useSettings();

  const [searchQuery, setSearchQuery] = useState('');
  const [adjustProduct, setAdjustProduct] = useState<Product | null>(null);
  const [adjustType, setAdjustType] = useState<'purchase' | 'adjustment'>('adjustment');
  const [qtyDeltaInput, setQtyDeltaInput] = useState('');
  const [adjustNote, setAdjustNote] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  // 1. Pagination مفهرس لأرصدة الأصناف (20 صنف في الصفحة)
  const paginatedInventory = usePaginatedDexie<Product>({
    pageSize: 20,
    searchQuery,
    deps: [storeId],
    countTotal: () => db.products.where('store_id').equals(storeId).count(),
    queryPage: (offset, limit) =>
      db.products
        .where('[store_id+name]')
        .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
        .offset(offset)
        .limit(limit)
        .toArray(),
    searchItems: (q) => {
      const lower = q.toLowerCase();
      return db.products
        .where('store_id')
        .equals(storeId)
        .filter((p) => p.name.toLowerCase().includes(lower) || p.barcode.includes(lower))
        .toArray();
    },
  });

  // 2. Pagination مفهرس لسجل حركات المخزون (أكثر جدول يتضخم في التطبيق)
  const paginatedMovements = usePaginatedDexie<StockMovement>({
    pageSize: 15,
    deps: [storeId],
    countTotal: () => db.stock_movements.where('store_id').equals(storeId).count(),
    queryPage: (offset, limit) =>
      db.stock_movements
        .where('[store_id+created_at]')
        .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
        .reverse()
        .offset(offset)
        .limit(limit)
        .toArray(),
  });

  // حساب الرصيد للـ 20 صنف المعروضين فقط
  const pageStockMap = useLiveQuery(
    () =>
      getStockMapForProductIds(
        storeId,
        paginatedInventory.items.map((p) => p.id),
      ),
    [storeId, paginatedInventory.items],
    {} as Record<string, number>,
  );

  // جلب أسماء الأصناف للـ 15 حركة المعروضة فقط في سجل الحركات
  const movementProductNames = useLiveQuery(
    async () => {
      const ids = Array.from(new Set(paginatedMovements.items.map((m) => m.product_id)));
      if (ids.length === 0) return new Map<string, string>();
      const list = await db.products.bulkGet(ids);
      const map = new Map<string, string>();
      for (const p of list) {
        if (p) map.set(p.id, p.name);
      }
      return map;
    },
    [paginatedMovements.items],
    new Map<string, string>(),
  );

  const handleSaveAdjustment = async (e: FormEvent) => {
    e.preventDefault();
    if (!adjustProduct) return;

    const delta = parseInt(qtyDeltaInput, 10);
    if (!delta || Number.isNaN(delta)) return;

    const movement: StockMovement = {
      id: crypto.randomUUID(),
      store_id: storeId,
      product_id: adjustProduct.id,
      type: adjustType,
      qty_delta: delta,
      note:
        adjustNote.trim() ||
        (delta > 0 ? `تسوية جرد بالزيادة (+${delta})` : `تسوية جرد بالعجز (${delta})`),
      created_at: new Date().toISOString(),
    };

    await db.stock_movements.put(movement);
    await enqueueOutbox(
      'stock_movements',
      movement.id,
      movement as unknown as Record<string, unknown>,
    );
    void flushOutbox(false);

    setFeedback(`تم تسجيل حركة مخزون للصنف (${adjustProduct.name}) بمقدار ${delta}`);
    setAdjustProduct(null);
    setQtyDeltaInput('');
    setAdjustNote('');
  };

  return (
    <div className="space-y-5">
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Warehouse className="w-5 h-5 text-emerald-600" />
          <h2 className="font-extrabold text-slate-800 text-base">
            أرصدة المخزون والجرد ({paginatedInventory.totalItems} صنف)
          </h2>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              paginatedInventory.setPage(1);
            }}
            placeholder="بحث باسم الصنف أو الباركود..."
            className="w-full pr-9 pl-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none"
          />
        </div>
      </div>

      {feedback && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          <span>{feedback}</span>
        </div>
      )}

      {/* جدول أرصدة المخزون مع Pagination */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-160 text-xs md:text-sm text-right">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="p-3">الصنف</th>
                <th className="p-3">الباركود</th>
                <th className="p-3 text-center">الرصيد الحالي</th>
                <th className="p-3 text-center">حد الطلب</th>
                <th className="p-3">قيمة المخزون بالتكلفة</th>
                <th className="p-3 text-center">تسوية جرد</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedInventory.items.map((p) => {
                const stock = pageStockMap[p.id] ?? 0;
                const isLow = stock <= p.min_stock;

                return (
                  <tr key={p.id} style={{ contentVisibility: 'auto' }}>
                    <td className="p-3 font-bold text-slate-800">{p.name}</td>
                    <td className="p-3 font-mono text-slate-500">{p.barcode}</td>
                    <td className="p-3 text-center">
                      <span
                        className={`px-2.5 py-0.5 rounded-full font-extrabold ${
                          stock <= 0
                            ? 'bg-rose-100 text-rose-700'
                            : isLow
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-emerald-50 text-emerald-700'
                        }`}
                      >
                        {stock}
                      </span>
                    </td>
                    <td className="p-3 text-center text-slate-500">{p.min_stock}</td>
                    <td className="p-3 font-bold text-slate-700">
                      {formatMoney(Math.max(0, stock) * p.cost_piasters)} {settings.currencyLabel}
                    </td>
                    <td className="p-3 text-center">
                      <button
                        type="button"
                        onClick={() => {
                          setAdjustProduct(p);
                          setAdjustType('adjustment');
                          setQtyDeltaInput('');
                          setAdjustNote('');
                        }}
                        className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold inline-flex items-center gap-1"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        تعديل الكمية
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <PaginationBar
          page={paginatedInventory.page}
          totalPages={paginatedInventory.totalPages}
          totalItems={paginatedInventory.totalItems}
          pageSize={paginatedInventory.pageSize}
          onPageChange={paginatedInventory.setPage}
          onPageSizeChange={paginatedInventory.setPageSize}
        />
      </div>

      {/* سجل حركات المخزون مع Pagination */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-100 font-bold text-sm text-slate-800 flex items-center gap-2">
          <History className="w-4 h-4 text-emerald-600" />
          سجل حركات المخزون التفصيلي ({paginatedMovements.totalItems})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-160 text-xs md:text-sm text-right">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="p-3">التاريخ</th>
                <th className="p-3">الصنف</th>
                <th className="p-3">النوع</th>
                <th className="p-3 text-center">التغيير</th>
                <th className="p-3">ملاحظة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedMovements.items.map((mv) => (
                <tr key={mv.id} style={{ contentVisibility: 'auto' }}>
                  <td className="p-3 text-slate-500">
                    {new Date(mv.created_at).toLocaleString('ar-EG')}
                  </td>
                  <td className="p-3 font-bold text-slate-800">
                    {movementProductNames.get(mv.product_id) ?? 'صنف'}
                  </td>
                  <td className="p-3">
                    <span
                      className={`px-2 py-0.5 rounded-full font-bold ${
                        mv.type === 'sale'
                          ? 'bg-rose-50 text-rose-700'
                          : mv.type === 'purchase'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-indigo-50 text-indigo-700'
                      }`}
                    >
                      {mv.type === 'sale'
                        ? 'بيع'
                        : mv.type === 'purchase'
                          ? 'توريد'
                          : 'تسوية / مرتجع'}
                    </span>
                  </td>
                  <td
                    className={`p-3 text-center font-extrabold ${
                      mv.qty_delta >= 0 ? 'text-emerald-700' : 'text-rose-600'
                    }`}
                  >
                    {mv.qty_delta > 0 ? `+${mv.qty_delta}` : mv.qty_delta}
                  </td>
                  <td className="p-3 text-slate-500">{mv.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <PaginationBar
          page={paginatedMovements.page}
          totalPages={paginatedMovements.totalPages}
          totalItems={paginatedMovements.totalItems}
          pageSize={paginatedMovements.pageSize}
          onPageChange={paginatedMovements.setPage}
          onPageSizeChange={paginatedMovements.setPageSize}
        />
      </div>

      {adjustProduct && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 max-h-[92dvh] overflow-y-auto custom-scrollbar shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-extrabold text-slate-800 text-sm">
                تسوية مخزون: {adjustProduct.name}
              </h3>
              <button
                type="button"
                onClick={() => setAdjustProduct(null)}
                className="text-slate-400"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveAdjustment} className="space-y-3 text-xs">
              <select
                value={adjustType}
                onChange={(e) => setAdjustType(e.target.value as 'purchase' | 'adjustment')}
                className="w-full p-2.5 rounded-xl border border-slate-300 bg-white"
              >
                <option value="adjustment">تسوية جرد (زيادة أو عجز/تالف)</option>
                <option value="purchase">إضافة رصيد توريد مباشر</option>
              </select>

              <input
                type="number"
                required
                placeholder="الكمية (مثال: 10 للإضافة أو -2 للعجز)"
                value={qtyDeltaInput}
                onChange={(e) => setQtyDeltaInput(e.target.value)}
                className="w-full p-2.5 rounded-xl border border-slate-300"
              />

              <input
                type="text"
                placeholder="سبب التسوية..."
                value={adjustNote}
                onChange={(e) => setAdjustNote(e.target.value)}
                className="w-full p-2.5 rounded-xl border border-slate-300"
              />

              <button
                type="submit"
                className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm"
              >
                حفظ حركة المخزون
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
