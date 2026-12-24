import jsQR from 'jsqr';
import { QR_PREFIX } from '../shared/qrCodec';
import { SHEET_LAYOUT } from '../shared/sheetLayout';
import type { Point2D, Rect2D } from '../shared/types';
import { detectFiducialsInImage, type FiducialQuad } from './fiducials';
import type { OpenCv, RawRgbaImage } from './opencvLoader';

export type LiveDetectionState = 'searching' | 'fiducials_only' | 'ready';

export interface LiveProbeResult {
  state: LiveDetectionState;
  /** Fiducial corners normalized to [0..1] x [0..1] of the camera frame */
  fiducialsNorm: FiducialQuad | null;
  /** True when a valid GR1: QR code was detected inside the sheet's QR region */
  qrValid: boolean;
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
 * Checks whether a small warped RGBA patch contains a QR code starting with "GR1:".
 * Tries raw jsQR first, then fast Otsu binarization. Strictly frees all cv.Mat instances.
 */
function checkQrPatchForGr1(cv: OpenCv, patchRgba: Uint8ClampedArray, size: number): boolean {
  const direct = jsQR(patchRgba, size, size, { inversionAttempts: 'dontInvert' });
  if (direct?.data?.startsWith(QR_PREFIX)) return true;

  const src = new cv.Mat(size, size, cv.CV_8UC4);
  const gray = new cv.Mat();
  const otsu = new cv.Mat();
  const otsuRgba = new cv.Mat();

  try {
    src.data.set(patchRgba);
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.threshold(gray, otsu, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
    cv.cvtColor(otsu, otsuRgba, cv.COLOR_GRAY2RGBA);
    const bin = jsQR(new Uint8ClampedArray(otsuRgba.data), size, size, {
      inversionAttempts: 'dontInvert',
    });
    return Boolean(bin?.data?.startsWith(QR_PREFIX));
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
 * without warping the full A4 sheet.
 */
function probeQrInsideFiducials(
  cv: OpenCv,
  qrSourceImage: RawRgbaImage,
  fiducialsInSource: FiducialQuad
): boolean {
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
        if (checkQrPatchForGr1(cv, new Uint8ClampedArray(patchMat.data), LIVE_QR_PATCH_PX)) {
          return true;
        }
      } finally {
        qrSrcPts.delete();
        patchH?.delete();
        patchMat.delete();
      }
    }

    return false;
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
 * 1. Detects the 4 corner fiducials on `previewFrame` (~640px).
 * 2. If found, optionally uses a higher-res QR source image (or `previewFrame` directly)
 *    to warp ONLY the 240x240 QR ROI and verify a `GR1:` QR code is readable.
 */
export function probeLiveCameraFrame(
  cv: OpenCv,
  previewFrame: RawRgbaImage,
  qrFrame?: RawRgbaImage | (() => RawRgbaImage)
): LiveProbeResult {
  const fiducialsPx = detectFiducialsInImage(cv, previewFrame, 640);
  if (!fiducialsPx) {
    return {
      state: 'searching',
      fiducialsNorm: null,
      qrValid: false,
    };
  }

  const fiducialsNorm: FiducialQuad = {
    tl: { x: fiducialsPx.tl.x / previewFrame.width, y: fiducialsPx.tl.y / previewFrame.height },
    tr: { x: fiducialsPx.tr.x / previewFrame.width, y: fiducialsPx.tr.y / previewFrame.height },
    bl: { x: fiducialsPx.bl.x / previewFrame.width, y: fiducialsPx.bl.y / previewFrame.height },
    br: { x: fiducialsPx.br.x / previewFrame.width, y: fiducialsPx.br.y / previewFrame.height },
  };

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

  const qrValid = probeQrInsideFiducials(cv, qrSource, fiducialsInQrSource);

  return {
    state: qrValid ? 'ready' : 'fiducials_only',
    fiducialsNorm,
    qrValid,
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
