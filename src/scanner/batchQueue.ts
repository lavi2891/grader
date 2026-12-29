import { applyManualOverrides, regradeScanForVersion } from '../omr/pipeline';
import {
  getVersionLabel,
  isMultiVersionPayload,
  sanitizeQrStudentId,
} from '../shared/qrCodec';
import type {
  OptionIndex,
  ScanResult,
  SessionQuestionAdjustments,
  StoredScanRecord,
} from '../shared/types';
import type { GraderStore } from '../storage/db';
import { computeQuizSignature, normalizeStudentName } from '../storage/signature';

export type ScanMode = 'single' | 'batch';

export type BatchExceptionReason =
  | 'flagged_bubbles'
  | 'blank_questions'
  | 'version_needs_review'
  | 'duplicate_student'
  | 'missing_student_name'
  | 'quiz_mismatch'
  | 'read_error';

export interface BatchScanExceptionItem {
  id: string;
  kind: 'scan_exception';
  reasons: BatchExceptionReason[];
  reasonLabelsHe: string[];
  scan: ScanResult;
  sessionSignature: string;
  existingSessionScanCount: number;
  existingSessionAdjustments?: SessionQuestionAdjustments;
  duplicateExistingRecord?: StoredScanRecord;
  sourceLabel?: string;
}

export interface BatchReadErrorItem {
  id: string;
  kind: 'read_error';
  reasons: ['read_error'];
  reasonLabelsHe: string[];
  errorMessage: string;
  sourceLabel: string;
  /** Optional temporary object URL for uploaded file preview (revoked on finish/unmount; never saved to IndexedDB) */
  previewUrl?: string;
}

export type BatchQueueItem = BatchScanExceptionItem | BatchReadErrorItem;

export type BatchProcessOutcome =
  | {
      outcome: 'auto_saved';
      sessionSignature: string;
      record: StoredScanRecord;
    }
  | {
      outcome: 'exception';
      item: BatchScanExceptionItem;
    };

export interface BatchSessionStats {
  autoSavedCount: number;
  resolvedExceptionsCount: number;
  failedCount: number;
  skippedCount: number;
  lastSessionSignature: string | null;
}

export interface SameSheetDebounceState {
  fingerprint: string;
  timestampMs: number;
  /** True when the sheet is generic (no student name / unique ID in QR) — uses shorter cooldown */
  isGenericSheet?: boolean;
}

export const SAME_SHEET_DEBOUNCE_DEFAULTS = {
  /** Hard minimum cooldown before the exact same named sheet fingerprint can re-trigger */
  cooldownMs: 2500,
  /** Extended suppression while the exact same named sheet has never left the viewfinder */
  stickyHoldMs: 6000,
  /** Shorter cooldown for generic (unnamed) sheets so consecutive generic sheets aren't blocked */
  genericCooldownMs: 1500,
} as const;

let nextQueueItemSeq = 1;

function makeQueueItemId(): string {
  const seq = nextQueueItemSeq++;
  return `bq-${Date.now()}-${seq}`;
}

export function createEmptyBatchStats(): BatchSessionStats {
  return {
    autoSavedCount: 0,
    resolvedExceptionsCount: 0,
    failedCount: 0,
    skippedCount: 0,
    lastSessionSignature: null,
  };
}

/**
 * Builds a deterministic fingerprint for same-sheet debouncing in live batch mode.
 * Prefers the exact raw `GR1:` QR string (unique per printed named sheet due to AES-GCM random IV),
 * falling back to quiz signature + student ID/name + detected answers.
 */
export function buildSheetFingerprint(
  scan: Pick<ScanResult, 'rawQrText' | 'payload' | 'questions' | 'versionDetection'>
): string {
  if (scan.rawQrText && scan.rawQrText.trim().length > 0) {
    return scan.rawQrText.trim();
  }
  const sig = computeQuizSignature(scan.payload);
  const studentId = sanitizeQrStudentId(scan.payload.id);
  const studentNorm = normalizeStudentName(scan.payload.s ?? '');
  if (studentId) {
    return `${sig}|id:${studentId}|s:${studentNorm}`;
  }
  if (studentNorm) {
    return `${sig}|s:${studentNorm}`;
  }
  const ver = scan.versionDetection?.detectedVersionIndex ?? 'x';
  const ans = scan.questions.map((q) => (q.detectedOption === null ? '_' : String(q.detectedOption))).join('');
  return `${sig}|v:${ver}|a:${ans}`;
}

