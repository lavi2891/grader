import { getVersionLabel } from '../shared/qrCodec';
import { formatPoints, hasCustomScoringConfig } from '../shared/scoring';
import { HEBREW_OPTIONS, type OptionIndex, type QuizSession, type StoredScanRecord } from '../shared/types';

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
 * Builds an Excel-ready CSV string with a leading UTF-8 BOM (`\uFEFF`) so Microsoft Excel
 * displays Hebrew student names and option letters cleanly without mojibake.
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
  const header = [
    'שם תלמיד/ה',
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
  const header = [
    'שם תלמיד/ה',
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

export function downloadExcelCsv(
  session: Pick<QuizSession, 'title' | 'version'> & ExportSessionShape,
  records: readonly StoredScanRecord[]
): void {
  const csv = buildExcelCsv(session, records);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const rawName = [session.title, session.version].filter(Boolean).join('_') || 'class-grades';
  const safeName = rawName.replace(/[^\u0590-\u05FFa-zA-Z0-9_-]+/g, '_');
  a.href = url;
  a.download = `${safeName}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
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
