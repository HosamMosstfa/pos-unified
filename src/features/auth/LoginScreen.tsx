import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  LogIn,
  Mail,
  ShieldCheck,
  Store,
  UserPlus,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '../../infrastructure/supabase/client';
import { useAuth } from './auth-context';

type AuthViewMode = 'signin' | 'signup' | 'forgot' | 'recovery';

function hasRecoveryUrlParam(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.hash.includes('type=recovery') ||
    window.location.search.includes('type=recovery')
  );
}

export function LoginScreen() {
  const { signInWithSupabase, isPasswordRecovery, clearPasswordRecovery } = useAuth();
  const [mode, setMode] = useState<AuthViewMode>(() =>
    isPasswordRecovery || hasRecoveryUrlParam() ? 'recovery' : 'signin',
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;

    const { data: authListener } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        setError(null);
        setInfo(null);
        setMode('recovery');
      }
    });

    return () => {
      authListener.subscription.unsubscribe();
    };
  }, []);

  const activeMode: AuthViewMode = isPasswordRecovery ? 'recovery' : mode;

  const switchMode = (nextMode: AuthViewMode) => {
    if (activeMode === 'recovery' && nextMode !== 'recovery') {
      clearPasswordRecovery();
    }
    setMode(nextMode);
    setError(null);
    setInfo(null);
    setPassword('');
    setConfirmPassword('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);

    if (!isSupabaseConfigured || !supabase) {
      setError('إعدادات الاتصال غير مفعلة حالياً.');
      return;
    }

    if (activeMode === 'forgot') {
      const cleanEmail = email.trim().toLowerCase();
      if (!cleanEmail) {
        setError('يرجى إدخال بريد إلكتروني صحيح.');
        return;
      }

      setBusy(true);
      const redirectTo = `${window.location.origin}/?type=recovery`;
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo,
      });
      setBusy(false);

      if (resetError) {
        setError(resetError.message || 'تعذر إرسال رابط استعادة كلمة المرور.');
        return;
      }

      setInfo('تم إرسال رابط إعادة تعيين كلمة المرور إلى بريدك الإلكتروني (تحقق أيضاً من Spam).');
      return;
    }

    if (activeMode === 'recovery') {
      if (password.length < 6) {
        setError('يجب أن تتكون كلمة المرور الجديدة من 6 أحرف على الأقل.');
        return;
      }
      if (password !== confirmPassword) {
        setError('كلمة المرور وتأكيدها غير متطابقين.');
        return;
      }

      setBusy(true);
      const { error: updateError } = await supabase.auth.updateUser({ password });
      setBusy(false);

      if (updateError) {
        setError(updateError.message || 'تعذر تحديث كلمة المرور. اطلب رابطاً جديداً.');
        return;
      }

      setPassword('');
      setConfirmPassword('');
      setInfo('تم تحديث كلمة المرور بنجاح.');
      setMode('signin');
      clearPasswordRecovery();
      return;
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setError('يرجى إدخال بريد إلكتروني صحيح.');
      return;
    }

    if (activeMode === 'signup' && password.length < 6) {
      setError('يجب أن تتكون كلمة المرور من 6 أحرف على الأقل.');
      return;
    }

    setBusy(true);

    if (activeMode === 'signin') {
      const res = await signInWithSupabase(cleanEmail, password);
      setBusy(false);
      if (res.error) {
        setError('تعذر تسجيل الدخول. تأكد من صحة البريد الإلكتروني وكلمة المرور وتفعيل الحساب.');
      }
      return;
    }

    const { data, error: signUpError } = await supabase.auth.signUp({
      email: cleanEmail,
      password,
    });

    setBusy(false);

    if (signUpError) {
      setError(signUpError.message || 'تعذر إنشاء الحساب، يرجى المحاولة مرة أخرى.');
      return;
    }

    if (data.session) {
      setInfo('تم إنشاء الحساب بنجاح. جاري نقلك لتجهيز المتجر...');
      return;
    }

    setInfo('تم إنشاء الحساب. راجع بريدك الإلكتروني لتأكيد الحساب ثم سجّل الدخول.');
    setMode('signin');
    setPassword('');
  };

  return (
    <div
      className="min-h-screen flex items-center justify-center bg-linear-to-br from-slate-100 via-slate-50 to-emerald-50/40 p-4"
      dir="rtl"
    >
      <div className="w-full max-w-md bg-white rounded-3xl border border-slate-200/90 shadow-xl shadow-slate-900/5 overflow-hidden">
        <div className="bg-slate-900 px-6 py-6 text-white">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 border border-emerald-400/30 flex items-center justify-center text-emerald-400">
                <Store className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-lg font-black tracking-tight">الكاشير الموحد</h1>
                <p className="text-xs text-slate-300 mt-0.5">
                  نظام نقاط البيع والمخزون متعدد الفروع
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-300 border border-emerald-500/25">
              <ShieldCheck className="w-3.5 h-3.5" />
              Offline-First
            </span>
          </div>
        </div>

        <div className="p-6 space-y-5">
          {(activeMode === 'signin' || activeMode === 'signup') && (
            <>
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-slate-100 border border-slate-200/70">
                <button
                  type="button"
                  onClick={() => switchMode('signin')}
                  className={`py-2.5 rounded-xl text-xs font-extrabold transition ${
                    activeMode === 'signin'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  تسجيل الدخول
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('signup')}
                  className={`py-2.5 rounded-xl text-xs font-extrabold transition ${
                    activeMode === 'signup'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  إنشاء حساب جديد
                </button>
              </div>

              <div className="rounded-2xl bg-slate-50 border border-slate-200/80 px-3.5 py-2.5 text-xs text-slate-600 leading-relaxed">
                {activeMode === 'signin' ? (
                  <span>
                    سجّل الدخول بحسابك للوصول إلى المتجر المرتبط بصلاحياتك (مالك، مدير، أو كاشير).
                  </span>
                ) : (
                  <span>
                    إنشاء الحساب مخصص لبدء متجر جديد وتجهيزه. أما الكاشير أو الموظف فيتم ربطه بمتجر
                    قائم عبر صاحب المتجر ثم الدخول مباشرة.
                  </span>
                )}
              </div>
            </>
          )}

          {activeMode === 'forgot' && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => switchMode('signin')}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-slate-900 transition"
              >
                <ArrowRight className="w-3.5 h-3.5" />
                العودة إلى تسجيل الدخول
              </button>
              <div className="rounded-2xl bg-amber-50/80 border border-amber-200/80 px-3.5 py-2.5 text-xs text-amber-900 leading-relaxed">
                أدخل بريدك الإلكتروني وسنرسل لك رابطاً آمناً لإعادة تعيين كلمة المرور.
              </div>
            </div>
          )}

          {activeMode === 'recovery' && (
            <div className="rounded-2xl bg-emerald-50/80 border border-emerald-200/80 px-3.5 py-2.5 text-xs text-emerald-900 leading-relaxed">
              أدخل كلمة المرور الجديدة لحسابك ثم احفظ التغيير لتسجيل الدخول.
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {(activeMode === 'signin' || activeMode === 'signup' || activeMode === 'forgot') && (
              <div className="space-y-1.5">
                <label htmlFor="auth-email" className="block text-xs font-bold text-slate-700">
                  البريد الإلكتروني
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full border border-slate-300 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 rounded-xl px-3.5 py-2.5 text-sm outline-none transition"
                  dir="ltr"
                />
              </div>
            )}

            {(activeMode === 'signin' || activeMode === 'signup' || activeMode === 'recovery') && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="auth-password" className="block text-xs font-bold text-slate-700">
                    {activeMode === 'recovery' ? 'كلمة المرور الجديدة' : 'كلمة المرور'}
                  </label>
                  {activeMode === 'signin' && (
                    <button
                      type="button"
                      onClick={() => switchMode('forgot')}
                      className="text-[11px] font-bold text-emerald-700 hover:text-emerald-800 hover:underline transition"
                    >
                      نسيت كلمة المرور؟
                    </button>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={activeMode === 'signup' || activeMode === 'recovery' ? 6 : 1}
                    autoComplete={activeMode === 'signin' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      activeMode === 'signup' || activeMode === 'recovery'
                        ? '6 أحرف أو أكثر'
                        : 'أدخل كلمة المرور'
                    }
                    className="w-full border border-slate-300 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 rounded-xl pl-10 pr-3.5 py-2.5 text-sm outline-none transition"
                    dir="ltr"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                    className="absolute inset-y-0 left-0 px-3 flex items-center text-slate-400 hover:text-slate-700 transition"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            )}

            {activeMode === 'recovery' && (
              <div className="space-y-1.5">
                <label
                  htmlFor="auth-confirm-password"
                  className="block text-xs font-bold text-slate-700"
                >
                  تأكيد كلمة المرور الجديدة
                </label>
                <input
                  id="auth-confirm-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="أعد إدخال كلمة المرور الجديدة"
                  className="w-full border border-slate-300 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15 rounded-xl px-3.5 py-2.5 text-sm outline-none transition"
                  dir="ltr"
                />
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-700 font-bold"
              >
                {error}
              </div>
            )}

            {info && (
              <div
                role="status"
                className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs text-emerald-800 font-bold"
              >
                {info}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full px-4 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white text-sm font-extrabold flex items-center justify-center gap-2 shadow-sm shadow-emerald-600/20 disabled:opacity-60 transition cursor-pointer"
            >
              {activeMode === 'signin' && (
                <>
                  <LogIn className="w-4 h-4" />
                  {busy ? 'جاري التحقق والدخول...' : 'دخول إلى النظام'}
                </>
              )}
              {activeMode === 'signup' && (
                <>
                  <UserPlus className="w-4 h-4" />
                  {busy ? 'جاري إنشاء الحساب...' : 'إنشاء حساب وبدء التجهيز'}
                </>
              )}
              {activeMode === 'forgot' && (
                <>
                  <Mail className="w-4 h-4" />
                  {busy ? 'جاري إرسال الرابط...' : 'إرسال رابط الاستعادة'}
                </>
              )}
              {activeMode === 'recovery' && (
                <>
                  <KeyRound className="w-4 h-4" />
                  {busy ? 'جاري حفظ كلمة المرور...' : 'حفظ كلمة المرور الجديدة'}
                </>
              )}
            </button>

            {activeMode === 'recovery' && (
              <button
                type="button"
                onClick={() => switchMode('signin')}
                className="w-full py-2 text-xs font-bold text-slate-500 hover:text-slate-800 inline-flex items-center justify-center gap-1.5 transition"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                إلغاء والعودة لتسجيل الدخول
              </button>
            )}
          </form>

          <p className="text-[11px] text-slate-500 text-center leading-relaxed">
            يتطلب تسجيل الدخول واستعادة الحساب اتصالاً بالإنترنت عبر خدمة المصادقة، وبعدها يعمل
            النظام محلياً دون انقطاع.
          </p>
        </div>
      </div>
    </div>
  );
}