/**
 * Determines whether a live batch capture should be suppressed because the same sheet
 * is still resting under the camera within the debounce window.
 *
 * - A different fingerprint (next student's sheet) ALWAYS captures immediately (returns `false`).
 * - Generic sheets (no student name/unique ID in QR) use a shorter `genericCooldownMs` (~1.5s)
 *   with no 6s sticky hold so consecutive copies of a generic sheet aren't blocked.
 * - Named/unique sheets are suppressed for at least `cooldownMs` (default 2.5s), and up to
 *   `stickyHoldMs` (default 6s) while the sheet has not left the viewfinder (`sheetClearedSinceLastCapture === false`).
 */
export function shouldSuppressSameSheet(params: {
  fingerprint: string | null | undefined;
  nowMs: number;
  lastCapture: SameSheetDebounceState | null;
  sheetClearedSinceLastCapture: boolean;
  isGenericSheet?: boolean;
  cooldownMs?: number;
  stickyHoldMs?: number;
  genericCooldownMs?: number;
}): boolean {
  const {
    fingerprint,
    nowMs,
    lastCapture,
    sheetClearedSinceLastCapture,
    isGenericSheet,
    cooldownMs = SAME_SHEET_DEBOUNCE_DEFAULTS.cooldownMs,
    stickyHoldMs = SAME_SHEET_DEBOUNCE_DEFAULTS.stickyHoldMs,
    genericCooldownMs = SAME_SHEET_DEBOUNCE_DEFAULTS.genericCooldownMs,
  } = params;

  if (!lastCapture || !fingerprint) return false;
  if (fingerprint !== lastCapture.fingerprint) return false;

  const elapsed = nowMs - lastCapture.timestampMs;
  const generic = isGenericSheet ?? lastCapture.isGenericSheet ?? false;
  if (generic) {
    return elapsed < genericCooldownMs;
  }

  if (elapsed < cooldownMs) return true;
  if (!sheetClearedSinceLastCapture && elapsed < stickyHoldMs) return true;
  return false;
}

/**
 * Formats concise Hebrew labels describing why a scanned sheet was routed to manual review.
 */
export function formatExceptionReasonsHe(
  reasons: readonly BatchExceptionReason[],
  flaggedCount: number,
  blankCount = 0
): string[] {
  const labels: string[] = [];
  for (const reason of reasons) {
    switch (reason) {
      case 'quiz_mismatch':
        labels.push('שייך למבחן אחר');
        break;
      case 'missing_student_name':
        labels.push('חסר שם תלמיד/ה');
        break;
      case 'version_needs_review':
        labels.push('טור לא זוהה');
        break;
      case 'flagged_bubbles':
        labels.push(
          flaggedCount === 1
            ? 'שאלה אחת לבדיקה ידנית'
            : `${flaggedCount} שאלות לבדיקה ידנית`
        );
        break;
      case 'blank_questions':
        labels.push(
          blankCount === 1 ? 'שאלה אחת ללא סימון' : `${blankCount} שאלות ללא סימון`
        );
        break;
      case 'duplicate_student':
        labels.push('תלמיד/ה כבר נסרק/ה');
        break;
      case 'read_error':
        labels.push('שגיאת קריאה / יישור');
        break;
    }
  }
  return labels;
}

/**
 * Evaluates a decoded `ScanResult` for Batch Mode:
 * - Clean sheet (matches active batch quiz if set, QR student name present, valid version
 *   if multi-version, 0 flagged bubbles AND 0 blank active questions after any existing
 *   session retroactive adjustments, not a duplicate student in session)
 *   => immediately auto-saves to `store` and returns `{ outcome: 'auto_saved', ... }`.
 * - Any exception => does NOT save; returns `{ outcome: 'exception', item }` for manual review.
 */
