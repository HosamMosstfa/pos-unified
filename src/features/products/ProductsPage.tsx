import { useState, useMemo, type FormEvent } from 'react';
import Dexie from 'dexie';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Package,
  Plus,
  Search,
  Edit3,
  CheckCircle2,
  AlertCircle,
  X,
  Power,
  Layers,
  CalendarClock,
  Download,
  Boxes,
  Trash2,
} from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { getStockMapForProductIds } from '../../infrastructure/db/aggregators';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import { recordAuditLog } from '../../core/security';
import { downloadCsvFile } from '../../core/exportCsv';
import {
  getEffectiveAvailableStock,
  getSubItemCostPiasters,
  normalizeSubItems,
  wouldCreateSubItemCycle,
} from '../../core/subItemsEngine';
import { usePaginatedDexie } from '../../shared/hooks/usePaginatedQuery';
import { PaginationBar } from '../../shared/components/PaginationBar';
import { useAuth } from '../auth/auth-context';
import { useSettings } from '../settings/settings-context';
import type { Product, ProductSubItem, StockMovement, SubItemDeductMode } from '../../core/types';
import { formatMoney, getCurrencyStep, toPiasters } from '../../core/money';

function formatEditableInput(piasters: number): string {
  if (!piasters) return '0';
  const val = piasters / 100;
  return piasters % 100 === 0 ? String(val) : val.toFixed(2);
}

