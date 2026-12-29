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

export const ALIGNMENT_SANITY_THRESHOLDS = {
  /** Number of angular rays sampled around each checked bubble's printed #888888 ring */
  ringAngles: 16,
  /** Radial search half-width around bubbleRadiusWarpPx (+/- 3.5 px ≈ +/- 0.44 mm) */
  ringBandHalfWidthPx: 3.5,
  /** Minimum relative contrast `(bgMean - ringMin) / Math.max(bgMean, minBgLuminance)` for a ring hit */
  ringContrastRatio: 0.09,
  /** Minimum fraction of angular samples around a bubble that must hit the printed ring (10/16) */
  minRingAngleHitFraction: 0.625,
  /** Minimum fraction of sampled bubbles whose printed #888888 ring must be confirmed */
  minMatchedBubbleRatio: 0.65,
  /** Minimum median grayscale luminance of expected pure-white margin strips */
  minWhiteMarginLuminance: 85,
  /** Grayscale ceiling below which a margin pixel counts as dark occlusion/ink (tolerates cast shadows) */
  marginDarkPixelMaxGray: 75,
  /** Maximum fraction of dark-occluded pixels allowed inside a white margin strip */
  maxMarginDarkFraction: 0.2,
  /** Minimum number of the 4 margin strips that must pass luminance & cleanliness checks */
  minValidMarginStrips: 3,
} as const;

export interface AlignmentSanityResult {
  ok: boolean;
  ringMatchRatio: number;
  matchedBubbles: number;
  checkedBubbles: number;
  validMarginStrips: number;
  medianMarginLuminance: number;
  reason?: 'rings_misaligned' | 'margins_invalid';
}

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

function sampleLocalBackgroundLuminance(
  grayData: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number
): number {
  const r = SHEET_LAYOUT.bubbleRadiusWarpPx;
  const rBgIn = r * SHEET_LAYOUT.bgRingInnerRatio;
  const rBgOut = r * SHEET_LAYOUT.bgRingOuterRatio;
  const rBgInSq = rBgIn * rBgIn;
  const rBgOutSq = rBgOut * rBgOut;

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

  if (bgSamples.length === 0) return 240;
  bgSamples.sort((a, b) => a - b);
  // 75th percentile ignores any stray ink or nearby printed text touching one side of the ring
  return bgSamples[Math.floor(bgSamples.length * 0.75)]!;
}

function selectSanityCheckQuestionIndices(questionCount: number): number[] {
  const clamped = Math.max(1, Math.min(SHEET_LAYOUT.maxQuestions, questionCount));
  const picked = new Set<number>();

  // Column 0 (Right side): first, middle, last active row
  const col0Last = Math.min(clamped, SHEET_LAYOUT.rowsPerColumn) - 1;
  picked.add(0);
  picked.add(Math.floor(col0Last / 2));
  picked.add(col0Last);

  // Column 1 (Left side, when > 15 questions): first, middle, last active row
  if (clamped > SHEET_LAYOUT.rowsPerColumn) {
    const col1First = SHEET_LAYOUT.rowsPerColumn;
    const col1Last = clamped - 1;
    picked.add(col1First);
    picked.add(Math.floor((col1First + col1Last) / 2));
    picked.add(col1Last);
  }

  return Array.from(picked).sort((a, b) => a - b);
}

function measureBubbleRingHitFraction(
  grayData: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  bgMean: number
): number {
  const r = SHEET_LAYOUT.bubbleRadiusWarpPx;
  const halfBand = ALIGNMENT_SANITY_THRESHOLDS.ringBandHalfWidthPx;
  const angles = ALIGNMENT_SANITY_THRESHOLDS.ringAngles;
  const effectiveBg = Math.max(bgMean, OMR_THRESHOLDS.minBgLuminance);
  const ringCutoff = bgMean - effectiveBg * ALIGNMENT_SANITY_THRESHOLDS.ringContrastRatio;

  let hits = 0;
  for (let a = 0; a < angles; a++) {
    const theta = (2 * Math.PI * a) / angles;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    let minVal = 255;
    for (let dr = -halfBand; dr <= halfBand; dr += 1) {
      const px = Math.round(cx + (r + dr) * cosT);
      const py = Math.round(cy + (r + dr) * sinT);
      if (px < 0 || px >= width || py < 0 || py >= height) continue;
      const val = grayData[py * width + px]!;
      if (val < minVal) minVal = val;
    }

    if (minVal < ringCutoff) {
      hits++;
    }
  }

  return hits / angles;
}

function sampleRectStripLuminance(
  grayData: Uint8Array,
  width: number,
  height: number,
  x0Px: number,
  y0Px: number,
  x1Px: number,
  y1Px: number
): { median: number; darkFraction: number } {
  const ix0 = Math.max(0, Math.floor(x0Px));
  const ix1 = Math.min(width - 1, Math.ceil(x1Px));
  const iy0 = Math.max(0, Math.floor(y0Px));
  const iy1 = Math.min(height - 1, Math.ceil(y1Px));

  const samples: number[] = [];
  for (let y = iy0; y <= iy1; y += 3) {
    const rowOff = y * width;
    for (let x = ix0; x <= ix1; x += 3) {
      samples.push(grayData[rowOff + x]!);
    }
  }

  if (samples.length === 0) {
    return { median: 0, darkFraction: 1 };
  }

  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length * 0.5)]!;
  const darkCutoff = Math.min(
    ALIGNMENT_SANITY_THRESHOLDS.marginDarkPixelMaxGray,
    median * 0.48
  );
  let darkCount = 0;
  for (const v of samples) {
    if (v < darkCutoff) darkCount++;
  }

  return {
    median,
    darkFraction: darkCount / samples.length,
  };
}

