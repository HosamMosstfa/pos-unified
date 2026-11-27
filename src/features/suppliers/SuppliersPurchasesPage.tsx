import { useState, useMemo, useDeferredValue, type FormEvent } from 'react';
import Dexie from 'dexie';
import { useLiveQuery } from 'dexie-react-hooks';
import { getSingleProductStock } from '../../infrastructure/db/aggregators';
import { calculateWeightedAverageCost } from '../../core/taxAndQr';
import {
  Truck,
  FilePlus2,
  UserPlus,
  Search,
  Plus,
  Minus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Wallet,
  Banknote,
  Building2,
  Phone,
  Receipt,
  PackageCheck,
  X,
} from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import { usePaginatedDexie } from '../../shared/hooks/usePaginatedQuery';
import { PaginationBar } from '../../shared/components/PaginationBar';
import { useAuth } from '../auth/auth-context';
import { useSettings } from '../settings/settings-context';
import type {
  Supplier,
  PurchaseInvoice,
  PurchaseInvoiceItem,
  SupplierLedgerEntry,
  StockMovement,
  ShiftExpense,
  Product,
} from '../../core/types';
import { formatMoney, toPiasters } from '../../core/money';

interface SuppliersPurchasesPageProps {
  offlineSimulated: boolean;
}

type SubView = 'suppliers' | 'new-invoice';

interface DraftPurchaseLine {
  product: Product;
  qty: number;
  unitCostInput: string;
}

