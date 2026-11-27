import { useState, type FormEvent } from 'react';
import Dexie from 'dexie';
import { useLiveQuery } from 'dexie-react-hooks';
import { Package, Plus, Search, Edit3, CheckCircle2, X, Power } from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { getStockMapForProductIds } from '../../infrastructure/db/aggregators';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import { usePaginatedDexie } from '../../shared/hooks/usePaginatedQuery';
import { PaginationBar } from '../../shared/components/PaginationBar';
import { useAuth } from '../auth/auth-context';
import { useSettings } from '../settings/settings-context';
import type { Product, StockMovement } from '../../core/types';
import { formatMoney, toPiasters } from '../../core/money';

export function ProductsPage() {
  const { storeId } = useAuth();
  const { settings } = useSettings();

  const [searchQuery, setSearchQuery] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);

  const [name, setName] = useState('');
  const [category, setCategory] = useState('عام');
  const [barcode, setBarcode] = useState('');
  const [costInput, setCostInput] = useState('');
  const [priceInput, setPriceInput] = useState('');
  const [minStockInput, setMinStockInput] = useState('5');
  const [initialStockInput, setInitialStockInput] = useState('0');
  const [feedback, setFeedback] = useState<string | null>(null);

  // Pagination مفهرس للأصناف
  const paginatedProducts = usePaginatedDexie<Product>({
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
        .filter(
          (p) =>
            p.name.toLowerCase().includes(lower) ||
            p.barcode.includes(lower) ||
            p.category.toLowerCase().includes(lower),
        )
        .toArray();
    },
  });

  // حساب رصيد المخزون للـ 20 صنف المعروضين فقط
  const pageStockMap = useLiveQuery(
    () =>
      getStockMapForProductIds(
        storeId,
        paginatedProducts.items.map((p) => p.id),
      ),
    [storeId, paginatedProducts.items],
    {} as Record<string, number>,
  );

  const openAddModal = () => {
    setEditingProduct(null);
    setName('');
    setCategory('عام');
    setBarcode(String(Math.floor(1000000 + Math.random() * 9000000)));
    setCostInput('');
    setPriceInput('');
    setMinStockInput('5');
    setInitialStockInput('0');
    setModalOpen(true);
  };

  const openEditModal = (product: Product) => {
    setEditingProduct(product);
    setName(product.name);
    setCategory(product.category);
    setBarcode(product.barcode);
    setCostInput((product.cost_piasters / 100).toFixed(2));
    setPriceInput((product.price_piasters / 100).toFixed(2));
    setMinStockInput(String(product.min_stock));
    setInitialStockInput('0');
    setModalOpen(true);
  };

  const handleSaveProduct = async (e: FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) return;

    const now = new Date().toISOString();
    const costPiasters = Math.max(0, toPiasters(costInput || 0));
    const pricePiasters = Math.max(0, toPiasters(priceInput || 0));
    const minStock = Math.max(0, parseInt(minStockInput || '0', 10));

    if (editingProduct) {
      const updated: Product = {
        ...editingProduct,
        name: cleanName,
        category: category.trim() || 'عام',
        barcode: barcode.trim() || editingProduct.barcode,
        cost_piasters: costPiasters,
        price_piasters: pricePiasters,
        min_stock: minStock,
        updated_at: now,
      };
      await db.products.put(updated);
      await enqueueOutbox('products', updated.id, updated as unknown as Record<string, unknown>);
      setFeedback(`تم تحديث الصنف (${updated.name}) بنجاح`);
    } else {
      const newProduct: Product = {
        id: crypto.randomUUID(),
        store_id: storeId,
        name: cleanName,
        category: category.trim() || 'عام',
        barcode: barcode.trim() || String(Date.now()),
        cost_piasters: costPiasters,
        price_piasters: pricePiasters,
        min_stock: minStock,
        is_active: true,
        updated_at: now,
      };

      const initialQty = Math.max(0, parseInt(initialStockInput || '0', 10));
      await db.transaction('rw', [db.products, db.stock_movements, db.outbox], async () => {
        await db.products.put(newProduct);
        await enqueueOutbox(
          'products',
          newProduct.id,
          newProduct as unknown as Record<string, unknown>,
        );

        if (initialQty > 0) {
          const mv: StockMovement = {
            id: crypto.randomUUID(),
            store_id: storeId,
            product_id: newProduct.id,
            type: 'purchase',
            qty_delta: initialQty,
            note: 'رصيد افتتاحي عند إضافة الصنف',
            created_at: now,
          };
          await db.stock_movements.put(mv);
          await enqueueOutbox('stock_movements', mv.id, mv as unknown as Record<string, unknown>);
        }
      });
      setFeedback(`تم إضافة الصنف (${newProduct.name}) بنجاح`);
    }

    void flushOutbox(false);
    setModalOpen(false);
  };

  const handleToggleActive = async (product: Product) => {
    const updated: Product = {
      ...product,
      is_active: product.is_active === false,
      updated_at: new Date().toISOString(),
    };
    await db.products.put(updated);
    await enqueueOutbox('products', updated.id, updated as unknown as Record<string, unknown>);
    void flushOutbox(false);
  };

  return (
    <div className="space-y-4">
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Package className="w-5 h-5 text-emerald-600" />
          <h2 className="font-extrabold text-slate-800 text-base">
            إدارة الأصناف والأسعار ({paginatedProducts.totalItems})
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2 flex-1 max-w-md justify-end">
          <div className="relative flex-1 min-w-45">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                paginatedProducts.setPage(1);
              }}
              placeholder="بحث بالاسم أو الباركود أو التصنيف..."
              className="w-full pr-9 pl-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={openAddModal}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            صنف جديد
          </button>
        </div>
      </div>

      {feedback && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          <span>{feedback}</span>
        </div>
      )}

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="p-3">الصنف</th>
                <th className="p-3">التصنيف</th>
                <th className="p-3">الباركود</th>
                <th className="p-3">سعر التكلفة</th>
                <th className="p-3">سعر البيع</th>
                <th className="p-3">الربح للقطعة</th>
                <th className="p-3 text-center">المخزون</th>
                <th className="p-3 text-center">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedProducts.items.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-10 text-center text-slate-400">
                    لا توجد أصناف مطابقة للبحث
                  </td>
                </tr>
              ) : (
                paginatedProducts.items.map((p) => {
                  const stock = pageStockMap[p.id] ?? 0;
                  const margin = p.price_piasters - p.cost_piasters;
                  const active = p.is_active !== false;

                  return (
                    <tr
                      key={p.id}
                      style={{ contentVisibility: 'auto' }}
                      className={active ? '' : 'opacity-50 bg-slate-50'}
                    >
                      <td className="p-3 font-bold text-slate-800">{p.name}</td>
                      <td className="p-3">
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                          {p.category}
                        </span>
                      </td>
                      <td className="p-3 font-mono text-slate-600">{p.barcode}</td>
                      <td className="p-3 text-slate-600">
                        {formatMoney(p.cost_piasters)} {settings.currencyLabel}
                      </td>
                      <td className="p-3 font-extrabold text-emerald-700">
                        {formatMoney(p.price_piasters)} {settings.currencyLabel}
                      </td>
                      <td className="p-3 font-bold text-indigo-700">
                        {formatMoney(margin)} {settings.currencyLabel}
                      </td>
                      <td className="p-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full font-bold ${
                            stock <= p.min_stock
                              ? 'bg-rose-50 text-rose-700'
                              : 'bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {stock}
                        </span>
                      </td>
                      <td className="p-3">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(p)}
                            title="تعديل"
                            className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleActive(p)}
                            title={active ? 'تعطيل الصنف' : 'تفعيل الصنف'}
                            className={`p-1.5 rounded-lg ${
                              active
                                ? 'bg-amber-50 text-amber-700 hover:bg-amber-100'
                                : 'bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            <Power className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <PaginationBar
          page={paginatedProducts.page}
          totalPages={paginatedProducts.totalPages}
          totalItems={paginatedProducts.totalItems}
          pageSize={paginatedProducts.pageSize}
          onPageChange={paginatedProducts.setPage}
          onPageSizeChange={paginatedProducts.setPageSize}
        />
      </div>

      {modalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-extrabold text-slate-800">
                {editingProduct ? 'تعديل بيانات الصنف' : 'إضافة صنف جديد'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveProduct} className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-600 mb-1">اسم الصنف *</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-slate-300"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-bold text-slate-600 mb-1">التصنيف</label>
                  <input
                    type="text"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-300"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-600 mb-1">الباركود</label>
                  <input
                    type="text"
                    value={barcode}
                    onChange={(e) => setBarcode(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-300 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-bold text-slate-600 mb-1">
                    سعر التكلفة ({settings.currencyLabel})
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={costInput}
                    onChange={(e) => setCostInput(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-300"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-600 mb-1">
                    سعر البيع ({settings.currencyLabel})
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={priceInput}
                    onChange={(e) => setPriceInput(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-300"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-bold text-slate-600 mb-1">
                    حد التنبيه (أقل كمية)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={minStockInput}
                    onChange={(e) => setMinStockInput(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-300"
                  />
                </div>
                {!editingProduct && (
                  <div>
                    <label className="block font-bold text-slate-600 mb-1">الكمية الافتتاحية</label>
                    <input
                      type="number"
                      min="0"
                      value={initialStockInput}
                      onChange={(e) => setInitialStockInput(e.target.value)}
                      className="w-full p-2.5 rounded-xl border border-slate-300"
                    />
                  </div>
                )}
              </div>

              <button
                type="submit"
                className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm"
              >
                حفظ البيانات
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
