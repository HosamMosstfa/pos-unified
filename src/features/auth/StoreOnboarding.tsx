import { useState, type FormEvent } from 'react';
import { Store, Sparkles, LogOut } from 'lucide-react';
import { supabase } from '../../infrastructure/supabase/client';
import type { CurrencyCode } from '../../core/types';
import { useAuth } from './auth-context';

export function StoreOnboarding() {
  const { userEmail, refreshMemberships, signOut } = useAuth();
  const [storeName, setStoreName] = useState('');
  const [currencyCode, setCurrencyCode] = useState<CurrencyCode>('EGP');
  const [vatPercent, setVatPercent] = useState<number>(0);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleCurrencySelect = (code: CurrencyCode) => {
    setCurrencyCode(code);
    setVatPercent(code === 'SAR' ? 15 : 0);
  };

  const handleCreateStore = async (e: FormEvent) => {
    e.preventDefault();
    if (!supabase || !storeName.trim()) return;
    setLoading(true);
    setErrorMsg(null);

    const { error } = await supabase.rpc('bootstrap_new_store', {
      p_store_name: storeName.trim(),
      p_currency_code: currencyCode,
      p_vat_percent: vatPercent,
    });

    if (error) {
      setErrorMsg(error.message);
      setLoading(false);
      return;
    }

    await refreshMemberships();
    setLoading(false);
  };

  return (
    <div className="min-h-dvh bg-slate-900 flex items-center justify-center p-4" dir="rtl">
      <div className="bg-white rounded-3xl max-w-md w-full p-6 sm:p-8 shadow-2xl border border-slate-200 space-y-6">
        <div className="flex items-center justify-between">
          <div className="w-12 h-12 rounded-2xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
            <Store className="w-6 h-6" />
          </div>
          <button
            type="button"
            onClick={() => void signOut()}
            className="text-xs text-slate-500 hover:text-rose-600 inline-flex items-center gap-1 font-bold"
          >
            <LogOut className="w-4 h-4" />
            تسجيل خروج
          </button>
        </div>

        <div>
          <h1 className="text-xl font-extrabold text-slate-900">تجهيز متجرك في 30 ثانية</h1>
          <p className="text-xs text-slate-500 mt-1">
            مرحباً <span className="font-mono font-bold text-slate-700">{userEmail}</span> — أدخل
            بيانات متجرك الأساسية لبدء العمل فوراً.
          </p>
        </div>

        <form onSubmit={handleCreateStore} className="space-y-4 text-sm">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              اسم السوبر ماركت أو المتجر *
            </label>
            <input
              type="text"
              required
              placeholder="مثال: أسواق البركة"
              value={storeName}
              onChange={(e) => setStoreName(e.target.value)}
              className="w-full p-3 rounded-xl border border-slate-300 focus:border-emerald-600 outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              الدولة والعملة ونظام الكسور
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => handleCurrencySelect('EGP')}
                className={`p-3 rounded-xl border text-right transition ${
                  currencyCode === 'EGP'
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-900'
                    : 'border-slate-200 text-slate-600'
                }`}
              >
                <span className="block font-extrabold text-xs">مصر (ج.م)</span>
                <span className="block text-[0.65rem] text-slate-500 mt-0.5">
                  تقريب ربع ونصف جنيه
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleCurrencySelect('SAR')}
                className={`p-3 rounded-xl border text-right transition ${
                  currencyCode === 'SAR'
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-900'
                    : 'border-slate-200 text-slate-600'
                }`}
              >
                <span className="block font-extrabold text-xs">السعودية (ر.س)</span>
                <span className="block text-[0.65rem] text-slate-500 mt-0.5">
                  بالهللات + ضريبة 15%
                </span>
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              نسبة ضريبة القيمة المضافة % (اتركها 0 للإعفاء)
            </label>
            <input
              type="number"
              min="0"
              max="100"
              step="0.5"
              value={vatPercent}
              onChange={(e) => setVatPercent(Math.max(0, Number(e.target.value) || 0))}
              className="w-full p-3 rounded-xl border border-slate-300 font-bold"
            />
          </div>

          {errorMsg && (
            <p className="p-3 rounded-xl bg-rose-50 text-rose-700 text-xs font-bold">{errorMsg}</p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-extrabold flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/20"
          >
            <Sparkles className="w-4 h-4" />
            {loading ? 'جاري إنشاء المتجر...' : 'إنشاء المتجر والبدء الآن'}
          </button>
        </form>
      </div>
    </div>
  );
}
