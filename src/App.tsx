import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ClassesView } from './classes/ClassesView';
import { DetailedGuidePage } from './components/DetailedGuidePage';
import { OnboardingModal } from './components/OnboardingModal';
import { SettingsModal } from './components/SettingsModal';
import { GeneratorView } from './generator/GeneratorView';
import { createOnboardingFlowActions } from './help/helpFlow';
import {
  applyOnboardingDismissPreference,
  loadOnboardingSeen,
} from './help/onboardingStorage';
import { ClassResultsView } from './results/ClassResultsView';
import { ScannerView } from './scanner/ScannerView';
import {
  buildHashRoute,
  parseHashRoute,
  readAppHistoryState,
  type AppHistoryState,
  type AppView,
  type ParsedHashRoute,
} from './shared/hashRouter';
import { getGraderStore } from './storage/db';

function getInitialRoute(): ParsedHashRoute {
  if (typeof window === 'undefined') {
    return { view: 'home', quizSignature: null };
  }
  return parseHashRoute(window.location.hash);
}

export function App() {
  const [initialRoute] = useState<ParsedHashRoute>(getInitialRoute);
  const [activeView, setActiveView] = useState<AppView>(initialRoute.view);
  const [activeSessionSignature, setActiveSessionSignature] = useState<string | null>(() => {
    if (initialRoute.quizSignature) return initialRoute.quizSignature;
    if (typeof window !== 'undefined') {
      return readAppHistoryState(window.history.state).quizSignature ?? null;
    }
    return null;
  });
  const [totalSavedScans, setTotalSavedScans] = useState(0);
  const [savedClassesCount, setSavedClassesCount] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dontShowOnboardingAgain, setDontShowOnboardingAgain] = useState<boolean>(() =>
    loadOnboardingSeen()
  );
  const [onboardingOpen, setOnboardingOpen] = useState<boolean>(
    () => initialRoute.view !== 'guide' && !loadOnboardingSeen()
  );
  const [dataVersion, setDataVersion] = useState(0);
  const [preselectedClassForGenerator, setPreselectedClassForGenerator] = useState<string | null>(
    null
  );

  const activeViewRef = useRef<AppView>(activeView);
  activeViewRef.current = activeView;
  const settingsHistoryPushedRef = useRef(false);
  const onboardingHistoryPushedRef = useRef(false);
  const guideOpenedFromAppRef = useRef(false);
  const dontShowOnboardingRef = useRef(dontShowOnboardingAgain);
  const isFirstViewRenderRef = useRef(true);

  const handleDontShowOnboardingChange = useCallback((checked: boolean) => {
    dontShowOnboardingRef.current = checked;
    setDontShowOnboardingAgain(checked);
  }, []);

  const navigateTo = useCallback(
    (nextView: AppView, options?: { quizSignature?: string | null; replace?: boolean }) => {
      const nextHash = buildHashRoute(nextView);
      const nextState: AppHistoryState =
        nextView === 'results' && options?.quizSignature
          ? { quizSignature: options.quizSignature }
          : {};

      setActiveView(nextView);
      settingsHistoryPushedRef.current = false;
      setSettingsOpen(false);
      onboardingHistoryPushedRef.current = false;
      setOnboardingOpen(false);
      if (nextView !== 'guide') {
        guideOpenedFromAppRef.current = false;
      }

      if (typeof window === 'undefined') return;

      const isSameHash = window.location.hash === nextHash;
      if (options?.replace || isSameHash) {
        window.history.replaceState(nextState, '', nextHash);
      } else {
        window.history.pushState(nextState, '', nextHash);
      }
    },
    []
  );

  const handleOpenSettings = useCallback(() => {
    onboardingHistoryPushedRef.current = false;
    setOnboardingOpen(false);
    setSettingsOpen(true);
    if (typeof window === 'undefined') return;
    const currentState = readAppHistoryState(window.history.state);
    if (!currentState.settingsModal) {
      const modalState: AppHistoryState = {
        ...(currentState.quizSignature ? { quizSignature: currentState.quizSignature } : {}),
        settingsModal: true,
      };
      window.history.pushState(modalState, '', window.location.href);
      settingsHistoryPushedRef.current = true;
    }
  }, []);

  const handleCloseSettings = useCallback(() => {
    setSettingsOpen(false);
    if (typeof window === 'undefined') return;
    if (
      settingsHistoryPushedRef.current &&
      readAppHistoryState(window.history.state).settingsModal
    ) {
      settingsHistoryPushedRef.current = false;
      window.history.back();
    } else {
      settingsHistoryPushedRef.current = false;
    }
  }, []);

  const handleOpenOnboarding = useCallback(() => {
    const persisted = loadOnboardingSeen();
    dontShowOnboardingRef.current = persisted;
    setDontShowOnboardingAgain(persisted);
    settingsHistoryPushedRef.current = false;
    setSettingsOpen(false);
    setOnboardingOpen(true);
    if (typeof window === 'undefined') return;
    const currentState = readAppHistoryState(window.history.state);
    if (!currentState.helpModal) {
      const modalState: AppHistoryState = {
        ...(currentState.quizSignature ? { quizSignature: currentState.quizSignature } : {}),
        helpModal: true,
      };
      window.history.pushState(modalState, '', window.location.href);
      onboardingHistoryPushedRef.current = true;
    }
  }, []);

  const onboardingFlow = useMemo(
    () =>
      createOnboardingFlowActions({
        closeOnboarding: () => {
          setOnboardingOpen(false);
        },
        navigateToGenerator: () => {
          const replaceModalEntry = onboardingHistoryPushedRef.current;
          navigateTo('generate', { replace: replaceModalEntry });
        },
        openDetailedGuide: () => {
          const replaceModalEntry = onboardingHistoryPushedRef.current;
          if (activeViewRef.current !== 'guide') {
            guideOpenedFromAppRef.current = true;
          }
          navigateTo('guide', { replace: replaceModalEntry });
        },
      }),
    [navigateTo]
  );

  const handleCloseOnboarding = useCallback(() => {
    onboardingFlow.dismiss(dontShowOnboardingRef.current);
    if (typeof window === 'undefined') return;
    if (onboardingHistoryPushedRef.current && readAppHistoryState(window.history.state).helpModal) {
      onboardingHistoryPushedRef.current = false;
      window.history.back();
    } else {
      onboardingHistoryPushedRef.current = false;
    }
  }, [onboardingFlow]);

  const handleStartBuildingFromOnboarding = useCallback(() => {
    onboardingFlow.startBuildingKey(dontShowOnboardingRef.current);
  }, [onboardingFlow]);

  const handleSwitchOnboardingToGuide = useCallback(() => {
    onboardingFlow.openDetailedGuide(dontShowOnboardingRef.current);
  }, [onboardingFlow]);

  const handleBackFromGuide = useCallback(() => {
    if (guideOpenedFromAppRef.current && typeof window !== 'undefined') {
      guideOpenedFromAppRef.current = false;
      window.history.back();
      return;
    }
    navigateTo('home');
  }, [navigateTo]);

  // Normalize initial hash and sync state with browser Back/Forward & direct hash edits
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const canonicalInitialHash = buildHashRoute(initialRoute.view, {
      quizSignature: initialRoute.quizSignature,
    });
    const initialHistoryState = readAppHistoryState(window.history.state);
    if (
      window.location.hash !== canonicalInitialHash ||
      initialHistoryState.settingsModal ||
      initialHistoryState.helpModal
    ) {
      const cleanedState: AppHistoryState = initialHistoryState.quizSignature
        ? { quizSignature: initialHistoryState.quizSignature }
        : {};
      window.history.replaceState(cleanedState, '', canonicalInitialHash);
    }

    const syncFromLocation = () => {
      const parsed = parseHashRoute(window.location.hash);
      const historyState = readAppHistoryState(window.history.state);

      const canonicalHash = buildHashRoute(parsed.view, {
        quizSignature: parsed.quizSignature,
      });
      if (window.location.hash !== canonicalHash) {
        window.history.replaceState(window.history.state, '', canonicalHash);
      }

      setActiveView(parsed.view);
      if (parsed.view !== 'guide') {
        guideOpenedFromAppRef.current = false;
      }

      if (parsed.view === 'results') {
        const resolvedSig = parsed.quizSignature ?? historyState.quizSignature ?? null;
        if (resolvedSig) {
          setActiveSessionSignature(resolvedSig);
        }
      }

      const settingsModalOpen = Boolean(historyState.settingsModal);
      settingsHistoryPushedRef.current = settingsModalOpen;
      setSettingsOpen(settingsModalOpen);

      const helpModalOpen = Boolean(historyState.helpModal);
      if (onboardingHistoryPushedRef.current && !helpModalOpen) {
        applyOnboardingDismissPreference(dontShowOnboardingRef.current);
      }
      onboardingHistoryPushedRef.current = helpModalOpen;
      setOnboardingOpen(helpModalOpen);
    };

    window.addEventListener('popstate', syncFromLocation);
    window.addEventListener('hashchange', syncFromLocation);
    return () => {
      window.removeEventListener('popstate', syncFromLocation);
      window.removeEventListener('hashchange', syncFromLocation);
    };
  }, [initialRoute]);

  useEffect(() => {
    if (isFirstViewRenderRef.current) {
      isFirstViewRenderRef.current = false;
      return;
    }
    if (typeof window !== 'undefined') {
      window.scrollTo(0, 0);
    }
  }, [activeView]);

  const refreshSavedCount = useCallback(async () => {
    try {
      const store = getGraderStore();
      const [sessions, rosters] = await Promise.all([store.listSessions(), store.listRosters()]);
      const activeSessions = sessions.filter((s) => !s.archived);
      const total = activeSessions.reduce((sum, s) => sum + s.scanCount, 0);
      setTotalSavedScans(total);
      setSavedClassesCount(rosters.length);
      if (sessions.length > 0) {
        setActiveSessionSignature((prev) =>
          prev && sessions.some((s) => s.signature === prev)
            ? prev
            : (activeSessions[0]?.signature ?? null)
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
    navigateTo('results', { quizSignature: signature });
    void refreshSavedCount();
  }

  function handleCreateQuizForClass(rosterId: string) {
    setPreselectedClassForGenerator(rosterId);
    navigateTo('generate');
  }

  function handleDataChangedFromSettings() {
    setDataVersion((v) => v + 1);
    void refreshSavedCount();
  }

  const isHome = activeView === 'home';

  return (
    <div className="min-h-screen w-full max-w-[100vw] overflow-x-hidden bg-slate-50 text-slate-900">
      <header className="no-print sticky top-0 z-20 w-full max-w-full overflow-x-hidden border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-6 sm:py-3 lg:flex-nowrap lg:px-8">
          <button
            type="button"
            onClick={() => navigateTo('home')}
            title={isHome ? undefined : 'חזרה למסך הבית'}
            aria-label={isHome ? 'בודק מבחנים אמריקאיים' : 'חזרה למסך הבית'}
            className="order-1 flex min-w-0 flex-1 items-center gap-2.5 rounded-xl text-right transition hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 sm:gap-3 lg:flex-initial"
          >
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white sm:h-10 sm:w-10 sm:rounded-xl"
              aria-hidden="true"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 sm:h-5 sm:w-5"
              >
                <path d="M9 11l3 3L22 4" />
                <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
              </svg>
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-bold text-slate-900 sm:text-lg">
                בודק מבחנים אמריקאיים
              </h1>
              <p className="hidden truncate text-xs text-slate-500 sm:block">
                100% מקומי בדפדפן • ללא שרת • שאלות א׳–ד׳
              </p>
            </div>
          </button>

          {!isHome && (
            <div className="order-3 flex w-full min-w-0 items-center gap-1.5 sm:gap-2 lg:order-2 lg:mr-auto lg:w-auto">
              <button
                type="button"
                onClick={() => navigateTo('home')}
                aria-label="מסך הבית"
                title="מסך הבית"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 shadow-2xs transition hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 sm:h-10 sm:w-10"
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-4 w-4 sm:h-5 sm:w-5"
                  aria-hidden="true"
                >
                  <path d="M3 10.5 12 3l9 7.5" />
                  <path d="M5 9.5V20a1 1 0 0 0 1 1h4.5v-6h3v6H18a1 1 0 0 0 1-1V9.5" />
                </svg>
              </button>

              <nav
                className="flex min-w-0 flex-1 items-center rounded-xl bg-slate-100 p-0.5 sm:p-1 lg:flex-none"
                aria-label="ניווט ראשי"
              >
                <button
                  type="button"
                  onClick={() => navigateTo('classes')}
                  className={`flex-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-center text-xs font-semibold transition sm:px-3.5 sm:py-2 sm:text-sm lg:flex-none ${
                    activeView === 'classes'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  כיתות
                </button>
                <button
                  type="button"
                  onClick={() => navigateTo('generate')}
                  className={`flex-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-center text-xs font-semibold transition sm:px-3.5 sm:py-2 sm:text-sm lg:flex-none ${
                    activeView === 'generate'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span className="sm:hidden">מחוון</span>
                  <span className="hidden sm:inline">בניית מחוון</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigateTo('scan')}
                  className={`flex-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-center text-xs font-semibold transition sm:px-3.5 sm:py-2 sm:text-sm lg:flex-none ${
                    activeView === 'scan'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  סריקה
                </button>
                <button
                  type="button"
                  onClick={() => navigateTo('results')}
                  className={`inline-flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-semibold transition sm:gap-1.5 sm:px-3.5 sm:py-2 sm:text-sm lg:flex-none ${
                    activeView === 'results'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span>ציונים</span>
                  {totalSavedScans > 0 && (
                    <span className="rounded-full bg-emerald-600 px-1.5 py-0.5 text-[10px] leading-none font-extrabold text-white sm:text-[11px]">
                      {totalSavedScans}
                    </span>
                  )}
                </button>
              </nav>
            </div>
          )}

          <div className="order-2 flex shrink-0 items-center gap-1.5 sm:gap-2 lg:order-3">
            <button
              type="button"
              onClick={handleOpenOnboarding}
              aria-label="עזרה והתחלה מהירה"
              title="עזרה והתחלה מהירה"
              className="flex h-9 shrink-0 items-center justify-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50/70 px-2.5 text-indigo-800 shadow-2xs transition hover:bg-indigo-100 hover:text-indigo-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 sm:h-10 sm:px-3"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 shrink-0 sm:h-5 sm:w-5"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="10" />
                <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
              <span className="text-xs font-bold sm:text-sm">עזרה</span>
            </button>

            <button
              type="button"
              onClick={handleOpenSettings}
              aria-label="הגדרות וגיבוי"
              title="הגדרות וגיבוי מקומי"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 shadow-2xs transition hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 sm:h-10 sm:w-10"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 sm:h-5 sm:w-5"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
          </div>
        </div>
      </header>

      <main className="w-full max-w-full min-w-0 overflow-x-hidden">
        {isHome && (
          <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
            <div className="mb-6 text-center sm:mb-8">
              <h2 className="text-xl font-extrabold text-slate-900 sm:text-2xl">
                מה נרצה לעשות היום?
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                בחר פעולה כדי להתחיל — כל הנתונים נשמרים מקומית במכשיר שלך.
              </p>
            </div>

            <div
              role="navigation"
              aria-label="תפריט ראשי"
              className="grid grid-cols-2 gap-3.5 sm:gap-5"
            >
              {/* 1. Classes */}
              <button
                type="button"
                onClick={() => navigateTo('classes')}
                className="group relative flex min-h-[168px] flex-col items-center justify-center gap-3 rounded-2xl border border-slate-200 bg-white p-5 text-center shadow-sm transition hover:-translate-y-0.5 hover:border-blue-300 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 active:scale-[0.99] sm:min-h-[205px] sm:p-7"
              >
                {savedClassesCount > 0 && (
                  <span className="absolute top-3 left-3 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-bold text-blue-700">
                    {savedClassesCount}
                  </span>
                )}
                <div
                  className="flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-50 text-blue-700 transition group-hover:bg-blue-100 sm:h-16 sm:w-16"
                  aria-hidden="true"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-7 w-7 sm:h-8 sm:w-8"
                  >
                    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                    <circle cx="9" cy="7" r="4" />
                    <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                  </svg>
                </div>
                <div className="space-y-1">
                  <div className="text-base font-extrabold text-slate-900 sm:text-lg">כיתות</div>
                  <p className="text-xs leading-snug text-slate-500 sm:text-sm">
                    ניהול רשימות תלמידים וארכיון בחנים
                  </p>
                </div>
              </button>

              {/* 2. Generator */}
              <button
                type="button"
                onClick={() => navigateTo('generate')}
                className="group relative flex min-h-[168px] flex-col items-center justify-center gap-3 rounded-2xl border border-slate-200 bg-white p-5 text-center shadow-sm transition hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 active:scale-[0.99] sm:min-h-[205px] sm:p-7"
              >
                <div
                  className="flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-700 transition group-hover:bg-indigo-100 sm:h-16 sm:w-16"
                  aria-hidden="true"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-7 w-7 sm:h-8 sm:w-8"
                  >
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="9" y1="13" x2="15" y2="13" />
                    <line x1="9" y1="17" x2="13" y2="17" />
                  </svg>
                </div>
                <div className="space-y-1">
                  <div className="text-base font-extrabold text-slate-900 sm:text-lg">
                    בניית מחוון
                  </div>
                  <p className="text-xs leading-snug text-slate-500 sm:text-sm">
                    יצירת דף תשובות והדפסה
                  </p>
                </div>
              </button>

              {/* 3. Scanner */}
              <button
                type="button"
                onClick={() => navigateTo('scan')}
                className="group relative flex min-h-[168px] flex-col items-center justify-center gap-3 rounded-2xl border border-slate-200 bg-white p-5 text-center shadow-sm transition hover:-translate-y-0.5 hover:border-emerald-300 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 active:scale-[0.99] sm:min-h-[205px] sm:p-7"
              >
                <div
                  className="flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700 transition group-hover:bg-emerald-100 sm:h-16 sm:w-16"
                  aria-hidden="true"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-7 w-7 sm:h-8 sm:w-8"
                  >
                    <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                    <circle cx="12" cy="13" r="4" />
                  </svg>
                </div>
                <div className="space-y-1">
                  <div className="text-base font-extrabold text-slate-900 sm:text-lg">סריקה</div>
                  <p className="text-xs leading-snug text-slate-500 sm:text-sm">
                    בדיקה במצלמה (בודד או אצווה)
                  </p>
                </div>
              </button>

              {/* 4. Grades */}
              <button
                type="button"
                onClick={() => navigateTo('results')}
                className="group relative flex min-h-[168px] flex-col items-center justify-center gap-3 rounded-2xl border border-slate-200 bg-white p-5 text-center shadow-sm transition hover:-translate-y-0.5 hover:border-amber-300 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 active:scale-[0.99] sm:min-h-[205px] sm:p-7"
              >
                {totalSavedScans > 0 && (
                  <span className="absolute top-3 left-3 rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-extrabold text-white">
                    {totalSavedScans}
                  </span>
                )}
                <div
                  className="flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-50 text-amber-700 transition group-hover:bg-amber-100 sm:h-16 sm:w-16"
                  aria-hidden="true"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-7 w-7 sm:h-8 sm:w-8"
                  >
                    <line x1="18" y1="20" x2="18" y2="10" />
                    <line x1="12" y1="20" x2="12" y2="4" />
                    <line x1="6" y1="20" x2="6" y2="14" />
                  </svg>
                </div>
                <div className="space-y-1">
                  <div className="text-base font-extrabold text-slate-900 sm:text-lg">ציונים</div>
                  <p className="text-xs leading-snug text-slate-500 sm:text-sm">
                    צפייה בתוצאות וייצוא למשו״ב
                  </p>
                </div>
              </button>
            </div>
          </div>
        )}

        {activeView === 'classes' && (
          <ClassesView
            dataVersion={dataVersion}
            onOpenQuizResults={handleOpenClassResults}
            onCreateQuizForClass={handleCreateQuizForClass}
            onDataChanged={() => void refreshSavedCount()}
          />
        )}
        {activeView === 'generate' && (
          <GeneratorView
            initialClassId={preselectedClassForGenerator}
            onClearInitialClass={() => setPreselectedClassForGenerator(null)}
            onGoToClasses={() => navigateTo('classes')}
            dataVersion={dataVersion}
          />
        )}
        {activeView === 'scan' && (
          <ScannerView
            activeSessionSignature={activeSessionSignature}
            onSessionUpdated={handleSessionUpdated}
            onOpenClassResults={handleOpenClassResults}
          />
        )}
        {activeView === 'results' && (
          <ClassResultsView
            selectedSessionSignature={activeSessionSignature}
            onSelectSession={setActiveSessionSignature}
            onGoToScanner={() => navigateTo('scan')}
            onSessionsChanged={() => void refreshSavedCount()}
            dataVersion={dataVersion}
          />
        )}
        {activeView === 'guide' && <DetailedGuidePage onBack={handleBackFromGuide} />}
      </main>

      <SettingsModal
        open={settingsOpen}
        onClose={handleCloseSettings}
        onDataChanged={handleDataChangedFromSettings}
      />

      <OnboardingModal
        open={onboardingOpen}
        dontShowAgain={dontShowOnboardingAgain}
        onDontShowAgainChange={handleDontShowOnboardingChange}
        onClose={handleCloseOnboarding}
        onStartBuildingKey={handleStartBuildingFromOnboarding}
        onOpenDetailedGuide={handleSwitchOnboardingToGuide}
      />
    </div>
  );
}
