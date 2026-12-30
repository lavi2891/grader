import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AI_GUIDE_TEXT } from '../help/aiGuideText';
import { copyTextToClipboard } from '../help/clipboard';
import {
  HELP_DEMO_CONFIG,
  resolveHelpDemoContent,
  type HelpDemoConfig,
} from '../help/demoResources';

export interface HelpModalProps {
  open: boolean;
  dontShowAgain: boolean;
  onDontShowAgainChange: (checked: boolean) => void;
  onClose: () => void;
  demoConfig?: HelpDemoConfig;
}

type CopyState = 'idle' | 'copied' | 'failed';

export function HelpModal({
  open,
  dontShowAgain,
  onDontShowAgainChange,
  onClose,
  demoConfig = HELP_DEMO_CONFIG,
}: HelpModalProps) {
  const [copyState, setCopyState] = useState<CopyState>('idle');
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

  const demoContent = resolveHelpDemoContent(demoConfig);

  async function handleCopyAiGuide() {
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }

    const copied = await copyTextToClipboard(AI_GUIDE_TEXT);
    if (copied) {
      setCopyState('copied');
      copyResetTimerRef.current = window.setTimeout(() => {
        setCopyState('idle');
        copyResetTimerRef.current = null;
      }, 2600);
    } else {
      setCopyState('failed');
      setPreviewOpen(true);
    }
  }

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="help-modal-title"
      className="no-print fixed inset-0 z-50 flex w-full max-w-[100vw] items-center justify-center overflow-x-hidden bg-slate-950/45 p-3 backdrop-blur-[1px] sm:p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90dvh] w-[calc(100vw-1.5rem)] max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl sm:w-full"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Pinned Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-100 px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <h2
              id="help-modal-title"
              className="text-base font-extrabold text-slate-900 sm:text-lg"
            >
              ברוכים הבאים לסורק הבחנים (OMR)
            </h2>
            <p className="mt-1 text-xs font-bold leading-snug text-indigo-800 sm:text-sm">
              סורקים כיתה שלמה מהטלפון תוך דקות ומזהים בדיוק איפה הכיתה נפלה.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="סגור מדריך"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            ✕
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-4 sm:space-y-5 sm:px-6 sm:py-5">
          {/* Section A: Quick-Start 3 Steps */}
          <section className="space-y-2.5" aria-labelledby="help-section-steps">
            <h3 id="help-section-steps" className="text-sm font-extrabold text-slate-900">
              איך זה עובד? (3 שלבים)
            </h3>

            <ol className="space-y-2">
              <li className="flex items-start gap-3 rounded-xl border border-slate-200/90 bg-white p-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-indigo-100 text-xs font-extrabold text-indigo-800">
                  1
                </span>
                <p className="text-xs leading-relaxed text-slate-700 sm:text-[13px]">
                  <strong className="font-bold text-slate-900">
                    בניית מחוון (הפקת דפי תשובות):
                  </strong>{' '}
                  בוחרים מספר שאלות (עד 30), טורים (טור א׳/ב׳ — התלמיד מסמן את הטור בדף) ומחוון,
                  ומדפיסים (או שומרים כ-PDF) לכיתה שמורה, לרשימת שמות מהירה או כדף בודד.
                </p>
              </li>

              <li className="flex items-start gap-3 rounded-xl border border-slate-200/90 bg-white p-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-xs font-extrabold text-emerald-800">
                  2
                </span>
                <p className="text-xs leading-relaxed text-slate-700 sm:text-[13px]">
                  <strong className="font-bold text-slate-900">סריקה מהטלפון:</strong> בלשונית{' '}
                  <strong className="font-semibold text-slate-900">סריקה</strong> סורקים דף בודד
                  או ערימה שלמה ב<strong className="font-semibold text-slate-900">מצב אצווה (רציף)</strong>.
                  בתאורה מאתגרת אפשר להפעיל{' '}
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-800">
                    סריקה גמישה
                  </span>{' '}
                  או ללחוץ{' '}
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-800">
                    צלם עכשיו
                  </span>{' '}
                  ברגע שהמסגרת ננעלת על 4 הפינות.
                </p>
              </li>

              <li className="flex items-start gap-3 rounded-xl border border-slate-200/90 bg-white p-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-xs font-extrabold text-amber-800">
                  3
                </span>
                <p className="text-xs leading-relaxed text-slate-700 sm:text-[13px]">
                  <strong className="font-bold text-slate-900">ציונים וניתוח כיתתי:</strong>{' '}
                  בלשונית <strong className="font-semibold text-slate-900">ציונים</strong> צופים
                  בציונים לפי בוחן, פותחים{' '}
                  <strong className="font-semibold text-slate-900">ניתוח שאלות ומסיחים</strong>{' '}
                  לזיהוי נקודות חולשה ומייצאים למשו״ב. רשימות תלמידים מנהלים ב
                  <strong className="font-semibold text-slate-900">כיתות</strong>, וגיבוי ב-JSON
                  נמצא ב<strong className="font-semibold text-slate-900">הגדרות וגיבוי</strong>{' '}
                  (⚙️).
                </p>
              </li>
            </ol>
          </section>

          {/* Section B: Expectations (What is & isn't here) */}
          <section className="space-y-2.5" aria-labelledby="help-section-expectations">
            <h3
              id="help-section-expectations"
              className="text-sm font-extrabold text-slate-900"
            >
              מה יש ומה אין כאן?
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
                  <strong className="font-bold text-slate-900">מה מקבלים כאן:</strong> הפקת דפי
                  תשובות חכמים להדפסה, סריקה מהירה מהטלפון, ציונים ו
                  <strong className="font-bold text-slate-900">
                    ניתוח שאלות לזיהוי נקודות חולשה בכיתה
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
                  <strong className="font-bold text-slate-900">לא</strong> כותב שאלות ולא מכיל
                  מאגר מבחנים. את הבוחן עצמו מכינים ב-Word, PDF או כלי AI — וכאן בודקים אותו.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-2 text-xs text-slate-700">
              <span
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-700 text-white"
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
              <span>
                <strong className="font-bold text-slate-900">פרטיות:</strong> חינמי, בלי הרשמה
                ובלי סיסמאות — הכול נשמר מקומית על המכשיר שלכם בלבד.
              </span>
            </div>
          </section>

          {/* Section C: AI Workflow Info & Collapsible Prompt Preview */}
          <section
            className="space-y-2.5 rounded-xl border border-indigo-200/90 bg-indigo-50/50 p-3.5"
            aria-labelledby="help-section-ai"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="help-section-ai" className="text-sm font-extrabold text-indigo-950">
                עובדים עם Gemini או ChatGPT?
              </h3>
              <button
                type="button"
                onClick={() => setPreviewOpen((prev) => !prev)}
                aria-expanded={previewOpen}
                aria-controls="ai-guide-preview"
                className="rounded-lg px-2 py-1 text-xs font-semibold text-indigo-800 transition hover:bg-indigo-100/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
              >
                {previewOpen ? 'הסתר את הטקסט המועתק' : 'הצג את הטקסט המועתק'}
              </button>
            </div>
            <p className="text-xs leading-relaxed text-slate-700">
              לחצו למטה על <strong className="font-bold text-indigo-950">העתק מדריך ל-AI</strong>{' '}
              והדביקו בצ&apos;אט — ה-AI יבנה לכם בוחן תואם, יוציא מחוון מוכן להדבקה מהירה, ויוכל
              גם להדריך אתכם איך להשתמש בכל פיצ&apos;ר באתר.
            </p>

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
                id="ai-guide-preview"
                className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-xl border border-indigo-200/80 bg-white p-3 text-right font-sans text-xs leading-relaxed text-slate-700 select-all"
              >
                {AI_GUIDE_TEXT}
              </pre>
            )}
          </section>

          {/* Optional Section D: Demo Link & Screenshots (gracefully hidden when unconfigured) */}
          {demoContent.hasContent && (
            <section
              className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5"
              aria-labelledby="help-section-demo"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="help-section-demo" className="text-sm font-extrabold text-slate-900">
                  הדגמה והצצה למסכים
                </h3>
                {demoContent.safeDemoUrl && (
                  <a
                    href={demoContent.safeDemoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-white px-3 py-1.5 text-xs font-bold text-blue-700 shadow-2xs transition hover:bg-blue-50"
                  >
                    <span>{demoContent.demoLinkLabel}</span>
                    <span aria-hidden="true">↗</span>
                  </a>
                )}
              </div>

              {demoContent.screenshots.length > 0 && (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {demoContent.screenshots.map((shot) => (
                    <figure
                      key={shot.src}
                      className="overflow-hidden rounded-xl border border-slate-200 bg-white"
                    >
                      <img
                        src={shot.src}
                        alt={shot.alt}
                        loading="lazy"
                        className="h-36 w-full object-cover"
                      />
                      {shot.caption && (
                        <figcaption className="px-2.5 py-1.5 text-[11px] font-medium text-slate-600">
                          {shot.caption}
                        </figcaption>
                      )}
                    </figure>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>

        {/* Pinned Footer: "אל תציג שוב" + Prominent Copy AI Guide + Primary Close */}
        <div className="flex shrink-0 flex-col gap-3 border-t border-slate-200/80 bg-slate-50/90 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <label
            htmlFor="onboarding-dont-show-again"
            className="inline-flex cursor-pointer items-center gap-2 self-start text-xs font-semibold text-slate-700 select-none sm:self-center"
          >
            <input
              id="onboarding-dont-show-again"
              type="checkbox"
              checked={dontShowAgain}
              onChange={(e) => onDontShowAgainChange(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-indigo-700 focus:ring-2 focus:ring-indigo-600"
            />
            <span>אל תציג שוב</span>
          </label>

          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
            <button
              type="button"
              onClick={() => void handleCopyAiGuide()}
              className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-extrabold shadow-2xs transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 sm:flex-none sm:text-sm ${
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
              onClick={onClose}
              className="flex-1 rounded-xl bg-slate-900 px-5 py-2.5 text-xs font-extrabold text-white shadow-2xs transition hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 sm:flex-none sm:text-sm"
            >
              הבנתי, בוא נתחיל
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
