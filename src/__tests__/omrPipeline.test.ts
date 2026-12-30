import QRCode from 'qrcode';
import { describe, expect, it } from 'vitest';
import {
  ALIGNMENT_SANITY_THRESHOLDS,
  OMR_THRESHOLDS,
  classifyQuestion,
  classifyVersionRow,
  verifyPostWarpAlignment,
} from '../omr/bubbleReader';
import {
  FIDUCIAL_QUALITY_THRESHOLDS,
  FULL_CAPTURE_FIDUCIAL_THRESHOLDS,
  detectFiducialsAndWarp,
} from '../omr/fiducials';
import {
  FLEXIBLE_LIVE_QUALITY_THRESHOLDS,
  LIVE_QUALITY_NUDGES_HE,
  LIVE_QUALITY_THRESHOLDS,
  areFiducialsStable,
  computeNormalizedLaplacianVariance,
  probeLiveCameraFrame,
} from '../omr/livePreview';
import {
  canManualCaptureNow,
  getLiveQualityThresholds,
  hasAllFourCornersDetected,
} from '../scanner/qualityGates';
import { loadOpenCv, type OpenCv, type RawRgbaImage } from '../omr/opencvLoader';
import {
  applyManualOverrides,
  gradeAnswerSheetImage,
  regradeScanForVersion,
} from '../omr/pipeline';
import { encodeQrPayload } from '../shared/qrCodec';
import {
  SHEET_LAYOUT,
  getBubblePageMm,
  getVersionBubblePageMm,
} from '../shared/sheetLayout';
import type { BubbleScore, OptionIndex } from '../shared/types';

interface BubbleMark {
  questionIndex: number;
  optionIndex: OptionIndex;
  /** Intensity 0=black .. 255=white */
  intensity: number;
  /** Fraction of bubble radius filled (e.g. 0.75 for solid fill) */
  radiusRatio: number;
  /** Optional mark style: solid circle (default) or realistic light pencil zigzag (~25–35% coverage) */
  style?: 'solid' | 'zigzag';
}

interface VersionMark {
  versionIndex: OptionIndex;
  intensity: number;
  radiusRatio: number;
  style?: 'solid' | 'zigzag';
}

function drawFilledRect(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: number,
  g: number,
  b: number
) {
  const ix0 = Math.max(0, Math.round(x0));
  const iy0 = Math.max(0, Math.round(y0));
  const ix1 = Math.min(w, Math.round(x1));
  const iy1 = Math.min(h, Math.round(y1));
  for (let y = iy0; y < iy1; y++) {
    for (let x = ix0; x < ix1; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    }
  }
}

function drawCircle(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  cx: number,
  cy: number,
  radius: number,
  strokeWidth: number,
  fillIntensity: number | null,
  strokeIntensity: number | null
) {
  const outer = radius + strokeWidth / 2;
  const inner = Math.max(0, radius - strokeWidth / 2);
  const outerSq = outer * outer;
  const innerSq = inner * inner;
  const x0 = Math.max(0, Math.floor(cx - outer - 1));
  const x1 = Math.min(w - 1, Math.ceil(cx + outer + 1));
  const y0 = Math.max(0, Math.floor(cy - outer - 1));
  const y1 = Math.min(h - 1, Math.ceil(cy + outer + 1));

  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dSq = dx * dx + dy * dy;
      if (dSq > outerSq) continue;
      const idx = (y * w + x) * 4;
      if (dSq >= innerSq && strokeIntensity !== null) {
        rgba[idx] = strokeIntensity;
        rgba[idx + 1] = strokeIntensity;
        rgba[idx + 2] = strokeIntensity;
        rgba[idx + 3] = 255;
      } else if (dSq < innerSq && fillIntensity !== null) {
        rgba[idx] = fillIntensity;
        rgba[idx + 1] = fillIntensity;
        rgba[idx + 2] = fillIntensity;
        rgba[idx + 3] = 255;
      }
    }
  }
}

function drawThickSegment(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  halfWidth: number,
  intensity: number
) {
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - halfWidth - 1));
  const maxX = Math.min(w - 1, Math.ceil(Math.max(x0, x1) + halfWidth + 1));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - halfWidth - 1));
  const maxY = Math.min(h - 1, Math.ceil(Math.max(y0, y1) + halfWidth + 1));
  const vx = x1 - x0;
  const vy = y1 - y0;
  const lenSq = vx * vx + vy * vy || 1;
  const hwSq = halfWidth * halfWidth;

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const t = Math.max(0, Math.min(1, ((x - x0) * vx + (y - y0) * vy) / lenSq));
      const px = x0 + t * vx;
      const py = y0 + t * vy;
      const dx = x - px;
      const dy = y - py;
      if (dx * dx + dy * dy <= hwSq) {
        const idx = (y * w + x) * 4;
        rgba[idx] = intensity;
        rgba[idx + 1] = intensity;
        rgba[idx + 2] = intensity;
        rgba[idx + 3] = 255;
      }
    }
  }
}

/**
 * Draws a realistic quick pencil zigzag inside the bubble (~25–35% stroke coverage),
 * leaving noticeable white gaps inside the circle just like real student pencil marks.
 */
function drawPencilZigzag(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  cx: number,
  cy: number,
  bubbleR: number,
  radiusRatio: number,
  intensity: number
) {
  const span = bubbleR * radiusRatio;
  const halfWidth = Math.max(1.1, bubbleR * 0.085);
  const pts: [number, number][] = [
    [cx - span * 0.65, cy - span * 0.52],
    [cx + span * 0.62, cy - span * 0.38],
    [cx - span * 0.62, cy + span * 0.36],
    [cx + span * 0.65, cy + span * 0.52],
  ];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i]!;
    const [x1, y1] = pts[i + 1]!;
    drawThickSegment(rgba, w, h, x0, y0, x1, y1, halfWidth, intensity);
  }
}

/**
 * Renders a synthetic A4 answer sheet from SHEET_LAYOUT, places it on a table backdrop,
 * applies realistic perspective distortion + uneven diagonal lighting shadow via OpenCV.js.
 */
