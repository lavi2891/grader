import type { OptionIndex, StoredScanRecord } from '../shared/types';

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
  totalResponses: number;
  correctCount: number;
  correctPercent: number;
  /** True when correctPercent < 60% (with at least 1 scanned sheet) */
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

export type GradesSortMode = 'name_asc' | 'score_desc' | 'score_asc' | 'time_desc' | 'time_asc';

function round1(value: number): number {
  return Math.round(value * 10) / 10;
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
  records: readonly StoredScanRecord[]
): QuestionItemStats[] {
  const totalResponses = records.length;
  const questionCount = answerKey.length;
  const result: QuestionItemStats[] = [];

  for (let qIdx = 0; qIdx < questionCount; qIdx++) {
    const correctOption = Number(answerKey[qIdx]) as OptionIndex;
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
    const correctCount = optionCounts[correctOption];
    const correctPercent = optionPercents[correctOption];
    const isWeak = totalResponses > 0 && correctPercent < WEAK_QUESTION_THRESHOLD_PERCENT;

    let topDistractor: TopDistractor | null = null;
    for (const optIdx of [0, 1, 2, 3] as OptionIndex[]) {
      if (optIdx === correctOption) continue;
      const count = optionCounts[optIdx];
      if (count > 0 && (!topDistractor || count > topDistractor.count)) {
        topDistractor = {
          optionIndex: optIdx,
          count,
          percent: optionPercents[optIdx],
        };
      }
    }

    result.push({
      questionNumber: qIdx + 1,
      questionIndex: qIdx,
      correctOption,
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
 * using each student's own version answer key. Where versions disagree on the correct letter,
 * `correctOption` and `topDistractor` are set to null so teacher is guided to filter by version.
 */
export function computeMultiVersionItemAnalysis(
  answerKeys: readonly string[],
  records: readonly StoredScanRecord[]
): QuestionItemStats[] {
  if (answerKeys.length === 0) return [];
  if (answerKeys.length === 1) {
    return computeItemAnalysis(answerKeys[0]!, records);
  }

  const totalResponses = records.length;
  const questionCount = answerKeys[0]!.length;
  const result: QuestionItemStats[] = [];

  for (let qIdx = 0; qIdx < questionCount; qIdx++) {
    const optionCounts: [number, number, number, number] = [0, 0, 0, 0];
    let blankCount = 0;
    let correctCount = 0;

    for (const rec of records) {
      const vIdx =
        rec.detectedVersionIndex !== undefined &&
        rec.detectedVersionIndex >= 0 &&
        rec.detectedVersionIndex < answerKeys.length
          ? rec.detectedVersionIndex
          : 0;
      const expectedOpt = Number(answerKeys[vIdx]![qIdx]) as OptionIndex;
      const ans = qIdx < rec.answers.length ? (rec.answers[qIdx] ?? null) : null;
      if (ans === 0 || ans === 1 || ans === 2 || ans === 3) {
        optionCounts[ans] += 1;
        if (ans === expectedOpt) {
          correctCount += 1;
        }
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
    const correctPercent = toPct(correctCount);
    const isWeak = totalResponses > 0 && correctPercent < WEAK_QUESTION_THRESHOLD_PERCENT;

    const firstKeyOpt = Number(answerKeys[0]![qIdx]) as OptionIndex;
    const allVersionsSameKey = answerKeys.every((k) => Number(k[qIdx]) === firstKeyOpt);
    const correctOption: OptionIndex | null = allVersionsSameKey ? firstKeyOpt : null;

    let topDistractor: TopDistractor | null = null;
    if (correctOption !== null) {
      for (const optIdx of [0, 1, 2, 3] as OptionIndex[]) {
        if (optIdx === correctOption) continue;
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
