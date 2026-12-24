import jsQR from 'jsqr';
import { decodeQrPayload } from '../shared/qrCodec';
import { SHEET_LAYOUT } from '../shared/sheetLayout';
import type { QrPayload, Rect2D } from '../shared/types';
import type { OpenCv, RawRgbaImage } from './opencvLoader';

export interface QrScanResult {
  payload: QrPayload;
  rawQrText: string;
  rotated180: boolean;
  orientedRgba: Uint8ClampedArray;
}

function cropRgbaRect(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  rectNorm: Rect2D,
  extraPadPx = 0
): RawRgbaImage {
  const x0 = Math.max(0, Math.floor(rectNorm.x * imgW) - extraPadPx);
  const y0 = Math.max(0, Math.floor(rectNorm.y * imgH) - extraPadPx);
  const x1 = Math.min(imgW, Math.ceil((rectNorm.x + rectNorm.w) * imgW) + extraPadPx);
  const y1 = Math.min(imgH, Math.ceil((rectNorm.y + rectNorm.h) * imgH) + extraPadPx);

  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  const out = new Uint8ClampedArray(w * h * 4);

  for (let y = 0; y < h; y++) {
    const srcStart = ((y0 + y) * imgW + x0) * 4;
    const dstStart = y * w * 4;
    out.set(rgba.subarray(srcStart, srcStart + w * 4), dstStart);
  }

  return { data: out, width: w, height: h };
}

export function rotateRgba180(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  const totalPixels = width * height;
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < totalPixels; i++) {
    const src = i * 4;
    const dst = (totalPixels - 1 - i) * 4;
    out[dst] = rgba[src]!;
    out[dst + 1] = rgba[src + 1]!;
    out[dst + 2] = rgba[src + 2]!;
    out[dst + 3] = rgba[src + 3]!;
  }
  return out;
}

