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
  /** Present only when a saved class roster is active (pre-printed on the "כיתה:" line) */
  savedClassName?: string;
}

export interface RosterManagerProps {
  onChange: (selection: RosterSelection) => void;
}

export function RosterManager({ onChange }: RosterManagerProps) {
  const [rosters, setRosters] = useState<ClassRoster[]>([]);
  const [selectedRosterId, setSelectedRosterId] = useState<string>('');
  const [rosterName, setRosterName] = useState('');
  const [namesText, setNamesText] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const parsed = useMemo(() => parseStudentLines(namesText), [namesText]);
  const studentsWithIdCount = useMemo(
    () => parsed.students.filter((s) => Boolean(s.studentId)).length,
    [parsed.students]
  );

  const selectedRoster = useMemo(
    () => rosters.find((r) => r.id === selectedRosterId) ?? null,
    [rosters, selectedRosterId]
  );

  // Load locally saved rosters from IndexedDB on mount
  useEffect(() => {
    let cancelled = false;
    getGraderStore()
      .listRosters()
      .then((list) => {
        if (!cancelled) {
          setRosters(list);
        }
      })
      .catch(() => {
        // Non-fatal; teacher can still paste ad-hoc student names
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Propagate active student list & saved class label upward
  useEffect(() => {
    onChange({
      students: parsed.students,
      savedClassName: selectedRoster?.name,
    });
  }, [parsed.students, selectedRoster, onChange]);

  function handleSelectRoster(id: string) {
    setSelectedRosterId(id);
    setStatusMessage(null);
    setErrorMessage(null);

    if (!id) {
      setRosterName('');
      return;
    }

    const found = rosters.find((r) => r.id === id);
    if (found) {
      setRosterName(found.name);
      setNamesText(formatStudentLines(found.students));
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
    setStatusMessage('הוסרו שורות כפולות מהרשימה.');
  }

  async function handleSaveRoster() {
    setErrorMessage(null);
    setStatusMessage(null);
    const trimmedName = rosterName.trim();
    if (!trimmedName) {
      setErrorMessage('יש להזין שם לכיתה לפני השמירה (לדוגמה: ח׳2).');
      return;
    }
    if (parsed.students.length === 0) {
      setErrorMessage('יש להזין לפחות תלמיד/ה אחד ברשימה.');
      return;
    }

    setIsSaving(true);
    try {
      const saved = await getGraderStore().saveRoster({
        id: selectedRosterId || undefined,
        name: trimmedName,
        students: parsed.students,
      });
      const refreshed = await getGraderStore().listRosters();
      setRosters(refreshed);
      setSelectedRosterId(saved.id);
      setRosterName(saved.name);
      setStatusMessage(
        selectedRosterId
          ? `רשימת הכיתה "${saved.name}" עודכנה (${saved.students.length} תלמידים).`
          : `הכיתה "${saved.name}" נשמרה מקומית (${saved.students.length} תלמידים).`
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה בשמירת רשימת הכיתה.');
    } finally {
      setIsSaving(false);
    }
  }

  async function handleDeleteRoster() {
    if (!selectedRoster) return;
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await getGraderStore().deleteRoster(selectedRoster.id);
      const refreshed = await getGraderStore().listRosters();
      setRosters(refreshed);
      setSelectedRosterId('');
      setRosterName('');
      setStatusMessage(`הכיתה "${selectedRoster.name}" נמחקה מהמכשיר.`);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה במחיקת הכיתה.');
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-blue-200 bg-blue-50/40 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-slate-900">רשימת תלמידים להדפסה שמית</h3>
          <p className="text-xs text-slate-600">
            הדבק מאקסל או ממשו״ב (שם בלבד, או שם + ת.ז. / ת.ז. + שם) — כל דף A4 מקבל שם ות.ז. מוצפנים ב-QR.
          </p>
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

      {/* Saved Class Roster Selector */}
      <div className="space-y-1.5">
        <label htmlFor="saved-roster-select" className="block text-xs font-semibold text-slate-700">
          בחירת כיתה שמורה במכשיר
        </label>
        <div className="flex flex-wrap gap-2">
          <select
            id="saved-roster-select"
            value={selectedRosterId}
            onChange={(e) => handleSelectRoster(e.target.value)}
            className="flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
          >
            <option value="">הזנה חד-פעמית / כיתה חדשה</option>
            {rosters.map((roster) => (
              <option key={roster.id} value={roster.id}>
                {roster.name} ({roster.students.length} תלמידים)
              </option>
            ))}
          </select>

          {selectedRoster && (
            <button
              type="button"
              onClick={() => void handleDeleteRoster()}
              className="rounded-xl border border-red-200 bg-white px-3 py-2 text-xs font-bold text-red-700 transition hover:bg-red-50"
              title="מחיקת הכיתה מהמכשיר"
            >
              מחק כיתה
            </button>
          )}
        </div>
        {selectedRoster && (
          <p className="text-[11px] font-medium text-blue-800">
            שם הכיתה &ldquo;{selectedRoster.name}&rdquo; יודפס אוטומטית בשורת &ldquo;כיתה:&rdquo; בכל דף.
          </p>
        )}
      </div>

      {/* Paste Student Names (+ optional ת.ז.) Textarea */}
      <div>
        <label htmlFor="student-names-input" className="block text-xs font-semibold text-slate-700">
          שמות התלמידים ות.ז. אופציונלית (שורה לכל תלמיד/ה)
        </label>
        <textarea
          id="student-names-input"
          rows={5}
          value={namesText}
          onChange={(e) => {
            setNamesText(e.target.value);
            setStatusMessage(null);
          }}
          placeholder={'נועה ישראלי\t034567891\nיוסי כהן\t098765432\nדנה לוי'}
          className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm leading-relaxed text-slate-900 shadow-xs transition focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
        />
      </div>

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

      {/* Save / Update Local Class Roster */}
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <input
          id="roster-name-input"
          type="text"
          value={rosterName}
          onChange={(e) => setRosterName(e.target.value)}
          placeholder="שם הכיתה לשמירה מקומית (למשל: ח׳2)"
          maxLength={32}
          className="min-w-[180px] flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 shadow-xs focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
        />
        <button
          type="button"
          onClick={() => void handleSaveRoster()}
          disabled={isSaving || parsed.students.length === 0 || !rosterName.trim()}
          className="rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300"
        >
          {selectedRosterId ? 'עדכן כיתה שמורה' : 'שמור כיתה במכשיר'}
        </button>
      </div>

      {statusMessage && (
        <p className="text-xs font-semibold text-emerald-700">{statusMessage}</p>
      )}
      {errorMessage && (
        <p className="text-xs font-semibold text-red-700">{errorMessage}</p>
      )}
    </div>
  );
}
