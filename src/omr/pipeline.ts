import {
  getPayloadKeyForVersion,
  getPayloadQuestionCount,
  getPayloadVersionCount,
  isMultiVersionPayload,
} from '../shared/qrCodec';
import { gradeAnswersWithRules, resolveEffectiveQuestionRules } from '../shared/scoring';
import type {
  OptionIndex,
  QuestionAdjustment,
  QuestionResult,
  ScanResult,
} from '../shared/types';
import { gradeScoresWithAnswerKey, readSheetBubbles } from './bubbleReader';
import { detectFiducialsAndWarp } from './fiducials';
import { loadOpenCv, type RawRgbaImage } from './opencvLoader';
import { scanWarpedQr } from './qrScanner';

export type ManualOverrides = Record<number, OptionIndex | null>;

export interface GradingRuleContext {
  baseWeights?: readonly number[];
  baseBonusIndices?: readonly number[];
  versionAdjustments?: Record<number, QuestionAdjustment>;
}

export interface GradedScanSummary {
  questions: QuestionResult[];
  correctCount: number;
  totalCount: number;
  earnedPoints: number;
  baseMaxPoints: number;
  bonusMaxPoints: number;
  scorePercent: number;
  flaggedCount: number;
}

function makeImageData(
  data: Uint8ClampedArray,
  width: number,
  height: number
): ImageData {
  if (typeof ImageData !== 'undefined') {
    const copy = new Uint8ClampedArray(data.length);
    copy.set(data);
    return new ImageData(copy, width, height);
  }
  return {
    data,
    width,
    height,
    colorSpace: 'srgb',
  } as ImageData;
}

export function applyManualOverrides(
  baseQuestions: readonly QuestionResult[],
  overrides: ManualOverrides,
  context?: GradingRuleContext
): GradedScanSummary {
  const answerKey = baseQuestions.map((q) => String(q.correctOption)).join('');
  const rules = resolveEffectiveQuestionRules(answerKey, context);

  const finalAnswers: (OptionIndex | null)[] = [];
  const uncertainIndices = new Set<number>();

  for (let i = 0; i < baseQuestions.length; i++) {
    const q = baseQuestions[i]!;
    const hasOverride = Object.prototype.hasOwnProperty.call(overrides, q.questionIndex);
    if (hasOverride) {
      finalAnswers.push(overrides[q.questionIndex] ?? null);
    } else {
      finalAnswers.push(q.detectedOption);
      if (q.needsReview) {
        uncertainIndices.add(i);
      }
    }
  }

  const graded = gradeAnswersWithRules(answerKey, finalAnswers, {
    baseWeights: context?.baseWeights,
    baseBonusIndices: context?.baseBonusIndices,
    versionAdjustments: context?.versionAdjustments,
    uncertainIndices: uncertainIndices.size > 0 ? uncertainIndices : undefined,
  });

  const questions: QuestionResult[] = baseQuestions.map((q, idx) => {
    const rule = rules[idx]!;
    const status = graded.statuses[idx]!;
    const stillNeedsReview = status === 'uncertain';

    return {
      ...q,
      acceptedOptions: rule.acceptedOptions,
      weight: rule.weight,
      isBonus: rule.isBonus,
      adjustmentMode: rule.mode,
      detectedOption: graded.answers[idx] ?? null,
      status,
      needsReview: stillNeedsReview,
      reviewReason: stillNeedsReview ? q.reviewReason : undefined,
      reviewMessageHe: stillNeedsReview ? q.reviewMessageHe : undefined,
    };
  });

  return {
    questions,
    correctCount: graded.correctCount,
    totalCount: graded.totalCount,
    earnedPoints: graded.earnedPoints,
    baseMaxPoints: graded.baseMaxPoints,
    bonusMaxPoints: graded.bonusMaxPoints,
    scorePercent: graded.scorePercent,
    flaggedCount: graded.flaggedCount,
  };
}

/**
 * Immediately re-grades an already-sampled scan against a selected version key (0..3)
 * and re-applies any teacher manual per-question overrides + QR weights/bonus + retroactive adjustments
 * without re-running OpenCV.
 */
export function regradeScanForVersion(
  scan: Pick<ScanResult, 'payload' | 'questions'>,
  versionIndex: OptionIndex,
  overrides: ManualOverrides = {},
  versionAdjustments?: Record<number, QuestionAdjustment>
): GradedScanSummary {
  const answerKey = getPayloadKeyForVersion(scan.payload, versionIndex);
  if (!answerKey) {
    throw new RangeError(`טור ${versionIndex + 1} אינו קיים במבחן זה.`);
  }

  const regradedBase = gradeScoresWithAnswerKey(
    scan.questions.map((q) => q.bubbleScores),
    answerKey
  );
  return applyManualOverrides(regradedBase, overrides, {
    baseWeights: scan.payload.w,
    baseBonusIndices: scan.payload.b,
    versionAdjustments,
  });
}

/**
 * Full 100% classical client-side OMR grading pipeline:
 * 1. Detect 4 solid black corner fiducials & perspective-warp to canonical A4 frame
 * 2. Crop QR ROI -> jsQR decode -> decrypt GR1 payload (auto-handles 180° rotation)
 * 3. Sample versionRow (if multi-version) + all active bubbles from sheetLayout.ts -> grade & flag
 */
export async function gradeAnswerSheetImage(input: RawRgbaImage): Promise<ScanResult> {
  const { cv } = await loadOpenCv();
  const warped = detectFiducialsAndWarp(cv, input);
  const qr = await scanWarpedQr(cv, warped.warpedRgba, warped.width, warped.height);

  const multiVersion = isMultiVersionPayload(qr.payload);
  const versionCount = getPayloadVersionCount(qr.payload);
  const questionCount = getPayloadQuestionCount(qr.payload);

  const { questionScores, versionDetection } = readSheetBubbles(
    cv,
    qr.orientedRgba,
    warped.width,
    warped.height,
    {
      questionCount,
      versionCount: multiVersion ? versionCount : undefined,
    }
  );

  const activeKey = multiVersion
    ? (versionDetection &&
      !versionDetection.needsReview &&
      versionDetection.detectedVersionIndex !== null
        ? qr.payload.ks![versionDetection.detectedVersionIndex]!
        : qr.payload.ks![0]!)
    : qr.payload.k!;

  const questions = gradeScoresWithAnswerKey(questionScores, activeKey);
  const summary = applyManualOverrides(questions, {}, {
    baseWeights: qr.payload.w,
    baseBonusIndices: qr.payload.b,
  });

  const result: ScanResult = {
    payload: qr.payload,
    rawQrText: qr.rawQrText,
    questions: summary.questions,
    correctCount: summary.correctCount,
    totalCount: summary.totalCount,
    scorePercent: summary.scorePercent,
    earnedPoints: summary.earnedPoints,
    baseMaxPoints: summary.baseMaxPoints,
    bonusMaxPoints: summary.bonusMaxPoints,
    flaggedCount: summary.flaggedCount,
    rotated180: qr.rotated180,
    warpedWidth: warped.width,
    warpedHeight: warped.height,
    warpedImageData: makeImageData(qr.orientedRgba, warped.width, warped.height),
  };

  if (multiVersion && versionDetection) {
    result.versionDetection = versionDetection;
    result.versionNeedsReview = versionDetection.needsReview;
  }

  return result;
}
