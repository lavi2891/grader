import { MAX_STUDENT_NAME_LENGTH, isMultiVersionPayload } from '../shared/qrCodec';
import {
  areAllWeightsOne,
  gradeAnswersWithRules,
  roundPoints,
  type GradeAnswersResult,
  type ScoringOptions,
} from '../shared/scoring';
import type {
  OptionIndex,
  QrPayload,
  QuestionAdjustment,
  QuizSession,
} from '../shared/types';

function buildScoringSignatureSuffix(
  payload: Pick<QrPayload, 'w' | 'b'>
): { w?: number[]; b?: number[] } | null {
  const weights =
    Array.isArray(payload.w) && payload.w.length > 0 && !areAllWeightsOne(payload.w)
      ? payload.w.map((v) => roundPoints(v))
      : undefined;
  const bonus =
    Array.isArray(payload.b) && payload.b.length > 0
      ? [...new Set(payload.b)].sort((a, b) => a - b)
      : undefined;

  if (!weights && !bonus) return null;
  const suffix: { w?: number[]; b?: number[] } = {};
  if (weights) suffix.w = weights;
  if (bonus) suffix.b = bonus;
  return suffix;
}

/**
 * Computes a deterministic, collision-free signature grouping scanned sheets
 * belonging to the same quiz:
 * - Single-version: [title, version, answerKey] (plus optional { w, b } only when custom weights/bonus are present)
 * - Multi-version (2..4): [title, [keyA, keyB, ...]] (plus optional { w, b } only when present)
 */
export function computeQuizSignature(
  payload: Pick<QrPayload, 't' | 'v' | 'k' | 'ks' | 'w' | 'b'>
): string {
  const scoringSuffix = buildScoringSignatureSuffix(payload);
  if (isMultiVersionPayload(payload)) {
    const base: unknown[] = [payload.t.trim(), payload.ks!.map((k) => k.trim())];
    if (scoringSuffix) base.push(scoringSuffix);
    return JSON.stringify(base);
  }
  const base: unknown[] = [payload.t.trim(), (payload.v ?? '').trim(), (payload.k ?? '').trim()];
  if (scoringSuffix) base.push(scoringSuffix);
  return JSON.stringify(base);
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
 * Resolves the retroactive adjustments map for a specific version index (defaults to 0 for single-version).
 */
export function getSessionVersionAdjustments(
  session: Pick<QuizSession, 'questionAdjustments'>,
  versionIndex?: OptionIndex
): Record<number, QuestionAdjustment> | undefined {
  const idx = (versionIndex ?? 0) as OptionIndex;
  return session.questionAdjustments?.[idx];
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
 * Recomputes per-question statuses and weighted/bonus/adjusted numeric score
 * from a compact answer key ('0'-'3') and a student's final answers array.
 */
export function recomputeScanGrading(
  answerKey: string,
  answers: readonly (OptionIndex | null)[],
  options?: ScoringOptions
): GradeAnswersResult {
  return gradeAnswersWithRules(answerKey, answers, options);
}
