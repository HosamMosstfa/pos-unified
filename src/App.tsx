import { useEffect, useState } from 'react';
import { AuthProvider } from './features/auth/AuthContext';
import { SettingsProvider } from './features/settings/SettingsContext';
import { AppShell, type ActiveTab } from './shared/components/AppShell';
import { CommandPaletteModal } from './shared/components/CommandPaletteModal';
import { SettingsModal } from './shared/components/SettingsModal';
import { PosPage } from './features/pos/PosPage';
import { ReturnsExchangePage } from './features/returns/ReturnsExchangePage';
import { ProductsPage } from './features/products/ProductsPage';
import { InventoryPage } from './features/inventory/InventoryPage';
import { SuppliersPurchasesPage } from './features/suppliers/SuppliersPurchasesPage';
import { CustomersPage } from './features/customers/CustomersPage';
import { ShiftsReportsPage } from './features/shifts-reports/ShiftsReportsPage';
import { seedInitialArabicData } from './infrastructure/db/dexie';
import { flushOutbox } from './infrastructure/sync/outboxService';

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('pos');
  const [offlineSimulated, setOfflineSimulated] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [preselectedCustomerId, setPreselectedCustomerId] = useState<string | null>(null);
  const [preselectedSaleId, setPreselectedSaleId] = useState<string | null>(null);

  useEffect(() => {
    void seedInitialArabicData();

    const handleOnline = () => {
      if (!offlineSimulated) void flushOutbox(false);
    };
    window.addEventListener('online', handleOnline);
    const interval = setInterval(() => {
      if (!offlineSimulated) void flushOutbox(false);
    }, 10000);

    return () => {
      window.removeEventListener('online', handleOnline);
      clearInterval(interval);
    };
  }, [offlineSimulated]);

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
    <AuthProvider>
      <SettingsProvider>
        <AppShell
          activeTab={activeTab}
          setActiveTab={(tab) => handleNavigate(tab)}
          offlineSimulated={offlineSimulated}
          setOfflineSimulated={setOfflineSimulated}
          onOpenCommandPalette={() => setCommandOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
        >
          {activeTab === 'pos' && <PosPage offlineSimulated={offlineSimulated} />}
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
        </AppShell>

        <CommandPaletteModal
          open={commandOpen}
          onClose={() => setCommandOpen(false)}
          onNavigate={handleNavigate}
          onOpenSettings={() => setSettingsOpen(true)}
        />

        <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      </SettingsProvider>
    </AuthProvider>
  );
}

export default App;
