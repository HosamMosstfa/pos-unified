import { useState, useMemo, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Users,
  UserPlus,
  HandCoins,
  FileText,
  Search,
  CheckCircle2,
  AlertTriangle,
  MessageCircle,
  Printer,
  Edit3,
  ChevronDown,
  ChevronUp,
  PlusCircle,
  Wallet,
} from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { enqueueOutbox, flushOutbox } from '../../infrastructure/sync/outboxService';
import { useAuth } from '../auth/auth-context';
import { useSettings } from '../settings/settings-context';
import type { Customer, CustomerLedgerEntry } from '../../core/types';
import { formatMoney, toPiasters } from '../../core/money';

interface CustomersPageProps {
  preselectedCustomerId?: string | null;
}

type CustomerFilter = 'all' | 'indebted' | 'near_limit' | 'settled';

export function CustomersPage({ preselectedCustomerId }: CustomersPageProps) {
  const { storeId, storeName } = useAuth();
  const { settings } = useSettings();

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<CustomerFilter>('all');
  const [sortBy, setSortBy] = useState<'debt_desc' | 'name_asc'>('debt_desc');

  // إضافة عميل جديد
  const [showAddForm, setShowAddForm] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [limit, setLimit] = useState(String(settings.defaultCreditLimit));
  const [notes, setNotes] = useState('');

  // العميل المحدد وإدارته
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>(preselectedCustomerId ?? '');
  const [ledgerAction, setLedgerAction] = useState<'credit' | 'debit'>('credit');
  const [amountInput, setAmountInput] = useState('');
  const [entryNote, setEntryNote] = useState('');
  const [ledgerFilter, setLedgerFilter] = useState<'all' | 'debit' | 'credit'>('all');
  const [expandedSaleId, setExpandedSaleId] = useState<string | null>(null);

  // تعديل بيانات العميل
  const [editingCustomer, setEditingCustomer] = useState(false);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editLimit, setEditLimit] = useState('');
  const [editNotes, setEditNotes] = useState('');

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
  const saleItems = useLiveQuery(
    () => db.sale_items.where('store_id').equals(storeId).toArray(),
    [storeId],
    [],
  );

  const debtByCustomer = useMemo(() => {
    const map: Record<string, number> = {};
    for (const entry of ledger) {
      const delta = entry.type === 'debit' ? entry.amount_piasters : -entry.amount_piasters;
      map[entry.customer_id] = (map[entry.customer_id] ?? 0) + delta;
    }
    return map;
  }, [ledger]);

  const kpis = useMemo(() => {
    let totalReceivables = 0;
    let indebtedCount = 0;
    for (const c of customers) {
      const d = debtByCustomer[c.id] ?? 0;
      if (d > 0) {
        totalReceivables += d;
        indebtedCount++;
      }
    }
    const todayStr = new Date().toISOString().slice(0, 10);
    const todayCollections = ledger
      .filter((l) => l.type === 'credit' && l.created_at.startsWith(todayStr))
      .reduce((sum, l) => sum + l.amount_piasters, 0);

    return { totalReceivables, indebtedCount, todayCollections };
  }, [customers, debtByCustomer, ledger]);

  const filteredCustomers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers
      .filter((c) => {
        const debt = debtByCustomer[c.id] ?? 0;
        if (q && !c.name.toLowerCase().includes(q) && !c.phone.includes(q)) return false;
        if (filter === 'indebted') return debt > 0;
        if (filter === 'settled') return debt <= 0;
        if (filter === 'near_limit') {
          return c.credit_limit_piasters > 0 && debt >= c.credit_limit_piasters * 0.8;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'debt_desc') {
          return (debtByCustomer[b.id] ?? 0) - (debtByCustomer[a.id] ?? 0);
        }
        return a.name.localeCompare(b.name, 'ar');
      });
  }, [customers, debtByCustomer, search, filter, sortBy]);

  const activeCustomer = useMemo(
    () => customers.find((c) => c.id === selectedCustomerId) ?? null,
    [customers, selectedCustomerId],
  );

  const activeCustomerDebt = activeCustomer ? (debtByCustomer[activeCustomer.id] ?? 0) : 0;

  const activeCustomerLedger = useMemo(() => {
    if (!activeCustomer) return [];
    return ledger
      .filter((l) => {
        if (l.customer_id !== activeCustomer.id) return false;
        if (ledgerFilter !== 'all' && l.type !== ledgerFilter) return false;
        return true;
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, [ledger, activeCustomer, ledgerFilter]);

  const handleAddCustomer = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !phone.trim()) return;

    const customer: Customer = {
      id: crypto.randomUUID(),
      store_id: storeId,
      name: name.trim(),
      phone: phone.trim(),
      credit_limit_piasters: toPiasters(limit || 0),
      notes: notes.trim() || undefined,
      created_at: new Date().toISOString(),
    };

    await db.customers.put(customer);
    await enqueueOutbox('customers', customer.id, customer as unknown as Record<string, unknown>);
    void flushOutbox();

    setName('');
    setPhone('');
    setNotes('');
    setShowAddForm(false);
    setSelectedCustomerId(customer.id);
  };

  const startEditCustomer = (c: Customer) => {
    setEditName(c.name);
    setEditPhone(c.phone);
    setEditLimit(String(c.credit_limit_piasters / 100));
    setEditNotes(c.notes ?? '');
    setEditingCustomer(true);
  };

  const handleSaveEditCustomer = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeCustomer || !editName.trim()) return;

    const updated: Customer = {
      ...activeCustomer,
      name: editName.trim(),
      phone: editPhone.trim(),
      credit_limit_piasters: toPiasters(editLimit || 0),
      notes: editNotes.trim() || undefined,
    };

    await db.customers.put(updated);
    await enqueueOutbox('customers', updated.id, updated as unknown as Record<string, unknown>);
    void flushOutbox();
    setEditingCustomer(false);
  };

  const handleRecordLedgerEntry = async (e: FormEvent) => {
    e.preventDefault();
    const amountPiasters = toPiasters(amountInput);
    if (!activeCustomer || amountPiasters <= 0) return;

    const defaultNote =
      ledgerAction === 'credit' ? 'سداد نقدي من العميل' : 'رصيد سابق / قيد مديونية يدوي';

    const entry: CustomerLedgerEntry = {
      id: crypto.randomUUID(),
      store_id: storeId,
      customer_id: activeCustomer.id,
      type: ledgerAction,
      amount_piasters: amountPiasters,
      note: entryNote.trim() || defaultNote,
      created_at: new Date().toISOString(),
    };

    await db.customer_ledger.put(entry);
    await enqueueOutbox('customer_ledger', entry.id, entry as unknown as Record<string, unknown>);
    void flushOutbox();

    setAmountInput('');
    setEntryNote('');
  };

  const handleSettleFullDebt = () => {
    if (activeCustomerDebt <= 0) return;
    setLedgerAction('credit');
    setAmountInput((activeCustomerDebt / 100).toFixed(2));
    setEntryNote('سداد كامل المديونية');
  };

  const handleWhatsAppReminder = (customer: Customer, debtPiasters: number) => {
    const cleanPhone = customer.phone.replace(/\D/g, '');
    const intlPhone = cleanPhone.startsWith('0') ? `2${cleanPhone}` : cleanPhone;
    const displayStore = settings.customStoreName.trim() || storeName;
    const msg = `مرحباً أ/ ${customer.name}، تحية طيبة من ${displayStore}.\nنود تذكيركم بأن إجمالي الرصيد المستحق على حسابكم هو: ${formatMoney(debtPiasters)} ${settings.currencyLabel}.\nشكراً لتعاملكم معنا.`;
    window.open(`https://wa.me/${intlPhone}?text=${encodeURIComponent(msg)}`, '_blank');
  };

  const extractSalePrefix = (noteText: string): string | null => {
    const match = noteText.match(/#([a-zA-Z0-9]{6})/);
    return match ? match[1].toLowerCase() : null;
  };

  return (
    <div className="space-y-5">
      {/* بطاقات ملخص الديون والتحصيل */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">إجمالي الديون بالسوق</p>
            <p className="text-2xl font-extrabold text-rose-600 mt-1">
              {formatMoney(kpis.totalReceivables)}{' '}
              <span className="text-xs font-normal text-slate-500">{settings.currencyLabel}</span>
            </p>
          </div>
          <div className="w-11 h-11 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center">
            <Wallet className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">تحصيلات الآجل اليوم</p>
            <p className="text-2xl font-extrabold text-emerald-600 mt-1">
              {formatMoney(kpis.todayCollections)}{' '}
              <span className="text-xs font-normal text-slate-500">{settings.currencyLabel}</span>
            </p>
          </div>
          <div className="w-11 h-11 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <HandCoins className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">العملاء المسجلون / المدينون</p>
            <p className="text-2xl font-extrabold text-slate-800 mt-1">
              {kpis.indebtedCount}{' '}
              <span className="text-sm font-normal text-slate-400">من {customers.length} عميل</span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowAddForm((prev) => !prev)}
            className="px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm"
          >
            <UserPlus className="w-4 h-4" />
            عميل جديد
          </button>
        </div>
      </div>

      {/* نموذج إضافة عميل جديد (قابل للطي لتوفير المساحة) */}
      {showAddForm && (
        <form
          onSubmit={handleAddCustomer}
          className="bg-white p-5 rounded-2xl border-2 border-emerald-200 shadow-sm space-y-3"
        >
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-slate-800 flex items-center gap-2">
              <UserPlus className="w-5 h-5 text-emerald-600" />
              إضافة عميل آجل جديد
            </h3>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="text-xs text-slate-400 hover:text-slate-600"
            >
              إغلاق
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <input
              type="text"
              required
              placeholder="اسم العميل بالكامل"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="p-3 rounded-xl border border-slate-300 text-sm"
            />
            <input
              type="tel"
              required
              placeholder="رقم الموبايل"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="p-3 rounded-xl border border-slate-300 text-sm"
            />
            <input
              type="number"
              required
              placeholder={`سقف الدين (${settings.currencyLabel})`}
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
              className="p-3 rounded-xl border border-slate-300 text-sm"
            />
            <input
              type="text"
              placeholder="ملاحظة (عنوان / طبيعة التعامل)"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="p-3 rounded-xl border border-slate-300 text-sm"
            />
            <button
              type="submit"
              className="py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl"
            >
              حفظ العميل
            </button>
          </div>
        </form>
      )}

      {/* القسم الرئيسي: جدول العملاء + كشف الحساب التفاعلي */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* قائمة العملاء */}
        <div className="lg:col-span-6 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
          <div className="p-4 border-b border-slate-100 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-800 flex items-center gap-2">
                <Users className="w-5 h-5 text-emerald-600" />
                قائمة العملاء ({filteredCustomers.length})
              </span>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as 'debt_desc' | 'name_asc')}
                className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-slate-50"
              >
                <option value="debt_desc">الترتيب: الأعلى مديونية</option>
                <option value="name_asc">الترتيب: أبجدي</option>
              </select>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="ابحث باسم العميل أو رقم الموبايل..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full pr-9 pl-3 py-2.5 text-sm border border-slate-300 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            {/* أزرار الفلترة السريعة */}
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'all', label: 'الكل' },
                  { id: 'indebted', label: 'عليهم مديونية' },
                  { id: 'near_limit', label: 'قرب/تجاوز الحد' },
                  { id: 'settled', label: 'خالص (0)' },
                ] as { id: CustomerFilter; label: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                    filter === tab.id
                      ? 'bg-slate-800 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="divide-y divide-slate-100 max-h-130 overflow-y-auto">
            {filteredCustomers.length === 0 ? (
              <p className="text-sm text-slate-400 py-12 text-center">
                لا يوجد عملاء مطابقون للبحث
              </p>
            ) : (
              filteredCustomers.map((c) => {
                const debt = debtByCustomer[c.id] ?? 0;
                const isSelected = selectedCustomerId === c.id;
                const ratio =
                  c.credit_limit_piasters > 0
                    ? Math.min(100, Math.round((debt / c.credit_limit_piasters) * 100))
                    : 0;

                return (
                  <div
                    key={c.id}
                    onClick={() => {
                      setSelectedCustomerId(c.id);
                      setEditingCustomer(false);
                    }}
                    className={`p-4 cursor-pointer transition hover:bg-slate-50 ${
                      isSelected ? 'bg-emerald-50/70 border-r-4 border-emerald-600' : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-bold text-slate-800 text-sm">{c.name}</p>
                        <p className="text-xs text-slate-500 mt-0.5">{c.phone}</p>
                        {c.notes && <p className="text-[11px] text-slate-400 mt-0.5">{c.notes}</p>}
                      </div>
                      <div className="text-left">
                        <p
                          className={`font-extrabold text-base ${
                            debt > 0 ? 'text-rose-600' : 'text-emerald-600'
                          }`}
                        >
                          {formatMoney(debt)} {settings.currencyLabel}
                        </p>
                        <p className="text-[11px] text-slate-400">
                          الحد: {formatMoney(c.credit_limit_piasters)}
                        </p>
                      </div>
                    </div>

                    {debt > 0 && c.credit_limit_piasters > 0 && (
                      <div className="mt-2.5">
                        <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              ratio >= 90
                                ? 'bg-rose-600'
                                : ratio >= 75
                                  ? 'bg-amber-500'
                                  : 'bg-emerald-500'
                            }`}
                            style={{ width: `${ratio}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* لوحة كشف الحساب والتحصيل التفصيلية */}
        <div className="lg:col-span-6 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
          {!activeCustomer ? (
            <div className="py-20 text-center text-slate-400">
              <FileText className="w-12 h-12 mx-auto mb-2 opacity-40" />
              <p className="text-sm font-semibold">
                اختر عميلاً من القائمة لعرض كشف الحساب والتحصيل
              </p>
            </div>
          ) : (
            <>
              {/* رأس بطاقة العميل */}
              <div className="pb-3 border-b border-slate-100 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-extrabold text-lg text-slate-800">{activeCustomer.name}</h3>
                    <button
                      type="button"
                      onClick={() => startEditCustomer(activeCustomer)}
                      className="text-slate-400 hover:text-slate-700 p-1 rounded-lg"
                      title="تعديل بيانات العميل وسقف الدين"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                  </div>
                  <p className="text-xs text-slate-500">{activeCustomer.phone}</p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleWhatsAppReminder(activeCustomer, activeCustomerDebt)}
                    className="px-3 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-bold flex items-center gap-1.5 border border-emerald-200"
                  >
                    <MessageCircle className="w-4 h-4" />
                    تذكير واتساب
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold flex items-center gap-1.5"
                  >
                    <Printer className="w-4 h-4" />
                    طباعة الكشف
                  </button>
                </div>
              </div>

              {/* نموذج تعديل بيانات العميل */}
              {editingCustomer && (
                <form
                  onSubmit={handleSaveEditCustomer}
                  className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5"
                >
                  <p className="text-xs font-bold text-slate-700">
                    تعديل بيانات العميل وسقف الائتمان
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      required
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="p-2 text-xs rounded-lg border border-slate-300 bg-white"
                      placeholder="الاسم"
                    />
                    <input
                      type="tel"
                      required
                      value={editPhone}
                      onChange={(e) => setEditPhone(e.target.value)}
                      className="p-2 text-xs rounded-lg border border-slate-300 bg-white"
                      placeholder="الموبايل"
                    />
                    <input
                      type="number"
                      required
                      value={editLimit}
                      onChange={(e) => setEditLimit(e.target.value)}
                      className="p-2 text-xs rounded-lg border border-slate-300 bg-white"
                      placeholder="سقف الدين"
                    />
                    <input
                      type="text"
                      value={editNotes}
                      onChange={(e) => setEditNotes(e.target.value)}
                      className="p-2 text-xs rounded-lg border border-slate-300 bg-white"
                      placeholder="ملاحظات"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingCustomer(false)}
                      className="px-3 py-1.5 text-xs text-slate-600"
                    >
                      إلغاء
                    </button>
                    <button
                      type="submit"
                      className="px-4 py-1.5 text-xs font-bold bg-slate-800 text-white rounded-lg"
                    >
                      حفظ التعديلات
                    </button>
                  </div>
                </form>
              )}

              {/* شريط المديونية وسقف الدين */}
              <div className="p-4 rounded-xl bg-slate-900 text-white flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs text-slate-400">المديونية الحالية المستحقة</p>
                  <p className="text-2xl font-extrabold mt-0.5">
                    {formatMoney(activeCustomerDebt)}{' '}
                    <span className="text-xs font-normal text-slate-300">
                      {settings.currencyLabel}
                    </span>
                  </p>
                </div>
                <div className="text-left">
                  <p className="text-xs text-slate-400">المتاح من سقف الدين</p>
                  <p className="text-sm font-bold text-emerald-400 mt-0.5">
                    {formatMoney(
                      Math.max(0, activeCustomer.credit_limit_piasters - activeCustomerDebt),
                    )}{' '}
                    {settings.currencyLabel}
                  </p>
                </div>
              </div>

              {/* نموذج تسجيل سداد أو قيد مديونية */}
              <form
                onSubmit={handleRecordLedgerEntry}
                className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => setLedgerAction('credit')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 ${
                        ledgerAction === 'credit'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-white text-slate-600 border border-slate-300'
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      تسجيل سداد (قبض)
                    </button>
                    <button
                      type="button"
                      onClick={() => setLedgerAction('debit')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 ${
                        ledgerAction === 'debit'
                          ? 'bg-rose-600 text-white'
                          : 'bg-white text-slate-600 border border-slate-300'
                      }`}
                    >
                      <PlusCircle className="w-3.5 h-3.5" />
                      إضافة رصيد سابق
                    </button>
                  </div>

                  {activeCustomerDebt > 0 && (
                    <button
                      type="button"
                      onClick={handleSettleFullDebt}
                      className="text-xs font-bold text-indigo-600 hover:underline"
                    >
                      سداد كامل المديونية ({formatMoney(activeCustomerDebt)})
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="number"
                    step="0.01"
                    required
                    placeholder={`المبلغ (${settings.currencyLabel})`}
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    className="p-2.5 rounded-xl border border-slate-300 bg-white text-sm"
                  />
                  <input
                    type="text"
                    placeholder="بيان / ملاحظة (اختياري)"
                    value={entryNote}
                    onChange={(e) => setEntryNote(e.target.value)}
                    className="p-2.5 rounded-xl border border-slate-300 bg-white text-sm"
                  />
                  <button
                    type="submit"
                    className={`py-2.5 px-4 rounded-xl text-white font-bold text-xs ${
                      ledgerAction === 'credit'
                        ? 'bg-emerald-600 hover:bg-emerald-700'
                        : 'bg-rose-600 hover:bg-rose-700'
                    }`}
                  >
                    {ledgerAction === 'credit' ? 'اعتماد السداد' : 'إضافة للحساب'}
                  </button>
                </div>
              </form>

              {/* فلتر حركات كشف الحساب */}
              <div className="flex items-center justify-between pt-1">
                <span className="text-xs font-bold text-slate-600">سجل الحركات والفواتير</span>
                <div className="flex gap-1">
                  {(
                    [
                      { id: 'all', label: 'الكل' },
                      { id: 'debit', label: 'مسحوبات آجل' },
                      { id: 'credit', label: 'سدادات' },
                    ] as { id: 'all' | 'debit' | 'credit'; label: string }[]
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setLedgerFilter(f.id)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
                        ledgerFilter === f.id
                          ? 'bg-slate-800 text-white'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* قائمة الحركات مع إمكانية فتح تفاصيل الفاتورة */}
              <div className="space-y-2 max-h-72 overflow-y-auto pl-1">
                {activeCustomerLedger.length === 0 ? (
                  <p className="text-xs text-slate-400 py-8 text-center">لا توجد حركات مسجلة</p>
                ) : (
                  activeCustomerLedger.map((entry) => {
                    const salePrefix = extractSalePrefix(entry.note);
                    const matchingItems = salePrefix
                      ? saleItems.filter((si) => si.sale_id.toLowerCase().startsWith(salePrefix))
                      : [];
                    const isExpanded = expandedSaleId === entry.id;

                    return (
                      <div
                        key={entry.id}
                        className="p-3 rounded-xl border border-slate-200/80 bg-slate-50/70 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <div>
                            <p className="font-bold text-slate-800 flex items-center gap-1.5">
                              {entry.note}
                              {matchingItems.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => setExpandedSaleId(isExpanded ? null : entry.id)}
                                  className="text-indigo-600 hover:underline inline-flex items-center gap-0.5 text-[11px]"
                                >
                                  (الأصناف)
                                  {isExpanded ? (
                                    <ChevronUp className="w-3.5 h-3.5" />
                                  ) : (
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              )}
                            </p>
                            <p className="text-slate-400 mt-0.5">
                              {new Date(entry.created_at).toLocaleString('ar-EG')}
                            </p>
                          </div>
                          <span
                            className={`font-extrabold text-sm ${
                              entry.type === 'debit' ? 'text-rose-600' : 'text-emerald-600'
                            }`}
                          >
                            {entry.type === 'debit' ? '+' : '-'}
                            {formatMoney(entry.amount_piasters)} {settings.currencyLabel}
                          </span>
                        </div>

                        {isExpanded && matchingItems.length > 0 && (
                          <div className="mt-2 pt-2 border-t border-slate-200 space-y-1 text-[11px] text-slate-600">
                            {matchingItems.map((si) => (
                              <div key={si.id} className="flex justify-between">
                                <span>
                                  {si.product_name} × {si.qty}
                                </span>
                                <span className="font-semibold">
                                  {formatMoney(si.price_piasters * si.qty)} {settings.currencyLabel}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              {activeCustomerDebt > activeCustomer.credit_limit_piasters && (
                <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
                  <span>تنبيه: العميل متجاوز لسقف الائتمان المسموح به حالياً.</span>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