function tryJsQrWithEnhancement(cv: OpenCv, crop: RawRgbaImage): string | null {
  // Pass 1: Direct raw RGBA jsQR
  const direct = jsQR(crop.data, crop.width, crop.height, {
    inversionAttempts: 'dontInvert',
  });
  if (direct?.data) return direct.data;

  // Pass 2..4: Grayscale Otsu, Adaptive Threshold, and 2x Bicubic + Unsharp Mask via OpenCV.js
  const srcMat = new cv.Mat(crop.height, crop.width, cv.CV_8UC4);
  const gray = new cv.Mat();
  const otsu = new cv.Mat();
  const otsuRgba = new cv.Mat();
  const adaptive = new cv.Mat();
  const adaptiveRgba = new cv.Mat();
  const upscaled = new cv.Mat();
  const blurred = new cv.Mat();
  const sharpened = new cv.Mat();
  const sharpOtsu = new cv.Mat();
  const sharpRgba = new cv.Mat();

  try {
    srcMat.data.set(crop.data);
    cv.cvtColor(srcMat, gray, cv.COLOR_RGBA2GRAY);

    // Pass 2: Otsu global threshold (handles low-contrast uniform lighting)
    cv.threshold(gray, otsu, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
    cv.cvtColor(otsu, otsuRgba, cv.COLOR_GRAY2RGBA);
    const otsuCode = jsQR(
      new Uint8ClampedArray(otsuRgba.data),
      crop.width,
      crop.height,
      { inversionAttempts: 'dontInvert' }
    );
    if (otsuCode?.data) return otsuCode.data;

    // Pass 3: Adaptive Gaussian threshold (handles strong shadows across the QR code)
    const rawBlock = Math.max(15, Math.min(45, Math.round(crop.width / 10)));
    const blockSize = rawBlock % 2 === 0 ? rawBlock + 1 : rawBlock;
    cv.adaptiveThreshold(
      gray,
      adaptive,
      255,
      cv.ADAPTIVE_THRESH_GAUSSIAN_C,
      cv.THRESH_BINARY,
      blockSize,
      6
    );
    cv.cvtColor(adaptive, adaptiveRgba, cv.COLOR_GRAY2RGBA);
    const adaptiveCode = jsQR(
      new Uint8ClampedArray(adaptiveRgba.data),
      crop.width,
      crop.height,
      { inversionAttempts: 'dontInvert' }
    );
    if (adaptiveCode?.data) return adaptiveCode.data;

    // Pass 4: 2x bicubic upscale + unsharp mask + Otsu (recovers dense Version 8-10 QR under slight blur)
    const upW = crop.width * 2;
    const upH = crop.height * 2;
    cv.resize(gray, upscaled, new cv.Size(upW, upH), 0, 0, cv.INTER_CUBIC);
    cv.GaussianBlur(upscaled, blurred, new cv.Size(5, 5), 0);
    cv.addWeighted(upscaled, 1.65, blurred, -0.65, 0, sharpened);
    cv.threshold(sharpened, sharpOtsu, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
    cv.cvtColor(sharpOtsu, sharpRgba, cv.COLOR_GRAY2RGBA);
    const sharpCode = jsQR(new Uint8ClampedArray(sharpRgba.data), upW, upH, {
      inversionAttempts: 'dontInvert',
    });
    if (sharpCode?.data) return sharpCode.data;

    return null;
  } finally {
    srcMat.delete();
    gray.delete();
    otsu.delete();
    otsuRgba.delete();
    adaptive.delete();
    adaptiveRgba.delete();
    upscaled.delete();
    blurred.delete();
    sharpened.delete();
    sharpOtsu.delete();
    sharpRgba.delete();
  }
}

async function tryScanOrientation(
  cv: OpenCv,
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Promise<{ payload: QrPayload; rawQrText: string } | null> {
  // Standard padded QR crop from SHEET_LAYOUT.qrCropNorm (±4 mm padding)
  const crop1 = cropRgbaRect(rgba, width, height, SHEET_LAYOUT.qrCropNorm, 0);
  const raw1 = tryJsQrWithEnhancement(cv, crop1);
  if (raw1) {
    const payload = await decodeQrPayload(raw1);
    return { payload, rawQrText: raw1 };
  }

  // Slightly wider crop (±4 mm additional padding) in case of slight warp drift
  const extraPadPx = Math.round(4 * SHEET_LAYOUT.warpPxPerMm);
  const crop2 = cropRgbaRect(rgba, width, height, SHEET_LAYOUT.qrCropNorm, extraPadPx);
  const raw2 = tryJsQrWithEnhancement(cv, crop2);
  if (raw2) {
    const payload = await decodeQrPayload(raw2);
    return { payload, rawQrText: raw2 };
  }

  return null;
}

/**
 * Crops the QR ROI from the perspective-warped A4 frame, decodes it with jsQR,
 * decrypts the GR1 payload, and automatically retries 180° rotation if the sheet
 * was photographed upside down.
 */
export async function scanWarpedQr(
  cv: OpenCv,
  warpedRgba: Uint8ClampedArray,
  width: number,
  height: number
): Promise<QrScanResult> {
  let firstError: Error | null = null;

  try {
    const normal = await tryScanOrientation(cv, warpedRgba, width, height);
    if (normal) {
      return {
        payload: normal.payload,
        rawQrText: normal.rawQrText,
        rotated180: false,
        orientedRgba: warpedRgba,
      };
    }
  } catch (err) {
    firstError = err instanceof Error ? err : new Error(String(err));
  }

  // Fallback: teacher photographed the answer sheet upside down (180°)
  const rotatedRgba = rotateRgba180(warpedRgba, width, height);
  try {
    const flipped = await tryScanOrientation(cv, rotatedRgba, width, height);
    if (flipped) {
      return {
        payload: flipped.payload,
        rawQrText: flipped.rawQrText,
        rotated180: true,
        orientedRgba: rotatedRgba,
      };
    }
  } catch (err) {
    if (!firstError) {
      firstError = err instanceof Error ? err : new Error(String(err));
    }
  }

  if (firstError) {
    throw firstError;
  }

  throw new Error(
    'קוד ה-QR לא נקרא בצורה ברורה — יש לקרב מעט את המצלמה ולוודא שקוד ה-QR חד ואינו מוסתר או מטושטש.'
  );
}
