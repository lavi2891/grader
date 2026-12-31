import {
  formatPoints,
  resolveEffectiveQuestionRules,
  type EffectiveQuestionRule,
} from '../shared/scoring';
import {
  HEBREW_OPTIONS,
  type OptionIndex,
  type QuestionAdjustment,
  type QuizSession,
  type StoredScanRecord,
} from '../shared/types';
import { computeClassSummary } from './analytics';

export const AI_ANALYSIS_PROMPT_HEADER =
  'להלן תוצאות אנונימיות של בוחן אמריקאי (אצרף את קובץ השאלות בנפרד).\n' +
  'אנא נתח את הטעויות הנפוצות לפי התפלגות המסיחים, זהה דפוסים בקרב התלמידים (כולל פערי טורים אם קיימים), והצע 3 מוקדים ממוקדים לחיזוק בשיעור הבא.';

export const AI_ANALYSIS_LEGEND = 'מקרא: - = ריק, * = סימון כפול';

export type AiAnalysisSessionShape = Pick<
  QuizSession,
  | 'title'
  | 'version'
  | 'answerKey'
  | 'answerKeys'
  | 'questionWeights'
  | 'bonusQuestions'
  | 'questionAdjustments'
>;

/**
 * Strictly non-PII subset of `StoredScanRecord` used for AI export.
 * Student names, IDs, record IDs, and timestamps are intentionally excluded.
 */
export type AnonymousScanInput = Pick<
  StoredScanRecord,
  'detectedVersionIndex' | 'answers' | 'statuses' | 'scorePercent'
>;

export type ClassifiedResponse =
  | { kind: 'option'; optionIndex: OptionIndex }
  | { kind: 'blank' }
  | { kind: 'multiple' };

export interface ScoreBandCounts {
  band0To54: number;
  band55To69: number;
  band70To84: number;
  band85To100: number;
  above100: number;
}

export interface QuestionDistractorRow {
  questionNumber: number;
  rule: EffectiveQuestionRule;
  correctPercent: number | null;
  optionCounts: [number, number, number, number];
  blankCount: number;
  multipleCount: number;
  notes: string[];
}

function formatColumnLabel(versionIndex: OptionIndex): string {
  return `טור ${HEBREW_OPTIONS[versionIndex]}'`;
}

function resolveRecordVersionIndex(
  record: Pick<AnonymousScanInput, 'detectedVersionIndex'>,
  versionCount: number
): OptionIndex {
  const idx = record.detectedVersionIndex;
  if (idx !== undefined && idx >= 0 && idx < versionCount) {
    return idx;
  }
  return 0;
}

/**
 * Classifies a student's response to a single question while keeping
 * blank (`-`) and unresolved multiple-mark (`*`) strictly distinct.
 */
export function classifyStudentAnswer(
  record: Pick<AnonymousScanInput, 'answers' | 'statuses'>,
  questionIndex: number
): ClassifiedResponse {
  const ans = questionIndex < record.answers.length ? (record.answers[questionIndex] ?? null) : null;
  if (ans === 0 || ans === 1 || ans === 2 || ans === 3) {
    return { kind: 'option', optionIndex: ans };
  }
  const status = questionIndex < record.statuses.length ? record.statuses[questionIndex] : undefined;
  if (status === 'uncertain') {
    return { kind: 'multiple' };
  }
  return { kind: 'blank' };
}

export function computeScoreBands(
  records: readonly Pick<AnonymousScanInput, 'scorePercent'>[]
): ScoreBandCounts {
  const bands: ScoreBandCounts = {
    band0To54: 0,
    band55To69: 0,
    band70To84: 0,
    band85To100: 0,
    above100: 0,
  };

  for (const rec of records) {
    const score = rec.scorePercent;
    if (score <= 54) {
      bands.band0To54 += 1;
    } else if (score <= 69) {
      bands.band55To69 += 1;
    } else if (score <= 84) {
      bands.band70To84 += 1;
    } else if (score <= 100) {
      bands.band85To100 += 1;
    } else {
      bands.above100 += 1;
    }
  }

  return bands;
}

function formatScoreBandsLine(bands: ScoreBandCounts): string {
  const parts = [
    `0-54: ${bands.band0To54}`,
    `55-69: ${bands.band55To69}`,
    `70-84: ${bands.band70To84}`,
    `85-100: ${bands.band85To100}`,
  ];
  if (bands.above100 > 0) {
    parts.push(`100+: ${bands.above100}`);
  }
  return `התפלגות ציונים: ${parts.join(' | ')}`;
}

