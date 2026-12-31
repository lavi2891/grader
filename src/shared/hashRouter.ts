export type AppTab = 'classes' | 'generate' | 'scan' | 'results';
export type AppView = 'home' | AppTab | 'guide';

export interface ParsedHashRoute {
  view: AppView;
  quizSignature: string | null;
}

export interface AppHistoryState {
  quizSignature?: string | null;
  settingsModal?: boolean;
  helpModal?: boolean;
}

const ROUTE_TO_HASH: Record<AppView, string> = {
  home: '#/',
  classes: '#/classes',
  generate: '#/generator',
  scan: '#/scan',
  results: '#/results',
  guide: '#/guide',
};

const SEGMENT_TO_VIEW: Record<string, AppView> = {
  '': 'home',
  home: 'home',
  classes: 'classes',
  generator: 'generate',
  scan: 'scan',
  results: 'results',
  guide: 'guide',
};

/**
 * Parses `window.location.hash` into an `AppView` and optional `quizSignature`
 * (from `#/results?quiz=<signature>`). Unknown or malformed hashes cleanly fall
 * back to Home (`'home'`).
 */
export function parseHashRoute(rawHash: string): ParsedHashRoute {
  const trimmed = rawHash.trim();
  if (!trimmed || trimmed === '#' || trimmed === '#/') {
    return { view: 'home', quizSignature: null };
  }

  const withoutHash = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  const queryIndex = withoutHash.indexOf('?');
  const rawPath = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
  const rawQuery = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : '';

  // Normalize leading/trailing slashes and case on route path
  const normalizedPath = rawPath.replace(/^\/+/, '').replace(/\/+$/, '').toLowerCase();

  // Reject nested unknown segments (e.g. #/results/extra) by exact table lookup
  const view = Object.prototype.hasOwnProperty.call(SEGMENT_TO_VIEW, normalizedPath)
    ? SEGMENT_TO_VIEW[normalizedPath]!
    : 'home';

  if (view === 'results' && rawQuery) {
    try {
      const params = new URLSearchParams(rawQuery);
      const quizParam = params.get('quiz');
      const cleaned = quizParam?.trim() ?? '';
      return {
        view: 'results',
        quizSignature: cleaned.length > 0 ? cleaned : null,
      };
    } catch {
      return { view: 'results', quizSignature: null };
    }
  }

  return { view, quizSignature: null };
}

/**
 * Builds the canonical hash string for a given view (and optional quiz signature for `#/results`).
 */
export function buildHashRoute(
  view: AppView,
  options?: { quizSignature?: string | null }
): string {
  const baseHash = ROUTE_TO_HASH[view];
  if (view === 'results') {
    const cleanedSig = options?.quizSignature?.trim();
    if (cleanedSig) {
      return `${baseHash}?quiz=${encodeURIComponent(cleanedSig)}`;
    }
  }
  return baseHash;
}

/**
 * Safely reads typed app metadata from `history.state`.
 */
export function readAppHistoryState(state: unknown): AppHistoryState {
  if (!state || typeof state !== 'object') {
    return {};
  }
  const obj = state as Record<string, unknown>;
  return {
    quizSignature: typeof obj.quizSignature === 'string' && obj.quizSignature.trim().length > 0
      ? obj.quizSignature
      : null,
    settingsModal: obj.settingsModal === true,
    ...(obj.helpModal === true ? { helpModal: true } : {}),
  };
}
