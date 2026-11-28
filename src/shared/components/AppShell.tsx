import { useState, type ReactNode, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ShoppingCart,
  RotateCcw,
  Package,
  Warehouse,
  Truck,
  Users,
  BarChart3,
  Wifi,
  WifiOff,
  RefreshCw,
  ShieldCheck,
  LogIn,
  LogOut,
  X,
  Search,
  Settings,
  KeyRound,
  Building2,
  Moon,
  Sun,
} from 'lucide-react';
import { db } from '../../infrastructure/db/dexie';
import { flushOutbox, pullDeltaFromSupabase } from '../../infrastructure/sync/outboxService';
import { checkManagerPin, describePinFailure, recordAuditLog } from '../../core/security';
import { useAuth } from '../../features/auth/auth-context';
import { useSettings } from '../../features/settings/settings-context';
import type { UserRole } from '../../core/types';

export type ActiveTab =
  | 'pos'
  | 'returns'
  | 'products'
  | 'inventory'
  | 'suppliers'
  | 'customers'
  | 'reports';

interface AppShellProps {
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  offlineSimulated: boolean;
  setOfflineSimulated: (val: boolean) => void;
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
  children: ReactNode;
}

export function AppShell({
  activeTab,
  setActiveTab,
  offlineSimulated,
  setOfflineSimulated,
  onOpenCommandPalette,
  onOpenSettings,
  children,
}: AppShellProps) {
  const {
    storeId,
    storeName,
    userName,
    role,
    setRole,
    permissions,
    memberships,
    switchStore,
    isAuthenticated,
    canSwitchRole,
    userEmail,
    signInWithSupabase,
    signOut,
  } = useAuth();
  const { settings, updateSettings } = useSettings();

  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  const [pendingRole, setPendingRole] = useState<UserRole | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [syncingNow, setSyncingNow] = useState(false);

  const pendingOutboxCount = useLiveQuery(() => db.outbox.count(), [], 0);

  const navItems: {
    id: ActiveTab;
    label: string;
    shortcut?: string;
    icon: ReactNode;
    hidden?: boolean;
  }[] = [
    { id: 'pos', label: 'الكاشير', shortcut: 'F1', icon: <ShoppingCart className="w-5 h-5" /> },
    {
      id: 'returns',
      label: 'المرتجعات والاستبدال',
      shortcut: 'F3',
      icon: <RotateCcw className="w-5 h-5" />,
    },
    {
      id: 'products',
      label: 'الأصناف والأسعار',
      icon: <Package className="w-5 h-5" />,
      hidden: !permissions.canViewCostAndPrices,
    },
    {
      id: 'inventory',
      label: 'المخزون والجرد',
      icon: <Warehouse className="w-5 h-5" />,
      hidden: !permissions.canManageStock,
    },
    {
      id: 'suppliers',
      label: 'الموردين والمشتريات',
      shortcut: 'F10',
      icon: <Truck className="w-5 h-5" />,
      hidden: !permissions.canManageStock,
    },
    {
      id: 'customers',
      label: 'العملاء والآجل',
      shortcut: 'F8',
      icon: <Users className="w-5 h-5" />,
    },
    {
      id: 'reports',
      label: 'الورديات والتقارير',
      shortcut: 'F9',
      icon: <BarChart3 className="w-5 h-5" />,
    },
  ];

  const isOffline = offlineSimulated || !navigator.onLine;
  const displayStoreName = settings.customStoreName.trim() || storeName;

  const triggerFullSync = async (simOffline = offlineSimulated) => {
    setSyncingNow(true);
    try {
      await flushOutbox(simOffline);
      await pullDeltaFromSupabase(storeId, simOffline);
    } finally {
      setSyncingNow(false);
    }
  };

  const applyRoleChange = async (nextRole: UserRole) => {
    const prevRole = role;
    setRole(nextRole);
    if (
      nextRole === 'cashier' &&
      (activeTab === 'products' || activeTab === 'inventory' || activeTab === 'suppliers')
    ) {
      setActiveTab('pos');
    }
    await recordAuditLog({
      storeId,
      actorRole: nextRole,
      actorName: userName,
      action: 'role_switch',
      details: `تبديل وضع التشغيل من (${prevRole}) إلى (${nextRole})`,
    });
  };

  const handleRoleSelect = (nextRole: UserRole) => {
    if (nextRole === role) return;
    if (role === 'cashier' && (nextRole === 'manager' || nextRole === 'owner')) {
      setPendingRole(nextRole);
      setPinInput('');
      setPinError(null);
      return;
    }
    void applyRoleChange(nextRole);
  };

  const handleVerifyPinSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pendingRole) return;
    const check = await checkManagerPin(pinInput, settings.managerPinHash);
    if (!check.ok) {
      setPinError(describePinFailure(check));
      return;
    }
    const target = pendingRole;
    setPendingRole(null);
    setPinInput('');
    setPinError(null);
    await applyRoleChange(target);
  };

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    const res = await signInWithSupabase(email, password);
    if (res.error) {
      setAuthError(res.error);
    } else {
      setLoginModalOpen(false);
      setEmail('');
      setPassword('');
      void triggerFullSync(offlineSimulated);
    }
  };

  return (
    <div
      className={`h-dvh flex flex-col bg-slate-50 text-slate-800 ${
        settings.touchLargeMode ? 'text-base' : ''
      }`}
    >
      <header className="bg-white border-b border-slate-200 px-4 py-3 sticky top-0 z-20 print:hidden">
        <div className="max-w-screen-2xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-bold shadow-sm">
              <ShoppingCart className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-extrabold text-base text-slate-800">{displayStoreName}</h1>
              <p className="text-xs text-slate-400">
                نقاط بيع سريعة • {settings.currencyLabel} • Offline-First
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="flex-1 max-w-xs hidden md:flex items-center justify-between px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-500 text-xs border border-slate-200 transition"
          >
            <span className="flex items-center gap-2">
              <Search className="w-4 h-4 text-slate-400" />
              بحث سريع عن عميل أو صنف أو شاشة...
            </span>
            <kbd className="px-1.5 py-0.5 bg-white rounded border border-slate-300 text-[0.65rem] font-mono">
              Ctrl+K
            </kbd>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {memberships.length > 1 && (
              <div className="flex items-center gap-1.5 bg-indigo-50 border border-indigo-200 px-3 py-1.5 rounded-xl text-xs">
                <Building2 className="w-4 h-4 text-indigo-600" />
                <select
                  value={storeId}
                  onChange={(e) => switchStore(e.target.value)}
                  className="bg-transparent font-bold text-indigo-900 focus:outline-none"
                >
                  {memberships.map((m) => (
                    <option key={m.store_id} value={m.store_id}>
                      {m.store_name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex items-center gap-1.5 bg-slate-100 px-3 py-1.5 rounded-xl text-xs">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              <select
                value={role}
                disabled={!canSwitchRole}
                onChange={(e) => handleRoleSelect(e.target.value as UserRole)}
                className="bg-transparent font-semibold text-slate-700 focus:outline-none"
              >
                <option value="owner">صاحب المحل (Owner)</option>
                <option value="manager">مدير (Manager)</option>
                <option value="cashier">كاشير (Cashier)</option>
              </select>
            </div>

            <button
              type="button"
              onClick={() => void triggerFullSync(offlineSimulated)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 border transition ${
                pendingOutboxCount === 0
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-amber-50 text-amber-800 border-amber-300'
              }`}
              title="مزامنة ورفع/سحب البيانات الآن"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${pendingOutboxCount > 0 || syncingNow ? 'animate-spin' : ''}`}
              />
              {pendingOutboxCount === 0 ? 'متزامن' : `معلق (${pendingOutboxCount})`}
            </button>

            <button
              type="button"
              onClick={() => {
                const next = !offlineSimulated;
                setOfflineSimulated(next);
                if (!next) void triggerFullSync(false);
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 border ${
                isOffline
                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
            >
              {isOffline ? (
                <WifiOff className="w-4 h-4" />
              ) : (
                <Wifi className="w-4 h-4 text-emerald-600" />
              )}
              {isOffline ? 'أوفلاين' : 'متصل'}
            </button>

            <button
              type="button"
              onClick={() =>
                updateSettings({ themeMode: settings.themeMode === 'dark' ? 'light' : 'dark' })
              }
              className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700"
              title="تبديل الوضع الليلي والنهاري"
            >
              {settings.themeMode === 'dark' ? (
                <Sun className="w-4 h-4 text-amber-500" />
              ) : (
                <Moon className="w-4 h-4" />
              )}
            </button>

            {permissions.canManageSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700"
                title="تخصيص المتجر والأمان والفروع"
              >
                <Settings className="w-4 h-4" />
              </button>
            )}

            {isAuthenticated ? (
              <button
                type="button"
                onClick={() => void signOut()}
                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-800 text-white flex items-center gap-1.5"
                title={userEmail ?? ''}
              >
                <LogOut className="w-3.5 h-3.5" />
                خروج
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setLoginModalOpen(true)}
                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-900 text-white flex items-center gap-1.5"
              >
                <LogIn className="w-3.5 h-3.5" />
                السحابة
              </button>
            )}
          </div>
        </div>
      </header>

      <nav className="bg-white border-b border-slate-200 px-4 py-2 overflow-x-auto print:hidden">
        <div className="max-w-screen-2xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {navItems
              .filter((item) => !item.hidden)
              .map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className={`px-4 py-2.5 rounded-xl text-sm font-bold flex items-center gap-2 whitespace-nowrap transition ${
                      active
                        ? 'bg-emerald-600 text-white shadow-sm'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                    {item.shortcut && (
                      <span
                        className={`text-[0.65rem] px-1.5 py-0.5 rounded font-mono hidden sm:inline ${
                          active ? 'bg-emerald-700 text-emerald-100' : 'bg-slate-200 text-slate-500'
                        }`}
                      >
                        {item.shortcut}
                      </span>
                    )}
                  </button>
                );
              })}
          </div>

          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="md:hidden p-2 rounded-xl bg-slate-100 text-slate-600"
            aria-label="بحث سريع"
          >
            <Search className="w-4 h-4" />
          </button>
        </div>
      </nav>

      <main
        className={
          activeTab === 'pos'
            ? 'flex-1 w-full p-2 sm:p-3'
            : 'flex-1 max-w-screen-2xl w-full mx-auto p-3 sm:p-5 2xl:p-6'
        }
      >
        {children}
      </main>

      {pendingRole && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-xs w-full p-5 max-h-[92dvh] overflow-y-auto custom-scrollbar shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-extrabold text-slate-800 text-sm flex items-center gap-1.5">
                <KeyRound className="w-4 h-4 text-emerald-600" />
                رمز صلاحيات الإدارة (PIN)
              </h3>
              <button
                type="button"
                onClick={() => setPendingRole(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleVerifyPinSubmit} className="space-y-3">
              <p className="text-xs text-slate-500">
                أدخل رمز PIN للانتقال إلى وضع{' '}
                <strong>{pendingRole === 'owner' ? 'صاحب المحل' : 'المدير'}</strong>.
              </p>
              <input
                type="password"
                inputMode="numeric"
                autoFocus
                required
                placeholder="••••"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                className="w-full p-3 rounded-xl border border-slate-300 text-center text-lg font-mono tracking-widest"
              />
              {pinError && <p className="text-xs font-bold text-rose-600">{pinError}</p>}
              <button
                type="submit"
                className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs"
              >
                تأكيد والدخول
              </button>
            </form>
          </div>
        </div>
      )}

      {loginModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 max-h-[92dvh] overflow-y-auto custom-scrollbar shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-bold text-slate-800">تسجيل الدخول السحابي (Supabase)</h3>
              <button
                type="button"
                onClick={() => setLoginModalOpen(false)}
                className="text-slate-400"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleLogin} className="space-y-3">
              <input
                type="email"
                required
                placeholder="البريد الإلكتروني"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full p-3 rounded-xl border border-slate-300 text-sm"
              />
              <input
                type="password"
                required
                placeholder="كلمة المرور"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full p-3 rounded-xl border border-slate-300 text-sm"
              />
              {authError && <p className="text-xs text-rose-600">{authError}</p>}
              <button
                type="submit"
                className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl"
              >
                دخول ومزامنة المتجر
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}