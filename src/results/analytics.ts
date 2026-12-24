import { resolveEffectiveQuestionRules } from '../shared/scoring';
import type {
  OptionIndex,
  QuestionAdjustment,
  QuestionAdjustmentMode,
  SessionQuestionAdjustments,
  StoredScanRecord,
} from '../shared/types';

export const WEAK_QUESTION_THRESHOLD_PERCENT = 60;

export interface ClassSummaryStats {
  count: number;
  average: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
  flaggedScansCount: number;
}

export interface TopDistractor {
  optionIndex: OptionIndex;
  count: number;
  percent: number;
}

export interface QuestionItemStats {
  /** 1-based question number */
  questionNumber: number;
  /** 0-based question index */
  questionIndex: number;
  /** Correct option index (null when aggregating multiple versions that have different keys for this question) */
  correctOption: OptionIndex | null;
  /** Effective accepted options (supports multi-answer adjustments; null when multi-version keys/rules differ) */
  acceptedOptions?: OptionIndex[] | null;
  /** Effective adjustment mode when consistent across the view ('normal' | 'dropped' | 'full_credit') */
  adjustmentMode?: QuestionAdjustmentMode;
  /** Effective point weight when consistent across the view */
  weight?: number;
  /** True when configured as a bonus question */
  isBonus?: boolean;
  totalResponses: number;
  correctCount: number;
  correctPercent: number;
  /** True when correctPercent < 60% (with at least 1 scanned sheet and not dropped/full_credit) */
  isWeak: boolean;
  /** Selection counts for [א, ב, ג, ד] */
  optionCounts: [number, number, number, number];
  /** Selection percentages (0..100) for [א, ב, ג, ד] */
  optionPercents: [number, number, number, number];
  blankCount: number;
  blankPercent: number;
  /** Most frequently chosen wrong option (helps teacher spot common misconceptions) */
  topDistractor: TopDistractor | null;
}

export interface ItemAnalysisOptions {
  baseWeights?: readonly number[];
  baseBonusIndices?: readonly number[];
  /** Single-version adjustments map (used by computeItemAnalysis) */
  versionAdjustments?: Record<number, QuestionAdjustment>;
  /** Multi-version adjustments map (used by computeMultiVersionItemAnalysis) */
  sessionAdjustments?: SessionQuestionAdjustments;
}

