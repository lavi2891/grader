import { useEffect, useMemo, useState } from 'react';
import type { ClassRoster, RosterStudent } from '../shared/types';
import { getGraderStore } from '../storage/db';
import {
  formatStudentLines,
  normalizeStudentName,
  parseStudentLines,
} from '../storage/signature';

export interface RosterSelection {
  students: RosterStudent[];
  /** Present only when a saved class roster is selected (used to link generated quizzes to the Class Quiz Archive) */
  rosterId?: string;
  /** Present only when a saved class roster is active (pre-printed on the "כיתה:" line) */
  savedClassName?: string;
}

export interface RosterManagerProps {
  onChange: (selection: RosterSelection) => void;
  /** Optional pre-selected class ID (e.g., when jumping from the Classes tab) */
  initialRosterId?: string | null;
  /** Optional callback to open the dedicated Classes tab */
  onManageClasses?: () => void;
  /** Incremented when local storage is imported/cleared from Settings */
  dataVersion?: number;
}

export function RosterManager({
  onChange,
  initialRosterId = null,
  onManageClasses,
  dataVersion = 0,
}: RosterManagerProps) {
  const [rosters, setRosters] = useState<ClassRoster[]>([]);
  const [selectedRosterId, setSelectedRosterId] = useState<string>(initialRosterId ?? '');
  const [namesText, setNamesText] = useState('');
  const [showAdHocEditor, setShowAdHocEditor] = useState(false);

  const parsed = useMemo(() => parseStudentLines(namesText), [namesText]);
  const studentsWithIdCount = useMemo(
    () => parsed.students.filter((s) => Boolean(s.studentId)).length,
    [parsed.students]
  );

  const selectedRoster = useMemo(
    () => rosters.find((r) => r.id === selectedRosterId) ?? null,
    [rosters, selectedRosterId]
  );

  // Load saved classes from local storage
  useEffect(() => {
    let cancelled = false;
    getGraderStore()
      .listRosters()
      .then((list) => {
        if (cancelled) return;
        setRosters(list);

        if (initialRosterId) {
          const match = list.find((r) => r.id === initialRosterId);
          if (match) {
            setSelectedRosterId(match.id);
            setNamesText(formatStudentLines(match.students));
            setShowAdHocEditor(false);
            return;
          }
        }

        // If previously selected roster was deleted or updated (e.g. via Settings/Classes), keep synced
        setSelectedRosterId((prevId) => {
          if (!prevId) return '';
          const match = list.find((r) => r.id === prevId);
          if (match) {
            setNamesText(formatStudentLines(match.students));
            return match.id;
          }
          setNamesText('');
          return '';
        });
      })
      .catch(() => {
        // Non-fatal; teacher can still paste ad-hoc student names
      });

    return () => {
      cancelled = true;
    };
  }, [initialRosterId, dataVersion]);

  // Propagate active student list, linked class ID & saved class label upward
  useEffect(() => {
    onChange({
      students: parsed.students,
      rosterId: selectedRoster?.id,
      savedClassName: selectedRoster?.name,
    });
  }, [parsed.students, selectedRoster, onChange]);

  function handleSelectRoster(id: string) {
    setSelectedRosterId(id);

    if (!id) {
      setShowAdHocEditor(true);
      return;
    }

    const found = rosters.find((r) => r.id === id);
    if (found) {
      setNamesText(formatStudentLines(found.students));
      setShowAdHocEditor(false);
    }
  }

  function handleDeduplicate() {
    const seen = new Set<string>();
    const unique: RosterStudent[] = [];
    for (const s of parsed.students) {
      const key = `${normalizeStudentName(s.name)}|${s.studentId ?? ''}`;
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(s);
      }
    }
    setNamesText(formatStudentLines(unique));
  }

  const shouldShowTextarea = !selectedRoster || showAdHocEditor;

  return (
    <div className="space-y-3 rounded-xl border border-blue-200 bg-blue-50/40 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-bold text-slate-900">בחירת כיתה להדפסה שמית</h3>
          {onManageClasses && (
            <button
              type="button"
              onClick={onManageClasses}
              className="text-xs font-bold text-blue-700 underline decoration-blue-300 underline-offset-2 hover:text-blue-900"
            >
              ניהול כיתות
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-full bg-blue-100 px-2.5 py-0.5 text-xs font-bold text-blue-800">
            {parsed.students.length} {parsed.students.length === 1 ? 'תלמיד/ה' : 'תלמידים'}
          </span>
          {studentsWithIdCount > 0 && (
            <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
              {studentsWithIdCount} עם ת.ז.
            </span>
          )}
        </div>
      </div>

      {/* Quick Saved Class Dropdown */}
      <div className="space-y-1.5">
        <select
          id="saved-roster-select"
          aria-label="בחירת כיתה שמורה"
          value={selectedRosterId}
          onChange={(e) => handleSelectRoster(e.target.value)}
          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-2xs focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
        >
          <option value="">הזנה חד-פעמית (ללא כיתה שמורה)</option>
          {rosters.map((roster) => (
            <option key={roster.id} value={roster.id}>
              {roster.name}
              {roster.schoolYear ? ` (${roster.schoolYear})` : ''} — {roster.students.length} תלמידים
            </option>
          ))}
        </select>

        {selectedRoster && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium text-blue-800">
            <span>
              המבחן ישויך אוטומטית לארכיון כיתה &ldquo;{selectedRoster.name}&rdquo; ושם הכיתה יודפס
              על כל דף.
            </span>
            <button
              type="button"
              onClick={() => setShowAdHocEditor((prev) => !prev)}
              className="shrink-0 font-bold text-blue-700 underline hover:text-blue-900"
            >
              {showAdHocEditor ? 'הסתר רשימה' : 'עריכה זמנית להדפסה זו'}
            </button>
          </div>
        )}
      </div>

      {/* Ad-hoc or temporary student list editor */}
      {shouldShowTextarea && (
        <div>
          <label htmlFor="student-names-input" className="block text-xs font-semibold text-slate-700">
            שמות התלמידים ות.ז. אופציונלית (שורה לכל תלמיד/ה)
          </label>
          <textarea
            id="student-names-input"
            rows={5}
            value={namesText}
            onChange={(e) => setNamesText(e.target.value)}
            placeholder={'נועה ישראלי\t034567891\nיוסי כהן\t098765432\nדנה לוי'}
            className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm leading-relaxed text-slate-900 shadow-2xs transition focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
          />
          {!selectedRoster && onManageClasses && rosters.length === 0 && (
            <p className="mt-1 text-[11px] text-slate-500">
              רוצה לשמור רשימת כיתה לשימוש חוזר? צור אותה בלשונית{' '}
              <button
                type="button"
                onClick={onManageClasses}
                className="font-bold text-blue-700 underline hover:text-blue-900"
              >
                כיתות
              </button>
              .
            </p>
          )}
        </div>
      )}

      {/* Inline Warning for Same-Name Students Without Distinct studentIds */}
      {parsed.duplicateNames.length > 0 && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          <span>
            שמות כפולים ללא ת.ז. שונה: <strong>{parsed.duplicateNames.join(', ')}</strong> — הוסף
            ת.ז. כדי להבדיל ביניהם בסריקה ובייצוא.
          </span>
          <button
            type="button"
            onClick={handleDeduplicate}
            className="rounded-md bg-amber-200/80 px-2.5 py-1 font-bold text-amber-950 hover:bg-amber-300/80"
          >
            הסר כפילויות
          </button>
        </div>
      )}
    </div>
  );
}
