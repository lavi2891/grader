import type { OptionIndex, QuestionResult, QuestionStatus, ScanResult } from '../shared/types';
import { readAndGradeBubbles } from './bubbleReader';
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
 * Full 100% classical client-side OMR grading pipeline:
 * 1. Detect 4 solid black corner fiducials & perspective-warp to canonical A4 frame
 * 2. Crop QR ROI -> jsQR decode -> decrypt GR1 payload (auto-handles 180° rotation)
 * 3. Sample all active bubbles from sheetLayout.ts -> grade & flag uncertain questions
 */
export async function gradeAnswerSheetImage(input: RawRgbaImage): Promise<ScanResult> {
  const { cv } = await loadOpenCv();
  const warped = detectFiducialsAndWarp(cv, input);
  const qr = await scanWarpedQr(cv, warped.warpedRgba, warped.width, warped.height);
  const questions = readAndGradeBubbles(
    cv,
    qr.orientedRgba,
    warped.width,
    warped.height,
    qr.payload.k ?? qr.payload.ks?.[0] ?? ''
  );

  const summary = applyManualOverrides(questions, {});

  return {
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
}
