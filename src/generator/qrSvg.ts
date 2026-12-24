import QRCode from 'qrcode';
import { SHEET_LAYOUT } from '../shared/sheetLayout';

export interface QrSvgData {
  /** SVG path commands in module coordinate space [0..totalModules] */
  pathD: string;
  /** Active QR matrix width/height in modules (excluding quiet zone) */
  matrixModules: number;
  /** Total viewBox dimension including internal quiet zone */
  totalModules: number;
  /** QR version (1..40) */
  version: number;
  /** Effective physical size of a single module in millimeters on A4 */
  moduleSizeMm: number;
}

const INTERNAL_QUIET_ZONE_MODULES = 1;

/**
 * Generates an Error Correction Level M QR code as a single crisp SVG path.
 * Uses a 1-module internal quiet zone (in addition to >= 5 mm surrounding paper margin)
 * to maximize physical module size within the 38 x 38 mm QR box.
 */
export function buildQrSvgData(qrText: string): QrSvgData {
  const qr = QRCode.create(qrText, { errorCorrectionLevel: 'M' });
  const matrixModules = qr.modules.size;
  const totalModules = matrixModules + INTERNAL_QUIET_ZONE_MODULES * 2;
  const segments: string[] = [];

  for (let row = 0; row < matrixModules; row++) {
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
      const runLen = col - startCol;
      const x = startCol + INTERNAL_QUIET_ZONE_MODULES;
      const y = row + INTERNAL_QUIET_ZONE_MODULES;
      segments.push(`M${x} ${y}h${runLen}v1h-${runLen}z`);
    }
  }

  return {
    pathD: segments.join(''),
    matrixModules,
    totalModules,
    version: qr.version,
    moduleSizeMm: SHEET_LAYOUT.qrFrameMm.w / totalModules,
  };
}