export async function processScanForBatch(
  scan: ScanResult,
  store: GraderStore,
  options?: {
    sourceLabel?: string;
    /** Active batch's quiz signature; a sheet from a different quiz pauses/routes to review instead of silently auto-saving */
    expectedSessionSignature?: string | null;
  }
): Promise<BatchProcessOutcome> {
  const sessionSignature = computeQuizSignature(scan.payload);
  const [existingScans, existingSession] = await Promise.all([
    store.listScansForSession(sessionSignature),
    store.getSession(sessionSignature),
  ]);

  const existingAdjustments = existingSession?.questionAdjustments;
  const studentName = scan.payload.s?.trim().replace(/\s+/g, ' ') ?? '';
  const studentId = sanitizeQrStudentId(scan.payload.id);
  const multiVersion = isMultiVersionPayload(scan.payload);
  const detectedVersionIndex: OptionIndex | undefined =
    multiVersion &&
    !scan.versionNeedsReview &&
    scan.versionDetection &&
    !scan.versionDetection.needsReview &&
    scan.versionDetection.detectedVersionIndex !== null
      ? scan.versionDetection.detectedVersionIndex
      : undefined;

  const versionNeedsReview = multiVersion && detectedVersionIndex === undefined;
  const effectiveVersionKey: OptionIndex = detectedVersionIndex ?? 0;
  const activeVersionAdjustments = existingAdjustments?.[effectiveVersionKey];

  const graded =
    multiVersion && detectedVersionIndex !== undefined
      ? regradeScanForVersion(scan, detectedVersionIndex, {}, activeVersionAdjustments)
      : applyManualOverrides(scan.questions, {}, {
          baseWeights: scan.payload.w,
          baseBonusIndices: scan.payload.b,
          versionAdjustments: activeVersionAdjustments,
        });

  const blankCount = graded.questions.filter((q) => q.status === 'blank').length;
  const reasons: BatchExceptionReason[] = [];
  let duplicateExistingRecord: StoredScanRecord | undefined;

  if (
    options?.expectedSessionSignature &&
    sessionSignature !== options.expectedSessionSignature
  ) {
    reasons.push('quiz_mismatch');
  }
  if (!studentName) {
    reasons.push('missing_student_name');
  }
  if (versionNeedsReview) {
    reasons.push('version_needs_review');
  }
  if (graded.flaggedCount > 0) {
    reasons.push('flagged_bubbles');
  }
  if (blankCount > 0) {
    reasons.push('blank_questions');
  }
  if (studentId || studentName) {
    const duplicates = await store.findDuplicateScans(sessionSignature, studentName, studentId);
    if (duplicates.length > 0) {
      reasons.push('duplicate_student');
      duplicateExistingRecord = duplicates[0];
    }
  }

  if (reasons.length === 0) {
    const { session, record } = await store.saveScan({
      payload: scan.payload,
      studentName,
      studentId,
      fromQrStudent: true,
      detectedVersionIndex,
      versionLabel:
        detectedVersionIndex !== undefined ? getVersionLabel(detectedVersionIndex) : undefined,
      answers: graded.questions.map((q) => q.detectedOption),
      statuses: graded.questions.map((q) => q.status),
      correctCount: graded.correctCount,
      totalCount: graded.totalCount,
      scorePercent: graded.scorePercent,
      earnedPoints: graded.earnedPoints,
      baseMaxPoints: graded.baseMaxPoints,
      bonusMaxPoints: graded.bonusMaxPoints,
      flaggedCount: graded.flaggedCount,
      overrideCount: 0,
    });

    return {
      outcome: 'auto_saved',
      sessionSignature: session.signature,
      record,
    };
  }

  return {
    outcome: 'exception',
    item: {
      id: makeQueueItemId(),
      kind: 'scan_exception',
      reasons,
      reasonLabelsHe: formatExceptionReasonsHe(reasons, graded.flaggedCount, blankCount),
      scan,
      sessionSignature,
      existingSessionScanCount: existingScans.length,
      existingSessionAdjustments: existingAdjustments,
      duplicateExistingRecord,
      sourceLabel: options?.sourceLabel,
    },
  };
}

/**
 * Creates a read/alignment failure item for the in-memory Exceptions Review Queue.
 */
export function createBatchReadErrorItem(
  err: unknown,
  sourceLabel: string,
  previewUrl?: string
): BatchReadErrorItem {
  const errorMessage =
    err instanceof Error
      ? err.message
      : 'אירעה שגיאה בעיבוד הדף — יש לוודא שכל 4 הפינות גלויות ולסרוק שוב.';

  return {
    id: makeQueueItemId(),
    kind: 'read_error',
    reasons: ['read_error'],
    reasonLabelsHe: formatExceptionReasonsHe(['read_error'], 0),
    errorMessage,
    sourceLabel,
    previewUrl,
  };
}
