import QRCode from 'qrcode';
import { SHEET_LAYOUT } from '../shared/sheetLayout';

export interface QrSvgData {
  /**
   * SVG path commands directly in millimeters within [0..qrWidthMm] x [0..qrHeightMm],
   * designed to be placed inside `<g transform="translate(x, y)">` without any nested `<svg>`.
   */
  pathDMm: string;
  /** Active QR matrix width/height in modules (excluding quiet zone) */
  matrixModules: number;
  /** Total module count including internal quiet zone */
  totalModules: number;
  /** QR version (1..40) */
  version: number;
  /** Effective physical size of a single module in millimeters on A4 */
  moduleSizeMm: number;
}

const INTERNAL_QUIET_ZONE_MODULES = 1;

function fmtMm(v: number): string {
  return Number(v.toFixed(4)).toString();
}

/**
 * Generates an Error Correction Level M QR code as a single crisp SVG path in millimeter
 * coordinates (relative to the top-left of the 38 x 38 mm QR box).
 *
 * Rendering inside `<g transform="translate(x, y)">` instead of a nested `<svg x y>`
 * avoids mobile print engines snapping nested SVGs to (0, 0).
 */
export function buildQrSvgData(qrText: string): QrSvgData {
  const qr = QRCode.create(qrText, { errorCorrectionLevel: 'M' });
  const matrixModules = qr.modules.size;
  const totalModules = matrixModules + INTERNAL_QUIET_ZONE_MODULES * 2;
  const moduleSizeMm = SHEET_LAYOUT.qrFrameMm.w / totalModules;
  const segments: string[] = [];

  for (let row = 0; row < matrixModules; row++) {
    const y0 = fmtMm((row + INTERNAL_QUIET_ZONE_MODULES) * moduleSizeMm);
    const y1 = fmtMm((row + INTERNAL_QUIET_ZONE_MODULES + 1) * moduleSizeMm);
    let col = 0;
    while (col < matrixModules) {
      if (!qr.modules.get(row, col)) {
        col++;
        continue;
      }
      // Merge consecutive dark modules in the same row into a single rectangle subpath
      const startCol = col;
      while (col < matrixModules && qr.modules.get(row, col)) {
        col++;
      }
      const x0 = fmtMm((startCol + INTERNAL_QUIET_ZONE_MODULES) * moduleSizeMm);
      const x1 = fmtMm((col + INTERNAL_QUIET_ZONE_MODULES) * moduleSizeMm);
      segments.push(`M${x0} ${y0}H${x1}V${y1}H${x0}Z`);
    }
  }

  return {
    pathDMm: segments.join(''),
    matrixModules,
    totalModules,
    version: qr.version,
    moduleSizeMm,
  };
}
