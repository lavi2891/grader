import jsQR from 'jsqr';
import { QR_PREFIX } from '../shared/qrCodec';
import { SHEET_LAYOUT } from '../shared/sheetLayout';
import type { Point2D, Rect2D } from '../shared/types';
import {
  FIDUCIAL_QUALITY_THRESHOLDS,
  FIDUCIAL_SEARCH_LOOSE_BOUNDS,
  detectFiducialsInImage,
  measureFiducialQuadMetrics,
  type FiducialQuad,
} from './fiducials';
import type { OpenCv, RawRgbaImage } from './opencvLoader';

export type LiveDetectionState =
  | 'searching'
  | 'quality_warning'
  | 'fiducials_only'
  | 'ready';

export type LiveQualityIssue = 'too_far' | 'too_skewed' | 'blurry';

export interface LiveQualityThresholds {
  /** Minimum enclosed fiducial-quad area as a fraction of the camera frame */
  minCoverage: number;
  /** Maximum opposite-edge trapezoid skew ratio */
  maxSkewRatio: number;
  /** Minimum lighting-normalized 3x3 Laplacian variance on the warped 240x240 QR patch */
  minSharpnessVariance: number;
}

export const LIVE_QUALITY_THRESHOLDS: Readonly<LiveQualityThresholds> = {
  /** Minimum enclosed fiducial-quad area as a fraction of the camera frame (~18%) */
  minCoverage: FIDUCIAL_QUALITY_THRESHOLDS.minCoverage,
  /** Maximum opposite-edge trapezoid skew ratio (~1.42x — comfortable angle & shadow avoidance) */
  maxSkewRatio: FIDUCIAL_QUALITY_THRESHOLDS.maxSkewRatio,
  /**
   * Minimum lighting-normalized 3x3 Laplacian variance on the warped 240x240 QR patch.
   * Sharp printed sheets typically score ~2,000..10,000+, while out-of-focus/motion-blurred
   * frames drop below ~500.
   */
  minSharpnessVariance: 550,
} as const;

/**
 * More permissive preset for optional "סריקה גמישה" (Flexible Mode) in tricky classroom lighting
 * or rapid batch scanning. Post-warp alignment sanity checks (`verifyPostWarpAlignment`) and QR
 * decoding remain strictly enforced after capture.
 */
export const FLEXIBLE_LIVE_QUALITY_THRESHOLDS: Readonly<LiveQualityThresholds> = {
  /** Allows holding the phone slightly farther (~14% frame coverage) */
  minCoverage: 0.14,
  /** Allows steeper handheld angle (~1.55x opposite-edge skew) */
  maxSkewRatio: 1.55,
  /** Lower Laplacian sharpness floor for dim/low-contrast classroom lighting */
  minSharpnessVariance: 320,
} as const;

export const LIVE_QUALITY_NUDGES_HE: Record<LiveQualityIssue, string> = {
  too_far: 'קרב את המצלמה',
  too_skewed: 'יישר מעל הדף',
  blurry: 'המתן לפוקוס',
};

export interface LiveProbeMetrics {
  coverage: number;
  maxSkewRatio: number;
  sharpnessVariance: number | null;
}

export interface LiveProbeResult {
  state: LiveDetectionState;
  /** Fiducial corners normalized to [0..1] x [0..1] of the camera frame */
  fiducialsNorm: FiducialQuad | null;
  /** True when a valid GR1: QR code was detected inside the sheet's QR region */
  qrValid: boolean;
  /** Raw decoded GR1: QR string when readable (used for same-sheet debounce in live batch mode) */
  qrText: string | null;
  /** Active capture-quality gate blocking auto-capture, if any */
  qualityIssue: LiveQualityIssue | null;
  /** Short Hebrew framing/focus nudge displayed on the live overlay */
  nudgeHe: string | null;
  /** Diagnostic quality metrics when 4 fiducials are detected */
  metrics: LiveProbeMetrics | null;
}

const LIVE_QR_PATCH_PX = 240;

/**
 * Projects a single point from canonical [0..1] fiducial-frame coordinates into
 * image coordinates using a 3x3 double homography matrix (row-major length 9).
 */
function projectPoint(h: Float64Array, u: number, v: number): Point2D {
  const denom = h[6]! * u + h[7]! * v + h[8]!;
  return {
    x: (h[0]! * u + h[1]! * v + h[2]!) / denom,
    y: (h[3]! * u + h[4]! * v + h[5]!) / denom,
  };
}

/**
 * Computes a lighting-normalized 3x3 discrete Laplacian variance on a grayscale patch
 * (`[0, 1, 0; 1, -4, 1; 0, 1, 0]`) in pure JS with zero extra WASM allocations.
 * Normalizing by local 85th-percentile paper luminance keeps sharp sheets under heavy
 * shadows on the same scale as bright daylight.
 */
