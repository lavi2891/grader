export const ONBOARDING_SEEN_KEY = 'hebrew-omr-grader:onboarding-seen';

function getDefaultLocalStorage(): Storage | null {
  try {
    if (
      typeof globalThis !== 'undefined' &&
      'localStorage' in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // Blocked storage (e.g. strict privacy mode)
  }
  return null;
}

/**
 * Returns whether the teacher has opted out of auto-showing the onboarding guide
 * via the "אל תציג שוב" checkbox.
 * Defaults to `false` on first visit or when `localStorage` is unavailable / throws.
 */
export function loadOnboardingSeen(
  storage: Pick<Storage, 'getItem'> | null = getDefaultLocalStorage()
): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(ONBOARDING_SEEN_KEY) === 'true';
  } catch {
    return false;
  }
}

/**
 * Persists whether the onboarding guide should be hidden on future visits.
 * Fails silently when `localStorage` is unavailable or blocked.
 */
export function saveOnboardingSeen(
  seen: boolean,
  storage: Pick<Storage, 'setItem'> | null = getDefaultLocalStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(ONBOARDING_SEEN_KEY, seen ? 'true' : 'false');
  } catch {
    // Non-fatal if storage quota/privacy blocks writes
  }
}

/**
 * Convenience helper to mark the onboarding modal as permanently dismissed.
 */
export function markOnboardingSeen(
  storage: Pick<Storage, 'setItem'> | null = getDefaultLocalStorage()
): void {
  saveOnboardingSeen(true, storage);
}

/**
 * Applies the user's "אל תציג שוב" choice when closing the onboarding modal:
 * - If `dontShowAgain` is `true`, persists `'true'` in `localStorage`.
 * - If `dontShowAgain` is `false`, leaves first-visit storage untouched, and clears
 *   any previously persisted `'true'` flag if the user explicitly unchecked it.
 */
export function applyOnboardingDismissPreference(
  dontShowAgain: boolean,
  storage: (Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>) | null = getDefaultLocalStorage()
): void {
  if (!storage) return;
  try {
    if (dontShowAgain) {
      storage.setItem(ONBOARDING_SEEN_KEY, 'true');
      return;
    }

    if (storage.getItem(ONBOARDING_SEEN_KEY) === 'true') {
      if (typeof storage.removeItem === 'function') {
        storage.removeItem(ONBOARDING_SEEN_KEY);
      } else {
        storage.setItem(ONBOARDING_SEEN_KEY, 'false');
      }
    }
  } catch {
    // Non-fatal if storage quota/privacy blocks reads/writes
  }
}
