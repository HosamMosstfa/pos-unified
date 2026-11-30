import { useState, useMemo, type FormEvent } from 'react';
import Dexie from 'dexie';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  BarChart3,
  Clock,
  Lock,
  Unlock,
  RotateCcw,
  Receipt,
  Wallet,
  Calculator,
  EyeOff,
  TrendingUp,
  Printer,
  Warehouse,
  Download,
} from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { getStockMapForProductIds } from '../../infrastructure/db/aggregators';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import { recordAuditLog } from '../../core/security';
import { calculateInventoryValuation, exportInventoryCsv } from '../../core/inventoryTools';
import { usePaginatedDexie } from '../../shared/hooks/usePaginatedQuery';
import { PaginationBar } from '../../shared/components/PaginationBar';
import { useAuth } from '../auth/auth-context';
import { useSettings } from '../settings/settings-context';
import type { Product, Sale, Shift, ShiftExpense } from '../../core/types';
import { formatMoney, getCurrencyStep, toPiasters } from '../../core/money';
import { formatInvoiceRef } from '../../core/invoicing';

interface ShiftsReportsPageProps {
  onOpenReturnForSale: (saleId: string) => void;
}

const EGP_DENOMINATIONS = [200, 100, 50, 20, 10, 5, 1] as const;
const SAR_DENOMINATIONS = [500, 200, 100, 50, 10, 5, 1] as const;

const VARIANCE_NOTE_THRESHOLD_PIASTERS = 500;

interface ShiftSummary {
  salesCount: number;
  grossSales: number;
  discounts: number;
  vat: number;
  cashSales: number;
  cardSales: number;
  creditSales: number;
  cogs: number;
  returnsCount: number;
  cashRefunds: number;
  expenses: number;
}

const EMPTY_SUMMARY: ShiftSummary = {
  salesCount: 0,
  grossSales: 0,
  discounts: 0,
  vat: 0,
  cashSales: 0,
  cardSales: 0,
  creditSales: 0,
  cogs: 0,
  returnsCount: 0,
  cashRefunds: 0,
  expenses: 0,
};

async function computeShiftSummary(storeId: string, shiftId: string): Promise<ShiftSummary> {
  const out: ShiftSummary = { ...EMPTY_SUMMARY };
  const shiftSales = await db.sales.where('shift_id').equals(shiftId).toArray();
  const saleIds = shiftSales.map((s) => s.id);

  out.salesCount = shiftSales.length;
  for (const sale of shiftSales) {
    out.grossSales += sale.total_piasters;
    out.discounts += sale.discount_piasters;
    out.vat += sale.vat_piasters ?? 0;
  }

  if (saleIds.length > 0) {
    await db.payments
      .where('sale_id')
      .anyOf(saleIds)
      .each((p) => {
        if (p.method === 'cash') out.cashSales += p.amount_piasters;
        else if (p.method === 'card') out.cardSales += p.amount_piasters;
        else out.creditSales += p.amount_piasters;
      });
    await db.sale_items
      .where('sale_id')
      .anyOf(saleIds)
      .each((item) => {
        out.cogs += Math.round((item.cost_piasters ?? 0) * item.qty);
      });
  }

  await db.sale_returns
    .where('shift_id')
    .equals(shiftId)
    .each((r) => {
      out.returnsCount += 1;
      if (r.refund_method === 'cash') out.cashRefunds += r.return_total_piasters;
      else if (r.refund_method === 'exchange' && r.net_difference_piasters < 0) {
        out.cashRefunds += Math.abs(r.net_difference_piasters);
      }
    });

  await db.shift_expenses
    .where('[store_id+shift_id]')
    .equals([storeId, shiftId])
    .each((ex) => {
      out.expenses += ex.amount_piasters;
    });

  return out;
}

interface ZReportData {
  shift: Shift;
  summary: ShiftSummary;
  printedAt: string;
}