export function SuppliersPurchasesPage({ offlineSimulated }: SuppliersPurchasesPageProps) {
  const { storeId } = useAuth();
  const { settings, playBeep } = useSettings();

  const [subView, setSubView] = useState<SubView>('suppliers');

  const [supplierSearch, setSupplierSearch] = useState('');
  const [selectedSupplierId, setSelectedSupplierId] = useState<string>('');
  const [addSupplierModalOpen, setAddSupplierModalOpen] = useState(false);

  const [newSupplierName, setNewSupplierName] = useState('');
  const [newSupplierCompany, setNewSupplierCompany] = useState('');
  const [newSupplierPhone, setNewSupplierPhone] = useState('');
  const [newSupplierNotes, setNewSupplierNotes] = useState('');

  const [paymentAmountInput, setPaymentAmountInput] = useState('');
  const [paymentSource, setPaymentSource] = useState<'drawer' | 'external'>('drawer');
  const [paymentNote, setPaymentNote] = useState('');

  const [invoiceSupplierId, setInvoiceSupplierId] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const deferredProductSearch = useDeferredValue(productSearch.trim().toLowerCase());
  const [draftLines, setDraftLines] = useState<DraftPurchaseLine[]>([]);
  const [invoicePaymentMode, setInvoicePaymentMode] = useState<'credit' | 'cash'>('credit');
  const [upfrontPaidInput, setUpfrontPaidInput] = useState('');
  const [deductFromDrawer, setDeductFromDrawer] = useState(true);
  const [updateCostPrices, setUpdateCostPrices] = useState(true);
  const [invoiceNote, setInvoiceNote] = useState('');

  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );

  // 1. Pagination مفهرس لقائمة الموردين
  const paginatedSuppliers = usePaginatedDexie<Supplier>({
    pageSize: 12,
    searchQuery: supplierSearch,
    deps: [storeId],
    countTotal: () => db.suppliers.where('store_id').equals(storeId).count(),
    queryPage: (offset, limit) =>
      db.suppliers
        .where('[store_id+name]')
        .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
        .offset(offset)
        .limit(limit)
        .toArray(),
    searchItems: (q) => {
      const lower = q.toLowerCase();
      return db.suppliers
        .where('store_id')
        .equals(storeId)
        .filter(
          (s) =>
            s.name.toLowerCase().includes(lower) ||
            (s.company_name ?? '').toLowerCase().includes(lower) ||
            s.phone.includes(lower),
        )
        .toArray();
    },
  });

  // 2. حساب أرصدة الموردين باستخدام مؤشر (Cursor) خفيف بدون تحميل كائنات كاملة في الذاكرة
  const summaryStats = useLiveQuery(
    async () => {
      const balances: Record<string, number> = {};
      await db.supplier_ledger
        .where('store_id')
        .equals(storeId)
        .each((entry) => {
          const delta = entry.type === 'debit' ? entry.amount_piasters : -entry.amount_piasters;
          balances[entry.supplier_id] = (balances[entry.supplier_id] ?? 0) + delta;
        });

      let totalPurchases = 0;
      await db.purchase_invoices
        .where('store_id')
        .equals(storeId)
        .each((inv) => {
          totalPurchases += inv.total_piasters;
        });

      const totalPayables = Object.values(balances).reduce((s, v) => s + Math.max(0, v), 0);
      return { balances, totalPurchases, totalPayables };
    },
    [storeId],
    { balances: {} as Record<string, number>, totalPurchases: 0, totalPayables: 0 },
  );

  const effectiveSelectedSupplierId = useMemo(() => {
    if (selectedSupplierId) return selectedSupplierId;
    return paginatedSuppliers.items[0]?.id ?? '';
  }, [selectedSupplierId, paginatedSuppliers.items]);

  const activeSupplier = useLiveQuery(
    () => (effectiveSelectedSupplierId ? db.suppliers.get(effectiveSelectedSupplierId) : undefined),
    [effectiveSelectedSupplierId],
  );

  const activeSupplierBalance = activeSupplier
    ? (summaryStats.balances[activeSupplier.id] ?? 0)
    : 0;

  // 3. Pagination مفهرس لكشف حساب المورد المختار فقط
  const paginatedSupplierLedger = usePaginatedDexie<SupplierLedgerEntry>({
    pageSize: 15,
    deps: [storeId, effectiveSelectedSupplierId],
    countTotal: () =>
      effectiveSelectedSupplierId
        ? db.supplier_ledger
            .where('[store_id+supplier_id+created_at]')
            .between(
              [storeId, effectiveSelectedSupplierId, Dexie.minKey],
              [storeId, effectiveSelectedSupplierId, Dexie.maxKey],
            )
            .count()
        : Promise.resolve(0),
    queryPage: (offset, limit) =>
      effectiveSelectedSupplierId
        ? db.supplier_ledger
            .where('[store_id+supplier_id+created_at]')
            .between(
              [storeId, effectiveSelectedSupplierId, Dexie.minKey],
              [storeId, effectiveSelectedSupplierId, Dexie.maxKey],
            )
            .reverse()
            .offset(offset)
            .limit(limit)
            .toArray()
        : Promise.resolve([] as SupplierLedgerEntry[]),
  });

  // جلب 15 صنف فقط عند البحث في شاشة فاتورة المشتريات
  const purchaseProductSuggestions = useLiveQuery(
    async () => {
      if (subView !== 'new-invoice') return [] as Product[];
      if (!deferredProductSearch) {
        return db.products
          .where('store_id')
          .equals(storeId)
          .filter((p) => p.is_active !== false)
          .limit(15)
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
        .limit(15)
        .toArray();
    },
    [storeId, subView, deferredProductSearch],
    [],
  );

  const allSuppliersList = useLiveQuery(
    () =>
      subView === 'new-invoice'
        ? db.suppliers
            .where('[store_id+name]')
            .between([storeId, ''], [storeId, '\uffff'])
            .toArray()
        : Promise.resolve([] as Supplier[]),
    [storeId, subView],
    [],
  );

  const openShift = useLiveQuery(
    () => db.shifts.where({ store_id: storeId, status: 'open' }).first(),
    [storeId],
  );

  const handleCreateSupplier = async (e: FormEvent) => {
    e.preventDefault();
    const name = newSupplierName.trim();
    if (!name) return;

    const newSupplier: Supplier = {
      id: crypto.randomUUID(),
      store_id: storeId,
      name,
      company_name: newSupplierCompany.trim() || undefined,
      phone: newSupplierPhone.trim(),
      notes: newSupplierNotes.trim() || undefined,
      created_at: new Date().toISOString(),
    };

    await db.suppliers.put(newSupplier);
    await enqueueOutbox(
      'suppliers',
      newSupplier.id,
      newSupplier as unknown as Record<string, unknown>,
    );
    void flushOutbox(offlineSimulated);

    setSelectedSupplierId(newSupplier.id);
    setInvoiceSupplierId(newSupplier.id);
    setNewSupplierName('');
    setNewSupplierCompany('');
    setNewSupplierPhone('');
    setNewSupplierNotes('');
    setAddSupplierModalOpen(false);
    setFeedback({ type: 'success', text: `تم إضافة المورد (${newSupplier.name}) بنجاح` });
  };

  const handleRecordSupplierPayment = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeSupplier) return;

    const amountPiasters = toPiasters(paymentAmountInput);
    if (amountPiasters <= 0) {
      setFeedback({ type: 'error', text: 'أدخل مبلغ سداد صحيح أكبر من صفر' });
      return;
    }

    if (paymentSource === 'drawer' && !openShift) {
      setFeedback({
        type: 'error',
        text: 'لا توجد وردية مفتوحة للخصم من الدرج — افتح وردية أو اختر السداد من الخزينة الخارجية',
      });
      return;
    }

    const now = new Date().toISOString();
    const noteText =
      paymentNote.trim() ||
      `سداد دفعة للمورد (${activeSupplier.name}) — ${
        paymentSource === 'drawer' ? 'من درج الكاشير' : 'خزينة خارجية'
      }`;

    const ledgerEntry: SupplierLedgerEntry = {
      id: crypto.randomUUID(),
      store_id: storeId,
      supplier_id: activeSupplier.id,
      purchase_invoice_id: null,
      type: 'credit',
      amount_piasters: amountPiasters,
      payment_source: paymentSource,
      note: noteText,
      created_at: now,
    };

    await db.transaction('rw', [db.supplier_ledger, db.shift_expenses, db.outbox], async () => {
      await db.supplier_ledger.put(ledgerEntry);
      await enqueueOutbox(
        'supplier_ledger',
        ledgerEntry.id,
        ledgerEntry as unknown as Record<string, unknown>,
      );

      if (paymentSource === 'drawer' && openShift) {
        const expense: ShiftExpense = {
          id: crypto.randomUUID(),
          store_id: storeId,
          shift_id: openShift.id,
          amount_piasters: amountPiasters,
          category: 'توريد سريع',
          note: `سداد مورد: ${activeSupplier.name}`,
          created_at: now,
        };
        await db.shift_expenses.put(expense);
        await enqueueOutbox(
          'shift_expenses',
          expense.id,
          expense as unknown as Record<string, unknown>,
        );
      }
    });

    void flushOutbox(offlineSimulated);
    setPaymentAmountInput('');
    setPaymentNote('');
    setFeedback({
      type: 'success',
      text: `تم تسجيل سداد ${formatMoney(amountPiasters)} ${settings.currencyLabel} للمورد (${activeSupplier.name})`,
    });
  };

  const addProductToPurchase = (product: Product) => {
    playBeep();
    setDraftLines((prev) => {
      const existing = prev.find((l) => l.product.id === product.id);
      if (existing) {
        return prev.map((l) => (l.product.id === product.id ? { ...l, qty: l.qty + 1 } : l));
      }
      return [
        ...prev,
        {
          product,
          qty: 1,
          unitCostInput: (product.cost_piasters / 100).toFixed(2),
        },
      ];
    });
  };

  const updateDraftLineQty = (productId: string, delta: number) => {
    setDraftLines((prev) =>
      prev
        .map((l) => (l.product.id === productId ? { ...l, qty: l.qty + delta } : l))
        .filter((l) => l.qty > 0),
    );
  };

  const updateDraftLineCost = (productId: string, newCostStr: string) => {
    setDraftLines((prev) =>
      prev.map((l) => (l.product.id === productId ? { ...l, unitCostInput: newCostStr } : l)),
    );
  };

  const draftInvoiceTotalPiasters = useMemo(
    () =>
      draftLines.reduce((sum, line) => {
        const unitCost = Math.max(0, toPiasters(line.unitCostInput || 0));
        return sum + unitCost * line.qty;
      }, 0),
    [draftLines],
  );

  const effectiveUpfrontPaidPiasters = useMemo(() => {
    if (invoicePaymentMode === 'cash') return draftInvoiceTotalPiasters;
    if (!upfrontPaidInput) return 0;
    return Math.min(draftInvoiceTotalPiasters, Math.max(0, toPiasters(upfrontPaidInput)));
  }, [invoicePaymentMode, upfrontPaidInput, draftInvoiceTotalPiasters]);

  const handleSavePurchaseInvoice = async (e: FormEvent) => {
    e.preventDefault();
    const targetSupplierId = invoiceSupplierId || effectiveSelectedSupplierId;
    const supplier = targetSupplierId ? await db.suppliers.get(targetSupplierId) : undefined;

    if (!supplier) {
      setFeedback({ type: 'error', text: 'اختر المورد أولاً قبل حفظ فاتورة المشتريات' });
      return;
    }

    if (draftLines.length === 0) {
      setFeedback({ type: 'error', text: 'أضف صنفاً واحداً على الأقل إلى فاتورة المشتريات' });
      return;
    }

    if (effectiveUpfrontPaidPiasters > 0 && deductFromDrawer && !openShift) {
      setFeedback({
        type: 'error',
        text: 'لا توجد وردية مفتوحة لخصم المدفوع من الدرج — ألغِ خيار الخصم من الدرج أو افتح وردية',
      });
      return;
    }

    const now = new Date().toISOString();
    const invoiceId = crypto.randomUUID();
    const cleanInvoiceNo = invoiceNumber.trim() || `PUR-${invoiceId.slice(0, 6).toUpperCase()}`;

    const invoiceItems: PurchaseInvoiceItem[] = draftLines.map((line) => ({
      product_id: line.product.id,
      product_name: line.product.name,
      qty: line.qty,
      unit_cost_piasters: Math.max(0, toPiasters(line.unitCostInput || 0)),
    }));

    const purchaseRecord: PurchaseInvoice = {
      id: invoiceId,
      store_id: storeId,
      supplier_id: supplier.id,
      invoice_number: cleanInvoiceNo,
      payment_method: invoicePaymentMode,
      total_piasters: draftInvoiceTotalPiasters,
      paid_piasters: effectiveUpfrontPaidPiasters,
      items: invoiceItems,
      note: invoiceNote.trim() || `فاتورة مشتريات #${cleanInvoiceNo}`,
      created_at: now,
    };

    const stockMovements: StockMovement[] = invoiceItems.map((item) => ({
      id: crypto.randomUUID(),
      store_id: storeId,
      product_id: item.product_id,
      type: 'purchase',
      qty_delta: item.qty,
      note: `فاتورة مشتريات #${cleanInvoiceNo} (${supplier.name})`,
      created_at: now,
    }));

    const debitLedgerEntry: SupplierLedgerEntry = {
      id: crypto.randomUUID(),
      store_id: storeId,
      supplier_id: supplier.id,
      purchase_invoice_id: invoiceId,
      type: 'debit',
      amount_piasters: draftInvoiceTotalPiasters,
      note: `فاتورة مشتريات #${cleanInvoiceNo}`,
      created_at: now,
    };

    const creditLedgerEntry: SupplierLedgerEntry | null =
      effectiveUpfrontPaidPiasters > 0
        ? {
            id: crypto.randomUUID(),
            store_id: storeId,
            supplier_id: supplier.id,
            purchase_invoice_id: invoiceId,
            type: 'credit',
            amount_piasters: effectiveUpfrontPaidPiasters,
            payment_source: deductFromDrawer ? 'drawer' : 'external',
            note: `سداد على فاتورة مشتريات #${cleanInvoiceNo}`,
            created_at: now,
          }
        : null;

    await db.transaction(
      'rw',
      [
        db.purchase_invoices,
        db.supplier_ledger,
        db.stock_movements,
        db.products,
        db.shift_expenses,
        db.outbox,
      ],
      async () => {
        await db.purchase_invoices.put(purchaseRecord);
        await enqueueOutbox(
          'purchase_invoices',
          purchaseRecord.id,
          purchaseRecord as unknown as Record<string, unknown>,
        );

        await db.stock_movements.bulkPut(stockMovements);
        for (const mv of stockMovements) {
          await enqueueOutbox('stock_movements', mv.id, mv as unknown as Record<string, unknown>);
        }

        await db.supplier_ledger.put(debitLedgerEntry);
        await enqueueOutbox(
          'supplier_ledger',
          debitLedgerEntry.id,
          debitLedgerEntry as unknown as Record<string, unknown>,
        );

        if (creditLedgerEntry) {
          await db.supplier_ledger.put(creditLedgerEntry);
          await enqueueOutbox(
            'supplier_ledger',
            creditLedgerEntry.id,
            creditLedgerEntry as unknown as Record<string, unknown>,
          );

          if (deductFromDrawer && openShift) {
            const exp: ShiftExpense = {
              id: crypto.randomUUID(),
              store_id: storeId,
              shift_id: openShift.id,
              amount_piasters: effectiveUpfrontPaidPiasters,
              category: 'توريد سريع',
              note: `فاتورة مشتريات #${cleanInvoiceNo} — ${supplier.name}`,
              created_at: now,
            };
            await db.shift_expenses.put(exp);
            await enqueueOutbox(
              'shift_expenses',
              exp.id,
              exp as unknown as Record<string, unknown>,
            );
          }
        }
        if (updateCostPrices) {
          for (const line of draftLines) {
            const newCost = Math.max(0, toPiasters(line.unitCostInput || 0));
            if (newCost > 0) {
              const currentStock = await getSingleProductStock(storeId, line.product.id);
              const weightedCost = calculateWeightedAverageCost({
                currentStockQty: currentStock,
                currentCostPiasters: line.product.cost_piasters,
                purchasedQty: line.qty,
                newUnitCostPiasters: newCost,
              });

              if (weightedCost !== line.product.cost_piasters) {
                const updatedProduct: Product = {
                  ...line.product,
                  cost_piasters: weightedCost,
                  updated_at: now,
                };
                await db.products.put(updatedProduct);
                await enqueueOutbox(
                  'products',
                  updatedProduct.id,
                  updatedProduct as unknown as Record<string, unknown>,
                );
              }
            }
          }
        }
      },
    );

    void flushOutbox(offlineSimulated);

    setSelectedSupplierId(supplier.id);
    setDraftLines([]);
    setInvoiceNumber('');
    setUpfrontPaidInput('');
    setInvoiceNote('');
    setSubView('suppliers');
    setFeedback({
      type: 'success',
      text: `تم تسجيل فاتورة المشتريات (#${cleanInvoiceNo}) وتحديث المخزون وحساب المورد بنجاح`,
    });
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <p className="text-xs text-slate-500">إجمالي مستحقات الموردين (الآجل)</p>
          <p className="text-2xl font-extrabold text-rose-600 mt-1">
            {formatMoney(summaryStats.totalPayables)} {settings.currencyLabel}
          </p>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <p className="text-xs text-slate-500">إجمالي فواتير المشتريات المسجلة</p>
          <p className="text-2xl font-extrabold text-slate-800 mt-1">
            {formatMoney(summaryStats.totalPurchases)} {settings.currencyLabel}
          </p>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs text-slate-500">عدد الموردين المسجلين</p>
            <p className="text-2xl font-extrabold text-emerald-700 mt-1">
              {paginatedSuppliers.totalItems}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setAddSupplierModalOpen(true)}
            className="px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-black text-white text-xs font-bold flex items-center gap-1.5"
          >
            <UserPlus className="w-4 h-4" />
            مورد جديد
          </button>
        </div>
      </div>

      <div className="bg-white p-2 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => {
              setSubView('suppliers');
              setFeedback(null);
            }}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2 transition ${
              subView === 'suppliers'
                ? 'bg-emerald-600 text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Truck className="w-4 h-4" />
            الموردين وكشف الحساب والسداد
          </button>

          <button
            type="button"
            onClick={() => {
              if (!invoiceSupplierId && effectiveSelectedSupplierId) {
                setInvoiceSupplierId(effectiveSelectedSupplierId);
              }
              setSubView('new-invoice');
              setFeedback(null);
            }}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2 transition ${
              subView === 'new-invoice'
                ? 'bg-emerald-600 text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <FilePlus2 className="w-4 h-4" />
            تسجيل فاتورة مشتريات جديدة
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-2xl text-xs font-bold flex items-center gap-2 ${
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

      {subView === 'suppliers' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* قائمة الموردين مع Pagination */}
          <div className="lg:col-span-4 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
            <div className="p-4 border-b border-slate-100 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                  <Truck className="w-4 h-4 text-emerald-600" />
                  قائمة الموردين
                </h3>
                <button
                  type="button"
                  onClick={() => setAddSupplierModalOpen(true)}
                  className="text-xs font-bold text-emerald-700 hover:underline"
                >
                  + إضافة مورد
                </button>
              </div>
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={supplierSearch}
                  onChange={(e) => {
                    setSupplierSearch(e.target.value);
                    paginatedSuppliers.setPage(1);
                  }}
                  placeholder="بحث باسم المورد أو الشركة أو الهاتف..."
                  className="w-full pr-9 pl-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <div className="divide-y divide-slate-100 flex-1 overflow-y-auto">
              {paginatedSuppliers.items.length === 0 ? (
                <p className="p-10 text-center text-xs text-slate-400">لا يوجد موردون مطابقون</p>
              ) : (
                paginatedSuppliers.items.map((sup) => {
                  const balance = summaryStats.balances[sup.id] ?? 0;
                  const isSelected = sup.id === effectiveSelectedSupplierId;

                  return (
                    <button
                      key={sup.id}
                      type="button"
                      onClick={() => {
                        setSelectedSupplierId(sup.id);
                        paginatedSupplierLedger.setPage(1);
                        setFeedback(null);
                      }}
                      style={{ contentVisibility: 'auto' }}
                      className={`w-full text-right p-3.5 transition hover:bg-slate-50 flex items-center justify-between gap-2 ${
                        isSelected ? 'bg-emerald-50/70 border-r-4 border-emerald-600' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-xs text-slate-800 truncate">{sup.name}</p>
                        <p className="text-[0.7rem] text-slate-400 truncate">
                          {sup.company_name || sup.phone || 'مورد معتمد'}
                        </p>
                      </div>
                      <div className="text-left shrink-0">
                        <span
                          className={`text-xs font-extrabold ${
                            balance > 0 ? 'text-rose-600' : 'text-emerald-700'
                          }`}
                        >
                          {formatMoney(Math.max(0, balance))} {settings.currencyLabel}
                        </span>
                        <span className="block text-[0.65rem] text-slate-400">
                          {balance > 0 ? 'مستحق له' : 'خالص'}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            <PaginationBar
              compact
              page={paginatedSuppliers.page}
              totalPages={paginatedSuppliers.totalPages}
              totalItems={paginatedSuppliers.totalItems}
              pageSize={paginatedSuppliers.pageSize}
              onPageChange={paginatedSuppliers.setPage}
            />
          </div>

          <div className="lg:col-span-8 space-y-5">
            {!activeSupplier ? (
              <div className="bg-white p-16 rounded-2xl border border-slate-200 text-center text-slate-400">
                <Truck className="w-12 h-12 mx-auto mb-2 opacity-40" />
                <p className="text-sm font-semibold">أضف مورداً أو اختر مورداً لعرض حسابه</p>
              </div>
            ) : (
              <>
                <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <h3 className="font-extrabold text-lg text-slate-800">{activeSupplier.name}</h3>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                      {activeSupplier.company_name && (
                        <span className="flex items-center gap-1">
                          <Building2 className="w-3.5 h-3.5" />
                          {activeSupplier.company_name}
                        </span>
                      )}
                      {activeSupplier.phone && (
                        <span className="flex items-center gap-1">
                          <Phone className="w-3.5 h-3.5" />
                          {activeSupplier.phone}
                        </span>
                      )}
                    </div>
                    {activeSupplier.notes && (
                      <p className="text-xs text-slate-400">{activeSupplier.notes}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-3">
                    <div className="bg-slate-900 text-white px-4 py-3 rounded-xl text-left">
                      <span className="text-[0.7rem] text-slate-300 block">
                        الرصيد المستحق للمورد
                      </span>
                      <span
                        className={`text-xl font-extrabold ${
                          activeSupplierBalance > 0 ? 'text-rose-400' : 'text-emerald-400'
                        }`}
                      >
                        {formatMoney(Math.max(0, activeSupplierBalance))} {settings.currencyLabel}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setInvoiceSupplierId(activeSupplier.id);
                        setSubView('new-invoice');
                      }}
                      className="px-4 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5"
                    >
                      <FilePlus2 className="w-4 h-4" />
                      فاتورة مشتريات
                    </button>
                  </div>
                </div>

                <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="font-bold text-sm text-slate-800 flex items-center gap-2">
                      <Wallet className="w-4 h-4 text-emerald-600" />
                      تسجيل سداد دفعة للمورد
                    </h4>
                    {activeSupplierBalance > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setPaymentAmountInput((activeSupplierBalance / 100).toFixed(2))
                        }
                        className="text-xs font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-3 py-1 rounded-lg"
                      >
                        سداد كامل المستحق ({formatMoney(activeSupplierBalance)})
                      </button>
                    )}
                  </div>

                  <form
                    onSubmit={handleRecordSupplierPayment}
                    className="grid grid-cols-1 sm:grid-cols-12 gap-2.5"
                  >
                    <input
                      type="number"
                      step="0.01"
                      required
                      placeholder={`المبلغ المدفوع (${settings.currencyLabel})`}
                      value={paymentAmountInput}
                      onChange={(e) => setPaymentAmountInput(e.target.value)}
                      className="sm:col-span-3 p-2.5 rounded-xl border border-slate-300 text-xs"
                    />

                    <select
                      value={paymentSource}
                      onChange={(e) => setPaymentSource(e.target.value as 'drawer' | 'external')}
                      className="sm:col-span-4 p-2.5 rounded-xl border border-slate-300 text-xs bg-white"
                    >
                      <option value="drawer">خصم من درج الوردية المفتوحة</option>
                      <option value="external">من الخزينة الخارجية / تحويل بنكي</option>
                    </select>

                    <input
                      type="text"
                      placeholder="ملاحظة أو رقم إيصال السداد..."
                      value={paymentNote}
                      onChange={(e) => setPaymentNote(e.target.value)}
                      className="sm:col-span-3 p-2.5 rounded-xl border border-slate-300 text-xs"
                    />

                    <button
                      type="submit"
                      className="sm:col-span-2 py-2.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl flex items-center justify-center gap-1"
                    >
                      <Banknote className="w-4 h-4" />
                      سداد
                    </button>
                  </form>
                </div>

                {/* كشف حساب المورد مع Pagination */}
                <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                  <div className="p-4 border-b border-slate-100 flex items-center justify-between">
                    <span className="font-bold text-sm text-slate-800 flex items-center gap-2">
                      <Receipt className="w-4 h-4 text-slate-600" />
                      كشف حساب المورد ({paginatedSupplierLedger.totalItems} حركة)
                    </span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full min-w-160 text-xs md:text-sm text-right">
                      <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="p-3">التاريخ</th>
                          <th className="p-3">نوع الحركة</th>
                          <th className="p-3">البيان</th>
                          <th className="p-3">المبلغ</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {paginatedSupplierLedger.items.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="p-8 text-center text-slate-400">
                              لا توجد حركات مسجلة لهذا المورد حتى الآن
                            </td>
                          </tr>
                        ) : (
                          paginatedSupplierLedger.items.map((entry) => (
                            <tr key={entry.id} style={{ contentVisibility: 'auto' }}>
                              <td className="p-3 text-slate-500">
                                {new Date(entry.created_at).toLocaleString('ar-EG')}
                              </td>
                              <td className="p-3">
                                <span
                                  className={`px-2 py-0.5 rounded-full font-bold ${
                                    entry.type === 'debit'
                                      ? 'bg-amber-50 text-amber-700'
                                      : 'bg-emerald-50 text-emerald-700'
                                  }`}
                                >
                                  {entry.type === 'debit' ? 'فاتورة مشتريات' : 'سداد دفعة'}
                                </span>
                              </td>
                              <td className="p-3 text-slate-700">{entry.note}</td>
                              <td
                                className={`p-3 font-extrabold ${
                                  entry.type === 'debit' ? 'text-rose-600' : 'text-emerald-700'
                                }`}
                              >
                                {entry.type === 'debit' ? '+' : '-'}
                                {formatMoney(entry.amount_piasters)} {settings.currencyLabel}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  <PaginationBar
                    page={paginatedSupplierLedger.page}
                    totalPages={paginatedSupplierLedger.totalPages}
                    totalItems={paginatedSupplierLedger.totalItems}
                    pageSize={paginatedSupplierLedger.pageSize}
                    onPageChange={paginatedSupplierLedger.setPage}
                    onPageSizeChange={paginatedSupplierLedger.setPageSize}
                  />
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {subView === 'new-invoice' && (
        <form
          onSubmit={handleSavePurchaseInvoice}
          className="grid grid-cols-1 lg:grid-cols-12 gap-5"
        >
          <div className="lg:col-span-5 bg-white p-4 rounded-2xl border border-slate-200 shadow-sm space-y-3">
            <h3 className="font-bold text-sm text-slate-800">اختر الأصناف الواردة في الفاتورة</h3>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                placeholder="ابحث بالاسم أو الباركود لإضافته للفاتورة..."
                className="w-full pr-9 pl-3 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none"
              />
            </div>

            <div className="divide-y divide-slate-100 max-h-115 overflow-y-auto">
              {purchaseProductSuggestions.map((product) => (
                <button
                  key={product.id}
                  type="button"
                  onClick={() => addProductToPurchase(product)}
                  className="w-full text-right p-3 hover:bg-emerald-50/70 transition flex items-center justify-between gap-2"
                >
                  <div>
                    <p className="font-bold text-xs text-slate-800">{product.name}</p>
                    <p className="text-[0.7rem] text-slate-400">باركود: {product.barcode}</p>
                  </div>
                  <span className="text-xs font-bold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-lg">
                    تكلفة: {formatMoney(product.cost_piasters)} {settings.currencyLabel}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="lg:col-span-7 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">المورد *</label>
                <div className="flex gap-1.5">
                  <select
                    required
                    value={invoiceSupplierId || effectiveSelectedSupplierId}
                    onChange={(e) => setInvoiceSupplierId(e.target.value)}
                    className="flex-1 p-2.5 rounded-xl border border-slate-300 text-xs bg-white"
                  >
                    <option value="">-- اختر المورد --</option>
                    {allSuppliersList.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => setAddSupplierModalOpen(true)}
                    className="px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold"
                    title="إضافة مورد جديد"
                  >
                    +
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">
                  رقم فاتورة المورد (اختياري)
                </label>
                <input
                  type="text"
                  placeholder="مثال: INV-1045"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-slate-300 text-xs"
                />
              </div>
            </div>

            <div className="border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full min-w-160 text-xs md:text-sm text-right">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="p-2.5">الصنف</th>
                    <th className="p-2.5 text-center">الكمية</th>
                    <th className="p-2.5">سعر الشراء للوحدة</th>
                    <th className="p-2.5">الإجمالي</th>
                    <th className="p-2.5"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {draftLines.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-8 text-center text-slate-400">
                        اختر الأصناف من القائمة اليمنى لإضافتها للفاتورة
                      </td>
                    </tr>
                  ) : (
                    draftLines.map((line) => {
                      const unitCostPiasters = Math.max(0, toPiasters(line.unitCostInput || 0));
                      return (
                        <tr key={line.product.id}>
                          <td className="p-2.5 font-bold text-slate-800">{line.product.name}</td>
                          <td className="p-2.5">
                            <div className="flex items-center justify-center gap-1">
                              <button
                                type="button"
                                onClick={() => updateDraftLineQty(line.product.id, -1)}
                                className="w-6 h-6 rounded bg-slate-100 flex items-center justify-center"
                              >
                                <Minus className="w-3 h-3" />
                              </button>
                              <span className="w-7 text-center font-bold">{line.qty}</span>
                              <button
                                type="button"
                                onClick={() => updateDraftLineQty(line.product.id, 1)}
                                className="w-6 h-6 rounded bg-emerald-600 text-white flex items-center justify-center"
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                            </div>
                          </td>
                          <td className="p-2.5">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={line.unitCostInput}
                              onChange={(e) => updateDraftLineCost(line.product.id, e.target.value)}
                              className="w-24 p-1.5 rounded-lg border border-slate-300 text-xs font-bold"
                            />
                          </td>
                          <td className="p-2.5 font-bold text-slate-800">
                            {formatMoney(unitCostPiasters * line.qty)}
                          </td>
                          <td className="p-2.5">
                            <button
                              type="button"
                              onClick={() => updateDraftLineQty(line.product.id, -line.qty)}
                              className="text-rose-500 hover:text-rose-700"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setInvoicePaymentMode('credit')}
                className={`py-2.5 px-3 rounded-xl border text-xs font-bold transition ${
                  invoicePaymentMode === 'credit'
                    ? 'bg-amber-600 text-white border-amber-600'
                    : 'bg-white text-slate-700 border-slate-300'
                }`}
              >
                فاتورة آجلة / سداد جزئي
              </button>
              <button
                type="button"
                onClick={() => setInvoicePaymentMode('cash')}
                className={`py-2.5 px-3 rounded-xl border text-xs font-bold transition ${
                  invoicePaymentMode === 'cash'
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white text-slate-700 border-slate-300'
                }`}
              >
                مدفوعة نقداً بالكامل
              </button>
            </div>

            {invoicePaymentMode === 'credit' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-xl bg-amber-50/70 border border-amber-200 text-xs">
                <div>
                  <label className="block font-bold text-amber-900 mb-1">
                    الدفعة المقدمة المسددة الآن ({settings.currencyLabel})
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="0.00"
                    value={upfrontPaidInput}
                    onChange={(e) => setUpfrontPaidInput(e.target.value)}
                    className="w-full p-2 rounded-lg border border-amber-300 bg-white"
                  />
                </div>
                <div className="flex flex-col justify-center">
                  <span className="text-amber-800">المتبقي الآجل على حساب المورد:</span>
                  <strong className="text-base text-rose-700">
                    {formatMoney(
                      Math.max(0, draftInvoiceTotalPiasters - effectiveUpfrontPaidPiasters),
                    )}{' '}
                    {settings.currencyLabel}
                  </strong>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={updateCostPrices}
                  onChange={(e) => setUpdateCostPrices(e.target.checked)}
                  className="rounded text-emerald-600"
                />
                <span>تحديث سعر تكلفة الأصناف تلقائياً</span>
              </label>

              {effectiveUpfrontPaidPiasters > 0 && (
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={deductFromDrawer}
                    onChange={(e) => setDeductFromDrawer(e.target.checked)}
                    className="rounded text-emerald-600"
                  />
                  <span>خصم المبلغ المدفوع من درج الوردية المفتوحة</span>
                </label>
              )}
            </div>

            <input
              type="text"
              placeholder="ملاحظات على الفاتورة (اختياري)"
              value={invoiceNote}
              onChange={(e) => setInvoiceNote(e.target.value)}
              className="w-full p-2.5 rounded-xl border border-slate-300 text-xs"
            />

            <div className="bg-slate-900 text-white p-4 rounded-xl flex items-center justify-between">
              <span className="text-sm text-slate-300">إجمالي فاتورة المشتريات</span>
              <span className="text-2xl font-extrabold text-emerald-400">
                {formatMoney(draftInvoiceTotalPiasters)}{' '}
                <span className="text-sm font-normal">{settings.currencyLabel}</span>
              </span>
            </div>

            <button
              type="submit"
              disabled={draftLines.length === 0}
              className="w-full py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-bold text-sm flex items-center justify-center gap-2"
            >
              <PackageCheck className="w-5 h-5" />
              اعتماد الفاتورة وإضافة الكميات للمخزن
            </button>
          </div>
        </form>
      )}

      {addSupplierModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 max-h-[92dvh] overflow-y-auto custom-scrollbar shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-extrabold text-slate-800 flex items-center gap-2">
                <UserPlus className="w-5 h-5 text-emerald-600" />
                إضافة مورد جديد
              </h3>
              <button
                type="button"
                onClick={() => setAddSupplierModalOpen(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateSupplier} className="space-y-3">
              <input
                type="text"
                required
                placeholder="اسم المورد أو المندوب *"
                value={newSupplierName}
                onChange={(e) => setNewSupplierName(e.target.value)}
                className="w-full p-3 rounded-xl border border-slate-300 text-sm"
              />
              <input
                type="text"
                placeholder="اسم الشركة أو المؤسسة (اختياري)"
                value={newSupplierCompany}
                onChange={(e) => setNewSupplierCompany(e.target.value)}
                className="w-full p-3 rounded-xl border border-slate-300 text-sm"
              />
              <input
                type="tel"
                placeholder="رقم الهاتف"
                value={newSupplierPhone}
                onChange={(e) => setNewSupplierPhone(e.target.value)}
                className="w-full p-3 rounded-xl border border-slate-300 text-sm"
              />
              <input
                type="text"
                placeholder="ملاحظات (مواعيد التوريد / شروط السداد)"
                value={newSupplierNotes}
                onChange={(e) => setNewSupplierNotes(e.target.value)}
                className="w-full p-3 rounded-xl border border-slate-300 text-sm"
              />
              <button
                type="submit"
                className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm"
              >
                حفظ بيانات المورد
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
