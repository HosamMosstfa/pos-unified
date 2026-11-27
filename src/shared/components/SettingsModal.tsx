import { useState, type ChangeEvent } from 'react';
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
} from 'lucide-react';
import { useSettings } from '../../features/settings/settings-context';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
}

export function SettingsModal({ open, onClose }: SettingsModalProps) {
  const { settings, updateSettings, resetSettings, exportBackupJson, importBackupJson } =
    useSettings();
  const [tab, setTab] = useState<'store' | 'ux' | 'backup'>('store');
  const [backupMsg, setBackupMsg] = useState<string | null>(null);

  if (!open) return null;

  const handleRestore = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const res = await importBackupJson(file);
    setBackupMsg(res.message);
    e.target.value = '';
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-2xl max-w-2xl w-full shadow-2xl border border-slate-200 overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex items-center justify-between">
          <h3 className="font-extrabold text-slate-800 flex items-center gap-2">
            <Settings className="w-5 h-5 text-emerald-600" />
            تخصيص المتجر وإعدادات النظام
          </h3>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-4 pt-3 border-b border-slate-100 flex gap-2">
          <button
            type="button"
            onClick={() => setTab('store')}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-bold flex items-center gap-1.5 border-b-2 ${
              tab === 'store'
                ? 'border-emerald-600 text-emerald-700 bg-emerald-50/50'
                : 'border-transparent text-slate-500'
            }`}
          >
            <Store className="w-4 h-4" />
            بيانات المتجر والفاتورة
          </button>
          <button
            type="button"
            onClick={() => setTab('ux')}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-bold flex items-center gap-1.5 border-b-2 ${
              tab === 'ux'
                ? 'border-emerald-600 text-emerald-700 bg-emerald-50/50'
                : 'border-transparent text-slate-500'
            }`}
          >
            <Sliders className="w-4 h-4" />
            تخصيص الكاشير والاختصارات
          </button>
          <button
            type="button"
            onClick={() => setTab('backup')}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-bold flex items-center gap-1.5 border-b-2 ${
              tab === 'backup'
                ? 'border-emerald-600 text-emerald-700 bg-emerald-50/50'
                : 'border-transparent text-slate-500'
            }`}
          >
            <DatabaseBackup className="w-4 h-4" />
            النسخ الاحتياطي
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
                    العملة المستخدمة
                  </label>
                  <select
                    value={settings.currencyLabel}
                    onChange={(e) => updateSettings({ currencyLabel: e.target.value })}
                    className="w-full p-2.5 rounded-xl border border-slate-300 text-sm bg-white"
                  >
                    <option value="ج.م">جنيه مصري (ج.م)</option>
                    <option value="ر.س">ريال سعودي (ر.س)</option>
                    <option value="د.إ">درهم إماراتي (د.إ)</option>
                    <option value="$">دولار ($)</option>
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
            <div className="space-y-4">
              <label className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                <div>
                  <p className="font-bold text-slate-800 text-xs">صوت صافرة الباركود (Beep)</p>
                  <p className="text-[11px] text-slate-500">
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
                  <p className="text-[11px] text-slate-500">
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
                  <p className="text-[11px] text-slate-500">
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

              <div className="p-3.5 rounded-xl bg-slate-900 text-white text-xs space-y-2">
                <p className="font-bold flex items-center gap-1.5 text-emerald-400">
                  <Keyboard className="w-4 h-4" />
                  اختصارات لوحة المفاتيح السريعة
                </p>
                <div className="grid grid-cols-2 gap-1.5 text-[11px] text-slate-300">
                  <span>• Ctrl + K : البحث الشامل السريع</span>
                  <span>• F1 : شاشة الكاشير</span>
                  <span>• F8 : العملاء والآجل</span>
                  <span>• F9 : الورديات والتقارير</span>
                </div>
              </div>
            </div>
          )}

          {tab === 'backup' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <p className="font-bold text-slate-800 text-xs">
                  تصدير نسخة احتياطية كاملة من بيانات الجهاز (JSON)
                </p>
                <p className="text-[11px] text-slate-500">
                  يحفظ جميع الأصناف، المبيعات، العملاء، الديون، والورديات في ملف واحد آمن.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void exportBackupJson()}
                    className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <Download className="w-4 h-4" />
                    تحميل نسخة احتياطية الآن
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
