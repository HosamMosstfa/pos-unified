import { useState, useMemo, type FormEvent } from 'react';
import Dexie from 'dexie';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Warehouse,
  Search,
  SlidersHorizontal,
  History,
  CheckCircle2,
  X,
  Download,
  ClipboardCheck,
  AlertTriangle,
  CalendarClock,
  Save,
  Boxes,
} from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { getStockMapForProductIds } from '../../infrastructure/db/aggregators';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import { recordAuditLog } from '../../core/security';
import {
  calculateInventoryValuation,
  matchesInventoryFilter,
  getProductExpiryDate,
  getProductExpiryStatus,
  buildStocktakeMovements,
  exportInventoryCsv,
  type InventoryStockFilter,
  type StocktakeDraftLine,
} from '../../core/inventoryTools';
import {
  getEffectiveAvailableStock,
  getSubItemCostPiasters,
  normalizeSubItems,
} from '../../core/subItemsEngine';
import { usePaginatedDexie } from '../../shared/hooks/usePaginatedQuery';
import { PaginationBar } from '../../shared/components/PaginationBar';
import { useAuth } from '../auth/auth-context';
import { useSettings } from '../settings/settings-context';
import type { Product, StockMovement } from '../../core/types';
import { formatMoney } from '../../core/money';

function buildEffectiveStockMap(
  products: Product[],
  rawStockMap: Record<string, number>,
  productsById: Map<string, Product>,
): Record<string, number> {
  const effectiveMap: Record<string, number> = { ...rawStockMap };
  for (const p of products) {
    if (normalizeSubItems(p.sub_items).length > 0) {
      effectiveMap[p.id] = getEffectiveAvailableStock(p, rawStockMap, productsById);
    }
  }
  return effectiveMap;
}

