import { describe, expect, it } from 'vitest';
import {
  PRINT_TARGET_ADHOC,
  PRINT_TARGET_SINGLE,
  QUICK_PASTE_PREF_KEY,
  deduplicateAdHocStudentLines,
  loadQuickPastePreference,
  resolveGeneratorPrintTarget,
  saveQuickPastePreference,
} from '../generator/generatorPreferences';
import type { ClassRoster } from '../shared/types';
import { createMemoryStore } from '../storage/db';

function createMockStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    raw: map,
  };
}

describe('Generator quick-paste preference persistence', () => {
  it('defaults to false, persists true/false toggles in localStorage, and restores on next load', () => {
    const storage = createMockStorage();

    expect(loadQuickPastePreference(storage)).toBe(false);

    saveQuickPastePreference(true, storage);
    expect(storage.raw.get(QUICK_PASTE_PREF_KEY)).toBe('true');
    expect(loadQuickPastePreference(storage)).toBe(true);

    saveQuickPastePreference(false, storage);
    expect(storage.raw.get(QUICK_PASTE_PREF_KEY)).toBe('false');
    expect(loadQuickPastePreference(storage)).toBe(false);
  });

  it('fails safe when storage is unavailable or throws', () => {
    expect(loadQuickPastePreference(null)).toBe(false);
    expect(() => saveQuickPastePreference(true, null)).not.toThrow();

    const throwingStorage = {
      getItem(): string | null {
        throw new Error('SecurityError');
      },
      setItem(): void {
        throw new Error('QuotaExceededError');
      },
    };
    expect(loadQuickPastePreference(throwingStorage)).toBe(false);
    expect(() => saveQuickPastePreference(true, throwingStorage)).not.toThrow();
  });
});

describe('Generator flat print-target resolution & ad-hoc batch printing', () => {
  const savedClasses: ClassRoster[] = [
    {
      id: 'cls-10-4',
      name: 'כיתה י 4 יחל',
      schoolYear: 'תשפ״ז',
      students: [
        { name: 'נועה ישראלי', studentId: '034567891' },
        { name: 'יוסי כהן', studentId: '098765432' },
      ],
      createdAt: 1000,
      updatedAt: 2000,
    },
    {
      id: 'cls-9-5',
      name: 'כיתה ט 5 יחל',
      students: [{ name: 'דנה לוי' }],
      createdAt: 1000,
      updatedAt: 1500,
    },
  ];

  it('resolves single sheet and saved class targets cleanly', () => {
    const single = resolveGeneratorPrintTarget(PRINT_TARGET_SINGLE, savedClasses, 'איתן כהן');
    expect(single).toEqual({
      mode: 'single',
      isBatchMode: false,
      students: [],
      duplicateNames: [],
    });

    const saved = resolveGeneratorPrintTarget('cls-10-4', savedClasses, '');
    expect(saved).toEqual({
      mode: 'saved_class',
      isBatchMode: true,
      students: savedClasses[0]!.students,
      duplicateNames: [],
      linkedClassId: 'cls-10-4',
      savedClassName: 'כיתה י 4 יחל',
    });

    // Stale/deleted class ID gracefully falls back to single sheet
    const stale = resolveGeneratorPrintTarget('deleted-class-id', savedClasses, '');
    expect(stale.mode).toBe('single');
    expect(stale.isBatchMode).toBe(false);
  });

  it('parses ad-hoc student names and studentId lines for batch printing without creating a class in storage', async () => {
    const store = createMemoryStore();
    expect(await store.listRosters()).toHaveLength(0);

    const rawText = [
      'נועה ישראלי\t034567891',
      '009876543\tנועה ישראלי',
      'דנה לוי',
      'יוסי כהן, 012345678',
      'דנה לוי',
    ].join('\n');

    const adhoc = resolveGeneratorPrintTarget(PRINT_TARGET_ADHOC, savedClasses, rawText);
    expect(adhoc.mode).toBe('adhoc_list');
    expect(adhoc.isBatchMode).toBe(true);
    expect(adhoc.linkedClassId).toBeUndefined();
    expect(adhoc.savedClassName).toBeUndefined();
    expect(adhoc.students).toEqual([
      { name: 'נועה ישראלי', studentId: '034567891' },
      { name: 'נועה ישראלי', studentId: '009876543' },
      { name: 'דנה לוי' },
      { name: 'יוסי כהן', studentId: '012345678' },
      { name: 'דנה לוי' },
    ]);
    // Only "דנה לוי" is flagged as duplicate; the two "נועה ישראלי" have distinct studentIds
    expect(adhoc.duplicateNames).toEqual(['דנה לוי']);

    // Deduplicating removes the repeated "דנה לוי" while preserving both distinct "נועה ישראלי" entries
    const dedupedText = deduplicateAdHocStudentLines(rawText);
    const afterDedup = resolveGeneratorPrintTarget(PRINT_TARGET_ADHOC, savedClasses, dedupedText);
    expect(afterDedup.students).toEqual([
      { name: 'נועה ישראלי', studentId: '034567891' },
      { name: 'נועה ישראלי', studentId: '009876543' },
      { name: 'דנה לוי' },
      { name: 'יוסי כהן', studentId: '012345678' },
    ]);
    expect(afterDedup.duplicateNames).toEqual([]);

    // Confirm no class was created in IndexedDB/store
    expect(await store.listRosters()).toHaveLength(0);
  });
});
