import { describe, expect, it } from 'vitest';
import {
  SHEET_LAYOUT,
  frameMmToNorm,
  getBubbleFrameMm,
  getBubbleNorm,
  getBubblePageMm,
  getBubbleWarpPx,
  getColumnHeaderOptionPageMm,
  getQuestionRowGeometry,
  normToFrameMm,
} from '../shared/sheetLayout';
import type { OptionIndex } from '../shared/types';

describe('sheetLayout single source of truth', () => {
  it('defines exact A4 dimensions and symmetric 10x10 mm corner fiducials', () => {
    expect(SHEET_LAYOUT.pageMm).toEqual({ w: 210, h: 297 });
    expect(SHEET_LAYOUT.fiducialSizeMm).toBe(10);
    expect(SHEET_LAYOUT.fiducialCentersPageMm.tl).toEqual({ x: 16, y: 16 });
    expect(SHEET_LAYOUT.fiducialCentersPageMm.tr).toEqual({ x: 194, y: 16 });
    expect(SHEET_LAYOUT.fiducialCentersPageMm.bl).toEqual({ x: 16, y: 281 });
    expect(SHEET_LAYOUT.fiducialCentersPageMm.br).toEqual({ x: 194, y: 281 });
    expect(SHEET_LAYOUT.frameMm).toEqual({ w: 178, h: 265 });
    expect(SHEET_LAYOUT.warpSizePx).toEqual({ w: 1424, h: 2120 });
  });

  it('places the 38x38 mm QR code and padded scanner ROI cleanly inside the fiducial frame', () => {
    expect(SHEET_LAYOUT.qrFrameMm.w).toBe(38);
    expect(SHEET_LAYOUT.qrFrameMm.h).toBe(38);

    // Clear of TL fiducial (which extends to +5 mm in frame space)
    expect(SHEET_LAYOUT.qrFrameMm.x).toBeGreaterThanOrEqual(SHEET_LAYOUT.fiducialHalfMm + 5);
    expect(SHEET_LAYOUT.qrFrameMm.y).toBeGreaterThanOrEqual(SHEET_LAYOUT.fiducialHalfMm + 5);

    // Normalized QR & crop ROI strictly within [0, 1]
    for (const rect of [SHEET_LAYOUT.qrNorm, SHEET_LAYOUT.qrCropNorm]) {
      expect(rect.x).toBeGreaterThan(0);
      expect(rect.y).toBeGreaterThan(0);
      expect(rect.x + rect.w).toBeLessThan(1);
      expect(rect.y + rect.h).toBeLessThan(1);
    }
  });

  it('places column header option letters at exact y=79.0 mm page (63.0 mm frame)', () => {
    expect(SHEET_LAYOUT.columnHeaderYFrameMm).toBe(63.0);
    expect(SHEET_LAYOUT.columnHeaderYPageMm).toBe(79.0);
    for (const colIdx of [0, 1] as const) {
      for (const optIdx of [0, 1, 2, 3] as OptionIndex[]) {
        const pt = getColumnHeaderOptionPageMm(colIdx, optIdx);
        expect(pt.y).toBe(79.0);
      }
    }
  });

  it('preserves RTL ordering for all 30 questions and keeps bubbles inside safe bounds', () => {
    const r = SHEET_LAYOUT.bubbleRadiusMm;
    const bgOuterR = r * SHEET_LAYOUT.bgRingOuterRatio;

    // Column 0 (Q1..Q15) sits to the RIGHT of Column 1 (Q16..Q30)
    const q1Opt0 = getBubbleFrameMm(0, 0);
    const q16Opt0 = getBubbleFrameMm(15, 0);
    expect(q1Opt0.x).toBeGreaterThan(q16Opt0.x);

    for (let q = 0; q < SHEET_LAYOUT.maxQuestions; q++) {
      const row = getQuestionRowGeometry(q);
      const ptsFrame = ([0, 1, 2, 3] as OptionIndex[]).map((o) => getBubbleFrameMm(q, o));
      const ptsNorm = ([0, 1, 2, 3] as OptionIndex[]).map((o) => getBubbleNorm(q, o));
      const ptsPage = ([0, 1, 2, 3] as OptionIndex[]).map((o) => getBubblePageMm(q, o));
      const ptsWarp = ([0, 1, 2, 3] as OptionIndex[]).map((o) => getBubbleWarpPx(q, o));

      // Within each row: question # is to the right of א, and א > ב > ג > ד leftward
      expect(row.questionNumXFrameMm).toBeGreaterThan(ptsFrame[0]!.x + r + 5);
      expect(ptsFrame[0]!.x).toBeGreaterThan(ptsFrame[1]!.x);
      expect(ptsFrame[1]!.x).toBeGreaterThan(ptsFrame[2]!.x);
      expect(ptsFrame[2]!.x).toBeGreaterThan(ptsFrame[3]!.x);

      for (let o = 0; o < 4; o++) {
        const nf = ptsNorm[o]!;
        const pf = ptsFrame[o]!;
        const pp = ptsPage[o]!;
        const wp = ptsWarp[o]!;

        expect(nf.x).toBeGreaterThan(0.05);
        expect(nf.x).toBeLessThan(0.95);
        expect(nf.y).toBeGreaterThan(0.2);
        expect(nf.y).toBeLessThan(0.95);

        // Clear of bottom fiducials (frame y = 260 mm) and side fiducials (frame x = 5..173 mm)
        expect(pf.x - r).toBeGreaterThan(SHEET_LAYOUT.fiducialHalfMm + 5);
        expect(pf.x + r).toBeLessThan(SHEET_LAYOUT.frameMm.w - SHEET_LAYOUT.fiducialHalfMm - 5);
        expect(pf.y + r).toBeLessThan(SHEET_LAYOUT.frameMm.h - SHEET_LAYOUT.fiducialHalfMm - 10);

        // Page mm matches TL center offset
        expect(pp.x).toBeCloseTo(SHEET_LAYOUT.fiducialCentersPageMm.tl.x + pf.x, 6);
        expect(pp.y).toBeCloseTo(SHEET_LAYOUT.fiducialCentersPageMm.tl.y + pf.y, 6);

        // Warp px matches 8 px/mm
        expect(wp.x).toBeCloseTo(pf.x * SHEET_LAYOUT.warpPxPerMm, 6);
        expect(wp.y).toBeCloseTo(pf.y * SHEET_LAYOUT.warpPxPerMm, 6);

        // Local white-paper annulus never touches horizontal neighbor bubble stroke
        if (o < 3) {
          const dx = ptsFrame[o]!.x - ptsFrame[o + 1]!.x;
          expect(dx - r).toBeGreaterThan(bgOuterR + 1);
        }
      }

      // Local white-paper annulus never touches vertical neighbor bubble stroke
      if (row.rowIndex < SHEET_LAYOUT.rowsPerColumn - 1) {
        const dy = SHEET_LAYOUT.rowPitchMm;
        expect(dy - r).toBeGreaterThan(bgOuterR + 1);
      }
    }
  });

  it('round-trips frameMmToNorm and normToFrameMm accurately', () => {
    const sample = { x: 102.5, y: 170.0 };
    const roundTripped = normToFrameMm(frameMmToNorm(sample));
    expect(roundTripped.x).toBeCloseTo(sample.x, 8);
    expect(roundTripped.y).toBeCloseTo(sample.y, 8);
  });

  it('throws on out-of-range question indices', () => {
    expect(() => getBubbleNorm(-1, 0)).toThrow(RangeError);
    expect(() => getBubbleNorm(30, 0)).toThrow(RangeError);
  });
});
