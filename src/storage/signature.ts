import { MAX_STUDENT_NAME_LENGTH, isMultiVersionPayload } from '../shared/qrCodec';
import type { OptionIndex, QrPayload, QuestionStatus, QuizSession } from '../shared/types';

/**
 * Computes a deterministic, collision-free signature grouping scanned sheets
 * belonging to the same quiz:
 * - Single-version: [title, version, answerKey]
 * - Multi-version (2..4): [title, [keyA, keyB, ...]] so all versions group into ONE unified session.
 */
export function computeQuizSignature(payload: Pick<QrPayload, 't' | 'v' | 'k' | 'ks'>): string {
  if (isMultiVersionPayload(payload)) {
    return JSON.stringify([payload.t.trim(), payload.ks!.map((k) => k.trim())]);
  }
  return JSON.stringify([payload.t.trim(), (payload.v ?? '').trim(), (payload.k ?? '').trim()]);
}

/**
 * Resolves the compact answer key for a session and optional student version index.
 */
export function getSessionKeyForVersion(
  session: Pick<QuizSession, 'answerKey' | 'answerKeys'>,
  versionIndex?: OptionIndex
): string {
  if (
    session.answerKeys &&
    session.answerKeys.length > 1 &&
    versionIndex !== undefined &&
    versionIndex >= 0 &&
    versionIndex < session.answerKeys.length
  ) {
    return session.answerKeys[versionIndex]!;
  }
  return session.answerKey;
}

/**
 * Normalizes a student name for duplicate detection within a quiz session.
 */
export function normalizeStudentName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

export interface ParsedStudentLines {
  students: string[];
  duplicateNames: string[];
}

/**
 * Parses a newline-separated list of student names (e.g. pasted from Excel or Mashov).
 * - Trims whitespace and converts pasted tab separators into a single space.
 * - Ignores empty lines.
 * - Caps each student name to MAX_STUDENT_NAME_LENGTH so QR density stays compact.
 * - Reports any duplicate normalized names without silently dropping rows.
 */
export function parseStudentLines(rawText: string): ParsedStudentLines {
  const lines = rawText.split(/\r?\n/);
  const students: string[] = [];
  const seen = new Set<string>();
  const duplicateSet = new Set<string>();
  const duplicateNames: string[] = [];

  for (const line of lines) {
    const cleaned = line
      .replace(/\t+/g, ' ')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, MAX_STUDENT_NAME_LENGTH)
      .trim();
    if (!cleaned) continue;

    students.push(cleaned);
    const norm = normalizeStudentName(cleaned);
    if (seen.has(norm)) {
      if (!duplicateSet.has(norm)) {
        duplicateSet.add(norm);
        duplicateNames.push(cleaned);
      }
    } else {
      seen.add(norm);
    }
  }

  return { students, duplicateNames };
}

/**
 * Recomputes per-question statuses and numeric score from a compact answer key ('0'-'3')
 * and a student's final answers array.
 */
export function recomputeScanGrading(
  answerKey: string,
  answers: readonly (OptionIndex | null)[]
): {
  answers: (OptionIndex | null)[];
  statuses: QuestionStatus[];
  correctCount: number;
  totalCount: number;
  scorePercent: number;
} {
  const totalCount = answerKey.length;
  const normalizedAnswers: (OptionIndex | null)[] = [];
  const statuses: QuestionStatus[] = [];
  let correctCount = 0;

  for (let i = 0; i < totalCount; i++) {
    const keyDigit = Number(answerKey[i]);
    const rawAns = i < answers.length ? (answers[i] ?? null) : null;
    normalizedAnswers.push(rawAns);

    if (rawAns === null) {
      statuses.push('blank');
    } else if (rawAns === keyDigit) {
      statuses.push('correct');
      correctCount++;
    } else {
      statuses.push('wrong');
    }
  }

  const scorePercent = totalCount > 0 ? Math.round((correctCount / totalCount) * 100) : 0;

  return {
    answers: normalizedAnswers,
    statuses,
    correctCount,
    totalCount,
    scorePercent,
  };
}
