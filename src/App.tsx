import { useCallback, useEffect, useState } from 'react';
import { ClassesView } from './classes/ClassesView';
import { SettingsModal } from './components/SettingsModal';
import { GeneratorView } from './generator/GeneratorView';
import { ClassResultsView } from './results/ClassResultsView';
import { ScannerView } from './scanner/ScannerView';
import { getGraderStore } from './storage/db';

type AppTab = 'classes' | 'generate' | 'scan' | 'results';

export function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('generate');
  const [activeSessionSignature, setActiveSessionSignature] = useState<string | null>(null);
  const [totalSavedScans, setTotalSavedScans] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dataVersion, setDataVersion] = useState(0);
  const [preselectedClassForGenerator, setPreselectedClassForGenerator] = useState<string | null>(
    null
  );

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
  }, [refreshSavedCount, dataVersion]);

  function handleSessionUpdated(signature: string) {
    setActiveSessionSignature(signature);
    void refreshSavedCount();
  }

  function handleOpenClassResults(signature: string) {
    setActiveSessionSignature(signature);
    setActiveTab('results');
    void refreshSavedCount();
  }

  function handleCreateQuizForClass(rosterId: string) {
    setPreselectedClassForGenerator(rosterId);
    setActiveTab('generate');
  }

  function handleDataChangedFromSettings() {
    setDataVersion((v) => v + 1);
    void refreshSavedCount();
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="no-print sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div
              className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-white"
              aria-hidden="true"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-5 w-5"
              >
                <path d="M9 11l3 3L22 4" />
                <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
              </svg>
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-900 sm:text-lg">
                בודק מבחנים אמריקאיים
              </h1>
              <p className="text-xs text-slate-500">
                100% מקומי בדפדפן • ללא שרת • שאלות א׳–ד׳
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <nav className="flex flex-wrap rounded-xl bg-slate-100 p-1" aria-label="ניווט ראשי">
              <button
                type="button"
                onClick={() => setActiveTab('classes')}
                className={`rounded-lg px-3.5 py-2 text-sm font-semibold transition ${
                  activeTab === 'classes'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                כיתות
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('generate')}
                className={`rounded-lg px-3.5 py-2 text-sm font-semibold transition ${
                  activeTab === 'generate'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                בניית מחוון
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
                סריקה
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
                <span>ציונים</span>
                {totalSavedScans > 0 && (
                  <span className="rounded-full bg-emerald-600 px-1.5 py-0.5 text-[11px] leading-none font-extrabold text-white">
                    {totalSavedScans}
                  </span>
                )}
              </button>
            </nav>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="הגדרות וגיבוי"
              title="הגדרות וגיבוי מקומי"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 shadow-2xs transition hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-5 w-5"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
          </div>
        </div>
      </header>

      <main>
        {activeTab === 'classes' && (
          <ClassesView
            dataVersion={dataVersion}
            onOpenQuizResults={handleOpenClassResults}
            onCreateQuizForClass={handleCreateQuizForClass}
            onDataChanged={() => void refreshSavedCount()}
          />
        )}
        {activeTab === 'generate' && (
          <GeneratorView
            initialClassId={preselectedClassForGenerator}
            onClearInitialClass={() => setPreselectedClassForGenerator(null)}
            onGoToClasses={() => setActiveTab('classes')}
            dataVersion={dataVersion}
          />
        )}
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
            dataVersion={dataVersion}
          />
        )}
      </main>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onDataChanged={handleDataChangedFromSettings}
      />
    </div>
  );
}
