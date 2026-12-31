import { useEffect, useRef, useState } from 'react';
import { AI_GUIDE_TEXT } from '../help/aiGuideText';
import { copyAiGuidePrompt, type CopyFeedbackState } from '../help/helpFlow';
import {
  GUIDE_SECTION_MEDIA,
  resolveGuideSectionScreenshots,
  type GuideSectionId,
  type GuideSectionMediaMap,
} from '../help/onboardingMedia';

export interface DetailedGuidePageProps {
  onBack: () => void;
  sectionMedia?: GuideSectionMediaMap;
  copyAiGuide?: () => Promise<'copied' | 'failed'>;
}

function SectionScreenshotGallery({
  sectionId,
  sectionMedia,
}: {
  sectionId: GuideSectionId;
  sectionMedia: GuideSectionMediaMap;
}) {
  const screenshots = resolveGuideSectionScreenshots(sectionId, sectionMedia);
  if (screenshots.length === 0) return null;

  return (
    <div
      className={`mt-3 grid grid-cols-1 gap-3 ${
        screenshots.length >= 2 ? 'sm:grid-cols-2' : ''
      }`}
    >
      {screenshots.map((shot) => (
        <figure
          key={shot.src}
          className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50"
        >
          <img
            src={shot.src}
            alt={shot.alt}
            loading="lazy"
            className="max-h-60 w-full object-cover"
          />
          {shot.caption && (
            <figcaption className="border-t border-slate-200/80 bg-white px-3 py-2 text-xs font-medium text-slate-600">
              {shot.caption}
            </figcaption>
          )}
        </figure>
      ))}
    </div>
  );
}

