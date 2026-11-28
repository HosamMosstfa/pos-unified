import { useState, useEffect, type ChangeEvent, type FormEvent } from 'react';
import Dexie from 'dexie';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Settings,
  X,
  Store,
  Sliders,
  DatabaseBackup,
  Download,
  Upload,
  RotateCcw,
  Keyboard,
  ShieldAlert,
  KeyRound,
  Building2,
  UserPlus,
} from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { supabase, isSupabaseConfigured } from '../../infrastructure/supabase/client';
import {
  hashPin,
  checkManagerPin,
  describePinFailure,
  isPinConfigured,
  validateNewPin,
  recordAuditLog,
} from '../../core/security';
import { downloadCsvFile } from '../../core/exportCsv';
import { formatMoney } from '../../core/money';
import type { AuditLog, CurrencyCode, UserRole } from '../../core/types';
import { useAuth } from '../../features/auth/auth-context';
import { useSettings } from '../../features/settings/settings-context';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
}

interface StoreStaffMember {
  member_id: string;
  user_id: string;
  email: string;
  role: UserRole;
  created_at: string;
}

async function fetchStoreMembers(storeId: string): Promise<StoreStaffMember[]> {
  if (!isSupabaseConfigured || !supabase || !storeId || !navigator.onLine) {
    return [];
  }
  const { data, error } = await supabase.rpc('get_store_members', { p_store_id: storeId });
  if (error || !Array.isArray(data)) return [];
  return data as StoreStaffMember[];
}