export type GradesSortMode = 'name_asc' | 'score_desc' | 'score_asc' | 'time_desc' | 'time_asc';

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function sameOptionLists(a: readonly OptionIndex[], b: readonly OptionIndex[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function computeClassSummary(records: readonly StoredScanRecord[]): ClassSummaryStats {
  const count = records.length;
  if (count === 0) {
    return {
      count: 0,
      average: null,
      median: null,
      min: null,
      max: null,
      flaggedScansCount: 0,
    };
  }

  const scores = records.map((r) => r.scorePercent).sort((a, b) => a - b);
  const sum = scores.reduce((acc, s) => acc + s, 0);
  const average = round1(sum / count);

  const mid = Math.floor(count / 2);
  const median =
    count % 2 === 1 ? scores[mid]! : round1((scores[mid - 1]! + scores[mid]!) / 2);

  const min = scores[0]!;
  const max = scores[count - 1]!;
  const flaggedScansCount = records.filter((r) => r.flaggedCount > 0).length;

  return {
    count,
    average,
    median,
    min,
    max,
    flaggedScansCount,
  };
}

export function computeItemAnalysis(
  answerKey: string,
  records: readonly StoredScanRecord[],
  options?: ItemAnalysisOptions
): QuestionItemStats[] {
  const totalResponses = records.length;
  const rules = resolveEffectiveQuestionRules(answerKey, {
    baseWeights: options?.baseWeights,
    baseBonusIndices: options?.baseBonusIndices,
    versionAdjustments: options?.versionAdjustments,
  });
  const result: QuestionItemStats[] = [];

  for (const rule of rules) {
    const qIdx = rule.questionIndex;
    const optionCounts: [number, number, number, number] = [0, 0, 0, 0];
    let blankCount = 0;

    for (const rec of records) {
      const ans = qIdx < rec.answers.length ? (rec.answers[qIdx] ?? null) : null;
      if (ans === 0 || ans === 1 || ans === 2 || ans === 3) {
        optionCounts[ans] += 1;
      } else {
        blankCount += 1;
      }
    }

    const toPct = (n: number) => (totalResponses > 0 ? Math.round((n / totalResponses) * 100) : 0);

    const optionPercents: [number, number, number, number] = [
      toPct(optionCounts[0]),
      toPct(optionCounts[1]),
      toPct(optionCounts[2]),
      toPct(optionCounts[3]),
    ];
    const blankPercent = toPct(blankCount);

    let correctCount = 0;
    let correctPercent = 0;
    let isWeak = false;
    let topDistractor: TopDistractor | null = null;

    if (rule.mode === 'dropped') {
      correctCount = 0;
      correctPercent = 0;
      isWeak = false;
      topDistractor = null;
    } else if (rule.mode === 'full_credit') {
      correctCount = totalResponses;
      correctPercent = totalResponses > 0 ? 100 : 0;
      isWeak = false;
      topDistractor = null;
    } else {
      for (const opt of rule.acceptedOptions) {
        correctCount += optionCounts[opt];
      }
      correctPercent = toPct(correctCount);
      isWeak = totalResponses > 0 && correctPercent < WEAK_QUESTION_THRESHOLD_PERCENT;

      for (const optIdx of [0, 1, 2, 3] as OptionIndex[]) {
        if (rule.acceptedOptions.includes(optIdx)) continue;
        const count = optionCounts[optIdx];
        if (count > 0 && (!topDistractor || count > topDistractor.count)) {
          topDistractor = {
            optionIndex: optIdx,
            count,
            percent: optionPercents[optIdx],
          };
        }
      }
    }

    result.push({
      questionNumber: qIdx + 1,
      questionIndex: qIdx,
      correctOption: rule.acceptedOptions[0] ?? rule.originalCorrectOption,
      acceptedOptions: rule.acceptedOptions,
      adjustmentMode: rule.mode,
      weight: rule.weight,
      isBonus: rule.isBonus,
      totalResponses,
      correctCount,
      correctPercent,
      isWeak,
      optionCounts,
      optionPercents,
      blankCount,
      blankPercent,
      topDistractor,
    });
  }

  return result;
}

/**
 * Computes aggregated per-question accuracy across all versions of a multi-version quiz
 * using each student's own version answer key and effective retroactive adjustments.
 * Where versions disagree on the accepted options, `correctOption`, `acceptedOptions`,
 * and `topDistractor` are set to null so teacher is guided to filter by version.
 */
export function computeMultiVersionItemAnalysis(
  answerKeys: readonly string[],
  records: readonly StoredScanRecord[],
  options?: ItemAnalysisOptions
): QuestionItemStats[] {
  if (answerKeys.length === 0) return [];
  if (answerKeys.length === 1) {
    return computeItemAnalysis(answerKeys[0]!, records, {
      baseWeights: options?.baseWeights,
      baseBonusIndices: options?.baseBonusIndices,
      versionAdjustments: options?.versionAdjustments ?? options?.sessionAdjustments?.[0],
    });
  }

  const versionRules = answerKeys.map((key, vIdx) =>
    resolveEffectiveQuestionRules(key, {
      baseWeights: options?.baseWeights,
      baseBonusIndices: options?.baseBonusIndices,
      versionAdjustments: options?.sessionAdjustments?.[vIdx as OptionIndex],
    })
  );

  const totalResponses = records.length;
  const questionCount = answerKeys[0]!.length;
  const result: QuestionItemStats[] = [];

  for (let qIdx = 0; qIdx < questionCount; qIdx++) {
    const optionCounts: [number, number, number, number] = [0, 0, 0, 0];
    let blankCount = 0;
    let correctCount = 0;
    let activeResponses = 0;

    for (const rec of records) {
      const vIdx =
        rec.detectedVersionIndex !== undefined &&
        rec.detectedVersionIndex >= 0 &&
        rec.detectedVersionIndex < answerKeys.length
          ? rec.detectedVersionIndex
          : 0;
      const rule = versionRules[vIdx]![qIdx]!;
      const ans = qIdx < rec.answers.length ? (rec.answers[qIdx] ?? null) : null;
      if (ans === 0 || ans === 1 || ans === 2 || ans === 3) {
        optionCounts[ans] += 1;
      } else {
        blankCount += 1;
      }

      if (rule.mode === 'dropped') {
        continue;
      }
      activeResponses += 1;
      if (rule.mode === 'full_credit') {
        correctCount += 1;
      } else if (ans !== null && rule.acceptedOptions.includes(ans)) {
        correctCount += 1;
      }
    }

    const toPct = (n: number, denom = totalResponses) =>
      denom > 0 ? Math.round((n / denom) * 100) : 0;

    const optionPercents: [number, number, number, number] = [
      toPct(optionCounts[0]),
      toPct(optionCounts[1]),
      toPct(optionCounts[2]),
      toPct(optionCounts[3]),
    ];
    const blankPercent = toPct(blankCount);

    const firstRule = versionRules[0]![qIdx]!;
    const allDropped = versionRules.every((vr) => vr[qIdx]!.mode === 'dropped');
    const allFullCredit = versionRules.every((vr) => vr[qIdx]!.mode === 'full_credit');
    const allSameMode = versionRules.every((vr) => vr[qIdx]!.mode === firstRule.mode);
    const allSameAccepted = versionRules.every((vr) =>
      sameOptionLists(vr[qIdx]!.acceptedOptions, firstRule.acceptedOptions)
    );
    const allSameWeight = versionRules.every((vr) => vr[qIdx]!.weight === firstRule.weight);
    const allSameBonus = versionRules.every((vr) => vr[qIdx]!.isBonus === firstRule.isBonus);

    const correctPercent = allDropped
      ? 0
      : allFullCredit
        ? totalResponses > 0
          ? 100
          : 0
        : toPct(correctCount, activeResponses);
    const isWeak =
      !allDropped &&
      !allFullCredit &&
      activeResponses > 0 &&
      correctPercent < WEAK_QUESTION_THRESHOLD_PERCENT;

    const acceptedOptions: OptionIndex[] | null = allSameAccepted
      ? firstRule.acceptedOptions
      : null;
    const correctOption: OptionIndex | null = acceptedOptions ? acceptedOptions[0]! : null;

    let topDistractor: TopDistractor | null = null;
    if (!allDropped && !allFullCredit && acceptedOptions !== null) {
      for (const optIdx of [0, 1, 2, 3] as OptionIndex[]) {
        if (acceptedOptions.includes(optIdx)) continue;
        const count = optionCounts[optIdx];
        if (count > 0 && (!topDistractor || count > topDistractor.count)) {
          topDistractor = {
            optionIndex: optIdx,
            count,
            percent: optionPercents[optIdx],
          };
        }
      }
    }

    result.push({
      questionNumber: qIdx + 1,
      questionIndex: qIdx,
      correctOption,
      acceptedOptions,
      adjustmentMode: allSameMode ? firstRule.mode : undefined,
      weight: allSameWeight ? firstRule.weight : undefined,
      isBonus: allSameBonus ? firstRule.isBonus : undefined,
      totalResponses,
      correctCount,
      correctPercent,
      isWeak,
      optionCounts,
      optionPercents,
      blankCount,
      blankPercent,
      topDistractor,
    });
  }

  return result;
}

export function sortScanRecords(
  records: readonly StoredScanRecord[],
  mode: GradesSortMode
): StoredScanRecord[] {
  const copy = [...records];
  const cmpNameHe = (a: StoredScanRecord, b: StoredScanRecord) =>
    a.studentName.localeCompare(b.studentName, 'he', { numeric: true, sensitivity: 'base' });

  switch (mode) {
    case 'name_asc':
      return copy.sort((a, b) => cmpNameHe(a, b) || a.scannedAt - b.scannedAt);
    case 'score_desc':
      return copy.sort((a, b) => b.scorePercent - a.scorePercent || cmpNameHe(a, b));
    case 'score_asc':
      return copy.sort((a, b) => a.scorePercent - b.scorePercent || cmpNameHe(a, b));
    case 'time_desc':
      return copy.sort((a, b) => b.scannedAt - a.scannedAt);
    case 'time_asc':
      return copy.sort((a, b) => a.scannedAt - b.scannedAt);
  }
}
