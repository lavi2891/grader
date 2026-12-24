import { compactKeyToAnswers } from '../shared/answerKey';
import {
  SHEET_LAYOUT,
  getBubbleWarpPx,
  getVersionBubbleWarpPx,
} from '../shared/sheetLayout';
import {
  HEBREW_OPTIONS,
  type BubbleScore,
  type ManualReviewReason,
  type OptionIndex,
  type QuestionResult,
  type QuestionStatus,
  type VersionDetectionResult,
  type VersionReviewReason,
} from '../shared/types';
import type { OpenCv } from './opencvLoader';

export const OMR_THRESHOLDS = {
  /** Clearly solid inked bubble (pen or heavy pencil typically scores 0.45..0.95) */
  fillThreshold: 0.42,
  /**
   * Moderate scribble threshold for the Single-Clear-Mark Dominance Rule:
   * a fast pencil zigzag (~25–35% stroke coverage) with 3 clean empty bubbles
   * typically scores 0.16..0.38.
   */
  scribbleThreshold: 0.15,
  /**
   * Clean empty bubble noise-floor ceiling.
   * Rows whose highest bubble is below this are classified as cleanly blank.
   */
  blankThreshold: 0.075,
  /**
   * Maximum fillScore for the 2nd-highest bubble to count as cleanly empty
   * under the Single-Clear-Mark Dominance Rule.
   */
  cleanSecondMax: 0.08,
  /** Minimum contrast ratio (top1 / top2) for Single-Clear-Mark Dominance */
  dominanceRatio: 2.5,
  /** Minimum absolute fillScore gap (top1 - top2) for Single-Clear-Mark Dominance */
  dominanceGap: 0.1,
  /** Second bubble above this alongside a clearly marked bubble => multiple marks */
  multiMarkThreshold: 0.2,
  /** Minimum fillScore separation between top-1 and top-2 when not in clean-single-mark mode */
  marginThreshold: 0.15,
  /**
   * Minimum relative contrast ratio `(bgMean - pixel) / Math.max(bgMean, minBgLuminance)`
   * for a pixel inside a bubble to count toward `darkFraction`.
   */
  darkPixelContrastRatio: 0.18,
  /** Floor on local paper luminance denominator to prevent noise amplification in near-black regions */
  minBgLuminance: 40,
} as const;

const OPTION_INDICES: readonly OptionIndex[] = [0, 1, 2, 3];

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function isSingleClearMarkDominant(top1Score: number, top2Score: number): boolean {
  return (
    top1Score >= OMR_THRESHOLDS.scribbleThreshold &&
    top2Score <= OMR_THRESHOLDS.cleanSecondMax &&
    top1Score - top2Score >= OMR_THRESHOLDS.dominanceGap &&
    top1Score >= top2Score * OMR_THRESHOLDS.dominanceRatio
  );
}

