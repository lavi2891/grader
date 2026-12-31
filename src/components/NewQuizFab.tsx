export interface NewQuizFabProps {
  onClick: () => void;
}

/**
 * Prominent indigo Floating Action Button (FAB) shown on the main home view.
 * Positioned in the RTL trailing corner (bottom-left) with mobile safe-area inset padding.
 */
export function NewQuizFab({ onClick }: NewQuizFabProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="+ בוחן חדש"
      data-testid="home-new-quiz-fab"
      className="no-print fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom))] left-[calc(1.25rem+env(safe-area-inset-left))] z-30 inline-flex items-center gap-2 rounded-full bg-indigo-600 px-5 py-3.5 text-sm font-extrabold text-white shadow-md shadow-indigo-600/20 transition hover:-translate-y-0.5 hover:bg-indigo-700 hover:shadow-lg hover:shadow-indigo-600/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 active:scale-[0.98] active:bg-indigo-800 sm:bottom-6 sm:left-6 sm:px-6 sm:py-3.5 sm:text-base"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-5 w-5 shrink-0"
        aria-hidden="true"
      >
        <line x1="12" y1="5" x2="12" y2="19" />
        <line x1="5" y1="12" x2="19" y2="12" />
      </svg>
      <span>בוחן חדש</span>
    </button>
  );
}
