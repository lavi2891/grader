import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActionMenu } from '../components/ActionMenu';
import { CreateClassFromQuizModal } from '../components/CreateClassFromQuizModal';
import type { ClassRoster, RosterStudent } from '../shared/types';
import {
  extractUniqueStudentsFromScans,
  getGraderStore,
  type SessionSummary,
} from '../storage/db';
import {
  formatStudentLines,
  normalizeStudentName,
  parseStudentLines,
} from '../storage/signature';

export interface ClassesViewProps {
  /** Incremented by App when data is imported or cleared from Settings */
  dataVersion?: number;
  onOpenQuizResults: (sessionSignature: string) => void;
  onCreateQuizForClass: (rosterId: string) => void;
  onDataChanged?: () => void;
}

function formatDateHe(epochMs: number): string {
  try {
    return new Date(epochMs).toLocaleDateString('he-IL', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
    });
  } catch {
    return '';
  }
}

function getScorePillCls(score: number | null): string {
  if (score === null) return 'bg-slate-100 text-slate-500';
  if (score >= 80) return 'bg-emerald-100 text-emerald-800';
  if (score >= 60) return 'bg-blue-100 text-blue-800';
  return 'bg-red-100 text-red-800';
}

export function ClassesView({
  dataVersion = 0,
  onOpenQuizResults,
  onCreateQuizForClass,
  onDataChanged,
}: ClassesViewProps) {
  const [rosters, setRosters] = useState<ClassRoster[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Create / Edit class form state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingRosterId, setEditingRosterId] = useState<string | null>(null);
  const [className, setClassName] = useState('');
  const [schoolYear, setSchoolYear] = useState('');
  const [studentsText, setStudentsText] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  // Inline delete confirmation per class card
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  // Expanded student preview per class card
  const [expandedStudentsId, setExpandedStudentsId] = useState<string | null>(null);
  const [assigningSessionSig, setAssigningSessionSig] = useState<string | null>(null);

  // Create Class from Unassigned Quiz modal state
  const [createFromQuizSession, setCreateFromQuizSession] = useState<SessionSummary | null>(null);
  const [createFromQuizStudents, setCreateFromQuizStudents] = useState<RosterStudent[]>([]);
  const [isLoadingQuizStudents, setIsLoadingQuizStudents] = useState(false);

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const store = getGraderStore();
      const [loadedRosters, loadedSessions] = await Promise.all([
        store.listRosters(),
        store.listSessions(),
      ]);
      setRosters(loadedRosters);
      setSessions(loadedSessions);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה בטעינת רשימת הכיתות.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData, dataVersion]);

  const parsedStudents = useMemo(() => parseStudentLines(studentsText), [studentsText]);
  const studentsWithIdCount = useMemo(
    () => parsedStudents.students.filter((s) => Boolean(s.studentId)).length,
    [parsedStudents.students]
  );

  const rosterIdSet = useMemo(() => new Set(rosters.map((r) => r.id)), [rosters]);

  const sessionsByClassId = useMemo(() => {
    const map = new Map<string, SessionSummary[]>();
    for (const session of sessions) {
      if (session.classId && rosterIdSet.has(session.classId)) {
        const list = map.get(session.classId);
        if (list) {
          list.push(session);
        } else {
          map.set(session.classId, [session]);
        }
      }
    }
    return map;
  }, [sessions, rosterIdSet]);

  const unassignedSessions = useMemo(
    () => sessions.filter((s) => !s.classId || !rosterIdSet.has(s.classId)),
    [sessions, rosterIdSet]
  );

  function openCreateForm() {
    setEditingRosterId(null);
    setClassName('');
    setSchoolYear('');
    setStudentsText('');
    setErrorMessage(null);
    setStatusMessage(null);
    setConfirmDeleteId(null);
    setEditorOpen(true);
  }

  function openEditForm(roster: ClassRoster) {
    setEditingRosterId(roster.id);
    setClassName(roster.name);
    setSchoolYear(roster.schoolYear ?? '');
    setStudentsText(formatStudentLines(roster.students));
    setErrorMessage(null);
    setStatusMessage(null);
    setConfirmDeleteId(null);
    setEditorOpen(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function closeEditor() {
    setEditorOpen(false);
    setEditingRosterId(null);
    setClassName('');
    setSchoolYear('');
    setStudentsText('');
    setErrorMessage(null);
  }

  function handleDeduplicate() {
    const seen = new Set<string>();
    const unique: RosterStudent[] = [];
    for (const s of parsedStudents.students) {
      const key = `${normalizeStudentName(s.name)}|${s.studentId ?? ''}`;
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(s);
      }
    }
    setStudentsText(formatStudentLines(unique));
  }

  async function handleSaveClass(event: React.FormEvent) {
    event.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    const trimmedName = className.trim();
    if (!trimmedName) {
      setErrorMessage('יש להזין שם לכיתה (לדוגמה: ח׳2).');
      return;
    }
    if (parsedStudents.students.length === 0) {
      setErrorMessage('יש להזין לפחות תלמיד/ה אחד ברשימת הכיתה.');
      return;
    }

    setIsSaving(true);
    try {
      const saved = await getGraderStore().saveRoster({
        id: editingRosterId ?? undefined,
        name: trimmedName,
        schoolYear: schoolYear.trim(),
        students: parsedStudents.students,
      });
      await loadData();
      onDataChanged?.();
      closeEditor();
      setStatusMessage(
        editingRosterId
          ? `הכיתה "${saved.name}" עודכנה (${saved.students.length} תלמידים).`
          : `הכיתה "${saved.name}" נשמרה (${saved.students.length} תלמידים).`
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה בשמירת הכיתה.');
    } finally {
      setIsSaving(false);
    }
  }

  async function handleDeleteClass(roster: ClassRoster) {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await getGraderStore().deleteRoster(roster.id);
      setConfirmDeleteId(null);
      if (editingRosterId === roster.id) {
        closeEditor();
      }
      await loadData();
      onDataChanged?.();
      setStatusMessage(`הכיתה "${roster.name}" נמחקה. מבחנים וציונים קיימים נשמרו בלשונית ציונים.`);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה במחיקת הכיתה.');
    }
  }

  async function handleAssignSessionToClass(signature: string, targetClassId: string) {
    if (!targetClassId) return;
    setAssigningSessionSig(signature);
    setErrorMessage(null);
    try {
      await getGraderStore().updateSessionClass(signature, targetClassId);
      await loadData();
      onDataChanged?.();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה בשיוך המבחן לכיתה.');
    } finally {
      setAssigningSessionSig(null);
    }
  }

  async function openCreateClassFromSession(session: SessionSummary) {
    setErrorMessage(null);
    setCreateFromQuizSession(session);
    setCreateFromQuizStudents([]);
    setIsLoadingQuizStudents(true);
    try {
      const scans = await getGraderStore().listScansForSession(session.signature);
      setCreateFromQuizStudents(extractUniqueStudentsFromScans(scans));
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה בטעינת התלמידים מהבוחן.');
      setCreateFromQuizSession(null);
    } finally {
      setIsLoadingQuizStudents(false);
    }
  }

  async function handleClassCreatedFromQuiz(roster: ClassRoster) {
    setCreateFromQuizSession(null);
    setCreateFromQuizStudents([]);
    await loadData();
    onDataChanged?.();
    setStatusMessage(
      `הכיתה "${roster.name}" נוצרה (${roster.students.length} תלמידים) והבוחן שויך אליה.`
    );
  }

  if (isLoading && rosters.length === 0 && sessions.length === 0) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="flex items-center justify-center gap-3 rounded-2xl border border-slate-200 bg-white p-10 text-sm font-semibold text-slate-600 shadow-xs">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-blue-700 border-t-transparent" />
          <span>טוען כיתות וארכיון מבחנים...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-5xl min-w-0 space-y-6 overflow-x-hidden px-4 py-6 sm:px-6 lg:px-8">
      {/* Header & Primary Action */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-xl font-extrabold text-slate-900">כיתות וארכיון מבחנים</h2>
          <p className="mt-0.5 text-sm text-slate-500">
            נהל רשימות תלמידים להדפסה שמית וצפה בכל המבחנים של כל כיתה במקום אחד.
          </p>
        </div>

        {!editorOpen && (
          <button
            type="button"
            onClick={openCreateForm}
            className="rounded-xl bg-blue-700 px-4 py-2.5 text-sm font-extrabold text-white shadow-xs transition hover:bg-blue-800"
          >
            + כיתה חדשה
          </button>
        )}
      </div>

      {statusMessage && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-bold text-emerald-800"
        >
          <span>✓ {statusMessage}</span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="rounded-md px-1.5 py-0.5 text-emerald-700 hover:bg-emerald-100"
            aria-label="סגור הודעה"
          >
            ✕
          </button>
        </div>
      )}

      {errorMessage && !editorOpen && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-800"
        >
          {errorMessage}
        </div>
      )}

      {/* Create / Edit Class Form */}
      {editorOpen && (
        <section className="rounded-2xl border border-blue-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="mb-4 flex items-center justify-between gap-2">
            <h3 className="text-base font-extrabold text-slate-900">
              {editingRosterId ? 'עריכת כיתה ורשימת תלמידים' : 'הוספת כיתה חדשה'}
            </h3>
            <button
              type="button"
              onClick={closeEditor}
              className="rounded-lg px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              ביטול
            </button>
          </div>

          <form onSubmit={(e) => void handleSaveClass(e)} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label htmlFor="class-name-input" className="block text-xs font-bold text-slate-700">
                  שם הכיתה <span className="text-red-500">*</span>
                </label>
                <input
                  id="class-name-input"
                  type="text"
                  value={className}
                  onChange={(e) => setClassName(e.target.value)}
                  placeholder="לדוגמה: ח׳2 — מתמטיקה"
                  maxLength={40}
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 shadow-2xs focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="class-school-year-input"
                  className="block text-xs font-bold text-slate-700"
                >
                  שנת לימודים <span className="font-normal text-slate-400">(אופציונלי)</span>
                </label>
                <input
                  id="class-school-year-input"
                  type="text"
                  value={schoolYear}
                  onChange={(e) => setSchoolYear(e.target.value)}
                  placeholder="תשפ״ז"
                  maxLength={24}
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 shadow-2xs focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="class-students-textarea"
                  className="block text-xs font-bold text-slate-700"
                >
                  רשימת תלמידים (שורה לכל תלמיד/ה — ניתן להדביק מאקסל או משו״ב עם ת.ז.)
                </label>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-full bg-blue-100 px-2.5 py-0.5 text-[11px] font-bold text-blue-800">
                    {parsedStudents.students.length}{' '}
                    {parsedStudents.students.length === 1 ? 'תלמיד/ה' : 'תלמידים'}
                  </span>
                  {studentsWithIdCount > 0 && (
                    <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                      {studentsWithIdCount} עם ת.ז.
                    </span>
                  )}
                </div>
              </div>
              <textarea
                id="class-students-textarea"
                rows={7}
                value={studentsText}
                onChange={(e) => setStudentsText(e.target.value)}
                placeholder={'נועה ישראלי\t034567891\nיוסי כהן\t098765432\nדנה לוי'}
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 shadow-2xs focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
              />
            </div>

            {parsedStudents.duplicateNames.length > 0 && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
              >
                <span>
                  שמות כפולים ללא ת.ז. שונה:{' '}
                  <strong>{parsedStudents.duplicateNames.join(', ')}</strong> — מומלץ להוסיף ת.ז.
                  כדי להבדיל ביניהם.
                </span>
                <button
                  type="button"
                  onClick={handleDeduplicate}
                  className="rounded-lg bg-amber-200/80 px-2.5 py-1 font-bold text-amber-950 hover:bg-amber-300/80"
                >
                  הסר כפילויות
                </button>
              </div>
            )}

            {errorMessage && (
              <p role="alert" className="text-xs font-semibold text-red-700">
                {errorMessage}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="submit"
                disabled={isSaving || !className.trim() || parsedStudents.students.length === 0}
                className="rounded-xl bg-blue-700 px-5 py-2.5 text-sm font-extrabold text-white shadow-2xs transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300"
              >
                {isSaving ? 'שומר...' : editingRosterId ? 'שמור שינויים' : 'שמור כיתה'}
              </button>
              <button
                type="button"
                onClick={closeEditor}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                ביטול
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Empty State when no classes exist */}
      {rosters.length === 0 && !editorOpen ? (
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-50 text-2xl">
            🏫
          </div>
          <h3 className="text-lg font-extrabold text-slate-900">אין עדיין כיתות שמורות</h3>
          <p className="mx-auto max-w-md text-sm text-slate-500">
            שמור את רשימות התלמידים שלך (מאקסל או ממשו״ב) כדי להדפיס דפי תשובות שמיים ולרכז את כל
            המבחנים של כל כיתה בארכיון מסודר.
          </p>
          <div className="pt-1">
            <button
              type="button"
              onClick={openCreateForm}
              className="rounded-xl bg-blue-700 px-6 py-3 text-sm font-extrabold text-white shadow-xs transition hover:bg-blue-800"
            >
              + הוסף כיתה ראשונה
            </button>
          </div>
        </section>
      ) : (
        <div className="space-y-4">
          {rosters.map((roster) => {
            const classSessions = sessionsByClassId.get(roster.id) ?? [];
            const idCount = roster.students.filter((s) => Boolean(s.studentId)).length;
            const isDeleting = confirmDeleteId === roster.id;
            const showStudents = expandedStudentsId === roster.id;

            return (
              <section
                key={roster.id}
                className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
              >
                {/* Class Card Header */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-extrabold text-slate-900">{roster.name}</h3>
                      {roster.schoolYear && (
                        <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-700">
                          {roster.schoolYear}
                        </span>
                      )}
                      <span className="rounded-lg bg-blue-50 px-2 py-0.5 text-xs font-bold text-blue-700">
                        {roster.students.length}{' '}
                        {roster.students.length === 1 ? 'תלמיד/ה' : 'תלמידים'}
                      </span>
                      {idCount > 0 && (
                        <span className="rounded-lg bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                          {idCount} עם ת.ז.
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        setExpandedStudentsId((prev) => (prev === roster.id ? null : roster.id))
                      }
                      className="text-xs font-semibold text-slate-500 transition hover:text-blue-700"
                    >
                      {showStudents ? 'הסתר רשימת תלמידים ▴' : 'הצג רשימת תלמידים ▾'}
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onCreateQuizForClass(roster.id)}
                      className="rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-extrabold text-blue-800 transition hover:bg-blue-100"
                    >
                      בוחן חדש לכיתה
                    </button>
                    <ActionMenu
                      ariaLabel={`פעולות עבור כיתה ${roster.name}`}
                      size="sm"
                      items={[
                        {
                          id: 'edit',
                          label: 'עריכת כיתה ותלמידים',
                          onSelect: () => openEditForm(roster),
                        },
                        {
                          id: 'delete',
                          label: 'מחיקת כיתה',
                          danger: true,
                          dividerBefore: true,
                          onSelect: () => setConfirmDeleteId(roster.id),
                        },
                      ]}
                    />
                  </div>
                </div>

                {/* Inline Delete Confirmation */}
                {isDeleting && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-red-200 bg-red-50 px-5 py-3 text-xs">
                    <span className="font-bold text-red-900">
                      למחוק את הכיתה &ldquo;{roster.name}&rdquo;? (המבחנים והציונים הקיימים יישמרו
                      בלשונית ציונים)
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleDeleteClass(roster)}
                        className="rounded-lg bg-red-600 px-3 py-1.5 font-bold text-white hover:bg-red-700"
                      >
                        אישור מחיקה
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded-lg px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-white"
                      >
                        ביטול
                      </button>
                    </div>
                  </div>
                )}

                {/* Collapsible Student List Preview */}
                {showStudents && (
                  <div className="border-b border-slate-100 bg-slate-50/70 px-5 py-3">
                    <div className="flex flex-wrap gap-1.5">
                      {roster.students.map((student, idx) => (
                        <span
                          key={`${roster.id}-st-${idx}`}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-800"
                        >
                          <span className="font-semibold">{student.name}</span>
                          {student.studentId && (
                            <span dir="ltr" className="text-[10px] text-slate-500">
                              {student.studentId}
                            </span>
                          )}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Class Quiz Archive */}
                <div className="px-5 py-3.5">
                  <div className="mb-2 flex items-center justify-between">
                    <h4 className="text-xs font-bold text-slate-500">
                      ארכיון מבחנים ({classSessions.length})
                    </h4>
                  </div>

                  {classSessions.length === 0 ? (
                    <p className="rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs text-slate-500">
                      אין עדיין מבחנים משויכים לכיתה זו. בחר את הכיתה בעת יצירת בוחן חדש או שייך
                      מבחן קיים מלשונית ציונים.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 rounded-xl border border-slate-100">
                      {classSessions.map((session) => (
                        <button
                          key={session.signature}
                          type="button"
                          onClick={() => onOpenQuizResults(session.signature)}
                          className="flex w-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-right transition hover:bg-blue-50/50"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-slate-900">
                              {session.title}
                            </span>
                            {session.archived && (
                              <span className="rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[11px] font-bold text-amber-800">
                                בארכיון
                              </span>
                            )}
                            {session.version && (
                              <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700">
                                {session.version}
                              </span>
                            )}
                            <span className="text-xs text-slate-400">
                              {formatDateHe(session.updatedAt)}
                            </span>
                          </div>

                          <div className="flex items-center gap-2 text-xs">
                            <span className="font-semibold text-slate-600">
                              {session.scanCount} נבדקו
                            </span>
                            <span
                              className={`rounded-lg px-2 py-0.5 font-extrabold ${getScorePillCls(
                                session.averageScore
                              )}`}
                            >
                              ממוצע {session.averageScore !== null ? session.averageScore : '—'}
                            </span>
                            <span aria-hidden="true" className="text-slate-400">
                              ‹
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* Unassigned / Legacy Quizzes Archive (always accessible in Grades, optionally assignable here) */}
      {unassignedSessions.length > 0 && (
        <section className="min-w-0 max-w-full rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-sm font-extrabold text-slate-800">
                מבחנים ללא שיוך לכיתה ({unassignedSessions.length})
              </h3>
              <p className="text-xs text-slate-500">
                מבחנים שנסרקו ללא שיוך לכיתה שמורה — זמינים תמיד גם בלשונית ציונים.
              </p>
            </div>
          </div>

          <div className="divide-y divide-slate-100 rounded-xl border border-slate-100">
            {unassignedSessions.map((session) => (
              <div
                key={session.signature}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3.5 py-2.5"
              >
                <button
                  type="button"
                  onClick={() => onOpenQuizResults(session.signature)}
                  className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-right transition hover:text-blue-700"
                >
                  <span className="break-words text-sm font-bold text-slate-900">
                    {session.title}
                  </span>
                  {session.archived && (
                    <span className="rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[11px] font-bold text-amber-800">
                      בארכיון
                    </span>
                  )}
                  {session.version && (
                    <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700">
                      {session.version}
                    </span>
                  )}
                  <span className="text-xs text-slate-400">{formatDateHe(session.updatedAt)}</span>
                  <span className="text-xs font-semibold text-slate-600">
                    • {session.scanCount} נבדקו
                  </span>
                  <span
                    className={`rounded-lg px-2 py-0.5 text-xs font-extrabold ${getScorePillCls(
                      session.averageScore
                    )}`}
                  >
                    ממוצע {session.averageScore !== null ? session.averageScore : '—'}
                  </span>
                </button>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void openCreateClassFromSession(session)}
                    className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-800 transition hover:bg-blue-100"
                  >
                    צור כיתה מבוחן זה
                  </button>

                  {rosters.length > 0 && (
                    <select
                      aria-label={`שיוך מבחן ${session.title} לכיתה`}
                      value=""
                      disabled={assigningSessionSig === session.signature}
                      onChange={(e) =>
                        void handleAssignSessionToClass(session.signature, e.target.value)
                      }
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 focus:border-blue-600 focus:outline-none"
                    >
                      <option value="">שייך לכיתה...</option>
                      {rosters.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                          {r.schoolYear ? ` (${r.schoolYear})` : ''}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {createFromQuizSession && (
        <CreateClassFromQuizModal
          open={true}
          sessionSignature={createFromQuizSession.signature}
          quizTitle={createFromQuizSession.title}
          students={createFromQuizStudents}
          isLoadingStudents={isLoadingQuizStudents}
          onClose={() => {
            setCreateFromQuizSession(null);
            setCreateFromQuizStudents([]);
          }}
          onCreated={(roster) => void handleClassCreatedFromQuiz(roster)}
        />
      )}
    </div>
  );
}
