import { useState } from 'react';
import { GeneratorView } from './generator/GeneratorView';
import { ScannerView } from './scanner/ScannerView';

type AppTab = 'generate' | 'scan';

export function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('generate');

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

          <nav className="flex rounded-xl bg-slate-100 p-1" aria-label="ניווט ראשי">
            <button
              type="button"
              onClick={() => setActiveTab('generate')}
              className={`rounded-lg px-4 py-2 text-sm font-semibold transition ${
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
              className={`rounded-lg px-4 py-2 text-sm font-semibold transition ${
                activeTab === 'scan'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              סריקה ובדיקה
            </button>
          </nav>
        </div>
      </header>

      <main>{activeTab === 'generate' ? <GeneratorView /> : <ScannerView />}</main>
    </div>
  );
}
