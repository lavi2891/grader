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
 * Returns whether the teacher has already seen and dismissed the onboarding guide.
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
 * Persists whether the onboarding guide has been seen.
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
 * Convenience helper to mark the first-visit onboarding modal as seen.
 */
export function markOnboardingSeen(
  storage: Pick<Storage, 'setItem'> | null = getDefaultLocalStorage()
): void {
  saveOnboardingSeen(true, storage);
}
