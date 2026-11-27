import { useState, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  RotateCcw,
  Search,
  Plus,
  Minus,
  CheckCircle2,
  AlertCircle,
  Printer,
  ArrowLeftRight,
  Banknote,
  UserCheck,
  Receipt,
  PackagePlus,
  Trash2,
} from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import { ReturnReceipt80mm } from '../../infrastructure/print/ReturnReceipt80mm';
import { useAuth } from '../auth/auth-context';
import { useSettings } from '../settings/settings-context';
import type {
  Sale,
  SaleItem,
  SaleReturn,
  SaleReturnItem,
  StockMovement,
  Payment,
  CustomerLedgerEntry,
  CartItem,
  Product,
} from '../../core/types';
import { formatMoney } from '../../core/money';

interface ReturnsExchangePageProps {
  offlineSimulated: boolean;
  preselectedSaleId?: string | null;
}

export function ReturnsExchangePage({
  offlineSimulated,
  preselectedSaleId,
}: ReturnsExchangePageProps) {
  const { storeId, storeName } = useAuth();
  const { settings, playBeep } = useSettings();

  const [saleSearch, setSaleSearch] = useState('');
  const [selectedSaleId, setSelectedSaleId] = useState<string>(preselectedSaleId ?? '');
  const [prevPreselectedSaleId, setPrevPreselectedSaleId] = useState<string | null | undefined>(
    preselectedSaleId,
  );
  const [syncedSaleDefaultsId, setSyncedSaleDefaultsId] = useState<string>('');
  const [returnQuantities, setReturnQuantities] = useState<Record<string, number>>({});
  const [operationMode, setOperationMode] = useState<'return' | 'exchange'>('return');
  const [refundMethod, setRefundMethod] = useState<'cash' | 'credit_note'>('cash');
  const [exchangePaymentMethod, setExchangePaymentMethod] = useState<'cash' | 'credit'>('cash');
  const [exchangeCart, setExchangeCart] = useState<CartItem[]>([]);
  const [productSearch, setProductSearch] = useState('');
  const [returnNote, setReturnNote] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );
  const [lastPrintData, setLastPrintData] = useState<{
    saleReturn: SaleReturn;
    exchangeItems: SaleItem[];
    customerName?: string;
  } | null>(null);

  // مزامنة الفاتورة المحددة مسبقاً عند تغير الخاصية بدون useEffect
  if (preselectedSaleId !== prevPreselectedSaleId) {
    setPrevPreselectedSaleId(preselectedSaleId);
    if (preselectedSaleId) {
      setSelectedSaleId(preselectedSaleId);
      setReturnQuantities({});
      setExchangeCart([]);
      setOperationMode('return');
      setFeedback(null);
    }
  }

  const sales = useLiveQuery(
    () => db.sales.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );
  const saleItems = useLiveQuery(
    () => db.sale_items.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );
  const saleReturns = useLiveQuery(
    () => db.sale_returns.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );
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
  const ledger = useLiveQuery(
    () => db.customer_ledger.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );
  const openShift = useLiveQuery(
    () => db.shifts.where({ store_id: storeId, status: 'open' }).first(),
    [storeId],
  );

  // الفواتير مرتبة من الأحدث للأقدم
  const sortedSales = useMemo(
    () => [...sales].sort((a, b) => b.client_created_at.localeCompare(a.client_created_at)),
    [sales],
  );

  const filteredSales = useMemo(() => {
    const q = saleSearch.trim().toLowerCase();
    if (!q) return sortedSales.slice(0, 25);
    return sortedSales
      .filter((s) => {
        if (s.id.toLowerCase().includes(q)) return true;
        const cust = s.customer_id ? customers.find((c) => c.id === s.customer_id) : null;
        if (cust && (cust.name.toLowerCase().includes(q) || cust.phone.includes(q))) return true;
        const hasItem = saleItems.some(
          (si) => si.sale_id === s.id && si.product_name.toLowerCase().includes(q),
        );
        return hasItem;
      })
      .slice(0, 25);
  }, [sortedSales, saleSearch, customers, saleItems]);

  const activeSale = useMemo(
    () => sales.find((s) => s.id === selectedSaleId) ?? null,
    [sales, selectedSaleId],
  );

  // ضبط طريقة التسوية الافتراضية بمجرد تحميل بيانات الفاتورة المختارة
  if (activeSale && activeSale.id !== syncedSaleDefaultsId) {
    setSyncedSaleDefaultsId(activeSale.id);
    setRefundMethod(
      activeSale.payment_method === 'credit' && activeSale.customer_id ? 'credit_note' : 'cash',
    );
    setExchangePaymentMethod(activeSale.payment_method);
  }

  const activeSaleCustomer = useMemo(() => {
    if (!activeSale?.customer_id) return null;
    return customers.find((c) => c.id === activeSale.customer_id) ?? null;
  }, [activeSale, customers]);

  // حساب الكميات التي تم إرجاعها مسبقاً من نفس الفاتورة
  const alreadyReturnedByProduct = useMemo(() => {
    const map: Record<string, number> = {};
    if (!activeSale) return map;
    const prevReturns = saleReturns.filter((r) => r.sale_id === activeSale.id);
    for (const ret of prevReturns) {
      for (const item of ret.items) {
        map[item.product_id] = (map[item.product_id] ?? 0) + item.qty;
      }
    }
    return map;
  }, [activeSale, saleReturns]);

  // بنود الفاتورة المختارة مع المتاح للإرجاع
  const activeSaleLines = useMemo(() => {
    if (!activeSale) return [];
    const lines = saleItems.filter((si) => si.sale_id === activeSale.id);
    return lines.map((line) => {
      const previouslyReturned = alreadyReturnedByProduct[line.product_id] ?? 0;
      const maxReturnable = Math.max(0, line.qty - previouslyReturned);
      const selectedQty = Math.min(maxReturnable, returnQuantities[line.product_id] ?? 0);
      return {
        ...line,
        previouslyReturned,
        maxReturnable,
        selectedQty,
      };
    });
  }, [activeSale, saleItems, alreadyReturnedByProduct, returnQuantities]);

  const handleSelectSale = (sale: Sale) => {
    setSelectedSaleId(sale.id);
    setSyncedSaleDefaultsId(sale.id);
    setReturnQuantities({});
    setExchangeCart([]);
    setOperationMode('return');
    setRefundMethod(sale.payment_method === 'credit' && sale.customer_id ? 'credit_note' : 'cash');
    setExchangePaymentMethod(sale.payment_method);
    setFeedback(null);
  };

  const updateReturnQty = (productId: string, delta: number, maxQty: number) => {
    setReturnQuantities((prev) => {
      const current = prev[productId] ?? 0;
      const next = Math.max(0, Math.min(maxQty, current + delta));
      return { ...prev, [productId]: next };
    });
  };

  const handleReturnAllRemaining = () => {
    const allMap: Record<string, number> = {};
    for (const line of activeSaleLines) {
      if (line.maxReturnable > 0) {
        allMap[line.product_id] = line.maxReturnable;
      }
    }
    setReturnQuantities(allMap);
  };

  // حساب قيمة الأصناف المرتجعة (مع مراعاة نسبة الخصم إن وجد على الفاتورة الأصلية)
  const discountRatio = useMemo(() => {
    if (!activeSale || activeSale.subtotal_piasters <= 0) return 1;
    return activeSale.total_piasters / activeSale.subtotal_piasters;
  }, [activeSale]);

  const returnTotalPiasters = useMemo(() => {
    const rawSum = activeSaleLines.reduce(
      (sum, line) => sum + line.price_piasters * line.selectedQty,
      0,
    );
    return Math.round(rawSum * discountRatio);
  }, [activeSaleLines, discountRatio]);

  // أصناف الاستبدال البديلة
  const activeProducts = useMemo(() => products.filter((p) => p.is_active !== false), [products]);

  const filteredReplacementProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return activeProducts.slice(0, 8);
    return activeProducts
      .filter((p) => p.name.toLowerCase().includes(q) || p.barcode.includes(q))
      .slice(0, 8);
  }, [activeProducts, productSearch]);

  const addReplacementItem = (product: Product) => {
    playBeep();
    setExchangeCart((prev) => {
      const found = prev.find((i) => i.product.id === product.id);
      if (found) {
        return prev.map((i) => (i.product.id === product.id ? { ...i, qty: i.qty + 1 } : i));
      }
      return [...prev, { product, qty: 1 }];
    });
  };

  const updateReplacementQty = (productId: string, delta: number) => {
    setExchangeCart((prev) =>
      prev
        .map((i) => (i.product.id === productId ? { ...i, qty: i.qty + delta } : i))
        .filter((i) => i.qty > 0),
    );
  };

  const exchangeTotalPiasters = useMemo(
    () => exchangeCart.reduce((sum, item) => sum + item.product.price_piasters * item.qty, 0),
    [exchangeCart],
  );

  // صافي الفرق: موجب = العميل يدفع الفرق | سالب = المتجر يرد الفرق للعميل
  const netDifferencePiasters = exchangeTotalPiasters - returnTotalPiasters;

  const handleConfirmOperation = async (shouldPrint: boolean) => {
    if (!activeSale) return;

    const selectedLines = activeSaleLines.filter((l) => l.selectedQty > 0);
    if (selectedLines.length === 0) {
      setFeedback({ type: 'error', text: 'حدد كمية صنف واحد على الأقل لإتمام المرتجع' });
      return;
    }

    if (operationMode === 'exchange' && exchangeCart.length === 0) {
      setFeedback({ type: 'error', text: 'اختر الأصناف البديلة لإتمام عملية الاستبدال' });
      return;
    }

    if (operationMode === 'return' && refundMethod === 'credit_note' && !activeSale.customer_id) {
      setFeedback({
        type: 'error',
        text: 'هذه الفاتورة غير مربوطة بعميل مسجل — اختر الرد النقدي (كاش)',
      });
      return;
    }

    if (
      operationMode === 'exchange' &&
      exchangePaymentMethod === 'credit' &&
      !activeSale.customer_id
    ) {
      setFeedback({
        type: 'error',
        text: 'الاستبدال الآجل متاح فقط للفواتير المربوطة بعميل مسجل',
      });
      return;
    }

    // التحقق من سقف ائتمان العميل في حال وجود فرق آجل إضافي لصالح المتجر
    if (
      operationMode === 'exchange' &&
      exchangePaymentMethod === 'credit' &&
      activeSaleCustomer &&
      netDifferencePiasters > 0
    ) {
      const currentDebt = ledger
        .filter((l) => l.customer_id === activeSaleCustomer.id)
        .reduce(
          (sum, l) => (l.type === 'debit' ? sum + l.amount_piasters : sum - l.amount_piasters),
          0,
        );
      if (currentDebt + netDifferencePiasters > activeSaleCustomer.credit_limit_piasters) {
        setFeedback({
          type: 'error',
          text: `فرق الاستبدال يتجاوز سقف ائتمان العميل (${formatMoney(activeSaleCustomer.credit_limit_piasters)} ${settings.currencyLabel})`,
        });
        return;
      }
    }

    const now = new Date().toISOString();
    const returnId = crypto.randomUUID();
    const exchangeSaleId = operationMode === 'exchange' ? crypto.randomUUID() : null;

    const returnedItemsPayload: SaleReturnItem[] = selectedLines.map((l) => ({
      product_id: l.product_id,
      product_name: l.product_name,
      qty: l.selectedQty,
      price_piasters: Math.round(l.price_piasters * discountRatio),
      cost_piasters: l.cost_piasters,
    }));

    const saleReturnRecord: SaleReturn = {
      id: returnId,
      store_id: storeId,
      sale_id: activeSale.id,
      shift_id: openShift?.id ?? null,
      customer_id: activeSale.customer_id,
      refund_method: operationMode === 'exchange' ? 'exchange' : refundMethod,
      return_total_piasters: returnTotalPiasters,
      exchange_sale_id: exchangeSaleId,
      net_difference_piasters:
        operationMode === 'exchange' ? netDifferencePiasters : -returnTotalPiasters,
      items: returnedItemsPayload,
      note:
        returnNote.trim() ||
        (operationMode === 'exchange'
          ? `استبدال من فاتورة #${activeSale.id.slice(0, 6)}`
          : `مرتجع من فاتورة #${activeSale.id.slice(0, 6)}`),
      created_at: now,
    };

    // حركات إضافة المخزون للأصناف المرتجعة
    const returnMovements: StockMovement[] = selectedLines.map((l) => ({
      id: crypto.randomUUID(),
      store_id: storeId,
      product_id: l.product_id,
      type: 'adjustment',
      qty_delta: l.selectedQty,
      note: `مرتجع فاتورة #${activeSale.id.slice(0, 6)}`,
      created_at: now,
    }));

    let newExchangeSale: Sale | null = null;
    let newExchangeItems: SaleItem[] = [];
    let exchangeMovements: StockMovement[] = [];
    let exchangePayment: Payment | null = null;

    if (operationMode === 'exchange' && exchangeSaleId) {
      newExchangeSale = {
        id: exchangeSaleId,
        store_id: storeId,
        shift_id: openShift?.id ?? null,
        customer_id: exchangePaymentMethod === 'credit' ? activeSale.customer_id : null,
        payment_method: exchangePaymentMethod,
        subtotal_piasters: exchangeTotalPiasters,
        discount_piasters: 0,
        total_piasters: exchangeTotalPiasters,
        client_created_at: now,
        sync_status: 'pending',
      };

      newExchangeItems = exchangeCart.map((item) => ({
        id: crypto.randomUUID(),
        store_id: storeId,
        sale_id: exchangeSaleId,
        product_id: item.product.id,
        product_name: item.product.name,
        qty: item.qty,
        price_piasters: item.product.price_piasters,
        cost_piasters: item.product.cost_piasters,
      }));

      exchangeMovements = exchangeCart.map((item) => ({
        id: crypto.randomUUID(),
        store_id: storeId,
        product_id: item.product.id,
        type: 'sale',
        qty_delta: -item.qty,
        note: `فاتورة استبدال #${exchangeSaleId.slice(0, 6)}`,
        created_at: now,
      }));

      exchangePayment = {
        id: crypto.randomUUID(),
        store_id: storeId,
        sale_id: exchangeSaleId,
        customer_id: exchangePaymentMethod === 'credit' ? activeSale.customer_id : null,
        amount_piasters: exchangeTotalPiasters,
        method: exchangePaymentMethod,
        created_at: now,
      };
    }

    await db.transaction(
      'rw',
      [
        db.sale_returns,
        db.sales,
        db.sale_items,
        db.stock_movements,
        db.payments,
        db.customer_ledger,
        db.outbox,
      ],
      async () => {
        await db.sale_returns.put(saleReturnRecord);
        await enqueueOutbox(
          'sale_returns',
          saleReturnRecord.id,
          saleReturnRecord as unknown as Record<string, unknown>,
        );

        await db.stock_movements.bulkPut(returnMovements);
        for (const mv of returnMovements) {
          await enqueueOutbox('stock_movements', mv.id, mv as unknown as Record<string, unknown>);
        }

        // تحديث كشف حساب العميل للمرتجع الآجل أو الاستبدال
        if (activeSale.customer_id) {
          if (operationMode === 'return' && refundMethod === 'credit_note') {
            const creditEntry: CustomerLedgerEntry = {
              id: crypto.randomUUID(),
              store_id: storeId,
              customer_id: activeSale.customer_id,
              type: 'credit',
              amount_piasters: returnTotalPiasters,
              note: `مرتجع من فاتورة #${activeSale.id.slice(0, 6)}`,
              created_at: now,
            };
            await db.customer_ledger.put(creditEntry);
            await enqueueOutbox(
              'customer_ledger',
              creditEntry.id,
              creditEntry as unknown as Record<string, unknown>,
            );
          } else if (operationMode === 'exchange') {
            // تخفيض مديونية العميل بقيمة المرتجع إذا كانت الفاتورة الأصلية آجلة
            if (activeSale.payment_method === 'credit') {
              const creditEntry: CustomerLedgerEntry = {
                id: crypto.randomUUID(),
                store_id: storeId,
                customer_id: activeSale.customer_id,
                type: 'credit',
                amount_piasters: returnTotalPiasters,
                note: `مرتجع استبدال من فاتورة #${activeSale.id.slice(0, 6)}`,
                created_at: now,
              };
              await db.customer_ledger.put(creditEntry);
              await enqueueOutbox(
                'customer_ledger',
                creditEntry.id,
                creditEntry as unknown as Record<string, unknown>,
              );
            }
            // إضافة الأصناف البديلة على حساب العميل إذا اختار الاستبدال الآجل
            if (exchangePaymentMethod === 'credit' && exchangeSaleId) {
              const debitEntry: CustomerLedgerEntry = {
                id: crypto.randomUUID(),
                store_id: storeId,
                customer_id: activeSale.customer_id,
                type: 'debit',
                amount_piasters: exchangeTotalPiasters,
                note: `فاتورة استبدال آجل #${exchangeSaleId.slice(0, 6)}`,
                created_at: now,
              };
              await db.customer_ledger.put(debitEntry);
              await enqueueOutbox(
                'customer_ledger',
                debitEntry.id,
                debitEntry as unknown as Record<string, unknown>,
              );
            }
          }
        }

        if (newExchangeSale && exchangePayment) {
          await db.sales.put(newExchangeSale);
          await db.sale_items.bulkPut(newExchangeItems);
          await db.stock_movements.bulkPut(exchangeMovements);
          await db.payments.put(exchangePayment);

          await enqueueOutbox(
            'sales',
            newExchangeSale.id,
            newExchangeSale as unknown as Record<string, unknown>,
          );
          for (const si of newExchangeItems) {
            await enqueueOutbox('sale_items', si.id, si as unknown as Record<string, unknown>);
          }
          for (const mv of exchangeMovements) {
            await enqueueOutbox('stock_movements', mv.id, mv as unknown as Record<string, unknown>);
          }
          await enqueueOutbox(
            'payments',
            exchangePayment.id,
            exchangePayment as unknown as Record<string, unknown>,
          );
        }
      },
    );

    setLastPrintData({
      saleReturn: saleReturnRecord,
      exchangeItems: newExchangeItems,
      customerName: activeSaleCustomer?.name,
    });
    setReturnQuantities({});
    setExchangeCart([]);
    setReturnNote('');
    setFeedback({
      type: 'success',
      text:
        operationMode === 'exchange'
          ? 'تم تنفيذ الاستبدال وتحديث المخزون والحسابات بنجاح'
          : 'تم تسجيل المرتجع وتحديث المخزون والحسابات بنجاح',
    });

    void flushOutbox(offlineSimulated);

    if (shouldPrint) {
      setTimeout(() => window.print(), 120);
    }
  };

  const recentReturns = useMemo(
    () => [...saleReturns].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 15),
    [saleReturns],
  );

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* العمود الأيمن: البحث عن الفاتورة السابقة */}
        <div className="lg:col-span-4 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
          <div className="p-4 border-b border-slate-100 space-y-3">
            <h2 className="font-bold text-slate-800 flex items-center gap-2">
              <RotateCcw className="w-5 h-5 text-emerald-600" />
              اختر الفاتورة السابقة
            </h2>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={saleSearch}
                onChange={(e) => setSaleSearch(e.target.value)}
                placeholder="رقم الفاتورة، اسم العميل، أو صنف..."
                className="w-full pr-9 pl-3 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          </div>

          <div className="divide-y divide-slate-100 max-h-130 overflow-y-auto">
            {filteredSales.length === 0 ? (
              <p className="text-xs text-slate-400 py-12 text-center">لا توجد فواتير مطابقة</p>
            ) : (
              filteredSales.map((s) => {
                const cust = s.customer_id ? customers.find((c) => c.id === s.customer_id) : null;
                const hasPreviousReturn = saleReturns.some((r) => r.sale_id === s.id);
                const isSelected = selectedSaleId === s.id;

                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => handleSelectSale(s)}
                    className={`w-full text-right p-3.5 transition hover:bg-slate-50 ${
                      isSelected ? 'bg-emerald-50/70 border-r-4 border-emerald-600' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-bold text-xs text-slate-800">
                        #{s.id.slice(0, 8).toUpperCase()}
                      </span>
                      <span className="font-extrabold text-sm text-emerald-700">
                        {formatMoney(s.total_piasters)} {settings.currencyLabel}
                      </span>
                    </div>
                    <div className="flex items-center justify-between mt-1 text-[11px] text-slate-500">
                      <span>{new Date(s.client_created_at).toLocaleString('ar-EG')}</span>
                      <div className="flex items-center gap-1">
                        {hasPreviousReturn && (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-semibold">
                            بها مرتجع
                          </span>
                        )}
                        <span
                          className={`px-1.5 py-0.5 rounded font-semibold ${
                            s.payment_method === 'cash'
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-amber-50 text-amber-700'
                          }`}
                        >
                          {s.payment_method === 'cash' ? 'نقدي' : 'آجل'}
                        </span>
                      </div>
                    </div>
                    {cust && (
                      <p className="text-[11px] font-semibold text-slate-600 mt-1">
                        العميل: {cust.name}
                      </p>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* العمود الأيسر: تفاصيل الفاتورة وتحديد المرتجع أو الاستبدال */}
        <div className="lg:col-span-8 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
          {!activeSale ? (
            <div className="py-24 text-center text-slate-400">
              <Receipt className="w-12 h-12 mx-auto mb-2 opacity-40" />
              <p className="text-sm font-semibold">
                اختر فاتورة من القائمة اليمنى لبدء إرجاع أو استبدال الأصناف
              </p>
            </div>
          ) : (
            <>
              {/* رأس الفاتورة المختارة */}
              <div className="pb-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-extrabold text-base text-slate-800">
                    فاتورة #{activeSale.id.slice(0, 8).toUpperCase()}
                  </h3>
                  <p className="text-xs text-slate-500">
                    التاريخ: {new Date(activeSale.client_created_at).toLocaleString('ar-EG')} •
                    طريقة الدفع الأصلية:{' '}
                    <strong>{activeSale.payment_method === 'cash' ? 'نقدي (كاش)' : 'آجل'}</strong>
                    {activeSaleCustomer && (
                      <>
                        {' '}
                        • العميل: <strong>{activeSaleCustomer.name}</strong>
                      </>
                    )}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleReturnAllRemaining}
                  className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold"
                >
                  تحديد كل المتبقي للإرجاع
                </button>
              </div>

              {feedback && (
                <div
                  className={`p-3 rounded-xl text-xs font-semibold flex items-center gap-2 ${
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

              {/* جدول أصناف الفاتورة وتحديد كمية المرتجع */}
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="p-3">الصنف</th>
                      <th className="p-3 text-center">المشترى</th>
                      <th className="p-3 text-center">مرتجع سابق</th>
                      <th className="p-3 text-center">المتاح</th>
                      <th className="p-3 text-center">كمية الإرجاع</th>
                      <th className="p-3">قيمة المرتجع</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeSaleLines.map((line) => (
                      <tr key={line.id}>
                        <td className="p-3 font-bold text-slate-800">{line.product_name}</td>
                        <td className="p-3 text-center">{line.qty}</td>
                        <td className="p-3 text-center text-slate-400">
                          {line.previouslyReturned}
                        </td>
                        <td className="p-3 text-center font-bold text-emerald-700">
                          {line.maxReturnable}
                        </td>
                        <td className="p-3">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              disabled={line.selectedQty <= 0}
                              onClick={() =>
                                updateReturnQty(line.product_id, -1, line.maxReturnable)
                              }
                              className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-30 flex items-center justify-center"
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </button>
                            <span className="w-6 text-center font-extrabold text-sm">
                              {line.selectedQty}
                            </span>
                            <button
                              type="button"
                              disabled={line.selectedQty >= line.maxReturnable}
                              onClick={() =>
                                updateReturnQty(line.product_id, 1, line.maxReturnable)
                              }
                              className="w-7 h-7 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-30 flex items-center justify-center"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                        <td className="p-3 font-bold text-rose-600">
                          {formatMoney(
                            Math.round(line.price_piasters * discountRatio) * line.selectedQty,
                          )}{' '}
                          {settings.currencyLabel}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* اختيار نوع العملية: مرتجع فقط أم استبدال بأصناف أخرى */}
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setOperationMode('return')}
                  className={`py-2.5 px-3 rounded-xl border font-bold text-xs flex items-center justify-center gap-2 transition ${
                    operationMode === 'return'
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <RotateCcw className="w-4 h-4" />
                  مرتجع فقط (رد نقدي أو خصم من الحساب)
                </button>
                <button
                  type="button"
                  onClick={() => setOperationMode('exchange')}
                  className={`py-2.5 px-3 rounded-xl border font-bold text-xs flex items-center justify-center gap-2 transition ${
                    operationMode === 'exchange'
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <ArrowLeftRight className="w-4 h-4" />
                  استبدال بأصناف أخرى
                </button>
              </div>

              {/* خيارات التسوية للمرتجع فقط */}
              {operationMode === 'return' && (
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                  <p className="text-xs font-bold text-slate-700">طريقة تسوية قيمة المرتجع:</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setRefundMethod('cash')}
                      className={`p-2.5 rounded-xl border text-xs font-bold flex items-center gap-2 ${
                        refundMethod === 'cash'
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      <Banknote className="w-4 h-4" />
                      رد نقدي للعميل من الدرج
                    </button>

                    <button
                      type="button"
                      disabled={!activeSale.customer_id}
                      onClick={() => setRefundMethod('credit_note')}
                      className={`p-2.5 rounded-xl border text-xs font-bold flex items-center gap-2 disabled:opacity-40 ${
                        refundMethod === 'credit_note'
                          ? 'bg-amber-600 text-white border-amber-600'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      <UserCheck className="w-4 h-4" />
                      خصم من مديونية العميل الآجلة
                    </button>
                  </div>
                </div>
              )}

              {/* قسم اختيار الأصناف البديلة في حالة الاستبدال */}
              {operationMode === 'exchange' && (
                <div className="p-4 rounded-xl bg-indigo-50/50 border border-indigo-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-indigo-900 flex items-center gap-1.5">
                      <PackagePlus className="w-4 h-4 text-indigo-600" />
                      اختر الأصناف البديلة الجديدة:
                    </span>
                    <input
                      type="text"
                      value={productSearch}
                      onChange={(e) => setProductSearch(e.target.value)}
                      placeholder="ابحث بالاسم أو الباركود..."
                      className="text-xs px-3 py-1.5 rounded-lg border border-indigo-200 bg-white w-56"
                    />
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {filteredReplacementProducts.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => addReplacementItem(p)}
                        className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-indigo-100 border border-indigo-200 text-xs font-semibold text-slate-800"
                      >
                        + {p.name} ({formatMoney(p.price_piasters)})
                      </button>
                    ))}
                  </div>

                  {exchangeCart.length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t border-indigo-200">
                      {exchangeCart.map(({ product, qty }) => (
                        <div
                          key={product.id}
                          className="p-2 rounded-lg bg-white border border-indigo-100 flex items-center justify-between text-xs"
                        >
                          <span className="font-bold text-slate-800">{product.name}</span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => updateReplacementQty(product.id, -1)}
                              className="w-6 h-6 rounded bg-slate-100 flex items-center justify-center"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="font-bold">{qty}</span>
                            <button
                              type="button"
                              onClick={() => updateReplacementQty(product.id, 1)}
                              className="w-6 h-6 rounded bg-indigo-600 text-white flex items-center justify-center"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                            <span className="font-bold text-indigo-700 w-20 text-left">
                              {formatMoney(product.price_piasters * qty)}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateReplacementQty(product.id, -qty)}
                              className="text-rose-500"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}

                      {activeSale.customer_id && (
                        <div className="pt-1 flex items-center gap-2 text-xs">
                          <span className="font-bold text-slate-600">تسوية البديل:</span>
                          <button
                            type="button"
                            onClick={() => setExchangePaymentMethod('cash')}
                            className={`px-2.5 py-1 rounded-lg font-bold ${
                              exchangePaymentMethod === 'cash'
                                ? 'bg-emerald-600 text-white'
                                : 'bg-white border border-slate-300'
                            }`}
                          >
                            نقدي (كاش)
                          </button>
                          <button
                            type="button"
                            onClick={() => setExchangePaymentMethod('credit')}
                            className={`px-2.5 py-1 rounded-lg font-bold ${
                              exchangePaymentMethod === 'credit'
                                ? 'bg-amber-600 text-white'
                                : 'bg-white border border-slate-300'
                            }`}
                          >
                            على حساب العميل (آجل)
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <input
                type="text"
                placeholder="سبب المرتجع أو ملاحظة (اختياري)"
                value={returnNote}
                onChange={(e) => setReturnNote(e.target.value)}
                className="w-full p-2.5 rounded-xl border border-slate-300 text-xs"
              />

              {/* شريط الملخص المالي النهائي */}
              <div className="p-4 rounded-xl bg-slate-900 text-white flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs text-slate-400">إجمالي المرتجع</p>
                  <p className="text-lg font-extrabold text-rose-400">
                    {formatMoney(returnTotalPiasters)} {settings.currencyLabel}
                  </p>
                </div>

                {operationMode === 'exchange' && (
                  <>
                    <div>
                      <p className="text-xs text-slate-400">إجمالي البديل</p>
                      <p className="text-lg font-extrabold text-indigo-300">
                        {formatMoney(exchangeTotalPiasters)} {settings.currencyLabel}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-400">
                        {netDifferencePiasters >= 0
                          ? 'الفرق المطلوب من العميل'
                          : 'الفرق المسترد للعميل'}
                      </p>
                      <p
                        className={`text-xl font-extrabold ${
                          netDifferencePiasters >= 0 ? 'text-emerald-400' : 'text-amber-400'
                        }`}
                      >
                        {formatMoney(Math.abs(netDifferencePiasters))} {settings.currencyLabel}
                      </p>
                    </div>
                  </>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={returnTotalPiasters <= 0}
                  onClick={() => void handleConfirmOperation(false)}
                  className="py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-bold text-xs flex items-center justify-center gap-2"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>
                    {operationMode === 'exchange' ? 'اعتماد الاستبدال' : 'اعتماد المرتجع'}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={returnTotalPiasters <= 0}
                  onClick={() => void handleConfirmOperation(true)}
                  className="py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-900 disabled:opacity-40 text-white font-bold text-xs flex items-center justify-center gap-2"
                >
                  <Printer className="w-4 h-4" />
                  <span>اعتماد وطباعة إيصال 80mm</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* سجل عمليات المرتجع والاستبدال الأخيرة */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-100 font-bold text-sm text-slate-800">
          سجل حركات المرتجعات والاستبدال ({saleReturns.length})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="p-3">التاريخ</th>
                <th className="p-3">الفاتورة الأصلية</th>
                <th className="p-3">النوع</th>
                <th className="p-3">الأصناف المرتجعة</th>
                <th className="p-3">قيمة المرتجع</th>
                <th className="p-3">البيان</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {recentReturns.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-slate-400">
                    لا توجد مرتجعات مسجلة حتى الآن
                  </td>
                </tr>
              ) : (
                recentReturns.map((ret) => (
                  <tr key={ret.id}>
                    <td className="p-3 text-slate-500">
                      {new Date(ret.created_at).toLocaleString('ar-EG')}
                    </td>
                    <td className="p-3 font-mono font-bold">
                      #{ret.sale_id.slice(0, 8).toUpperCase()}
                    </td>
                    <td className="p-3">
                      <span
                        className={`px-2 py-0.5 rounded-full font-bold ${
                          ret.refund_method === 'exchange'
                            ? 'bg-indigo-50 text-indigo-700'
                            : ret.refund_method === 'credit_note'
                              ? 'bg-amber-50 text-amber-700'
                              : 'bg-rose-50 text-rose-700'
                        }`}
                      >
                        {ret.refund_method === 'exchange'
                          ? 'استبدال'
                          : ret.refund_method === 'credit_note'
                            ? 'خصم آجل'
                            : 'رد نقدي'}
                      </span>
                    </td>
                    <td className="p-3">
                      {ret.items.map((i) => `${i.product_name} (${i.qty})`).join('، ')}
                    </td>
                    <td className="p-3 font-bold text-rose-600">
                      {formatMoney(ret.return_total_piasters)} {settings.currencyLabel}
                    </td>
                    <td className="p-3 text-slate-500">{ret.note}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <ReturnReceipt80mm
        storeName={storeName}
        saleReturn={lastPrintData?.saleReturn ?? null}
        exchangeItems={lastPrintData?.exchangeItems ?? []}
        customerName={lastPrintData?.customerName}
      />
    </div>
  );
}
