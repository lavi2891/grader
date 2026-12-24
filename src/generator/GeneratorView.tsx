import { useCallback, useEffect, useMemo, useState } from 'react';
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
import { buildQrSvgData, type QrSvgData } from './qrSvg';
import { RosterManager, type RosterSelection } from './RosterManager';

type PrintMode = 'single' | 'named_class';

interface NamedBatchSheet {
  key: string;
  studentName: string;
  qrText: string;
  compactedUrl?: string;
}

const VERSION_PRESETS = ['טור א', 'טור ב', 'גרסה 1', 'מועד ב׳'] as const;

const SAMPLE_20_KEY =
  '1א, 2ב, 3ג, 4ד, 5א, 6ג, 7ב, 8ד, 9א, 10ב, 11ג, 12ד, 13ב, 14א, 15ג, 16ד, 17א, 18ב, 19ג, 20ד';

const SAMPLE_30_KEY = Array.from(
  { length: 30 },
  (_, i) => `${i + 1}${HEBREW_OPTIONS[(i * 3 + 1) % 4]!}`
).join(', ');

export function GeneratorView() {
  const [printMode, setPrintMode] = useState<PrintMode>('single');
  const [title, setTitle] = useState('מבחן במתמטיקה — כיתה ח׳');
  const [version, setVersion] = useState('טור א');
  const [quizUrl, setQuizUrl] = useState('');
  const [answerKeyInput, setAnswerKeyInput] = useState(SAMPLE_20_KEY);

  // Single-sheet QR state
  const [encodedQr, setEncodedQr] = useState<EncodedQrResult | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);

  // Named class batch state
  const [rosterSelection, setRosterSelection] = useState<RosterSelection>({ students: [] });
  const [batchSheets, setBatchSheets] = useState<NamedBatchSheet[]>([]);
  const [isEncodingBatch, setIsEncodingBatch] = useState(false);
  const [previewStudentIndex, setPreviewStudentIndex] = useState(0);

  const handleRosterChange = useCallback((selection: RosterSelection) => {
    setRosterSelection(selection);
  }, []);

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

  // Keep previewStudentIndex in bounds whenever student list shrinks
  useEffect(() => {
    if (rosterSelection.students.length === 0) {
      setPreviewStudentIndex(0);
    } else if (previewStudentIndex >= rosterSelection.students.length) {
      setPreviewStudentIndex(rosterSelection.students.length - 1);
    }
  }, [rosterSelection.students.length, previewStudentIndex]);

  // Encode single-sheet QR (instant, no debounce)
  useEffect(() => {
    if (printMode !== 'single') return;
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
  }, [printMode, isFormValid, parsedKey, title, version, quizUrl]);

  // Encode per-student QR codes in named batch mode (lightly debounced for smooth typing)
  useEffect(() => {
    if (printMode !== 'named_class') return;
    let cancelled = false;

    if (!isFormValid || !parsedKey.ok || rosterSelection.students.length === 0) {
      setBatchSheets([]);
      setIsEncodingBatch(false);
      setQrError(null);
      return;
    }

    setIsEncodingBatch(true);
    const timer = setTimeout(() => {
      const compactKey = parsedKey.compactKey;
      const trimmedTitle = title.trim();
      const trimmedVersion = version.trim();
      const trimmedUrl = quizUrl.trim() || undefined;

      Promise.all(
        rosterSelection.students.map(async (studentName, idx): Promise<NamedBatchSheet> => {
          const encoded = await encodeQrPayload({
            t: trimmedTitle,
            v: trimmedVersion,
            k: compactKey,
            u: trimmedUrl,
            s: studentName,
          });
          return {
            key: `${idx}-${studentName}`,
            studentName,
            qrText: encoded.qrText,
            compactedUrl: encoded.compactedUrl,
          };
        })
      )
        .then((sheets) => {
          if (!cancelled) {
            setBatchSheets(sheets);
            setIsEncodingBatch(false);
            setQrError(null);
          }
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setBatchSheets([]);
            setIsEncodingBatch(false);
            setQrError(err instanceof Error ? err.message : 'שגיאה בקידוד קודי ה-QR לכיתה');
          }
        });
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [printMode, isFormValid, parsedKey, title, version, quizUrl, rosterSelection.students]);

  // Compute QR density diagnostics (in named batch mode, inspect the longest student name / worst case)
  const qrMetrics: QrSvgData | null = useMemo(() => {
    if (printMode === 'single') {
      if (!encodedQr) return null;
      try {
        return buildQrSvgData(encodedQr.qrText);
      } catch {
        return null;
      }
    }

    if (batchSheets.length === 0) return null;
    let densestSheet = batchSheets[0]!;
    for (const s of batchSheets) {
      if (s.qrText.length > densestSheet.qrText.length) {
        densestSheet = s;
      }
    }
    try {
      return buildQrSvgData(densestSheet.qrText);
    } catch {
      return null;
    }
  }, [printMode, encodedQr, batchSheets]);

  const questionCount = parsedKey.ok ? parsedKey.answers.length : 10;

  const activePreviewSheet =
    printMode === 'named_class' ? (batchSheets[previewStudentIndex] ?? null) : null;
  const activePreviewStudentName =
    printMode === 'named_class'
      ? (rosterSelection.students[previewStudentIndex] ?? '')
      : undefined;

  const canPrint =
    printMode === 'single'
      ? isFormValid && Boolean(encodedQr)
      : isFormValid &&
        rosterSelection.students.length > 0 &&
        !isEncodingBatch &&
        batchSheets.length === rosterSelection.students.length;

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
    const baseName =
      printMode === 'named_class' && activePreviewStudentName
        ? `${title.trim() || 'answer-sheet'}_${activePreviewStudentName}`
        : title.trim() || 'answer-sheet';
    const safeName = baseName.replace(/[^\u0590-\u05FFa-zA-Z0-9_-]+/g, '_');
    a.href = url;
    a.download = `${safeName}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const sampleCompactedUrl =
    printMode === 'single' ? encodedQr?.compactedUrl : batchSheets[0]?.compactedUrl;
  const isUrlCompacted =
    Boolean(sampleCompactedUrl) &&
    sampleCompactedUrl !== quizUrl.trim() &&
    /^(gd|gdf|gdoc|gslides|gsheets):/.test(sampleCompactedUrl!);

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

            {/* Mode Toggle: Single Sheet vs Named Class Printing */}
            <div
              role="radiogroup"
              aria-label="מצב הדפסה"
              className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1"
            >
              <button
                type="button"
                role="radio"
                aria-checked={printMode === 'single'}
                onClick={() => setPrintMode('single')}
                className={`rounded-lg px-3 py-2 text-xs font-bold transition sm:text-sm ${
                  printMode === 'single'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                דף בודד (כללי)
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={printMode === 'named_class'}
                onClick={() => setPrintMode('named_class')}
                className={`rounded-lg px-3 py-2 text-xs font-bold transition sm:text-sm ${
                  printMode === 'named_class'
                    ? 'bg-white text-blue-800 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                הדפסה שמית לכיתה
              </button>
            </div>

            {/* Named Class Roster Manager (shown only in named batch mode) */}
            {printMode === 'named_class' && <RosterManager onChange={handleRosterChange} />}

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
                  קישור Google כווץ אוטומטית ({sampleCompactedUrl?.split(':')[0]}:) לשמירה על קוד QR נוח לסריקה.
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
                    צפיפות QR{printMode === 'named_class' ? ' (מקסימלית בכיתה)' : ''}: גרסה{' '}
                    {qrMetrics.version} ({qrMetrics.matrixModules}×{qrMetrics.matrixModules} יחידות)
                  </span>
                  <span>
                    {qrMetrics.moduleSizeMm.toFixed(2)} מ״מ ליחידה • תיקון שגיאות M
                  </span>
                </div>
                {qrMetrics.version > 10 && (
                  <p className="mt-1 font-medium">
                    הקישור או שם התלמיד ארוכים במיוחד ומעלים את צפיפות ה-QR. מומלץ לקצר את הקישור כדי לשפר את קלות הסריקה בטלפון.
                  </p>
                )}
              </div>
            )}

            {/* Action buttons */}
            <div className="flex flex-wrap gap-3 pt-1">
              <button
                type="button"
                onClick={handlePrint}
                disabled={!canPrint}
                className="flex-1 rounded-xl bg-blue-700 px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300"
              >
                {printMode === 'single'
                  ? 'הדפסת דף תשובות (A4)'
                  : isEncodingBatch
                    ? `מכין ${rosterSelection.students.length} דפים שמיים...`
                    : rosterSelection.students.length > 0
                      ? `הדפסת ${rosterSelection.students.length} דפים שמיים (A4)`
                      : 'הזן שמות תלמידים להדפסה'}
              </button>
              <button
                type="button"
                onClick={handleDownloadSvg}
                disabled={!canPrint}
                className="rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {printMode === 'named_class' ? 'הורדת SVG נוכחי' : 'הורדת SVG'}
              </button>
            </div>
          </section>

          {/* Live A4 Sheet Preview (Left column in RTL) */}
          <section className="lg:col-span-7">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-700">
                תצוגה מקדימה להדפסה (A4 — 210×297 מ״מ)
              </h2>
              <span className="text-xs text-slate-500">
                עיגולים ריקים לבנים לחלוטין • אותיות בכותרת העמודה בלבד
              </span>
            </div>

            {/* Student preview pager in named class mode */}
            {printMode === 'named_class' && rosterSelection.students.length > 0 && (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs">
                <div className="flex items-center gap-2 font-bold text-blue-950">
                  <span>
                    דף {previewStudentIndex + 1} מתוך {rosterSelection.students.length}:
                  </span>
                  <span className="rounded-md bg-white px-2 py-0.5 text-blue-800 shadow-2xs">
                    {activePreviewStudentName}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPreviewStudentIndex((i) => Math.max(0, i - 1))}
                    disabled={previewStudentIndex === 0}
                    className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 font-bold text-blue-800 hover:bg-blue-100 disabled:opacity-40"
                  >
                    הקודם
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewStudentIndex((i) =>
                        Math.min(rosterSelection.students.length - 1, i + 1)
                      )
                    }
                    disabled={previewStudentIndex >= rosterSelection.students.length - 1}
                    className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 font-bold text-blue-800 hover:bg-blue-100 disabled:opacity-40"
                  >
                    הבא
                  </button>
                </div>
              </div>
            )}

            <div className="mx-auto max-w-[660px] overflow-hidden rounded-xl border border-slate-300 bg-white shadow-lg">
              <PrintableSheet
                svgId="printable-sheet-svg"
                title={title}
                version={version}
                questionCount={questionCount}
                qrText={
                  printMode === 'single'
                    ? (encodedQr?.qrText ?? '')
                    : (activePreviewSheet?.qrText ?? '')
                }
                studentName={printMode === 'named_class' ? activePreviewStudentName : undefined}
                classNameLabel={
                  printMode === 'named_class' ? rosterSelection.savedClassName : undefined
                }
                className="block h-auto w-full"
              />
            </div>
          </section>
        </div>
      </div>

      {/* Exact A4 sheet(s) shown exclusively during window.print() — 1 page per student, zero trailing blank page */}
      <div className="print-deck hidden">
        {printMode === 'single' ? (
          <div className="print-only-sheet">
            <PrintableSheet
              title={title}
              version={version}
              questionCount={questionCount}
              qrText={encodedQr?.qrText ?? ''}
              className="block h-auto w-full"
            />
          </div>
        ) : (
          batchSheets.map((sheet) => (
            <div key={sheet.key} className="print-only-sheet">
              <PrintableSheet
                title={title}
                version={version}
                questionCount={questionCount}
                qrText={sheet.qrText}
                studentName={sheet.studentName}
                classNameLabel={rosterSelection.savedClassName}
                className="block h-auto w-full"
              />
            </div>
          ))
        )}
      </div>
    </>
  );
}
