import { getVersionLabel, sanitizeQrStudentId } from '../shared/qrCodec';
import { formatPoints, hasCustomScoringConfig } from '../shared/scoring';
import {
  HEBREW_OPTIONS,
  type ClassRoster,
  type OptionIndex,
  type QuizSession,
  type StoredScanRecord,
} from '../shared/types';
import { normalizeRosterStudents, normalizeStudentName } from '../storage/signature';

export const UTF8_BOM = '\uFEFF';

type ExportSessionShape = Pick<
  QuizSession,
  'answerKey' | 'answerKeys' | 'questionWeights' | 'bonusQuestions' | 'questionAdjustments'
>;

function formatAnswerCell(ans: OptionIndex | null | undefined): string {
  if (ans === 0 || ans === 1 || ans === 2 || ans === 3) {
    return HEBREW_OPTIONS[ans];
  }
  return 'ריק';
}

function formatVersionCell(rec: StoredScanRecord): string {
  if (rec.versionLabel) return rec.versionLabel;
  if (rec.detectedVersionIndex !== undefined) {
    return getVersionLabel(rec.detectedVersionIndex);
  }
  return '';
}

function isMultiVersionSession(session: Pick<QuizSession, 'answerKeys'>): boolean {
  return Boolean(session.answerKeys && session.answerKeys.length > 1);
}

function hasCustomPointsColumns(session: ExportSessionShape): boolean {
  return hasCustomScoringConfig({
    weights: session.questionWeights,
    bonusQuestions: session.bonusQuestions,
    adjustments: session.questionAdjustments,
  });
}

function formatScanTimestamp(epochMs: number): string {
  try {
    const d = new Date(epochMs);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
  } catch {
    return '';
  }
}

/**
 * Neutralizes spreadsheet formula injection (=, +, -, @) and applies RFC-4180 CSV quoting.
 */
