import { useEffect, useMemo, useRef, useState } from 'react';
import {
  applyManualOverrides,
  regradeScanForVersion,
  type ManualOverrides,
} from '../omr/pipeline';
import { optionIndexToHebrew } from '../shared/answerKey';
import {
  MAX_STUDENT_NAME_LENGTH,
  getPayloadUrlForVersion,
  getPayloadVersionCount,
  getVersionLabel,
  isMultiVersionPayload,
  sanitizeExternalUrl,
  sanitizeQrStudentId,
} from '../shared/qrCodec';
import {
  SHEET_LAYOUT,
  getQuestionRowGeometry,
} from '../shared/sheetLayout';
import {
  countVersionAdjustments,
  formatPoints,
  hasCustomScoringConfig,
} from '../shared/scoring';
import {
  HEBREW_OPTIONS,
  type OptionIndex,
  type QuestionResult,
  type QuizLocalMetadata,
  type ScanResult,
  type SessionQuestionAdjustments,
  type StoredScanRecord,
} from '../shared/types';
import { getGraderStore } from '../storage/db';
import { computeQuizSignature } from '../storage/signature';
import { OverlayCanvas } from './OverlayCanvas';

export interface ResultsViewProps {
  scan: ScanResult;
  /** Number of already-saved scans in this quiz session (for default "תלמיד #N" numbering) */
  existingSessionScanCount: number;
  /** Existing retroactive question adjustments saved on this session (if any) */
  existingSessionAdjustments?: SessionQuestionAdjustments;
  /** Called after saving final (post-override) results and returning to scanner for next sheet */
  onSavedAndScanNext: (sessionSignature: string, record: StoredScanRecord) => void;
  /** Called after saving final results when teacher wants to open Class Results immediately */
  onSavedAndViewResults?: (sessionSignature: string, record: StoredScanRecord) => void;
  /** Stateless discard: scan another sheet without persisting to local IndexedDB */
  onDiscardAndScanAnother: () => void;
  /** Optional custom label for the primary save-and-continue button (e.g. in batch exception review) */
  saveNextLabel?: string;
  /** Optional custom label for the discard/skip button */
  discardLabel?: string;
  /** When true (batch exception review), include zoomed row crops for blank questions alongside flagged ones */
  showBlankRowCrops?: boolean;
}

interface DuplicatePromptState {
  existing: StoredScanRecord;
  resolvedName: string;
  pendingAction: 'scan_next' | 'view_results';
}

interface RowCropPreviewProps {
  warpedImageData: ImageData;
  questionIndex: number;
}

/**
 * Renders a crisp zoomed-in crop of a single question row directly from the warped sheet
 * so the teacher can visually inspect uncertain/double-marked bubbles up close.
 */
function RowCropPreview({ warpedImageData, questionIndex }: RowCropPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const row = getQuestionRowGeometry(questionIndex);
    const col = SHEET_LAYOUT.columns[row.columnIndex];
    const px = SHEET_LAYOUT.warpPxPerMm;

    const sx = Math.max(0, Math.floor((col.colLeftFrameMm - 1) * px));
    const sy = Math.max(0, Math.floor((row.yFrameMm - 6.5) * px));
    const sw = Math.min(
      warpedImageData.width - sx,
      Math.ceil((col.colRightFrameMm - col.colLeftFrameMm + 2) * px)
    );
    const sh = Math.min(warpedImageData.height - sy, Math.ceil(13 * px));

    canvas.width = sw;
    canvas.height = sh;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const crop = ctx.createImageData(sw, sh);
    for (let y = 0; y < sh; y++) {
      const srcOff = ((sy + y) * warpedImageData.width + sx) * 4;
      const dstOff = y * sw * 4;
      crop.data.set(warpedImageData.data.subarray(srcOff, srcOff + sw * 4), dstOff);
    }
    ctx.putImageData(crop, 0, 0);
  }, [warpedImageData, questionIndex]);

  return (
    <canvas
      ref={canvasRef}
      className="h-auto w-full max-w-[300px] rounded-lg border border-amber-300 bg-white"
      aria-label={`תקריב שורת שאלה ${questionIndex + 1}`}
    />
  );
}

/**
 * Renders a zoomed-in crop of the "סמן טור:" version bubble row from the warped sheet
 * so the teacher can immediately inspect blank/double-marked/ambiguous version marks.
 */