function renderSyntheticPhoto(
  cv: OpenCv,
  qrText: string,
  questionCount: number,
  marks: BubbleMark[],
  options: {
    rotate180?: boolean;
    addPerspectiveSkew?: boolean;
    /** Optional explicit destination corners [tlX, tlY, trX, trY, blX, blY, brX, brY] in 1520x2040 camera frame */
    customDstCorners?: [number, number, number, number, number, number, number, number];
    /** Optional Gaussian blur kernel size (odd >= 3) applied to the camera photo to simulate out-of-focus blur */
    blurKernelSize?: number;
    /** Optional mm shift applied only to printed bubbles & marks to simulate curled/misregistered sheets */
    bubbleGridShiftMm?: { dx: number; dy: number };
    /** Darken the expected pure-white margin strips to simulate a folded/occluded sheet */
    darkenMargins?: boolean;
    addShadowGradient?: boolean;
    /** Optional heavy shadow band cast across a vertical slice of the A4 sheet (in page mm) */
    pageShadowBand?: {
      yStartMm: number;
      yEndMm: number;
      /** Brightness multiplier (e.g. 0.55 for a heavy shadow) */
      factor: number;
      /** Optional deterministic +/- gray noise amplitude to test empty-bubble noise immunity */
      noiseAmplitude?: number;
    };
    versionCount?: number;
    versionMarks?: VersionMark[];
  } = {}
): RawRgbaImage {
  const pxPerMm = 6;
  const pageW = Math.round(SHEET_LAYOUT.pageMm.w * pxPerMm); // 1260
  const pageH = Math.round(SHEET_LAYOUT.pageMm.h * pxPerMm); // 1782
  const pageRgba = new Uint8ClampedArray(pageW * pageH * 4);

  // Off-white paper background
  drawFilledRect(pageRgba, pageW, pageH, 0, 0, pageW - 1, pageH - 1, 248, 248, 246);

  // Optional dark bands over expected white margins (simulating folded/occluded borders)
  if (options.darkenMargins) {
    const tl = SHEET_LAYOUT.fiducialCentersPageMm.tl;
    const frameW = SHEET_LAYOUT.frameMm.w;
    const frameH = SHEET_LAYOUT.frameMm.h;
    // Top & bottom margins
    drawFilledRect(
      pageRgba,
      pageW,
      pageH,
      (tl.x + 22) * pxPerMm,
      (tl.y + 1) * pxPerMm,
      (tl.x + frameW - 22) * pxPerMm,
      (tl.y + 9) * pxPerMm,
      40,
      40,
      40
    );
    drawFilledRect(
      pageRgba,
      pageW,
      pageH,
      (tl.x + 22) * pxPerMm,
      (tl.y + 249) * pxPerMm,
      (tl.x + frameW - 22) * pxPerMm,
      (tl.y + frameH - 5) * pxPerMm,
      40,
      40,
      40
    );
    // Left & right margins
    drawFilledRect(
      pageRgba,
      pageW,
      pageH,
      (tl.x + 5.5) * pxPerMm,
      (tl.y + 70) * pxPerMm,
      (tl.x + 11.5) * pxPerMm,
      (tl.y + 250) * pxPerMm,
      40,
      40,
      40
    );
    drawFilledRect(
      pageRgba,
      pageW,
      pageH,
      (tl.x + 166.5) * pxPerMm,
      (tl.y + 70) * pxPerMm,
      (tl.x + 172.5) * pxPerMm,
      (tl.y + 250) * pxPerMm,
      40,
      40,
      40
    );
  }

  // 4 solid black corner fiducials
  const fids = SHEET_LAYOUT.fiducialRectsPageMm;
  for (const rect of [fids.tl, fids.tr, fids.bl, fids.br]) {
    drawFilledRect(
      pageRgba,
      pageW,
      pageH,
      rect.x * pxPerMm,
      rect.y * pxPerMm,
      (rect.x + rect.w) * pxPerMm,
      (rect.y + rect.h) * pxPerMm,
      12,
      12,
      12
    );
  }

  // Real Error Correction M QR code at exact SHEET_LAYOUT.qrPageMm
  const qr = QRCode.create(qrText, { errorCorrectionLevel: 'M' });
  const quiet = 1;
  const totalMod = qr.modules.size + quiet * 2;
  const modPx = (SHEET_LAYOUT.qrPageMm.w * pxPerMm) / totalMod;
  const qrX0 = SHEET_LAYOUT.qrPageMm.x * pxPerMm;
  const qrY0 = SHEET_LAYOUT.qrPageMm.y * pxPerMm;

  for (let row = 0; row < qr.modules.size; row++) {
    for (let col = 0; col < qr.modules.size; col++) {
      if (!qr.modules.get(row, col)) continue;
      const x0 = qrX0 + (col + quiet) * modPx;
      const y0 = qrY0 + (row + quiet) * modPx;
      drawFilledRect(pageRgba, pageW, pageH, x0, y0, x0 + modPx, y0 + modPx, 10, 10, 10);
    }
  }

  // Empty #888888 bubble rings with pure white interiors
  const bubbleR = SHEET_LAYOUT.bubbleRadiusMm * pxPerMm;
  const strokePx = Math.max(1.5, SHEET_LAYOUT.bubbleStrokeMm * pxPerMm);
  const shiftX = options.bubbleGridShiftMm?.dx ?? 0;
  const shiftY = options.bubbleGridShiftMm?.dy ?? 0;

  // Multi-version selection row bubbles (when versionCount > 1)
  if (options.versionCount && options.versionCount > 1) {
    for (let v = 0; v < options.versionCount; v++) {
      const pt = getVersionBubblePageMm(v as OptionIndex);
      drawCircle(pageRgba, pageW, pageH, pt.x * pxPerMm, pt.y * pxPerMm, bubbleR, strokePx, 255, 136);
    }
    for (const vMark of options.versionMarks ?? []) {
      const pt = getVersionBubblePageMm(vMark.versionIndex);
      if (vMark.style === 'zigzag') {
        drawPencilZigzag(
          pageRgba,
          pageW,
          pageH,
          pt.x * pxPerMm,
          pt.y * pxPerMm,
          bubbleR,
          vMark.radiusRatio,
          vMark.intensity
        );
      } else {
        drawCircle(
          pageRgba,
          pageW,
          pageH,
          pt.x * pxPerMm,
          pt.y * pxPerMm,
          bubbleR * vMark.radiusRatio,
          0,
          vMark.intensity,
          null
        );
      }
    }
  }

  for (let q = 0; q < questionCount; q++) {
    for (const o of [0, 1, 2, 3] as OptionIndex[]) {
      const pt = getBubblePageMm(q, o);
      drawCircle(
        pageRgba,
        pageW,
        pageH,
        (pt.x + shiftX) * pxPerMm,
        (pt.y + shiftY) * pxPerMm,
        bubbleR,
        strokePx,
        255,
        136
      );
    }
  }

  // Student pen/pencil marks
  for (const mark of marks) {
    const pt = getBubblePageMm(mark.questionIndex, mark.optionIndex);
    const mx = (pt.x + shiftX) * pxPerMm;
    const my = (pt.y + shiftY) * pxPerMm;
    if (mark.style === 'zigzag') {
      drawPencilZigzag(
        pageRgba,
        pageW,
        pageH,
        mx,
        my,
        bubbleR,
        mark.radiusRatio,
        mark.intensity
      );
    } else {
      drawCircle(
        pageRgba,
        pageW,
        pageH,
        mx,
        my,
        bubbleR * mark.radiusRatio,
        0,
        mark.intensity,
        null
      );
    }
  }

  // Optional heavy shadow band cast over specific rows on the A4 sheet (e.g. ~0.55x brightness)
  if (options.pageShadowBand) {
    const { yStartMm, yEndMm, factor, noiseAmplitude = 0 } = options.pageShadowBand;
    const y0 = Math.max(0, Math.floor(yStartMm * pxPerMm));
    const y1 = Math.min(pageH, Math.ceil(yEndMm * pxPerMm));
    for (let y = y0; y < y1; y++) {
      for (let x = 0; x < pageW; x++) {
        const idx = (y * pageW + x) * 4;
        const hash = ((x * 73856093) ^ (y * 19349663)) & 0xff;
        const noise = noiseAmplitude > 0 ? ((hash / 255) * 2 - 1) * noiseAmplitude : 0;
        pageRgba[idx] = Math.max(0, Math.min(255, Math.round(pageRgba[idx]! * factor + noise)));
        pageRgba[idx + 1] = Math.max(
          0,
          Math.min(255, Math.round(pageRgba[idx + 1]! * factor + noise))
        );
        pageRgba[idx + 2] = Math.max(
          0,
          Math.min(255, Math.round(pageRgba[idx + 2]! * factor + noise))
        );
      }
    }
  }

  // Project onto a larger "camera photo" canvas with a desk backdrop + perspective skew
  const camW = 1520;
  const camH = 2040;
  const srcMat = new cv.Mat(pageH, pageW, cv.CV_8UC4);
  const dstMat = new cv.Mat(camH, camW, cv.CV_8UC4);
  const blurredMat = new cv.Mat();
  let srcPts: InstanceType<OpenCv['Mat']> | null = null;
  let dstPts: InstanceType<OpenCv['Mat']> | null = null;
  let H: InstanceType<OpenCv['Mat']> | null = null;

  try {
    srcMat.data.set(pageRgba);

    // Source corners of the A4 page (optionally rotated 180°)
    const sCorners = options.rotate180
      ? [pageW, pageH, 0, pageH, pageW, 0, 0, 0]
      : [0, 0, pageW, 0, 0, pageH, pageW, pageH];

    // Destination corners inside camera frame (skewed trapezoid simulating handheld photo)
    const dCorners =
      options.customDstCorners ??
      (options.addPerspectiveSkew
        ? [160, 135, 1345, 95, 95, 1890, 1425, 1935]
        : [130, 129, 1390, 129, 130, 1911, 1390, 1911]);

    srcPts = cv.matFromArray(4, 1, cv.CV_32FC2, sCorners);
    dstPts = cv.matFromArray(4, 1, cv.CV_32FC2, dCorners);
    H = cv.getPerspectiveTransform(srcPts, dstPts);

    cv.warpPerspective(
      srcMat,
      dstMat,
      H,
      new cv.Size(camW, camH),
      cv.INTER_LINEAR,
      cv.BORDER_CONSTANT,
      new cv.Scalar(115, 102, 90, 255) // Dark wooden desk backdrop
    );

    let out: Uint8ClampedArray;
    if (options.blurKernelSize && options.blurKernelSize >= 3) {
      const k = options.blurKernelSize % 2 === 0 ? options.blurKernelSize + 1 : options.blurKernelSize;
      cv.GaussianBlur(dstMat, blurredMat, new cv.Size(k, k), 0);
      out = new Uint8ClampedArray(blurredMat.data);
    } else {
      out = new Uint8ClampedArray(dstMat.data);
    }

    // Apply realistic diagonal shadow gradient across the entire photo
    if (options.addShadowGradient) {
      for (let y = 0; y < camH; y++) {
        for (let x = 0; x < camW; x++) {
          const factor = 0.72 + 0.28 * (0.55 * (x / camW) + 0.45 * (y / camH));
          const idx = (y * camW + x) * 4;
          out[idx] = Math.round(out[idx]! * factor);
          out[idx + 1] = Math.round(out[idx + 1]! * factor);
          out[idx + 2] = Math.round(out[idx + 2]! * factor);
        }
      }
    }

    return { data: out, width: camW, height: camH };
  } finally {
    srcMat.delete();
    dstMat.delete();
    blurredMat.delete();
    srcPts?.delete();
    dstPts?.delete();
    H?.delete();
  }
}