export function DetailedGuidePage({
  onBack,
  sectionMedia = GUIDE_SECTION_MEDIA,
  copyAiGuide = copyAiGuidePrompt,
}: DetailedGuidePageProps) {
  const [copyState, setCopyState] = useState<CopyFeedbackState>('idle');
  const [previewOpen, setPreviewOpen] = useState(false);
  const copyResetTimerRef = useRef<number | null>(null);
  const aiPreviewRef = useRef<HTMLPreElement | null>(null);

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

  return (
    <article
      aria-labelledby="detailed-guide-page-title"
      className="mx-auto w-full max-w-4xl min-w-0 space-y-6 px-4 py-6 sm:px-6 sm:py-8"
    >
      {/* Top Back Bar & Page Header */}
      <header className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 sm:text-sm"
          >
            <span>← חזרה לאפליקציה</span>
          </button>

          <span className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-bold text-indigo-800">
            מדריך שימוש מלא
          </span>
        </div>

        <div>
          <h2
            id="detailed-guide-page-title"
            className="text-xl font-extrabold text-slate-900 sm:text-2xl"
          >
            מדריך מפורט — סורק הבחנים (OMR)
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            התמצאות מלאה בכל הלשוניות, תפריטי הפעולות והעבודה המשולבת עם כלי AI.
          </p>
        </div>
      </header>

      {/* Full Feature Walkthrough Grouped by Tab */}
      <section className="space-y-4" aria-labelledby="guide-walkthrough-heading">
        <h3
          id="guide-walkthrough-heading"
          className="text-base font-extrabold text-slate-900 sm:text-lg"
        >
          מפת פיצ׳רים מלאה לפי לשונית
        </h3>

        {/* 1. Generator */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs sm:p-6">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-lg bg-indigo-100 px-2.5 py-1 text-xs font-extrabold text-indigo-800 sm:text-sm">
              בוחן חדש
            </span>
            <h4 className="text-sm font-bold text-slate-600">הפקת דפי תשובות להדפסה (A4 / PDF)</h4>
          </div>
          <ul className="mt-3 list-disc space-y-1.5 pr-5 text-sm leading-relaxed text-slate-700">
            <li>
              מגדירים <strong className="font-semibold text-slate-900">שם הבוחן</strong>, מספר{' '}
              <strong className="font-semibold text-slate-900">שאלות</strong> (1–30), מספר{' '}
              <strong className="font-semibold text-slate-900">טורים</strong> (1–4, למשל טור א׳/ב׳ —
              התלמיד מסמן בעצמו את הטור בדף) ומפתח תשובות (א׳–ד׳).
            </li>
            <li>
              בוחרים <strong className="font-semibold text-slate-900">הדפסה</strong>:{' '}
              <strong className="font-semibold text-slate-900">דף בודד</strong> (אנונימי), כיתה שמורה
              (דפים שמיים לכל תלמיד), או{' '}
              <strong className="font-semibold text-slate-900">רשימת שמות מהירה</strong> (הדבקת שמות
              חד-פעמית בלי לשמור כיתה) ומדפיסים ישירות או שומרים כ-PDF (
              <strong className="font-semibold text-slate-900">הדפסת דף תשובות (A4)</strong>).
            </li>
            <li>
              בתפריט <span className="rounded bg-slate-100 px-1.5 py-0.5 font-bold">⋮</span> ליד שם
              הבוחן: <strong className="font-semibold text-slate-900">הדבקת מפתח טקסטואלי</strong>{' '}
              (להדבקה מהירה של מפתח תשובות מ-AI),{' '}
              <strong className="font-semibold text-slate-900">ניקוד מותאם / בונוס</strong> (משקל
              נקודות שונה לכל שאלה או סימון שאלת בונוס),{' '}
              <strong className="font-semibold text-slate-900">קישור למסמך הבוחן</strong> (מוטמע
              בקוד ה-QR ונפתח מהציונים), ו
              <strong className="font-semibold text-slate-900">ייצוא SVG וקטורי</strong>.
            </li>
          </ul>
          <SectionScreenshotGallery sectionId="generate" sectionMedia={sectionMedia} />
        </section>

        {/* 2. Scanner */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs sm:p-6">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-lg bg-emerald-100 px-2.5 py-1 text-xs font-extrabold text-emerald-800 sm:text-sm">
              סריקה
            </span>
            <h4 className="text-sm font-bold text-slate-600">בדיקה מהמצלמה או מהגלריה</h4>
          </div>
          <ul className="mt-3 list-disc space-y-1.5 pr-5 text-sm leading-relaxed text-slate-700">
            <li>
              בחירת מצב: <strong className="font-semibold text-slate-900">סריקה בודדת</strong> או{' '}
              <strong className="font-semibold text-slate-900">מצב אצווה / סריקה רציפה</strong> —
              דפים תקינים נשמרים אוטומטית ברצף; בחריג (סימון כפול, טור לא ברור או כפילות) הסריקה
              עוצרת לתיקון ידני מיידי וחוזרת למצלמה.
            </li>
            <li>
              תומך ב<strong className="font-semibold text-slate-900">סריקה חיה</strong> מהמצלמה
              (כולל הפעלת פנס) וכן ב
              <strong className="font-semibold text-slate-900">העלאת תמונות מהמכשיר</strong> (תמונה
              אחת או אצווה).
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
              ברגע ש-4 הפינות מזוהות.
            </li>
          </ul>
          <SectionScreenshotGallery sectionId="scan" sectionMedia={sectionMedia} />
        </section>

        {/* 3. Results */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs sm:p-6">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-lg bg-amber-100 px-2.5 py-1 text-xs font-extrabold text-amber-800 sm:text-sm">
              ציונים
            </span>
            <h4 className="text-sm font-bold text-slate-600">
              תיקון רטרואקטיבי, ניתוח שאלות וייצוא
            </h4>
          </div>
          <ul className="mt-3 list-disc space-y-1.5 pr-5 text-sm leading-relaxed text-slate-700">
            <li>
              מדדי כיתה מרוכזים (נבדקו, ממוצע, חציון, טווח), ובתפריט{' '}
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-bold">⋮</span> בשורת כל תלמיד:{' '}
              <strong className="font-semibold text-slate-900">עריכת תשובות / ציון / ת.ז.</strong> או{' '}
              <strong className="font-semibold text-slate-900">מחיקת סריקה</strong>.
            </li>
            <li>
              ייצוא וניהול מהיר:{' '}
              <strong className="font-semibold text-slate-900">ייצוא למשו״ב</strong>,{' '}
              <strong className="font-semibold text-slate-900">CSV לאקסל</strong>,{' '}
              <strong className="font-semibold text-slate-900">העתק טבלה</strong>,{' '}
              <strong className="font-semibold text-slate-900">+ סרוק דף נוסף</strong>, ו
              <strong className="font-semibold text-slate-900">העבר לארכיון / הצג ארכיון</strong>.
            </li>
            <li>
              בתפריט <span className="rounded bg-slate-100 px-1.5 py-0.5 font-bold">⋮</span> ליד שם
              הבוחן:{' '}
              <strong className="font-semibold text-slate-900">התאמת שאלות / ביטול שאלה</strong>{' '}
              (עריכה רטרואקטיבית לכל טור אחרי הסריקה: שינוי תשובה נכונה, קבלת כמה תשובות,{' '}
              <strong className="font-semibold text-slate-900">ביטול שאלה</strong>,{' '}
              <strong className="font-semibold text-slate-900">ניקוד מלא לכולם</strong>, משקל נקודות
              או בונוס — עם חישוב מחדש מיידי לכל הכיתה ללא סריקה מחדש),{' '}
              <strong className="font-semibold text-slate-900">ניתוח שאלות ומסיחים</strong>,{' '}
              <strong className="font-semibold text-slate-900">שנה שם בוחן</strong>,{' '}
              <strong className="font-semibold text-slate-900">שייך לכיתה</strong>,{' '}
              <strong className="font-semibold text-slate-900">צור כיתה מבוחן זה</strong>,{' '}
              <strong className="font-semibold text-slate-900">שחזר מארכיון</strong> ו
              <strong className="font-semibold text-slate-900">מחיקת מבחן</strong>.
            </li>
          </ul>
          <SectionScreenshotGallery sectionId="results" sectionMedia={sectionMedia} />
        </section>

        {/* 4. Classes */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs sm:p-6">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-lg bg-blue-100 px-2.5 py-1 text-xs font-extrabold text-blue-800 sm:text-sm">
              כיתות
            </span>
            <h4 className="text-sm font-bold text-slate-600">רשימות תלמידים וארכיון כיתתי</h4>
          </div>
          <p className="mt-3 text-sm leading-relaxed text-slate-700">
            יצירה ועריכה של כיתות (<strong className="font-semibold text-slate-900">+ כיתה חדשה</strong>
            ) עם שמות תלמידים ות.ז. אופציונליות, צפייה בכל הבחנים של כל כיתה בארכיון מסודר, קיצור{' '}
            <strong className="font-semibold text-slate-900">בוחן חדש לכיתה</strong>, ושיוך{' '}
            <strong className="font-semibold text-slate-900">מבחנים ללא שיוך לכיתה</strong> (או
            יצירת כיתה ישירות מתוך בוחן).
          </p>
          <SectionScreenshotGallery sectionId="classes" sectionMedia={sectionMedia} />
        </section>

        {/* 5. Settings & Backup */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs sm:p-6">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-lg bg-slate-200 px-2.5 py-1 text-xs font-extrabold text-slate-800 sm:text-sm">
              הגדרות וגיבוי (⚙️)
            </span>
            <h4 className="text-sm font-bold text-slate-600">גיבוי, העברה בין מכשירים וניקוי</h4>
          </div>
          <p className="mt-3 text-sm leading-relaxed text-slate-700">
            בכפתור גלגל השיניים למעלה:{' '}
            <strong className="font-semibold text-slate-900">ייצוא גיבוי (JSON)</strong> ו
            <strong className="font-semibold text-slate-900">ייבוא מקובץ (JSON)</strong> (
            <strong className="font-semibold text-slate-900">מיזוג עם קיים (מומלץ)</strong> או{' '}
            <strong className="font-semibold text-slate-900">החלפת הכל</strong>) להעברת כל הכיתות,
            הבחנים והציונים בין מחשב לטלפון, וכן{' '}
            <strong className="font-semibold text-slate-900">ניקוי נתונים ממכשיר זה</strong> בסיום
            עבודה במחשב משותף.
          </p>
          <SectionScreenshotGallery sectionId="settings" sectionMedia={sectionMedia} />
        </section>
      </section>

      {/* Full AI Guide Section */}
      <section
        className="space-y-3 rounded-2xl border border-indigo-200/90 bg-indigo-50/50 p-5 shadow-2xs sm:p-6"
        aria-labelledby="guide-section-ai"
      >
        <div className="space-y-1">
          <h3 id="guide-section-ai" className="text-base font-extrabold text-indigo-950">
            עובדים עם Gemini או ChatGPT?
          </h3>
          <p className="text-sm leading-relaxed text-slate-700">
            העתיקו את ההנחיות המוכנות והדביקו בצ&apos;אט — ה-AI יבנה לכם בוחן תואם ב-100%, יוציא
            מפתח תשובות מוכן להדבקה מהירה (דרך ⋮ ← הדבקת מפתח טקסטואלי), ויוכל גם להדריך אתכם איך
            להשתמש בכל כלי באתר.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleCopyAiGuide()}
            className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-extrabold shadow-2xs transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 ${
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
            className="rounded-lg px-3 py-2 text-xs font-semibold text-indigo-800 transition hover:bg-indigo-100/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 sm:text-sm"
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
            className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-xl border border-indigo-200/80 bg-white p-3.5 text-right font-sans text-xs leading-relaxed text-slate-700 select-all"
          >
            {AI_GUIDE_TEXT}
          </pre>
        )}
      </section>

      {/* Privacy & Expectations Note */}
      <section
        className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-100/70 p-5 sm:p-6"
        aria-labelledby="guide-section-privacy"
      >
        <h3 id="guide-section-privacy" className="text-sm font-extrabold text-slate-900">
          פרטיות ותיאום ציפיות
        </h3>
        <p className="text-xs leading-relaxed text-slate-700 sm:text-sm">
          <strong className="font-bold text-slate-900">המידע נשמר מקומית בלבד:</strong> האפליקציה
          חינמית, פועלת 100% בדפדפן בלי הרשמה ובלי שרת חיצוני — כל רשימות התלמידים, הבחנים והציונים
          נשארים על המכשיר שלכם בלבד.
        </p>
        <p className="text-xs leading-relaxed text-slate-600 sm:text-sm">
          האתר אינו כותב שאלות ואינו מכיל מאגר מבחנים — את הבוחן עצמו ניתן להכין בכל כלי שנוח לכם
          (Word, PDF או כלי AI), וכאן מפיקים דפי תשובות חכמים, סורקים ומנתחים את תוצאות הכיתה.
        </p>
      </section>

      {/* Bottom Return Button */}
      <div className="flex justify-start pb-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-extrabold text-white shadow-2xs transition hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <span>← חזרה לאפליקציה</span>
        </button>
      </div>
    </article>
  );
}
