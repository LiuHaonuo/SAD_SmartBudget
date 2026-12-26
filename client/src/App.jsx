import { useCallback, useEffect, useRef, useState } from 'react';
import Header from './components/Header';
import BottomNav from './components/BottomNav';
import Toast from './components/Toast';
import RecordPage from './pages/RecordPage';
import DashboardPage from './pages/DashboardPage';
import BudgetPage from './pages/BudgetPage';
import LedgerPage from './pages/LedgerPage';
import { currentMonth } from './lib/format';

export default function App() {
  const [tab, setTab] = useState('record');
  const [month] = useState(currentMonth());
  const [refreshKey, setRefreshKey] = useState(0);
  const [ledgerFilter, setLedgerFilter] = useState(null);
  const [toast, setToast] = useState(null);
  const timerRef = useRef(null);

  const showToast = useCallback((message) => {
    if (!message) return;
    setToast({ message, id: Date.now() });
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setToast(null), 2200);
  }, []);

  const refresh = useCallback(() => setRefreshKey((key) => key + 1), []);

  useEffect(() => {
    // 离线队列同步成功（哪怕当前不在记账页）也要让当前页面重新获取最新摘要/流水。
    const onSynced = () => refresh();
    window.addEventListener('budget-sync', onSynced);
    return () => window.removeEventListener('budget-sync', onSynced);
  }, [refresh]);

  const navigate = (next) => {
    setTab(next);
    if (next !== 'ledger') setLedgerFilter(null);
  };

  const openCategory = (categoryId) => {
    setLedgerFilter(categoryId);
    setTab('ledger');
  };

  const handleBudgetSaved = () => {
    refresh();
    setTab('dashboard');
  };

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-md flex-col bg-slate-100 shadow-xl">
      <Header month={month} />

      <main key={tab} className="flex-1 animate-fadeIn px-4 pb-nav pt-4">
        {tab === 'record' && (
          <RecordPage refreshKey={refreshKey} onChanged={refresh} showToast={showToast} />
        )}

        {tab === 'dashboard' && (
          <DashboardPage
            month={month}
            refreshKey={refreshKey}
            onNavigate={navigate}
            onOpenCategory={openCategory}
            showToast={showToast}
          />
        )}

        {tab === 'budget' && (
          <BudgetPage month={month} onSaved={handleBudgetSaved} showToast={showToast} />
        )}

        {tab === 'ledger' && (
          <LedgerPage
            filterCategoryId={ledgerFilter}
            onClearFilter={() => setLedgerFilter(null)}
            refreshKey={refreshKey}
            onChanged={refresh}
            showToast={showToast}
          />
        )}
      </main>

      <BottomNav active={tab} onChange={navigate} />
      <Toast toast={toast} />
    </div>
  );
}