describe('Classical OMR pipeline (OpenCV.js + jsQR)', () => {
  it(
    'accurately grades a perspective-skewed, unevenly lit 30-question sheet and flags double/faint marks',
    async () => {
      const { cv } = await loadOpenCv();

      // 30-question answer key spanning both RTL columns
      const answerKey = '012301230123012301230123012301';
      const encoded = await encodeQrPayload({
        t: 'מבחן מסכם במתמטיקה',
        v: 'טור א',
        k: answerKey,
        s: 'נועה ישראלי',
        id: '034567891',
      });

      const marks: BubbleMark[] = [];
      for (let q = 0; q < 30; q++) {
        const correct = Number(answerKey[q]) as OptionIndex;

        if (q === 2) {
          // Q3: Double-marked (correct + wrong) -> MUST flag for manual review
          marks.push({ questionIndex: q, optionIndex: correct, intensity: 30, radiusRatio: 0.78 });
          marks.push({
            questionIndex: q,
            optionIndex: ((correct + 1) % 4) as OptionIndex,
            intensity: 35,
            radiusRatio: 0.75,
          });
        } else if (q === 6) {
          // Q7: Wrong single answer
          marks.push({
            questionIndex: q,
            optionIndex: ((correct + 2) % 4) as OptionIndex,
            intensity: 28,
            radiusRatio: 0.78,
          });
        } else if (q === 14) {
          // Q15: Blank / unanswered
        } else if (q === 17) {
          // Q18 (Column 1, left side): Very faint smudge / partial erasure -> MUST flag for manual review
          marks.push({
            questionIndex: q,
            optionIndex: correct,
            intensity: 185,
            radiusRatio: 0.36,
          });
        } else if (q === 24) {
          // Q25 (Column 1, left side): Wrong single answer
          marks.push({
            questionIndex: q,
            optionIndex: ((correct + 1) % 4) as OptionIndex,
            intensity: 30,
            radiusRatio: 0.78,
          });
        } else {
          // Remaining 25 questions: cleanly marked correct answers
          marks.push({ questionIndex: q, optionIndex: correct, intensity: 32, radiusRatio: 0.78 });
        }
      }

      const photo = renderSyntheticPhoto(cv, encoded.qrText, 30, marks, {
        addPerspectiveSkew: true,
        addShadowGradient: true,
      });

      const result = await gradeAnswerSheetImage(photo);

      expect(result.rotated180).toBe(false);
      expect(result.payload).toEqual({
        t: 'מבחן מסכם במתמטיקה',
        v: 'טור א',
        k: answerKey,
        s: 'נועה ישראלי',
        id: '034567891',
      });

      expect(result.totalCount).toBe(30);
      expect(result.correctCount).toBe(25);
      expect(result.flaggedCount).toBe(2);

      // Q3 double-mark flag
      const q3 = result.questions[2]!;
      expect(q3.status).toBe('uncertain');
      expect(q3.needsReview).toBe(true);
      expect(q3.reviewReason).toBe('multiple_marks');
      expect(q3.reviewMessageHe).toContain('שאלה 3 לבדיקה ידנית');

      // Q7 wrong
      expect(result.questions[6]!.status).toBe('wrong');

      // Q15 blank
      expect(result.questions[14]!.status).toBe('blank');
      expect(result.questions[14]!.detectedOption).toBeNull();

      // Q18 faint mark flag (in Column 1)
      const q18 = result.questions[17]!;
      expect(q18.status).toBe('uncertain');
      expect(q18.needsReview).toBe(true);
      expect(q18.reviewReason).toBe('faint_mark');
      expect(q18.reviewMessageHe).toContain('שאלה 18 לבדיקה ידנית');

      // Q25 wrong (in Column 1)
      expect(result.questions[24]!.status).toBe('wrong');

      // Manual override resolves both flagged questions and updates score cleanly
      const updated = applyManualOverrides(result.questions, {
        2: Number(answerKey[2]) as OptionIndex, // teacher awards Q3 as correct
        17: Number(answerKey[17]) as OptionIndex, // teacher confirms Q18 as correct
      });
      expect(updated.flaggedCount).toBe(0);
      expect(updated.correctCount).toBe(27);
      expect(updated.scorePercent).toBe(90);
    },
    30_000
  );

  it(
    'automatically recovers when the answer sheet is photographed upside down (180°)',
    async () => {
      const { cv } = await loadOpenCv();
      const answerKey = '0123012301'; // 10 questions
      const encoded = await encodeQrPayload({
        t: 'בוחן הפוך',
        v: 'טור ב',
        k: answerKey,
      });

      const marks: BubbleMark[] = Array.from({ length: 10 }, (_, q) => ({
        questionIndex: q,
        optionIndex: Number(answerKey[q]) as OptionIndex,
        intensity: 28,
        radiusRatio: 0.78,
      }));

      const photo = renderSyntheticPhoto(cv, encoded.qrText, 10, marks, {
        rotate180: true,
        addPerspectiveSkew: true,
      });

      const result = await gradeAnswerSheetImage(photo);
      expect(result.rotated180).toBe(true);
      expect(result.payload.t).toBe('בוחן הפוך');
      expect(result.payload.v).toBe('טור ב');
      expect(result.correctCount).toBe(10);
      expect(result.scorePercent).toBe(100);
      expect(result.flaggedCount).toBe(0);
    },
    30_000
  );

  it('rejects an empty blank image with a clear Hebrew fiducial error', async () => {
    const blank: RawRgbaImage = {
      data: new Uint8ClampedArray(400 * 500 * 4).fill(240),
      width: 400,
      height: 500,
    };
    await expect(gradeAnswerSheetImage(blank)).rejects.toThrow(/4 ריבועי הפינה/);
  }, 15_000);

  it(
    'detects 4 fiducials and GR1 QR live in skewed and 180°-rotated camera frames and checks stability',
    async () => {
      const { cv } = await loadOpenCv();
      const encoded = await encodeQrPayload({
        t: 'בוחן מהיר',
        v: 'טור א',
        k: '01230123',
      });

      const photo = renderSyntheticPhoto(cv, encoded.qrText, 8, [], {
        addPerspectiveSkew: true,
        addShadowGradient: true,
      });

      // Probe with 640px downscaled preview frame + full-res lazy QR getter (matches ScannerView)
      const probe = probeLiveCameraFrame(cv, photo, () => photo);
      expect(probe.state).toBe('ready');
      expect(probe.qrValid).toBe(true);
      expect(probe.fiducialsNorm).not.toBeNull();
      expect(areFiducialsStable(probe.fiducialsNorm, probe.fiducialsNorm)).toBe(true);

      // Slightly shifted quad (>3.5%) must NOT be considered stable
      const moved = {
        tl: { x: probe.fiducialsNorm!.tl.x + 0.08, y: probe.fiducialsNorm!.tl.y },
        tr: probe.fiducialsNorm!.tr,
        bl: probe.fiducialsNorm!.bl,
        br: probe.fiducialsNorm!.br,
      };
      expect(areFiducialsStable(probe.fiducialsNorm, moved)).toBe(false);

      // 180° rotated sheet also probes as ready
      const flippedPhoto = renderSyntheticPhoto(cv, encoded.qrText, 8, [], {
        rotate180: true,
        addPerspectiveSkew: true,
      });
      const flippedProbe = probeLiveCameraFrame(cv, flippedPhoto, () => flippedPhoto);
      expect(flippedProbe.state).toBe('ready');
      expect(flippedProbe.qrValid).toBe(true);

      // Blank frame probes as searching
      const blank: RawRgbaImage = {
        data: new Uint8ClampedArray(640 * 480 * 4).fill(235),
        width: 640,
        height: 480,
      };
      const blankProbe = probeLiveCameraFrame(cv, blank);
      expect(blankProbe.state).toBe('searching');
      expect(blankProbe.fiducialsNorm).toBeNull();
      expect(blankProbe.qrValid).toBe(false);
    },
    30_000
  );

  it(
    'grades light pencil zigzag scribbles (~25-35% coverage, 3 clean neighbors) cleanly without MANUAL_REVIEW',
    async () => {
      const { cv } = await loadOpenCv();
      const answerKey = '0123012301'; // 10 questions
      const encoded = await encodeQrPayload({
        t: 'בוחן עיפרון מהיר',
        v: 'טור א',
        k: answerKey,
      });

      const marks: BubbleMark[] = [];
      for (let q = 0; q < 10; q++) {
        const correct = Number(answerKey[q]) as OptionIndex;
        if (q === 4) {
          // Q5: Wrong answer marked with light pencil zigzag -> should grade cleanly as wrong (no review)
          marks.push({
            questionIndex: q,
            optionIndex: ((correct + 1) % 4) as OptionIndex,
            intensity: 105,
            radiusRatio: 0.72,
            style: 'zigzag',
          });
        } else if (q === 7) {
          // Q8: Cleanly blank row -> should remain blank
        } else if (q === 8) {
          // Q9: Double pencil zigzag -> MUST flag multiple_marks
          marks.push({
            questionIndex: q,
            optionIndex: correct,
            intensity: 95,
            radiusRatio: 0.72,
            style: 'zigzag',
          });
          marks.push({
            questionIndex: q,
            optionIndex: ((correct + 2) % 4) as OptionIndex,
            intensity: 100,
            radiusRatio: 0.72,
            style: 'zigzag',
          });
        } else if (q === 9) {
          // Q10: Pencil zigzag + partial smudge on a 2nd bubble -> MUST flag ambiguous_mark
          marks.push({
            questionIndex: q,
            optionIndex: correct,
            intensity: 105,
            radiusRatio: 0.72,
            style: 'zigzag',
          });
          marks.push({
            questionIndex: q,
            optionIndex: ((correct + 1) % 4) as OptionIndex,
            intensity: 185,
            radiusRatio: 0.36,
          });
        } else {
          // Q1-Q4, Q6-Q7: Light pencil zigzag on correct option (~25-35% stroke coverage), other 3 clean
          marks.push({
            questionIndex: q,
            optionIndex: correct,
            intensity: 105,
            radiusRatio: 0.72,
            style: 'zigzag',
          });
        }
      }

      const photo = renderSyntheticPhoto(cv, encoded.qrText, 10, marks, {
        addPerspectiveSkew: true,
        addShadowGradient: true,
      });

      const result = await gradeAnswerSheetImage(photo);

      // Verify Q1-Q4, Q6-Q7 all exercised the partial-scribble band (< fillThreshold) and graded cleanly
      for (const qIdx of [0, 1, 2, 3, 5, 6]) {
        const q = result.questions[qIdx]!;
        const topScore = Math.max(...q.bubbleScores.map((s) => s.fillScore));
        const topDark = Math.max(...q.bubbleScores.map((s) => s.darkFraction));
        expect(topDark).toBeGreaterThanOrEqual(0.2);
        expect(topDark).toBeLessThanOrEqual(0.45);
        expect(topScore).toBeLessThan(OMR_THRESHOLDS.fillThreshold);
        expect(q.status).toBe('correct');
        expect(q.needsReview).toBe(false);
        expect(q.detectedOption).toBe(q.correctOption);
      }

      // Q5: Wrong light pencil zigzag graded cleanly as wrong without MANUAL_REVIEW
      const q5 = result.questions[4]!;
      expect(q5.status).toBe('wrong');
      expect(q5.needsReview).toBe(false);

      // Q8: Cleanly blank
      expect(result.questions[7]!.status).toBe('blank');
      expect(result.questions[7]!.needsReview).toBe(false);

      // Q9: Double pencil zigzag -> multiple_marks
      expect(result.questions[8]!.status).toBe('uncertain');
      expect(result.questions[8]!.needsReview).toBe(true);
      expect(result.questions[8]!.reviewReason).toBe('multiple_marks');

      // Q10: Pencil zigzag + partial neighbor smudge -> ambiguous_mark
      expect(result.questions[9]!.status).toBe('uncertain');
      expect(result.questions[9]!.needsReview).toBe(true);
      expect(result.questions[9]!.reviewReason).toBe('ambiguous_mark');

      expect(result.correctCount).toBe(6);
      expect(result.flaggedCount).toBe(2);
    },
    30_000
  );

  it('enforces Single-Clear-Mark Dominance boundaries and live manual override recalculation', () => {
    const makeScores = (
      fills: [number, number, number, number]
    ): [BubbleScore, BubbleScore, BubbleScore, BubbleScore] =>
      fills.map((fillScore, i) => ({
        optionIndex: i as OptionIndex,
        fillScore,
        innerMean: Math.round(240 * (1 - fillScore)),
        bgMean: 240,
        darkFraction: fillScore,
      })) as [BubbleScore, BubbleScore, BubbleScore, BubbleScore];

    // 1. Clean blank row stays blank
    const blankRes = classifyQuestion(0, 0, makeScores([0.04, 0.02, 0.01, 0.0]));
    expect(blankRes.status).toBe('blank');
    expect(blankRes.needsReview).toBe(false);

    // 2. Very faint smudge (< scribbleThreshold) flags faint_mark
    const faintRes = classifyQuestion(1, 1, makeScores([0.01, 0.11, 0.0, 0.01]));
    expect(faintRes.status).toBe('uncertain');
    expect(faintRes.needsReview).toBe(true);
    expect(faintRes.reviewReason).toBe('faint_mark');

    // 3. Moderate pencil scribble dominating 3 clean empty bubbles grades cleanly
    const scribbleRes = classifyQuestion(2, 2, makeScores([0.01, 0.02, 0.21, 0.01]));
    expect(scribbleRes.status).toBe('correct');
    expect(scribbleRes.needsReview).toBe(false);
    expect(scribbleRes.detectedOption).toBe(2);

    // 4. Scribble where #2 fails 2.5x ratio / dominance gap flags ambiguous_mark
    const ambigRes = classifyQuestion(3, 3, makeScores([0.075, 0.01, 0.01, 0.17]));
    expect(ambigRes.status).toBe('uncertain');
    expect(ambigRes.needsReview).toBe(true);
    expect(ambigRes.reviewReason).toBe('ambiguous_mark');

    // 5. Two scribbles >= multiMarkThreshold flag multiple_marks
    const multiRes = classifyQuestion(4, 0, makeScores([0.27, 0.23, 0.01, 0.0]));
    expect(multiRes.status).toBe('uncertain');
    expect(multiRes.needsReview).toBe(true);
    expect(multiRes.reviewReason).toBe('multiple_marks');

    // 6. Live manual overrides immediately recalculate scorePercent, counts, and per-question statuses
    const base = [blankRes, faintRes, scribbleRes, ambigRes, multiRes];
    const overridden = applyManualOverrides(base, {
      0: 0, // blank -> overridden correct
      1: 2, // faint -> overridden wrong (correct is 1)
      2: null, // correct -> overridden blank
      3: 3, // ambiguous -> overridden correct
      4: 0, // multiple -> overridden correct
    });

    expect(overridden.questions[0]!.status).toBe('correct');
    expect(overridden.questions[0]!.detectedOption).toBe(0);
    expect(overridden.questions[1]!.status).toBe('wrong');
    expect(overridden.questions[1]!.detectedOption).toBe(2);
    expect(overridden.questions[2]!.status).toBe('blank');
    expect(overridden.questions[2]!.detectedOption).toBeNull();
    expect(overridden.questions[3]!.status).toBe('correct');
    expect(overridden.questions[4]!.status).toBe('correct');
    expect(overridden.flaggedCount).toBe(0);
    expect(overridden.correctCount).toBe(3);
    expect(overridden.totalCount).toBe(5);
    expect(overridden.scorePercent).toBe(60);
  });

  it(
    'detects student-marked versionRow (solid ink & pencil zigzag, skewed & 180° rotated) and grades against matching ks[version]',
    async () => {
      const { cv } = await loadOpenCv();
      const ks = [
        '0123012301', // טור א
        '1230123012', // טור ב
        '2301230123', // טור ג
      ];
      const encoded = await encodeQrPayload({
        t: 'מבחן רב-טורי',
        ks,
        s: 'נועה ישראלי',
      });

      // Student bubbles טור ג (index 2) with pencil zigzag + answers matching טור ג (1 wrong on Q10)
      const marks: BubbleMark[] = Array.from({ length: 10 }, (_, q) => ({
        questionIndex: q,
        optionIndex: (q === 9 ? 0 : Number(ks[2]![q])) as OptionIndex,
        intensity: 30,
        radiusRatio: 0.78,
      }));

      const photo = renderSyntheticPhoto(cv, encoded.qrText, 10, marks, {
        rotate180: true,
        addPerspectiveSkew: true,
        addShadowGradient: true,
        versionCount: 3,
        versionMarks: [{ versionIndex: 2, intensity: 100, radiusRatio: 0.74, style: 'zigzag' }],
      });

      const result = await gradeAnswerSheetImage(photo);
      expect(result.rotated180).toBe(true);
      expect(result.versionNeedsReview).toBe(false);
      expect(result.versionDetection?.detectedVersionIndex).toBe(2);
      expect(result.versionDetection?.needsReview).toBe(false);
      expect(result.correctCount).toBe(9);
      expect(result.scorePercent).toBe(90);

      // Instant manual version switch via regradeScanForVersion recalculates score immediately
      const switchedToA = regradeScanForVersion(result, 0);
      expect(switchedToA.correctCount).toBe(0);
      expect(switchedToA.scorePercent).toBe(0);

      const switchedBackToCWithOverride = regradeScanForVersion(result, 2, {
        9: Number(ks[2]![9]) as OptionIndex,
      });
      expect(switchedBackToCWithOverride.correctCount).toBe(10);
      expect(switchedBackToCWithOverride.scorePercent).toBe(100);
    },
    30_000
  );

  it(
    'flags versionNeedsReview for blank, double-marked, and out-of-range version marks',
    async () => {
      const { cv } = await loadOpenCv();
      const ks = ['01230123', '32103210']; // 2 versions (א, ב)
      const encoded = await encodeQrPayload({ t: 'בוחן דו-טורי', ks });

      // Answers match טור ב (index 1)
      const marks: BubbleMark[] = Array.from({ length: 8 }, (_, q) => ({
        questionIndex: q,
        optionIndex: Number(ks[1]![q]) as OptionIndex,
        intensity: 30,
        radiusRatio: 0.78,
      }));

      // 1. Blank versionRow -> version_blank + teacher selects טור ב to recover 100%
      const blankVerPhoto = renderSyntheticPhoto(cv, encoded.qrText, 8, marks, {
        versionCount: 2,
        versionMarks: [],
      });
      const blankVerResult = await gradeAnswerSheetImage(blankVerPhoto);
      expect(blankVerResult.versionNeedsReview).toBe(true);
      expect(blankVerResult.versionDetection?.detectedVersionIndex).toBeNull();
      expect(blankVerResult.versionDetection?.reviewReason).toBe('version_blank');

      const recovered = regradeScanForVersion(blankVerResult, 1);
      expect(recovered.correctCount).toBe(8);
      expect(recovered.scorePercent).toBe(100);

      // 2. Double-marked versionRow (א + ב) -> version_multiple_marks
      const doubleVerPhoto = renderSyntheticPhoto(cv, encoded.qrText, 8, marks, {
        versionCount: 2,
        versionMarks: [
          { versionIndex: 0, intensity: 30, radiusRatio: 0.78 },
          { versionIndex: 1, intensity: 30, radiusRatio: 0.78 },
        ],
      });
      const doubleVerResult = await gradeAnswerSheetImage(doubleVerPhoto);
      expect(doubleVerResult.versionNeedsReview).toBe(true);
      expect(doubleVerResult.versionDetection?.reviewReason).toBe('version_multiple_marks');

      // 3. Out-of-range mark (student marked ד on a 2-version quiz) -> version_out_of_range
      const outOfRangePhoto = renderSyntheticPhoto(cv, encoded.qrText, 8, marks, {
        versionCount: 2,
        versionMarks: [{ versionIndex: 3, intensity: 30, radiusRatio: 0.78 }],
      });
      const outOfRangeResult = await gradeAnswerSheetImage(outOfRangePhoto);
      expect(outOfRangeResult.versionNeedsReview).toBe(true);
      expect(outOfRangeResult.versionDetection?.detectedVersionIndex).toBeNull();
      expect(outOfRangeResult.versionDetection?.reviewReason).toBe('version_out_of_range');

      // 4. Direct unit boundary check for faint / ambiguous version marks
      const makeScores = (
        fills: [number, number, number, number]
      ): [BubbleScore, BubbleScore, BubbleScore, BubbleScore] =>
        fills.map((fillScore, i) => ({
          optionIndex: i as OptionIndex,
          fillScore,
          innerMean: Math.round(240 * (1 - fillScore)),
          bgMean: 240,
          darkFraction: fillScore,
        })) as [BubbleScore, BubbleScore, BubbleScore, BubbleScore];

      expect(classifyVersionRow(3, makeScores([0.01, 0.11, 0.01, 0.0])).reviewReason).toBe(
        'version_faint_mark'
      );
      expect(classifyVersionRow(3, makeScores([0.21, 0.09, 0.01, 0.0])).reviewReason).toBe(
        'version_ambiguous'
      );
    },
    30_000
  );

  it(
    'grades light pencil marks under heavy (~0.55x) shadow with same relative score and no false positives on shadowed blank rows',
    async () => {
      const { cv } = await loadOpenCv();
      const answerKey = '0123012301'; // 10 questions (Q1-Q10 in Column 0)
      const encoded = await encodeQrPayload({
        t: 'בוחן בצל כבד',
        v: 'טור א',
        k: answerKey,
      });

      // Q1-Q3 sit in bright light; Q5-Q9 sit inside a heavy 0.55x shadow band (with +/-5 sensor noise)
      // Q1 & Q5 use the exact same light graphite pencil fill (intensity 196 on 248 paper -> ~21% contrast)
      // Q2 & Q6 use the exact same light graphite pencil zigzag (intensity 165 -> ~33% stroke contrast)
      const marks: BubbleMark[] = [
        // Bright reference rows
        { questionIndex: 0, optionIndex: 0, intensity: 196, radiusRatio: 0.72 },
        { questionIndex: 1, optionIndex: 1, intensity: 165, radiusRatio: 0.72, style: 'zigzag' },
        // Q3 (index 2): bright blank row
        // Q4 (index 3): bright solid ink
        { questionIndex: 3, optionIndex: 3, intensity: 30, radiusRatio: 0.78 },
        // Heavily shadowed rows (0.55x brightness + diagonal gradient -> bgMean ~110..130)
        // Q5 (index 4): light graphite pencil fill matching Q1 (other 3 bubbles clean)
        { questionIndex: 4, optionIndex: 0, intensity: 196, radiusRatio: 0.72 },
        // Q6 (index 5): light graphite pencil zigzag matching Q2 (other 3 bubbles clean)
        { questionIndex: 5, optionIndex: 1, intensity: 165, radiusRatio: 0.72, style: 'zigzag' },
        // Q7 (index 6): wrong answer with light graphite pencil fill (correct is 2, student marks 3)
        { questionIndex: 6, optionIndex: 3, intensity: 196, radiusRatio: 0.72 },
        // Q8 (index 7) & Q9 (index 8): shadowed blank rows with noise -> must remain cleanly blank
        // Q10 (index 9): bright solid ink
        { questionIndex: 9, optionIndex: 1, intensity: 30, radiusRatio: 0.78 },
      ];

      const shadowYStartMm = getBubblePageMm(4, 0).y - 8;
      const shadowYEndMm = getBubblePageMm(8, 0).y + 8;

      const photo = renderSyntheticPhoto(cv, encoded.qrText, 10, marks, {
        addPerspectiveSkew: true,
        addShadowGradient: true,
        pageShadowBand: {
          yStartMm: shadowYStartMm,
          yEndMm: shadowYEndMm,
          factor: 0.55,
          noiseAmplitude: 5,
        },
      });

      const result = await gradeAnswerSheetImage(photo);

      const q1BrightLight = result.questions[0]!;
      const q2BrightZigzag = result.questions[1]!;
      const q5ShadowLight = result.questions[4]!;
      const q6ShadowZigzag = result.questions[5]!;
      const q7ShadowWrong = result.questions[6]!;
      const q8ShadowBlank = result.questions[7]!;
      const q9ShadowBlank = result.questions[8]!;

      // Confirm Q5-Q9 genuinely experienced heavy shadow (bgMean well below the old 133px absolute cutoff)
      const q5MarkedScore = q5ShadowLight.bubbleScores[0]!;
      const q1MarkedScore = q1BrightLight.bubbleScores[0]!;
      expect(q1MarkedScore.bgMean).toBeGreaterThan(200);
      expect(q5MarkedScore.bgMean).toBeLessThan(135);
      expect(q5MarkedScore.bgMean).toBeGreaterThan(95);

      // Light pencil fill under heavy shadow grades cleanly and matches bright lighting fillScore
      expect(q1BrightLight.status).toBe('correct');
      expect(q1BrightLight.needsReview).toBe(false);
      expect(q5ShadowLight.status).toBe('correct');
      expect(q5ShadowLight.needsReview).toBe(false);
      expect(q5ShadowLight.detectedOption).toBe(0);
      expect(Math.abs(q5MarkedScore.fillScore - q1MarkedScore.fillScore)).toBeLessThan(0.08);

      // Light pencil zigzag under heavy shadow grades cleanly via Single-Clear-Mark Dominance
      const q2MarkedScore = q2BrightZigzag.bubbleScores[1]!;
      const q6MarkedScore = q6ShadowZigzag.bubbleScores[1]!;
      expect(q2BrightZigzag.status).toBe('correct');
      expect(q2BrightZigzag.needsReview).toBe(false);
      expect(q6ShadowZigzag.status).toBe('correct');
      expect(q6ShadowZigzag.needsReview).toBe(false);
      expect(q6ShadowZigzag.detectedOption).toBe(1);
      expect(Math.abs(q6MarkedScore.fillScore - q2MarkedScore.fillScore)).toBeLessThan(0.08);

      // Shadowed wrong light pencil answer grades cleanly as wrong without manual review
      expect(q7ShadowWrong.status).toBe('wrong');
      expect(q7ShadowWrong.needsReview).toBe(false);
      expect(q7ShadowWrong.detectedOption).toBe(3);

      // Shadowed blank rows with sensor noise produce zero false positives
      for (const blankRow of [q8ShadowBlank, q9ShadowBlank]) {
        expect(blankRow.status).toBe('blank');
        expect(blankRow.detectedOption).toBeNull();
        expect(blankRow.needsReview).toBe(false);
        for (const b of blankRow.bubbleScores) {
          expect(b.bgMean).toBeLessThan(135);
          expect(b.fillScore).toBeLessThan(OMR_THRESHOLDS.blankThreshold);
        }
      }

      expect(result.flaggedCount).toBe(0);
      expect(result.correctCount).toBe(6);
    },
    30_000
  );

  it(
    'enforces relaxed default live gates (18% coverage / 1.42x skew / blur), supports flexible mode preset, and allows manual capture override when 4 corners are detected',
    async () => {
      const { cv } = await loadOpenCv();
      const answerKey = '0123012301';
      const encoded = await encodeQrPayload({
        t: 'בוחן איכות צילום',
        k: answerKey,
      });
      const marks: BubbleMark[] = Array.from({ length: 10 }, (_, q) => ({
        questionIndex: q,
        optionIndex: Number(answerKey[q]) as OptionIndex,
        intensity: 30,
        radiusRatio: 0.78,
      }));

      // 1a. Natural standing/sitting distance (~19% coverage: >=18% relaxed default, <25% old gate)
      //     -> passes default live gate directly as 'ready' without nagging to move closer!
      const comfortableDistancePhoto = renderSyntheticPhoto(cv, encoded.qrText, 10, marks, {
        customDstCorners: [390, 497, 1130, 497, 390, 1543, 1130, 1543],
      });
      const comfortableDistanceProbe = probeLiveCameraFrame(
        cv,
        comfortableDistancePhoto,
        () => comfortableDistancePhoto
      );
      expect(comfortableDistanceProbe.state).toBe('ready');
      expect(comfortableDistanceProbe.qualityIssue).toBeNull();
      expect(comfortableDistanceProbe.nudgeHe).toBeNull();
      expect(comfortableDistanceProbe.metrics!.coverage).toBeGreaterThanOrEqual(
        LIVE_QUALITY_THRESHOLDS.minCoverage
      );
      expect(comfortableDistanceProbe.metrics!.coverage).toBeLessThan(0.25);

      // 1b. Farther distance (~15.5% coverage: <18% default, >=14% flexible, >=12% full capture)
      //     -> yellow warning in default mode with 4 corners locked (enabling manual "צלם עכשיו"),
      //        green 'ready' in flexible mode, AND grades 100% through warp + verifyPostWarpAlignment!
      const mediumDistantPhoto = renderSyntheticPhoto(cv, encoded.qrText, 10, marks, {
        customDstCorners: [425, 546, 1095, 546, 425, 1494, 1095, 1494],
      });
      const mediumDistantDefaultProbe = probeLiveCameraFrame(
        cv,
        mediumDistantPhoto,
        () => mediumDistantPhoto
      );
      expect(mediumDistantDefaultProbe.state).toBe('quality_warning');
      expect(mediumDistantDefaultProbe.qualityIssue).toBe('too_far');
      expect(mediumDistantDefaultProbe.nudgeHe).toBe(LIVE_QUALITY_NUDGES_HE.too_far);
      expect(hasAllFourCornersDetected(mediumDistantDefaultProbe)).toBe(true);
      expect(
        canManualCaptureNow({
          liveState: mediumDistantDefaultProbe.state,
          hasFourCorners: hasAllFourCornersDetected(mediumDistantDefaultProbe),
          isProcessing: false,
          cvReady: true,
        })
      ).toBe(true);
      expect(mediumDistantDefaultProbe.metrics!.coverage).toBeLessThan(
        LIVE_QUALITY_THRESHOLDS.minCoverage
      );
      expect(mediumDistantDefaultProbe.metrics!.coverage).toBeGreaterThanOrEqual(
        FLEXIBLE_LIVE_QUALITY_THRESHOLDS.minCoverage
      );

      const mediumDistantFlexibleProbe = probeLiveCameraFrame(
        cv,
        mediumDistantPhoto,
        () => mediumDistantPhoto,
        getLiveQualityThresholds(true)
      );
      expect(mediumDistantFlexibleProbe.state).toBe('ready');
      expect(mediumDistantFlexibleProbe.qualityIssue).toBeNull();
      expect(mediumDistantFlexibleProbe.qrValid).toBe(true);

      const mediumDistantResult = await gradeAnswerSheetImage(mediumDistantPhoto);
      expect(mediumDistantResult.correctCount).toBe(10);
      expect(mediumDistantResult.scorePercent).toBe(100);

      // 1c. Very distant (~11% coverage: <12% full-capture gate) -> rejected on full capture too
      const veryDistantPhoto = renderSyntheticPhoto(cv, encoded.qrText, 10, marks, {
        customDstCorners: [475, 617, 1045, 617, 475, 1423, 1045, 1423],
      });
      await expect(gradeAnswerSheetImage(veryDistantPhoto)).rejects.toThrow(/הדף רחוק מדי/);

      // 2a. Comfortable natural handheld tilt (~1.36x skew: >1.32x old gate, <=1.42x relaxed default)
      //     -> passes default live auto-capture cleanly as 'ready'
      const comfortableTiltPhoto = renderSyntheticPhoto(cv, encoded.qrText, 10, marks, {
        customDstCorners: [325, 140, 1195, 140, 145, 1900, 1375, 1900],
      });
      const comfortableTiltProbe = probeLiveCameraFrame(
        cv,
        comfortableTiltPhoto,
        () => comfortableTiltPhoto
      );
      expect(comfortableTiltProbe.state).toBe('ready');
      expect(comfortableTiltProbe.qualityIssue).toBeNull();
      expect(comfortableTiltProbe.nudgeHe).toBeNull();
      expect(comfortableTiltProbe.metrics!.maxSkewRatio).toBeGreaterThan(1.32);
      expect(comfortableTiltProbe.metrics!.maxSkewRatio).toBeLessThanOrEqual(
        LIVE_QUALITY_THRESHOLDS.maxSkewRatio
      );

      // 2b. Steeper classroom tilt (~1.48x skew: >1.42x default, <=1.55x flexible, <=1.60x full capture)
      //     -> yellow warning in default mode with 4 corners locked (enabling manual "צלם עכשיו"),
      //        green 'ready' in flexible mode, AND grades 100% through warp + verifyPostWarpAlignment!
      const steeperTiltPhoto = renderSyntheticPhoto(cv, encoded.qrText, 10, marks, {
        customDstCorners: [352, 140, 1168, 140, 135, 1900, 1385, 1900],
      });
      const steeperTiltDefaultProbe = probeLiveCameraFrame(
        cv,
        steeperTiltPhoto,
        () => steeperTiltPhoto
      );
      expect(steeperTiltDefaultProbe.state).toBe('quality_warning');
      expect(steeperTiltDefaultProbe.qualityIssue).toBe('too_skewed');
      expect(steeperTiltDefaultProbe.nudgeHe).toBe(LIVE_QUALITY_NUDGES_HE.too_skewed);
      expect(hasAllFourCornersDetected(steeperTiltDefaultProbe)).toBe(true);
      expect(steeperTiltDefaultProbe.metrics!.coverage).toBeGreaterThanOrEqual(
        FIDUCIAL_QUALITY_THRESHOLDS.minCoverage
      );
      expect(steeperTiltDefaultProbe.metrics!.maxSkewRatio).toBeGreaterThan(
        LIVE_QUALITY_THRESHOLDS.maxSkewRatio
      );
      expect(steeperTiltDefaultProbe.metrics!.maxSkewRatio).toBeLessThanOrEqual(
        FLEXIBLE_LIVE_QUALITY_THRESHOLDS.maxSkewRatio
      );

      const steeperTiltFlexibleProbe = probeLiveCameraFrame(
        cv,
        steeperTiltPhoto,
        () => steeperTiltPhoto,
        getLiveQualityThresholds(true)
      );
      expect(steeperTiltFlexibleProbe.state).toBe('ready');
      expect(steeperTiltFlexibleProbe.qualityIssue).toBeNull();
      expect(steeperTiltFlexibleProbe.qrValid).toBe(true);

      const steeperTiltResult = await gradeAnswerSheetImage(steeperTiltPhoto);
      expect(steeperTiltResult.correctCount).toBe(10);
      expect(steeperTiltResult.scorePercent).toBe(100);

      // 2c. Extreme tilt (~1.64x skew: >1.60x full-capture gate, <1.80x loose search) -> rejected on live (both modes) & full capture
      const extremeTiltPhoto = renderSyntheticPhoto(cv, encoded.qrText, 10, marks, {
        customDstCorners: [388, 140, 1132, 140, 118, 1900, 1402, 1900],
      });
      const extremeTiltProbe = probeLiveCameraFrame(
        cv,
        extremeTiltPhoto,
        () => extremeTiltPhoto,
        getLiveQualityThresholds(true)
      );
      expect(extremeTiltProbe.state).toBe('quality_warning');
      expect(extremeTiltProbe.qualityIssue).toBe('too_skewed');
      expect(extremeTiltProbe.metrics!.maxSkewRatio).toBeGreaterThan(
        FULL_CAPTURE_FIDUCIAL_THRESHOLDS.maxSkewRatio
      );
      await expect(gradeAnswerSheetImage(extremeTiltPhoto)).rejects.toThrow(/זווית הצילום/);

      // 3. Out-of-focus / blurry frame -> quality_warning ('blurry' / "המתן לפוקוס") in both modes
      //    while keeping 4 corners detected so teacher can still manually trigger capture if desired
      const blurryPhoto = renderSyntheticPhoto(cv, encoded.qrText, 10, marks, {
        addPerspectiveSkew: true,
        blurKernelSize: 21,
      });
      const blurryProbe = probeLiveCameraFrame(cv, blurryPhoto, () => blurryPhoto);
      expect(blurryProbe.state).toBe('quality_warning');
      expect(blurryProbe.qualityIssue).toBe('blurry');
      expect(blurryProbe.nudgeHe).toBe(LIVE_QUALITY_NUDGES_HE.blurry);
      expect(hasAllFourCornersDetected(blurryProbe)).toBe(true);
      expect(blurryProbe.metrics?.sharpnessVariance).not.toBeNull();
      expect(blurryProbe.metrics!.sharpnessVariance!).toBeLessThan(
        LIVE_QUALITY_THRESHOLDS.minSharpnessVariance
      );

      const blurryFlexibleProbe = probeLiveCameraFrame(
        cv,
        blurryPhoto,
        () => blurryPhoto,
        getLiveQualityThresholds(true)
      );
      expect(blurryFlexibleProbe.state).toBe('quality_warning');
      expect(blurryFlexibleProbe.qualityIssue).toBe('blurry');
      expect(blurryFlexibleProbe.metrics!.sharpnessVariance!).toBeLessThan(
        FLEXIBLE_LIVE_QUALITY_THRESHOLDS.minSharpnessVariance
      );

      // Moderate softness (blurKernelSize: 7 -> sharpness between flexible 320 and standard 550) ->
      // yellow 'blurry' in default mode, passes sharpness gate in flexible mode
      const softPhoto = renderSyntheticPhoto(cv, encoded.qrText, 10, marks, {
        addPerspectiveSkew: true,
        blurKernelSize: 7,
      });
      const softDefaultProbe = probeLiveCameraFrame(cv, softPhoto, () => softPhoto);
      expect(softDefaultProbe.metrics?.sharpnessVariance).not.toBeNull();
      expect(softDefaultProbe.metrics!.sharpnessVariance!).toBeGreaterThanOrEqual(
        FLEXIBLE_LIVE_QUALITY_THRESHOLDS.minSharpnessVariance
      );
      expect(softDefaultProbe.metrics!.sharpnessVariance!).toBeLessThan(
        LIVE_QUALITY_THRESHOLDS.minSharpnessVariance
      );
      expect(softDefaultProbe.state).toBe('quality_warning');
      expect(softDefaultProbe.qualityIssue).toBe('blurry');

      const softFlexibleProbe = probeLiveCameraFrame(
        cv,
        softPhoto,
        () => softPhoto,
        getLiveQualityThresholds(true)
      );
      expect(softFlexibleProbe.qualityIssue).toBeNull();
      expect(softFlexibleProbe.state).toBe('ready');

      // 4. Clean well-framed sheet (with normal handheld tilt ~1.12x + shadow gradient) -> ready without false warnings
      const sharpPhoto = renderSyntheticPhoto(cv, encoded.qrText, 10, marks, {
        addPerspectiveSkew: true,
        addShadowGradient: true,
      });
      const sharpProbe = probeLiveCameraFrame(cv, sharpPhoto, () => sharpPhoto);
      expect(sharpProbe.state).toBe('ready');
      expect(sharpProbe.qualityIssue).toBeNull();
      expect(sharpProbe.nudgeHe).toBeNull();
      expect(sharpProbe.qrValid).toBe(true);
      expect(sharpProbe.metrics?.coverage).toBeGreaterThanOrEqual(
        LIVE_QUALITY_THRESHOLDS.minCoverage
      );
      expect(sharpProbe.metrics?.maxSkewRatio).toBeLessThanOrEqual(
        LIVE_QUALITY_THRESHOLDS.maxSkewRatio
      );
      expect(sharpProbe.metrics!.sharpnessVariance!).toBeGreaterThanOrEqual(
        LIVE_QUALITY_THRESHOLDS.minSharpnessVariance
      );

      // Direct sanity check on lighting-normalized Laplacian variance helper
      const flatGray = new Uint8Array(64 * 64).fill(200);
      expect(computeNormalizedLaplacianVariance(flatGray, 64, 64)).toBe(0);
    },
    30_000
  );

  it(
    'rejects post-warp misaligned/shifted bubble grids and occluded margins while passing clean & heavily filled sheets',
    async () => {
      const { cv } = await loadOpenCv();
      const answerKey = '01230123012301230123'; // 20 questions across both columns
      const encoded = await encodeQrPayload({
        t: 'בוחן בדיקת יישור',
        k: answerKey,
      });

      const marks: BubbleMark[] = Array.from({ length: 20 }, (_, q) => ({
        questionIndex: q,
        optionIndex: Number(answerKey[q]) as OptionIndex,
        intensity: 30,
        radiusRatio: 0.78,
      }));

      // 1. Shifted bubble grid (+5 mm horizontal drift simulating curled/bent page or bad corner)
      const shiftedPhoto = renderSyntheticPhoto(cv, encoded.qrText, 20, marks, {
        bubbleGridShiftMm: { dx: 5.0, dy: 0 },
      });
      await expect(gradeAnswerSheetImage(shiftedPhoto)).rejects.toThrow(/אי-התאמה ביישור הדף/);

      // Directly verify alignment diagnostics report rings_misaligned
      const warpedShifted = detectFiducialsAndWarp(cv, shiftedPhoto);
      const shiftSrc = new cv.Mat(warpedShifted.height, warpedShifted.width, cv.CV_8UC4);
      const shiftGray = new cv.Mat();
      try {
        shiftSrc.data.set(warpedShifted.warpedRgba);
        cv.cvtColor(shiftSrc, shiftGray, cv.COLOR_RGBA2GRAY);
        const sanity = verifyPostWarpAlignment(
          shiftGray.data,
          warpedShifted.width,
          warpedShifted.height,
          20
        );
        expect(sanity.ok).toBe(false);
        expect(sanity.reason).toBe('rings_misaligned');
        expect(sanity.ringMatchRatio).toBeLessThan(
          ALIGNMENT_SANITY_THRESHOLDS.minMatchedBubbleRatio
        );
      } finally {
        shiftSrc.delete();
        shiftGray.delete();
      }

      // 2. Occluded / dark margins (simulating folded sheet or dark border encroachment)
      const darkMarginsPhoto = renderSyntheticPhoto(cv, encoded.qrText, 20, marks, {
        darkenMargins: true,
      });
      await expect(gradeAnswerSheetImage(darkMarginsPhoto)).rejects.toThrow(/אי-התאמה ביישור הדף/);

      const warpedDark = detectFiducialsAndWarp(cv, darkMarginsPhoto);
      const darkSrc = new cv.Mat(warpedDark.height, warpedDark.width, cv.CV_8UC4);
      const darkGray = new cv.Mat();
      try {
        darkSrc.data.set(warpedDark.warpedRgba);
        cv.cvtColor(darkSrc, darkGray, cv.COLOR_RGBA2GRAY);
        const sanity = verifyPostWarpAlignment(
          darkGray.data,
          warpedDark.width,
          warpedDark.height,
          20
        );
        expect(sanity.ok).toBe(false);
        expect(sanity.reason).toBe('margins_invalid');
        expect(sanity.validMarginStrips).toBeLessThan(
          ALIGNMENT_SANITY_THRESHOLDS.minValidMarginStrips
        );
      } finally {
        darkSrc.delete();
        darkGray.delete();
      }

      // 3. Clean skewed & shadowed 20-question sheet passes alignment sanity and grades 100%
      const cleanPhoto = renderSyntheticPhoto(cv, encoded.qrText, 20, marks, {
        addPerspectiveSkew: true,
        addShadowGradient: true,
      });
      const cleanResult = await gradeAnswerSheetImage(cleanPhoto);
      expect(cleanResult.correctCount).toBe(20);
      expect(cleanResult.scorePercent).toBe(100);
      expect(cleanResult.flaggedCount).toBe(0);

      const warpedClean = detectFiducialsAndWarp(cv, cleanPhoto);
      const cleanSrc = new cv.Mat(warpedClean.height, warpedClean.width, cv.CV_8UC4);
      const cleanGray = new cv.Mat();
      try {
        cleanSrc.data.set(warpedClean.warpedRgba);
        cv.cvtColor(cleanSrc, cleanGray, cv.COLOR_RGBA2GRAY);
        const sanity = verifyPostWarpAlignment(
          cleanGray.data,
          warpedClean.width,
          warpedClean.height,
          20
        );
        expect(sanity.ok).toBe(true);
        expect(sanity.ringMatchRatio).toBeGreaterThanOrEqual(0.9);
        expect(sanity.validMarginStrips).toBe(4);
      } finally {
        cleanSrc.delete();
        cleanGray.delete();
      }

      // 4. Heavily solid-black filled bubbles (all 4 bubbles darkened on every row) still pass
      //    because ring contrast compares against the outer white-paper annulus, not the bubble interior
      const heavilyFilledMarks: BubbleMark[] = [];
      for (let q = 0; q < 20; q++) {
        for (const o of [0, 1, 2, 3] as OptionIndex[]) {
          heavilyFilledMarks.push({
            questionIndex: q,
            optionIndex: o,
            intensity: 10,
            radiusRatio: 0.92,
          });
        }
      }
      const heavyPhoto = renderSyntheticPhoto(cv, encoded.qrText, 20, heavilyFilledMarks, {
        addPerspectiveSkew: true,
        addShadowGradient: true,
      });
      const warpedHeavy = detectFiducialsAndWarp(cv, heavyPhoto);
      const heavySrc = new cv.Mat(warpedHeavy.height, warpedHeavy.width, cv.CV_8UC4);
      const heavyGray = new cv.Mat();
      try {
        heavySrc.data.set(warpedHeavy.warpedRgba);
        cv.cvtColor(heavySrc, heavyGray, cv.COLOR_RGBA2GRAY);
        const sanity = verifyPostWarpAlignment(
          heavyGray.data,
          warpedHeavy.width,
          warpedHeavy.height,
          20
        );
        expect(sanity.ok).toBe(true);
        expect(sanity.ringMatchRatio).toBe(1);
        expect(sanity.validMarginStrips).toBe(4);
      } finally {
        heavySrc.delete();
        heavyGray.delete();
      }
    },
    30_000
  );
});
