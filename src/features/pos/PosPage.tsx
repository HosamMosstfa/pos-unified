import { useState, useMemo, useRef, type FormEvent } from 'react';
import Dexie from 'dexie';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Search,
  Barcode,
  Plus,
  Minus,
  Trash2,
  Banknote,
  UserCheck,
  Printer,
  CheckCircle2,
  AlertCircle,
  ShoppingBag,
  Percent,
} from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import {
  getStockMapForProductIds,
  getSingleProductStock,
  getCustomerDebt,
} from '../../infrastructure/db/aggregators';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import { usePaginatedDexie } from '../../shared/hooks/usePaginatedQuery';
import { PaginationBar } from '../../shared/components/PaginationBar';
import { useAuth } from '../auth/auth-context';
import { useSettings } from '../settings/settings-context';
import type {
  Product,
  CartItem,
  Sale,
  SaleItem,
  StockMovement,
  Payment,
  CustomerLedgerEntry,
  Customer,
} from '../../core/types';
import { formatMoney, toPiasters } from '../../core/money';

interface PosPageProps {
  offlineSimulated: boolean;
}

export function PosPage({ offlineSimulated }: PosPageProps) {
  const { storeId, storeName } = useAuth();
  const { settings, playBeep } = useSettings();

  const barcodeInputRef = useRef<HTMLInputElement>(null);
  const [barcodeQuery, setBarcodeQuery] = useState('');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');

  const [cart, setCart] = useState<CartItem[]>([]);
  const [discountInput, setDiscountInput] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'credit'>('cash');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );
  const [lastPrintedReceipt, setLastPrintedReceipt] = useState<{
    sale: Sale;
    items: SaleItem[];
    customerName?: string;
  } | null>(null);

  // استخراج التصنيفات المتاحة بمؤشر خفيف
  const categories = useLiveQuery(
    async () => {
      const set = new Set<string>();
      await db.products
        .where('store_id')
        .equals(storeId)
        .each((p) => {
          if (p.is_active !== false && p.category) set.add(p.category);
        });
      return Array.from(set);
    },
    [storeId],
    [] as string[],
  );

  // Pagination مفهرس لكتالوج الكاشير (12 صنف في الصفحة فقط)
  const paginatedCatalog = usePaginatedDexie<Product>({
    pageSize: 12,
    searchQuery: catalogSearch,
    deps: [storeId, selectedCategory],
    countTotal: () => {
      if (selectedCategory === 'ALL') {
        return db.products
          .where('store_id')
          .equals(storeId)
          .filter((p) => p.is_active !== false)
          .count();
      }
      return db.products
        .where('[store_id+category+name]')
        .between(
          [storeId, selectedCategory, Dexie.minKey],
          [storeId, selectedCategory, Dexie.maxKey],
        )
        .filter((p) => p.is_active !== false)
        .count();
    },
    queryPage: (offset, limit) => {
      if (selectedCategory === 'ALL') {
        return db.products
          .where('[store_id+name]')
          .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
          .filter((p) => p.is_active !== false)
          .offset(offset)
          .limit(limit)
          .toArray();
      }
      return db.products
        .where('[store_id+category+name]')
        .between(
          [storeId, selectedCategory, Dexie.minKey],
          [storeId, selectedCategory, Dexie.maxKey],
        )
        .filter((p) => p.is_active !== false)
        .offset(offset)
        .limit(limit)
        .toArray();
    },
    searchItems: (q) => {
      const lower = q.toLowerCase();
      return db.products
        .where('store_id')
        .equals(storeId)
        .filter(
          (p) =>
            p.is_active !== false &&
            (selectedCategory === 'ALL' || p.category === selectedCategory) &&
            (p.name.toLowerCase().includes(lower) || p.barcode.includes(lower)),
        )
        .limit(120)
        .toArray();
    },
  });

  // حساب المخزون للـ 12 صنف المعروضة في الصفحة الحالية فقط
  const visibleStockMap = useLiveQuery(
    () =>
      getStockMapForProductIds(
        storeId,
        paginatedCatalog.items.map((p) => p.id),
      ),
    [storeId, paginatedCatalog.items],
    {} as Record<string, number>,
  );

  // تحميل العملاء عند اختيار الدفع الآجل فقط
  const customersList = useLiveQuery(
    () =>
      paymentMethod === 'credit'
        ? db.customers
            .where('[store_id+name]')
            .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
            .toArray()
        : Promise.resolve([] as Customer[]),
    [storeId, paymentMethod],
    [],
  );

  const openShift = useLiveQuery(
    () => db.shifts.where({ store_id: storeId, status: 'open' }).first(),
    [storeId],
  );

  const addToCart = (product: Product) => {
    playBeep();
    setFeedback(null);
    setCart((prev) => {
      const existing = prev.find((i) => i.product.id === product.id);
      if (existing) {
        return prev.map((i) => (i.product.id === product.id ? { ...i, qty: i.qty + 1 } : i));
      }
      return [...prev, { product, qty: 1 }];
    });
  };

  // مسح الباركود في زمن O(1) مباشرة عبر فهرس barcode دون لمس باقي الجدول
  const handleBarcodeSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const code = barcodeQuery.trim();
    if (!code) return;

    const product = await db.products
      .where('barcode')
      .equals(code)
      .filter((p) => p.store_id === storeId && p.is_active !== false)
      .first();

    if (!product) {
      setFeedback({ type: 'error', text: `لا يوجد صنف مسجل بالباركود: ${code}` });
      setBarcodeQuery('');
      return;
    }

    const stock = await getSingleProductStock(storeId, product.id);
    if (stock <= 0) {
      setFeedback({
        type: 'error',
        text: `تنبيه: رصيد (${product.name}) في المخزن صفر أو سالب (${stock})`,
      });
    }

    addToCart(product);
    setBarcodeQuery('');
    barcodeInputRef.current?.focus();
  };

  const updateCartQty = (productId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) => (item.product.id === productId ? { ...item, qty: item.qty + delta } : item))
        .filter((item) => item.qty > 0),
    );
  };

  const subtotalPiasters = useMemo(
    () => cart.reduce((sum, item) => sum + item.product.price_piasters * item.qty, 0),
    [cart],
  );

  const discountPiasters = useMemo(() => {
    const raw = Math.max(0, toPiasters(discountInput || 0));
    return Math.min(subtotalPiasters, raw);
  }, [discountInput, subtotalPiasters]);

  const totalPiasters = Math.max(0, subtotalPiasters - discountPiasters);

  const handleCheckout = async (shouldPrint: boolean) => {
    if (cart.length === 0) return;

    let customer: Customer | undefined;
    if (paymentMethod === 'credit') {
      if (!selectedCustomerId) {
        setFeedback({ type: 'error', text: 'اختر العميل لإتمام الفاتورة الآجلة' });
        return;
      }
      customer = await db.customers.get(selectedCustomerId);
      if (!customer) {
        setFeedback({ type: 'error', text: 'بيانات العميل غير موجودة' });
        return;
      }
      const currentDebt = await getCustomerDebt(storeId, customer.id);
      if (currentDebt + totalPiasters > customer.credit_limit_piasters) {
        setFeedback({
          type: 'error',
          text: `الفاتورة تتجاوز سقف ائتمان العميل (${formatMoney(customer.credit_limit_piasters)} ${settings.currencyLabel})`,
        });
        return;
      }
    }

    const now = new Date().toISOString();
    const saleId = crypto.randomUUID();

    const saleRecord: Sale = {
      id: saleId,
      store_id: storeId,
      shift_id: openShift?.id ?? null,
      customer_id: paymentMethod === 'credit' ? selectedCustomerId : null,
      payment_method: paymentMethod,
      subtotal_piasters: subtotalPiasters,
      discount_piasters: discountPiasters,
      total_piasters: totalPiasters,
      client_created_at: now,
      sync_status: 'pending',
    };

    const saleItemsRecords: SaleItem[] = cart.map((item) => ({
      id: crypto.randomUUID(),
      store_id: storeId,
      sale_id: saleId,
      product_id: item.product.id,
      product_name: item.product.name,
      qty: item.qty,
      price_piasters: item.product.price_piasters,
      cost_piasters: item.product.cost_piasters,
    }));

    const movements: StockMovement[] = cart.map((item) => ({
      id: crypto.randomUUID(),
      store_id: storeId,
      product_id: item.product.id,
      type: 'sale',
      qty_delta: -item.qty,
      note: `فاتورة بيع #${saleId.slice(0, 6)}`,
      created_at: now,
    }));

    const paymentRecord: Payment = {
      id: crypto.randomUUID(),
      store_id: storeId,
      sale_id: saleId,
      customer_id: paymentMethod === 'credit' ? selectedCustomerId : null,
      amount_piasters: totalPiasters,
      method: paymentMethod,
      created_at: now,
    };

    await db.transaction(
      'rw',
      [db.sales, db.sale_items, db.stock_movements, db.payments, db.customer_ledger, db.outbox],
      async () => {
        await db.sales.put(saleRecord);
        await db.sale_items.bulkPut(saleItemsRecords);
        await db.stock_movements.bulkPut(movements);
        await db.payments.put(paymentRecord);

        await enqueueOutbox(
          'sales',
          saleRecord.id,
          saleRecord as unknown as Record<string, unknown>,
        );
        for (const si of saleItemsRecords) {
          await enqueueOutbox('sale_items', si.id, si as unknown as Record<string, unknown>);
        }
        for (const mv of movements) {
          await enqueueOutbox('stock_movements', mv.id, mv as unknown as Record<string, unknown>);
        }
        await enqueueOutbox(
          'payments',
          paymentRecord.id,
          paymentRecord as unknown as Record<string, unknown>,
        );

        if (paymentMethod === 'credit' && selectedCustomerId) {
          const ledgerEntry: CustomerLedgerEntry = {
            id: crypto.randomUUID(),
            store_id: storeId,
            customer_id: selectedCustomerId,
            type: 'debit',
            amount_piasters: totalPiasters,
            note: `فاتورة مبيعات آجلة #${saleId.slice(0, 6)}`,
            created_at: now,
          };
          await db.customer_ledger.put(ledgerEntry);
          await enqueueOutbox(
            'customer_ledger',
            ledgerEntry.id,
            ledgerEntry as unknown as Record<string, unknown>,
          );
        }
      },
    );

    setLastPrintedReceipt({
      sale: saleRecord,
      items: saleItemsRecords,
      customerName: customer?.name,
    });
    setCart([]);
    setDiscountInput('');
    setPaymentMethod('cash');
    setSelectedCustomerId('');
    setFeedback({
      type: 'success',
      text: `تم حفظ الفاتورة #${saleId.slice(0, 8).toUpperCase()} بنجاح`,
    });

    void flushOutbox(offlineSimulated);
    barcodeInputRef.current?.focus();

    if (shouldPrint) {
      setTimeout(() => window.print(), 100);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 print:hidden">
        {/* القسم الأيمن: الباركود + كتالوج الأصناف المقسّم بالصفحات */}
        <div className="lg:col-span-7 space-y-4">
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm space-y-3">
            <form onSubmit={handleBarcodeSubmit} className="flex gap-2">
              <div className="relative flex-1">
                <Barcode className="w-4 h-4 text-emerald-600 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  ref={barcodeInputRef}
                  type="text"
                  autoFocus
                  value={barcodeQuery}
                  onChange={(e) => setBarcodeQuery(e.target.value)}
                  placeholder="امسح الباركود أو اكتب الكود واضغط Enter..."
                  className="w-full pr-9 pl-3 py-2.5 rounded-xl border border-slate-300 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
              <button
                type="submit"
                className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                إضافة
              </button>
            </form>

            {settings.showQuickProducts && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-45">
                    <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={catalogSearch}
                      onChange={(e) => {
                        setCatalogSearch(e.target.value);
                        paginatedCatalog.setPage(1);
                      }}
                      placeholder="بحث سريع بالاسم أو الباركود..."
                      className="w-full pr-9 pl-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:bg-white focus:outline-none"
                    />
                  </div>

                  <div className="flex items-center gap-1 overflow-x-auto">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCategory('ALL');
                        paginatedCatalog.setPage(1);
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap ${
                        selectedCategory === 'ALL'
                          ? 'bg-slate-800 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      الكل ({paginatedCatalog.totalItems})
                    </button>
                    {categories.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => {
                          setSelectedCategory(cat);
                          paginatedCatalog.setPage(1);
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap ${
                          selectedCategory === cat
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {paginatedCatalog.items.map((product) => {
                    const stock = visibleStockMap[product.id] ?? 0;
                    const isLow = stock <= product.min_stock;

                    return (
                      <button
                        key={product.id}
                        type="button"
                        onClick={() => addToCart(product)}
                        style={{ contentVisibility: 'auto' }}
                        className="p-3 rounded-xl border border-slate-200 hover:border-emerald-500 hover:bg-emerald-50/40 text-right transition flex flex-col justify-between gap-2 bg-white"
                      >
                        <div>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">
                            {product.category}
                          </span>
                          <p className="font-bold text-xs text-slate-800 mt-1 line-clamp-2">
                            {product.name}
                          </p>
                        </div>

                        <div className="flex items-center justify-between pt-1 border-t border-slate-100">
                          <span className="font-extrabold text-xs text-emerald-700">
                            {formatMoney(product.price_piasters)} {settings.currencyLabel}
                          </span>
                          <span
                            className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                              stock <= 0
                                ? 'bg-rose-100 text-rose-700'
                                : isLow
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            مخزون: {stock}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="rounded-xl overflow-hidden border border-slate-200">
                  <PaginationBar
                    compact
                    page={paginatedCatalog.page}
                    totalPages={paginatedCatalog.totalPages}
                    totalItems={paginatedCatalog.totalItems}
                    pageSize={paginatedCatalog.pageSize}
                    onPageChange={paginatedCatalog.setPage}
                  />
                </div>
              </>
            )}
          </div>
        </div>

        {/* القسم الأيسر: سلة الفاتورة الحالية والدفع */}
        <div className="lg:col-span-5 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="font-extrabold text-slate-800 flex items-center gap-2 text-sm">
                <ShoppingBag className="w-5 h-5 text-emerald-600" />
                سلة الفاتورة ({cart.reduce((s, i) => s + i.qty, 0)} قطعة)
              </h2>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCart([])}
                  className="text-xs text-rose-600 font-bold hover:underline"
                >
                  تفريغ السلة
                </button>
              )}
            </div>

            {feedback && (
              <div
                className={`p-3 rounded-xl text-xs font-bold flex items-center gap-2 ${
                  feedback.type === 'success'
                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    : 'bg-rose-50 text-rose-800 border border-rose-200'
                }`}
              >
                {feedback.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                )}
                <span>{feedback.text}</span>
              </div>
            )}

            <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
              {cart.length === 0 ? (
                <p className="py-12 text-center text-xs text-slate-400">
                  امسح الباركود أو اختر أصنافاً من القائمة لبدء الفاتورة
                </p>
              ) : (
                cart.map(({ product, qty }) => (
                  <div key={product.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-bold text-xs text-slate-800 truncate">{product.name}</p>
                      <p className="text-[11px] text-slate-400">
                        {formatMoney(product.price_piasters)} × {qty}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => updateCartQty(product.id, -1)}
                        className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 flex items-center justify-center"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="w-6 text-center font-extrabold text-xs">{qty}</span>
                      <button
                        type="button"
                        onClick={() => updateCartQty(product.id, 1)}
                        className="w-7 h-7 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 flex items-center justify-center"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <span className="w-20 text-left font-extrabold text-xs text-slate-800">
                        {formatMoney(product.price_piasters * qty)}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateCartQty(product.id, -qty)}
                        className="text-rose-500 hover:text-rose-700"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="space-y-3 pt-3 border-t border-slate-100">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Percent className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder={`خصم على الفاتورة (${settings.currencyLabel})`}
                  value={discountInput}
                  onChange={(e) => setDiscountInput(e.target.value)}
                  className="w-full pr-8 pl-3 py-2 rounded-xl border border-slate-300 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setPaymentMethod('cash')}
                className={`py-2.5 px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 ${
                  paymentMethod === 'cash'
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white text-slate-700 border-slate-300'
                }`}
              >
                <Banknote className="w-4 h-4" />
                نقدي (كاش)
              </button>
              <button
                type="button"
                onClick={() => setPaymentMethod('credit')}
                className={`py-2.5 px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 ${
                  paymentMethod === 'credit'
                    ? 'bg-amber-600 text-white border-amber-600'
                    : 'bg-white text-slate-700 border-slate-300'
                }`}
              >
                <UserCheck className="w-4 h-4" />
                آجل على عميل
              </button>
            </div>

            {paymentMethod === 'credit' && (
              <select
                value={selectedCustomerId}
                onChange={(e) => setSelectedCustomerId(e.target.value)}
                className="w-full p-2.5 rounded-xl border border-amber-300 bg-amber-50/60 text-xs font-bold"
              >
                <option value="">-- اختر العميل المسجل --</option>
                {customersList.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.phone})
                  </option>
                ))}
              </select>
            )}

            <div className="p-4 rounded-xl bg-slate-900 text-white flex items-center justify-between">
              <div>
                <p className="text-xs text-slate-400">الصافي المطلوب</p>
                {discountPiasters > 0 && (
                  <p className="text-[11px] text-amber-300">
                    خصم: {formatMoney(discountPiasters)} {settings.currencyLabel}
                  </p>
                )}
              </div>
              <p className="text-2xl font-extrabold text-emerald-400">
                {formatMoney(totalPiasters)}{' '}
                <span className="text-xs font-normal">{settings.currencyLabel}</span>
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={cart.length === 0}
                onClick={() => void handleCheckout(false)}
                className="py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-bold text-xs flex items-center justify-center gap-1.5"
              >
                <CheckCircle2 className="w-4 h-4" />
                حفظ الفاتورة
              </button>
              <button
                type="button"
                disabled={cart.length === 0}
                onClick={() => void handleCheckout(true)}
                className="py-3 rounded-xl bg-slate-800 hover:bg-slate-900 disabled:opacity-40 text-white font-bold text-xs flex items-center justify-center gap-1.5"
              >
                <Printer className="w-4 h-4" />
                حفظ وطباعة 80mm
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* قالب الطباعة الحراري 80mm */}
      {lastPrintedReceipt && (
        <div className="hidden print:block w-[76mm] mx-auto text-black text-xs font-mono space-y-2 p-2">
          <div className="text-center border-b border-dashed border-black pb-2">
            <p className="font-bold text-sm">{settings.customStoreName.trim() || storeName}</p>
            {settings.storePhone && <p>هاتف: {settings.storePhone}</p>}
            <p>فاتورة #{lastPrintedReceipt.sale.id.slice(0, 8).toUpperCase()}</p>
            <p>{new Date(lastPrintedReceipt.sale.client_created_at).toLocaleString('ar-EG')}</p>
            {lastPrintedReceipt.customerName && <p>العميل: {lastPrintedReceipt.customerName}</p>}
          </div>

          <div className="space-y-1 border-b border-dashed border-black pb-2">
            {lastPrintedReceipt.items.map((it) => (
              <div key={it.id} className="flex justify-between">
                <span>
                  {it.product_name} × {it.qty}
                </span>
                <span>{formatMoney(it.price_piasters * it.qty)}</span>
              </div>
            ))}
          </div>

          <div className="flex justify-between font-bold text-sm">
            <span>الإجمالي:</span>
            <span>
              {formatMoney(lastPrintedReceipt.sale.total_piasters)} {settings.currencyLabel}
            </span>
          </div>
          {settings.receiptFooter && (
            <p className="text-center text-[10px] pt-2">{settings.receiptFooter}</p>
          )}
        </div>
      )}
    </div>
  );
}
