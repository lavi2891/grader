import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ClassRoster, RosterStudent } from '../shared/types';
import { getGraderStore } from '../storage/db';

export interface CreateClassFromQuizModalProps {
  open: boolean;
  sessionSignature: string;
  quizTitle: string;
  students: RosterStudent[];
  isLoadingStudents?: boolean;
  onClose: () => void;
  onCreated: (roster: ClassRoster) => void;
}

/**
 * Lightweight mobile-safe modal prompting for a new class name (and optional schoolYear)
 * to create a ClassRoster from an unassigned quiz's extracted unique students and link the quiz.
 */
export function CreateClassFromQuizModal({
  open,
  sessionSignature,
  quizTitle,
  students,
  isLoadingStudents = false,
  onClose,
  onCreated,
}: CreateClassFromQuizModalProps) {
  const [className, setClassName] = useState('');
  const [schoolYear, setSchoolYear] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setClassName('');
    setSchoolYear('');
    setErrorMessage(null);
    setIsSaving(false);

    const focusTimer = setTimeout(() => {
      nameInputRef.current?.focus();
    }, 30);
    return () => clearTimeout(focusTimer);
  }, [open, sessionSignature]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isSaving) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, isSaving, onClose]);

  if (!open) return null;

  const withIdCount = students.filter((s) => Boolean(s.studentId)).length;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setErrorMessage(null);

    const trimmedName = className.trim();
    if (!trimmedName) {
      setErrorMessage('יש להזין שם לכיתה.');
      nameInputRef.current?.focus();
      return;
    }
    if (students.length === 0) {
      setErrorMessage('לא נמצאו שמות תלמידים תקינים בסריקות של בוחן זה.');
      return;
    }

    setIsSaving(true);
    try {
      const { roster } = await getGraderStore().createClassFromSession({
        sessionSignature,
        name: trimmedName,
        schoolYear: schoolYear.trim(),
      });
      onCreated(roster);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה ביצירת הכיתה.');
    } finally {
      setIsSaving(false);
    }
  }

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-class-from-quiz-title"
      className="no-print fixed inset-0 z-50 flex w-full max-w-[100vw] items-center justify-center overflow-x-hidden bg-slate-950/45 p-4 backdrop-blur-[1px]"
      onClick={() => {
        if (!isSaving) onClose();
      }}
    >
      <div
        className="w-[calc(100vw-2rem)] max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl sm:w-full sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="min-w-0">
            <h2
              id="create-class-from-quiz-title"
              className="text-base font-extrabold text-slate-900"
            >
              צור כיתה מבוחן זה
            </h2>
            <p className="mt-0.5 truncate text-xs text-slate-500">{quizTitle}</p>
          </div>
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            aria-label="סגור"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
          >
            ✕
          </button>
        </div>

        {/* Extracted students summary */}
        {isLoadingStudents ? (
          <div className="flex items-center gap-2 rounded-xl bg-slate-50 px-3.5 py-3 text-xs font-semibold text-slate-600">
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-blue-700 border-t-transparent" />
            <span>טוען תלמידים מהבוחן...</span>
          </div>
        ) : students.length === 0 ? (
          <div
            role="alert"
            className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-900"
          >
            לא נמצאו שמות תלמידים תקינים בסריקות של בוחן זה (שמות ריקים או אנונימיים מדולגים).
          </div>
        ) : (
          <div className="space-y-2 rounded-xl bg-slate-50 p-3 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded-full bg-blue-100 px-2.5 py-0.5 font-bold text-blue-800">
                {students.length} {students.length === 1 ? 'תלמיד/ה' : 'תלמידים'} ייחודיים
              </span>
              {withIdCount > 0 && (
                <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 font-bold text-emerald-800">
                  {withIdCount} עם ת.ז.
                </span>
              )}
            </div>
            <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto">
              {students.slice(0, 12).map((s, idx) => (
                <span
                  key={`${s.studentId ?? s.name}-${idx}`}
                  className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700"
                >
                  {s.name}
                </span>
              ))}
              {students.length > 12 && (
                <span className="px-1 py-0.5 text-[11px] font-semibold text-slate-500">
                  +{students.length - 12} נוספים
                </span>
              )}
            </div>
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
          <div>
            <label
              htmlFor="new-class-from-quiz-name"
              className="block text-xs font-bold text-slate-700"
            >
              שם הכיתה <span className="text-red-500">*</span>
            </label>
            <input
              ref={nameInputRef}
              id="new-class-from-quiz-name"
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
              htmlFor="new-class-from-quiz-year"
              className="block text-xs font-bold text-slate-700"
            >
              שנת לימודים <span className="font-normal text-slate-400">(אופציונלי)</span>
            </label>
            <input
              id="new-class-from-quiz-year"
              type="text"
              value={schoolYear}
              onChange={(e) => setSchoolYear(e.target.value)}
              placeholder="תשפ״ז"
              maxLength={24}
              className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 shadow-2xs focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
            />
          </div>

          {errorMessage && (
            <p
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800"
            >
              {errorMessage}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={isSaving || isLoadingStudents || !className.trim() || students.length === 0}
              className="min-w-[140px] flex-1 rounded-xl bg-blue-700 px-4 py-2.5 text-xs font-extrabold text-white shadow-2xs transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              {isSaving ? 'יוצר כיתה...' : 'צור כיתה ושייך בוחן'}
            </button>
            <button
              type="button"
              disabled={isSaving}
              onClick={onClose}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              ביטול
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
