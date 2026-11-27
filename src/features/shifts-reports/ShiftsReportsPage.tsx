import { useState, useMemo, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Clock,
  PlayCircle,
  StopCircle,
  TrendingUp,
  AlertTriangle,
  Wallet,
  Receipt,
  Download,
  Printer,
  MinusCircle,
  History,
  BarChart3,
  Lock,
  RotateCcw,
} from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import { Receipt80mm } from '../../infrastructure/print/Receipt80mm';
import { useAuth } from '../auth/auth-context';
import { useSettings } from '../settings/settings-context';
import type { Shift, ShiftExpense, Sale, SaleItem } from '../../core/types';
import { formatMoney, toPiasters } from '../../core/money';

type SubTab = 'shift' | 'analytics' | 'archive';
type DatePreset = 'today' | 'yesterday' | 'week' | 'month' | 'custom';

interface ShiftsReportsPageProps {
  onOpenReturnForSale?: (saleId: string) => void;
}

export function ShiftsReportsPage({ onOpenReturnForSale }: ShiftsReportsPageProps) {
  const { storeId, storeName, userName, permissions } = useAuth();
  const { settings } = useSettings();

  const [subTab, setSubTab] = useState<SubTab>('shift');

  // إدارة الوردية ومصروفات الدرج
  const [openingCash, setOpeningCash] = useState('500');
  const [closingCash, setClosingCash] = useState('');
  const [closingNotes, setClosingNotes] = useState('');
  const [expenseAmount, setExpenseAmount] = useState('');
  const [expenseCategory, setExpenseCategory] = useState('نثريات');
  const [expenseNote, setExpenseNote] = useState('');

  // فلاتر التقارير الزمنية
  const [datePreset, setDatePreset] = useState<DatePreset>('today');
  const [customFrom, setCustomFrom] = useState(() => new Date().toISOString().slice(0, 10));
  const [customTo, setCustomTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [invoiceSearch, setInvoiceSearch] = useState('');

  // إعادة طباعة فاتورة قديمة
  const [reprintData, setReprintData] = useState<{
    sale: Sale;
    items: SaleItem[];
    customerName?: string;
  } | null>(null);

  const openShift = useLiveQuery(
    () => db.shifts.where({ store_id: storeId, status: 'open' }).first(),
    [storeId],
  );
  const allShifts = useLiveQuery(
    () => db.shifts.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );
  const shiftExpenses = useLiveQuery(
    () => db.shift_expenses.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );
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
  const movements = useLiveQuery(
    () => db.stock_movements.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );
  const ledger = useLiveQuery(
    () => db.customer_ledger.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );
  const customers = useLiveQuery(
    () => db.customers.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );

  // حساب أرقام الوردية المفتوحة بدقة محاسبية شاملة للمرتجعات
  const activeShiftStats = useMemo(() => {
    if (!openShift) return null;

    const shiftSales = sales.filter(
      (s) => s.shift_id === openShift.id || s.client_created_at >= openShift.opened_at,
    );
    const cashSales = shiftSales
      .filter((s) => s.payment_method === 'cash')
      .reduce((sum, s) => sum + s.total_piasters, 0);
    const creditSales = shiftSales
      .filter((s) => s.payment_method === 'credit')
      .reduce((sum, s) => sum + s.total_piasters, 0);

    // تحصيلات الآجل النقدية فقط (باستثناء إشعارات خصم المرتجعات)
    const debtCollections = ledger
      .filter(
        (l) =>
          l.type === 'credit' && l.created_at >= openShift.opened_at && !l.note.startsWith('مرتجع'),
      )
      .reduce((sum, l) => sum + l.amount_piasters, 0);

    const expensesList = shiftExpenses.filter((e) => e.shift_id === openShift.id);
    const totalExpenses = expensesList.reduce((sum, e) => sum + e.amount_piasters, 0);

    // المرتجعات النقدية أو فروق الاستبدال المدفوعة/المخصومة من نقدية الدرج
    const salesById = new Map(sales.map((s) => [s.id, s]));
    const shiftCashRefunds = saleReturns
      .filter((r) => {
        const inShift = r.shift_id === openShift.id || r.created_at >= openShift.opened_at;
        if (!inShift) return false;
        if (r.refund_method === 'cash') return true;
        if (r.refund_method === 'exchange') {
          return salesById.get(r.sale_id)?.payment_method === 'cash';
        }
        return false;
      })
      .reduce((sum, r) => sum + r.return_total_piasters, 0);

    const expectedDrawer =
      openShift.opening_cash_piasters +
      cashSales +
      debtCollections -
      totalExpenses -
      shiftCashRefunds;

    return {
      invoicesCount: shiftSales.length,
      cashSales,
      creditSales,
      debtCollections,
      expensesList,
      totalExpenses,
      shiftCashRefunds,
      expectedDrawer,
    };
  }, [openShift, sales, ledger, shiftExpenses, saleReturns]);

  const closingVariancePiasters = useMemo(() => {
    if (!activeShiftStats || !closingCash) return null;
    return toPiasters(closingCash) - activeShiftStats.expectedDrawer;
  }, [activeShiftStats, closingCash]);

  const handleOpenShift = async (e: FormEvent) => {
    e.preventDefault();
    if (openShift) return;

    const shift: Shift = {
      id: crypto.randomUUID(),
      store_id: storeId,
      opened_by_name: userName,
      status: 'open',
      opening_cash_piasters: toPiasters(openingCash || 0),
      expected_cash_piasters: null,
      actual_cash_piasters: null,
      opened_at: new Date().toISOString(),
      closed_at: null,
    };

    await db.shifts.put(shift);
    await enqueueOutbox('shifts', shift.id, shift as unknown as Record<string, unknown>);
    void flushOutbox();
  };

  const handleAddShiftExpense = async (e: FormEvent) => {
    e.preventDefault();
    if (!openShift) return;
    const amt = toPiasters(expenseAmount);
    if (amt <= 0) return;

    const exp: ShiftExpense = {
      id: crypto.randomUUID(),
      store_id: storeId,
      shift_id: openShift.id,
      amount_piasters: amt,
      category: expenseCategory,
      note: expenseNote.trim() || expenseCategory,
      created_at: new Date().toISOString(),
    };

    await db.shift_expenses.put(exp);
    await enqueueOutbox('shift_expenses', exp.id, exp as unknown as Record<string, unknown>);
    void flushOutbox();

    setExpenseAmount('');
    setExpenseNote('');
  };

  const handleCloseShift = async (e: FormEvent) => {
    e.preventDefault();
    if (!openShift || !activeShiftStats) return;

    const closedShift: Shift = {
      ...openShift,
      status: 'closed',
      expected_cash_piasters: activeShiftStats.expectedDrawer,
      actual_cash_piasters: toPiasters(closingCash || 0),
      closing_notes: closingNotes.trim() || undefined,
      closed_at: new Date().toISOString(),
    };

    await db.shifts.put(closedShift);
    await enqueueOutbox(
      'shifts',
      closedShift.id,
      closedShift as unknown as Record<string, unknown>,
    );
    void flushOutbox();
    setClosingCash('');
    setClosingNotes('');
  };

  // حساب نطاق التاريخ للتقارير
  const dateBounds = useMemo(() => {
    const now = new Date();
    const todayStr = now.toISOString().slice(0, 10);

    if (datePreset === 'today') return { from: todayStr, to: todayStr };
    if (datePreset === 'yesterday') {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      const yStr = y.toISOString().slice(0, 10);
      return { from: yStr, to: yStr };
    }
    if (datePreset === 'week') {
      const w = new Date(now);
      w.setDate(w.getDate() - 6);
      return { from: w.toISOString().slice(0, 10), to: todayStr };
    }
    if (datePreset === 'month') {
      return { from: `${todayStr.slice(0, 7)}-01`, to: todayStr };
    }
    return { from: customFrom, to: customTo };
  }, [datePreset, customFrom, customTo]);

  // التحليلات والأرباح للفترة المحددة بعد خصم المرتجعات وتكلفتها
  const periodAnalytics = useMemo(() => {
    const periodSales = sales.filter((s) => {
      const d = s.client_created_at.slice(0, 10);
      return d >= dateBounds.from && d <= dateBounds.to;
    });

    const periodReturns = saleReturns.filter((r) => {
      const d = r.created_at.slice(0, 10);
      return d >= dateBounds.from && d <= dateBounds.to;
    });

    const saleIdsSet = new Set(periodSales.map((s) => s.id));
    const periodItems = saleItems.filter((si) => saleIdsSet.has(si.sale_id));

    const grossRevenueBeforeReturns = periodSales.reduce((sum, s) => sum + s.total_piasters, 0);
    const periodReturnsTotal = periodReturns.reduce((sum, r) => sum + r.return_total_piasters, 0);
    const totalRevenue = Math.max(0, grossRevenueBeforeReturns - periodReturnsTotal);

    const cashRevenue = periodSales
      .filter((s) => s.payment_method === 'cash')
      .reduce((sum, s) => sum + s.total_piasters, 0);
    const creditRevenue = periodSales
      .filter((s) => s.payment_method === 'credit')
      .reduce((sum, s) => sum + s.total_piasters, 0);

    const grossCogsBeforeReturns = periodItems.reduce(
      (sum, si) => sum + si.cost_piasters * si.qty,
      0,
    );
    const periodReturnsCogs = periodReturns.reduce(
      (sum, r) => sum + r.items.reduce((s, i) => s + i.cost_piasters * i.qty, 0),
      0,
    );
    const totalCogs = Math.max(0, grossCogsBeforeReturns - periodReturnsCogs);
    const grossProfit = totalRevenue - totalCogs;

    const periodExpenses = shiftExpenses
      .filter((e) => {
        const d = e.created_at.slice(0, 10);
        return d >= dateBounds.from && d <= dateBounds.to;
      })
      .reduce((sum, e) => sum + e.amount_piasters, 0);

    const netProfit = grossProfit - periodExpenses;
    const marginPercent =
      totalRevenue > 0 ? ((grossProfit / totalRevenue) * 100).toFixed(1) : '0.0';

    // صافي الأصناف الأكثر مبيعاً وربحية (بعد خصم المرتجعات)
    const productStats: Record<
      string,
      { name: string; qty: number; revenue: number; profit: number }
    > = {};
    for (const si of periodItems) {
      if (!productStats[si.product_id]) {
        productStats[si.product_id] = { name: si.product_name, qty: 0, revenue: 0, profit: 0 };
      }
      productStats[si.product_id].qty += si.qty;
      productStats[si.product_id].revenue += si.price_piasters * si.qty;
      productStats[si.product_id].profit += (si.price_piasters - si.cost_piasters) * si.qty;
    }
    for (const ret of periodReturns) {
      for (const ri of ret.items) {
        if (!productStats[ri.product_id]) continue;
        productStats[ri.product_id].qty = Math.max(0, productStats[ri.product_id].qty - ri.qty);
        productStats[ri.product_id].revenue = Math.max(
          0,
          productStats[ri.product_id].revenue - ri.price_piasters * ri.qty,
        );
        productStats[ri.product_id].profit -= (ri.price_piasters - ri.cost_piasters) * ri.qty;
      }
    }
    const topProducts = Object.values(productStats)
      .filter((p) => p.qty > 0)
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 10);

    // النواقص
    const stockMap: Record<string, number> = {};
    for (const m of movements) {
      stockMap[m.product_id] = (stockMap[m.product_id] ?? 0) + m.qty_delta;
    }
    const lowStockProducts = products.filter((p) => (stockMap[p.id] ?? 0) <= p.min_stock);

    return {
      periodSales: [...periodSales].sort((a, b) =>
        b.client_created_at.localeCompare(a.client_created_at),
      ),
      periodReturnsTotal,
      totalRevenue,
      cashRevenue,
      creditRevenue,
      totalCogs,
      grossProfit,
      periodExpenses,
      netProfit,
      marginPercent,
      topProducts,
      lowStockProducts,
      stockMap,
    };
  }, [sales, saleItems, saleReturns, shiftExpenses, products, movements, dateBounds]);

  const handleExportSalesCsv = () => {
    const rows = ['رقم الفاتورة,التاريخ والوقت,طريقة الدفع,الإجمالي,حالة المزامنة'];
    for (const s of periodAnalytics.periodSales) {
      rows.push(
        `#${s.id.slice(0, 8)},${new Date(s.client_created_at).toLocaleString('ar-EG')},${
          s.payment_method === 'cash' ? 'نقدي' : 'آجل'
        },${(s.total_piasters / 100).toFixed(2)},${s.sync_status}`,
      );
    }
    const blob = new Blob(['\uFEFF' + rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sales-report-${dateBounds.from}-to-${dateBounds.to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const triggerReprint = (sale: Sale) => {
    const items = saleItems.filter((si) => si.sale_id === sale.id);
    const cust = sale.customer_id ? customers.find((c) => c.id === sale.customer_id) : undefined;
    setReprintData({ sale, items, customerName: cust?.name });
    setTimeout(() => window.print(), 120);
  };

  const closedShiftsArchive = useMemo(
    () =>
      allShifts
        .filter((s) => s.status === 'closed')
        .sort((a, b) => (b.closed_at ?? '').localeCompare(a.closed_at ?? '')),
    [allShifts],
  );

  const visibleInvoices = periodAnalytics.periodSales.filter((s) =>
    invoiceSearch.trim() ? s.id.toLowerCase().includes(invoiceSearch.trim().toLowerCase()) : true,
  );

  return (
    <div className="space-y-5">
      {/* شريط التبويبات الفرعية */}
      <div className="bg-white p-2 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setSubTab('shift')}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2 transition ${
              subTab === 'shift' ? 'bg-emerald-600 text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Clock className="w-4 h-4" />
            الوردية الحالية والدرج
          </button>

          <button
            type="button"
            onClick={() => setSubTab('analytics')}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2 transition ${
              subTab === 'analytics'
                ? 'bg-emerald-600 text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <BarChart3 className="w-4 h-4" />
            تقارير الأرباح والنواقص
          </button>

          <button
            type="button"
            onClick={() => setSubTab('archive')}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2 transition ${
              subTab === 'archive'
                ? 'bg-emerald-600 text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <History className="w-4 h-4" />
            سجل الفواتير والورديات ({periodAnalytics.periodSales.length})
          </button>
        </div>

        {subTab !== 'shift' && (
          <div className="flex flex-wrap items-center gap-1.5 px-2">
            {(
              [
                { id: 'today', label: 'اليوم' },
                { id: 'yesterday', label: 'أمس' },
                { id: 'week', label: '7 أيام' },
                { id: 'month', label: 'الشهر' },
                { id: 'custom', label: 'مخصص' },
              ] as { id: DatePreset; label: string }[]
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setDatePreset(p.id)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold ${
                  datePreset === p.id
                    ? 'bg-slate-800 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {subTab !== 'shift' && datePreset === 'custom' && (
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 flex flex-wrap items-center gap-3 text-xs">
          <span className="font-bold text-slate-600">الفترة من:</span>
          <input
            type="date"
            value={customFrom}
            onChange={(e) => setCustomFrom(e.target.value)}
            className="p-2 border border-slate-300 rounded-xl"
          />
          <span className="font-bold text-slate-600">إلى:</span>
          <input
            type="date"
            value={customTo}
            onChange={(e) => setCustomTo(e.target.value)}
            className="p-2 border border-slate-300 rounded-xl"
          />
        </div>
      )}

      {/* ========================================================= */}
      {/* التبويب 1: إدارة الوردية الحالية والدرج والمصروفات         */}
      {/* ========================================================= */}
      {subTab === 'shift' && (
        <div className="space-y-5">
          {!openShift ? (
            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm max-w-xl">
              <h3 className="font-bold text-lg text-slate-800 flex items-center gap-2 mb-2">
                <Clock className="w-5 h-5 text-emerald-600" />
                بدء وردية جديدة
              </h3>
              <p className="text-xs text-slate-500 mb-4">
                أدخل قيمة النقدية الموجودة حالياً في درج الكاشير كعهدة افتتاحية لبدء احتساب حركة
                الصندوق.
              </p>
              <form onSubmit={handleOpenShift} className="flex flex-col sm:flex-row gap-3">
                <input
                  type="number"
                  step="0.01"
                  required
                  placeholder={`عهدة بداية الوردية (${settings.currencyLabel})`}
                  value={openingCash}
                  onChange={(e) => setOpeningCash(e.target.value)}
                  className="flex-1 p-3 rounded-xl border border-slate-300 text-sm"
                />
                <button
                  type="submit"
                  className="px-6 py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl flex items-center justify-center gap-2"
                >
                  <PlayCircle className="w-5 h-5" />
                  فتح الوردية الآن
                </button>
              </form>
            </div>
          ) : (
            activeShiftStats && (
              <>
                {/* بطاقات معادلة الدرج التفصيلية */}
                <div className="grid grid-cols-2 lg:grid-cols-6 gap-3.5">
                  <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                    <p className="text-xs text-slate-500">عهدة بداية الوردية</p>
                    <p className="text-lg font-extrabold text-slate-800 mt-1">
                      {formatMoney(openShift.opening_cash_piasters)} {settings.currencyLabel}
                    </p>
                  </div>

                  <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                    <p className="text-xs text-slate-500">+ مبيعات الكاش</p>
                    <p className="text-lg font-extrabold text-emerald-600 mt-1">
                      {formatMoney(activeShiftStats.cashSales)} {settings.currencyLabel}
                    </p>
                  </div>

                  <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                    <p className="text-xs text-slate-500">+ تحصيلات الآجل</p>
                    <p className="text-lg font-extrabold text-indigo-600 mt-1">
                      {formatMoney(activeShiftStats.debtCollections)} {settings.currencyLabel}
                    </p>
                  </div>

                  <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                    <p className="text-xs text-slate-500">- مصروفات الدرج</p>
                    <p className="text-lg font-extrabold text-rose-600 mt-1">
                      {formatMoney(activeShiftStats.totalExpenses)} {settings.currencyLabel}
                    </p>
                  </div>

                  <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                    <p className="text-xs text-slate-500">- مرتجعات الكاش</p>
                    <p className="text-lg font-extrabold text-amber-600 mt-1">
                      {formatMoney(activeShiftStats.shiftCashRefunds)} {settings.currencyLabel}
                    </p>
                  </div>

                  <div className="col-span-2 lg:col-span-1 bg-slate-900 text-white p-4 rounded-2xl shadow-sm">
                    <p className="text-xs text-slate-300">النقدية المتوقعة بالدرج</p>
                    <p className="text-xl font-extrabold text-emerald-400 mt-1">
                      {formatMoney(activeShiftStats.expectedDrawer)} {settings.currencyLabel}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                  {/* تسجيل مصروفات الدرج */}
                  <div className="lg:col-span-6 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
                    <h4 className="font-bold text-slate-800 flex items-center gap-2">
                      <MinusCircle className="w-5 h-5 text-rose-600" />
                      تسجيل مصروف / مسحوبات من الدرج
                    </h4>
                    <form
                      onSubmit={handleAddShiftExpense}
                      className="grid grid-cols-1 sm:grid-cols-3 gap-2.5"
                    >
                      <input
                        type="number"
                        step="0.01"
                        required
                        placeholder={`المبلغ (${settings.currencyLabel})`}
                        value={expenseAmount}
                        onChange={(e) => setExpenseAmount(e.target.value)}
                        className="p-2.5 rounded-xl border border-slate-300 text-sm"
                      />
                      <select
                        value={expenseCategory}
                        onChange={(e) => setExpenseCategory(e.target.value)}
                        className="p-2.5 rounded-xl border border-slate-300 text-sm bg-white"
                      >
                        <option value="نثريات">نثريات وأكياس</option>
                        <option value="توريد سريع">توريد بضاعة سريع</option>
                        <option value="مرافق">كهرباء / مياه / إنترنت</option>
                        <option value="مسحوبات">مسحوبات شخصية</option>
                      </select>
                      <input
                        type="text"
                        required
                        placeholder="البيان (مثال: شراء أكياس)"
                        value={expenseNote}
                        onChange={(e) => setExpenseNote(e.target.value)}
                        className="p-2.5 rounded-xl border border-slate-300 text-sm sm:col-span-2"
                      />
                      <button
                        type="submit"
                        className="py-2.5 px-4 bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs rounded-xl"
                      >
                        خصم من الدرج
                      </button>
                    </form>

                    {activeShiftStats.expensesList.length > 0 && (
                      <div className="space-y-1.5 pt-2 border-t border-slate-100 max-h-44 overflow-y-auto">
                        {activeShiftStats.expensesList.map((exp) => (
                          <div
                            key={exp.id}
                            className="p-2.5 rounded-xl bg-slate-50 flex items-center justify-between text-xs"
                          >
                            <div>
                              <span className="font-bold text-slate-700">{exp.note}</span>{' '}
                              <span className="text-slate-400">({exp.category})</span>
                            </div>
                            <span className="font-bold text-rose-600">
                              -{formatMoney(exp.amount_piasters)} {settings.currencyLabel}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* تقفيل الوردية وحساب العجز/الزيادة */}
                  <div className="lg:col-span-6 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
                    <div className="flex items-center justify-between">
                      <h4 className="font-bold text-slate-800 flex items-center gap-2">
                        <StopCircle className="w-5 h-5 text-slate-800" />
                        جرد وتقفيل الوردية
                      </h4>
                      <span className="text-xs text-slate-400">
                        المسؤول: <strong>{openShift.opened_by_name}</strong>
                      </span>
                    </div>

                    <form onSubmit={handleCloseShift} className="space-y-3">
                      <input
                        type="number"
                        step="0.01"
                        required
                        placeholder={`النقدية الفعلية بعد عدّ الدرج (${settings.currencyLabel})`}
                        value={closingCash}
                        onChange={(e) => setClosingCash(e.target.value)}
                        className="w-full p-3 rounded-xl border border-slate-300 text-sm"
                      />

                      {closingVariancePiasters !== null && (
                        <div
                          className={`p-3 rounded-xl text-xs font-bold flex items-center justify-between ${
                            closingVariancePiasters === 0
                              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                              : closingVariancePiasters > 0
                                ? 'bg-indigo-50 text-indigo-800 border border-indigo-200'
                                : 'bg-rose-50 text-rose-800 border border-rose-200'
                          }`}
                        >
                          <span>نتيجة مطابقة الدرج:</span>
                          <span>
                            {closingVariancePiasters === 0
                              ? 'مطابق 100% (لا يوجد عجز أو زيادة)'
                              : closingVariancePiasters > 0
                                ? `زيادة بالدرج: +${formatMoney(closingVariancePiasters)} ${settings.currencyLabel}`
                                : `عجز بالدرج: ${formatMoney(closingVariancePiasters)} ${settings.currencyLabel}`}
                          </span>
                        </div>
                      )}

                      <input
                        type="text"
                        placeholder="ملاحظات التقفيل (اختياري)"
                        value={closingNotes}
                        onChange={(e) => setClosingNotes(e.target.value)}
                        className="w-full p-3 rounded-xl border border-slate-300 text-sm"
                      />

                      <button
                        type="submit"
                        className="w-full py-3 bg-slate-900 hover:bg-black text-white font-bold text-sm rounded-xl"
                      >
                        اعتماد التقفيل وإغلاق الوردية
                      </button>
                    </form>
                  </div>
                </div>
              </>
            )
          )}
        </div>
      )}

      {/* ========================================================= */}
      {/* التبويب 2: تقارير الأرباح والتحليلات والنواقص              */}
      {/* ========================================================= */}
      {subTab === 'analytics' && (
        <div className="space-y-5">
          {!permissions.canViewFullReports ? (
            <div className="bg-white p-10 rounded-2xl border border-slate-200 text-center max-w-md mx-auto">
              <Lock className="w-10 h-10 text-amber-500 mx-auto mb-2" />
              <p className="font-bold text-slate-800">تقارير الأرباح متاحة للمدير والمالك فقط</p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span>صافي المبيعات</span>
                    <TrendingUp className="w-4 h-4 text-emerald-600" />
                  </div>
                  <p className="text-2xl font-extrabold text-slate-800 mt-1.5">
                    {formatMoney(periodAnalytics.totalRevenue)} {settings.currencyLabel}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-1">
                    كاش: {formatMoney(periodAnalytics.cashRevenue)} | آجل:{' '}
                    {formatMoney(periodAnalytics.creditRevenue)}
                    {periodAnalytics.periodReturnsTotal > 0 &&
                      ` | مرتجع: -${formatMoney(periodAnalytics.periodReturnsTotal)}`}
                  </p>
                </div>

                <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                  <p className="text-xs text-slate-500">صافي تكلفة البضاعة المباعة</p>
                  <p className="text-2xl font-extrabold text-slate-700 mt-1.5">
                    {formatMoney(periodAnalytics.totalCogs)} {settings.currencyLabel}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-1">
                    هامش الربح: {periodAnalytics.marginPercent}%
                  </p>
                </div>

                <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                  <p className="text-xs text-slate-500">مصروفات الفترة</p>
                  <p className="text-2xl font-extrabold text-rose-600 mt-1.5">
                    {formatMoney(periodAnalytics.periodExpenses)} {settings.currencyLabel}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-1">
                    مجمل الربح: {formatMoney(periodAnalytics.grossProfit)}
                  </p>
                </div>

                <div className="bg-emerald-700 text-white p-4 rounded-2xl shadow-sm">
                  <div className="flex items-center justify-between text-xs text-emerald-100">
                    <span>صافي الربح الفعلي</span>
                    <Wallet className="w-4 h-4" />
                  </div>
                  <p className="text-2xl font-extrabold mt-1.5">
                    {formatMoney(periodAnalytics.netProfit)} {settings.currencyLabel}
                  </p>
                  <p className="text-[11px] text-emerald-200 mt-1">بعد خصم التكلفة والمصروفات</p>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* الأصناف الأكثر مبيعاً */}
                <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                  <div className="p-4 border-b border-slate-100 flex items-center justify-between">
                    <span className="font-bold text-slate-800 text-sm">
                      الأصناف الأكثر مبيعاً وربحية
                    </span>
                    <button
                      type="button"
                      onClick={handleExportSalesCsv}
                      className="text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-3 py-1.5 rounded-lg inline-flex items-center gap-1"
                    >
                      <Download className="w-3.5 h-3.5" />
                      تصدير CSV
                    </button>
                  </div>
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="p-3">الصنف</th>
                        <th className="p-3 text-center">الكمية</th>
                        <th className="p-3">المبيعات</th>
                        <th className="p-3">الربح</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {periodAnalytics.topProducts.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="p-8 text-center text-slate-400">
                            لا توجد مبيعات في هذه الفترة
                          </td>
                        </tr>
                      ) : (
                        periodAnalytics.topProducts.map((tp, idx) => (
                          <tr key={idx}>
                            <td className="p-3 font-bold text-slate-800">{tp.name}</td>
                            <td className="p-3 text-center font-bold">{tp.qty}</td>
                            <td className="p-3">{formatMoney(tp.revenue)}</td>
                            <td className="p-3 font-bold text-emerald-600">
                              +{formatMoney(tp.profit)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                {/* تقرير نواقص المخزن */}
                <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                  <div className="p-4 border-b border-slate-100 font-bold text-slate-800 text-sm flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-500" />
                    نواقص المخزن ({periodAnalytics.lowStockProducts.length})
                  </div>
                  <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                    {periodAnalytics.lowStockProducts.length === 0 ? (
                      <p className="p-8 text-center text-xs text-slate-400">
                        جميع الأصناف فوق حد الطلب الآمن
                      </p>
                    ) : (
                      periodAnalytics.lowStockProducts.map((p) => (
                        <div key={p.id} className="p-3 flex items-center justify-between text-xs">
                          <div>
                            <p className="font-bold text-slate-800">{p.name}</p>
                            <p className="text-slate-400">حد الطلب: {p.min_stock}</p>
                          </div>
                          <span className="px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 font-bold border border-amber-200">
                            المتبقي: {periodAnalytics.stockMap[p.id] ?? 0}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ========================================================= */}
      {/* التبويب 3: أرشيف الفواتير والورديات السابقة               */}
      {/* ========================================================= */}
      {subTab === 'archive' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-800 text-sm flex items-center gap-2">
                <Receipt className="w-4 h-4 text-emerald-600" />
                سجل الفواتير
              </span>
              <input
                type="text"
                placeholder="بحث برقم الفاتورة..."
                value={invoiceSearch}
                onChange={(e) => setInvoiceSearch(e.target.value)}
                className="text-xs px-3 py-1.5 border border-slate-300 rounded-xl"
              />
            </div>
            <div className="overflow-x-auto max-h-96">
              <table className="w-full text-xs text-right">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="p-3">الفاتورة</th>
                    <th className="p-3">الوقت</th>
                    <th className="p-3">الدفع</th>
                    <th className="p-3">الإجمالي</th>
                    <th className="p-3 text-center">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleInvoices.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50">
                      <td className="p-3 font-mono font-bold">#{s.id.slice(0, 8).toUpperCase()}</td>
                      <td className="p-3 text-slate-500">
                        {new Date(s.client_created_at).toLocaleString('ar-EG')}
                      </td>
                      <td className="p-3">
                        <span
                          className={`px-2 py-0.5 rounded-full font-semibold ${
                            s.payment_method === 'cash'
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-amber-50 text-amber-700'
                          }`}
                        >
                          {s.payment_method === 'cash' ? 'نقدي' : 'آجل'}
                        </span>
                      </td>
                      <td className="p-3 font-bold">
                        {formatMoney(s.total_piasters)} {settings.currencyLabel}
                      </td>
                      <td className="p-3 text-center">
                        <div className="inline-flex items-center justify-center gap-1.5">
                          {onOpenReturnForSale && (
                            <button
                              type="button"
                              onClick={() => onOpenReturnForSale(s.id)}
                              className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold text-[11px] inline-flex items-center gap-1"
                              title="مرتجع أو استبدال من هذه الفاتورة"
                            >
                              <RotateCcw className="w-3 h-3" />
                              مرتجع
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => triggerReprint(s)}
                            className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700"
                            title="إعادة طباعة الإيصال"
                          >
                            <Printer className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-slate-100 font-bold text-slate-800 text-sm">
              سجل الورديات المغلقة ({closedShiftsArchive.length})
            </div>
            <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
              {closedShiftsArchive.length === 0 ? (
                <p className="p-8 text-center text-xs text-slate-400">لا توجد ورديات مغلقة بعد</p>
              ) : (
                closedShiftsArchive.map((sh) => {
                  const expected = sh.expected_cash_piasters ?? sh.opening_cash_piasters;
                  const actual = sh.actual_cash_piasters ?? 0;
                  const diff = actual - expected;

                  return (
                    <div key={sh.id} className="p-3.5 text-xs space-y-1">
                      <div className="flex justify-between font-bold text-slate-800">
                        <span>{sh.opened_by_name}</span>
                        <span
                          className={
                            diff === 0
                              ? 'text-emerald-600'
                              : diff > 0
                                ? 'text-indigo-600'
                                : 'text-rose-600'
                          }
                        >
                          {diff === 0
                            ? 'مطابق'
                            : diff > 0
                              ? `زيادة +${formatMoney(diff)}`
                              : `عجز ${formatMoney(diff)}`}
                        </span>
                      </div>
                      <p className="text-slate-400">
                        إغلاق: {sh.closed_at ? new Date(sh.closed_at).toLocaleString('ar-EG') : '-'}
                      </p>
                      <p className="text-slate-600">
                        المتوقع: {formatMoney(expected)} | الفعلي: {formatMoney(actual)}
                      </p>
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
        sale={reprintData?.sale ?? null}
        items={reprintData?.items ?? []}
        customerName={reprintData?.customerName}
      />
    </div>
  );
}
