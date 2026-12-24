import { useEffect, useMemo, useState } from 'react';
import {
  formatAnswerKey,
  parseHebrewAnswerKey,
} from '../shared/answerKey';
import {
  encodeQrPayload,
  sanitizeExternalUrl,
  type EncodedQrResult,
} from '../shared/qrCodec';
import { SHEET_LAYOUT } from '../shared/sheetLayout';
import { HEBREW_OPTIONS, type OptionIndex } from '../shared/types';
import { PrintableSheet } from './PrintableSheet';
import { buildQrSvgData } from './qrSvg';

const VERSION_PRESETS = ['טור א', 'טור ב', 'גרסה 1', 'מועד ב׳'] as const;

const SAMPLE_20_KEY =
  '1א, 2ב, 3ג, 4ד, 5א, 6ג, 7ב, 8ד, 9א, 10ב, 11ג, 12ד, 13ב, 14א, 15ג, 16ד, 17א, 18ב, 19ג, 20ד';

const SAMPLE_30_KEY = Array.from(
  { length: 30 },
  (_, i) => `${i + 1}${HEBREW_OPTIONS[(i * 3 + 1) % 4]!}`
).join(', ');

export function GeneratorView() {
  const [title, setTitle] = useState('מבחן במתמטיקה — כיתה ח׳');
  const [version, setVersion] = useState('טור א');
  const [quizUrl, setQuizUrl] = useState('');
  const [answerKeyInput, setAnswerKeyInput] = useState(SAMPLE_20_KEY);

  const [encodedQr, setEncodedQr] = useState<EncodedQrResult | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);

  const parsedKey = useMemo(() => parseHebrewAnswerKey(answerKeyInput), [answerKeyInput]);

  const urlValidationError = useMemo(() => {
    const trimmed = quizUrl.trim();
    if (!trimmed) return null;
    return sanitizeExternalUrl(trimmed)
      ? null
      : 'כתובת הקישור אינה תקינה — יש להתחיל ב-https:// או http://';
  }, [quizUrl]);

  const isTitleValid = title.trim().length > 0;
  const isFormValid = isTitleValid && parsedKey.ok && !urlValidationError;

  useEffect(() => {
    let cancelled = false;

    if (!isFormValid || !parsedKey.ok) {
      setEncodedQr(null);
      setQrError(null);
      return;
    }

    encodeQrPayload({
      t: title.trim(),
      v: version.trim(),
      k: parsedKey.compactKey,
      u: quizUrl.trim() || undefined,
    })
      .then((result) => {
        if (!cancelled) {
          setEncodedQr(result);
          setQrError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setEncodedQr(null);
          setQrError(err instanceof Error ? err.message : 'שגיאה בקידוד ה-QR');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isFormValid, parsedKey, title, version, quizUrl]);

  const qrMetrics = useMemo(() => {
    if (!encodedQr) return null;
    try {
      return buildQrSvgData(encodedQr.qrText);
    } catch {
      return null;
    }
  }, [encodedQr]);

  const questionCount = parsedKey.ok ? parsedKey.answers.length : 10;

  function handleOptionClick(qIndex: number, optIdx: OptionIndex) {
    if (!parsedKey.ok) return;
    const next = [...parsedKey.answers];
    next[qIndex] = optIdx;
    setAnswerKeyInput(formatAnswerKey(next));
  }

  function handleQuestionCountChange(newCount: number) {
    const clamped = Math.max(1, Math.min(SHEET_LAYOUT.maxQuestions, newCount));
    const current = parsedKey.ok ? parsedKey.answers : [];
    const next: OptionIndex[] = Array.from(
      { length: clamped },
      (_, idx) => current[idx] ?? 0
    );
    setAnswerKeyInput(formatAnswerKey(next));
  }

  function handlePrint() {
    window.print();
  }

  function handleDownloadSvg() {
    const svgEl = document.getElementById('printable-sheet-svg');
    if (!svgEl) return;
    const serializer = new XMLSerializer();
    const rawSvg = '<?xml version="1.0" encoding="UTF-8"?>\n' + serializer.serializeToString(svgEl);
    const blob = new Blob([rawSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = (title.trim() || 'answer-sheet').replace(/[^\u0590-\u05FFa-zA-Z0-9_-]+/g, '_');
    a.href = url;
    a.download = `${safeName}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const isUrlCompacted =
    Boolean(encodedQr?.compactedUrl) &&
    encodedQr!.compactedUrl !== quizUrl.trim() &&
    /^(gd|gdf|gdoc|gslides|gsheets):/.test(encodedQr!.compactedUrl!);

  return (
    <>
      <div className="no-print mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-start">
          {/* Teacher Configuration Form (Right column in RTL) */}
          <section className="space-y-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 lg:col-span-5">
            <div>
              <h2 className="text-lg font-bold text-slate-900">הגדרת דף תשובות (A4)</h2>
              <p className="mt-1 text-sm text-slate-500">
                כל נתוני המבחן ומפתח התשובות מוצפנים בתוך קוד ה-QR שעל הדף — ללא שמירה בשרת.
              </p>
            </div>

            {/* Quiz Title */}
            <div>
              <label htmlFor="quiz-title" className="block text-sm font-semibold text-slate-800">
                שם המבחן <span className="text-red-500">*</span>
              </label>
              <input
                id="quiz-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder='לדוגמה: מבחן במתמטיקה — כיתה ח׳'
                maxLength={80}
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 shadow-xs transition focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
              />
              {!isTitleValid && (
                <p className="mt-1 text-xs font-medium text-red-600">יש להזין שם למבחן.</p>
              )}
            </div>

            {/* Version / Column */}
            <div>
              <label htmlFor="quiz-version" className="block text-sm font-semibold text-slate-800">
                טור / גרסה
              </label>
              <input
                id="quiz-version"
                type="text"
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                placeholder="לדוגמה: טור א"
                maxLength={30}
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 shadow-xs transition focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {VERSION_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setVersion(preset)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                      version === preset
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            {/* Optional Quiz Document URL */}
            <div>
              <label htmlFor="quiz-url" className="block text-sm font-semibold text-slate-800">
                קישור למסמך המבחן <span className="font-normal text-slate-400">(אופציונלי)</span>
              </label>
              <input
                id="quiz-url"
                type="url"
                dir="ltr"
                value={quizUrl}
                onChange={(e) => setQuizUrl(e.target.value)}
                placeholder="https://drive.google.com/file/d/.../view"
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-left text-sm text-slate-900 shadow-xs transition focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
              />
              {urlValidationError ? (
                <p className="mt-1 text-xs font-medium text-red-600">{urlValidationError}</p>
              ) : isUrlCompacted ? (
                <p className="mt-1 text-xs font-medium text-emerald-700">
                  קישור Google כווץ אוטומטית ({encodedQr?.compactedUrl?.split(':')[0]}:) לשמירה על קוד QR נוח לסריקה.
                </p>
              ) : (
                <p className="mt-1 text-xs text-slate-500">
                  קישור ל-Google Drive, Docs, Slides או PDF — יופיע ככפתור פתיחה במסך התוצאות לאחר הסריקה.
                </p>
              )}
            </div>

            {/* Answer Key Input */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="answer-key" className="block text-sm font-semibold text-slate-800">
                  מפתח תשובות <span className="text-red-500">*</span>
                  {parsedKey.ok && (
                    <span className="mr-2 inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-700">
                      <span dir="ltr">
                        {parsedKey.answers.length} / {SHEET_LAYOUT.maxQuestions}
                      </span>
                      <span>שאלות</span>
                    </span>
                  )}
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAnswerKeyInput(SAMPLE_20_KEY)}
                    className="rounded-lg bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200"
                  >
                    דוגמה (20)
                  </button>
                  <button
                    type="button"
                    onClick={() => setAnswerKeyInput(SAMPLE_30_KEY)}
                    className="rounded-lg bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200"
                  >
                    דוגמה (30)
                  </button>
                </div>
              </div>

              <textarea
                id="answer-key"
                rows={3}
                value={answerKeyInput}
                onChange={(e) => setAnswerKeyInput(e.target.value)}
                placeholder="לדוגמה: 1א, 2ב, 3ג, 4ד (או שורה לכל שאלה)"
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 shadow-xs transition focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
              />

              {!parsedKey.ok ? (
                <p className="mt-1.5 rounded-lg bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                  {parsedKey.errorHe}
                </p>
              ) : (
                <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700">עריכה מהירה לפי שאלה</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleQuestionCountChange(parsedKey.answers.length - 1)}
                        disabled={parsedKey.answers.length <= 1}
                        className="h-6 w-6 rounded-md border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                        title="הסר שאלה אחרונה"
                      >
                        −
                      </button>
                      <span className="min-w-[2.5rem] text-center text-xs font-semibold text-slate-700">
                        {parsedKey.answers.length}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleQuestionCountChange(parsedKey.answers.length + 1)}
                        disabled={parsedKey.answers.length >= SHEET_LAYOUT.maxQuestions}
                        className="h-6 w-6 rounded-md border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                        title="הוסף שאלה"
                      >
                        +
                      </button>
                    </div>
                  </div>
                  <div className="grid max-h-48 grid-cols-1 gap-1.5 overflow-y-auto pl-1 sm:grid-cols-2">
                    {parsedKey.answers.map((ans, qIdx) => (
                      <div
                        key={qIdx}
                        className="flex items-center justify-between gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1"
                      >
                        <span className="w-5 text-xs font-bold text-slate-500">{qIdx + 1}.</span>
                        <div className="flex gap-0.5">
                          {([0, 1, 2, 3] as OptionIndex[]).map((optIdx) => (
                            <button
                              key={optIdx}
                              type="button"
                              onClick={() => handleOptionClick(qIdx, optIdx)}
                              className={`h-6 w-6 rounded text-xs font-bold transition ${
                                ans === optIdx
                                  ? 'bg-blue-700 text-white'
                                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                              }`}
                            >
                              {HEBREW_OPTIONS[optIdx]}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {qrError && (
              <p className="rounded-xl bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                {qrError}
              </p>
            )}

            {/* QR density diagnostics & warning */}
            {qrMetrics && (
              <div
                className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                  qrMetrics.version > 10
                    ? 'border-amber-300 bg-amber-50 text-amber-900'
                    : 'border-slate-200 bg-slate-50 text-slate-600'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">
                    צפיפות QR: גרסה {qrMetrics.version} ({qrMetrics.matrixModules}×{qrMetrics.matrixModules} יחידות)
                  </span>
                  <span>
                    {qrMetrics.moduleSizeMm.toFixed(2)} מ״מ ליחידה • תיקון שגיאות M
                  </span>
                </div>
                {qrMetrics.version > 10 && (
                  <p className="mt-1 font-medium">
                    הקישור ארוך במיוחד ומעלה את צפיפות ה-QR. מומלץ לקצר את הקישור כדי לשפר את קלות הסריקה בטלפון.
                  </p>
                )}
              </div>
            )}

            {/* Action buttons */}
            <div className="flex flex-wrap gap-3 pt-1">
              <button
                type="button"
                onClick={handlePrint}
                disabled={!isFormValid || !encodedQr}
                className="flex-1 rounded-xl bg-blue-700 px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300"
              >
                הדפסת דף תשובות (A4)
              </button>
              <button
                type="button"
                onClick={handleDownloadSvg}
                disabled={!isFormValid || !encodedQr}
                className="rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                הורדת SVG
              </button>
            </div>
          </section>

          {/* Live A4 Sheet Preview (Left column in RTL) */}
          <section className="lg:col-span-7">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-700">תצוגה מקדימה להדפסה (A4 — 210×297 מ״מ)</h2>
              <span className="text-xs text-slate-500">
                עיגולים ריקים לבנים לחלוטין • אותיות בכותרת העמודה בלבד
              </span>
            </div>

            <div className="mx-auto max-w-[660px] overflow-hidden rounded-xl border border-slate-300 bg-white shadow-lg">
              <PrintableSheet
                svgId="printable-sheet-svg"
                title={title}
                version={version}
                questionCount={questionCount}
                qrText={encodedQr?.qrText ?? ''}
                className="block h-auto w-full"
              />
            </div>
          </section>
        </div>
      </div>

      {/* Exact full-page A4 sheet shown exclusively during window.print() */}
      <div className="print-only-sheet hidden">
        <PrintableSheet
          title={title}
          version={version}
          questionCount={questionCount}
          qrText={encodedQr?.qrText ?? ''}
          className="block h-[297mm] w-[210mm]"
        />
      </div>
    </>
  );
}
