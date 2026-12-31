import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { copyAiGuidePrompt, type CopyFeedbackState } from '../help/helpFlow';
import {
  ONBOARDING_MEDIA_CONFIG,
  resolveOnboardingMedia,
  type OnboardingMediaConfig,
} from '../help/onboardingMedia';

export interface OnboardingModalProps {
  open: boolean;
  dontShowAgain: boolean;
  onDontShowAgainChange: (checked: boolean) => void;
  onClose: () => void;
  onStartBuildingKey: () => void;
  onOpenDetailedGuide: () => void;
  mediaConfig?: OnboardingMediaConfig;
  copyAiGuide?: () => Promise<'copied' | 'failed'>;
}

export function OnboardingModal({
  open,
  dontShowAgain,
  onDontShowAgainChange,
  onClose,
  onStartBuildingKey,
  onOpenDetailedGuide,
  mediaConfig = ONBOARDING_MEDIA_CONFIG,
  copyAiGuide = copyAiGuidePrompt,
}: OnboardingModalProps) {
  const [copyState, setCopyState] = useState<CopyFeedbackState>('idle');
  const copyResetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) {
      setCopyState('idle');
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

  if (!open) return null;

  const media = resolveOnboardingMedia(mediaConfig);

  async function handleCopyClick() {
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
    }
  }

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-modal-title"
      className="no-print fixed inset-0 z-50 flex w-full max-w-[100vw] items-center justify-center overflow-x-hidden bg-slate-950/45 p-3 backdrop-blur-[1px] sm:p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90dvh] w-[calc(100vw-1.5rem)] max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl sm:w-full"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header / Value Pitch */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-100 px-5 pt-5 pb-4 sm:px-6">
          <div className="flex min-w-0 items-start gap-3">
            <div
              className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white shadow-2xs"
              aria-hidden="true"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-5 w-5"
              >
                <path d="M9 11l3 3L22 4" />
                <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
              </svg>
            </div>
            <div className="min-w-0">
              <h2
                id="onboarding-modal-title"
                className="text-base font-extrabold text-slate-900 sm:text-xl"
              >
                בודק מבחנים אמריקאיים מהטלפון
              </h2>
              <p className="mt-1 text-xs font-bold leading-snug text-indigo-800 sm:text-sm">
                סורקים כיתה שלמה בדקות — ומזהים מיד איפה הכיתה נפלה.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="סגור חלון פתיחה"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            ✕
          </button>
        </div>

        {/* Concise Visual Body */}
        <div className="flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6 sm:py-5">
          {/* 1-Line Expectation Callout */}
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-200/80 bg-amber-50/60 px-3.5 py-2.5 text-xs leading-relaxed text-slate-700 sm:text-[13px]">
            <span
              className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-500 text-[11px] font-bold text-white"
              aria-hidden="true"
            >
              !
            </span>
            <p>
              <strong className="font-bold text-slate-900">האתר לא כותב את השאלות</strong> — מכינים
              בוחן איפה שנוח (Word, PDF או AI) וכאן בודקים אותו בחינם, בלי הרשמה ובשמירה מקומית בלבד.
            </p>
          </div>

          {/* Visual 3-Step Flow */}
          <ol
            aria-label="שלושה שלבים מהירים"
            className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
          >
            <li className="flex items-center gap-3 rounded-xl border border-indigo-100 bg-indigo-50/40 p-3 sm:flex-col sm:items-center sm:p-4 sm:text-center">
              <div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-indigo-100 text-indigo-700">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-5 w-5"
                  aria-hidden="true"
                >
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <line x1="9" y1="13" x2="15" y2="13" />
                  <line x1="9" y1="17" x2="13" y2="17" />
                </svg>
                <span className="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-indigo-700 text-[10px] font-extrabold text-white">
                  1
                </span>
              </div>
              <div className="min-w-0">
                <div className="text-sm font-extrabold text-slate-900">בונים מחוון</div>
                <p className="mt-0.5 text-xs text-slate-600">מדפיסים דפי תשובות</p>
              </div>
            </li>

            <li className="flex items-center gap-3 rounded-xl border border-emerald-100 bg-emerald-50/40 p-3 sm:flex-col sm:items-center sm:p-4 sm:text-center">
              <div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-5 w-5"
                  aria-hidden="true"
                >
                  <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                  <circle cx="12" cy="13" r="4" />
                </svg>
                <span className="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-[10px] font-extrabold text-white">
                  2
                </span>
              </div>
              <div className="min-w-0">
                <div className="text-sm font-extrabold text-slate-900">סורקים</div>
                <p className="mt-0.5 text-xs text-slate-600">מהמצלמה בטלפון</p>
              </div>
            </li>

            <li className="flex items-center gap-3 rounded-xl border border-amber-100 bg-amber-50/40 p-3 sm:flex-col sm:items-center sm:p-4 sm:text-center">
              <div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-5 w-5"
                  aria-hidden="true"
                >
                  <line x1="18" y1="20" x2="18" y2="10" />
                  <line x1="12" y1="20" x2="12" y2="4" />
                  <line x1="6" y1="20" x2="6" y2="14" />
                </svg>
                <span className="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-amber-600 text-[10px] font-extrabold text-white">
                  3
                </span>
              </div>
              <div className="min-w-0">
                <div className="text-sm font-extrabold text-slate-900">מנתחים ציונים</div>
                <p className="mt-0.5 text-xs text-slate-600">ומזהים שאלות חלשות</p>
              </div>
            </li>
          </ol>

          {/* Optional Visuals / Demo Slot (renders nothing when unconfigured) */}
          {media.hasContent && (
            <section
              aria-label="הדגמה והצצה למסכים"
              className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/60 p-3"
            >
              {media.screenshots.length > 0 && (
                <div
                  className={`grid grid-cols-1 gap-2.5 ${
                    media.screenshots.length >= 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
                  }`}
                >
                  {media.screenshots.slice(0, 3).map((shot) => (
                    <figure
                      key={shot.src}
                      className="overflow-hidden rounded-xl border border-slate-200 bg-white"
                    >
                      <img
                        src={shot.src}
                        alt={shot.alt}
                        loading="lazy"
                        className="h-28 w-full object-cover"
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

              {media.safeDemoUrl && (
                <div className="flex justify-center">
                  <a
                    href={media.safeDemoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-white px-3 py-1.5 text-xs font-bold text-blue-700 shadow-2xs transition hover:bg-blue-50"
                  >
                    <span>{media.demoLinkLabel}</span>
                    <span aria-hidden="true">↗</span>
                  </a>
                </div>
              )}
            </section>
          )}

          {copyState === 'failed' && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900"
            >
              <span>הדפדפן חסם העתקה אוטומטית — אפשר לצפות ולהעתיק ידנית במדריך המפורט.</span>
              <button
                type="button"
                onClick={onOpenDetailedGuide}
                className="font-extrabold text-indigo-800 underline hover:text-indigo-950"
              >
                פתח מדריך מפורט
              </button>
            </div>
          )}
        </div>

        {/* Action Buttons & Footer */}
        <div className="shrink-0 space-y-3 border-t border-slate-200/80 bg-slate-50/90 px-5 py-4 sm:px-6">
          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={onStartBuildingKey}
              className="inline-flex flex-1 items-center justify-center rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-extrabold text-white shadow-2xs transition hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              התחל לבנות מחוון
            </button>

            <button
              type="button"
              onClick={() => void handleCopyClick()}
              className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-extrabold shadow-2xs transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 sm:text-sm ${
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
                  <span>העתק הנחיות לבניית בוחן ב-AI</span>
                </>
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <label
              htmlFor="onboarding-dont-show-again"
              className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700 select-none"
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

            <button
              type="button"
              onClick={onOpenDetailedGuide}
              className="rounded-lg px-2 py-1 text-xs font-bold text-indigo-700 transition hover:bg-indigo-50 hover:text-indigo-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 sm:text-sm"
            >
              למדריך המפורט ←
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