function buildQuestionDistractorRows(
  answerKey: string,
  records: readonly AnonymousScanInput[],
  options: {
    baseWeights?: readonly number[];
    baseBonusIndices?: readonly number[];
    versionAdjustments?: Record<number, QuestionAdjustment>;
  }
): QuestionDistractorRow[] {
  const rules = resolveEffectiveQuestionRules(answerKey, options);
  const total = records.length;

  const allWeightsEqualOne = rules.every((r) => r.weight === 1);
  const majorityWeightIsOne = rules.filter((r) => r.weight === 1).length > rules.length / 2;

  return rules.map((rule) => {
    const qIdx = rule.questionIndex;
    const optionCounts: [number, number, number, number] = [0, 0, 0, 0];
    let blankCount = 0;
    let multipleCount = 0;

    for (const rec of records) {
      const classified = classifyStudentAnswer(rec, qIdx);
      if (classified.kind === 'option') {
        optionCounts[classified.optionIndex] += 1;
      } else if (classified.kind === 'multiple') {
        multipleCount += 1;
      } else {
        blankCount += 1;
      }
    }

    let correctPercent: number | null;
    if (rule.mode === 'dropped') {
      correctPercent = null;
    } else if (rule.mode === 'full_credit') {
      correctPercent = total > 0 ? 100 : 0;
    } else {
      let correctCount = 0;
      for (const opt of rule.acceptedOptions) {
        correctCount += optionCounts[opt];
      }
      correctPercent = total > 0 ? Math.round((correctCount / total) * 100) : 0;
    }

    const notes: string[] = [];
    if (rule.mode === 'dropped') {
      notes.push('בוטלה (לא נכללת בציון)');
    } else if (rule.mode === 'full_credit') {
      notes.push('ניקוד מלא לכולם');
    } else if (rule.acceptedOptions.length > 1) {
      const acceptedLabel = rule.acceptedOptions.map((o) => HEBREW_OPTIONS[o]).join('/');
      notes.push(`מספר תשובות נכונות (${acceptedLabel})`);
    }

    if (rule.isBonus) {
      notes.push('בונוס');
    }

    const shouldAnnotateWeight =
      !allWeightsEqualOne && (rule.weight !== 1 || !majorityWeightIsOne);
    if (shouldAnnotateWeight) {
      notes.push(`משקל ${formatPoints(rule.weight)} נק'`);
    }

    return {
      questionNumber: qIdx + 1,
      rule,
      correctPercent,
      optionCounts,
      blankCount,
      multipleCount,
      notes,
    };
  });
}

function formatQuestionDistractorTable(
  heading: string,
  answerKey: string,
  records: readonly AnonymousScanInput[],
  options: {
    baseWeights?: readonly number[];
    baseBonusIndices?: readonly number[];
    versionAdjustments?: Record<number, QuestionAdjustment>;
  }
): string {
  const lines: string[] = [heading];
  if (records.length === 0) {
    lines.push('אין נבחנים בטור זה.');
    return lines.join('\n');
  }

  const rows = buildQuestionDistractorRows(answerKey, records, options);
  const hasAnyNotes = rows.some((r) => r.notes.length > 0);

  lines.push(
    hasAnyNotes
      ? 'שאלה | נכון | %הצלחה | א | ב | ג | ד | ריק | כפול | הערות'
      : 'שאלה | נכון | %הצלחה | א | ב | ג | ד | ריק | כפול'
  );

  for (const row of rows) {
    const correctLabel =
      row.rule.mode === 'dropped'
        ? '—'
        : row.rule.acceptedOptions.map((o) => HEBREW_OPTIONS[o]).join('/');
    const pctLabel = row.correctPercent === null ? '—' : `${row.correctPercent}%`;
    const cells: (string | number)[] = [
      row.questionNumber,
      correctLabel,
      pctLabel,
      row.optionCounts[0],
      row.optionCounts[1],
      row.optionCounts[2],
      row.optionCounts[3],
      row.blankCount,
      row.multipleCount,
    ];
    if (hasAnyNotes) {
      cells.push(row.notes.length > 0 ? row.notes.join(', ') : '—');
    }
    lines.push(cells.join(' | '));
  }

  return lines.join('\n');
}

function formatRawAnswersList(
  record: Pick<AnonymousScanInput, 'answers' | 'statuses'>,
  questionCount: number
): string {
  const tokens: string[] = [];
  for (let qIdx = 0; qIdx < questionCount; qIdx++) {
    const classified = classifyStudentAnswer(record, qIdx);
    if (classified.kind === 'option') {
      tokens.push(HEBREW_OPTIONS[classified.optionIndex]);
    } else if (classified.kind === 'multiple') {
      tokens.push('*');
    } else {
      tokens.push('-');
    }
  }
  return tokens.join(',');
}

/**
 * Builds a compact, strictly anonymous Hebrew plain-text quiz analysis payload
 * ready to paste into any AI alongside the teacher's quiz PDF.
 *
 * Privacy invariant: student names, IDs, record IDs, and timestamps are never read or emitted.
 */