/**
 * Post-warp alignment sanity check executed before trusting OMR bubble scores:
 * 1. Verifies that expected pure-white margin strips (derived exclusively from SHEET_LAYOUT)
 *    have paper-like luminance and are not occluded by dark desk/folds/mis-cropped borders.
 * 2. Samples a distributed subset of expected bubble positions to confirm the printed `#888888`
 *    circle rings actually exist around the expected centers (catching shifted, curled, or
 *    mis-warped sheets before silently outputting blank/wrong grades).
 */
export function verifyPostWarpAlignment(
  grayData: Uint8Array,
  width: number,
  height: number,
  questionCount: number
): AlignmentSanityResult {
  const px = SHEET_LAYOUT.warpPxPerMm;
  const fidHalf = SHEET_LAYOUT.fiducialHalfMm;
  const frameW = SHEET_LAYOUT.frameMm.w;
  const frameH = SHEET_LAYOUT.frameMm.h;

  // 4 guaranteed empty white-paper margin strips derived strictly from SHEET_LAYOUT
  const topY = SHEET_LAYOUT.qrFrameMm.y / 2;
  const bottomY = (SHEET_LAYOUT.columnSeparatorFrameMm.y2 + (frameH - fidHalf)) / 2;
  const leftX = (fidHalf + SHEET_LAYOUT.columns[1].colLeftFrameMm) / 2;
  const rightX = (SHEET_LAYOUT.columns[0].colRightFrameMm + (frameW - fidHalf)) / 2;

  const marginStrips = [
    // Top white margin (above QR & header, between TL & TR fiducials)
    sampleRectStripLuminance(
      grayData,
      width,
      height,
      (fidHalf + 20) * px,
      (topY - 1.5) * px,
      (frameW - fidHalf - 20) * px,
      (topY + 1.5) * px
    ),
    // Bottom white margin (below bubble grid & column separator, between BL & BR fiducials)
    sampleRectStripLuminance(
      grayData,
      width,
      height,
      (fidHalf + 20) * px,
      (bottomY - 1.5) * px,
      (frameW - fidHalf - 20) * px,
      (bottomY + 1.5) * px
    ),
    // Left white margin (strictly between TL/BL fiducials and Column 1)
    sampleRectStripLuminance(
      grayData,
      width,
      height,
      (leftX - 1.2) * px,
      SHEET_LAYOUT.firstRowYFrameMm * px,
      (leftX + 1.2) * px,
      SHEET_LAYOUT.columnSeparatorFrameMm.y2 * px
    ),
    // Right white margin (strictly between Column 0 and TR/BR fiducials)
    sampleRectStripLuminance(
      grayData,
      width,
      height,
      (rightX - 1.2) * px,
      SHEET_LAYOUT.firstRowYFrameMm * px,
      (rightX + 1.2) * px,
      SHEET_LAYOUT.columnSeparatorFrameMm.y2 * px
    ),
  ];

  let validMarginStrips = 0;
  const stripMedians: number[] = [];
  for (const strip of marginStrips) {
    stripMedians.push(strip.median);
    if (
      strip.median >= ALIGNMENT_SANITY_THRESHOLDS.minWhiteMarginLuminance &&
      strip.darkFraction <= ALIGNMENT_SANITY_THRESHOLDS.maxMarginDarkFraction
    ) {
      validMarginStrips++;
    }
  }
  stripMedians.sort((a, b) => a - b);
  const medianMarginLuminance =
    (stripMedians[1]! + stripMedians[2]!) / 2;

  // Sample distributed expected bubble centers and verify printed #888888 circle rings
  const checkRows = selectSanityCheckQuestionIndices(questionCount);
  let checkedBubbles = 0;
  let matchedBubbles = 0;

  for (const qIdx of checkRows) {
    for (const optIdx of OPTION_INDICES) {
      const pt = getBubbleWarpPx(qIdx, optIdx);
      const bgMean = sampleLocalBackgroundLuminance(grayData, width, height, pt.x, pt.y);
      const hitFrac = measureBubbleRingHitFraction(grayData, width, height, pt.x, pt.y, bgMean);
      checkedBubbles++;
      if (hitFrac >= ALIGNMENT_SANITY_THRESHOLDS.minRingAngleHitFraction) {
        matchedBubbles++;
      }
    }
  }

  const ringMatchRatio = checkedBubbles > 0 ? matchedBubbles / checkedBubbles : 0;

  if (validMarginStrips < ALIGNMENT_SANITY_THRESHOLDS.minValidMarginStrips) {
    return {
      ok: false,
      ringMatchRatio,
      matchedBubbles,
      checkedBubbles,
      validMarginStrips,
      medianMarginLuminance,
      reason: 'margins_invalid',
    };
  }

  if (ringMatchRatio < ALIGNMENT_SANITY_THRESHOLDS.minMatchedBubbleRatio) {
    return {
      ok: false,
      ringMatchRatio,
      matchedBubbles,
      checkedBubbles,
      validMarginStrips,
      medianMarginLuminance,
      reason: 'rings_misaligned',
    };
  }

  return {
    ok: true,
    ringMatchRatio,
    matchedBubbles,
    checkedBubbles,
    validMarginStrips,
    medianMarginLuminance,
  };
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

  // 1. Sample local white-paper annulus around bubble to normalize uneven lighting/shadows
  const bgMean = sampleLocalBackgroundLuminance(grayData, width, height, cx, cy);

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
    const alignmentSanity = verifyPostWarpAlignment(
      grayBytes,
      width,
      height,
      options.questionCount
    );
    if (!alignmentSanity.ok) {
      throw new Error(
        'זוהתה אי-התאמה ביישור הדף (דף מקופל, עקום או פינה לא מדויקת) — יש ליישר את הדף על שולחן ולסרוק שוב.'
      );
    }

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
