import { sanitizeExternalUrl, sanitizeQrStudentId } from '../shared/qrCodec';
import type {
  ClassRoster,
  GraderBackupData,
  OptionIndex,
  QuestionAdjustment,
  QuestionAdjustmentMode,
  QuestionStatus,
  QuizLocalMetadata,
  QuizSession,
  SessionQuestionAdjustments,
  StoredScanRecord,
} from '../shared/types';
import { normalizeRosterStudents, normalizeStudentName } from './signature';

export const BACKUP_FORMAT = 'hebrew-omr-grader-backup' as const;
export const BACKUP_VERSION = 1 as const;

const VALID_STATUSES = new Set<QuestionStatus>([
  'correct',
  'wrong',
  'blank',
  'uncertain',
  'dropped',
]);
const VALID_ADJ_MODES = new Set<QuestionAdjustmentMode>(['normal', 'dropped', 'full_credit']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeOptionalString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().slice(0, maxLen).trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function sanitizeEpoch(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function sanitizeUrlsArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const cleaned = raw.map((item) =>
    typeof item === 'string' && item.trim() ? (sanitizeExternalUrl(item) ?? '') : ''
  );
  while (cleaned.length > 0 && cleaned[cleaned.length - 1] === '') {
    cleaned.pop();
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

function sanitizeOptionIndex(value: unknown): OptionIndex | null {
  if (value === 0 || value === 1 || value === 2 || value === 3) {
    return value;
  }
  return null;
}

function sanitizeQuestionAdjustments(raw: unknown): SessionQuestionAdjustments | undefined {
  if (!isRecord(raw)) return undefined;
  const out: SessionQuestionAdjustments = {};
  for (const [vKey, qMap] of Object.entries(raw)) {
    const vIdx = sanitizeOptionIndex(Number(vKey));
    if (vIdx === null || !isRecord(qMap)) continue;
    const nextMap: Record<number, QuestionAdjustment> = {};
    for (const [qKey, adjRaw] of Object.entries(qMap)) {
      const qIdx = Number(qKey);
      if (!Number.isInteger(qIdx) || qIdx < 0 || !isRecord(adjRaw)) continue;
      const mode = adjRaw.mode as QuestionAdjustmentMode;
      if (!VALID_ADJ_MODES.has(mode)) continue;

      const adj: QuestionAdjustment = { mode };
      if (Array.isArray(adjRaw.acceptedOptions)) {
        const opts = adjRaw.acceptedOptions
          .map(sanitizeOptionIndex)
          .filter((o): o is OptionIndex => o !== null);
        if (opts.length > 0) {
          adj.acceptedOptions = [...new Set(opts)].sort((a, b) => a - b);
        }
      }
      if (typeof adjRaw.weight === 'number' && Number.isFinite(adjRaw.weight) && adjRaw.weight > 0) {
        adj.weight = adjRaw.weight;
      }
      if (typeof adjRaw.isBonus === 'boolean') {
        adj.isBonus = adjRaw.isBonus;
      }
      nextMap[qIdx] = adj;
    }
    if (Object.keys(nextMap).length > 0) {
      out[vIdx] = nextMap;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeBackupRoster(raw: unknown, fallbackNow: number): ClassRoster | null {
  if (!isRecord(raw)) return null;
  const id = sanitizeOptionalString(raw.id, 128);
  const name = sanitizeOptionalString(raw.name, 64);
  if (!id || !name) return null;
  const students = normalizeRosterStudents(raw.students);
  if (students.length === 0) return null;
  const schoolYear = sanitizeOptionalString(raw.schoolYear, 24);
  const createdAt = sanitizeEpoch(raw.createdAt, fallbackNow);
  const updatedAt = sanitizeEpoch(raw.updatedAt, createdAt);
  return {
    id,
    name,
    ...(schoolYear ? { schoolYear } : {}),
    students,
    createdAt,
    updatedAt,
  };
}

function sanitizeBackupQuizMeta(raw: unknown, fallbackNow: number): QuizLocalMetadata | null {
  if (!isRecord(raw)) return null;
  const signature = typeof raw.signature === 'string' ? raw.signature.trim() : '';
  if (!signature) return null;
  const classId = sanitizeOptionalString(raw.classId, 128);
  const quizUrl =
    typeof raw.quizUrl === 'string' ? (sanitizeExternalUrl(raw.quizUrl) ?? undefined) : undefined;
  const quizUrls = sanitizeUrlsArray(raw.quizUrls);
  const archived = raw.archived === true ? true : undefined;
  const customTitle = sanitizeOptionalString(raw.customTitle, 120);
  const updatedAt = sanitizeEpoch(raw.updatedAt, fallbackNow);

  return {
    signature,
    ...(classId ? { classId } : {}),
    ...(quizUrl ? { quizUrl } : {}),
    ...(quizUrls ? { quizUrls } : {}),
    ...(archived ? { archived: true } : {}),
    ...(customTitle ? { customTitle } : {}),
    updatedAt,
  };
}

function sanitizeBackupSession(raw: unknown, fallbackNow: number): QuizSession | null {
  if (!isRecord(raw)) return null;
  const signature = typeof raw.signature === 'string' ? raw.signature.trim() : '';
  const title = sanitizeOptionalString(raw.title, 120);
  const answerKey = typeof raw.answerKey === 'string' ? raw.answerKey.trim() : '';
  if (!signature || !title || !answerKey) return null;

  const originalTitleRaw = sanitizeOptionalString(raw.originalTitle, 120);
  const originalTitle =
    originalTitleRaw && originalTitleRaw !== title ? originalTitleRaw : undefined;
  const version = typeof raw.version === 'string' ? raw.version.trim() : '';
  const classId = sanitizeOptionalString(raw.classId, 128);
  const archived = raw.archived === true ? true : undefined;
  const answerKeys =
    Array.isArray(raw.answerKeys) &&
    raw.answerKeys.length > 1 &&
    raw.answerKeys.every((k) => typeof k === 'string' && k.trim().length > 0)
      ? raw.answerKeys.map((k) => (k as string).trim())
      : undefined;

  const quizUrl =
    typeof raw.quizUrl === 'string' ? (sanitizeExternalUrl(raw.quizUrl) ?? undefined) : undefined;
  const quizUrls = sanitizeUrlsArray(raw.quizUrls);
  const questionWeights =
    Array.isArray(raw.questionWeights) &&
    raw.questionWeights.length > 0 &&
    raw.questionWeights.every((w) => typeof w === 'number' && Number.isFinite(w) && w > 0)
      ? [...raw.questionWeights]
      : undefined;
  const bonusQuestions =
    Array.isArray(raw.bonusQuestions) &&
    raw.bonusQuestions.length > 0 &&
    raw.bonusQuestions.every((idx) => typeof idx === 'number' && Number.isInteger(idx) && idx >= 0)
      ? [...new Set(raw.bonusQuestions as number[])].sort((a, b) => a - b)
      : undefined;
  const questionAdjustments = sanitizeQuestionAdjustments(raw.questionAdjustments);
  const createdAt = sanitizeEpoch(raw.createdAt, fallbackNow);
  const updatedAt = sanitizeEpoch(raw.updatedAt, createdAt);

  return {
    signature,
    title,
    ...(originalTitle ? { originalTitle } : {}),
    version,
    ...(classId ? { classId } : {}),
    ...(archived ? { archived: true } : {}),
    answerKey,
    ...(answerKeys ? { answerKeys } : {}),
    ...(quizUrl ? { quizUrl } : {}),
    ...(quizUrls ? { quizUrls } : {}),
    ...(questionWeights ? { questionWeights } : {}),
    ...(bonusQuestions ? { bonusQuestions } : {}),
    ...(questionAdjustments ? { questionAdjustments } : {}),
    createdAt,
    updatedAt,
  };
}

function sanitizeBackupScan(raw: unknown, fallbackNow: number): StoredScanRecord | null {
  if (!isRecord(raw)) return null;
  const id = sanitizeOptionalString(raw.id, 128);
  const sessionSignature =
    typeof raw.sessionSignature === 'string' ? raw.sessionSignature.trim() : '';
  const studentName = sanitizeOptionalString(raw.studentName, 120);
  if (!id || !sessionSignature || !studentName) return null;
  if (!Array.isArray(raw.answers) || !Array.isArray(raw.statuses)) return null;

  const answers: (OptionIndex | null)[] = raw.answers.map((ans) =>
    ans === null ? null : sanitizeOptionIndex(ans)
  );
  const statuses: QuestionStatus[] = raw.statuses.map((st) =>
    typeof st === 'string' && VALID_STATUSES.has(st as QuestionStatus)
      ? (st as QuestionStatus)
      : 'blank'
  );

  const studentId =
    typeof raw.studentId === 'string' ? sanitizeQrStudentId(raw.studentId) : undefined;
  const detectedVersionIndex =
    raw.detectedVersionIndex !== undefined
      ? (sanitizeOptionIndex(raw.detectedVersionIndex) ?? undefined)
      : undefined;
  const versionLabel = sanitizeOptionalString(raw.versionLabel, 32);

  const scannedAt = sanitizeEpoch(raw.scannedAt, fallbackNow);
  const updatedAt = sanitizeEpoch(raw.updatedAt, scannedAt);

  const correctCount =
    typeof raw.correctCount === 'number' && Number.isFinite(raw.correctCount)
      ? raw.correctCount
      : 0;
  const totalCount =
    typeof raw.totalCount === 'number' && Number.isFinite(raw.totalCount)
      ? raw.totalCount
      : answers.length;
  const scorePercent =
    typeof raw.scorePercent === 'number' && Number.isFinite(raw.scorePercent)
      ? raw.scorePercent
      : 0;

  return {
    id,
    sessionSignature,
    studentName,
    normalizedStudentName: normalizeStudentName(studentName),
    ...(studentId ? { studentId } : {}),
    fromQrStudent: Boolean(raw.fromQrStudent),
    ...(detectedVersionIndex !== undefined ? { detectedVersionIndex } : {}),
    ...(versionLabel ? { versionLabel } : {}),
    answers,
    statuses,
    correctCount,
    totalCount,
    scorePercent,
    ...(typeof raw.earnedPoints === 'number' && Number.isFinite(raw.earnedPoints)
      ? { earnedPoints: raw.earnedPoints }
      : {}),
    ...(typeof raw.baseMaxPoints === 'number' && Number.isFinite(raw.baseMaxPoints)
      ? { baseMaxPoints: raw.baseMaxPoints }
      : {}),
    ...(typeof raw.bonusMaxPoints === 'number' && Number.isFinite(raw.bonusMaxPoints)
      ? { bonusMaxPoints: raw.bonusMaxPoints }
      : {}),
    flaggedCount:
      typeof raw.flaggedCount === 'number' && Number.isFinite(raw.flaggedCount)
        ? raw.flaggedCount
        : 0,
    overrideCount:
      typeof raw.overrideCount === 'number' && Number.isFinite(raw.overrideCount)
        ? raw.overrideCount
        : 0,
    scannedAt,
    updatedAt,
  };
}

/**
 * Parses and validates a local JSON backup file (string or parsed object).
 * Sanitizes external URLs, student IDs, and legacy roster arrays before import.
 */
export function parseAndValidateBackup(raw: unknown): GraderBackupData {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('הקובץ אינו קובץ JSON תקין.');
    }
  }

  if (!isRecord(parsed)) {
    throw new Error('מבנה קובץ הגיבוי אינו תקין.');
  }

  if (parsed.format !== BACKUP_FORMAT) {
    throw new Error('קובץ זה אינו קובץ גיבוי של מערכת בדיקת המבחנים.');
  }

  if (parsed.version !== BACKUP_VERSION) {
    throw new Error('גרסת קובץ הגיבוי אינה נתמכת.');
  }

  if (
    !Array.isArray(parsed.rosters) ||
    !Array.isArray(parsed.sessions) ||
    !Array.isArray(parsed.scans)
  ) {
    throw new Error('קובץ הגיבוי חסר חלק מנתוני הכיתות או הציונים.');
  }

  const now = Date.now();
  const exportedAt = sanitizeEpoch(parsed.exportedAt, now);

  const rosters = parsed.rosters
    .map((item) => sanitizeBackupRoster(item, now))
    .filter((item): item is ClassRoster => item !== null);
  const sessions = parsed.sessions
    .map((item) => sanitizeBackupSession(item, now))
    .filter((item): item is QuizSession => item !== null);
  const scans = parsed.scans
    .map((item) => sanitizeBackupScan(item, now))
    .filter((item): item is StoredScanRecord => item !== null);
  const rawMeta = Array.isArray(parsed.quizMetadata) ? parsed.quizMetadata : [];
  const quizMetadata = rawMeta
    .map((item) => sanitizeBackupQuizMeta(item, now))
    .filter((item): item is QuizLocalMetadata => item !== null);

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt,
    rosters,
    sessions,
    scans,
    quizMetadata,
  };
}

/**
 * Triggers a client-side download of the JSON backup file.
 */
export function downloadBackupJson(backup: GraderBackupData): void {
  const datePart = new Date(backup.exportedAt).toISOString().slice(0, 10);
  const jsonText = JSON.stringify(backup, null, 2);
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `grader-backup-${datePart}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