function sampleSingleBubble(
  grayData: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  optionIndex: OptionIndex
): BubbleScore {
  const r = SHEET_LAYOUT.bubbleRadiusWarpPx;
  const rInner = r * SHEET_LAYOUT.innerSampleRatio;
  const rInnerSq = rInner * rInner;

  const rBgIn = r * SHEET_LAYOUT.bgRingInnerRatio;
  const rBgOut = r * SHEET_LAYOUT.bgRingOuterRatio;
  const rBgInSq = rBgIn * rBgIn;
  const rBgOutSq = rBgOut * rBgOut;

  // 1. Sample local white-paper annulus around bubble to normalize uneven lighting/shadows
  const bx0 = Math.max(0, Math.floor(cx - rBgOut));
  const bx1 = Math.min(width - 1, Math.ceil(cx + rBgOut));
  const by0 = Math.max(0, Math.floor(cy - rBgOut));
  const by1 = Math.min(height - 1, Math.ceil(cy + rBgOut));

  const bgSamples: number[] = [];
  for (let y = by0; y <= by1; y += 2) {
    const dy = y - cy;
    const dySq = dy * dy;
    const rowOff = y * width;
    for (let x = bx0; x <= bx1; x += 2) {
      const dx = x - cx;
      const distSq = dx * dx + dySq;
      if (distSq >= rBgInSq && distSq <= rBgOutSq) {
        bgSamples.push(grayData[rowOff + x]!);
      }
    }
  }

  let bgMean = 240;
  if (bgSamples.length > 0) {
    bgSamples.sort((a, b) => a - b);
    // 75th percentile ignores any stray ink or nearby printed text touching one side of the ring
    bgMean = bgSamples[Math.floor(bgSamples.length * 0.75)]!;
  }

  // 2. Sample strictly inside the pure #FFFFFF bubble interior (excluding #888888 border ring)
  const ix0 = Math.max(0, Math.floor(cx - rInner));
  const ix1 = Math.min(width - 1, Math.ceil(cx + rInner));
  const iy0 = Math.max(0, Math.floor(cy - rInner));
  const iy1 = Math.min(height - 1, Math.ceil(cy + rInner));

  // Scale both the per-pixel dark cutoff and mean darkness proportionally to local paper luminance:
  // a pixel counts as dark iff (bgMean - val) / Math.max(bgMean, minBgLuminance) > darkPixelContrastRatio.
  const effectiveBg = Math.max(bgMean, OMR_THRESHOLDS.minBgLuminance);
  const darkCutoff = bgMean - effectiveBg * OMR_THRESHOLDS.darkPixelContrastRatio;
  let innerSum = 0;
  let innerCount = 0;
  let darkCount = 0;

  for (let y = iy0; y <= iy1; y++) {
    const dy = y - cy;
    const dySq = dy * dy;
    const rowOff = y * width;
    for (let x = ix0; x <= ix1; x++) {
      const dx = x - cx;
      if (dx * dx + dySq <= rInnerSq) {
        const val = grayData[rowOff + x]!;
        innerSum += val;
        innerCount++;
        if (val < darkCutoff) {
          darkCount++;
        }
      }
    }
  }

  const innerMean = innerCount > 0 ? innerSum / innerCount : bgMean;
  const darkFraction = innerCount > 0 ? darkCount / innerCount : 0;
  const normalizedDarkness = clamp01((bgMean - innerMean) / effectiveBg);
  const fillScore = clamp01(0.55 * darkFraction + 0.45 * normalizedDarkness);

  return {
    optionIndex,
    fillScore,
    innerMean,
    bgMean,
    darkFraction,
  };
}

export function classifyQuestion(
  questionIndex: number,
  correctOption: OptionIndex,
  scores: [BubbleScore, BubbleScore, BubbleScore, BubbleScore]
): QuestionResult {
  const questionNumber = questionIndex + 1;
  const sorted = [...scores].sort((a, b) => b.fillScore - a.fillScore);
  const top1 = sorted[0]!;
  const top2 = sorted[1]!;
  const top1Score = top1.fillScore;
  const top2Score = top2.fillScore;

  let detectedOption: OptionIndex | null = null;
  let status: QuestionStatus;
  let needsReview = false;
  let reviewReason: ManualReviewReason | undefined;
  let reviewMessageHe: string | undefined;

  if (top1Score < OMR_THRESHOLDS.blankThreshold) {
    // Cleanly unanswered (all 4 bubbles near pure-white paper noise floor)
    detectedOption = null;
    status = 'blank';
  } else if (
    top1Score >= OMR_THRESHOLDS.scribbleThreshold &&
    top2Score >= OMR_THRESHOLDS.multiMarkThreshold
  ) {
    // Two or more bubbles clearly marked (solid ink or pencil scribbles)
    detectedOption = null;
    status = 'uncertain';
    needsReview = true;
    reviewReason = 'multiple_marks';
    reviewMessageHe = `שאלה ${questionNumber} לבדיקה ידנית — זוהה סימון כפול`;
  } else if (top1Score >= OMR_THRESHOLDS.fillThreshold) {
    // Solid primary mark; verify decisive separation from #2
    if (top1Score - top2Score < OMR_THRESHOLDS.marginThreshold) {
      detectedOption = top1.optionIndex;
      status = 'uncertain';
      needsReview = true;
      reviewReason = 'ambiguous_mark';
      reviewMessageHe = `שאלה ${questionNumber} לבדיקה ידנית — הפרש נמוך בין שתי תשובות`;
    } else {
      detectedOption = top1.optionIndex;
      status = detectedOption === correctOption ? 'correct' : 'wrong';
    }
  } else if (isSingleClearMarkDominant(top1Score, top2Score)) {
    // Single-Clear-Mark Dominance Rule:
    // Fast pencil scribble/zigzag clearly dominates 3 clean empty bubbles -> grade confidently
    detectedOption = top1.optionIndex;
    status = detectedOption === correctOption ? 'correct' : 'wrong';
  } else if (top1Score >= OMR_THRESHOLDS.scribbleThreshold) {
    // Primary bubble is marked, but #2 is not cleanly empty or contrast is inconclusive
    detectedOption = top1.optionIndex;
    status = 'uncertain';
    needsReview = true;
    reviewReason = 'ambiguous_mark';
    reviewMessageHe = `שאלה ${questionNumber} לבדיקה ידנית — הפרש נמוך בין שתי תשובות`;
  } else {
    // Very faint single smudge or partial erasure (between blankThreshold and scribbleThreshold)
    detectedOption = top1.optionIndex;
    status = 'uncertain';
    needsReview = true;
    reviewReason = 'faint_mark';
    reviewMessageHe = `שאלה ${questionNumber} לבדיקה ידנית — סימון חלש או חלקי`;
  }

  return {
    questionNumber,
    questionIndex,
    correctOption,
    detectedOption,
    status,
    needsReview,
    reviewReason,
    reviewMessageHe,
    bubbleScores: scores,
  };
}

