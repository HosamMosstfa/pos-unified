import { useState, useMemo, type FormEvent } from 'react';
import Dexie from 'dexie';
import { useLiveQuery } from 'dexie-react-hooks';
import { Users, UserPlus, Search, Banknote, Receipt, CheckCircle2, X } from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { getAllCustomersDebtSummary } from '../../infrastructure/db/aggregators';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import { usePaginatedDexie } from '../../shared/hooks/usePaginatedQuery';
import { PaginationBar } from '../../shared/components/PaginationBar';
import { useAuth } from '../auth/auth-context';
import { useSettings } from '../settings/settings-context';
import type { Customer, CustomerLedgerEntry, Payment } from '../../core/types';
import { formatMoney, toPiasters } from '../../core/money';

interface CustomersPageProps {
  preselectedCustomerId?: string | null;
}

export function CustomersPage({ preselectedCustomerId }: CustomersPageProps) {
  const { storeId } = useAuth();
  const { settings } = useSettings();

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState(preselectedCustomerId ?? '');
  const [prevPreselectedId, setPrevPreselectedId] = useState(preselectedCustomerId);

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newLimitInput, setNewLimitInput] = useState(String(settings.defaultCreditLimit || 1000));
  const [newNotes, setNewNotes] = useState('');

  const [payAmountInput, setPayAmountInput] = useState('');
  const [payNote, setPayNote] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  if (preselectedCustomerId !== prevPreselectedId) {
    setPrevPreselectedId(preselectedCustomerId);
    if (preselectedCustomerId) {
      setSelectedCustomerId(preselectedCustomerId);
    }
  }

  // 1. Pagination مفهرس لقائمة العملاء
  const paginatedCustomers = usePaginatedDexie<Customer>({
    pageSize: 12,
    searchQuery,
    deps: [storeId],
    countTotal: () => db.customers.where('store_id').equals(storeId).count(),
    queryPage: (offset, limit) =>
      db.customers
        .where('[store_id+name]')
        .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
        .offset(offset)
        .limit(limit)
        .toArray(),
    searchItems: (q) => {
      const lower = q.toLowerCase();
      return db.customers
        .where('store_id')
        .equals(storeId)
        .filter((c) => c.name.toLowerCase().includes(lower) || c.phone.includes(lower))
        .toArray();
    },
  });

  // 2. ملخص المديونيات عبر مؤشر خفيف
  const debtSummary = useLiveQuery(() => getAllCustomersDebtSummary(storeId), [storeId], {
    debtByCustomer: {} as Record<string, number>,
    totalReceivables: 0,
  });

  const effectiveCustomerId = useMemo(() => {
    if (selectedCustomerId) return selectedCustomerId;
    return paginatedCustomers.items[0]?.id ?? '';
  }, [selectedCustomerId, paginatedCustomers.items]);

  const activeCustomer = useLiveQuery(
    () => (effectiveCustomerId ? db.customers.get(effectiveCustomerId) : undefined),
    [effectiveCustomerId],
  );

  const activeDebt = activeCustomer ? (debtSummary.debtByCustomer[activeCustomer.id] ?? 0) : 0;

  // 3. Pagination مفهرس لكشف حساب العميل المختار فقط
  const paginatedLedger = usePaginatedDexie<CustomerLedgerEntry>({
    pageSize: 15,
    deps: [storeId, effectiveCustomerId],
    countTotal: () =>
      effectiveCustomerId
        ? db.customer_ledger
            .where('[store_id+customer_id+created_at]')
            .between(
              [storeId, effectiveCustomerId, Dexie.minKey],
              [storeId, effectiveCustomerId, Dexie.maxKey],
            )
            .count()
        : Promise.resolve(0),
    queryPage: (offset, limit) =>
      effectiveCustomerId
        ? db.customer_ledger
            .where('[store_id+customer_id+created_at]')
            .between(
              [storeId, effectiveCustomerId, Dexie.minKey],
              [storeId, effectiveCustomerId, Dexie.maxKey],
            )
            .reverse()
            .offset(offset)
            .limit(limit)
            .toArray()
        : Promise.resolve([] as CustomerLedgerEntry[]),
  });

  const handleAddCustomer = async (e: FormEvent) => {
    e.preventDefault();
    const cleanName = newName.trim();
    if (!cleanName) return;

    const customer: Customer = {
      id: crypto.randomUUID(),
      store_id: storeId,
      name: cleanName,
      phone: newPhone.trim(),
      credit_limit_piasters: Math.max(0, toPiasters(newLimitInput || 0)),
      notes: newNotes.trim() || undefined,
      created_at: new Date().toISOString(),
    };

    await db.customers.put(customer);
    await enqueueOutbox('customers', customer.id, customer as unknown as Record<string, unknown>);
    void flushOutbox(false);

    setSelectedCustomerId(customer.id);
    setNewName('');
    setNewPhone('');
    setNewNotes('');
    setAddModalOpen(false);
    setFeedback(`تم إضافة العميل (${customer.name}) بنجاح`);
  };

  const handleCollectPayment = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeCustomer) return;

    const amountPiasters = toPiasters(payAmountInput);
    if (amountPiasters <= 0) return;

    const now = new Date().toISOString();
    const entry: CustomerLedgerEntry = {
      id: crypto.randomUUID(),
      store_id: storeId,
      customer_id: activeCustomer.id,
      type: 'credit',
      amount_piasters: amountPiasters,
      note: payNote.trim() || `تحصيل نقدي من العميل (${activeCustomer.name})`,
      created_at: now,
    };

    const payment: Payment = {
      id: crypto.randomUUID(),
      store_id: storeId,
      sale_id: null,
      customer_id: activeCustomer.id,
      amount_piasters: amountPiasters,
      method: 'cash',
      created_at: now,
    };

    await db.transaction('rw', [db.customer_ledger, db.payments, db.outbox], async () => {
      await db.customer_ledger.put(entry);
      await db.payments.put(payment);
      await enqueueOutbox('customer_ledger', entry.id, entry as unknown as Record<string, unknown>);
      await enqueueOutbox('payments', payment.id, payment as unknown as Record<string, unknown>);
    });

    void flushOutbox(false);
    setPayAmountInput('');
    setPayNote('');
    setFeedback(
      `تم تحصيل ${formatMoney(amountPiasters)} ${settings.currencyLabel} من (${activeCustomer.name})`,
    );
  };

  return (
    <div className="space-y-5">
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs text-slate-500">إجمالي المستحقات لدى العملاء (الآجل)</p>
          <p className="text-2xl font-extrabold text-amber-600">
            {formatMoney(debtSummary.totalReceivables)} {settings.currencyLabel}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setAddModalOpen(true)}
          className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5"
        >
          <UserPlus className="w-4 h-4" />
          عميل جديد
        </button>
      </div>

      {feedback && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          <span>{feedback}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-4 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
          <div className="p-4 border-b border-slate-100 space-y-2.5">
            <h3 className="font-bold text-slate-800 text-sm flex items-center gap-2">
              <Users className="w-4 h-4 text-emerald-600" />
              العملاء ({paginatedCustomers.totalItems})
            </h3>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  paginatedCustomers.setPage(1);
                }}
                placeholder="بحث بالاسم أو رقم الهاتف..."
                className="w-full pr-9 pl-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="divide-y divide-slate-100 flex-1 overflow-y-auto">
            {paginatedCustomers.items.map((c) => {
              const debt = debtSummary.debtByCustomer[c.id] ?? 0;
              const isSelected = c.id === effectiveCustomerId;

              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setSelectedCustomerId(c.id);
                    paginatedLedger.setPage(1);
                  }}
                  style={{ contentVisibility: 'auto' }}
                  className={`w-full text-right p-3.5 transition hover:bg-slate-50 flex items-center justify-between ${
                    isSelected ? 'bg-emerald-50/70 border-r-4 border-emerald-600' : ''
                  }`}
                >
                  <div>
                    <p className="font-bold text-xs text-slate-800">{c.name}</p>
                    <p className="text-[0.7rem] text-slate-400">{c.phone || 'بدون هاتف'}</p>
                  </div>
                  <span
                    className={`text-xs font-extrabold ${
                      debt > 0 ? 'text-amber-600' : 'text-emerald-700'
                    }`}
                  >
                    {formatMoney(Math.max(0, debt))} {settings.currencyLabel}
                  </span>
                </button>
              );
            })}
          </div>

          <PaginationBar
            compact
            page={paginatedCustomers.page}
            totalPages={paginatedCustomers.totalPages}
            totalItems={paginatedCustomers.totalItems}
            pageSize={paginatedCustomers.pageSize}
            onPageChange={paginatedCustomers.setPage}
          />
        </div>

        <div className="lg:col-span-8 space-y-5">
          {!activeCustomer ? (
            <div className="bg-white p-16 rounded-2xl border border-slate-200 text-center text-slate-400 text-sm">
              اختر عميلاً لعرض كشف حسابه
            </div>
          ) : (
            <>
              <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h3 className="font-extrabold text-base text-slate-800">{activeCustomer.name}</h3>
                  <p className="text-xs text-slate-500">
                    سقف الائتمان: {formatMoney(activeCustomer.credit_limit_piasters)}{' '}
                    {settings.currencyLabel}
                  </p>
                </div>

                <div className="bg-slate-900 text-white px-4 py-3 rounded-xl">
                  <span className="text-[0.7rem] text-slate-300 block">المديونية الحالية</span>
                  <span className="text-xl font-extrabold text-amber-400">
                    {formatMoney(Math.max(0, activeDebt))} {settings.currencyLabel}
                  </span>
                </div>
              </div>

              <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm space-y-2.5">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-xs text-slate-800">تسجيل تحصيل دفعة من العميل</h4>
                  {activeDebt > 0 && (
                    <button
                      type="button"
                      onClick={() => setPayAmountInput((activeDebt / 100).toFixed(2))}
                      className="text-xs font-bold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-lg"
                    >
                      تحصيل كامل المديونية ({formatMoney(activeDebt)})
                    </button>
                  )}
                </div>

                <form
                  onSubmit={handleCollectPayment}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2"
                >
                  <input
                    type="number"
                    step="0.01"
                    required
                    placeholder={`المبلغ (${settings.currencyLabel})`}
                    value={payAmountInput}
                    onChange={(e) => setPayAmountInput(e.target.value)}
                    className="sm:col-span-4 p-2.5 rounded-xl border border-slate-300 text-xs"
                  />
                  <input
                    type="text"
                    placeholder="ملاحظة..."
                    value={payNote}
                    onChange={(e) => setPayNote(e.target.value)}
                    className="sm:col-span-5 p-2.5 rounded-xl border border-slate-300 text-xs"
                  />
                  <button
                    type="submit"
                    className="sm:col-span-3 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl flex items-center justify-center gap-1"
                  >
                    <Banknote className="w-4 h-4" />
                    تحصيل
                  </button>
                </form>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                <div className="p-4 border-b border-slate-100 font-bold text-sm text-slate-800 flex items-center gap-2">
                  <Receipt className="w-4 h-4 text-slate-600" />
                  كشف حساب العميل ({paginatedLedger.totalItems})
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full min-w-160 text-xs md:text-sm text-right">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="p-3">التاريخ</th>
                        <th className="p-3">النوع</th>
                        <th className="p-3">البيان</th>
                        <th className="p-3">المبلغ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paginatedLedger.items.map((entry) => (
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
                              {entry.type === 'debit' ? 'فاتورة آجلة' : 'سداد / مرتجع'}
                            </span>
                          </td>
                          <td className="p-3 text-slate-700">{entry.note}</td>
                          <td
                            className={`p-3 font-extrabold ${
                              entry.type === 'debit' ? 'text-amber-600' : 'text-emerald-700'
                            }`}
                          >
                            {entry.type === 'debit' ? '+' : '-'}
                            {formatMoney(entry.amount_piasters)} {settings.currencyLabel}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <PaginationBar
                  page={paginatedLedger.page}
                  totalPages={paginatedLedger.totalPages}
                  totalItems={paginatedLedger.totalItems}
                  pageSize={paginatedLedger.pageSize}
                  onPageChange={paginatedLedger.setPage}
                  onPageSizeChange={paginatedLedger.setPageSize}
                />
              </div>
            </>
          )}
        </div>
      </div>

      {addModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 max-h-[92dvh] overflow-y-auto custom-scrollbar shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-extrabold text-slate-800">إضافة عميل جديد</h3>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="text-slate-400"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleAddCustomer} className="space-y-3 text-xs">
              <input
                type="text"
                required
                placeholder="اسم العميل *"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="w-full p-3 rounded-xl border border-slate-300"
              />
              <input
                type="tel"
                placeholder="رقم الهاتف"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                className="w-full p-3 rounded-xl border border-slate-300"
              />
              <input
                type="number"
                step="0.01"
                placeholder={`سقف الائتمان (${settings.currencyLabel})`}
                value={newLimitInput}
                onChange={(e) => setNewLimitInput(e.target.value)}
                className="w-full p-3 rounded-xl border border-slate-300"
              />
              <input
                type="text"
                placeholder="ملاحظات"
                value={newNotes}
                onChange={(e) => setNewNotes(e.target.value)}
                className="w-full p-3 rounded-xl border border-slate-300"
              />
              <button
                type="submit"
                className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm"
              >
                حفظ بيانات العميل
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
