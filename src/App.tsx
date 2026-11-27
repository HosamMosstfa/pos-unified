import { useEffect, useState, lazy, Suspense } from 'react';
import { AuthProvider } from './features/auth/AuthContext';
import { useAuth } from './features/auth/auth-context';
import { SettingsProvider } from './features/settings/SettingsContext';
import { AppShell, type ActiveTab } from './shared/components/AppShell';
import { PosPage } from './features/pos/PosPage';
import { seedInitialArabicData } from './infrastructure/db/dexie';
import { flushOutbox, pullDeltaFromSupabase } from './infrastructure/sync/outboxService';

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
  const { storeId } = useAuth();
  const [activeTab, setActiveTab] = useState<ActiveTab>('pos');
  const [offlineSimulated, setOfflineSimulated] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [preselectedCustomerId, setPreselectedCustomerId] = useState<string | null>(null);
  const [preselectedSaleId, setPreselectedSaleId] = useState<string | null>(null);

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

  return (
    <>
      <AppShell
        activeTab={activeTab}
        setActiveTab={(tab) => handleNavigate(tab)}
        offlineSimulated={offlineSimulated}
        setOfflineSimulated={setOfflineSimulated}
        onOpenCommandPalette={() => setCommandOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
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
            onOpenSettings={() => setSettingsOpen(true)}
          />
        </Suspense>
      )}

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
        </Suspense>
      )}
    </>
  );
}

export function App() {
  return (
    <AuthProvider>
      <SettingsProvider>
        <MainWorkspace />
      </SettingsProvider>
    </AuthProvider>
  );
}

export default App;
