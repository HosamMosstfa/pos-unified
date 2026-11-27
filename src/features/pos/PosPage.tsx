import { useState, useRef, useMemo, useEffect, useCallback, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ScanBarcode,
  Search,
  Plus,
  Minus,
  Trash2,
  Banknote,
  UserCheck,
  Printer,
  CheckCircle2,
  AlertCircle,
  ShoppingBag,
  Calculator,
  Percent,
  PauseCircle,
  Play,
  Clock,
  X,
} from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import { useBarcodeScanner } from '../../infrastructure/hardware/useBarcodeScanner';
import { Receipt80mm } from '../../infrastructure/print/Receipt80mm';
import { useAuth } from '../auth/auth-context';
import { useSettings } from '../settings/settings-context';
import type {
  CartItem,
  Product,
  Sale,
  SaleItem,
  StockMovement,
  Payment,
  CustomerLedgerEntry,
} from '../../core/types';
import { formatMoney, toPiasters } from '../../core/money';

interface PosPageProps {
  offlineSimulated: boolean;
}

interface HeldBill {
  id: string;
  label: string;
  createdAt: string;
  cart: CartItem[];
  paymentMethod: 'cash' | 'credit';
  selectedCustomerId: string;
  discountInput: string;
}

function getHeldBillsStorageKey(storeId: string): string {
  return `unified_pos_held_bills_${storeId}`;
}

