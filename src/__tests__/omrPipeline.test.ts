import QRCode from 'qrcode';
import { describe, expect, it } from 'vitest';
import { areFiducialsStable, probeLiveCameraFrame } from '../omr/livePreview';
import { loadOpenCv, type OpenCv, type RawRgbaImage } from '../omr/opencvLoader';
import { applyManualOverrides, gradeAnswerSheetImage } from '../omr/pipeline';
import { encodeQrPayload } from '../shared/qrCodec';
import { SHEET_LAYOUT, getBubblePageMm } from '../shared/sheetLayout';
import type { OptionIndex } from '../shared/types';

interface BubbleMark {
  questionIndex: number;
  optionIndex: OptionIndex;
  /** Intensity 0=black .. 255=white */
  intensity: number;
  /** Fraction of bubble radius filled (e.g. 0.75 for solid fill) */
  radiusRatio: number;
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
    addShadowGradient?: boolean;
  } = {}
): RawRgbaImage {
  const pxPerMm = 6;
  const pageW = Math.round(SHEET_LAYOUT.pageMm.w * pxPerMm); // 1260
  const pageH = Math.round(SHEET_LAYOUT.pageMm.h * pxPerMm); // 1782
  const pageRgba = new Uint8ClampedArray(pageW * pageH * 4);

  // Off-white paper background
  drawFilledRect(pageRgba, pageW, pageH, 0, 0, pageW - 1, pageH - 1, 248, 248, 246);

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
  for (let q = 0; q < questionCount; q++) {
    for (const o of [0, 1, 2, 3] as OptionIndex[]) {
      const pt = getBubblePageMm(q, o);
      drawCircle(pageRgba, pageW, pageH, pt.x * pxPerMm, pt.y * pxPerMm, bubbleR, strokePx, 255, 136);
    }
  }

  // Student pen/pencil marks
  for (const mark of marks) {
    const pt = getBubblePageMm(mark.questionIndex, mark.optionIndex);
    drawCircle(
      pageRgba,
      pageW,
      pageH,
      pt.x * pxPerMm,
      pt.y * pxPerMm,
      bubbleR * mark.radiusRatio,
      0,
      mark.intensity,
      null
    );
  }

  // Project onto a larger "camera photo" canvas with a desk backdrop + perspective skew
  const camW = 1520;
  const camH = 2040;
  const srcMat = new cv.Mat(pageH, pageW, cv.CV_8UC4);
  const dstMat = new cv.Mat(camH, camW, cv.CV_8UC4);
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
    const dCorners = options.addPerspectiveSkew
      ? [160, 135, 1345, 95, 95, 1890, 1425, 1935]
      : [130, 129, 1390, 129, 130, 1911, 1390, 1911];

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

    const out = new Uint8ClampedArray(dstMat.data);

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
      const driveUrl =
        'https://drive.google.com/file/d/1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW/view?usp=sharing';

      const encoded = await encodeQrPayload({
        t: 'מבחן מסכם במתמטיקה',
        v: 'טור א',
        k: answerKey,
        u: driveUrl,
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
          // Q18 (Column 1, left side): Faint/partial pencil smudge -> MUST flag for manual review
          marks.push({
            questionIndex: q,
            optionIndex: correct,
            intensity: 165,
            radiusRatio: 0.55,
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
        u: 'https://drive.google.com/file/d/1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW/view',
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
});