export function computeNormalizedLaplacianVariance(
  grayData: Uint8Array,
  width: number,
  height: number
): number {
  if (width < 3 || height < 3) return 0;

  // Estimate local paper white using 85th percentile on a strided subsample
  const lumSamples: number[] = [];
  for (let y = 2; y < height - 2; y += 4) {
    const rowOff = y * width;
    for (let x = 2; x < width - 2; x += 4) {
      lumSamples.push(grayData[rowOff + x]!);
    }
  }
  let paperLum = 240;
  if (lumSamples.length > 0) {
    lumSamples.sort((a, b) => a - b);
    paperLum = lumSamples[Math.floor(lumSamples.length * 0.85)]!;
  }
  const lumScale = 240 / Math.max(paperLum, 60);

  let sum = 0;
  let sumSq = 0;
  let count = 0;

  for (let y = 1; y < height - 1; y++) {
    const rowOff = y * width;
    const prevOff = rowOff - width;
    const nextOff = rowOff + width;
    for (let x = 1; x < width - 1; x++) {
      const center = grayData[rowOff + x]!;
      const lap =
        grayData[prevOff + x]! +
        grayData[nextOff + x]! +
        grayData[rowOff + x - 1]! +
        grayData[rowOff + x + 1]! -
        4 * center;
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }

  if (count === 0) return 0;
  const mean = sum / count;
  const rawVariance = Math.max(0, sumSq / count - mean * mean);
  return rawVariance * lumScale * lumScale;
}

/**
 * Analyzes a small warped RGBA QR patch for both lighting-normalized Laplacian sharpness
 * and a valid `GR1:` QR code (direct jsQR first, then fast Otsu binarization).
 * Strictly frees all cv.Mat instances in try/finally.
 */
function analyzeQrPatch(
  cv: OpenCv,
  patchRgba: Uint8ClampedArray,
  size: number
): { qrValid: boolean; qrText: string | null; sharpnessVariance: number } {
  const src = new cv.Mat(size, size, cv.CV_8UC4);
  const gray = new cv.Mat();
  const otsu = new cv.Mat();
  const otsuRgba = new cv.Mat();

  try {
    src.data.set(patchRgba);
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    const sharpnessVariance = computeNormalizedLaplacianVariance(gray.data, size, size);

    const direct = jsQR(patchRgba, size, size, { inversionAttempts: 'dontInvert' });
    if (direct?.data?.startsWith(QR_PREFIX)) {
      return { qrValid: true, qrText: direct.data, sharpnessVariance };
    }

    cv.threshold(gray, otsu, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
    cv.cvtColor(otsu, otsuRgba, cv.COLOR_GRAY2RGBA);
    const bin = jsQR(new Uint8ClampedArray(otsuRgba.data), size, size, {
      inversionAttempts: 'dontInvert',
    });
    const binText = bin?.data?.startsWith(QR_PREFIX) ? bin.data : null;
    return {
      qrValid: Boolean(binText),
      qrText: binText,
      sharpnessVariance,
    };
  } finally {
    src.delete();
    gray.delete();
    otsu.delete();
    otsuRgba.delete();
  }
}

/**
 * Computes a fast homography from canonical [0..1] fiducial frame to `fiducials`
 * and directly warps ONLY the 240x240 QR ROI (checking 0° and 180° orientations)
 * to measure sharpness and verify a `GR1:` QR code without warping the full A4 sheet.
 */
function probeQrAndSharpnessInsideFiducials(
  cv: OpenCv,
  qrSourceImage: RawRgbaImage,
  fiducialsInSource: FiducialQuad
): { qrValid: boolean; qrText: string | null; sharpnessVariance: number } {
  const srcMat = new cv.Mat(qrSourceImage.height, qrSourceImage.width, cv.CV_8UC4);
  const unitPts = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, 1, 0, 0, 1, 1, 1]);
  const quadPts = cv.matFromArray(4, 1, cv.CV_32FC2, [
    fiducialsInSource.tl.x,
    fiducialsInSource.tl.y,
    fiducialsInSource.tr.x,
    fiducialsInSource.tr.y,
    fiducialsInSource.bl.x,
    fiducialsInSource.bl.y,
    fiducialsInSource.br.x,
    fiducialsInSource.br.y,
  ]);
  let frameToImgH: InstanceType<OpenCv['Mat']> | null = null;
  const qrDstPts = cv.matFromArray(4, 1, cv.CV_32FC2, [
    0,
    0,
    LIVE_QR_PATCH_PX,
    0,
    0,
    LIVE_QR_PATCH_PX,
    LIVE_QR_PATCH_PX,
    LIVE_QR_PATCH_PX,
  ]);

  try {
    srcMat.data.set(qrSourceImage.data);
    frameToImgH = cv.getPerspectiveTransform(unitPts, quadPts);
    const hData = new Float64Array(frameToImgH.data64F);

    const qrRect = SHEET_LAYOUT.qrCropNorm;
    // Check both 0° (top-left of frame) and 180° rotated (bottom-right of frame)
    const candidateRects: Array<{ rect: Rect2D; flip180: boolean }> = [
      { rect: qrRect, flip180: false },
      {
        rect: {
          x: 1 - (qrRect.x + qrRect.w),
          y: 1 - (qrRect.y + qrRect.h),
          w: qrRect.w,
          h: qrRect.h,
        },
        flip180: true,
      },
    ];

    let maxSharpness = 0;

    for (const { rect, flip180 } of candidateRects) {
      const pTL = projectPoint(hData, rect.x, rect.y);
      const pTR = projectPoint(hData, rect.x + rect.w, rect.y);
      const pBL = projectPoint(hData, rect.x, rect.y + rect.h);
      const pBR = projectPoint(hData, rect.x + rect.w, rect.y + rect.h);

      const qrSrcPts = cv.matFromArray(
        4,
        1,
        cv.CV_32FC2,
        flip180
          ? [pBR.x, pBR.y, pBL.x, pBL.y, pTR.x, pTR.y, pTL.x, pTL.y]
          : [pTL.x, pTL.y, pTR.x, pTR.y, pBL.x, pBL.y, pBR.x, pBR.y]
      );
      let patchH: InstanceType<OpenCv['Mat']> | null = null;
      const patchMat = new cv.Mat();

      try {
        patchH = cv.getPerspectiveTransform(qrSrcPts, qrDstPts);
        cv.warpPerspective(
          srcMat,
          patchMat,
          patchH,
          new cv.Size(LIVE_QR_PATCH_PX, LIVE_QR_PATCH_PX),
          cv.INTER_LINEAR,
          cv.BORDER_CONSTANT,
          new cv.Scalar(255, 255, 255, 255)
        );
        const analysis = analyzeQrPatch(
          cv,
          new Uint8ClampedArray(patchMat.data),
          LIVE_QR_PATCH_PX
        );
        if (analysis.sharpnessVariance > maxSharpness) {
          maxSharpness = analysis.sharpnessVariance;
        }
        if (analysis.qrValid) {
          return {
            qrValid: true,
            qrText: analysis.qrText,
            sharpnessVariance: analysis.sharpnessVariance,
          };
        }
      } finally {
        qrSrcPts.delete();
        patchH?.delete();
        patchMat.delete();
      }
    }

    return { qrValid: false, qrText: null, sharpnessVariance: maxSharpness };
  } finally {
    srcMat.delete();
    unitPts.delete();
    quadPts.delete();
    frameToImgH?.delete();
    qrDstPts.delete();
  }
}

