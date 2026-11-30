import { useEffect, useState, lazy, Suspense } from 'react';
import { AuthProvider } from './features/auth/AuthContext';
import { useAuth } from './features/auth/auth-context';
import { SettingsProvider } from './features/settings/SettingsContext';
import { AppShell, type ActiveTab } from './shared/components/AppShell';
import { PosPage } from './features/pos/PosPage';
import { seedInitialArabicData } from './infrastructure/db/dexie';
import { LoginScreen } from './features/auth/LoginScreen';
import { StoreOnboarding } from './features/auth/StoreOnboarding';
import {
  flushOutbox,
  getClockSkewMs,
  pullDeltaFromSupabase,
} from './infrastructure/sync/outboxService';

const ReturnsExchangePage = lazy(() =>
  import('./features/returns/ReturnsExchangePage').then((m) => ({
    default: m.ReturnsExchangePage,
  })),
);
const ProductsPage = lazy(() =>
  import('./features/products/ProductsPage').then((m) => ({ default: m.ProductsPage })),
);
const InventoryPage = lazy(() =>
  import('./features/inventory/InventoryPage').then((m) => ({ default: m.InventoryPage })),
);
const SuppliersPurchasesPage = lazy(() =>
  import('./features/suppliers/SuppliersPurchasesPage').then((m) => ({
    default: m.SuppliersPurchasesPage,
  })),
);
const CustomersPage = lazy(() =>
  import('./features/customers/CustomersPage').then((m) => ({ default: m.CustomersPage })),
);
const ShiftsReportsPage = lazy(() =>
  import('./features/shifts-reports/ShiftsReportsPage').then((m) => ({
    default: m.ShiftsReportsPage,
  })),
);
const CommandPaletteModal = lazy(() =>
  import('./shared/components/CommandPaletteModal').then((m) => ({
    default: m.CommandPaletteModal,
  })),
);
const SettingsModal = lazy(() =>
  import('./shared/components/SettingsModal').then((m) => ({ default: m.SettingsModal })),
);

function TabLoadingFallback() {
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-xs font-bold text-slate-400 animate-pulse">
      جاري تجهيز الشاشة...
    </div>
  );
}

function MainWorkspace() {
  const { storeId, role, permissions } = useAuth();
  const [clockSkewMinutes, setClockSkewMinutes] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('pos');
  const [offlineSimulated, setOfflineSimulated] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [preselectedCustomerId, setPreselectedCustomerId] = useState<string | null>(null);
  const [preselectedSaleId, setPreselectedSaleId] = useState<string | null>(null);

  const canAccessSettings = role === 'owner' || permissions.canManageSettings;

  useEffect(() => {
    void seedInitialArabicData(storeId);
    void flushOutbox(offlineSimulated).then(() => pullDeltaFromSupabase(storeId, offlineSimulated));

    const handleOnline = () => {
      if (!offlineSimulated) {
        void flushOutbox(false).then(() => pullDeltaFromSupabase(storeId, false));
      }
    };
    window.addEventListener('online', handleOnline);
    const interval = setInterval(() => {
      if (!offlineSimulated) {
        void flushOutbox(false).then(() => pullDeltaFromSupabase(storeId, false));
      }
    }, 15000);

    return () => {
      window.removeEventListener('online', handleOnline);
      clearInterval(interval);
    };
  }, [storeId, offlineSimulated]);

  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      const skew = await getClockSkewMs();
      if (cancelled || skew === null) return;
      setClockSkewMinutes(Math.abs(skew) > 5 * 60_000 ? Math.round(skew / 60_000) : null);
    };
    void check();
    const timer = setInterval(() => void check(), 5 * 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const handleGlobalShortcuts = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
        return;
      }
      if (e.key === 'F1') {
        e.preventDefault();
        setActiveTab('pos');
      } else if (e.key === 'F3') {
        e.preventDefault();
        setPreselectedSaleId(null);
        setActiveTab('returns');
      } else if (e.key === 'F8') {
        e.preventDefault();
        setActiveTab('customers');
      } else if (e.key === 'F9') {
        e.preventDefault();
        setActiveTab('reports');
      } else if (e.key === 'F10') {
        e.preventDefault();
        setActiveTab('suppliers');
      }
    };

    window.addEventListener('keydown', handleGlobalShortcuts);
    return () => window.removeEventListener('keydown', handleGlobalShortcuts);
  }, []);

  const handleNavigate = (tab: ActiveTab, entityId?: string) => {
    if (tab === 'customers') {
      setPreselectedCustomerId(entityId ?? null);
    } else if (tab === 'returns') {
      setPreselectedSaleId(entityId ?? null);
    } else {
      setPreselectedCustomerId(null);
      setPreselectedSaleId(null);
    }
    setActiveTab(tab);
  };

  const handleOpenSettings = () => {
    if (canAccessSettings) {
      setSettingsOpen(true);
    }
  };

  return (
    <>
      {clockSkewMinutes !== null && (
        <div className="bg-rose-600 text-white text-center text-xs font-bold py-1.5 print:hidden">
          ساعة الجهاز مختلفة عن الوقت الحقيقي بحوالي {Math.abs(clockSkewMinutes)} دقيقة. اضبط
          التاريخ والوقت قبل البيع.
        </div>
      )}
      <AppShell
        activeTab={activeTab}
        setActiveTab={(tab) => handleNavigate(tab)}
        offlineSimulated={offlineSimulated}
        setOfflineSimulated={setOfflineSimulated}
        onOpenCommandPalette={() => setCommandOpen(true)}
        onOpenSettings={handleOpenSettings}
      >
        {activeTab === 'pos' && <PosPage offlineSimulated={offlineSimulated} />}

        <Suspense fallback={<TabLoadingFallback />}>
          {activeTab === 'returns' && (
            <ReturnsExchangePage
              offlineSimulated={offlineSimulated}
              preselectedSaleId={preselectedSaleId}
            />
          )}
          {activeTab === 'products' && <ProductsPage />}
          {activeTab === 'inventory' && <InventoryPage />}
          {activeTab === 'suppliers' && (
            <SuppliersPurchasesPage offlineSimulated={offlineSimulated} />
          )}
          {activeTab === 'customers' && (
            <CustomersPage preselectedCustomerId={preselectedCustomerId} />
          )}
          {activeTab === 'reports' && (
            <ShiftsReportsPage
              onOpenReturnForSale={(saleId) => {
                setPreselectedSaleId(saleId);
                setActiveTab('returns');
              }}
            />
          )}
        </Suspense>
      </AppShell>

      {commandOpen && (
        <Suspense fallback={null}>
          <CommandPaletteModal
            open={commandOpen}
            onClose={() => setCommandOpen(false)}
            onNavigate={handleNavigate}
            onOpenSettings={handleOpenSettings}
          />
        </Suspense>
      )}

      {settingsOpen && canAccessSettings && (
        <Suspense fallback={null}>
          <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
        </Suspense>
      )}
    </>
  );
}

function AuthGate() {
  const { isLoading, requiresLogin, isPasswordRecovery, hasNoStore, memberships } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm font-bold text-slate-400">
        جاري التحميل...
      </div>
    );
  }

  if (requiresLogin || isPasswordRecovery) {
    return <LoginScreen />;
  }

  if (hasNoStore && memberships.length === 0) {
    return <StoreOnboarding />;
  }

  return (
    <SettingsProvider>
      <MainWorkspace />
    </SettingsProvider>
  );
}

export function App() {
  return (
    <AuthProvider>
      <AuthGate />
    </AuthProvider>
  );
}

export default App;