export function ProductsPage() {
  const { storeId, role, userName } = useAuth();
  const { settings } = useSettings();

  const moneyStep = getCurrencyStep(settings.currencyCode);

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

  const [wholesaleMinQtyInput, setWholesaleMinQtyInput] = useState('');
  const [wholesalePriceInput, setWholesalePriceInput] = useState('');
  const [packName, setPackName] = useState('');
  const [packBarcode, setPackBarcode] = useState('');
  const [packSizeInput, setPackSizeInput] = useState('');
  const [packPriceInput, setPackPriceInput] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [vatInput, setVatInput] = useState('');

  const [subItems, setSubItems] = useState<ProductSubItem[]>([]);
  const [selectedSubProductId, setSelectedSubProductId] = useState('');
  const [subQtyInput, setSubQtyInput] = useState('1');
  const [subDeductMode, setSubDeductMode] = useState<SubItemDeductMode>('per_unit');
  const [subRestoreOnReturn, setSubRestoreOnReturn] = useState(true);

  const [modalError, setModalError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [{ todayIso, thirtyDaysLaterIso }] = useState(() => {
    const now = Date.now();
    return {
      todayIso: new Date(now).toISOString().slice(0, 10),
      thirtyDaysLaterIso: new Date(now + 30 * 86400000).toISOString().slice(0, 10),
    };
  });

  const allStoreProducts = useLiveQuery(
    () => db.products.where('store_id').equals(storeId).toArray(),
    [storeId],
    [] as Product[],
  );

  const productsById = useMemo(
    () => new Map<string, Product>(allStoreProducts.map((p) => [p.id, p])),
    [allStoreProducts],
  );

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
            (p.pack_barcode ?? '').includes(lower) ||
            p.category.toLowerCase().includes(lower),
        )
        .toArray();
    },
  });

  const pageStockMap = useLiveQuery(
    async () => {
      const items = paginatedProducts.items;
      if (items.length === 0) return {} as Record<string, number>;

      const neededIds = new Set<string>();
      const collectIds = (product: Product, visited: Set<string>) => {
        if (visited.has(product.id)) return;
        visited.add(product.id);
        neededIds.add(product.id);
        for (const sub of normalizeSubItems(product.sub_items)) {
          neededIds.add(sub.sub_product_id);
          const child = productsById.get(sub.sub_product_id);
          if (child) collectIds(child, visited);
        }
      };

      for (const item of items) {
        collectIds(item, new Set<string>());
      }

      const rawMap = await getStockMapForProductIds(storeId, Array.from(neededIds));
      const effectiveMap: Record<string, number> = { ...rawMap };
      for (const item of items) {
        if (normalizeSubItems(item.sub_items).length > 0) {
          effectiveMap[item.id] = getEffectiveAvailableStock(item, rawMap, productsById);
        }
      }
      return effectiveMap;
    },
    [storeId, paginatedProducts.items, productsById],
    {} as Record<string, number>,
  );

  const availableSubProducts = useMemo(() => {
    const parentId = editingProduct?.id ?? '';
    return allStoreProducts
      .filter(
        (p) =>
          p.is_active !== false &&
          p.id !== parentId &&
          !wouldCreateSubItemCycle(parentId, p.id, productsById),
      )
      .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  }, [allStoreProducts, editingProduct?.id, productsById]);

  const calculatedSubCostPiasters = useMemo(() => {
    if (subItems.length === 0) return 0;
    let total = 0;
    for (const sub of subItems) {
      const child = productsById.get(sub.sub_product_id);
      if (child && sub.qty_per_unit > 0) {
        total += Math.round(child.cost_piasters * sub.qty_per_unit);
      }
    }
    return total;
  }, [subItems, productsById]);

  const resetSubItemInputs = () => {
    setSelectedSubProductId('');
    setSubQtyInput('1');
    setSubDeductMode('per_unit');
    setSubRestoreOnReturn(true);
  };

  const openAddModal = () => {
    setEditingProduct(null);
    setModalError(null);
    setName('');
    setCategory('عام');
    setBarcode(String(Math.floor(1000000 + Math.random() * 9000000)));
    setCostInput('');
    setPriceInput('');
    setMinStockInput('5');
    setInitialStockInput('0');
    setWholesaleMinQtyInput('');
    setWholesalePriceInput('');
    setPackName('');
    setPackBarcode('');
    setPackSizeInput('');
    setPackPriceInput('');
    setExpiryDate('');
    setVatInput('');
    setSubItems([]);
    resetSubItemInputs();
    setModalOpen(true);
  };

  const openEditModal = (product: Product) => {
    setEditingProduct(product);
    setModalError(null);
    setName(product.name);
    setCategory(product.category);
    setBarcode(product.barcode);
    setCostInput(formatEditableInput(product.cost_piasters));
    setPriceInput(formatEditableInput(product.price_piasters));
    setMinStockInput(String(product.min_stock));
    setInitialStockInput('0');
    setWholesaleMinQtyInput(product.wholesale_min_qty ? String(product.wholesale_min_qty) : '');
    setWholesalePriceInput(
      product.wholesale_price_piasters ? formatEditableInput(product.wholesale_price_piasters) : '',
    );
    setPackName(product.pack_name ?? '');
    setPackBarcode(product.pack_barcode ?? '');
    setPackSizeInput(product.pack_size ? String(product.pack_size) : '');
    setPackPriceInput(
      product.pack_price_piasters ? formatEditableInput(product.pack_price_piasters) : '',
    );
    setExpiryDate(product.nearest_expiry_date ?? product.expiry_date ?? '');
    setVatInput(
      product.vat_percent === null || product.vat_percent === undefined
        ? ''
        : String(product.vat_percent),
    );
    setSubItems(normalizeSubItems(product.sub_items));
    resetSubItemInputs();
    setModalOpen(true);
  };

  const handleAddSubItem = () => {
    setModalError(null);
    if (!selectedSubProductId) return;
    const qty = Number(subQtyInput);
    if (!Number.isFinite(qty) || qty <= 0) {
      setModalError('كمية المكون الفرعي يجب أن تكون أكبر من صفر');
      return;
    }
    if (wouldCreateSubItemCycle(editingProduct?.id ?? '', selectedSubProductId, productsById)) {
      setModalError('لا يمكن إضافة هذا الصنف كمكون فرعي لتجنب التداخل الدائري');
      return;
    }

    const nextList = normalizeSubItems([
      ...subItems,
      {
        sub_product_id: selectedSubProductId,
        qty_per_unit: qty,
        deduct_mode: subDeductMode,
        restore_on_return: subRestoreOnReturn,
      },
    ]);
    setSubItems(nextList);

    const nextCost = nextList.reduce((sum, rule) => {
      const child = productsById.get(rule.sub_product_id);
      return sum + (child ? Math.round(child.cost_piasters * rule.qty_per_unit) : 0);
    }, 0);
    if ((!costInput || Number(costInput) === 0) && nextCost > 0) {
      setCostInput(formatEditableInput(nextCost));
    }

    resetSubItemInputs();
  };

  const handleRemoveSubItem = (subProductId: string, mode: SubItemDeductMode) => {
    setSubItems((prev) =>
      prev.filter((s) => !(s.sub_product_id === subProductId && s.deduct_mode === mode)),
    );
  };

  const handleSaveProduct = async (e: FormEvent) => {
    e.preventDefault();
    setModalError(null);

    const cleanName = name.trim();
    if (!cleanName) return;

    const cleanBarcode = barcode.trim() || String(Date.now());
    const cleanPackBarcode = packBarcode.trim();

    if (cleanPackBarcode && cleanBarcode === cleanPackBarcode) {
      setModalError('باركود الكرتونة يجب أن يختلف عن باركود القطعة');
      return;
    }

    const duplicate = await db.products
      .where('store_id')
      .equals(storeId)
      .filter(
        (p) =>
          p.id !== editingProduct?.id &&
          (p.barcode === cleanBarcode ||
            p.pack_barcode === cleanBarcode ||
            (Boolean(cleanPackBarcode) &&
              (p.barcode === cleanPackBarcode || p.pack_barcode === cleanPackBarcode))),
      )
      .first();

    if (duplicate) {
      setModalError(`هذا الباركود مستخدم بالفعل للصنف: (${duplicate.name})`);
      return;
    }

    const normalizedSubItems = normalizeSubItems(subItems);
    for (const rule of normalizedSubItems) {
      if (wouldCreateSubItemCycle(editingProduct?.id ?? '', rule.sub_product_id, productsById)) {
        setModalError('تم اكتشاف تداخل دائري في المكونات الفرعية');
        return;
      }
    }

    const now = new Date().toISOString();
    const rawCostPiasters = Math.max(0, toPiasters(costInput || 0, settings.currencyCode));
    const costPiasters =
      normalizedSubItems.length > 0 && rawCostPiasters === 0
        ? calculatedSubCostPiasters
        : rawCostPiasters;
    const pricePiasters = Math.max(0, toPiasters(priceInput || 0, settings.currencyCode));
    const minStock = Math.max(0, parseInt(minStockInput || '0', 10));

    const wholesaleMinQty = parseInt(wholesaleMinQtyInput || '0', 10);
    const wholesalePricePiasters = toPiasters(wholesalePriceInput || 0, settings.currencyCode);
    const packSize = parseInt(packSizeInput || '0', 10);
    const packPricePiasters = toPiasters(packPriceInput || 0, settings.currencyCode);
    const cleanExpiry = expiryDate.trim() || undefined;
    const parsedVat = vatInput.trim() === '' ? null : Number(vatInput);
    if (parsedVat !== null && (!Number.isFinite(parsedVat) || parsedVat < 0 || parsedVat > 100)) {
      setModalError('نسبة الضريبة لازم تكون بين 0 و100 (اتركها فاضية لو تتبع النسبة العامة)');
      return;
    }

    const extraFields: Partial<Product> = {
      wholesale_min_qty: wholesaleMinQty > 1 ? wholesaleMinQty : undefined,
      wholesale_price_piasters:
        wholesaleMinQty > 1 && wholesalePricePiasters > 0 ? wholesalePricePiasters : undefined,
      pack_name: packName.trim() || undefined,
      pack_barcode: cleanPackBarcode || undefined,
      pack_size: packSize > 1 ? packSize : undefined,
      pack_price_piasters: packSize > 1 && packPricePiasters > 0 ? packPricePiasters : undefined,
      expiry_date: cleanExpiry,
      nearest_expiry_date: cleanExpiry,
      vat_percent: parsedVat,
      sub_items: normalizedSubItems,
    };

    if (editingProduct) {
      const updated: Product = {
        ...editingProduct,
        ...extraFields,
        name: cleanName,
        category: category.trim() || 'عام',
        barcode: cleanBarcode,
        cost_piasters: costPiasters,
        price_piasters: pricePiasters,
        min_stock: minStock,
        updated_at: now,
      };
      await db.products.put(updated);
      await enqueueOutbox('products', updated.id, updated as unknown as Record<string, unknown>);

      if (
        editingProduct.price_piasters !== pricePiasters ||
        editingProduct.cost_piasters !== costPiasters
      ) {
        await recordAuditLog({
          storeId,
          actorRole: role,
          actorName: userName,
          action: 'price_change',
          entityId: updated.id,
          details: `تعديل سعر (${updated.name}): البيع من ${formatMoney(editingProduct.price_piasters, settings.currencyCode)} إلى ${formatMoney(pricePiasters, settings.currencyCode)}`,
        });
      }

      setFeedback(`تم تحديث الصنف (${updated.name}) بنجاح`);
    } else {
      const newProduct: Product = {
        id: crypto.randomUUID(),
        store_id: storeId,
        name: cleanName,
        category: category.trim() || 'عام',
        barcode: cleanBarcode,
        cost_piasters: costPiasters,
        price_piasters: pricePiasters,
        min_stock: minStock,
        is_active: true,
        updated_at: now,
        ...extraFields,
      };

      const initialQty =
        normalizedSubItems.length > 0 ? 0 : Math.max(0, parseInt(initialStockInput || '0', 10));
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

  const handleExportCsv = async () => {
    const all = await db.products.where('store_id').equals(storeId).toArray();
    const mapById = new Map<string, Product>(all.map((p) => [p.id, p]));
    const rawStockMap = await getStockMapForProductIds(
      storeId,
      all.map((p) => p.id),
    );
    downloadCsvFile(
      `products-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        'الاسم',
        'التصنيف',
        'الباركود',
        'النوع',
        'التكلفة',
        'سعر البيع',
        'سعر الجملة',
        'الرصيد المتاح',
        'الصلاحية',
      ],
      all.map((p) => {
        const subs = normalizeSubItems(p.sub_items);
        const effectiveStock =
          subs.length > 0
            ? getEffectiveAvailableStock(p, rawStockMap, mapById)
            : (rawStockMap[p.id] ?? 0);
        const unitCost = p.cost_piasters > 0 ? p.cost_piasters : getSubItemCostPiasters(p, mapById);

        return [
          p.name,
          p.category,
          p.barcode,
          subs.length > 0 ? `مركّب (${subs.length})` : 'عادي',
          formatMoney(unitCost, settings.currencyCode),
          formatMoney(p.price_piasters, settings.currencyCode),
          p.wholesale_price_piasters
            ? formatMoney(p.wholesale_price_piasters, settings.currencyCode)
            : '',
          effectiveStock,
          p.nearest_expiry_date ?? p.expiry_date ?? '',
        ];
      }),
    );
  };

  return (
    <div className="h-full w-full flex flex-col min-h-0 overflow-hidden gap-3">
      <div className="shrink-0 bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Package className="w-5 h-5 text-emerald-600 shrink-0" />
          <h2 className="font-extrabold text-slate-800 text-sm sm:text-base">
            إدارة الأصناف والوحدات ({paginatedProducts.totalItems})
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2 flex-1 max-w-lg justify-end">
          <div className="relative flex-1 min-w-44">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                paginatedProducts.setPage(1);
              }}
              placeholder="بحث بالاسم أو باركود القطعة أو الكرتونة..."
              className="w-full pr-9 pl-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => void handleExportCsv()}
            className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold flex items-center gap-1.5 shrink-0"
          >
            <Download className="w-4 h-4" />
            CSV
          </button>

          <button
            type="button"
            onClick={openAddModal}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shrink-0"
          >
            <Plus className="w-4 h-4" />
            صنف جديد
          </button>
        </div>
      </div>

      {feedback && (
        <div className="shrink-0 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{feedback}</span>
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="flex-1 min-h-0 overflow-auto custom-scrollbar">
          <table className="w-full min-w-160 text-xs md:text-sm text-right border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-50 text-slate-600 border-b border-slate-200 shadow-sm">
              <tr>
                <th className="p-3 whitespace-nowrap">الصنف والوحدات</th>
                <th className="p-3 whitespace-nowrap">التصنيف</th>
                <th className="p-3 whitespace-nowrap">الباركود</th>
                <th className="p-3 whitespace-nowrap">التكلفة</th>
                <th className="p-3 whitespace-nowrap">سعر البيع / الجملة</th>
                <th className="p-3 whitespace-nowrap">الصلاحية</th>
                <th className="p-3 text-center whitespace-nowrap">المخزون</th>
                <th className="p-3 text-center whitespace-nowrap">إجراءات</th>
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
                  const active = p.is_active !== false;
                  const subs = normalizeSubItems(p.sub_items);
                  const displayCost =
                    p.cost_piasters > 0 ? p.cost_piasters : getSubItemCostPiasters(p, productsById);
                  const productExpiry = p.nearest_expiry_date ?? p.expiry_date;
                  const isExpired = Boolean(productExpiry) && productExpiry! < todayIso;
                  const isExpiringSoon =
                    Boolean(productExpiry) && !isExpired && productExpiry! <= thirtyDaysLaterIso;

                  return (
                    <tr
                      key={p.id}
                      style={{ contentVisibility: 'auto' }}
                      className={active ? 'hover:bg-slate-50/70' : 'opacity-50 bg-slate-50'}
                    >
                      <td className="p-3 min-w-44">
                        <p className="font-bold text-slate-800">{p.name}</p>
                        <div className="flex flex-wrap items-center gap-1 mt-0.5">
                          {p.pack_name && p.pack_size && (
                            <span className="inline-flex items-center gap-1 text-[0.65rem] px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-bold">
                              <Layers className="w-3 h-3" />
                              {p.pack_name} = {p.pack_size} قطعة
                            </span>
                          )}
                          {subs.length > 0 && (
                            <span className="inline-flex items-center gap-1 text-[0.65rem] px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 font-bold">
                              <Boxes className="w-3 h-3" />
                              مركّب ({subs.length} مكونات)
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="p-3 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                          {p.category}
                        </span>
                      </td>
                      <td className="p-3 font-mono text-slate-600 whitespace-nowrap">
                        <div>{p.barcode}</div>
                        {p.pack_barcode && (
                          <div className="text-[0.65rem] text-indigo-600">
                            كرتونة: {p.pack_barcode}
                          </div>
                        )}
                      </td>
                      <td className="p-3 text-slate-600 whitespace-nowrap">
                        {formatMoney(displayCost, settings.currencyCode)} {settings.currencyLabel}
                      </td>
                      <td className="p-3 whitespace-nowrap">
                        <div className="font-extrabold text-emerald-700">
                          {formatMoney(p.price_piasters, settings.currencyCode)}{' '}
                          {settings.currencyLabel}
                        </div>
                        {p.wholesale_price_piasters && p.wholesale_min_qty && (
                          <div className="text-[0.65rem] font-bold text-amber-700">
                            جملة ({p.wholesale_min_qty}+):{' '}
                            {formatMoney(p.wholesale_price_piasters, settings.currencyCode)}
                          </div>
                        )}
                      </td>
                      <td className="p-3 whitespace-nowrap">
                        {!productExpiry ? (
                          <span className="text-slate-400">-</span>
                        ) : (
                          <span
                            className={`px-2 py-0.5 rounded-full font-bold inline-flex items-center gap-1 ${
                              isExpired
                                ? 'bg-rose-100 text-rose-700'
                                : isExpiringSoon
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            <CalendarClock className="w-3 h-3" />
                            {productExpiry}
                          </span>
                        )}
                      </td>
                      <td className="p-3 text-center whitespace-nowrap">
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
                      <td className="p-3 whitespace-nowrap">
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

        <div className="shrink-0 border-t border-slate-200 bg-white">
          <PaginationBar
            page={paginatedProducts.page}
            totalPages={paginatedProducts.totalPages}
            totalItems={paginatedProducts.totalItems}
            pageSize={paginatedProducts.pageSize}
            onPageChange={paginatedProducts.setPage}
            onPageSizeChange={paginatedProducts.setPageSize}
          />
        </div>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 z-50">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-4 sm:p-5 shadow-xl space-y-4 max-h-[92dvh] overflow-y-auto custom-scrollbar">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-extrabold text-slate-800 text-sm sm:text-base">
                {editingProduct ? 'تعديل بيانات الصنف والوحدات' : 'إضافة صنف جديد'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {modalError && (
              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{modalError}</span>
              </div>
            )}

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

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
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
                  <label className="block font-bold text-slate-600 mb-1">باركود القطعة</label>
                  <input
                    type="text"
                    value={barcode}
                    onChange={(e) => setBarcode(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-300 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-600 mb-1">أقرب صلاحية</label>
                  <input
                    type="date"
                    value={expiryDate}
                    onChange={(e) => setExpiryDate(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-300"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-600 mb-1">
                    ضريبة الصنف % (فاضي = العامة، 0 = معفي)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={vatInput}
                    onChange={(e) => setVatInput(e.target.value)}
                    placeholder="مثال: 15"
                    className="w-full p-2.5 rounded-xl border border-slate-300"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div>
                  <label className="block font-bold text-slate-600 mb-1">
                    التكلفة ({settings.currencyLabel})
                  </label>
                  <input
                    type="number"
                    step={moneyStep}
                    min="0"
                    required
                    value={costInput}
                    onChange={(e) => setCostInput(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-300"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-600 mb-1">
                    سعر القطاعي ({settings.currencyLabel})
                  </label>
                  <input
                    type="number"
                    step={moneyStep}
                    min="0"
                    required
                    value={priceInput}
                    onChange={(e) => setPriceInput(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-300"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-600 mb-1">حد الطلب</label>
                  <input
                    type="number"
                    min="0"
                    value={minStockInput}
                    onChange={(e) => setMinStockInput(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-300"
                  />
                </div>
                {!editingProduct && subItems.length === 0 && (
                  <div>
                    <label className="block font-bold text-slate-600 mb-1">الرصيد الافتتاحي</label>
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

              <div className="p-3 rounded-xl bg-purple-50/70 border border-purple-200 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-purple-950 flex items-center gap-1.5">
                    <Boxes className="w-4 h-4 text-purple-700" />
                    المكونات الفرعية / الصنف المركّب (اختياري — يُخصم تلقائياً عند البيع)
                  </p>
                  {subItems.length > 0 && calculatedSubCostPiasters > 0 && (
                    <button
                      type="button"
                      onClick={() => setCostInput(formatEditableInput(calculatedSubCostPiasters))}
                      className="px-2.5 py-1 rounded-lg bg-purple-600 hover:bg-purple-700 text-white font-bold text-[0.7rem]"
                    >
                      اعتماد تكلفة المكونات (
                      {formatMoney(calculatedSubCostPiasters, settings.currencyCode)}{' '}
                      {settings.currencyLabel})
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <select
                    value={selectedSubProductId}
                    onChange={(e) => setSelectedSubProductId(e.target.value)}
                    className="sm:col-span-5 p-2 rounded-lg border border-purple-300 bg-white"
                  >
                    <option value="">-- اختر مكون فرعي من الأصناف --</option>
                    {availableSubProducts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({formatMoney(p.cost_piasters, settings.currencyCode)})
                      </option>
                    ))}
                  </select>

                  <input
                    type="number"
                    step="any"
                    min="0.001"
                    placeholder="الكمية"
                    value={subQtyInput}
                    onChange={(e) => setSubQtyInput(e.target.value)}
                    className="sm:col-span-2 p-2 rounded-lg border border-purple-300 bg-white text-center font-bold"
                  />

                  <select
                    value={subDeductMode}
                    onChange={(e) => setSubDeductMode(e.target.value as SubItemDeductMode)}
                    className="sm:col-span-3 p-2 rounded-lg border border-purple-300 bg-white"
                  >
                    <option value="per_unit">لكل قطعة مباعة</option>
                    <option value="per_line">مرة لكل سطر فاتورة</option>
                  </select>

                  <button
                    type="button"
                    onClick={handleAddSubItem}
                    disabled={!selectedSubProductId}
                    className="sm:col-span-2 py-2 px-3 rounded-lg bg-purple-700 hover:bg-purple-800 disabled:opacity-40 text-white font-bold flex items-center justify-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    إضافة
                  </button>
                </div>

                <label className="inline-flex items-center gap-1.5 text-[0.7rem] font-bold text-purple-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={subRestoreOnReturn}
                    onChange={(e) => setSubRestoreOnReturn(e.target.checked)}
                    className="rounded border-purple-300 text-purple-600"
                  />
                  استرداد الكمية للمخزون تلقائياً عند تسجيل مرتجع سليم
                </label>

                {subItems.length > 0 && (
                  <div className="divide-y divide-purple-200/70 bg-white rounded-xl border border-purple-200">
                    {subItems.map((rule) => {
                      const child = productsById.get(rule.sub_product_id);
                      const lineCost = child
                        ? Math.round(child.cost_piasters * rule.qty_per_unit)
                        : 0;
                      return (
                        <div
                          key={`${rule.sub_product_id}:${rule.deduct_mode}`}
                          className="p-2 flex items-center justify-between gap-2 text-[0.72rem]"
                        >
                          <div className="min-w-0 flex-1">
                            <span className="font-bold text-slate-800">
                              {child?.name ?? 'صنف محذوف'}
                            </span>
                            <span className="text-slate-500 mr-2">
                              × {rule.qty_per_unit} (
                              {rule.deduct_mode === 'per_line' ? 'مرة لكل سطر' : 'لكل قطعة'})
                            </span>
                            {rule.restore_on_return === false && (
                              <span className="mr-2 px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 font-bold">
                                لا يُرد
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="font-bold text-purple-700">
                              {formatMoney(lineCost, settings.currencyCode)}{' '}
                              {settings.currencyLabel}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                handleRemoveSubItem(rule.sub_product_id, rule.deduct_mode)
                              }
                              className="text-rose-500 hover:text-rose-700 p-1"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 space-y-2">
                <p className="font-bold text-amber-900">
                  تسعير الجملة التلقائي (اختياري — يُطبق تلقائياً بالكاشير)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="number"
                    min="2"
                    placeholder="أقل كمية للجملة (مثال: 6)"
                    value={wholesaleMinQtyInput}
                    onChange={(e) => setWholesaleMinQtyInput(e.target.value)}
                    className="w-full p-2 rounded-lg border border-amber-300 bg-white"
                  />
                  <input
                    type="number"
                    step={moneyStep}
                    min="0"
                    placeholder={`سعر الجملة للقطعة (${settings.currencyLabel})`}
                    value={wholesalePriceInput}
                    onChange={(e) => setWholesalePriceInput(e.target.value)}
                    className="w-full p-2 rounded-lg border border-amber-300 bg-white"
                  />
                </div>
              </div>

              <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 space-y-2">
                <p className="font-bold text-indigo-900">
                  وحدة البيع الكبرى (كرتونة / علبة — بباركود مستقل)
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <input
                    type="text"
                    placeholder="الاسم (كرتونة)"
                    value={packName}
                    onChange={(e) => setPackName(e.target.value)}
                    className="w-full p-2 rounded-lg border border-indigo-300 bg-white"
                  />
                  <input
                    type="text"
                    placeholder="باركود الكرتونة"
                    value={packBarcode}
                    onChange={(e) => setPackBarcode(e.target.value)}
                    className="w-full p-2 rounded-lg border border-indigo-300 bg-white font-mono"
                  />
                  <input
                    type="number"
                    min="2"
                    placeholder="عدد القطع"
                    value={packSizeInput}
                    onChange={(e) => setPackSizeInput(e.target.value)}
                    className="w-full p-2 rounded-lg border border-indigo-300 bg-white"
                  />
                  <input
                    type="number"
                    step={moneyStep}
                    min="0"
                    placeholder="سعر الكرتونة"
                    value={packPriceInput}
                    onChange={(e) => setPackPriceInput(e.target.value)}
                    className="w-full p-2 rounded-lg border border-indigo-300 bg-white"
                  />
                </div>
              </div>

              <button
                type="submit"
                className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm"
              >
                حفظ بيانات الصنف
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
