import { useState, useMemo, useDeferredValue } from 'react';
import Dexie from 'dexie';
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
import { getCustomerDebt } from '../../infrastructure/db/aggregators';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import { ReturnReceipt80mm } from '../../infrastructure/print/ReturnReceipt80mm';
import { recordAuditLog } from '../../core/security';
import {
  expandCartSubItemMovements,
  expandReturnSubItemMovements,
  getSubItemCostPiasters,
  normalizeSubItems,
} from '../../core/subItemsEngine';
import { usePaginatedDexie } from '../../shared/hooks/usePaginatedQuery';
import { PaginationBar } from '../../shared/components/PaginationBar';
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
import { formatInvoiceRef } from '../../core/invoicing';

interface ReturnsExchangePageProps {
  offlineSimulated: boolean;
  preselectedSaleId?: string | null;
}

export function ReturnsExchangePage({
  offlineSimulated,
  preselectedSaleId,
}: ReturnsExchangePageProps) {
  const { storeId, storeName, role, userName } = useAuth();
  const { settings, playBeep } = useSettings();

  const [saleSearch, setSaleSearch] = useState('');
  const [selectedSaleId, setSelectedSaleId] = useState<string>(preselectedSaleId ?? '');
  const [prevPreselectedSaleId, setPrevPreselectedSaleId] = useState<string | null | undefined>(
    preselectedSaleId,
  );
  const [syncedSaleDefaultsId, setSyncedSaleDefaultsId] = useState<string>('');
  const [returnQuantities, setReturnQuantities] = useState<Record<string, number>>({});
  const [returnConditions, setReturnConditions] = useState<
    Record<string, 'resellable' | 'damaged'>
  >({});
  const [operationMode, setOperationMode] = useState<'return' | 'exchange'>('return');
  const [refundMethod, setRefundMethod] = useState<'cash' | 'credit_note'>('cash');
  const [exchangePaymentMethod, setExchangePaymentMethod] = useState<'cash' | 'credit'>('cash');
  const [exchangeCart, setExchangeCart] = useState<CartItem[]>([]);
  const [productSearch, setProductSearch] = useState('');
  const deferredProductSearch = useDeferredValue(productSearch.trim().toLowerCase());
  const [returnNote, setReturnNote] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );
  const [lastPrintData, setLastPrintData] = useState<{
    saleReturn: SaleReturn;
    exchangeItems: SaleItem[];
    customerName?: string;
  } | null>(null);

  if (preselectedSaleId !== prevPreselectedSaleId) {
    setPrevPreselectedSaleId(preselectedSaleId);
    if (preselectedSaleId) {
      setSelectedSaleId(preselectedSaleId);
      setReturnQuantities({});
      setReturnConditions({});
      setExchangeCart([]);
      setOperationMode('return');
      setFeedback(null);
    }
  }

  const paginatedSales = usePaginatedDexie<Sale>({
    pageSize: 12,
    searchQuery: saleSearch,
    deps: [storeId],
    countTotal: () => db.sales.where('store_id').equals(storeId).count(),
    queryPage: (offset, limit) =>
      db.sales
        .where('[store_id+client_created_at]')
        .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
        .reverse()
        .offset(offset)
        .limit(limit)
        .toArray(),
    searchItems: async (q) => {
      const lower = q.toLowerCase();
      const matchingCustomers = await db.customers
        .where('store_id')
        .equals(storeId)
        .filter((c) => c.name.toLowerCase().includes(lower) || c.phone.includes(lower))
        .primaryKeys();
      const custSet = new Set(matchingCustomers);

      return db.sales
        .where('[store_id+client_created_at]')
        .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
        .reverse()
        .filter(
          (s) =>
            s.id.toLowerCase().includes(lower) ||
            (s.invoice_no ?? '').toLowerCase().includes(lower) ||
            (Boolean(s.customer_id) && custSet.has(s.customer_id!)),
        )
        .limit(100)
        .toArray();
    },
  });

  const paginatedReturns = usePaginatedDexie<SaleReturn>({
    pageSize: 15,
    deps: [storeId],
    countTotal: () => db.sale_returns.where('store_id').equals(storeId).count(),
    queryPage: (offset, limit) =>
      db.sale_returns
        .where('[store_id+created_at]')
        .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
        .reverse()
        .offset(offset)
        .limit(limit)
        .toArray(),
  });

  const activeSale = useLiveQuery(
    () => (selectedSaleId ? db.sales.get(selectedSaleId) : undefined),
    [selectedSaleId],
  );

  const selectedSaleItems = useLiveQuery(
    () =>
      selectedSaleId
        ? db.sale_items.where('[store_id+sale_id]').equals([storeId, selectedSaleId]).toArray()
        : Promise.resolve([] as SaleItem[]),
    [storeId, selectedSaleId],
    [],
  );

  const selectedSalePrevReturns = useLiveQuery(
    () =>
      selectedSaleId
        ? db.sale_returns.where('[store_id+sale_id]').equals([storeId, selectedSaleId]).toArray()
        : Promise.resolve([] as SaleReturn[]),
    [storeId, selectedSaleId],
    [],
  );

  const activeSaleCustomer = useLiveQuery(
    () => (activeSale?.customer_id ? db.customers.get(activeSale.customer_id) : undefined),
    [activeSale?.customer_id],
  );

  const pageCustomersMap = useLiveQuery(
    async () => {
      const ids = Array.from(
        new Set(
          paginatedSales.items.map((s) => s.customer_id).filter((id): id is string => Boolean(id)),
        ),
      );
      if (ids.length === 0) return new Map<string, string>();
      const list = await db.customers.bulkGet(ids);
      const map = new Map<string, string>();
      for (const c of list) {
        if (c) map.set(c.id, c.name);
      }
      return map;
    },
    [paginatedSales.items],
    new Map<string, string>(),
  );

  const replacementSuggestions = useLiveQuery(
    async () => {
      if (operationMode !== 'exchange') return [] as Product[];
      if (!deferredProductSearch) {
        return db.products
          .where('store_id')
          .equals(storeId)
          .filter((p) => p.is_active !== false)
          .limit(8)
          .toArray();
      }
      return db.products
        .where('store_id')
        .equals(storeId)
        .filter(
          (p) =>
            p.is_active !== false &&
            (p.name.toLowerCase().includes(deferredProductSearch) ||
              p.barcode.includes(deferredProductSearch)),
        )
        .limit(8)
        .toArray();
    },
    [storeId, operationMode, deferredProductSearch],
    [],
  );

  const openShift = useLiveQuery(
    () => db.shifts.where({ store_id: storeId, status: 'open' }).first(),
    [storeId],
  );

  const shiftRequired = settings.requireShiftBeforeSale || role === 'cashier';

  if (activeSale && activeSale.id !== syncedSaleDefaultsId) {
    setSyncedSaleDefaultsId(activeSale.id);
    setRefundMethod(
      activeSale.payment_method === 'credit' && activeSale.customer_id ? 'credit_note' : 'cash',
    );
    setExchangePaymentMethod(activeSale.payment_method === 'credit' ? 'credit' : 'cash');
  }

  const alreadyReturnedByProduct = useMemo(() => {
    const map: Record<string, number> = {};
    for (const ret of selectedSalePrevReturns) {
      for (const item of ret.items) {
        map[item.product_id] = (map[item.product_id] ?? 0) + item.qty;
      }
    }
    return map;
  }, [selectedSalePrevReturns]);

  const activeSaleLines = useMemo(() => {
    return selectedSaleItems.map((line) => {
      const previouslyReturned = alreadyReturnedByProduct[line.product_id] ?? 0;
      const maxReturnable = Math.max(0, line.qty - previouslyReturned);
      const selectedQty = Math.min(maxReturnable, returnQuantities[line.product_id] ?? 0);
      const condition = returnConditions[line.product_id] ?? 'resellable';
      return {
        ...line,
        previouslyReturned,
        maxReturnable,
        selectedQty,
        condition,
      };
    });
  }, [selectedSaleItems, alreadyReturnedByProduct, returnQuantities, returnConditions]);

  const handleSelectSale = (sale: Sale) => {
    setSelectedSaleId(sale.id);
    setSyncedSaleDefaultsId(sale.id);
    setReturnQuantities({});
    setReturnConditions({});
    setExchangeCart([]);
    setOperationMode('return');
    setRefundMethod(sale.payment_method === 'credit' && sale.customer_id ? 'credit_note' : 'cash');
    setExchangePaymentMethod(sale.payment_method === 'credit' ? 'credit' : 'cash');
    setFeedback(null);
  };

  const updateReturnQty = (productId: string, delta: number, maxQty: number) => {
    setReturnQuantities((prev) => {
      const current = prev[productId] ?? 0;
      const next = Math.max(0, Math.min(maxQty, Number((current + delta).toFixed(3))));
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

  const netDifferencePiasters = exchangeTotalPiasters - returnTotalPiasters;

  const handleConfirmOperation = async (shouldPrint: boolean) => {
    if (!activeSale) return;

    if (shiftRequired && !openShift) {
      setFeedback({
        type: 'error',
        text: 'لا يمكن إتمام المرتجع أو الاستبدال بدون فتح وردية نشطة أولاً',
      });
      return;
    }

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

    if (
      operationMode === 'exchange' &&
      exchangePaymentMethod === 'credit' &&
      activeSaleCustomer &&
      netDifferencePiasters > 0
    ) {
      const currentDebt = await getCustomerDebt(storeId, activeSaleCustomer.id);
      if (currentDebt + netDifferencePiasters > activeSaleCustomer.credit_limit_piasters) {
        setFeedback({
          type: 'error',
          text: `فرق الاستبدال يتجاوز سقف ائتمان العميل (${formatMoney(activeSaleCustomer.credit_limit_piasters, settings.currencyCode)} ${settings.currencyLabel})`,
        });
        return;
      }
    }

    const allStoreProducts = await db.products.where('store_id').equals(storeId).toArray();
    const productsById = new Map<string, Product>(allStoreProducts.map((p) => [p.id, p]));
    for (const item of exchangeCart) {
      if (!productsById.has(item.product.id)) {
        productsById.set(item.product.id, item.product);
      }
    }

    const now = new Date().toISOString();
    const returnId = crypto.randomUUID();
    const exchangeSaleId = operationMode === 'exchange' ? crypto.randomUUID() : null;
    const origSaleRef = `#${activeSale.id.slice(0, 6)}`;

    const returnedItemsPayload: SaleReturnItem[] = selectedLines.map((l) => ({
      product_id: l.product_id,
      product_name: l.product_name,
      qty: l.selectedQty,
      price_piasters: Math.round(l.price_piasters * discountRatio),
      cost_piasters: l.cost_piasters,
      condition: l.condition,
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
          ? `استبدال من فاتورة ${origSaleRef}`
          : `مرتجع من فاتورة ${origSaleRef}`),
      created_at: now,
    };

    const directReturnMovements: StockMovement[] = selectedLines
      .filter((l) => {
        if (l.condition !== 'resellable') return false;
        const parent = productsById.get(l.product_id);
        return normalizeSubItems(parent?.sub_items).length === 0;
      })
      .map((l) => ({
        id: crypto.randomUUID(),
        store_id: storeId,
        product_id: l.product_id,
        type: 'adjustment',
        qty_delta: l.selectedQty,
        note: `مرتجع سليم من فاتورة ${origSaleRef}`,
        created_at: now,
      }));

    const subItemReturnMovements = expandReturnSubItemMovements({
      storeId,
      returnedItems: returnedItemsPayload,
      productsById,
      saleRef: origSaleRef,
      createdAt: now,
    });

    const returnMovements: StockMovement[] = [...directReturnMovements, ...subItemReturnMovements];

    let newExchangeSale: Sale | null = null;
    let newExchangeItems: SaleItem[] = [];
    let exchangeMovements: StockMovement[] = [];
    let exchangePayment: Payment | null = null;

    if (operationMode === 'exchange' && exchangeSaleId) {
      const exchangeSaleRef = `#${exchangeSaleId.slice(0, 6)}`;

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
        cost_piasters:
          item.product.cost_piasters > 0
            ? item.product.cost_piasters
            : getSubItemCostPiasters(item.product, productsById),
      }));

      const directExchangeMovements: StockMovement[] = exchangeCart
        .filter((item) => normalizeSubItems(item.product.sub_items).length === 0)
        .map((item) => ({
          id: crypto.randomUUID(),
          store_id: storeId,
          product_id: item.product.id,
          type: 'sale',
          qty_delta: -item.qty,
          note: `فاتورة استبدال ${exchangeSaleRef}`,
          created_at: now,
        }));

      const subItemExchangeMovements = expandCartSubItemMovements({
        storeId,
        cartItems: exchangeCart,
        productsById,
        saleRef: exchangeSaleRef,
        createdAt: now,
      });

      exchangeMovements = [...directExchangeMovements, ...subItemExchangeMovements];

      if (netDifferencePiasters !== 0) {
        exchangePayment = {
          id: crypto.randomUUID(),
          store_id: storeId,
          sale_id: exchangeSaleId,
          customer_id: exchangePaymentMethod === 'credit' ? activeSale.customer_id : null,
          amount_piasters: netDifferencePiasters,
          method: exchangePaymentMethod,
          created_at: now,
        };
      }
    }

    try {
      await db.transaction(
        'rw',
        [
          db.shifts,
          db.sale_returns,
          db.sales,
          db.sale_items,
          db.stock_movements,
          db.payments,
          db.customer_ledger,
          db.audit_logs,
          db.outbox,
        ],
        async () => {
          const currentOpenShift = await db.shifts
            .where({ store_id: storeId, status: 'open' })
            .first();

          if (shiftRequired && !currentOpenShift) {
            throw new Error('NO_OPEN_SHIFT');
          }

          const activeShiftId = currentOpenShift?.id ?? null;
          saleReturnRecord.shift_id = activeShiftId;
          if (newExchangeSale) {
            newExchangeSale.shift_id = activeShiftId;
          }

          await db.sale_returns.put(saleReturnRecord);
          await enqueueOutbox(
            'sale_returns',
            saleReturnRecord.id,
            saleReturnRecord as unknown as Record<string, unknown>,
          );

          if (returnMovements.length > 0) {
            await db.stock_movements.bulkPut(returnMovements);
            for (const mv of returnMovements) {
              await enqueueOutbox(
                'stock_movements',
                mv.id,
                mv as unknown as Record<string, unknown>,
              );
            }
          }

          if (activeSale.customer_id) {
            if (operationMode === 'return' && refundMethod === 'credit_note') {
              const creditEntry: CustomerLedgerEntry = {
                id: crypto.randomUUID(),
                store_id: storeId,
                customer_id: activeSale.customer_id,
                type: 'credit',
                amount_piasters: returnTotalPiasters,
                note: `مرتجع من فاتورة ${origSaleRef}`,
                created_at: now,
              };
              await db.customer_ledger.put(creditEntry);
              await enqueueOutbox(
                'customer_ledger',
                creditEntry.id,
                creditEntry as unknown as Record<string, unknown>,
              );
            } else if (operationMode === 'exchange') {
              if (activeSale.payment_method === 'credit') {
                const creditEntry: CustomerLedgerEntry = {
                  id: crypto.randomUUID(),
                  store_id: storeId,
                  customer_id: activeSale.customer_id,
                  type: 'credit',
                  amount_piasters: returnTotalPiasters,
                  note: `مرتجع استبدال من فاتورة ${origSaleRef}`,
                  created_at: now,
                };
                await db.customer_ledger.put(creditEntry);
                await enqueueOutbox(
                  'customer_ledger',
                  creditEntry.id,
                  creditEntry as unknown as Record<string, unknown>,
                );
              }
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

          if (newExchangeSale) {
            await db.sales.put(newExchangeSale);
            await db.sale_items.bulkPut(newExchangeItems);
            await db.stock_movements.bulkPut(exchangeMovements);

            await enqueueOutbox(
              'sales',
              newExchangeSale.id,
              newExchangeSale as unknown as Record<string, unknown>,
            );
            for (const si of newExchangeItems) {
              await enqueueOutbox('sale_items', si.id, si as unknown as Record<string, unknown>);
            }
            for (const mv of exchangeMovements) {
              await enqueueOutbox(
                'stock_movements',
                mv.id,
                mv as unknown as Record<string, unknown>,
              );
            }
            if (exchangePayment) {
              await db.payments.put(exchangePayment);
              await enqueueOutbox(
                'payments',
                exchangePayment.id,
                exchangePayment as unknown as Record<string, unknown>,
              );
            }
          }

          await recordAuditLog({
            storeId,
            actorRole: role,
            actorName: userName,
            action: 'sale_return',
            entityId: returnId,
            details: `${operationMode === 'exchange' ? 'استبدال' : 'مرتجع'} على فاتورة ${origSaleRef} بقيمة ${formatMoney(returnTotalPiasters, settings.currencyCode)} ${settings.currencyLabel}`,
          });
        },
      );
    } catch (err) {
      if (err instanceof Error && err.message === 'NO_OPEN_SHIFT') {
        setFeedback({
          type: 'error',
          text: 'الوردية مغلقة — افتح وردية كاشير جديدة قبل تسجيل المرتجع أو الاستبدال',
        });
        return;
      }
      throw err;
    }

    setLastPrintData({
      saleReturn: saleReturnRecord,
      exchangeItems: newExchangeItems,
      customerName: activeSaleCustomer?.name,
    });
    setReturnQuantities({});
    setReturnConditions({});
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

  return (
    <div className="space-y-5">
      {shiftRequired && !openShift && (
        <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold flex items-center gap-2 print:hidden">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>
            لا توجد وردية مفتوحة حالياً — يجب فتح وردية كاشير أولاً قبل تسجيل أي مرتجع أو استبدال.
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 print:hidden">
        <div className="lg:col-span-4 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
          <div className="p-4 border-b border-slate-100 space-y-3">
            <h2 className="font-bold text-slate-800 flex items-center gap-2">
              <RotateCcw className="w-5 h-5 text-emerald-600" />
              اختر الفاتورة السابقة ({paginatedSales.totalItems})
            </h2>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={saleSearch}
                onChange={(e) => {
                  setSaleSearch(e.target.value);
                  paginatedSales.setPage(1);
                }}
                placeholder="رقم الفاتورة أو اسم العميل..."
                className="w-full pr-9 pl-3 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          </div>

          <div className="divide-y divide-slate-100 flex-1 overflow-y-auto">
            {paginatedSales.items.length === 0 ? (
              <p className="text-xs text-slate-400 py-12 text-center">لا توجد فواتير مطابقة</p>
            ) : (
              paginatedSales.items.map((s) => {
                const custName = s.customer_id ? pageCustomersMap.get(s.customer_id) : null;
                const isSelected = selectedSaleId === s.id;

                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => handleSelectSale(s)}
                    style={{ contentVisibility: 'auto' }}
                    className={`w-full text-right p-3.5 transition hover:bg-slate-50 ${
                      isSelected ? 'bg-emerald-50/70 border-r-4 border-emerald-600' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-bold text-xs text-slate-800">
                        {formatInvoiceRef(s)}
                      </span>
                      <span className="font-extrabold text-sm text-emerald-700">
                        {formatMoney(s.total_piasters, settings.currencyCode)}{' '}
                        {settings.currencyLabel}
                      </span>
                    </div>
                    <div className="flex items-center justify-between mt-1 text-[0.7rem] text-slate-500">
                      <span>{new Date(s.client_created_at).toLocaleString('ar-EG')}</span>
                      <span
                        className={`px-1.5 py-0.5 rounded font-semibold ${
                          s.payment_method === 'cash'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-amber-50 text-amber-700'
                        }`}
                      >
                        {s.payment_method === 'cash'
                          ? 'نقدي'
                          : s.payment_method === 'card'
                            ? 'بطاقة'
                            : s.payment_method === 'split'
                              ? 'مختلط'
                              : 'آجل'}
                      </span>
                    </div>
                    {custName && (
                      <p className="text-[0.7rem] font-semibold text-slate-600 mt-1">
                        العميل: {custName}
                      </p>
                    )}
                  </button>
                );
              })
            )}
          </div>

          <PaginationBar
            compact
            page={paginatedSales.page}
            totalPages={paginatedSales.totalPages}
            totalItems={paginatedSales.totalItems}
            pageSize={paginatedSales.pageSize}
            onPageChange={paginatedSales.setPage}
          />
        </div>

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
              <div className="pb-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-extrabold text-base text-slate-800">
                    فاتورة {formatInvoiceRef(activeSale)}
                  </h3>
                  <p className="text-xs text-slate-500">
                    التاريخ: {new Date(activeSale.client_created_at).toLocaleString('ar-EG')}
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

              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full min-w-160 text-xs md:text-sm text-right">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="p-3">الصنف</th>
                      <th className="p-3 text-center">المتاح</th>
                      <th className="p-3 text-center">كمية الإرجاع</th>
                      <th className="p-3 text-center">حالة المرتجع</th>
                      <th className="p-3">القيمة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeSaleLines.map((line) => (
                      <tr key={line.id}>
                        <td className="p-3 font-bold text-slate-800">{line.product_name}</td>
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
                            <span className="w-7 text-center font-extrabold text-sm">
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
                        <td className="p-3 text-center">
                          <select
                            value={line.condition}
                            onChange={(e) =>
                              setReturnConditions((prev) => ({
                                ...prev,
                                [line.product_id]: e.target.value as 'resellable' | 'damaged',
                              }))
                            }
                            className={`p-1.5 rounded-lg border text-[0.7rem] font-bold ${
                              line.condition === 'damaged'
                                ? 'border-rose-300 bg-rose-50 text-rose-700'
                                : 'border-emerald-300 bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            <option value="resellable">سليم (يعود للمخزن)</option>
                            <option value="damaged">تالف (هالك لا يُباع)</option>
                          </select>
                        </td>
                        <td className="p-3 font-bold text-rose-600">
                          {formatMoney(
                            Math.round(line.price_piasters * discountRatio) * line.selectedQty,
                            settings.currencyCode,
                          )}{' '}
                          {settings.currencyLabel}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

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
                  مرتجع فقط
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
                    {replacementSuggestions.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => addReplacementItem(p)}
                        className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-indigo-100 border border-indigo-200 text-xs font-semibold text-slate-800"
                      >
                        + {p.name} ({formatMoney(p.price_piasters, settings.currencyCode)})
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
                              {formatMoney(product.price_piasters * qty, settings.currencyCode)}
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

              <div className="p-4 rounded-xl bg-slate-900 text-white flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs text-slate-400">إجمالي المرتجع</p>
                  <p className="text-lg font-extrabold text-rose-400">
                    {formatMoney(returnTotalPiasters, settings.currencyCode)}{' '}
                    {settings.currencyLabel}
                  </p>
                </div>

                {operationMode === 'exchange' && (
                  <>
                    <div>
                      <p className="text-xs text-slate-400">إجمالي البديل</p>
                      <p className="text-lg font-extrabold text-indigo-300">
                        {formatMoney(exchangeTotalPiasters, settings.currencyCode)}{' '}
                        {settings.currencyLabel}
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
                        {formatMoney(Math.abs(netDifferencePiasters), settings.currencyCode)}{' '}
                        {settings.currencyLabel}
                      </p>
                    </div>
                  </>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={returnTotalPiasters <= 0 || (shiftRequired && !openShift)}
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
                  disabled={returnTotalPiasters <= 0 || (shiftRequired && !openShift)}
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

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden print:hidden">
        <div className="p-4 border-b border-slate-100 font-bold text-sm text-slate-800">
          سجل حركات المرتجعات والاستبدال ({paginatedReturns.totalItems})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-160 text-xs md:text-sm text-right">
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
              {paginatedReturns.items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-slate-400">
                    لا توجد مرتجعات مسجلة حتى الآن
                  </td>
                </tr>
              ) : (
                paginatedReturns.items.map((ret) => (
                  <tr key={ret.id} style={{ contentVisibility: 'auto' }}>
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
                      {ret.items
                        .map(
                          (i) =>
                            `${i.product_name} (${i.qty}${i.condition === 'damaged' ? ' - تالف' : ''})`,
                        )
                        .join('، ')}
                    </td>
                    <td className="p-3 font-bold text-rose-600">
                      {formatMoney(ret.return_total_piasters, settings.currencyCode)}{' '}
                      {settings.currencyLabel}
                    </td>
                    <td className="p-3 text-slate-500">{ret.note}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <PaginationBar
          page={paginatedReturns.page}
          totalPages={paginatedReturns.totalPages}
          totalItems={paginatedReturns.totalItems}
          pageSize={paginatedReturns.pageSize}
          onPageChange={paginatedReturns.setPage}
          onPageSizeChange={paginatedReturns.setPageSize}
        />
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