function loadHeldBills(storeId: string): HeldBill[] {
  try {
    const raw = localStorage.getItem(getHeldBillsStorageKey(storeId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as HeldBill[]) : [];
  } catch {
    return [];
  }
}

export function PosPage({ offlineSimulated }: PosPageProps) {
  const { storeId, storeName } = useAuth();
  const { settings, playBeep } = useSettings();

  const [searchQuery, setSearchQuery] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'credit'>('cash');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [cashTendered, setCashTendered] = useState<string>('');
  const [discountInput, setDiscountInput] = useState<string>('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );
  const [lastPrintedReceipt, setLastPrintedReceipt] = useState<{
    sale: Sale;
    items: SaleItem[];
    customerName?: string;
  } | null>(null);

  // حالة الفواتير المعلقة (Hold Bills)
  const [heldBills, setHeldBills] = useState<HeldBill[]>(() => loadHeldBills(storeId));
  const [heldModalOpen, setHeldModalOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);

  const persistHeldBills = useCallback(
    (next: HeldBill[]) => {
      setHeldBills(next);
      try {
        localStorage.setItem(getHeldBillsStorageKey(storeId), JSON.stringify(next));
      } catch {
        // تجاهل في حال امتلاء مساحة التخزين المحلية
      }
    },
    [storeId],
  );

  const products = useLiveQuery(
    () => db.products.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );
  const movements = useLiveQuery(
    () => db.stock_movements.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );
  const customers = useLiveQuery(
    () => db.customers.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );
  const ledger = useLiveQuery(
    () => db.customer_ledger.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );
  const openShift = useLiveQuery(
    () => db.shifts.where({ store_id: storeId, status: 'open' }).first(),
    [storeId],
  );

  const currentShiftId = openShift?.id ?? null;

  // حساب الرصيد الحالي لكل صنف بالمخزن
  const stockByProduct = useMemo(() => {
    const map: Record<string, number> = {};
    for (const m of movements) {
      map[m.product_id] = (map[m.product_id] ?? 0) + m.qty_delta;
    }
    return map;
  }, [movements]);

  // حساب المديونية الحالية لكل عميل
  const debtByCustomer = useMemo(() => {
    const map: Record<string, number> = {};
    for (const l of ledger) {
      const delta = l.type === 'debit' ? l.amount_piasters : -l.amount_piasters;
      map[l.customer_id] = (map[l.customer_id] ?? 0) + delta;
    }
    return map;
  }, [ledger]);

  const activeProducts = useMemo(() => products.filter((p) => p.is_active !== false), [products]);

  const addToCart = useCallback(
    (product: Product) => {
      playBeep();
      setCart((prev) => {
        const existing = prev.find((i) => i.product.id === product.id);
        if (existing) {
          return prev.map((i) => (i.product.id === product.id ? { ...i, qty: i.qty + 1 } : i));
        }
        return [...prev, { product, qty: 1 }];
      });
      setFeedback(null);
    },
    [playBeep],
  );

  useBarcodeScanner((code) => {
    const found = activeProducts.find((p) => p.barcode === code);
    if (found) {
      addToCart(found);
    } else {
      setFeedback({ type: 'error', text: `الباركود (${code}) غير مسجل في الأصناف` });
    }
  });

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;
    const exactBarcode = activeProducts.find((p) => p.barcode === q);
    if (exactBarcode) {
      addToCart(exactBarcode);
      setSearchQuery('');
      return;
    }
    const firstMatch = activeProducts.find((p) => p.name.toLowerCase().includes(q.toLowerCase()));
    if (firstMatch) {
      addToCart(firstMatch);
      setSearchQuery('');
    }
  };

  const updateQty = (productId: string, delta: number) => {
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
    if (!discountInput) return 0;
    const raw = Math.max(0, toPiasters(discountInput));
    return Math.min(subtotalPiasters, raw);
  }, [discountInput, subtotalPiasters]);

  const totalPiasters = subtotalPiasters - discountPiasters;

  const changeDuePiasters = useMemo(() => {
    if (!cashTendered) return 0;
    const tendered = toPiasters(cashTendered);
    return tendered > totalPiasters ? tendered - totalPiasters : 0;
  }, [cashTendered, totalPiasters]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeProducts.slice(0, 12);
    return activeProducts
      .filter((p) => p.name.toLowerCase().includes(q) || p.barcode.includes(q))
      .slice(0, 12);
  }, [activeProducts, searchQuery]);

  const selectedCustomerInfo = useMemo(() => {
    if (!selectedCustomerId) return null;
    const customer = customers.find((c) => c.id === selectedCustomerId);
    if (!customer) return null;
    const currentDebt = debtByCustomer[customer.id] ?? 0;
    const remainingCredit = customer.credit_limit_piasters - currentDebt;
    return { customer, currentDebt, remainingCredit };
  }, [selectedCustomerId, customers, debtByCustomer]);

  // تعليق الفاتورة الحالية (Hold Bill)
  const handleHoldCurrentBill = useCallback(() => {
    if (cart.length === 0) return;

    const customerName =
      paymentMethod === 'credit' && selectedCustomerId
        ? customers.find((c) => c.id === selectedCustomerId)?.name
        : undefined;

    const billNumber = heldBills.length + 1;
    const newHeldBill: HeldBill = {
      id: crypto.randomUUID(),
      label: customerName ? `فاتورة آجل — ${customerName}` : `فاتورة معلقة #${billNumber}`,
      createdAt: new Date().toISOString(),
      cart,
      paymentMethod,
      selectedCustomerId,
      discountInput,
    };

    persistHeldBills([newHeldBill, ...heldBills]);
    setCart([]);
    setCashTendered('');
    setDiscountInput('');
    setSelectedCustomerId('');
    setPaymentMethod('cash');
    setFeedback({
      type: 'success',
      text: `تم تعليق الفاتورة (${newHeldBill.label}) — يمكنك خدمة العميل التالي الآن`,
    });
    searchInputRef.current?.focus();
  }, [
    cart,
    paymentMethod,
    selectedCustomerId,
    customers,
    heldBills,
    discountInput,
    persistHeldBills,
  ]);

  // استرجاع فاتورة معلقة (مع تعليق السلة الحالية تلقائياً إذا لم تكن فارغة)
  const handleResumeHeldBill = useCallback(
    (bill: HeldBill) => {
      let nextHeld = heldBills.filter((b) => b.id !== bill.id);
      let swapped = false;

      if (cart.length > 0) {
        const currentCustomerName =
          paymentMethod === 'credit' && selectedCustomerId
            ? customers.find((c) => c.id === selectedCustomerId)?.name
            : undefined;

        const parkedCurrent: HeldBill = {
          id: crypto.randomUUID(),
          label: currentCustomerName
            ? `فاتورة آجل — ${currentCustomerName}`
            : `فاتورة معلقة #${nextHeld.length + 1}`,
          createdAt: new Date().toISOString(),
          cart,
          paymentMethod,
          selectedCustomerId,
          discountInput,
        };
        nextHeld = [parkedCurrent, ...nextHeld];
        swapped = true;
      }

      // تحديث بيانات الأصناف من قاعدة البيانات الحالية لضمان دقة الأسعار
      const refreshedCart: CartItem[] = bill.cart.map((item) => {
        const latestProduct = activeProducts.find((p) => p.id === item.product.id);
        return latestProduct ? { product: latestProduct, qty: item.qty } : item;
      });

      persistHeldBills(nextHeld);
      setCart(refreshedCart);
      setPaymentMethod(bill.paymentMethod);
      setSelectedCustomerId(bill.selectedCustomerId);
      setDiscountInput(bill.discountInput);
      setCashTendered('');
      setHeldModalOpen(false);
      setFeedback({
        type: 'success',
        text: swapped
          ? `تم استرجاع (${bill.label}) وتعليق الفاتورة السابقة تلقائياً`
          : `تم استرجاع (${bill.label}) بنجاح`,
      });
      searchInputRef.current?.focus();
    },
    [
      heldBills,
      cart,
      paymentMethod,
      selectedCustomerId,
      customers,
      discountInput,
      activeProducts,
      persistHeldBills,
    ],
  );

  const handleDeleteHeldBill = useCallback(
    (billId: string) => {
      const next = heldBills.filter((b) => b.id !== billId);
      persistHeldBills(next);
      if (next.length === 0) {
        setHeldModalOpen(false);
      }
    },
    [heldBills, persistHeldBills],
  );

  const handleCheckout = useCallback(
    async (shouldPrint: boolean) => {
      if (cart.length === 0) return;

      let customerName: string | undefined;

      if (paymentMethod === 'credit') {
        if (!selectedCustomerInfo) {
          setFeedback({ type: 'error', text: 'اختر العميل أولاً لإتمام البيع الآجل' });
          return;
        }

        const { customer, currentDebt } = selectedCustomerInfo;

        if (currentDebt + totalPiasters > customer.credit_limit_piasters) {
          setFeedback({
            type: 'error',
            text: `تجاوز سقف الدين المسموح (${formatMoney(customer.credit_limit_piasters)} ${settings.currencyLabel})`,
          });
          return;
        }
        customerName = customer.name;
      }

      const saleId = crypto.randomUUID();
      const now = new Date().toISOString();

      const saleRecord: Sale = {
        id: saleId,
        store_id: storeId,
        shift_id: currentShiftId,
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

      const movementRecords: StockMovement[] = cart.map((item) => ({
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
          await db.stock_movements.bulkPut(movementRecords);
          await db.payments.put(paymentRecord);

          await enqueueOutbox(
            'sales',
            saleRecord.id,
            saleRecord as unknown as Record<string, unknown>,
          );
          for (const si of saleItemsRecords) {
            await enqueueOutbox('sale_items', si.id, si as unknown as Record<string, unknown>);
          }
          for (const mv of movementRecords) {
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
              note: `فاتورة آجل #${saleId.slice(0, 6)}`,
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

      setLastPrintedReceipt({ sale: saleRecord, items: saleItemsRecords, customerName });
      setCart([]);
      setCashTendered('');
      setDiscountInput('');
      setSelectedCustomerId('');
      setPaymentMethod('cash');
      setFeedback({ type: 'success', text: 'تم حفظ الفاتورة بنجاح في الجهاز' });

      void flushOutbox(offlineSimulated);

      if (shouldPrint) {
        setTimeout(() => window.print(), 120);
      }
      searchInputRef.current?.focus();
    },
    [
      cart,
      paymentMethod,
      selectedCustomerInfo,
      totalPiasters,
      settings.currencyLabel,
      storeId,
      currentShiftId,
      selectedCustomerId,
      subtotalPiasters,
      discountPiasters,
      offlineSimulated,
    ],
  );

  // اختصارات الكاشير: F2 إتمام البيع | F4 بيع وطباعة | F6 الباركود | F7 تعليق/استرجاع فاتورة
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        void handleCheckout(false);
      } else if (e.key === 'F4') {
        e.preventDefault();
        void handleCheckout(true);
      } else if (e.key === 'F6') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'F7') {
        e.preventDefault();
        if (cart.length > 0) {
          handleHoldCurrentBill();
        } else if (heldBills.length > 0) {
          setHeldModalOpen((prev) => !prev);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCheckout, handleHoldCurrentBill, cart.length, heldBills.length]);

  const totalItemsCount = useMemo(() => cart.reduce((sum, item) => sum + item.qty, 0), [cart]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* العمود الأيمن: البحث والباركود والأصناف السريعة */}
      <div
        className={`${settings.showQuickProducts ? 'lg:col-span-7' : 'lg:col-span-5'} space-y-4`}
      >
        <form
          onSubmit={handleSearchSubmit}
          className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm"
        >
          <div className="flex items-center justify-between mb-2">
            <label className="flex items-center gap-2 text-sm font-semibold text-slate-600">
              <ScanBarcode className="w-5 h-5 text-emerald-600" />
              امسح الباركود أو اكتب اسم الصنف
            </label>
            <span className="text-[11px] text-slate-400 hidden sm:inline">اختصار: F6</span>
          </div>
          <div className="relative">
            <Search className="w-5 h-5 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2" />
            <input
              ref={searchInputRef}
              data-barcode-input="true"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="مثال: 6221001 أو حليب..."
              className="w-full pr-11 pl-4 py-3.5 text-base bg-slate-50 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:bg-white"
              autoFocus
            />
          </div>
        </form>

        {settings.showQuickProducts && (
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-bold text-slate-700 flex items-center gap-2">
                <ShoppingBag className="w-5 h-5 text-emerald-600" />
                الأصناف السريعة
              </h3>
              <span className="text-xs text-slate-400">اضغط لإضافة الصنف للسلة</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {filteredProducts.map((product) => {
                const stock = stockByProduct[product.id] ?? 0;
                const isLow = stock <= product.min_stock;

                return (
                  <button
                    key={product.id}
                    type="button"
                    onClick={() => addToCart(product)}
                    className={`text-right rounded-xl border border-slate-200 bg-slate-50/70 hover:bg-emerald-50 hover:border-emerald-300 active:scale-[0.99] transition flex flex-col justify-between ${
                      settings.touchLargeMode ? 'p-4 min-h-28' : 'p-3.5 min-h-24'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <span className="font-semibold text-slate-800 text-sm line-clamp-2 leading-snug">
                        {product.name}
                      </span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded font-bold shrink-0 ${
                          stock <= 0
                            ? 'bg-rose-100 text-rose-700'
                            : isLow
                              ? 'bg-amber-100 text-amber-700'
                              : 'bg-slate-200/80 text-slate-600'
                        }`}
                      >
                        {stock}
                      </span>
                    </div>
                    <div className="flex items-center justify-between mt-2 pt-2 border-t border-slate-200/70">
                      <span className="text-xs text-slate-400">{product.barcode}</span>
                      <span className="font-bold text-emerald-700 text-sm">
                        {formatMoney(product.price_piasters)} {settings.currencyLabel}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* العمود الأيسر: سلة الفاتورة والدفع */}
      <div
        className={`${
          settings.showQuickProducts ? 'lg:col-span-5' : 'lg:col-span-7'
        } bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between min-h-130`}
      >
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <h2 className="font-bold text-lg text-slate-800">فاتورة البيع الحالية</h2>
              {totalItemsCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold">
                  {totalItemsCount} قطعة
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {heldBills.length > 0 && (
                <button
                  type="button"
                  onClick={() => setHeldModalOpen(true)}
                  className="text-xs font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-2.5 py-1.5 rounded-lg flex items-center gap-1.5"
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>المعلقة ({heldBills.length})</span>
                </button>
              )}

              {cart.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={handleHoldCurrentBill}
                    className="text-xs font-bold text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2.5 py-1.5 rounded-lg flex items-center gap-1"
                    title="تعليق الفاتورة لخدمة عميل آخر (F7)"
                  >
                    <PauseCircle className="w-3.5 h-3.5" />
                    <span>تعليق (F7)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setCart([]);
                      setDiscountInput('');
                      setCashTendered('');
                    }}
                    className="text-xs text-rose-600 hover:bg-rose-50 px-2 py-1.5 rounded-lg flex items-center gap-1"
                    title="إفراغ السلة"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </>
              )}
            </div>
          </div>

          {feedback && (
            <div
              className={`mt-3 p-3 rounded-xl text-sm flex items-center gap-2 ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                  : 'bg-rose-50 text-rose-800 border border-rose-200'
              }`}
            >
              {feedback.type === 'success' ? (
                <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-600" />
              ) : (
                <AlertCircle className="w-5 h-5 shrink-0 text-rose-600" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          <div className="mt-3 space-y-2.5 max-h-72.5 overflow-y-auto pl-1">
            {cart.length === 0 ? (
              <div className="py-14 text-center text-slate-400 space-y-2">
                <ScanBarcode className="w-12 h-12 mx-auto opacity-40" />
                <p className="text-sm">السلة فارغة — ابدأ بمسح الباركود أو اختيار صنف</p>
                {heldBills.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setHeldModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-50 text-indigo-700 text-xs font-bold border border-indigo-200 hover:bg-indigo-100"
                  >
                    <Clock className="w-4 h-4" />
                    يوجد {heldBills.length} فاتورة معلقة — اضغط للاسترجاع (F7)
                  </button>
                )}
              </div>
            ) : (
              cart.map(({ product, qty }) => (
                <div
                  key={product.id}
                  className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-sm text-slate-800 truncate">{product.name}</p>
                    <p className="text-xs text-slate-500">
                      {formatMoney(product.price_piasters)} × {qty} ={' '}
                      <strong className="text-slate-800">
                        {formatMoney(product.price_piasters * qty)} {settings.currencyLabel}
                      </strong>
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => updateQty(product.id, -1)}
                      className={`${
                        settings.touchLargeMode ? 'w-11 h-11' : 'w-9 h-9'
                      } rounded-lg bg-white border border-slate-300 flex items-center justify-center hover:bg-slate-100`}
                      aria-label="تقليل الكمية"
                    >
                      <Minus className="w-4 h-4" />
                    </button>
                    <span className="w-7 text-center font-bold text-sm">{qty}</span>
                    <button
                      type="button"
                      onClick={() => updateQty(product.id, 1)}
                      className={`${
                        settings.touchLargeMode ? 'w-11 h-11' : 'w-9 h-9'
                      } rounded-lg bg-emerald-600 text-white flex items-center justify-center hover:bg-emerald-700`}
                      aria-label="زيادة الكمية"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="pt-4 mt-4 border-t border-slate-200 space-y-3">
          {/* اختيار طريقة الدفع */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setPaymentMethod('cash')}
              className={`py-2.5 px-3 rounded-xl border font-semibold text-sm flex items-center justify-center gap-2 transition ${
                paymentMethod === 'cash'
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <Banknote className="w-4 h-4" />
              دفع نقدي (كاش)
            </button>
            <button
              type="button"
              onClick={() => setPaymentMethod('credit')}
              className={`py-2.5 px-3 rounded-xl border font-semibold text-sm flex items-center justify-center gap-2 transition ${
                paymentMethod === 'credit'
                  ? 'bg-amber-600 text-white border-amber-600'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <UserCheck className="w-4 h-4" />
              بيع آجل (عميل)
            </button>
          </div>

          {/* حاسبة الباقي للكاش أو اختيار العميل للآجل */}
          {paymentMethod === 'cash' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="flex items-center gap-2 bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                <Calculator className="w-4 h-4 text-slate-500 shrink-0" />
                <input
                  type="number"
                  step="0.5"
                  placeholder="المدفوع من العميل"
                  value={cashTendered}
                  onChange={(e) => setCashTendered(e.target.value)}
                  className="w-full bg-transparent text-xs focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-2 bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                <Percent className="w-4 h-4 text-slate-500 shrink-0" />
                <input
                  type="number"
                  step="0.5"
                  placeholder={`خصم (${settings.currencyLabel})`}
                  value={discountInput}
                  onChange={(e) => setDiscountInput(e.target.value)}
                  className="w-full bg-transparent text-xs focus:outline-none"
                />
              </div>
              {changeDuePiasters > 0 && (
                <div className="sm:col-span-2 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-xl flex justify-between">
                  <span>الباقي للعميل:</span>
                  <span>
                    {formatMoney(changeDuePiasters)} {settings.currencyLabel}
                  </span>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <select
                value={selectedCustomerId}
                onChange={(e) => setSelectedCustomerId(e.target.value)}
                className="w-full p-2.5 text-sm rounded-xl border border-amber-300 bg-amber-50/60 focus:outline-none"
              >
                <option value="">-- اختر العميل المسجل --</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.phone})
                  </option>
                ))}
              </select>

              {selectedCustomerInfo && (
                <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-xs flex items-center justify-between text-amber-900">
                  <span>
                    المديونية الحالية:{' '}
                    <strong>
                      {formatMoney(selectedCustomerInfo.currentDebt)} {settings.currencyLabel}
                    </strong>
                  </span>
                  <span>
                    المتاح من الحد:{' '}
                    <strong
                      className={
                        selectedCustomerInfo.remainingCredit < totalPiasters
                          ? 'text-rose-600'
                          : 'text-emerald-700'
                      }
                    >
                      {formatMoney(Math.max(0, selectedCustomerInfo.remainingCredit))}{' '}
                      {settings.currencyLabel}
                    </strong>
                  </span>
                </div>
              )}
            </div>
          )}

          {/* الإجمالي النهائي */}
          <div className="bg-slate-900 text-white p-4 rounded-xl flex items-center justify-between">
            <div>
              <span className="text-sm text-slate-300 block">الإجمالي المطلوب</span>
              {discountPiasters > 0 && (
                <span className="text-[11px] text-emerald-400">
                  شامل خصم {formatMoney(discountPiasters)} {settings.currencyLabel}
                </span>
              )}
            </div>
            <span className="text-2xl font-extrabold tracking-tight">
              {formatMoney(totalPiasters)}{' '}
              <span className="text-sm font-normal">{settings.currencyLabel}</span>
            </span>
          </div>

          {/* أزرار إتمام الفاتورة */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={cart.length === 0}
              onClick={() => void handleCheckout(false)}
              className="py-3.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-sm"
            >
              <CheckCircle2 className="w-5 h-5" />
              <span>إتمام البيع (F2)</span>
            </button>
            <button
              type="button"
              disabled={cart.length === 0}
              onClick={() => void handleCheckout(true)}
              className="py-3.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-900 disabled:opacity-40 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-sm"
            >
              <Printer className="w-5 h-5" />
              <span>بيع وطباعة (F4)</span>
            </button>
          </div>
        </div>
      </div>

      {/* نافذة الفواتير المعلقة (Held Bills Modal) */}
      {heldModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="font-extrabold text-slate-800 flex items-center gap-2">
                <Clock className="w-5 h-5 text-indigo-600" />
                الفواتير المعلقة ({heldBills.length})
              </h3>
              <button
                type="button"
                onClick={() => setHeldModalOpen(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 max-h-96 overflow-y-auto space-y-2.5">
              {heldBills.length === 0 ? (
                <p className="text-center text-sm text-slate-400 py-8">لا توجد فواتير معلقة</p>
              ) : (
                heldBills.map((bill) => {
                  const itemsCount = bill.cart.reduce((s, i) => s + i.qty, 0);
                  const billSubtotal = bill.cart.reduce(
                    (s, i) => s + i.product.price_piasters * i.qty,
                    0,
                  );
                  const billDiscount = bill.discountInput
                    ? Math.min(billSubtotal, Math.max(0, toPiasters(bill.discountInput)))
                    : 0;
                  const billTotal = billSubtotal - billDiscount;

                  return (
                    <div
                      key={bill.id}
                      className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5">
                        <p className="font-bold text-sm text-slate-800">{bill.label}</p>
                        <p className="text-xs text-slate-500">
                          {new Date(bill.createdAt).toLocaleTimeString('ar-EG', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}{' '}
                          • {bill.cart.length} صنف ({itemsCount} قطعة)
                        </p>
                        <p className="text-xs font-extrabold text-emerald-700">
                          الإجمالي: {formatMoney(billTotal)} {settings.currencyLabel}
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleResumeHeldBill(bill)}
                          className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5"
                        >
                          <Play className="w-3.5 h-3.5" />
                          استرجاع
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteHeldBill(bill.id)}
                          className="p-2 rounded-xl bg-white border border-slate-200 hover:bg-rose-50 hover:text-rose-600 text-slate-500"
                          title="حذف الفاتورة المعلقة"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      <Receipt80mm
        storeName={storeName}
        sale={lastPrintedReceipt?.sale ?? null}
        items={lastPrintedReceipt?.items ?? []}
        customerName={lastPrintedReceipt?.customerName}
      />
    </div>
  );
}