export function ShiftsReportsPage({ onOpenReturnForSale }: ShiftsReportsPageProps) {
  const { storeId, role, userName, permissions } = useAuth();
  const { settings } = useSettings();

  const moneyStep = getCurrencyStep(settings.currencyCode);
  const denominations = settings.currencyCode === 'SAR' ? SAR_DENOMINATIONS : EGP_DENOMINATIONS;

  const [cashierName, setCashierName] = useState('');
  const [openingCashInput, setOpeningCashInput] = useState('0');
  const [actualCashInput, setActualCashInput] = useState('');
  const [closingNotes, setClosingNotes] = useState('');
  const [showDenomCounter, setShowDenomCounter] = useState(false);
  const [denomCounts, setDenomCounts] = useState<Record<number, number>>({});
  const [zReport, setZReport] = useState<ZReportData | null>(null);
  const [closeError, setCloseError] = useState<string | null>(null);

  const [expenseAmountInput, setExpenseAmountInput] = useState('');
  const [expenseCategory, setExpenseCategory] = useState('مصروفات تشغيل');
  const [expenseNote, setExpenseNote] = useState('');

  const [{ todayIso, soonCutoffIso }] = useState(() => {
    const now = Date.now();
    return {
      todayIso: new Date(now).toISOString().slice(0, 10),
      soonCutoffIso: new Date(now + 30 * 86_400_000).toISOString().slice(0, 10),
    };
  });

  const openShift = useLiveQuery(
    () => db.shifts.where({ store_id: storeId, status: 'open' }).first(),
    [storeId],
  );

  const openShiftStats = useLiveQuery(
    async () => (openShift ? computeShiftSummary(storeId, openShift.id) : { ...EMPTY_SUMMARY }),
    [storeId, openShift?.id],
    EMPTY_SUMMARY,
  );

  const inventoryReport = useLiveQuery(
    async () => {
      if (!permissions.canViewFullReports) return null;
      const products = await db.products.where('store_id').equals(storeId).toArray();
      const stockMap = await getStockMapForProductIds(
        storeId,
        products.map((p) => p.id),
      );
      const summary = calculateInventoryValuation(products, stockMap, todayIso, soonCutoffIso);
      return { products, stockMap, summary };
    },
    [storeId, permissions.canViewFullReports, todayIso, soonCutoffIso],
    null as {
      products: Product[];
      stockMap: Record<string, number>;
      summary: ReturnType<typeof calculateInventoryValuation>;
    } | null,
  );

  const paginatedSales = usePaginatedDexie<Sale>({
    pageSize: 15,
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
  });

  const paginatedShifts = usePaginatedDexie<Shift>({
    pageSize: 10,
    deps: [storeId],
    countTotal: () => db.shifts.where('store_id').equals(storeId).count(),
    queryPage: (offset, limit) =>
      db.shifts
        .where('[store_id+opened_at]')
        .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
        .reverse()
        .offset(offset)
        .limit(limit)
        .toArray(),
  });

  const expectedDrawerCash = openShift
    ? openShift.opening_cash_piasters +
      openShiftStats.cashSales -
      openShiftStats.cashRefunds -
      openShiftStats.expenses
    : 0;

  const grossShiftSales =
    openShiftStats.cashSales + openShiftStats.cardSales + openShiftStats.creditSales;
  const netShiftProfit =
    grossShiftSales - openShiftStats.cogs - openShiftStats.cashRefunds - openShiftStats.expenses;

  const denomTotalUnits = useMemo(
    () => denominations.reduce((sum, note) => sum + note * Math.max(0, denomCounts[note] ?? 0), 0),
    [denominations, denomCounts],
  );

  const applyDenomTotal = () => {
    setActualCashInput(String(Math.round(denomTotalUnits)));
    setShowDenomCounter(false);
  };

  const handleOpenShift = async (e: FormEvent) => {
    e.preventDefault();
    if (openShift) return;

    const shift: Shift = {
      id: crypto.randomUUID(),
      store_id: storeId,
      opened_by_name: cashierName.trim() || userName || 'كاشير الوردية',
      status: 'open',
      opening_cash_piasters: Math.max(0, toPiasters(openingCashInput || 0, settings.currencyCode)),
      actual_cash_piasters: null,
      opened_at: new Date().toISOString(),
      closed_at: null,
    };

    await db.shifts.put(shift);
    await enqueueOutbox('shifts', shift.id, shift as unknown as Record<string, unknown>);
    void flushOutbox(false);
    setCashierName('');
    setOpeningCashInput('0');
  };

  const handleAddExpense = async (e: FormEvent) => {
    e.preventDefault();
    if (!openShift) return;
    const amount = toPiasters(expenseAmountInput, settings.currencyCode);
    if (amount <= 0) return;

    const expense: ShiftExpense = {
      id: crypto.randomUUID(),
      store_id: storeId,
      shift_id: openShift.id,
      amount_piasters: amount,
      category: expenseCategory,
      note: expenseNote.trim() || expenseCategory,
      created_at: new Date().toISOString(),
    };

    await db.shift_expenses.put(expense);
    await enqueueOutbox(
      'shift_expenses',
      expense.id,
      expense as unknown as Record<string, unknown>,
    );
    void flushOutbox(false);
    setExpenseAmountInput('');
    setExpenseNote('');
  };

  const printShiftReport = async (shift: Shift) => {
    const summary = await computeShiftSummary(storeId, shift.id);
    setZReport({ shift, summary, printedAt: new Date().toISOString() });
    setTimeout(() => window.print(), 150);
  };

  const isBlindForCurrentUser = settings.blindShiftClose && role === 'cashier';

  const handleCloseShift = async (e: FormEvent) => {
    e.preventDefault();
    setCloseError(null);
    if (!openShift) return;

    const actualCash = Math.max(0, toPiasters(actualCashInput || 0, settings.currencyCode));
    const variance = actualCash - expectedDrawerCash;

    if (Math.abs(variance) > VARIANCE_NOTE_THRESHOLD_PIASTERS && !closingNotes.trim()) {
      setCloseError('يوجد فرق في الدرج. اكتب سبب الفرق في الملاحظات قبل الإغلاق.');
      return;
    }
    const confirmText = isBlindForCurrentUser
      ? 'تأكيد إغلاق الوردية بالمبلغ المُدخل؟ لا يمكن التراجع.'
      : `الفعلي: ${formatMoney(actualCash, settings.currencyCode)} | المتوقع: ${formatMoney(expectedDrawerCash, settings.currencyCode)} | الفارق: ${variance >= 0 ? '+' : ''}${formatMoney(variance, settings.currencyCode)}\nتأكيد إغلاق الوردية؟ لا يمكن التراجع.`;
    if (!window.confirm(confirmText)) return;

    const closed: Shift = {
      ...openShift,
      status: 'closed',
      expected_cash_piasters: expectedDrawerCash,
      actual_cash_piasters: actualCash,
      closing_notes: closingNotes.trim() || undefined,
      closed_at: new Date().toISOString(),
    };

    await db.transaction('rw', [db.shifts, db.audit_logs, db.outbox], async () => {
      await db.shifts.put(closed);
      await enqueueOutbox('shifts', closed.id, closed as unknown as Record<string, unknown>);
      await recordAuditLog({
        storeId,
        actorRole: role,
        actorName: userName,
        action: settings.blindShiftClose ? 'shift_blind_close' : 'shift_close',
        entityId: closed.id,
        details: `إغلاق وردية (${closed.opened_by_name}) — الفعلي: ${formatMoney(actualCash, settings.currencyCode)} | الفارق: ${variance >= 0 ? '+' : ''}${formatMoney(variance, settings.currencyCode)}`,
      });
    });

    void flushOutbox(false);
    setActualCashInput('');
    setClosingNotes('');
    setDenomCounts({});
    void printShiftReport(closed);
  };

  return (
    <>
      <div className="space-y-5 print:hidden">
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="font-extrabold text-slate-800 flex items-center gap-2 text-base">
              <Clock className="w-5 h-5 text-emerald-600" />
              {openShift
                ? `الوردية المفتوحة (${openShift.opened_by_name})`
                : 'فتح وردية كاشير جديدة'}
            </h2>
            {openShift && (
              <span className="px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-bold">
                نشطة منذ {new Date(openShift.opened_at).toLocaleTimeString('ar-EG')}
              </span>
            )}
          </div>

          {!openShift ? (
            <form
              onSubmit={handleOpenShift}
              className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs"
            >
              <input
                type="text"
                required
                placeholder="اسم الكاشير المستلم للوردية *"
                value={cashierName}
                onChange={(e) => setCashierName(e.target.value)}
                className="p-3 rounded-xl border border-slate-300"
              />
              <input
                type="number"
                step={moneyStep}
                min="0"
                placeholder={`عهدة الدرج الافتتاحية (${settings.currencyLabel})`}
                value={openingCashInput}
                onChange={(e) => setOpeningCashInput(e.target.value)}
                className="p-3 rounded-xl border border-slate-300"
              />
              <button
                type="submit"
                className="py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center justify-center gap-1.5"
              >
                <Unlock className="w-4 h-4" />
                بدء الوردية
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              {isBlindForCurrentUser ? (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-bold flex items-center gap-2">
                  <EyeOff className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>
                    وضع الجرد الأعمى مُفعّل: قُم بعدّ النقدية الفعلية في الدرج وإدخالها لإغلاق
                    الوردية ومطابقتها تلقائياً.
                  </span>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                    <span className="text-[0.7rem] text-slate-500">العهدة الافتتاحية</span>
                    <p className="font-extrabold text-sm text-slate-800 mt-0.5">
                      {formatMoney(openShift.opening_cash_piasters, settings.currencyCode)}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                    <span className="text-[0.7rem] text-emerald-700">مبيعات نقدية</span>
                    <p className="font-extrabold text-sm text-emerald-800 mt-0.5">
                      +{formatMoney(openShiftStats.cashSales, settings.currencyCode)}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200">
                    <span className="text-[0.7rem] text-indigo-700">بطاقة / آجل</span>
                    <p className="font-extrabold text-sm text-indigo-800 mt-0.5">
                      {formatMoney(
                        openShiftStats.cardSales + openShiftStats.creditSales,
                        settings.currencyCode,
                      )}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
                    <span className="text-[0.7rem] text-rose-700">مرتجعات ومصروفات</span>
                    <p className="font-extrabold text-sm text-rose-800 mt-0.5">
                      -
                      {formatMoney(
                        openShiftStats.cashRefunds + openShiftStats.expenses,
                        settings.currencyCode,
                      )}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-900 text-white">
                    <span className="text-[0.7rem] text-slate-300">المتوقع في الدرج</span>
                    <p className="font-extrabold text-sm text-emerald-400 mt-0.5">
                      {formatMoney(expectedDrawerCash, settings.currencyCode)}{' '}
                      {settings.currencyLabel}
                    </p>
                  </div>
                  {permissions.canViewFullReports && (
                    <div className="p-3 rounded-xl bg-emerald-900 text-white">
                      <span className="text-[0.7rem] text-emerald-200 flex items-center gap-1">
                        <TrendingUp className="w-3 h-3" />
                        صافي ربح الوردية
                      </span>
                      <p className="font-extrabold text-sm text-white mt-0.5">
                        {formatMoney(netShiftProfit, settings.currencyCode)}{' '}
                        {settings.currencyLabel}
                      </p>
                    </div>
                  )}
                </div>
              )}

              <form
                onSubmit={handleAddExpense}
                className="grid grid-cols-1 sm:grid-cols-12 gap-2 text-xs"
              >
                <input
                  type="number"
                  step={moneyStep}
                  required
                  placeholder={`مصروف من الدرج (${settings.currencyLabel})`}
                  value={expenseAmountInput}
                  onChange={(e) => setExpenseAmountInput(e.target.value)}
                  className="sm:col-span-3 p-2.5 rounded-xl border border-slate-300"
                />
                <select
                  value={expenseCategory}
                  onChange={(e) => setExpenseCategory(e.target.value)}
                  className="sm:col-span-3 p-2.5 rounded-xl border border-slate-300 bg-white"
                >
                  <option value="مصروفات تشغيل">مصروفات تشغيل</option>
                  <option value="توريد سريع">توريد سريع</option>
                  <option value="ضيافة ونظافة">ضيافة ونظافة</option>
                </select>
                <input
                  type="text"
                  placeholder="بيان المصروف..."
                  value={expenseNote}
                  onChange={(e) => setExpenseNote(e.target.value)}
                  className="sm:col-span-4 p-2.5 rounded-xl border border-slate-300"
                />
                <button
                  type="submit"
                  className="sm:col-span-2 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white font-bold flex items-center justify-center gap-1"
                >
                  <Wallet className="w-3.5 h-3.5" />
                  تسجيل
                </button>
              </form>

              {showDenomCounter && (
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-slate-800">
                      حاسبة عدّ أوراق النقدية في الدرج
                    </span>
                    <span className="font-extrabold text-emerald-700">
                      المجموع: {denomTotalUnits.toLocaleString('en-US')} {settings.currencyLabel}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 sm:grid-cols-7 gap-2">
                    {denominations.map((note) => (
                      <div key={note} className="bg-white p-2 rounded-lg border border-slate-200">
                        <span className="block text-[0.65rem] font-bold text-slate-500 mb-1">
                          فئة {note}
                        </span>
                        <input
                          type="number"
                          min="0"
                          value={denomCounts[note] || ''}
                          onChange={(e) =>
                            setDenomCounts((prev) => ({
                              ...prev,
                              [note]: Math.max(0, parseInt(e.target.value || '0', 10) || 0),
                            }))
                          }
                          placeholder="0"
                          className="w-full p-1 rounded border border-slate-300 text-center font-bold"
                        />
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={applyDenomTotal}
                    className="px-4 py-1.5 rounded-lg bg-emerald-600 text-white font-bold"
                  >
                    اعتماد المجموع في خانة الجرد الفعلي
                  </button>
                </div>
              )}

              <form
                onSubmit={handleCloseShift}
                className="pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-12 gap-2 text-xs"
              >
                <div className="sm:col-span-4 flex gap-1.5">
                  <input
                    type="number"
                    step={moneyStep}
                    required
                    placeholder={`الجرد الفعلي للدرج (${settings.currencyLabel}) *`}
                    value={actualCashInput}
                    onChange={(e) => setActualCashInput(e.target.value)}
                    className="flex-1 p-2.5 rounded-xl border border-rose-300 bg-rose-50/40 font-bold"
                  />
                  <button
                    type="button"
                    onClick={() => setShowDenomCounter((prev) => !prev)}
                    title="عدّ فئات العملة"
                    className="px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700"
                  >
                    <Calculator className="w-4 h-4" />
                  </button>
                </div>
                <input
                  type="text"
                  placeholder="ملاحظات إغلاق الوردية..."
                  value={closingNotes}
                  onChange={(e) => setClosingNotes(e.target.value)}
                  className="sm:col-span-5 p-2.5 rounded-xl border border-slate-300"
                />
                <button
                  type="submit"
                  className="sm:col-span-3 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold flex items-center justify-center gap-1.5"
                >
                  <Lock className="w-4 h-4" />
                  إغلاق وترحيل الوردية
                </button>
              </form>
              {closeError && <p className="text-xs font-bold text-rose-600">{closeError}</p>}
              <button
                type="button"
                onClick={() => void printShiftReport(openShift)}
                className="text-xs font-bold text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
              >
                <Printer className="w-3.5 h-3.5" />
                طباعة تقرير X (مؤقت، من غير إغلاق)
              </button>
            </div>
          )}
        </div>

        {permissions.canViewFullReports && inventoryReport && (
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
              <div className="flex items-center gap-2">
                <Warehouse className="w-4 h-4 text-emerald-600" />
                <h3 className="font-extrabold text-slate-800 text-sm">
                  ملخص تقييم المخزون وحالة الصلاحية
                </h3>
              </div>
              <button
                type="button"
                onClick={() =>
                  exportInventoryCsv({
                    products: inventoryReport.products,
                    stockMap: inventoryReport.stockMap,
                    currencyCode: settings.currencyCode,
                  })
                }
                className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                تصدير تقييم المخزون CSV
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-[0.7rem] text-slate-500">قيمة المخزون بالتكلفة</span>
                <p className="font-extrabold text-sm text-slate-800 mt-0.5">
                  {formatMoney(
                    inventoryReport.summary.totalCostValuePiasters,
                    settings.currencyCode,
                  )}{' '}
                  {settings.currencyLabel}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                <span className="text-[0.7rem] text-emerald-700">القيمة البيعية المتوقعة</span>
                <p className="font-extrabold text-sm text-emerald-800 mt-0.5">
                  {formatMoney(
                    inventoryReport.summary.totalRetailValuePiasters,
                    settings.currencyCode,
                  )}{' '}
                  {settings.currencyLabel}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
                <span className="text-[0.7rem] text-amber-800">نواقص ونفاد</span>
                <p className="font-extrabold text-sm text-amber-900 mt-0.5">
                  {inventoryReport.summary.outOfStockCount} نفد /{' '}
                  {inventoryReport.summary.lowStockCount} منخفض
                </p>
              </div>
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
                <span className="text-[0.7rem] text-rose-700">تنبيهات الصلاحية</span>
                <p className="font-extrabold text-sm text-rose-800 mt-0.5">
                  {inventoryReport.summary.expiredCount} منتهي /{' '}
                  {inventoryReport.summary.expiringSoonCount} قريب
                </p>
              </div>
            </div>
          </div>
        )}

        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="p-4 border-b border-slate-100 font-bold text-sm text-slate-800 flex items-center gap-2">
            <Receipt className="w-4 h-4 text-emerald-600" />
            سجل فواتير المبيعات ({paginatedSales.totalItems})
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-160 text-xs md:text-sm text-right">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="p-3">رقم الفاتورة</th>
                  <th className="p-3">التاريخ</th>
                  <th className="p-3">طريقة الدفع</th>
                  <th className="p-3">الإجمالي</th>
                  <th className="p-3">المزامنة</th>
                  <th className="p-3 text-center">إجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedSales.items.map((sale) => (
                  <tr key={sale.id} style={{ contentVisibility: 'auto' }}>
                    <td className="p-3 font-mono font-bold text-slate-800">
                      {formatInvoiceRef(sale)}
                    </td>
                    <td className="p-3 text-slate-500">
                      {new Date(sale.client_created_at).toLocaleString('ar-EG')}
                    </td>
                    <td className="p-3">
                      <span
                        className={`px-2 py-0.5 rounded-full font-bold ${
                          sale.payment_method === 'cash'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-amber-50 text-amber-700'
                        }`}
                      >
                        {sale.payment_method === 'cash'
                          ? 'نقدي'
                          : sale.payment_method === 'card'
                            ? 'بطاقة'
                            : sale.payment_method === 'split'
                              ? 'مختلط'
                              : 'آجل'}
                      </span>
                    </td>
                    <td className="p-3 font-extrabold text-slate-800">
                      {formatMoney(sale.total_piasters, settings.currencyCode)}{' '}
                      {settings.currencyLabel}
                    </td>
                    <td className="p-3">
                      <span
                        className={`text-[0.7rem] font-bold ${
                          sale.sync_status === 'synced' ? 'text-emerald-600' : 'text-amber-600'
                        }`}
                      >
                        {sale.sync_status === 'synced' ? 'متزامنة' : 'معلقة'}
                      </span>
                    </td>
                    <td className="p-3 text-center">
                      <button
                        type="button"
                        onClick={() => onOpenReturnForSale(sale.id)}
                        className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" />
                        مرتجع / استبدال
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <PaginationBar
            page={paginatedSales.page}
            totalPages={paginatedSales.totalPages}
            totalItems={paginatedSales.totalItems}
            pageSize={paginatedSales.pageSize}
            onPageChange={paginatedSales.setPage}
            onPageSizeChange={paginatedSales.setPageSize}
          />
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="p-4 border-b border-slate-100 font-bold text-sm text-slate-800 flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-indigo-600" />
            سجل الورديات ({paginatedShifts.totalItems})
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-160 text-xs md:text-sm text-right">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="p-3">الكاشير</th>
                  <th className="p-3">وقت الفتح</th>
                  <th className="p-3">الحالة</th>
                  <th className="p-3">المتوقع</th>
                  <th className="p-3">الفعلي</th>
                  <th className="p-3">العجز / الزيادة</th>
                  <th className="p-3">تقرير</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedShifts.items.map((sh) => {
                  const diff =
                    sh.actual_cash_piasters != null && sh.expected_cash_piasters != null
                      ? sh.actual_cash_piasters - sh.expected_cash_piasters
                      : null;

                  return (
                    <tr key={sh.id} style={{ contentVisibility: 'auto' }}>
                      <td className="p-3 font-bold text-slate-800">{sh.opened_by_name}</td>
                      <td className="p-3 text-slate-500">
                        {new Date(sh.opened_at).toLocaleString('ar-EG')}
                      </td>
                      <td className="p-3">
                        <span
                          className={`px-2 py-0.5 rounded-full font-bold ${
                            sh.status === 'open'
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {sh.status === 'open' ? 'مفتوحة' : 'مغلقة'}
                        </span>
                      </td>
                      <td className="p-3">
                        {!isBlindForCurrentUser && sh.expected_cash_piasters != null
                          ? formatMoney(sh.expected_cash_piasters, settings.currencyCode)
                          : '-'}
                      </td>
                      <td className="p-3 font-bold">
                        {sh.actual_cash_piasters != null
                          ? formatMoney(sh.actual_cash_piasters, settings.currencyCode)
                          : '-'}
                      </td>
                      <td
                        className={`p-3 font-extrabold ${
                          isBlindForCurrentUser || diff === null
                            ? 'text-slate-400'
                            : diff === 0
                              ? 'text-emerald-700'
                              : diff > 0
                                ? 'text-indigo-700'
                                : 'text-rose-600'
                        }`}
                      >
                        {isBlindForCurrentUser || diff === null
                          ? '-'
                          : `${diff > 0 ? '+' : ''}${formatMoney(diff, settings.currencyCode)}`}
                      </td>
                      <td className="p-3">
                        <button
                          type="button"
                          onClick={() => void printShiftReport(sh)}
                          className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold inline-flex items-center gap-1"
                        >
                          <Printer className="w-3 h-3" />
                          {sh.status === 'closed' ? 'Z' : 'X'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <PaginationBar
            page={paginatedShifts.page}
            totalPages={paginatedShifts.totalPages}
            totalItems={paginatedShifts.totalItems}
            pageSize={paginatedShifts.pageSize}
            onPageChange={paginatedShifts.setPage}
            onPageSizeChange={paginatedShifts.setPageSize}
          />
        </div>
      </div>

      {zReport && (
        <div
          id="z-report"
          className="hidden print:block text-black font-sans max-w-[80mm] mx-auto text-xs"
          dir="rtl"
        >
          <h2 className="text-center font-bold text-base border-b border-dashed border-black pb-1 mb-2">
            {zReport.shift.status === 'closed'
              ? 'تقرير إغلاق الوردية (Z)'
              : 'تقرير الوردية المؤقت (X)'}
          </h2>
          <div className="space-y-0.5 mb-2">
            <p>الكاشير: {zReport.shift.opened_by_name}</p>
            <p>فتح: {new Date(zReport.shift.opened_at).toLocaleString('ar-EG')}</p>
            <p>
              {zReport.shift.closed_at
                ? `إغلاق: ${new Date(zReport.shift.closed_at).toLocaleString('ar-EG')}`
                : `طُبع: ${new Date(zReport.printedAt).toLocaleString('ar-EG')}`}
            </p>
          </div>
          <div className="border-t border-black pt-1 space-y-0.5">
            <ZRow label="عدد الفواتير" value={String(zReport.summary.salesCount)} />
            <ZRow
              label="إجمالي المبيعات"
              value={formatMoney(zReport.summary.grossSales, settings.currencyCode)}
            />
            <ZRow
              label="الخصومات"
              value={formatMoney(zReport.summary.discounts, settings.currencyCode)}
            />
            <ZRow label="الضريبة" value={formatMoney(zReport.summary.vat, settings.currencyCode)} />
            <ZRow
              label="نقدي"
              value={formatMoney(zReport.summary.cashSales, settings.currencyCode)}
            />
            <ZRow
              label="بطاقة"
              value={formatMoney(zReport.summary.cardSales, settings.currencyCode)}
            />
            <ZRow
              label="آجل"
              value={formatMoney(zReport.summary.creditSales, settings.currencyCode)}
            />
            <ZRow
              label={`مرتجعات نقدية (${zReport.summary.returnsCount})`}
              value={formatMoney(zReport.summary.cashRefunds, settings.currencyCode)}
            />
            <ZRow
              label="مصروفات الدرج"
              value={formatMoney(zReport.summary.expenses, settings.currencyCode)}
            />
          </div>
          {!isBlindForCurrentUser && (
            <div className="border-t border-black mt-2 pt-1 space-y-0.5">
              <ZRow
                label="عهدة افتتاحية"
                value={formatMoney(zReport.shift.opening_cash_piasters, settings.currencyCode)}
              />
              <ZRow
                label="المتوقع في الدرج"
                value={formatMoney(
                  zReport.shift.expected_cash_piasters ??
                    zReport.shift.opening_cash_piasters +
                      zReport.summary.cashSales -
                      zReport.summary.cashRefunds -
                      zReport.summary.expenses,
                  settings.currencyCode,
                )}
              />
              {zReport.shift.actual_cash_piasters != null && (
                <>
                  <ZRow
                    label="الفعلي (الجرد)"
                    value={formatMoney(zReport.shift.actual_cash_piasters, settings.currencyCode)}
                  />
                  <ZRow
                    label="الفارق"
                    value={formatMoney(
                      zReport.shift.actual_cash_piasters -
                        (zReport.shift.expected_cash_piasters ??
                          zReport.shift.opening_cash_piasters +
                            zReport.summary.cashSales -
                            zReport.summary.cashRefunds -
                            zReport.summary.expenses),
                      settings.currencyCode,
                    )}
                  />
                </>
              )}
            </div>
          )}
          {zReport.shift.closing_notes && (
            <p className="mt-2">ملاحظات: {zReport.shift.closing_notes}</p>
          )}
          <div className="flex justify-between mt-6 pt-2 border-t border-dashed border-black">
            <span>توقيع الكاشير: ________</span>
            <span>المدير: ________</span>
          </div>
        </div>
      )}
    </>
  );
}

function ZRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between">
      <span>{label}</span>
      <span className="font-bold">{value}</span>
    </div>
  );
}
