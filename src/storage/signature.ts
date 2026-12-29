import {
  MAX_STUDENT_ID_LENGTH,
  MAX_STUDENT_NAME_LENGTH,
  isMultiVersionPayload,
  sanitizeQrStudentId,
} from '../shared/qrCodec';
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
  RosterStudent,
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

function cleanStudentDisplayName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').slice(0, MAX_STUDENT_NAME_LENGTH).trim();
}

function stripWrappingQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/""/g, '"').trim();
  }
  return trimmed;
}

const ROSTER_ID_CELL_REGEX = new RegExp(`^\\d{5,${MAX_STUDENT_ID_LENGTH}}$`);

function parseStudentIdCell(rawCell: string): string | undefined {
  const unquoted = stripWrappingQuotes(rawCell);
  const cleaned = unquoted.replace(/^'+/, '').replace(/[\s-]+/g, '');
  if (!ROSTER_ID_CELL_REGEX.test(cleaned)) {
    return undefined;
  }
  return cleaned;
}

/**
 * Normalizes a single roster student entry from either structured `{ name, studentId? }`
 * or legacy `string` format stored in older IndexedDB rosters.
 */
export function normalizeRosterStudent(entry: unknown): RosterStudent | null {
  if (typeof entry === 'string') {
    const name = cleanStudentDisplayName(entry);
    return name ? { name } : null;
  }
  if (typeof entry === 'object' && entry !== null) {
    const obj = entry as { name?: unknown; studentId?: unknown };
    if (typeof obj.name !== 'string') return null;
    const name = cleanStudentDisplayName(obj.name);
    if (!name) return null;
    const studentId =
      typeof obj.studentId === 'string' ? sanitizeQrStudentId(obj.studentId) : undefined;
    return studentId ? { name, studentId } : { name };
  }
  return null;
}

/**
 * Normalizes an array of structured or legacy `string[]` student entries into `RosterStudent[]`.
 */
export function normalizeRosterStudents(raw: unknown): RosterStudent[] {
  if (!Array.isArray(raw)) return [];
  const out: RosterStudent[] = [];
  for (const item of raw) {
    const normalized = normalizeRosterStudent(item);
    if (normalized) {
      out.push(normalized);
    }
  }
  return out;
}

/**
 * Formats structured roster students back to newline-separated text (`name\tstudentId` when ID exists)
 * so leading zeros are preserved and round-tripped cleanly through `parseStudentLines`.
 */
export function formatStudentLines(students: readonly RosterStudent[]): string {
  return students
    .map((student) => (student.studentId ? `${student.name}\t${student.studentId}` : student.name))
    .join('\n');
}

export interface ParsedStudentLines {
  students: RosterStudent[];
  /**
   * Display names shared by 2+ students that do NOT all have distinct `studentId`s
   * (either missing ID on at least one student, or identical ID on both).
   */
  duplicateNames: string[];
}

/**
 * Parses a newline-separated list of students pasted from Excel or Mashov:
 * - Supports single-column names (`נועה ישראלי`) and multi-column pastes (`שם\tת.ז.`, `ת.ז.\tשם`,
 *   `שם, ת.ז.`, `ת.ז., שם`, or `ת.ז.\tשם פרטי\tשם משפחה`).
 * - Keeps `studentId` strictly as an ASCII digit string so leading zeros (e.g. `034567891`) are never stripped.
 * - Ignores empty lines and caps student names to `MAX_STUDENT_NAME_LENGTH`.
 * - Flags duplicate names ONLY when the same-named students lack distinct `studentId`s.
 */
export function parseStudentLines(rawText: string): ParsedStudentLines {
  const lines = rawText.split(/\r?\n/);
  const students: RosterStudent[] = [];

  for (const line of lines) {
    const trimmedLine = line.trim();
    if (!trimmedLine) continue;

    let name = '';
    let studentId: string | undefined;

    if (trimmedLine.includes('\t')) {
      const cells = trimmedLine
        .split('\t')
        .map(stripWrappingQuotes)
        .filter((cell) => cell.length > 0);
      if (cells.length >= 2) {
        const idIdx = cells.findIndex((cell) => parseStudentIdCell(cell) !== undefined);
        if (idIdx >= 0) {
          const parsedId = parseStudentIdCell(cells[idIdx]!)!;
          const nameParts = cells.filter((_, idx) => idx !== idIdx);
          const candidateName = cleanStudentDisplayName(nameParts.join(' '));
          if (candidateName) {
            name = candidateName;
            studentId = parsedId;
          } else {
            name = cleanStudentDisplayName(cells.join(' '));
          }
        } else {
          name = cleanStudentDisplayName(cells.join(' '));
        }
      } else {
        name = cleanStudentDisplayName(cells[0] ?? '');
      }
    } else if (trimmedLine.includes(',')) {
      const cells = trimmedLine
        .split(',')
        .map(stripWrappingQuotes)
        .filter((cell) => cell.length > 0);
      if (cells.length >= 2) {
        const idIdx = cells.findIndex((cell) => parseStudentIdCell(cell) !== undefined);
        if (idIdx >= 0) {
          const parsedId = parseStudentIdCell(cells[idIdx]!)!;
          const nameParts = cells.filter((_, idx) => idx !== idIdx);
          const candidateName = cleanStudentDisplayName(nameParts.join(' '));
          if (candidateName) {
            name = candidateName;
            studentId = parsedId;
          } else {
            name = cleanStudentDisplayName(trimmedLine);
          }
        } else {
          // Preserve comma when no ID column is present (e.g. "ישראלי, נועה")
          name = cleanStudentDisplayName(trimmedLine);
        }
      } else {
        name = cleanStudentDisplayName(trimmedLine);
      }
    } else {
      name = cleanStudentDisplayName(stripWrappingQuotes(trimmedLine));
    }

    if (!name) continue;
    students.push(studentId ? { name, studentId } : { name });
  }

  // Group by normalized name to flag only same-name collisions lacking distinct studentIds
  const groups = new Map<string, RosterStudent[]>();
  for (const student of students) {
    const norm = normalizeStudentName(student.name);
    const group = groups.get(norm);
    if (group) {
      group.push(student);
    } else {
      groups.set(norm, [student]);
    }
  }

  const duplicateNames: string[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const allHaveId = group.every((s) => Boolean(s.studentId));
    const uniqueIds = new Set(group.map((s) => s.studentId).filter(Boolean));
    if (!allHaveId || uniqueIds.size < group.length) {
      duplicateNames.push(group[0]!.name);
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
