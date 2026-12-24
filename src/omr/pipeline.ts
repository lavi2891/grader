import {
  getPayloadKeyForVersion,
  getPayloadQuestionCount,
  getPayloadVersionCount,
  isMultiVersionPayload,
} from '../shared/qrCodec';
import type { OptionIndex, QuestionResult, QuestionStatus, ScanResult } from '../shared/types';
import { gradeScoresWithAnswerKey, readSheetBubbles } from './bubbleReader';
import { detectFiducialsAndWarp } from './fiducials';
import { loadOpenCv, type RawRgbaImage } from './opencvLoader';
import { scanWarpedQr } from './qrScanner';

export type ManualOverrides = Record<number, OptionIndex | null>;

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
  overrides: ManualOverrides
): {
  questions: QuestionResult[];
  correctCount: number;
  totalCount: number;
  scorePercent: number;
  flaggedCount: number;
} {
  let correctCount = 0;
  let flaggedCount = 0;

  const questions: QuestionResult[] = baseQuestions.map((q) => {
    const hasOverride = Object.prototype.hasOwnProperty.call(overrides, q.questionIndex);
    if (!hasOverride) {
      if (q.status === 'correct') correctCount++;
      if (q.needsReview) flaggedCount++;
      return q;
    }

    const overriddenOption = overrides[q.questionIndex] ?? null;
    const status: QuestionStatus =
      overriddenOption === null
        ? 'blank'
        : overriddenOption === q.correctOption
          ? 'correct'
          : 'wrong';

    if (status === 'correct') correctCount++;

    return {
      ...q,
      detectedOption: overriddenOption,
      status,
      needsReview: false,
      reviewReason: undefined,
      reviewMessageHe: undefined,
    };
  });

  const totalCount = questions.length;
  const scorePercent = totalCount > 0 ? Math.round((correctCount / totalCount) * 100) : 0;

  return {
    questions,
    correctCount,
    totalCount,
    scorePercent,
    flaggedCount,
  };
}

/**
 * Immediately re-grades an already-sampled scan against a selected version key (0..3)
 * and re-applies any teacher manual per-question overrides without re-running OpenCV.
 */
export function regradeScanForVersion(
  scan: Pick<ScanResult, 'payload' | 'questions'>,
  versionIndex: OptionIndex,
  overrides: ManualOverrides = {}
): {
  questions: QuestionResult[];
  correctCount: number;
  totalCount: number;
  scorePercent: number;
  flaggedCount: number;
} {
  const answerKey = getPayloadKeyForVersion(scan.payload, versionIndex);
  if (!answerKey) {
    throw new RangeError(`טור ${versionIndex + 1} אינו קיים במבחן זה.`);
  }

  const regradedBase = gradeScoresWithAnswerKey(
    scan.questions.map((q) => q.bubbleScores),
    answerKey
  );
  return applyManualOverrides(regradedBase, overrides);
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
  const summary = applyManualOverrides(questions, {});

  const result: ScanResult = {
    payload: qr.payload,
    questions: summary.questions,
    correctCount: summary.correctCount,
    totalCount: summary.totalCount,
    scorePercent: summary.scorePercent,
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