/**
 * Classifies the multi-version selection row (א, ב, ג, ד) using the exact same
 * illumination-invariant Single-Clear-Mark Dominance logic as question rows.
 * Any blank, double-marked, faint, ambiguous, or out-of-range mark sets needsReview=true.
 */
export function classifyVersionRow(
  versionCount: number,
  scores: [BubbleScore, BubbleScore, BubbleScore, BubbleScore]
): VersionDetectionResult {
  const sorted = [...scores].sort((a, b) => b.fillScore - a.fillScore);
  const top1 = sorted[0]!;
  const top2 = sorted[1]!;
  const top1Score = top1.fillScore;
  const top2Score = top2.fillScore;

  let detectedVersionIndex: OptionIndex | null = null;
  let needsReview = false;
  let reviewReason: VersionReviewReason | undefined;
  let reviewMessageHe: string | undefined;

  const acceptCandidate = (candidate: OptionIndex) => {
    if (candidate >= versionCount) {
      detectedVersionIndex = null;
      needsReview = true;
      reviewReason = 'version_out_of_range';
      reviewMessageHe = `סומן טור ${HEBREW_OPTIONS[candidate]} שאינו קיים במבחן (${versionCount} טורים) — יש לבחור טור ידנית`;
    } else {
      detectedVersionIndex = candidate;
      needsReview = false;
    }
  };

  if (top1Score < OMR_THRESHOLDS.blankThreshold) {
    detectedVersionIndex = null;
    needsReview = true;
    reviewReason = 'version_blank';
    reviewMessageHe = 'לא זוהה סימון טור על הדף — יש לבחור טור ידנית';
  } else if (
    top1Score >= OMR_THRESHOLDS.scribbleThreshold &&
    top2Score >= OMR_THRESHOLDS.multiMarkThreshold
  ) {
    detectedVersionIndex = null;
    needsReview = true;
    reviewReason = 'version_multiple_marks';
    reviewMessageHe = 'זוהה סימון כפול בשורת הטור — יש לבחור טור ידנית';
  } else if (top1Score >= OMR_THRESHOLDS.fillThreshold) {
    if (top1Score - top2Score < OMR_THRESHOLDS.marginThreshold) {
      detectedVersionIndex = null;
      needsReview = true;
      reviewReason = 'version_ambiguous';
      reviewMessageHe = 'סימון טור לא ברור — יש לבחור טור ידנית';
    } else {
      acceptCandidate(top1.optionIndex);
    }
  } else if (isSingleClearMarkDominant(top1Score, top2Score)) {
    acceptCandidate(top1.optionIndex);
  } else if (top1Score >= OMR_THRESHOLDS.scribbleThreshold) {
    detectedVersionIndex = null;
    needsReview = true;
    reviewReason = 'version_ambiguous';
    reviewMessageHe = 'סימון טור לא ברור — יש לבחור טור ידנית';
  } else {
    detectedVersionIndex = null;
    needsReview = true;
    reviewReason = 'version_faint_mark';
    reviewMessageHe = 'סימון טור חלש או חלקי — יש לבחור טור ידנית';
  }

  return {
    versionCount,
    detectedVersionIndex,
    needsReview,
    reviewReason,
    reviewMessageHe,
    bubbleScores: scores,
  };
}