export function escapeCsvField(raw: string | number): string {
  let str = String(raw);
  if (/^[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function sanitizeTsvCell(raw: string | number): string {
  let str = String(raw).replace(/[\t\r\n]+/g, ' ').trim();
  if (/^[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  return str;
}

/**
 * Builds an unambiguous fallback lookup map (`normalizedName -> studentId`) from local rosters.
 * If two roster entries share the same name with conflicting `studentId`s, that name is omitted
 * so export never assigns the wrong student's ID.
 */
function buildUniqueRosterStudentIdMap(rosters?: readonly ClassRoster[]): Map<string, string> {
  const candidatesByName = new Map<string, Set<string>>();
  if (!rosters || rosters.length === 0) {
    return new Map();
  }

  for (const roster of rosters) {
    const students = normalizeRosterStudents(roster.students);
    for (const student of students) {
      const cleanId = sanitizeQrStudentId(student.studentId);
      if (!cleanId) continue;
      const normName = normalizeStudentName(student.name);
      if (!normName) continue;
      const set = candidatesByName.get(normName);
      if (set) {
        set.add(cleanId);
      } else {
        candidatesByName.set(normName, new Set([cleanId]));
      }
    }
  }

  const uniqueMap = new Map<string, string>();
  for (const [normName, ids] of candidatesByName.entries()) {
    if (ids.size === 1) {
      uniqueMap.set(normName, [...ids][0]!);
    }
  }
  return uniqueMap;
}

/**
 * Builds a clean Mashov-ready UTF-8 with BOM CSV:
 * - Minimal columns: `ת.ז.`, `שם תלמיד/ה`, `ציון`
 * - Always sorted alphabetically by Hebrew student name (א–ת)
 * - Preserves leading zeros on `ת.ז.` strictly as strings
 * - Falls back to unique `studentName` lookup in local `ClassRoster`s when `record.studentId` is absent
 */
export function buildMashovCsv(
  records: readonly StoredScanRecord[],
  rosters?: readonly ClassRoster[]
): string {
  const rosterIdMap = buildUniqueRosterStudentIdMap(rosters);
  const sorted = [...records].sort(
    (a, b) =>
      a.studentName.localeCompare(b.studentName, 'he', { numeric: true, sensitivity: 'base' }) ||
      (a.studentId ?? '').localeCompare(b.studentId ?? '') ||
      a.scannedAt - b.scannedAt
  );

  const header = ['ת.ז.', 'שם תלמיד/ה', 'ציון'];
  const rows: string[] = [header.map(escapeCsvField).join(',')];

  for (const rec of sorted) {
    const resolvedId =
      sanitizeQrStudentId(rec.studentId) ??
      rosterIdMap.get(normalizeStudentName(rec.studentName)) ??
      '';
    const row: (string | number)[] = [resolvedId, rec.studentName, rec.scorePercent];
    rows.push(row.map(escapeCsvField).join(','));
  }

  return UTF8_BOM + rows.join('\r\n') + '\r\n';
}

/**
 * Builds an Excel-ready CSV string with a leading UTF-8 BOM (`\uFEFF`) so Microsoft Excel
 * displays Hebrew student names and option letters cleanly without mojibake.
 * - Includes "ת.ז." column ONLY when at least one record has a `studentId`.
 * - Includes "טור" column ONLY for multi-version sessions.
 * - Includes "נקודות" and "מקסימום בסיס" columns ONLY when custom weights or bonus are active.
 */
export function buildExcelCsv(
  session: ExportSessionShape,
  records: readonly StoredScanRecord[]
): string {
  const questionCount = session.answerKey.length;
  const multi = isMultiVersionSession(session);
  const withPoints = hasCustomPointsColumns(session);
  const withStudentId = records.some((r) => Boolean(sanitizeQrStudentId(r.studentId)));
  const header = [
    'שם תלמיד/ה',
    ...(withStudentId ? ['ת.ז.'] : []),
    ...(multi ? ['טור'] : []),
    'ציון',
    ...(withPoints ? ['נקודות', 'מקסימום בסיס'] : []),
    'תשובות נכונות',
    'סה״כ שאלות',
    'זמן סריקה',
    ...Array.from({ length: questionCount }, (_, idx) => `ש${idx + 1}`),
  ];

  const rows: string[] = [header.map(escapeCsvField).join(',')];

  for (const rec of records) {
    const row: (string | number)[] = [
      rec.studentName,
      ...(withStudentId ? [sanitizeQrStudentId(rec.studentId) ?? ''] : []),
      ...(multi ? [formatVersionCell(rec)] : []),
      rec.scorePercent,
      ...(withPoints
        ? [
            formatPoints(rec.earnedPoints ?? rec.correctCount),
            formatPoints(rec.baseMaxPoints ?? rec.totalCount),
          ]
        : []),
      rec.correctCount,
      rec.totalCount,
      formatScanTimestamp(rec.scannedAt),
    ];
    for (let q = 0; q < questionCount; q++) {
      row.push(formatAnswerCell(rec.answers[q]));
    }
    rows.push(row.map(escapeCsvField).join(','));
  }

  return UTF8_BOM + rows.join('\r\n') + '\r\n';
}

/**
 * Builds a clean tab-separated (TSV) table for instant clipboard paste into
 * Microsoft Excel, Google Sheets, or Mashov.
 * - Includes "ת.ז." column ONLY when at least one record has a `studentId`.
 * - Includes "טור" column ONLY for multi-version sessions.
 * - Includes "נקודות" and "מקסימום בסיס" columns ONLY when custom weights or bonus are active.
 */
export function buildClipboardTsv(
  session: ExportSessionShape,
  records: readonly StoredScanRecord[]
): string {
  const questionCount = session.answerKey.length;
  const multi = isMultiVersionSession(session);
  const withPoints = hasCustomPointsColumns(session);
  const withStudentId = records.some((r) => Boolean(sanitizeQrStudentId(r.studentId)));
  const header = [
    'שם תלמיד/ה',
    ...(withStudentId ? ['ת.ז.'] : []),
    ...(multi ? ['טור'] : []),
    'ציון',
    ...(withPoints ? ['נקודות', 'מקסימום בסיס'] : []),
    'תשובות נכונות',
    'סה״כ שאלות',
    ...Array.from({ length: questionCount }, (_, idx) => `ש${idx + 1}`),
  ];

  const rows: string[] = [header.map(sanitizeTsvCell).join('\t')];

  for (const rec of records) {
    const row: (string | number)[] = [
      rec.studentName,
      ...(withStudentId ? [sanitizeQrStudentId(rec.studentId) ?? ''] : []),
      ...(multi ? [formatVersionCell(rec)] : []),
      rec.scorePercent,
      ...(withPoints
        ? [
            formatPoints(rec.earnedPoints ?? rec.correctCount),
            formatPoints(rec.baseMaxPoints ?? rec.totalCount),
          ]
        : []),
      rec.correctCount,
      rec.totalCount,
    ];
    for (let q = 0; q < questionCount; q++) {
      row.push(formatAnswerCell(rec.answers[q]));
    }
    rows.push(row.map(sanitizeTsvCell).join('\t'));
  }

  return rows.join('\n');
}

function triggerCsvDownload(csv: string, fileName: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function downloadExcelCsv(
  session: Pick<QuizSession, 'title' | 'version'> & ExportSessionShape,
  records: readonly StoredScanRecord[]
): void {
  const csv = buildExcelCsv(session, records);
  const rawName = [session.title, session.version].filter(Boolean).join('_') || 'class-grades';
  const safeName = rawName.replace(/[^\u0590-\u05FFa-zA-Z0-9_-]+/g, '_');
  triggerCsvDownload(csv, `${safeName}.csv`);
}

export function downloadMashovCsv(
  session: Pick<QuizSession, 'title' | 'version'>,
  records: readonly StoredScanRecord[],
  rosters?: readonly ClassRoster[]
): void {
  const csv = buildMashovCsv(records, rosters);
  const rawName = [session.title, session.version].filter(Boolean).join('_') || 'class-grades';
  const safeName = rawName.replace(/[^\u0590-\u05FFa-zA-Z0-9_-]+/g, '_');
  triggerCsvDownload(csv, `${safeName}_mashov.csv`);
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea copy fallback
    }
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}
