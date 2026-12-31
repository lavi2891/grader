import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AI_GUIDE_TEXT } from '../help/aiGuideText';
import { copyAiGuidePrompt, type CopyFeedbackState } from '../help/helpFlow';

export interface DetailedGuideModalProps {
  open: boolean;
  onClose: () => void;
  copyAiGuide?: () => Promise<'copied' | 'failed'>;
}

export function DetailedGuideModal({
  open,
  onClose,
  copyAiGuide = copyAiGuidePrompt,
}: DetailedGuideModalProps) {
  const [copyState, setCopyState] = useState<CopyFeedbackState>('idle');
  const [previewOpen, setPreviewOpen] = useState(false);
  const copyResetTimerRef = useRef<number | null>(null);
  const aiPreviewRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (!open) {
      setCopyState('idle');
      setPreviewOpen(false);
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = null;
      }
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (copyState === 'failed' && previewOpen) {
      aiPreviewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [copyState, previewOpen]);

  if (!open) return null;

  async function handleCopyAiGuide() {
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }

    const result = await copyAiGuide();
    setCopyState(result);

    if (result === 'copied') {
      copyResetTimerRef.current = window.setTimeout(() => {
        setCopyState('idle');
        copyResetTimerRef.current = null;
      }, 2600);
    } else {
      setPreviewOpen(true);
    }
  }

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="detailed-guide-title"
      className="no-print fixed inset-0 z-50 flex w-full max-w-[100vw] items-center justify-center overflow-x-hidden bg-slate-950/45 p-3 backdrop-blur-[1px] sm:p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90dvh] w-[calc(100vw-1.5rem)] max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl sm:w-full"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Pinned Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-100 px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <h2
              id="detailed-guide-title"
              className="text-base font-extrabold text-slate-900 sm:text-lg"
            >
              מדריך מפורט — סורק הבחנים (OMR)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              הסבר מלא על כל הלשוניות, תפריטי הפעולות והעבודה עם AI.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="סגור מדריך מפורט"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            ✕
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6 sm:py-5">
          {/* Section 1: Full Expectations & Privacy */}
          <section className="space-y-2.5" aria-labelledby="guide-section-expectations">
            <h3
              id="guide-section-expectations"
              className="text-sm font-extrabold text-slate-900"
            >
              מה יש, מה אין ופרטיות מקומית
            </h3>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200/70 bg-emerald-50/50 p-3">
                <span
                  className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-[11px] font-bold text-white"
                  aria-hidden="true"
                >
                  ✓
                </span>
                <p className="text-xs leading-relaxed text-slate-700">
                  <strong className="font-bold text-slate-900">מה מקבלים כאן:</strong> כלי מהיר
                  לבדיקת בחנים אמריקאיים מהטלפון. הפקת דפי תשובות חכמים עם QR, סריקת כיתה שלמה
                  בדקות, ציונים, ייצוא למשו״ב ו
                  <strong className="font-bold text-slate-900">
                    ניתוח שאלות ומסיחים לזיהוי נקודות חולשה בכיתה
                  </strong>
                  .
                </p>
              </div>

              <div className="flex items-start gap-2.5 rounded-xl border border-amber-200/80 bg-amber-50/50 p-3">
                <span
                  className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-500 text-[11px] font-bold text-white"
                  aria-hidden="true"
                >
                  !
                </span>
                <p className="text-xs leading-relaxed text-slate-700">
                  <strong className="font-bold text-slate-900">מה אין כאן:</strong> האתר{' '}
                  <strong className="font-bold text-slate-900">לא</strong> כותב את השאלות ולא מכיל
                  מאגר מבחנים. את הבוחן עצמו מכינים איפה שנוח לכם (Word, PDF או כלי AI) — וכאן
                  מדפיסים דף תשובות ובודקים אותו.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/80 p-3 text-xs leading-relaxed text-slate-700">
              <span
                className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-700 text-white"
                aria-hidden="true"
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-3 w-3"
                >
                  <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
              </span>
              <p>
                <strong className="font-bold text-slate-900">פרטיות ושמירה מקומית:</strong> בלי
                הרשמה, בלי סיסמאות ובלי שרתים חיצוניים. הכול חינמי ורץ 100% מקומית בדפדפן — כל
                הכיתות, הבחנים והציונים נשמרים על המכשיר שלכם בלבד.
              </p>
            </div>
          </section>

          {/* Section 2: Complete Feature Map Grouped by Tab */}
          <section className="space-y-2.5" aria-labelledby="guide-section-feature-map">
            <h3
              id="guide-section-feature-map"
              className="text-sm font-extrabold text-slate-900"
            >
              מפת פיצ׳רים מלאה לפי לשונית
            </h3>

            <div className="space-y-2.5">
              {/* Tab: Generator */}
              <div className="space-y-1.5 rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-indigo-100 px-2 py-0.5 text-xs font-extrabold text-indigo-800">
                    בניית מחוון
                  </span>
                  <span className="text-xs font-semibold text-slate-500">
                    הפקת דפי תשובות להדפסה (A4 / PDF)
                  </span>
                </div>
                <ul className="list-disc space-y-1 pr-4 text-xs leading-relaxed text-slate-700">
                  <li>
                    מגדירים <strong className="font-semibold text-slate-900">שם הבוחן</strong>,
                    מספר <strong className="font-semibold text-slate-900">שאלות</strong> (1–30),
                    מספר <strong className="font-semibold text-slate-900">טורים</strong> (1–4,
                    למשל טור א׳/ב׳ — התלמיד מסמן את הטור בדף) ומפתח תשובות (א׳–ד׳).
                  </li>
                  <li>
                    בוחרים <strong className="font-semibold text-slate-900">הדפסה</strong>:{' '}
                    <strong className="font-semibold text-slate-900">דף בודד</strong> (אנונימי),
                    כיתה שמורה (דפים שמיים), או{' '}
                    <strong className="font-semibold text-slate-900">רשימת שמות מהירה</strong>{' '}
                    (הדבקת שמות חד-פעמית בלי לשמור כיתה) ומדפיסים או שומרים כ-PDF.
                  </li>
                  <li>
                    בתפריט <span className="rounded bg-slate-100 px-1.5 py-0.5 font-bold">⋮</span>{' '}
                    ליד שם הבוחן:{' '}
                    <strong className="font-semibold text-slate-900">הדבקת מפתח טקסטואלי</strong>{' '}
                    (להדבקה מהירה מ-AI),{' '}
                    <strong className="font-semibold text-slate-900">ניקוד מותאם / בונוס</strong>,{' '}
                    <strong className="font-semibold text-slate-900">קישור למסמך הבוחן</strong>{' '}
                    (מוטמע ב-QR), ו
                    <strong className="font-semibold text-slate-900">ייצוא SVG וקטורי</strong>.
                  </li>
                </ul>
              </div>

              {/* Tab: Scanner */}
              <div className="space-y-1.5 rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-xs font-extrabold text-emerald-800">
                    סריקה
                  </span>
                  <span className="text-xs font-semibold text-slate-500">
                    בדיקה במצלמה או מהגלריה
                  </span>
                </div>
                <ul className="list-disc space-y-1 pr-4 text-xs leading-relaxed text-slate-700">
                  <li>
                    <strong className="font-semibold text-slate-900">סריקה בודדת</strong> או{' '}
                    <strong className="font-semibold text-slate-900">
                      מצב אצווה / סריקה רציפה
                    </strong>{' '}
                    — דפים תקינים נשמרים אוטומטית ברצף; בחריג (סימון כפול, טור לא ברור או כפילות)
                    הסריקה עוצרת לתיקון ידני מיידי.
                  </li>
                  <li>
                    תומך ב<strong className="font-semibold text-slate-900">סריקה חיה</strong>{' '}
                    (כולל פנס) וגם ב
                    <strong className="font-semibold text-slate-900">העלאת תמונות מהמכשיר</strong>{' '}
                    (תמונה אחת או אצווה).
                  </li>
                  <li>
                    בתאורה מאתגרת או צל: הפעילו{' '}
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-800">
                      סריקה גמישה
                    </span>{' '}
                    או לחצו ידנית על{' '}
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-800">
                      צלם עכשיו
                    </span>{' '}
                    ברגע שה-4 פינות מזוהות.
                  </li>
                </ul>
              </div>

              {/* Tab: Results */}
              <div className="space-y-1.5 rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-amber-100 px-2 py-0.5 text-xs font-extrabold text-amber-800">
                    ציונים
                  </span>
                  <span className="text-xs font-semibold text-slate-500">
                    תיקון רטרואקטיבי, ניתוח שאלות וייצוא
                  </span>
                </div>
                <ul className="list-disc space-y-1 pr-4 text-xs leading-relaxed text-slate-700">
                  <li>
                    מדדי כיתה (ממוצע, חציון, טווח), ובתפריט{' '}
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-bold">⋮</span> בשורת כל
                    תלמיד:{' '}
                    <strong className="font-semibold text-slate-900">
                      עריכת תשובות / ציון / ת.ז.
                    </strong>{' '}
                    או <strong className="font-semibold text-slate-900">מחיקת סריקה</strong>.
                  </li>
                  <li>
                    ייצוא וארכיון:{' '}
                    <strong className="font-semibold text-slate-900">ייצוא למשו״ב</strong>,{' '}
                    <strong className="font-semibold text-slate-900">CSV לאקסל</strong>,{' '}
                    <strong className="font-semibold text-slate-900">העתק טבלה</strong>, ו
                    <strong className="font-semibold text-slate-900">
                      העבר לארכיון / הצג ארכיון
                    </strong>
                    .
                  </li>
                  <li>
                    בתפריט <span className="rounded bg-slate-100 px-1.5 py-0.5 font-bold">⋮</span>{' '}
                    ליד שם הבוחן:{' '}
                    <strong className="font-semibold text-slate-900">
                      התאמת שאלות / ביטול שאלה
                    </strong>{' '}
                    (תיקון תשובה נכונה, קבלת כמה תשובות,{' '}
                    <strong className="font-semibold text-slate-900">ביטול שאלה</strong>,{' '}
                    <strong className="font-semibold text-slate-900">ניקוד מלא לכולם</strong>, משקל
                    או בונוס — עם חישוב מחדש מיידי לכל הכיתה ללא סריקה מחדש),{' '}
                    <strong className="font-semibold text-slate-900">ניתוח שאלות ומסיחים</strong>,{' '}
                    <strong className="font-semibold text-slate-900">שנה שם בוחן</strong>,{' '}
                    <strong className="font-semibold text-slate-900">שייך לכיתה</strong>,{' '}
                    <strong className="font-semibold text-slate-900">צור כיתה מבוחן זה</strong>,{' '}
                    <strong className="font-semibold text-slate-900">שחזר מארכיון</strong> ו
                    <strong className="font-semibold text-slate-900">מחיקת מבחן</strong>.
                  </li>
                </ul>
              </div>

              {/* Tab: Classes */}
              <div className="space-y-1.5 rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-blue-100 px-2 py-0.5 text-xs font-extrabold text-blue-800">
                    כיתות
                  </span>
                  <span className="text-xs font-semibold text-slate-500">
                    רשימות תלמידים וארכיון כיתתי
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-slate-700">
                  יצירה ועריכה של כיתות (<strong className="font-semibold text-slate-900">+ כיתה חדשה</strong>
                  ) עם שמות תלמידים ות.ז. אופציונליות, צפייה בכל הבחנים של כל כיתה, קיצור{' '}
                  <strong className="font-semibold text-slate-900">בנה מחוון לכיתה</strong>, ושיוך{' '}
                  <strong className="font-semibold text-slate-900">מבחנים ללא שיוך לכיתה</strong>{' '}
                  (או יצירת כיתה ישירות מתוך בוחן).
                </p>
              </div>

              {/* Settings & Backup */}
              <div className="space-y-1.5 rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-slate-200 px-2 py-0.5 text-xs font-extrabold text-slate-800">
                    הגדרות וגיבוי (⚙️)
                  </span>
                  <span className="text-xs font-semibold text-slate-500">
                    גיבוי, העברה בין מכשירים וניקוי
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-slate-700">
                  בכפתור גלגל השיניים למעלה:{' '}
                  <strong className="font-semibold text-slate-900">ייצוא גיבוי (JSON)</strong> ו
                  <strong className="font-semibold text-slate-900">ייבוא מקובץ (JSON)</strong>{' '}
                  (מיזוג או החלפה) להעברת כל הכיתות והציונים בין מחשב לטלפון, וכן{' '}
                  <strong className="font-semibold text-slate-900">ניקוי נתונים ממכשיר זה</strong>{' '}
                  בסיום עבודה במחשב משותף.
                </p>
              </div>
            </div>
          </section>

          {/* Section 3: Full AI Guide Section + Collapsible Preview */}
          <section
            className="space-y-3 rounded-xl border border-indigo-200/90 bg-indigo-50/50 p-4"
            aria-labelledby="guide-section-ai"
          >
            <div className="space-y-1">
              <h3 id="guide-section-ai" className="text-sm font-extrabold text-indigo-950">
                עובדים עם Gemini או ChatGPT?
              </h3>
              <p className="text-xs leading-relaxed text-slate-700">
                העתיקו את ההנחיות המוכנות והדביקו בצ&apos;אט — ה-AI יבנה לכם בוחן תואם ב-100%, יוציא
                מחוון מוכן להדבקה מהירה (דרך ⋮ ← הדבקת מפתח טקסטואלי), ויוכל גם להדריך אתכם איך
                להשתמש בכל כלי באתר.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => void handleCopyAiGuide()}
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-extrabold shadow-2xs transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 sm:text-sm ${
                  copyState === 'copied'
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                    : 'bg-indigo-700 text-white hover:bg-indigo-800'
                }`}
              >
                {copyState === 'copied' ? (
                  <span>הועתק! ✓</span>
                ) : (
                  <>
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.1"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="h-4 w-4 shrink-0"
                      aria-hidden="true"
                    >
                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                    </svg>
                    <span>העתק מדריך ל-AI</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setPreviewOpen((prev) => !prev)}
                aria-expanded={previewOpen}
                aria-controls="detailed-guide-ai-preview"
                className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-indigo-800 transition hover:bg-indigo-100/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
              >
                {previewOpen ? 'הסתר את הטקסט המועתק' : 'הצג את הטקסט המועתק'}
              </button>
            </div>

            {copyState === 'failed' && (
              <p
                role="alert"
                className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900"
              >
                הדפדפן חסם העתקה אוטומטית — ניתן לסמן ולהעתיק את הטקסט ישירות מהתיבה למטה.
              </p>
            )}

            {previewOpen && (
              <pre
                ref={aiPreviewRef}
                id="detailed-guide-ai-preview"
                className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-xl border border-indigo-200/80 bg-white p-3 text-right font-sans text-xs leading-relaxed text-slate-700 select-all"
              >
                {AI_GUIDE_TEXT}
              </pre>
            )}
          </section>
        </div>

        {/* Pinned Footer */}
        <div className="flex shrink-0 items-center justify-end border-t border-slate-200/80 bg-slate-50/90 px-5 py-3.5 sm:px-6">
          <button
            type="button"
            onClick={onClose}
            className="w-full rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-extrabold text-white shadow-2xs transition hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 sm:w-auto"
          >
            סגור וחזור
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