function VersionRowCropPreview({ warpedImageData }: { warpedImageData: ImageData }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const vr = SHEET_LAYOUT.versionRow;
    const px = SHEET_LAYOUT.warpPxPerMm;
    const sx = Math.max(0, Math.floor((vr.optionXFrameMm[3] - 6) * px));
    const sy = Math.max(0, Math.floor((vr.yFrameMm - 6) * px));
    const sw = Math.min(
      warpedImageData.width - sx,
      Math.ceil((vr.promptXFrameMm - vr.optionXFrameMm[3] + 9) * px)
    );
    const sh = Math.min(warpedImageData.height - sy, Math.ceil(12 * px));

    canvas.width = sw;
    canvas.height = sh;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const crop = ctx.createImageData(sw, sh);
    for (let y = 0; y < sh; y++) {
      const srcOff = ((sy + y) * warpedImageData.width + sx) * 4;
      const dstOff = y * sw * 4;
      crop.data.set(warpedImageData.data.subarray(srcOff, srcOff + sw * 4), dstOff);
    }
    ctx.putImageData(crop, 0, 0);
  }, [warpedImageData]);

  return (
    <canvas
      ref={canvasRef}
      className="h-auto w-full max-w-[360px] rounded-lg border border-amber-300 bg-white"
      aria-label="תקריב שורת בחירת הטור"
    />
  );
}

const OPTION_INDICES: readonly OptionIndex[] = [0, 1, 2, 3];