/**
 * Lightweight live viewfinder probe (~25-45 ms on a 640px frame):
 * 1. Detects the 4 corner fiducials on `previewFrame` (~640px) with loose tracking bounds
 *    so distant/tilted sheets still produce actionable Hebrew nudges and allow manual capture.
 * 2. Enforces capture-quality gates before allowing auto-capture (default or flexible preset):
 *    - Sheet coverage >= minCoverage ("קרב את המצלמה")
 *    - Trapezoid skew ratio <= maxSkewRatio ("יישר מעל הדף")
 *    - Normalized Laplacian sharpness >= minSharpnessVariance ("המתן לפוקוס")
 * 3. Warps ONLY the 240x240 QR ROI on `qrFrame` (or `previewFrame`) to verify `GR1:`.
 */
export function probeLiveCameraFrame(
  cv: OpenCv,
  previewFrame: RawRgbaImage,
  qrFrame?: RawRgbaImage | (() => RawRgbaImage),
  thresholds?: Partial<LiveQualityThresholds>
): LiveProbeResult {
  const activeThresholds: LiveQualityThresholds = {
    minCoverage: thresholds?.minCoverage ?? LIVE_QUALITY_THRESHOLDS.minCoverage,
    maxSkewRatio: thresholds?.maxSkewRatio ?? LIVE_QUALITY_THRESHOLDS.maxSkewRatio,
    minSharpnessVariance:
      thresholds?.minSharpnessVariance ?? LIVE_QUALITY_THRESHOLDS.minSharpnessVariance,
  };

  const fiducialsPx = detectFiducialsInImage(cv, previewFrame, {
    maxWorkDimension: 640,
    ...FIDUCIAL_SEARCH_LOOSE_BOUNDS,
  });
  if (!fiducialsPx) {
    return {
      state: 'searching',
      fiducialsNorm: null,
      qrValid: false,
      qrText: null,
      qualityIssue: null,
      nudgeHe: null,
      metrics: null,
    };
  }

  const fiducialsNorm: FiducialQuad = {
    tl: { x: fiducialsPx.tl.x / previewFrame.width, y: fiducialsPx.tl.y / previewFrame.height },
    tr: { x: fiducialsPx.tr.x / previewFrame.width, y: fiducialsPx.tr.y / previewFrame.height },
    bl: { x: fiducialsPx.bl.x / previewFrame.width, y: fiducialsPx.bl.y / previewFrame.height },
    br: { x: fiducialsPx.br.x / previewFrame.width, y: fiducialsPx.br.y / previewFrame.height },
  };

  const quadMetrics = measureFiducialQuadMetrics(
    fiducialsPx,
    previewFrame.width,
    previewFrame.height
  );

  // Gate 1: Sheet too far from camera (< activeThresholds.minCoverage)
  if (quadMetrics.coverage < activeThresholds.minCoverage) {
    return {
      state: 'quality_warning',
      fiducialsNorm,
      qrValid: false,
      qrText: null,
      qualityIssue: 'too_far',
      nudgeHe: LIVE_QUALITY_NUDGES_HE.too_far,
      metrics: {
        coverage: quadMetrics.coverage,
        maxSkewRatio: quadMetrics.maxSkewRatio,
        sharpnessVariance: null,
      },
    };
  }

  // Gate 2: Excessive perspective tilt (> activeThresholds.maxSkewRatio)
  if (quadMetrics.maxSkewRatio > activeThresholds.maxSkewRatio) {
    return {
      state: 'quality_warning',
      fiducialsNorm,
      qrValid: false,
      qrText: null,
      qualityIssue: 'too_skewed',
      nudgeHe: LIVE_QUALITY_NUDGES_HE.too_skewed,
      metrics: {
        coverage: quadMetrics.coverage,
        maxSkewRatio: quadMetrics.maxSkewRatio,
        sharpnessVariance: null,
      },
    };
  }

  const resolvedQrSource = typeof qrFrame === 'function' ? qrFrame() : qrFrame;
  const qrSource = resolvedQrSource ?? previewFrame;
  const fiducialsInQrSource: FiducialQuad =
    qrSource === previewFrame
      ? fiducialsPx
      : {
          tl: { x: fiducialsNorm.tl.x * qrSource.width, y: fiducialsNorm.tl.y * qrSource.height },
          tr: { x: fiducialsNorm.tr.x * qrSource.width, y: fiducialsNorm.tr.y * qrSource.height },
          bl: { x: fiducialsNorm.bl.x * qrSource.width, y: fiducialsNorm.bl.y * qrSource.height },
          br: { x: fiducialsNorm.br.x * qrSource.width, y: fiducialsNorm.br.y * qrSource.height },
        };

  const { qrValid, qrText, sharpnessVariance } = probeQrAndSharpnessInsideFiducials(
    cv,
    qrSource,
    fiducialsInQrSource
  );

  const metrics: LiveProbeMetrics = {
    coverage: quadMetrics.coverage,
    maxSkewRatio: quadMetrics.maxSkewRatio,
    sharpnessVariance,
  };

  // Gate 3: Out-of-focus / blurry frame
  if (sharpnessVariance < activeThresholds.minSharpnessVariance) {
    return {
      state: 'quality_warning',
      fiducialsNorm,
      qrValid,
      qrText,
      qualityIssue: 'blurry',
      nudgeHe: LIVE_QUALITY_NUDGES_HE.blurry,
      metrics,
    };
  }

  return {
    state: qrValid ? 'ready' : 'fiducials_only',
    fiducialsNorm,
    qrValid,
    qrText,
    qualityIssue: null,
    nudgeHe: null,
    metrics,
  };
}

/**
 * Checks whether two consecutive normalized fiducial quads are steady enough for auto-capture
 * (every corner moved by less than `maxCornerDelta`, default 3.5% of frame size).
 */
export function areFiducialsStable(
  prev: FiducialQuad | null,
  curr: FiducialQuad | null,
  maxCornerDelta = 0.035
): boolean {
  if (!prev || !curr) return false;
  const corners: Array<keyof FiducialQuad> = ['tl', 'tr', 'bl', 'br'];
  for (const key of corners) {
    const d = Math.hypot(prev[key].x - curr[key].x, prev[key].y - curr[key].y);
    if (d > maxCornerDelta) return false;
  }
  return true;
}
