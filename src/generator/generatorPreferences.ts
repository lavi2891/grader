import type { ClassRoster, RosterStudent } from '../shared/types';
import {
  formatStudentLines,
  normalizeStudentName,
  parseStudentLines,
} from '../storage/signature';

export const QUICK_PASTE_PREF_KEY = 'hebrew-omr-grader:generator:quick-paste-open';

export const PRINT_TARGET_SINGLE = '';
export const PRINT_TARGET_ADHOC = '__adhoc__';

function getDefaultLocalStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Blocked storage (e.g. strict privacy mode)
  }
  return null;
}

/**
 * Loads the persisted teacher preference for keeping the quick-paste text answer key open.
 * Fails safe to `false` when `localStorage` is unavailable or blocked.
 */
export function loadQuickPastePreference(
  storage: Pick<Storage, 'getItem'> | null = getDefaultLocalStorage()
): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(QUICK_PASTE_PREF_KEY) === 'true';
  } catch {
    return false;
  }
}

/**
 * Persists the teacher preference for keeping the quick-paste text answer key open.
 */
export function saveQuickPastePreference(
  enabled: boolean,
  storage: Pick<Storage, 'setItem'> | null = getDefaultLocalStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(QUICK_PASTE_PREF_KEY, enabled ? 'true' : 'false');
  } catch {
    // Non-fatal if storage quota/privacy blocks writes
  }
}

export interface ResolvedGeneratorPrintTarget {
  mode: 'single' | 'saved_class' | 'adhoc_list';
  /** True when printing a multi-page named student batch (saved class OR ad-hoc list) */
  isBatchMode: boolean;
  students: RosterStudent[];
  duplicateNames: string[];
  /** Present ONLY when a saved class is selected — never set in ad-hoc mode */
  linkedClassId?: string;
  /** Present ONLY when a saved class is selected — never set in ad-hoc mode */
  savedClassName?: string;
}

/**
 * Resolves the flat print-target `<select>` value into the active print mode and student list:
 * - `''` (`PRINT_TARGET_SINGLE`): single blank A4 sheet
 * - `'__adhoc__'` (`PRINT_TARGET_ADHOC`): one-off named batch parsed from pasted text (never saved to IndexedDB)
 * - `<classId>`: saved class batch linked to that class's archive
 */
export function resolveGeneratorPrintTarget(
  targetValue: string,
  savedClasses: readonly ClassRoster[],
  adHocNamesText: string
): ResolvedGeneratorPrintTarget {
  if (targetValue === PRINT_TARGET_ADHOC) {
    const parsed = parseStudentLines(adHocNamesText);
    return {
      mode: 'adhoc_list',
      isBatchMode: true,
      students: parsed.students,
      duplicateNames: parsed.duplicateNames,
    };
  }

  if (targetValue && targetValue !== PRINT_TARGET_SINGLE) {
    const match = savedClasses.find((cls) => cls.id === targetValue);
    if (match) {
      return {
        mode: 'saved_class',
        isBatchMode: true,
        students: match.students,
        duplicateNames: [],
        linkedClassId: match.id,
        savedClassName: match.name,
      };
    }
  }

  return {
    mode: 'single',
    isBatchMode: false,
    students: [],
    duplicateNames: [],
  };
}

/**
 * Removes duplicate student entries (same normalized name + same studentId) from ad-hoc textarea input.
 */
export function deduplicateAdHocStudentLines(rawText: string): string {
  const parsed = parseStudentLines(rawText);
  const seen = new Set<string>();
  const unique: RosterStudent[] = [];
  for (const s of parsed.students) {
    const key = `${normalizeStudentName(s.name)}|${s.studentId ?? ''}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(s);
    }
  }
  return formatStudentLines(unique);
}