export function buildAiAnalysisExport(
  session: AiAnalysisSessionShape,
  records: readonly StoredScanRecord[]
): string {
  if (records.length === 0) {
    return '';
  }

  const isMultiColumn = Boolean(session.answerKeys && session.answerKeys.length > 1);
  const answerKeys = isMultiColumn ? session.answerKeys! : [session.answerKey];
  const versionCount = answerKeys.length;
  const questionCount = answerKeys[0]?.length ?? session.answerKey.length;
  const quizTitle = session.title.replace(/\s+/g, ' ').trim() || 'בוחן ללא שם';

  const summary = computeClassSummary(records);
  const bands = computeScoreBands(records);

  const sections: string[] = [];

  // 1. Ready-to-use 2-line AI prompt header
  sections.push(AI_ANALYSIS_PROMPT_HEADER);

  // 2. Overall Summary
  const summaryLines = [
    'סיכום כללי:',
    `בוחן: ${quizTitle}`,
    `נבחנים: ${summary.count} | ממוצע: ${summary.average} | חציון: ${summary.median} | טווח: ${summary.min}-${summary.max}`,
    formatScoreBandsLine(bands),
  ];
  sections.push(summaryLines.join('\n'));

  // Partition records per column when multi-column
  const recordsByColumn: StoredScanRecord[][] = Array.from({ length: versionCount }, () => []);
  if (isMultiColumn) {
    for (const rec of records) {
      const vIdx = resolveRecordVersionIndex(rec, versionCount);
      recordsByColumn[vIdx]!.push(rec);
    }

    // 3. Per-Column Comparison (ONLY when > 1 column)
    const comparisonLines: string[] = ['השוואת טורים:'];
    for (let vIdx = 0; vIdx < versionCount; vIdx++) {
      const optIdx = vIdx as OptionIndex;
      const colRecords = recordsByColumn[vIdx]!;
      const colSummary = computeClassSummary(colRecords);
      const label = formatColumnLabel(optIdx);
      if (colSummary.count === 0) {
        comparisonLines.push(`- ${label}: 0 נבחנים`);
      } else {
        comparisonLines.push(
          `- ${label}: ${colSummary.count} נבחנים | ממוצע: ${colSummary.average} | חציון: ${colSummary.median} | טווח: ${colSummary.min}-${colSummary.max}`
        );
      }
    }
    sections.push(comparisonLines.join('\n'));
  }

  // 4. Pre-Computed Question & Distractor Table(s)
  if (isMultiColumn) {
    for (let vIdx = 0; vIdx < versionCount; vIdx++) {
      const optIdx = vIdx as OptionIndex;
      const colRecords = recordsByColumn[vIdx]!;
      const colKey = answerKeys[vIdx]!;
      const table = formatQuestionDistractorTable(
        `ניתוח שאלות ומסיחים - ${formatColumnLabel(optIdx)} (${colRecords.length} נבחנים):`,
        colKey,
        colRecords,
        {
          baseWeights: session.questionWeights,
          baseBonusIndices: session.bonusQuestions,
          versionAdjustments: session.questionAdjustments?.[optIdx],
        }
      );
      sections.push(table);
    }
  } else {
    const table = formatQuestionDistractorTable(
      'ניתוח שאלות ומסיחים:',
      session.answerKey,
      records,
      {
        baseWeights: session.questionWeights,
        baseBonusIndices: session.bonusQuestions,
        versionAdjustments: session.questionAdjustments?.[0],
      }
    );
    sections.push(table);
  }

  // 5. Anonymous Raw Data Block (sorted by non-PII attributes only so student name order never leaks)
  const rawEntries = records.map((rec) => {
    const vIdx = isMultiColumn ? resolveRecordVersionIndex(rec, versionCount) : (0 as OptionIndex);
    const answersStr = formatRawAnswersList(rec, questionCount);
    return {
      versionIndex: vIdx,
      scorePercent: rec.scorePercent,
      answersStr,
    };
  });

  rawEntries.sort(
    (a, b) =>
      a.versionIndex - b.versionIndex ||
      b.scorePercent - a.scorePercent ||
      a.answersStr.localeCompare(b.answersStr)
  );

  const idPadWidth = Math.max(2, String(rawEntries.length).length);
  const rawLines: string[] = [
    'נתונים גולמיים אנונימיים:',
    AI_ANALYSIS_LEGEND,
    isMultiColumn
      ? `מזהה | טור | ציון | תשובות (ש1..ש${questionCount})`
      : `מזהה | ציון | תשובות (ש1..ש${questionCount})`,
  ];

  rawEntries.forEach((entry, idx) => {
    const anonId = `S${String(idx + 1).padStart(idPadWidth, '0')}`;
    if (isMultiColumn) {
      rawLines.push(
        `${anonId} | ${HEBREW_OPTIONS[entry.versionIndex]} | ${entry.scorePercent} | ${entry.answersStr}`
      );
    } else {
      rawLines.push(`${anonId} | ${entry.scorePercent} | ${entry.answersStr}`);
    }
  });

  sections.push(rawLines.join('\n'));

  return sections.join('\n\n');
}