export function gradeScoresWithAnswerKey(
  questionScores: readonly [BubbleScore, BubbleScore, BubbleScore, BubbleScore][],
  compactAnswerKey: string
): QuestionResult[] {
  const answers = compactKeyToAnswers(compactAnswerKey);
  const count = Math.min(answers.length, questionScores.length);
  const results: QuestionResult[] = [];
  for (let qIdx = 0; qIdx < count; qIdx++) {
    results.push(classifyQuestion(qIdx, answers[qIdx]!, questionScores[qIdx]!));
  }
  return results;
}

export interface SheetBubbleSamples {
  questionScores: [BubbleScore, BubbleScore, BubbleScore, BubbleScore][];
  versionDetection?: VersionDetectionResult;
}

/**
 * Performs a single grayscale + Gaussian blur OpenCV pass (strict try/finally WASM cleanup)
 * to sample all active question bubbles and, when versionCount > 1, the versionRow bubbles.
 */
export function readSheetBubbles(
  cv: OpenCv,
  orientedRgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: { questionCount: number; versionCount?: number }
): SheetBubbleSamples {
  const srcRgba = new cv.Mat(height, width, cv.CV_8UC4);
  const gray = new cv.Mat();
  const blurred = new cv.Mat();

  try {
    srcRgba.data.set(orientedRgba);
    cv.cvtColor(srcRgba, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blurred, new cv.Size(3, 3), 0);

    const grayBytes = blurred.data;
    let versionDetection: VersionDetectionResult | undefined;

    if (options.versionCount && options.versionCount > 1) {
      const versionScores = OPTION_INDICES.map((vIdx) => {
        const pt = getVersionBubbleWarpPx(vIdx);
        return sampleSingleBubble(grayBytes, width, height, pt.x, pt.y, vIdx);
      }) as [BubbleScore, BubbleScore, BubbleScore, BubbleScore];
      versionDetection = classifyVersionRow(options.versionCount, versionScores);
    }

    const questionScores: [BubbleScore, BubbleScore, BubbleScore, BubbleScore][] = [];
    for (let qIdx = 0; qIdx < options.questionCount; qIdx++) {
      const scores = OPTION_INDICES.map((optIdx) => {
        const pt = getBubbleWarpPx(qIdx, optIdx);
        return sampleSingleBubble(grayBytes, width, height, pt.x, pt.y, optIdx);
      }) as [BubbleScore, BubbleScore, BubbleScore, BubbleScore];
      questionScores.push(scores);
    }

    return { questionScores, versionDetection };
  } finally {
    srcRgba.delete();
    gray.delete();
    blurred.delete();
  }
}

/**
 * Samples every active question's 4 pure-white bubbles from the oriented canonical warp
 * using coordinates derived exclusively from SHEET_LAYOUT, and classifies each question.
 */
export function readAndGradeBubbles(
  cv: OpenCv,
  orientedRgba: Uint8ClampedArray,
  width: number,
  height: number,
  compactAnswerKey: string
): QuestionResult[] {
  const answers = compactKeyToAnswers(compactAnswerKey);
  const { questionScores } = readSheetBubbles(cv, orientedRgba, width, height, {
    questionCount: answers.length,
  });
  return gradeScoresWithAnswerKey(questionScores, compactAnswerKey);
}