function formatTimeHe(epochMs: number): string {
  try {
    return new Date(epochMs).toLocaleTimeString('he-IL', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function ResultsView({
  scan,
  existingSessionScanCount,
  existingSessionAdjustments,
  onSavedAndScanNext,
  onSavedAndViewResults,
  onDiscardAndScanAnother,
  saveNextLabel,
  discardLabel,
  showBlankRowCrops = false,
}: ResultsViewProps) {
  const isMultiVersion = isMultiVersionPayload(scan.payload);
  const versionCount = getPayloadVersionCount(scan.payload);
  const activeVersionIndices = useMemo(
    () => OPTION_INDICES.slice(0, versionCount),
    [versionCount]
  );

  const [selectedVersionIndex, setSelectedVersionIndex] = useState<OptionIndex | null>(
    () => (isMultiVersion ? (scan.versionDetection?.detectedVersionIndex ?? null) : null)
  );
  const [isVersionManuallyChosen, setIsVersionManuallyChosen] = useState(false);

  const [overrides, setOverrides] = useState<ManualOverrides>({});
  const [showOverlay, setShowOverlay] = useState(true);
  const [highlightedQ, setHighlightedQ] = useState<number | null>(null);
  const [isScoreSummaryOffscreen, setIsScoreSummaryOffscreen] = useState(false);
  const scoreSummaryRef = useRef<HTMLDivElement | null>(null);

  const [studentNameInput, setStudentNameInput] = useState(scan.payload.s ?? '');
  const [localQuizMeta, setLocalQuizMeta] = useState<QuizLocalMetadata | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [duplicatePrompt, setDuplicatePrompt] = useState<DuplicatePromptState | null>(null);

  // Reset per-scan state whenever a brand-new scan arrives
  useEffect(() => {
    const multi = isMultiVersionPayload(scan.payload);
    setSelectedVersionIndex(multi ? (scan.versionDetection?.detectedVersionIndex ?? null) : null);
    setIsVersionManuallyChosen(false);
    setOverrides({});
    setHighlightedQ(null);
    setIsScoreSummaryOffscreen(false);
    setStudentNameInput(scan.payload.s ?? '');
    setSaveError(null);
    setDuplicatePrompt(null);
  }, [scan]);

  // Load local-only quiz document link metadata for this quiz signature (links are never encoded in QR)
  useEffect(() => {
    let cancelled = false;
    const signature = computeQuizSignature(scan.payload);
    getGraderStore()
      .getQuizLocalMetadata(signature)
      .then((meta) => {
        if (!cancelled) {
          setLocalQuizMeta(meta);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLocalQuizMeta(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [scan.payload]);

  // Show compact sticky top score bar once the main score badge scrolls out of view
  useEffect(() => {
    const el = scoreSummaryRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setIsScoreSummaryOffscreen(!entry.isIntersecting);
        }
      },
      {
        rootMargin: '-64px 0px 0px 0px',
        threshold: 0,
      }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [scan]);

  const isAwaitingVersionChoice = isMultiVersion && selectedVersionIndex === null;
  const effectiveVersionKey: OptionIndex =
    isMultiVersion && selectedVersionIndex !== null ? selectedVersionIndex : 0;
  const activeVersionAdjustments = existingSessionAdjustments?.[effectiveVersionKey];
  const activeAdjustmentsCount = countVersionAdjustments(
    existingSessionAdjustments,
    effectiveVersionKey
  );

  const graded = useMemo(() => {
    if (isMultiVersion && selectedVersionIndex !== null) {
      return regradeScanForVersion(
        scan,
        selectedVersionIndex,
        overrides,
        activeVersionAdjustments
      );
    }
    return applyManualOverrides(scan.questions, overrides, {
      baseWeights: scan.payload.w,
      baseBonusIndices: scan.payload.b,
      versionAdjustments: activeVersionAdjustments,
    });
  }, [scan, isMultiVersion, selectedVersionIndex, overrides, activeVersionAdjustments]);

  const hasCustomPoints = useMemo(
    () =>
      hasCustomScoringConfig({
        weights: scan.payload.w,
        bonusQuestions: scan.payload.b,
        adjustments: existingSessionAdjustments,
      }),
    [scan.payload.w, scan.payload.b, existingSessionAdjustments]
  );

  const safeQuizUrl = useMemo(() => {
    const localRaw = isMultiVersion
      ? selectedVersionIndex !== null
        ? localQuizMeta?.quizUrls?.[selectedVersionIndex]?.trim()
        : undefined
      : localQuizMeta?.quizUrl?.trim();
    const raw = localRaw || getPayloadUrlForVersion(scan.payload, selectedVersionIndex);
    return raw ? sanitizeExternalUrl(raw) : null;
  }, [isMultiVersion, localQuizMeta, scan.payload, selectedVersionIndex]);

  const flaggedQuestions = useMemo(
    () => graded.questions.filter((q) => q.needsReview),
    [graded.questions]
  );

  const reviewCropQuestions = useMemo(
    () =>
      showBlankRowCrops
        ? graded.questions.filter((q) => q.needsReview || q.status === 'blank')
        : flaggedQuestions,
    [showBlankRowCrops, graded.questions, flaggedQuestions]
  );

  const wrongCount = useMemo(
    () => graded.questions.filter((q) => q.status === 'wrong').length,
    [graded.questions]
  );

  const blankCount = useMemo(
    () => graded.questions.filter((q) => q.status === 'blank').length,
    [graded.questions]
  );

  const droppedCount = useMemo(
    () => graded.questions.filter((q) => q.status === 'dropped').length,
    [graded.questions]
  );

  const overrideCount = Object.keys(overrides).length;
  const defaultStudentName = `תלמיד #${existingSessionScanCount + 1}`;
  const hasQrStudentName = Boolean(scan.payload.s && scan.payload.s.trim().length > 0);
  const qrStudentId = sanitizeQrStudentId(scan.payload.id);
  const activeVersionLabel =
    isMultiVersion && selectedVersionIndex !== null
      ? getVersionLabel(selectedVersionIndex)
      : scan.payload.v;

  function handleSelectVersion(versionIdx: OptionIndex) {
    setSelectedVersionIndex(versionIdx);
    setIsVersionManuallyChosen(true);
    setSaveError(null);
  }

  function setQuestionOverride(questionIndex: number, value: OptionIndex | null) {
    setOverrides((prev) => ({
      ...prev,
      [questionIndex]: value,
    }));
    setHighlightedQ(questionIndex);
  }

  function clearQuestionOverride(questionIndex: number) {
    setOverrides((prev) => {
      const next = { ...prev };
      delete next[questionIndex];
      return next;
    });
    setHighlightedQ(questionIndex);
  }

  async function commitSave(
    resolvedName: string,
    action: 'scan_next' | 'view_results',
    replaceRecordId?: string
  ) {
    if (isAwaitingVersionChoice) {
      setSaveError('יש לבחור את הטור של התלמיד/ה לפני השמירה.');
      return;
    }
    setIsSaving(true);
    setSaveError(null);
    try {
      const { session, record } = await getGraderStore().saveScan({
        payload: scan.payload,
        studentName: resolvedName,
        studentId: qrStudentId,
        fromQrStudent: hasQrStudentName && resolvedName === scan.payload.s?.trim(),
        detectedVersionIndex:
          isMultiVersion && selectedVersionIndex !== null ? selectedVersionIndex : undefined,
        versionLabel:
          isMultiVersion && selectedVersionIndex !== null
            ? getVersionLabel(selectedVersionIndex)
            : undefined,
        answers: graded.questions.map((q) => q.detectedOption),
        statuses: graded.questions.map((q) => q.status),
        correctCount: graded.correctCount,
        totalCount: graded.totalCount,
        scorePercent: graded.scorePercent,
        earnedPoints: graded.earnedPoints,
        baseMaxPoints: graded.baseMaxPoints,
        bonusMaxPoints: graded.bonusMaxPoints,
        flaggedCount: graded.flaggedCount,
        overrideCount,
        replaceRecordId,
      });

      setDuplicatePrompt(null);
      if (action === 'view_results' && onSavedAndViewResults) {
        onSavedAndViewResults(session.signature, record);
      } else {
        onSavedAndScanNext(session.signature, record);
      }
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : 'שגיאה בשמירת תוצאת הסריקה.');
    } finally {
      setIsSaving(false);
    }
  }

  async function handleSaveAction(action: 'scan_next' | 'view_results') {
    if (isSaving || isAwaitingVersionChoice) return;
    setSaveError(null);

    const resolvedName = studentNameInput.trim().replace(/\s+/g, ' ') || defaultStudentName;
    const sessionSignature = computeQuizSignature(scan.payload);

    try {
      const duplicates = await getGraderStore().findDuplicateScans(
        sessionSignature,
        resolvedName,
        qrStudentId
      );
      if (duplicates.length > 0) {
        setDuplicatePrompt({
          existing: duplicates[0]!,
          resolvedName,
          pendingAction: action,
        });
        return;
      }
    } catch {
      // If duplicate check fails unexpectedly, proceed directly to save
    }

    await commitSave(resolvedName, action);
  }

  const clampedBarPercent = Math.min(100, Math.max(0, graded.scorePercent));

  const scoreTone = isAwaitingVersionChoice
    ? 'text-amber-900 bg-amber-50 border-amber-300'
    : graded.scorePercent >= 80
      ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
      : graded.scorePercent >= 60
        ? 'text-blue-700 bg-blue-50 border-blue-200'
        : 'text-red-700 bg-red-50 border-red-200';

  const barColor = isAwaitingVersionChoice
    ? 'bg-amber-400'
    : graded.scorePercent >= 80
      ? 'bg-emerald-600'
      : graded.scorePercent >= 60
        ? 'bg-blue-600'
        : 'bg-red-600';

  function statusBadge(q: QuestionResult) {
    if (q.status === 'dropped') {
      return (
        <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-bold text-slate-600">
          בוטלה
        </span>
      );
    }
    if (q.adjustmentMode === 'full_credit') {
      return (
        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">
          ניקוד מלא
        </span>
      );
    }
    switch (q.status) {
      case 'correct':
        return (
          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">
            נכון
          </span>
        );
      case 'wrong':
        return (
          <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-bold text-red-800">
            שגוי
          </span>
        );
      case 'uncertain':
        return (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">
            לבדיקה ידנית
          </span>
        );
      case 'blank':
        return (
          <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-bold text-slate-700">
            ריק
          </span>
        );
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      {/* Compact Sticky Top Score Bar (live-synced on manual overrides while scrolling) */}
      {isScoreSummaryOffscreen && !isAwaitingVersionChoice && (
        <div
          role="status"
          aria-live="polite"
          aria-label="ציון מעודכן בזמן אמת"
          className="no-print fixed inset-x-0 top-0 z-30 border-b border-slate-200 bg-white/95 shadow-md backdrop-blur-md"
        >
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2 sm:px-6 lg:px-8">
            <div className="flex min-w-0 items-center gap-2.5">
              <div
                className={`flex shrink-0 items-center gap-2 rounded-xl border px-2.5 py-1 ${scoreTone}`}
              >
                <span className="text-lg font-black leading-none">{graded.scorePercent}</span>
                <span className="h-4 w-px bg-current opacity-25" />
                <span dir="ltr" className="text-xs font-extrabold leading-none">
                  {hasCustomPoints
                    ? `${formatPoints(graded.earnedPoints)} / ${formatPoints(graded.baseMaxPoints)}`
                    : `${graded.correctCount} / ${graded.totalCount}`}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1 text-[11px] font-bold">
                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-800">
                  נכון: {graded.correctCount}
                </span>
                <span className="rounded-full bg-red-50 px-2 py-0.5 text-red-800">
                  שגוי: {wrongCount}
                </span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-700">
                  ריק: {blankCount}
                </span>
                {droppedCount > 0 && (
                  <span className="rounded-full bg-slate-200 px-2 py-0.5 text-slate-700">
                    בוטלו: {droppedCount}
                  </span>
                )}
                {graded.flaggedCount > 0 && (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-900">
                    לבדיקה: {graded.flaggedCount}
                  </span>
                )}
                {overrideCount > 0 && (
                  <span className="hidden rounded-full bg-indigo-50 px-2 py-0.5 text-indigo-800 sm:inline-block">
                    תיקונים: {overrideCount}
                  </span>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
              className="shrink-0 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-100"
            >
              ↑ למעלה
            </button>
          </div>
          <div className="h-1 w-full bg-slate-100">
            <div
              className={`h-full transition-all duration-300 ${barColor}`}
              style={{ width: `${clampedBarPercent}%` }}
            />
          </div>
        </div>
      )}

      {/* Prominent One-Tap Version Selector when multi-version detection needs review */}
      {isAwaitingVersionChoice && (
        <section
          role="alert"
          aria-label="בחירת טור לבדיקה"
          className="space-y-3 rounded-2xl border-2 border-amber-400 bg-amber-50 p-5 shadow-sm"
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1.5">
              <h3 className="text-base font-extrabold text-amber-950">
                לא זוהה טור — בחר טור:
              </h3>
              <p className="text-xs font-medium text-amber-900">
                {scan.versionDetection?.reviewMessageHe ??
                  'בחר את הטור של התלמיד/ה לחישוב מיידי של הציון ועדכון שכבת הבדיקה.'}
              </p>
              <VersionRowCropPreview warpedImageData={scan.warpedImageData} />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeVersionIndices.map((vIdx) => (
                <button
                  key={vIdx}
                  type="button"
                  onClick={() => handleSelectVersion(vIdx)}
                  className="min-w-[74px] rounded-xl border-2 border-amber-400 bg-white px-4 py-3 text-sm font-extrabold text-amber-950 shadow-2xs transition hover:border-blue-600 hover:bg-blue-700 hover:text-white"
                >
                  {getVersionLabel(vIdx)}
                </button>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Top Score & Metadata Summary Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <div
          ref={scoreSummaryRef}
          className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-extrabold text-slate-900">{scan.payload.t}</h2>
              {activeVersionLabel && (
                <span className="rounded-lg bg-slate-900 px-2.5 py-0.5 text-xs font-bold text-white">
                  {activeVersionLabel}
                </span>
              )}
              {isMultiVersion && selectedVersionIndex !== null && (
                <span className="rounded-lg bg-blue-50 px-2 py-0.5 text-[11px] font-bold text-blue-800">
                  {isVersionManuallyChosen ? 'נבחר ידנית' : 'טור זוהה אוטומטית'}
                </span>
              )}
              {scan.rotated180 && (
                <span className="rounded-lg bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">
                  זוהה דף הפוך (180°) ותוקן אוטומטית
                </span>
              )}
              {activeAdjustmentsCount > 0 && !isAwaitingVersionChoice && (
                <span className="rounded-lg bg-indigo-100 px-2 py-0.5 text-xs font-bold text-indigo-800">
                  {activeAdjustmentsCount === 1
                    ? 'חלה התאמת שאלה אחת מהסשן'
                    : `חלות ${activeAdjustmentsCount} התאמות שאלה מהסשן`}
                </span>
              )}
            </div>

            {/* Compact 1-tap version switcher for multi-version quizzes */}
            {isMultiVersion && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-xs font-bold text-slate-600">החלפת טור:</span>
                {activeVersionIndices.map((vIdx) => {
                  const isActive = selectedVersionIndex === vIdx;
                  return (
                    <button
                      key={vIdx}
                      type="button"
                      onClick={() => handleSelectVersion(vIdx)}
                      aria-pressed={isActive}
                      className={`rounded-lg px-2.5 py-1 text-xs font-extrabold transition ${
                        isActive
                          ? 'bg-blue-700 text-white shadow-2xs'
                          : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      {getVersionLabel(vIdx)}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs font-semibold">
              {isAwaitingVersionChoice ? (
                <span className="rounded-full bg-amber-100 px-2.5 py-1 text-amber-900">
                  ממתין לבחירת טור לחישוב הציון
                </span>
              ) : (
                <>
                  <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-emerald-800">
                    נכון: {graded.correctCount}
                  </span>
                  <span className="rounded-full bg-red-50 px-2.5 py-1 text-red-800">
                    שגוי: {wrongCount}
                  </span>
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 text-slate-700">
                    ריק: {blankCount}
                  </span>
                  {droppedCount > 0 && (
                    <span className="rounded-full bg-slate-200 px-2.5 py-1 text-slate-700">
                      בוטלו: {droppedCount}
                    </span>
                  )}
                  {graded.flaggedCount > 0 && (
                    <span className="rounded-full bg-amber-100 px-2.5 py-1 text-amber-900">
                      לבדיקה ידנית: {graded.flaggedCount}
                    </span>
                  )}
                  {overrideCount > 0 && (
                    <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-indigo-800">
                      תיקונים ידניים: {overrideCount}
                    </span>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Numeric Score Badge */}
          <div
            aria-live="polite"
            className={`flex items-center gap-4 rounded-2xl border px-5 py-3 ${scoreTone}`}
          >
            {isAwaitingVersionChoice ? (
              <div className="text-center">
                <div className="text-2xl font-black leading-none">—</div>
                <div className="mt-1 text-[11px] font-bold opacity-85">בחר טור לחישוב</div>
              </div>
            ) : (
              <>
                <div className="text-center">
                  <div className="text-3xl font-black leading-none">{graded.scorePercent}</div>
                  <div className="mt-1 text-[11px] font-bold opacity-80">ציון</div>
                </div>
                <div className="h-10 w-px bg-current opacity-20" />
                {hasCustomPoints ? (
                  <div className="text-center">
                    <div dir="ltr" className="text-xl font-extrabold leading-none">
                      {formatPoints(graded.earnedPoints)} / {formatPoints(graded.baseMaxPoints)}
                    </div>
                    <div className="mt-1 text-[11px] font-bold opacity-80">
                      נקודות
                      {graded.bonusMaxPoints > 0
                        ? ` (+${formatPoints(graded.bonusMaxPoints)} בונוס)`
                        : ''}
                    </div>
                  </div>
                ) : (
                  <div className="text-center">
                    <div dir="ltr" className="text-xl font-extrabold leading-none">
                      {graded.correctCount} / {graded.totalCount}
                    </div>
                    <div className="mt-1 text-[11px] font-bold opacity-80">תשובות נכונות</div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Score progress bar */}
        <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className={`h-full rounded-full transition-all duration-300 ${barColor}`}
            style={{ width: `${isAwaitingVersionChoice ? 0 : clampedBarPercent}%` }}
          />
        </div>

        {/* Student Name Bar (Auto-populated from QR `s` or optional manual entry) */}
        <div className="mt-4 flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5 sm:flex-row sm:items-center">
          <label
            htmlFor="scanned-student-name"
            className="shrink-0 text-sm font-bold text-slate-800"
          >
            שם התלמיד/ה:
          </label>
          <input
            id="scanned-student-name"
            type="text"
            value={studentNameInput}
            onChange={(e) => {
              setStudentNameInput(e.target.value);
              setDuplicatePrompt(null);
            }}
            maxLength={MAX_STUDENT_NAME_LENGTH}
            placeholder={`אופציונלי — ברירת מחדל: ${defaultStudentName}`}
            className="flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-900 shadow-2xs transition focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
          />
          {hasQrStudentName ? (
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-800">
                <span>✓</span>
                <span>זוהה אוטומטית מה-QR</span>
              </span>
              {qrStudentId && (
                <span
                  dir="ltr"
                  className="inline-flex items-center rounded-full bg-slate-200 px-2.5 py-1 text-xs font-bold text-slate-800"
                >
                  ת.ז. {qrStudentId}
                </span>
              )}
            </div>
          ) : (
            <span className="shrink-0 text-xs text-slate-500">
              ללא שם יישמר כ-<strong>{defaultStudentName}</strong>
            </span>
          )}
        </div>

        {/* Duplicate Guard Inline Confirmation */}
        {duplicatePrompt && (
          <div
            role="alertdialog"
            aria-label="זוהתה סריקה כפולה של תלמיד"
            className="mt-4 space-y-3 rounded-xl border-2 border-amber-400 bg-amber-50 p-4"
          >
            <div className="space-y-1">
              <p className="text-sm font-extrabold text-amber-950">
                התלמיד כבר נסרק — להחליף את התוצאה או לשמור כרשומה נפרדת?
              </p>
              <p className="text-xs text-amber-900">
                נמצאה תוצאה קודמת עבור <strong>{duplicatePrompt.resolvedName}</strong>
                {duplicatePrompt.existing.studentId ? (
                  <>
                    {' '}
                    (ת.ז. <span dir="ltr">{duplicatePrompt.existing.studentId}</span>)
                  </>
                ) : null}{' '}
                (ציון קודם: <strong>{duplicatePrompt.existing.scorePercent}</strong>
                {formatTimeHe(duplicatePrompt.existing.updatedAt)
                  ? ` • ${formatTimeHe(duplicatePrompt.existing.updatedAt)}`
                  : ''}
                ).
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={isSaving}
                onClick={() =>
                  void commitSave(
                    duplicatePrompt.resolvedName,
                    duplicatePrompt.pendingAction,
                    duplicatePrompt.existing.id
                  )
                }
                className="rounded-xl bg-amber-600 px-4 py-2 text-xs font-extrabold text-white shadow-2xs transition hover:bg-amber-700 disabled:opacity-50"
              >
                החלף תוצאה קיימת
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={() =>
                  void commitSave(duplicatePrompt.resolvedName, duplicatePrompt.pendingAction)
                }
                className="rounded-xl border border-amber-400 bg-white px-4 py-2 text-xs font-bold text-amber-950 transition hover:bg-amber-100 disabled:opacity-50"
              >
                שמור כרשומה נפרדת
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => setDuplicatePrompt(null)}
                className="rounded-xl px-3 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900"
              >
                ביטול
              </button>
            </div>
          </div>
        )}

        {saveError && (
          <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-800">
            {saveError}
          </div>
        )}

        {/* Primary Action Bar */}
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={isSaving || isAwaitingVersionChoice}
            onClick={() => void handleSaveAction('scan_next')}
            className="rounded-xl bg-emerald-600 px-6 py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300"
          >
            {isSaving
              ? 'שומר...'
              : isAwaitingVersionChoice
                ? 'בחר טור לפני השמירה'
                : (saveNextLabel ?? 'שמור וסרוק הבא')}
          </button>

          {onSavedAndViewResults && (
            <button
              type="button"
              disabled={isSaving || isAwaitingVersionChoice}
              onClick={() => void handleSaveAction('view_results')}
              className="rounded-xl bg-blue-700 px-4 py-3 text-sm font-bold text-white shadow-2xs transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              שמור וצפה בתוצאות הכיתה
            </button>
          )}

          {safeQuizUrl && (
            <a
              href={safeQuizUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-bold text-blue-800 transition hover:bg-blue-100"
            >
              <span>
                {isMultiVersion && activeVersionLabel
                  ? `פתיחת מסמך ${activeVersionLabel}`
                  : 'פתיחת מסמך המבחן'}
              </span>
              <span aria-hidden="true">↗</span>
            </a>
          )}

          <button
            type="button"
            disabled={isSaving}
            onClick={onDiscardAndScanAnother}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            {discardLabel ?? 'סרוק שוב ללא שמירה'}
          </button>

          {overrideCount > 0 && (
            <button
              type="button"
              onClick={() => setOverrides({})}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              איפוס כל התיקונים הידניים
            </button>
          )}
        </div>
      </section>

      {/* Manual Review Flags (& Blank Row Crops in Batch Mode) Section */}
      {!isAwaitingVersionChoice && reviewCropQuestions.length > 0 && (
        <section
          aria-label="שאלות לבדיקה ידנית"
          className="rounded-2xl border-2 border-amber-300 bg-amber-50/80 p-5 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-extrabold text-amber-950">
                נדרשת בדיקה ידנית ({reviewCropQuestions.length}{' '}
                {reviewCropQuestions.length === 1 ? 'שאלה' : 'שאלות'})
              </h3>
              <p className="mt-0.5 text-xs text-amber-900/80">
                בדוק את התקריב ובחר את התשובה שהתלמיד/ה סימן בפועל (או השאר ריק) לפני השמירה.
              </p>
            </div>
          </div>

          <div className="mt-4 space-y-3">
            {reviewCropQuestions.map((q) => (
              <div
                key={q.questionIndex}
                onMouseEnter={() => setHighlightedQ(q.questionIndex)}
                className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-white p-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="space-y-2">
                  <div className="text-sm font-bold text-amber-950">
                    {q.reviewMessageHe ??
                      (q.status === 'blank'
                        ? `שאלה ${q.questionNumber} — ללא סימון (בדוק אם קיים סימון חלש)`
                        : `שאלה ${q.questionNumber} לבדיקה ידנית`)}
                  </div>
                  <div className="text-xs text-slate-600">
                    תשובה נכונה במפתח:{' '}
                    <span className="font-bold text-emerald-700">
                      {optionIndexToHebrew(q.correctOption)}
                    </span>
                  </div>
                  <RowCropPreview
                    warpedImageData={scan.warpedImageData}
                    questionIndex={q.questionIndex}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {OPTION_INDICES.map((optIdx) => (
                    <button
                      key={optIdx}
                      type="button"
                      onClick={() => setQuestionOverride(q.questionIndex, optIdx)}
                      className={`h-10 w-10 rounded-xl border text-sm font-bold transition ${
                        optIdx === q.correctOption
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-600 hover:text-white'
                          : 'border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-900 hover:text-white'
                      }`}
                      title={`קבע תשובה ${HEBREW_OPTIONS[optIdx]}`}
                    >
                      {HEBREW_OPTIONS[optIdx]}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setQuestionOverride(q.questionIndex, null)}
                    className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    ריק
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Main Content Split: Visual Overlay + Full Question Breakdown */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
        {/* Visual Color-Coded Overlay */}
        <section className="space-y-3 lg:col-span-6">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-800">שכבת סימון על הדף הסרוק</h3>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={showOverlay}
                onChange={(e) => setShowOverlay(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
              />
              הצג סימוני בדיקה
            </label>
          </div>

          <OverlayCanvas
            warpedImageData={scan.warpedImageData}
            questions={graded.questions}
            showOverlay={showOverlay}
            highlightedQuestionIndex={highlightedQ}
            onSelectQuestion={(idx) => setHighlightedQ(idx)}
            versionDetection={scan.versionDetection}
            selectedVersionIndex={selectedVersionIndex}
            onSelectVersion={isMultiVersion ? handleSelectVersion : undefined}
          />
        </section>

        {/* Full Per-Question Table with One-Tap Manual Overrides */}
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 lg:col-span-6">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-800">פירוט מלא לפי שאלה</h3>
            <span className="text-xs text-slate-500">לחץ על אות לתיקון ידני</span>
          </div>

          <div className="space-y-2 lg:max-h-[680px] lg:overflow-y-auto lg:pl-1">
            {graded.questions.map((q) => {
              const isOverridden = Object.prototype.hasOwnProperty.call(overrides, q.questionIndex);
              const isHighlighted = highlightedQ === q.questionIndex;
              const acceptedOpts =
                q.acceptedOptions && q.acceptedOptions.length > 0
                  ? q.acceptedOptions
                  : [q.correctOption];
              const keyLabel = acceptedOpts.map((opt) => optionIndexToHebrew(opt)).join(' / ');

              return (
                <div
                  key={q.questionIndex}
                  onClick={() => setHighlightedQ(q.questionIndex)}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 transition ${
                    isHighlighted
                      ? 'border-blue-400 bg-blue-50/50'
                      : q.needsReview
                        ? 'border-amber-300 bg-amber-50/50'
                        : q.status === 'dropped'
                          ? 'border-slate-200 bg-slate-50/80 opacity-80'
                          : 'border-slate-200 bg-white'
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="w-7 text-sm font-extrabold text-slate-700">
                      {q.questionNumber}.
                    </span>
                    {statusBadge(q)}
                    {hasCustomPoints && q.weight !== undefined && (
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-bold text-slate-700">
                        {formatPoints(q.weight)} נק׳
                      </span>
                    )}
                    {q.isBonus && (
                      <span className="rounded-md bg-indigo-100 px-1.5 py-0.5 text-[11px] font-bold text-indigo-800">
                        בונוס
                      </span>
                    )}
                    <span className="text-xs text-slate-500">
                      מפתח:{' '}
                      <strong className="text-slate-800">{keyLabel}</strong>
                    </span>
                    {isOverridden && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          clearQuestionOverride(q.questionIndex);
                        }}
                        className="text-[11px] font-semibold text-indigo-700 underline hover:text-indigo-900"
                      >
                        איפוס
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    {OPTION_INDICES.map((optIdx) => {
                      const isSelected = q.detectedOption === optIdx;
                      const isCorrectOpt = acceptedOpts.includes(optIdx);
                      let btnStyle = 'bg-slate-100 text-slate-700 hover:bg-slate-200';
                      if (isSelected && q.status === 'correct') {
                        btnStyle = 'bg-emerald-600 text-white';
                      } else if (isSelected && q.status === 'wrong') {
                        btnStyle = 'bg-red-600 text-white';
                      } else if (isSelected && q.status === 'uncertain') {
                        btnStyle = 'bg-amber-500 text-white';
                      } else if (isSelected && q.status === 'dropped') {
                        btnStyle = 'bg-slate-500 text-white';
                      } else if (isCorrectOpt && q.status !== 'dropped') {
                        btnStyle =
                          'border border-emerald-400 bg-emerald-50 text-emerald-800 hover:bg-emerald-100';
                      }

                      return (
                        <button
                          key={optIdx}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setQuestionOverride(q.questionIndex, optIdx);
                          }}
                          className={`h-8 w-8 rounded-lg text-xs font-bold transition ${btnStyle}`}
                        >
                          {HEBREW_OPTIONS[optIdx]}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setQuestionOverride(q.questionIndex, null);
                      }}
                      className={`h-8 rounded-lg px-2 text-[11px] font-bold transition ${
                        q.detectedOption === null && q.status === 'blank'
                          ? 'bg-slate-700 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      ריק
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
