import { useState, type FormEvent } from 'react';
import { LogIn } from 'lucide-react';
import { useAuth } from './auth-context';

export function LoginScreen() {
  const { signInWithSupabase, hasNoStore, isAuthenticated, signOut } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const res = await signInWithSupabase(email.trim(), password);
    setBusy(false);
    if (res.error) setError(res.error);
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-100 p-4" dir="rtl">
      <div className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
        <h1 className="text-lg font-black text-slate-800 text-center">الكاشير الموحد</h1>

        {isAuthenticated && hasNoStore ? (
          <div className="space-y-3 text-center">
            <p className="text-sm text-rose-700 font-bold">
              حسابك غير مرتبط بأي متجر. اطلب من صاحب المحل إضافتك.
            </p>
            <button
              type="button"
              onClick={() => void signOut()}
              className="px-4 py-2 rounded-xl bg-slate-800 text-white text-sm font-bold"
            >
              تسجيل الخروج
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3">
            <input
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="البريد الإلكتروني"
              className="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm"
              dir="ltr"
            />
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="كلمة المرور"
              className="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm"
              dir="ltr"
            />
            {error && <p className="text-xs text-rose-700 font-bold">{error}</p>}
            <button
              type="submit"
              disabled={busy}
              className="w-full px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-60"
            >
              <LogIn className="w-4 h-4" />
              {busy ? 'جاري الدخول...' : 'دخول'}
            </button>
            <p className="text-[11px] text-slate-500 text-center">
              أول دخول يحتاج اتصال بالإنترنت. بعدها يعمل التطبيق بدون نت.
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