export function InventoryPage() {
  const { storeId, role, userName } = useAuth();
  const { settings } = useSettings();

  const [searchQuery, setSearchQuery] = useState('');
  const [stockFilter, setStockFilter] = useState<InventoryStockFilter>('all');
  const [stocktakeMode, setStocktakeMode] = useState(false);
  const [countedInputs, setCountedInputs] = useState<Record<string, string>>({});
  const [stocktakeNote, setStocktakeNote] = useState('');

  const [adjustProduct, setAdjustProduct] = useState<Product | null>(null);
  const [adjustType, setAdjustType] = useState<'purchase' | 'adjustment'>('adjustment');
  const [qtyDeltaInput, setQtyDeltaInput] = useState('');
  const [adjustNote, setAdjustNote] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const [{ todayIso, soonCutoffIso }] = useState(() => {
    const now = Date.now();
    return {
      todayIso: new Date(now).toISOString().slice(0, 10),
      soonCutoffIso: new Date(now + 30 * 86_400_000).toISOString().slice(0, 10),
    };
  });

  const inventoryOverview = useLiveQuery(
    async () => {
      const products = await db.products.where('store_id').equals(storeId).toArray();
      const productsById = new Map<string, Product>(products.map((p) => [p.id, p]));
      const rawStockMap = await getStockMapForProductIds(
        storeId,
        products.map((p) => p.id),
      );
      const stockMap = buildEffectiveStockMap(products, rawStockMap, productsById);
      const summary = calculateInventoryValuation(products, stockMap, todayIso, soonCutoffIso);
      return { products, productsById, stockMap, summary };
    },
    [storeId, todayIso, soonCutoffIso],
    {
      products: [] as Product[],
      productsById: new Map<string, Product>(),
      stockMap: {} as Record<string, number>,
      summary: {
        totalSkus: 0,
        activeSkus: 0,
        totalUnits: 0,
        totalCostValuePiasters: 0,
        totalRetailValuePiasters: 0,
        potentialProfitPiasters: 0,
        lowStockCount: 0,
        outOfStockCount: 0,
        expiredCount: 0,
        expiringSoonCount: 0,
      },
    },
  );

  const paginatedInventory = usePaginatedDexie<Product>({
    pageSize: 20,
    searchQuery: stockFilter === 'all' ? searchQuery : `${stockFilter}:${searchQuery}`,
    deps: [storeId, stockFilter, todayIso, soonCutoffIso],
    countTotal: () =>
      stockFilter === 'all'
        ? db.products.where('store_id').equals(storeId).count()
        : Promise.resolve(0),
    queryPage: (offset, limit) =>
      db.products
        .where('[store_id+name]')
        .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
        .offset(offset)
        .limit(limit)
        .toArray(),
    searchItems: async () => {
      const lower = searchQuery.trim().toLowerCase();
      const all = await db.products
        .where('[store_id+name]')
        .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
        .toArray();
      const mapById = new Map<string, Product>(all.map((p) => [p.id, p]));
      const rawMap = await getStockMapForProductIds(
        storeId,
        all.map((p) => p.id),
      );
      const effectiveMap = buildEffectiveStockMap(all, rawMap, mapById);

      return all.filter((p) => {
        const matchesText =
          !lower ||
          p.name.toLowerCase().includes(lower) ||
          p.barcode.includes(lower) ||
          p.category.toLowerCase().includes(lower);
        if (!matchesText) return false;
        return matchesInventoryFilter(
          p,
          effectiveMap[p.id] ?? 0,
          stockFilter,
          todayIso,
          soonCutoffIso,
        );
      });
    },
  });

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

  const stocktakeLines = useMemo<StocktakeDraftLine[]>(() => {
    if (!stocktakeMode) return [];
    const lines: StocktakeDraftLine[] = [];

    for (const product of inventoryOverview.products) {
      if (normalizeSubItems(product.sub_items).length > 0) continue;
      const rawVal = countedInputs[product.id];
      if (rawVal === undefined || rawVal.trim() === '') continue;
      const counted = Number(rawVal);
      if (!Number.isFinite(counted) || counted < 0) continue;

      const systemStock = inventoryOverview.stockMap[product.id] ?? 0;
      const variance = Number((counted - systemStock).toFixed(3));
      if (variance === 0) continue;

      lines.push({
        product,
        systemStock,
        countedStock: counted,
        variance,
        varianceCostPiasters: Math.round(variance * product.cost_piasters),
      });
    }

    return lines;
  }, [stocktakeMode, countedInputs, inventoryOverview.products, inventoryOverview.stockMap]);

  const handleSaveAdjustment = async (e: FormEvent) => {
    e.preventDefault();
    if (!adjustProduct) return;
    if (normalizeSubItems(adjustProduct.sub_items).length > 0) return;

    const delta = Number(qtyDeltaInput);
    if (!delta || !Number.isFinite(delta)) return;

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

    await db.transaction('rw', [db.stock_movements, db.audit_logs, db.outbox], async () => {
      await db.stock_movements.put(movement);
      await enqueueOutbox(
        'stock_movements',
        movement.id,
        movement as unknown as Record<string, unknown>,
      );
      await recordAuditLog({
        storeId,
        actorRole: role,
        actorName: userName,
        action: 'stock_adjustment',
        entityId: adjustProduct.id,
        details: `تعديل رصيد (${adjustProduct.name}) بمقدار ${delta > 0 ? `+${delta}` : delta} — ${movement.note}`,
      });
    });

    void flushOutbox(false);

    setFeedback(`تم تسجيل حركة مخزون للصنف (${adjustProduct.name}) بمقدار ${delta}`);
    setAdjustProduct(null);
    setQtyDeltaInput('');
    setAdjustNote('');
  };

  const handleCommitStocktake = async () => {
    if (stocktakeLines.length === 0) return;
    const movements = buildStocktakeMovements({
      storeId,
      lines: stocktakeLines,
      note: stocktakeNote,
    });
    if (movements.length === 0) return;

    await db.transaction('rw', [db.stock_movements, db.audit_logs, db.outbox], async () => {
      await db.stock_movements.bulkPut(movements);
      for (const mv of movements) {
        await enqueueOutbox('stock_movements', mv.id, mv as unknown as Record<string, unknown>);
      }
      await recordAuditLog({
        storeId,
        actorRole: role,
        actorName: userName,
        action: 'stock_adjustment',
        details: `اعتماد جلسة جرد فعلي لعدد ${movements.length} صنف${stocktakeNote.trim() ? ` (${stocktakeNote.trim()})` : ''}`,
      });
    });

    void flushOutbox(false);
    setCountedInputs({});
    setStocktakeNote('');
    setStocktakeMode(false);
    setFeedback(`تم اعتماد فروقات الجرد الفعلي لعدد (${movements.length}) صنف وتحديث الأرصدة`);
  };

  const { summary, stockMap, productsById } = inventoryOverview;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-sm">
          <p className="text-xs text-slate-500">قيمة المخزون بالتكلفة</p>
          <p className="text-lg sm:text-xl font-extrabold text-slate-800 mt-1">
            {formatMoney(summary.totalCostValuePiasters, settings.currencyCode)}{' '}
            <span className="text-xs font-normal">{settings.currencyLabel}</span>
          </p>
          <p className="text-[0.7rem] text-slate-400 mt-0.5">
            إجمالي الوحدات: {summary.totalUnits}
          </p>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-sm">
          <p className="text-xs text-slate-500">القيمة البيعية المتوقعة</p>
          <p className="text-lg sm:text-xl font-extrabold text-emerald-700 mt-1">
            {formatMoney(summary.totalRetailValuePiasters, settings.currencyCode)}{' '}
            <span className="text-xs font-normal">{settings.currencyLabel}</span>
          </p>
          <p className="text-[0.7rem] text-emerald-600 mt-0.5">
            ربح متوقع: {formatMoney(summary.potentialProfitPiasters, settings.currencyCode)}{' '}
            {settings.currencyLabel}
          </p>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-sm">
          <p className="text-xs text-slate-500">نواقص ونفاد المخزون</p>
          <div className="flex items-baseline gap-3 mt-1">
            <span className="text-lg sm:text-xl font-extrabold text-rose-600">
              {summary.outOfStockCount} نفد
            </span>
            <span className="text-sm font-bold text-amber-600">{summary.lowStockCount} منخفض</span>
          </div>
          <p className="text-[0.7rem] text-slate-400 mt-0.5">أصناف نشطة: {summary.activeSkus}</p>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-sm">
          <p className="text-xs text-slate-500">تنبيهات الصلاحية (30 يوم)</p>
          <div className="flex items-baseline gap-3 mt-1">
            <span className="text-lg sm:text-xl font-extrabold text-rose-600">
              {summary.expiredCount} منتهي
            </span>
            <span className="text-sm font-bold text-amber-600">
              {summary.expiringSoonCount} قريب
            </span>
          </div>
          <p className="text-[0.7rem] text-slate-400 mt-0.5">مراقبة التواريخ تلقائياً</p>
        </div>
      </div>

      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Warehouse className="w-5 h-5 text-emerald-600" />
            <h2 className="font-extrabold text-slate-800 text-base">
              أرصدة المخزون والجرد ({paginatedInventory.totalItems} صنف)
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-64">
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

            <button
              type="button"
              onClick={() => {
                setStocktakeMode((prev) => !prev);
                setCountedInputs({});
              }}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 border transition ${
                stocktakeMode
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100'
              }`}
            >
              <ClipboardCheck className="w-4 h-4" />
              {stocktakeMode ? 'إلغاء وضع الجرد' : 'جرد فعلي سريع'}
            </button>

            <button
              type="button"
              onClick={() =>
                exportInventoryCsv({
                  products: inventoryOverview.products,
                  stockMap,
                  currencyCode: settings.currencyCode,
                })
              }
              className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5"
            >
              <Download className="w-4 h-4" />
              تصدير CSV
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: `الكل (${summary.totalSkus})` },
              { id: 'out', label: `نفد الرصيد (${summary.outOfStockCount})` },
              { id: 'low', label: `حد الطلب (${summary.lowStockCount})` },
              {
                id: 'expiring',
                label: `قريب/منتهي الصلاحية (${summary.expiredCount + summary.expiringSoonCount})`,
              },
            ] as const
          ).map((pill) => (
            <button
              key={pill.id}
              type="button"
              onClick={() => {
                setStockFilter(pill.id);
                paginatedInventory.setPage(1);
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                stockFilter === pill.id
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {pill.label}
            </button>
          ))}
        </div>

        {stocktakeMode && (
          <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-indigo-900 font-bold">
              <AlertTriangle className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>
                أدخل الكمية الفعلية الموجودة على الرف؛ سيتم احتساب الفرق تلقائياً (
                {stocktakeLines.length} صنف به فرق)
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                placeholder="ملاحظة جلسة الجرد (اختياري)..."
                value={stocktakeNote}
                onChange={(e) => setStocktakeNote(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-indigo-300 bg-white text-xs w-52"
              />
              <button
                type="button"
                disabled={stocktakeLines.length === 0}
                onClick={() => void handleCommitStocktake()}
                className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-bold inline-flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" />
                اعتماد فروقات الجرد ({stocktakeLines.length})
              </button>
            </div>
          </div>
        )}
      </div>

      {feedback && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          <span>{feedback}</span>
        </div>
      )}

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-160 text-xs md:text-sm text-right">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="p-3">الصنف</th>
                <th className="p-3">الباركود</th>
                <th className="p-3 text-center">الرصيد الحالي</th>
                {stocktakeMode && <th className="p-3 text-center">العدد الفعلي</th>}
                <th className="p-3 text-center">حد الطلب</th>
                <th className="p-3">الصلاحية</th>
                <th className="p-3">قيمة المخزون بالتكلفة</th>
                <th className="p-3 text-center">تسوية جرد</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedInventory.items.length === 0 ? (
                <tr>
                  <td colSpan={stocktakeMode ? 8 : 7} className="p-10 text-center text-slate-400">
                    لا توجد أصناف مطابقة للفلتر أو البحث الحالي
                  </td>
                </tr>
              ) : (
                paginatedInventory.items.map((p) => {
                  const stock = stockMap[p.id] ?? 0;
                  const isLow = stock <= p.min_stock;
                  const isComposite = normalizeSubItems(p.sub_items).length > 0;
                  const unitCost =
                    p.cost_piasters > 0 ? p.cost_piasters : getSubItemCostPiasters(p, productsById);
                  const expiry = getProductExpiryDate(p);
                  const expStatus = getProductExpiryStatus(p, todayIso, soonCutoffIso);
                  const rawCounted = countedInputs[p.id] ?? '';
                  const parsedCounted = rawCounted.trim() === '' ? null : Number(rawCounted);
                  const lineDiff =
                    parsedCounted !== null && Number.isFinite(parsedCounted)
                      ? Number((parsedCounted - stock).toFixed(3))
                      : 0;

                  return (
                    <tr key={p.id} style={{ contentVisibility: 'auto' }}>
                      <td className="p-3 font-bold text-slate-800">
                        <div>{p.name}</div>
                        {isComposite && (
                          <span className="inline-flex items-center gap-1 mt-0.5 text-[0.65rem] px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 font-bold">
                            <Boxes className="w-3 h-3" />
                            صنف مركّب
                          </span>
                        )}
                      </td>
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
                      {stocktakeMode && (
                        <td className="p-3 text-center">
                          {isComposite ? (
                            <span className="text-[0.7rem] text-slate-400 font-bold">
                              يُحسب تلقائياً
                            </span>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <input
                                type="number"
                                step="any"
                                min="0"
                                placeholder={String(stock)}
                                value={rawCounted}
                                onChange={(e) =>
                                  setCountedInputs((prev) => ({ ...prev, [p.id]: e.target.value }))
                                }
                                className="w-20 p-1.5 rounded-lg border border-indigo-300 text-center font-bold text-xs"
                              />
                              {lineDiff !== 0 && (
                                <span
                                  className={`text-[0.7rem] font-extrabold ${
                                    lineDiff > 0 ? 'text-emerald-700' : 'text-rose-600'
                                  }`}
                                >
                                  {lineDiff > 0 ? `+${lineDiff}` : lineDiff}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                      )}
                      <td className="p-3 text-center text-slate-500">{p.min_stock}</td>
                      <td className="p-3">
                        {!expiry ? (
                          <span className="text-slate-400">-</span>
                        ) : (
                          <span
                            className={`px-2 py-0.5 rounded-full font-bold inline-flex items-center gap-1 ${
                              expStatus === 'expired'
                                ? 'bg-rose-100 text-rose-700'
                                : expStatus === 'soon'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            <CalendarClock className="w-3 h-3" />
                            {expiry}
                          </span>
                        )}
                      </td>
                      <td className="p-3 font-bold text-slate-700">
                        {formatMoney(Math.max(0, stock) * unitCost, settings.currencyCode)}{' '}
                        {settings.currencyLabel}
                      </td>
                      <td className="p-3 text-center">
                        {isComposite ? (
                          <span className="text-[0.7rem] text-purple-700 font-bold">
                            مشتق من المكونات
                          </span>
                        ) : (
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
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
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
                step="any"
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
