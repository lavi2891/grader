import { useCallback, useEffect, useState } from 'react';
import { GeneratorView } from './generator/GeneratorView';
import { ClassResultsView } from './results/ClassResultsView';
import { ScannerView } from './scanner/ScannerView';
import { getGraderStore } from './storage/db';

type AppTab = 'generate' | 'scan' | 'results';

export function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('generate');
  const [activeSessionSignature, setActiveSessionSignature] = useState<string | null>(null);
  const [totalSavedScans, setTotalSavedScans] = useState(0);

  const refreshSavedCount = useCallback(async () => {
    try {
      const sessions = await getGraderStore().listSessions();
      const total = sessions.reduce((sum, s) => sum + s.scanCount, 0);
      setTotalSavedScans(total);
      if (sessions.length > 0) {
        setActiveSessionSignature((prev) =>
          prev && sessions.some((s) => s.signature === prev) ? prev : sessions[0]!.signature
        );
      } else {
        setActiveSessionSignature(null);
      }
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    void refreshSavedCount();
  }, [refreshSavedCount]);

  function handleSessionUpdated(signature: string) {
    setActiveSessionSignature(signature);
    void refreshSavedCount();
  }

  function handleOpenClassResults(signature: string) {
    setActiveSessionSignature(signature);
    setActiveTab('results');
    void refreshSavedCount();
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="no-print sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-sm font-black text-white">
              OMR
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-900 sm:text-lg">
                בודק מבחנים אמריקאיים
              </h1>
              <p className="text-xs text-slate-500">
                100% מקומי בדפדפן • ללא שרת • OMR קלאסי (א׳–ד׳)
              </p>
            </div>
          </div>

          <nav className="flex flex-wrap rounded-xl bg-slate-100 p-1" aria-label="ניווט ראשי">
            <button
              type="button"
              onClick={() => setActiveTab('generate')}
              className={`rounded-lg px-3.5 py-2 text-sm font-semibold transition ${
                activeTab === 'generate'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              יצירת דף תשובות
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('scan')}
              className={`rounded-lg px-3.5 py-2 text-sm font-semibold transition ${
                activeTab === 'scan'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              סריקה ובדיקה
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('results')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold transition ${
                activeTab === 'results'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>תוצאות כיתה</span>
              {totalSavedScans > 0 && (
                <span className="rounded-full bg-emerald-600 px-1.5 py-0.5 text-[11px] leading-none font-extrabold text-white">
                  {totalSavedScans}
                </span>
              )}
            </button>
          </nav>
        </div>
      </header>

      <main>
        {activeTab === 'generate' && <GeneratorView />}
        {activeTab === 'scan' && (
          <ScannerView
            activeSessionSignature={activeSessionSignature}
            onSessionUpdated={handleSessionUpdated}
            onOpenClassResults={handleOpenClassResults}
          />
        )}
        {activeTab === 'results' && (
          <ClassResultsView
            selectedSessionSignature={activeSessionSignature}
            onSelectSession={setActiveSessionSignature}
            onGoToScanner={() => setActiveTab('scan')}
            onSessionsChanged={() => void refreshSavedCount()}
          />
        )}
      </main>
    </div>
  );
}