export function SettingsModal({ open, onClose }: SettingsModalProps) {
  const { storeId, role, userName, memberships, refreshMemberships } = useAuth();
  const { settings, updateSettings, resetSettings, exportBackupJson, importBackupJson } =
    useSettings();
  const [tab, setTab] = useState<'store' | 'ux' | 'team' | 'security' | 'backup'>('store');
  const [backupMsg, setBackupMsg] = useState<string | null>(null);

  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [pinStatus, setPinStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const [staffList, setStaffList] = useState<StoreStaffMember[]>([]);
  const [staffEmail, setStaffEmail] = useState('');
  const [staffRole, setStaffRole] = useState<UserRole>('cashier');
  const [newBranchName, setNewBranchName] = useState('');
  const [teamMsg, setTeamMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!open || tab !== 'team' || role !== 'owner') return;
    let cancelled = false;

    void fetchStoreMembers(storeId).then((members) => {
      if (!cancelled) setStaffList(members);
    });

    return () => {
      cancelled = true;
    };
  }, [open, tab, role, storeId]);

  const recentAudits = useLiveQuery<AuditLog[], AuditLog[]>(
    async (): Promise<AuditLog[]> => {
      if (!open || tab !== 'security') return [];
      return db.audit_logs
        .where('[store_id+created_at]')
        .between([storeId, Dexie.minKey], [storeId, Dexie.maxKey])
        .reverse()
        .limit(30)
        .toArray();
    },
    [open, tab, storeId],
    [],
  );

  if (!open) return null;

  const handleCurrencyChange = (nextCode: CurrencyCode) => {
    if (nextCode === 'SAR') {
      updateSettings({
        currencyCode: 'SAR',
        currencyLabel: 'ر.س',
        vatPercent: settings.vatPercent === 0 ? 15 : settings.vatPercent,
      });
    } else {
      updateSettings({
        currencyCode: 'EGP',
        currencyLabel: 'ج.م',
      });
    }
  };

  const handleChangePin = async (e: FormEvent) => {
    e.preventDefault();
    if (role === 'cashier') {
      setPinStatus({ ok: false, text: 'تغيير رمز PIN متاح للمدير أو صاحب المحل فقط' });
      return;
    }
    const weak = validateNewPin(newPin);
    if (weak) {
      setPinStatus({ ok: false, text: weak });
      return;
    }
    if (isPinConfigured(settings.managerPinHash)) {
      const check = await checkManagerPin(currentPin, settings.managerPinHash);
      if (!check.ok) {
        setPinStatus({ ok: false, text: describePinFailure(check) });
        return;
      }
    }
    const nextHash = await hashPin(newPin.trim());
    updateSettings({ managerPinHash: nextHash });
    await recordAuditLog({
      storeId,
      actorRole: role,
      actorName: userName,
      action: 'settings_change',
      details: 'تم تغيير رمز الأمان (Manager PIN)',
    });
    setCurrentPin('');
    setNewPin('');
    setPinStatus({ ok: true, text: 'تم تحديث رمز PIN ومزامنته بنجاح!' });
  };

  const handleAddStaff = async (e: FormEvent) => {
    e.preventDefault();
    if (!supabase || !storeId) return;
    setTeamMsg(null);
    const { error } = await supabase.rpc('assign_store_member_by_email', {
      p_store_id: storeId,
      p_email: staffEmail.trim(),
      p_role: staffRole,
    });
    if (error) {
      setTeamMsg({ ok: false, text: error.message });
      return;
    }
    setStaffEmail('');
    setTeamMsg({ ok: true, text: 'تم حفظ صلاحية الموظف بنجاح' });
    const updatedMembers = await fetchStoreMembers(storeId);
    setStaffList(updatedMembers);
  };

  const handleCreateBranch = async (e: FormEvent) => {
    e.preventDefault();
    if (!supabase || !storeId || !newBranchName.trim()) return;
    setTeamMsg(null);
    const { error } = await supabase.rpc('create_store_branch', {
      p_parent_store_id: storeId,
      p_branch_name: newBranchName.trim(),
    });
    if (error) {
      setTeamMsg({ ok: false, text: error.message });
      return;
    }
    setNewBranchName('');
    setTeamMsg({ ok: true, text: 'تم إنشاء الفرع الجديد ويمكنك التبديل إليه من الشريط العلوي' });
    await refreshMemberships();
  };

  const handleExportSalesCsv = async () => {
    const sales = await db.sales.where('store_id').equals(storeId).toArray();
    downloadCsvFile(
      `sales-report-${new Date().toISOString().slice(0, 10)}.csv`,
      ['رقم الفاتورة', 'التاريخ', 'طريقة الدفع', 'الإجمالي الفرعي', 'الخصم', 'الضريبة', 'الصافي'],
      sales.map((s) => [
        s.invoice_no ?? s.id.slice(0, 8),
        new Date(s.client_created_at).toLocaleString('ar-EG'),
        s.payment_method,
        formatMoney(s.subtotal_piasters, settings.currencyCode),
        formatMoney(s.discount_piasters, settings.currencyCode),
        formatMoney(s.vat_piasters ?? 0, settings.currencyCode),
        formatMoney(s.total_piasters, settings.currencyCode),
      ]),
    );
  };

  const handleRestore = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const res = await importBackupJson(file);
    if (res.ok) {
      await recordAuditLog({
        storeId,
        actorRole: role,
        actorName: userName,
        action: 'backup_restore',
        details: `استعادة نسخة احتياطية من الملف (${file.name})`,
      });
    }
    setBackupMsg(res.message);
    e.target.value = '';
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-2xl max-w-2xl w-full shadow-2xl border border-slate-200 max-h-[92dvh] overflow-y-auto custom-scrollbar">
        <div className="p-4 border-b border-slate-100 flex items-center justify-between">
          <h3 className="font-extrabold text-slate-800 flex items-center gap-2">
            <Settings className="w-5 h-5 text-emerald-600" />
            تخصيص المتجر والضرائب والأمان
          </h3>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-4 pt-3 border-b border-slate-100 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setTab('store')}
            className={`px-3 py-2 rounded-t-xl text-xs font-bold flex items-center gap-1.5 border-b-2 ${
              tab === 'store'
                ? 'border-emerald-600 text-emerald-700 bg-emerald-50/50'
                : 'border-transparent text-slate-500'
            }`}
          >
            <Store className="w-4 h-4" />
            المتجر والعملة والضريبة
          </button>
          <button
            type="button"
            onClick={() => setTab('ux')}
            className={`px-3 py-2 rounded-t-xl text-xs font-bold flex items-center gap-1.5 border-b-2 ${
              tab === 'ux'
                ? 'border-emerald-600 text-emerald-700 bg-emerald-50/50'
                : 'border-transparent text-slate-500'
            }`}
          >
            <Sliders className="w-4 h-4" />
            الكاشير والميزان
          </button>
          {role === 'owner' && (
            <button
              type="button"
              onClick={() => setTab('team')}
              className={`px-3 py-2 rounded-t-xl text-xs font-bold flex items-center gap-1.5 border-b-2 ${
                tab === 'team'
                  ? 'border-emerald-600 text-emerald-700 bg-emerald-50/50'
                  : 'border-transparent text-slate-500'
              }`}
            >
              <Building2 className="w-4 h-4" />
              الفروع والموظفين
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab('security')}
            className={`px-3 py-2 rounded-t-xl text-xs font-bold flex items-center gap-1.5 border-b-2 ${
              tab === 'security'
                ? 'border-emerald-600 text-emerald-700 bg-emerald-50/50'
                : 'border-transparent text-slate-500'
            }`}
          >
            <ShieldAlert className="w-4 h-4" />
            الحوكمة والرقابة
          </button>
          <button
            type="button"
            onClick={() => setTab('backup')}
            className={`px-3 py-2 rounded-t-xl text-xs font-bold flex items-center gap-1.5 border-b-2 ${
              tab === 'backup'
                ? 'border-emerald-600 text-emerald-700 bg-emerald-50/50'
                : 'border-transparent text-slate-500'
            }`}
          >
            <DatabaseBackup className="w-4 h-4" />
            النسخ والتصدير
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-112 overflow-y-auto text-sm">
          {tab === 'store' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-slate-600 block mb-1">اسم المتجر</label>
                  <input
                    type="text"
                    placeholder="سوبر ماركت البركة"
                    value={settings.customStoreName}
                    onChange={(e) => updateSettings({ customStoreName: e.target.value })}
                    className="w-full p-2.5 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-600 block mb-1">
                    العملة ونظام الكسور
                  </label>
                  <select
                    value={settings.currencyCode}
                    onChange={(e) => handleCurrencyChange(e.target.value as CurrencyCode)}
                    className="w-full p-2.5 rounded-xl border border-slate-300 text-sm bg-white font-bold"
                  >
                    <option value="EGP">جنيه مصري (ج.م) — ربع ونصف جنيه فقط</option>
                    <option value="SAR">ريال سعودي (ر.س) — بالهللات (0.01)</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-600 block mb-1">
                    هاتف المتجر (للفاتورة)
                  </label>
                  <input
                    type="text"
                    value={settings.storePhone}
                    onChange={(e) => updateSettings({ storePhone: e.target.value })}
                    className="w-full p-2.5 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-600 block mb-1">
                    سقف الدين الافتراضي للعميل الجديد
                  </label>
                  <input
                    type="number"
                    value={settings.defaultCreditLimit}
                    onChange={(e) =>
                      updateSettings({ defaultCreditLimit: Number(e.target.value) || 0 })
                    }
                    className="w-full p-2.5 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <p className="text-xs font-extrabold text-slate-800">
                  إعدادات الفاتورة الضريبية ورمز الاستجابة السريع (ZATCA TLV QR)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="text-[0.7rem] font-bold text-slate-600 block mb-1">
                      الرقم الضريبي للمنشأة
                    </label>
                    <input
                      type="text"
                      placeholder="300000000000003"
                      value={settings.taxNumber}
                      onChange={(e) => updateSettings({ taxNumber: e.target.value.trim() })}
                      className="w-full p-2 rounded-lg border border-slate-300 bg-white font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[0.7rem] font-bold text-slate-600 block mb-1">
                      نسبة الضريبة % (0 للإعفاء)
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      max="100"
                      value={settings.vatPercent}
                      onChange={(e) =>
                        updateSettings({ vatPercent: Math.max(0, Number(e.target.value) || 0) })
                      }
                      className="w-full p-2 rounded-lg border border-slate-300 bg-white text-xs font-bold"
                    />
                  </div>
                  <div>
                    <label className="text-[0.7rem] font-bold text-slate-600 block mb-1">
                      طريقة احتساب الضريبة
                    </label>
                    <select
                      value={settings.vatIncludedInPrice ? 'included' : 'added'}
                      onChange={(e) =>
                        updateSettings({ vatIncludedInPrice: e.target.value === 'included' })
                      }
                      className="w-full p-2 rounded-lg border border-slate-300 bg-white text-xs"
                    >
                      <option value="included">الأسعار شاملة الضريبة</option>
                      <option value="added">تُضاف الضريبة على الإجمالي</option>
                    </select>
                  </div>
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-slate-600 block mb-1">عنوان المتجر</label>
                <input
                  type="text"
                  value={settings.storeAddress}
                  onChange={(e) => updateSettings({ storeAddress: e.target.value })}
                  className="w-full p-2.5 rounded-xl border border-slate-300 text-sm"
                />
              </div>

              <div>
                <label className="text-xs font-bold text-slate-600 block mb-1">
                  رسالة تذييل الإيصال المطبوع (80mm)
                </label>
                <input
                  type="text"
                  value={settings.receiptFooter}
                  onChange={(e) => updateSettings({ receiptFooter: e.target.value })}
                  className="w-full p-2.5 rounded-xl border border-slate-300 text-sm"
                />
              </div>
            </div>
          )}

          {tab === 'ux' && (
            <div className="space-y-3">
              <label className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                <div>
                  <p className="font-bold text-slate-800 text-xs">
                    تطبيق سعر الجملة تلقائياً عند بلوغ الحد الأدنى للكمية
                  </p>
                  <p className="text-[0.7rem] text-slate-500">
                    يحوّل سعر القطعة لسعر الجملة فور زيادة الكمية في السلة دون تدخل الكاشير
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.enableWholesaleAutoPrice}
                  onChange={(e) => updateSettings({ enableWholesaleAutoPrice: e.target.checked })}
                  className="w-5 h-5 accent-emerald-600"
                />
              </label>

              <label className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                <div>
                  <p className="font-bold text-slate-800 text-xs">
                    الجرد الأعمى عند إغلاق الوردية (Blind Shift Close)
                  </p>
                  <p className="text-[0.7rem] text-slate-500">
                    يُخفي الرصيد المتوقع في الدرج عن الكاشير حتى يُدخل الجرد الفعلي ويغلق الوردية
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.blindShiftClose}
                  onChange={(e) => updateSettings({ blindShiftClose: e.target.checked })}
                  className="w-5 h-5 accent-emerald-600"
                />
              </label>

              <label className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                <div>
                  <p className="font-bold text-slate-800 text-xs">
                    إلزام فتح وردية قبل إصدار الفواتير
                  </p>
                  <p className="text-[0.7rem] text-slate-500">
                    يمنع البيع بدون وردية لضمان ربط كل فاتورة بجرد الدرج
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.requireShiftBeforeSale}
                  onChange={(e) => updateSettings({ requireShiftBeforeSale: e.target.checked })}
                  className="w-5 h-5 accent-emerald-600"
                />
              </label>

              <label className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                <div>
                  <p className="font-bold text-slate-800 text-xs">صوت صافرة الباركود (Beep)</p>
                  <p className="text-[0.7rem] text-slate-500">
                    إصدار نغمة تأكيد سريعة عند إضافة أي صنف
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.enableScannerBeep}
                  onChange={(e) => updateSettings({ enableScannerBeep: e.target.checked })}
                  className="w-5 h-5 accent-emerald-600"
                />
              </label>

              <label className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                <div>
                  <p className="font-bold text-slate-800 text-xs">
                    إظهار شبكة الأصناف السريعة بالكاشير
                  </p>
                  <p className="text-[0.7rem] text-slate-500">
                    مفيد للأصناف التي ليس لها باركود (خبز، خضار، إلخ)
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.showQuickProducts}
                  onChange={(e) => updateSettings({ showQuickProducts: e.target.checked })}
                  className="w-5 h-5 accent-emerald-600"
                />
              </label>

              <label className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                <div>
                  <p className="font-bold text-slate-800 text-xs">
                    تكبير الخط والأزرار لشاشات اللمس
                  </p>
                  <p className="text-[0.7rem] text-slate-500">
                    تحسين الرؤية وسهولة الضغط على التابلت
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.touchLargeMode}
                  onChange={(e) => updateSettings({ touchLargeMode: e.target.checked })}
                  className="w-5 h-5 accent-emerald-600"
                />
              </label>

              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3">
                <div>
                  <p className="font-bold text-slate-800 text-xs">
                    بادئة باركود الميزان الإلكتروني (EAN-13)
                  </p>
                  <p className="text-[0.7rem] text-slate-500">
                    يقرأ 5 أرقام كود الصنف + 5 أرقام الوزن بالجرام تلقائياً
                  </p>
                </div>
                <input
                  type="text"
                  maxLength={2}
                  value={settings.scaleBarcodePrefix}
                  onChange={(e) => updateSettings({ scaleBarcodePrefix: e.target.value.trim() })}
                  className="w-16 p-2 rounded-lg border border-slate-300 text-center font-mono font-bold text-xs"
                />
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900 text-white text-xs space-y-2">
                <p className="font-bold flex items-center gap-1.5 text-emerald-400">
                  <Keyboard className="w-4 h-4" />
                  اختصارات لوحة المفاتيح السريعة
                </p>
                <div className="grid grid-cols-2 gap-1.5 text-[0.7rem] text-slate-300">
                  <span>• Ctrl + K : البحث الشامل السريع</span>
                  <span>• F1 : شاشة الكاشير</span>
                  <span>• F2 : حفظ نقدي فوري بالفاتورة</span>
                  <span>• F4 : تعليق السلة الحالية</span>
                  <span>• F8 : العملاء والآجل</span>
                  <span>• F9 : الورديات والتقارير</span>
                </div>
              </div>
            </div>
          )}

          {tab === 'team' && role === 'owner' && (
            <div className="space-y-4 text-xs">
              {!isSupabaseConfigured ? (
                <p className="p-4 rounded-xl bg-amber-50 text-amber-800 font-bold">
                  إدارة الفروع والموظفين تتطلب تفعيل الاتصال السحابي (Supabase).
                </p>
              ) : (
                <>
                  <form
                    onSubmit={handleCreateBranch}
                    className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5"
                  >
                    <p className="font-extrabold text-slate-800 flex items-center gap-1.5">
                      <Building2 className="w-4 h-4 text-indigo-600" />
                      الفروع المرتبطة بحسابك ({memberships.length})
                    </p>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        required
                        placeholder="اسم الفرع الجديد (مثال: فرع الدمام - حي الشاطئ)"
                        value={newBranchName}
                        onChange={(e) => setNewBranchName(e.target.value)}
                        className="flex-1 p-2.5 rounded-xl border border-slate-300 bg-white"
                      />
                      <button
                        type="submit"
                        className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold"
                      >
                        إنشاء فرع
                      </button>
                    </div>
                  </form>

                  <form
                    onSubmit={handleAddStaff}
                    className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5"
                  >
                    <p className="font-extrabold text-slate-800 flex items-center gap-1.5">
                      <UserPlus className="w-4 h-4 text-emerald-600" />
                      إضافة أو تعديل صلاحية موظف بالفرع الحالي
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                      <input
                        type="email"
                        required
                        placeholder="البريد الإلكتروني للموظف"
                        value={staffEmail}
                        onChange={(e) => setStaffEmail(e.target.value)}
                        className="sm:col-span-6 p-2.5 rounded-xl border border-slate-300 bg-white"
                        dir="ltr"
                      />
                      <select
                        value={staffRole}
                        onChange={(e) => setStaffRole(e.target.value as UserRole)}
                        className="sm:col-span-3 p-2.5 rounded-xl border border-slate-300 bg-white font-bold"
                      >
                        <option value="cashier">كاشير (Cashier)</option>
                        <option value="manager">مدير (Manager)</option>
                        <option value="owner">شريك مالك (Owner)</option>
                      </select>
                      <button
                        type="submit"
                        className="sm:col-span-3 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                      >
                        حفظ الصلاحية
                      </button>
                    </div>
                  </form>

                  {teamMsg && (
                    <p className={`font-bold ${teamMsg.ok ? 'text-emerald-700' : 'text-rose-600'}`}>
                      {teamMsg.text}
                    </p>
                  )}

                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <div className="p-2.5 bg-slate-50 border-b border-slate-200 font-bold text-slate-700">
                      طاقم العمل في الفرع الحالي
                    </div>
                    <div className="divide-y divide-slate-100">
                      {staffList.map((m) => (
                        <div key={m.member_id} className="p-2.5 flex items-center justify-between">
                          <span className="font-mono text-slate-800">{m.email}</span>
                          <span className="px-2 py-0.5 rounded bg-slate-100 font-bold text-slate-700">
                            {m.role}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'security' && (
            <div className="space-y-4">
              <form
                onSubmit={handleChangePin}
                className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3 text-xs"
              >
                <p className="font-bold text-slate-800 flex items-center gap-1.5">
                  <KeyRound className="w-4 h-4 text-emerald-600" />
                  تغيير رمز الأمان للمدير والمالك (PIN — متزامن سحابياً)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="password"
                    inputMode="numeric"
                    required={isPinConfigured(settings.managerPinHash)}
                    disabled={!isPinConfigured(settings.managerPinHash)}
                    placeholder={
                      isPinConfigured(settings.managerPinHash)
                        ? 'PIN الحالي'
                        : 'لسه مفيش PIN: اكتب الجديد بس'
                    }
                    value={currentPin}
                    onChange={(e) => setCurrentPin(e.target.value)}
                    className="p-2.5 rounded-xl border border-slate-300 bg-white font-mono"
                  />
                  <input
                    type="password"
                    inputMode="numeric"
                    required
                    placeholder="PIN الجديد (4+ أرقام)"
                    value={newPin}
                    onChange={(e) => setNewPin(e.target.value)}
                    className="p-2.5 rounded-xl border border-slate-300 bg-white font-mono"
                  />
                  <button
                    type="submit"
                    className="py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                  >
                    حفظ الرمز الجديد
                  </button>
                </div>
                {pinStatus && (
                  <p className={`font-bold ${pinStatus.ok ? 'text-emerald-700' : 'text-rose-600'}`}>
                    {pinStatus.text}
                  </p>
                )}
              </form>

              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-3 bg-slate-50 border-b border-slate-200 font-bold text-xs text-slate-800">
                  سجل الرقابة ومنع التلاعب (آخر 30 عملية حساسة)
                </div>
                <div className="max-h-52 overflow-y-auto divide-y divide-slate-100 text-xs">
                  {recentAudits.length === 0 ? (
                    <p className="p-6 text-center text-slate-400">لا توجد سجلات رقابية بعد</p>
                  ) : (
                    recentAudits.map((log) => (
                      <div key={log.id} className="p-2.5 flex items-center justify-between gap-2">
                        <div>
                          <span className="font-bold text-slate-800">{log.details}</span>
                          <span className="block text-[0.65rem] text-slate-400">
                            بواسطة: {log.actor_name} ({log.actor_role})
                          </span>
                        </div>
                        <span className="text-[0.65rem] text-slate-400 shrink-0">
                          {new Date(log.created_at).toLocaleString('ar-EG')}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'backup' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <p className="font-bold text-slate-800 text-xs">التصدير والنسخ الاحتياطي الشامل</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void exportBackupJson()}
                    className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <Download className="w-4 h-4" />
                    نسخة احتياطية كاملة (JSON)
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleExportSalesCsv()}
                    className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <Download className="w-4 h-4" />
                    تصدير المبيعات (Excel / CSV)
                  </button>

                  <label className="cursor-pointer px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold inline-flex items-center gap-1.5">
                    <Upload className="w-4 h-4" />
                    استعادة من ملف
                    <input type="file" accept=".json" onChange={handleRestore} className="hidden" />
                  </label>
                </div>
                {backupMsg && <p className="text-xs font-bold text-emerald-700">{backupMsg}</p>}
              </div>

              <button
                type="button"
                onClick={resetSettings}
                className="text-xs text-rose-600 hover:underline inline-flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                إعادة ضبط إعدادات المتجر للوضع الافتراضي
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
