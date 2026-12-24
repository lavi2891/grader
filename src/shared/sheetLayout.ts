import type { OptionIndex, Point2D, Rect2D } from './types';

/**
 * SINGLE SOURCE OF TRUTH for the printable A4 RTL answer sheet geometry
 * and the classical OpenCV.js OMR engine.
 *
 * Coordinate spaces:
 * 1. Page mm: ISO A4 portrait [0..210] x [0..297] (SVG viewBox="0 0 210 297").
 * 2. Frame mm: Origin (0, 0) at the CENTER of the top-left corner fiducial,
 *    extending to (178, 265) at the CENTER of the bottom-right fiducial.
 * 3. Normalized [0..1]: Frame mm divided by (178, 265).
 * 4. Warp px: Normalized [0..1] multiplied by (1424, 2120) (8 px/mm).
 */

const PAGE_W_MM = 210;
const PAGE_H_MM = 297;

const FIDUCIAL_SIZE_MM = 10;
const FIDUCIAL_HALF_MM = FIDUCIAL_SIZE_MM / 2;
const FIDUCIAL_MARGIN_MM = 11;

const FIDUCIAL_TL: Point2D = {
  x: FIDUCIAL_MARGIN_MM + FIDUCIAL_HALF_MM, // 16 mm
  y: FIDUCIAL_MARGIN_MM + FIDUCIAL_HALF_MM, // 16 mm
};
const FIDUCIAL_TR: Point2D = {
  x: PAGE_W_MM - FIDUCIAL_MARGIN_MM - FIDUCIAL_HALF_MM, // 194 mm
  y: FIDUCIAL_MARGIN_MM + FIDUCIAL_HALF_MM, // 16 mm
};
const FIDUCIAL_BL: Point2D = {
  x: FIDUCIAL_MARGIN_MM + FIDUCIAL_HALF_MM, // 16 mm
  y: PAGE_H_MM - FIDUCIAL_MARGIN_MM - FIDUCIAL_HALF_MM, // 281 mm
};
const FIDUCIAL_BR: Point2D = {
  x: PAGE_W_MM - FIDUCIAL_MARGIN_MM - FIDUCIAL_HALF_MM, // 194 mm
  y: PAGE_H_MM - FIDUCIAL_MARGIN_MM - FIDUCIAL_HALF_MM, // 281 mm
};

const FRAME_W_MM = FIDUCIAL_TR.x - FIDUCIAL_TL.x; // 178 mm
const FRAME_H_MM = FIDUCIAL_BL.y - FIDUCIAL_TL.y; // 265 mm

const WARP_PX_PER_MM = 8;
const WARP_W_PX = FRAME_W_MM * WARP_PX_PER_MM; // 1424 px
const WARP_H_PX = FRAME_H_MM * WARP_PX_PER_MM; // 2120 px

const QR_FRAME_MM: Rect2D = {
  x: 12,
  y: 10,
  w: 38,
  h: 38,
};
const QR_CROP_PADDING_MM = 4;

export interface ColumnSpec {
  readonly index: 0 | 1;
  readonly colLeftFrameMm: number;
  readonly colRightFrameMm: number;
  readonly questionNumXFrameMm: number;
  /** Option X centers in RTL order: [א, ב, ג, ד] (decreasing X from right to left) */
  readonly optionXFrameMm: readonly [number, number, number, number];
}

const COLUMNS: readonly [ColumnSpec, ColumnSpec] = [
  // Column 0 (Right side): Questions 1..15
  {
    index: 0,
    colLeftFrameMm: 94,
    colRightFrameMm: 166,
    questionNumXFrameMm: 163.5,
    optionXFrameMm: [144.5, 130.5, 116.5, 102.5],
  },
  // Column 1 (Left side): Questions 16..30
  {
    index: 1,
    colLeftFrameMm: 12,
    colRightFrameMm: 84,
    questionNumXFrameMm: 81.5,
    optionXFrameMm: [62.5, 48.5, 34.5, 20.5],
  },
] as const;

export function frameMmToNorm(p: Point2D): Point2D {
  return {
    x: p.x / FRAME_W_MM,
    y: p.y / FRAME_H_MM,
  };
}

export function normToFrameMm(p: Point2D): Point2D {
  return {
    x: p.x * FRAME_W_MM,
    y: p.y * FRAME_H_MM,
  };
}

export function frameMmToPageMm(p: Point2D): Point2D {
  return {
    x: FIDUCIAL_TL.x + p.x,
    y: FIDUCIAL_TL.y + p.y,
  };
}

export function normToWarpPx(p: Point2D): Point2D {
  return {
    x: p.x * WARP_W_PX,
    y: p.y * WARP_H_PX,
  };
}

export function frameRectToPageRect(r: Rect2D): Rect2D {
  return {
    x: FIDUCIAL_TL.x + r.x,
    y: FIDUCIAL_TL.y + r.y,
    w: r.w,
    h: r.h,
  };
}

export function frameRectToNormRect(r: Rect2D): Rect2D {
  return {
    x: r.x / FRAME_W_MM,
    y: r.y / FRAME_H_MM,
    w: r.w / FRAME_W_MM,
    h: r.h / FRAME_H_MM,
  };
}

function fiducialCenterToPageRect(center: Point2D): Rect2D {
  return {
    x: center.x - FIDUCIAL_HALF_MM,
    y: center.y - FIDUCIAL_HALF_MM,
    w: FIDUCIAL_SIZE_MM,
    h: FIDUCIAL_SIZE_MM,
  };
}

const QR_CROP_FRAME_MM: Rect2D = {
  x: QR_FRAME_MM.x - QR_CROP_PADDING_MM,
  y: QR_FRAME_MM.y - QR_CROP_PADDING_MM,
  w: QR_FRAME_MM.w + QR_CROP_PADDING_MM * 2,
  h: QR_FRAME_MM.h + QR_CROP_PADDING_MM * 2,
};

export const SHEET_LAYOUT = {
  pageMm: { w: PAGE_W_MM, h: PAGE_H_MM },
  fiducialSizeMm: FIDUCIAL_SIZE_MM,
  fiducialHalfMm: FIDUCIAL_HALF_MM,
  fiducialMarginMm: FIDUCIAL_MARGIN_MM,
  fiducialCentersPageMm: {
    tl: FIDUCIAL_TL,
    tr: FIDUCIAL_TR,
    bl: FIDUCIAL_BL,
    br: FIDUCIAL_BR,
  },
  fiducialRectsPageMm: {
    tl: fiducialCenterToPageRect(FIDUCIAL_TL),
    tr: fiducialCenterToPageRect(FIDUCIAL_TR),
    bl: fiducialCenterToPageRect(FIDUCIAL_BL),
    br: fiducialCenterToPageRect(FIDUCIAL_BR),
  },
  frameMm: { w: FRAME_W_MM, h: FRAME_H_MM },
  warpPxPerMm: WARP_PX_PER_MM,
  warpSizePx: { w: WARP_W_PX, h: WARP_H_PX },

  // QR code placement (38 x 38 mm, top-left of header)
  qrFrameMm: QR_FRAME_MM,
  qrPageMm: frameRectToPageRect(QR_FRAME_MM),
  qrNorm: frameRectToNormRect(QR_FRAME_MM),
  qrCropPaddingMm: QR_CROP_PADDING_MM,
  qrCropFrameMm: QR_CROP_FRAME_MM,
  qrCropNorm: frameRectToNormRect(QR_CROP_FRAME_MM),

  // RTL header block (top-right of header, clear of TR fiducial)
  headerBlockFrameMm: { x: 56, y: 10, w: 110, h: 38 } as Rect2D,
  headerBlockPageMm: frameRectToPageRect({ x: 56, y: 10, w: 110, h: 38 }),
  headerDividerFrameMm: { x1: 12, x2: 166, y: 54 },
  headerDividerPageMm: {
    x1: FIDUCIAL_TL.x + 12,
    x2: FIDUCIAL_TL.x + 166,
    y: FIDUCIAL_TL.y + 54,
  },

  // Dedicated inline multi-version selector row ("סמן טור: א ◯ ב ◯ ג ◯ ד ◯")
  // Sits at yFrame=54.0 mm (yPage=70.0 mm), strictly right of qrCropFrameMm (x<=54 mm)
  // and cleanly separated from headerBlock (y<=48 mm) and column headers (y=63 mm).
  versionRow: {
    maxVersions: 4 as const,
    yFrameMm: 54.0,
    yPageMm: FIDUCIAL_TL.y + 54.0, // 70.0 mm
    /** Bubble X centers in RTL order: [א, ב, ג, ד] (decreasing X from right to left, 20 mm pitch) */
    optionXFrameMm: [136.0, 116.0, 96.0, 76.0] as readonly [number, number, number, number],
    optionPitchMm: 20.0,
    /** Horizontal offset from bubble center to its inline Hebrew letter (to the right of the bubble) */
    labelOffsetXMm: 6.8,
    /** Right-aligned RTL start X for "סמן טור:" prompt */
    promptXFrameMm: 166.0,
    promptXPageMm: FIDUCIAL_TL.x + 166.0, // 182.0 mm
    /** Subtle horizontal divider below versionRow (replaces headerDivider on multi-version sheets) */
    dividerYFrameMm: 59.8,
    dividerYPageMm: FIDUCIAL_TL.y + 59.8, // 75.8 mm
  },

  // Subtle vertical separator between Column 0 and Column 1
  columnSeparatorFrameMm: { x: 89, y1: 60, y2: 248 },
  columnSeparatorPageMm: {
    x: FIDUCIAL_TL.x + 89,
    y1: FIDUCIAL_TL.y + 60,
    y2: FIDUCIAL_TL.y + 248,
  },

  // Bubble grid specification (1..30 questions, 2 RTL columns x 15 rows)
  maxQuestions: 30,
  rowsPerColumn: 15,
  optionsPerQuestion: 4,
  /** Option letters (א, ב, ג, ד) appear ONLY in this header row (y=79.0 mm page / y=63.0 mm frame). */
  columnHeaderYFrameMm: 63.0,
  columnHeaderYPageMm: FIDUCIAL_TL.y + 63.0, // 79.0 mm
  firstRowYFrameMm: 74.0,
  firstRowYPageMm: FIDUCIAL_TL.y + 74.0, // 90.0 mm
  rowPitchMm: 12.0,
  optionPitchMm: 14.0,
  columns: COLUMNS,

  // Bubble appearance & OMR sampling parameters (2.7 mm radius = 5.4 mm diameter)
  bubbleRadiusMm: 2.7,
  bubbleRadiusNormX: 2.7 / FRAME_W_MM,
  bubbleRadiusNormY: 2.7 / FRAME_H_MM,
  bubbleRadiusWarpPx: 2.7 * WARP_PX_PER_MM, // 21.6 px
  bubbleStrokeMm: 0.35,
  bubbleStrokeColorHex: '#888888',
  bubbleFillColorHex: '#FFFFFF',
  /** Sample strictly inside the outer gray stroke ring */
  innerSampleRatio: 0.72,
  /** Local white-paper reference ring outside the bubble, strictly clear of neighbor bubbles */
  bgRingInnerRatio: 1.35,
  bgRingOuterRatio: 1.65,
} as const;

export interface QuestionRowGeometry {
  readonly questionIndex: number;
  readonly questionNumber: number;
  readonly columnIndex: 0 | 1;
  readonly rowIndex: number;
  readonly yFrameMm: number;
  readonly yPageMm: number;
  readonly questionNumXFrameMm: number;
  readonly questionNumXPageMm: number;
}

function assertQuestionIndex(questionIndex: number): void {
  if (!Number.isInteger(questionIndex) || questionIndex < 0 || questionIndex >= SHEET_LAYOUT.maxQuestions) {
    throw new RangeError(
      `questionIndex must be an integer in [0, ${SHEET_LAYOUT.maxQuestions - 1}], got ${questionIndex}`
    );
  }
}

function assertVersionIndex(versionIndex: number): void {
  if (
    !Number.isInteger(versionIndex) ||
    versionIndex < 0 ||
    versionIndex >= SHEET_LAYOUT.versionRow.maxVersions
  ) {
    throw new RangeError(
      `versionIndex must be an integer in [0, ${SHEET_LAYOUT.versionRow.maxVersions - 1}], got ${versionIndex}`
    );
  }
}

export function getVersionBubbleFrameMm(versionIndex: OptionIndex): Point2D {
  assertVersionIndex(versionIndex);
  return {
    x: SHEET_LAYOUT.versionRow.optionXFrameMm[versionIndex],
    y: SHEET_LAYOUT.versionRow.yFrameMm,
  };
}

export function getVersionBubbleNorm(versionIndex: OptionIndex): Point2D {
  return frameMmToNorm(getVersionBubbleFrameMm(versionIndex));
}

export function getVersionBubblePageMm(versionIndex: OptionIndex): Point2D {
  return frameMmToPageMm(getVersionBubbleFrameMm(versionIndex));
}

export function getVersionBubbleWarpPx(versionIndex: OptionIndex): Point2D {
  return normToWarpPx(getVersionBubbleNorm(versionIndex));
}

export function getVersionLabelPageMm(versionIndex: OptionIndex): Point2D {
  const pt = getVersionBubbleFrameMm(versionIndex);
  return frameMmToPageMm({
    x: pt.x + SHEET_LAYOUT.versionRow.labelOffsetXMm,
    y: pt.y,
  });
}

export function getVersionPromptPageMm(): Point2D {
  return {
    x: SHEET_LAYOUT.versionRow.promptXPageMm,
    y: SHEET_LAYOUT.versionRow.yPageMm,
  };
}

export function getQuestionRowGeometry(questionIndex: number): QuestionRowGeometry {
  assertQuestionIndex(questionIndex);
  const columnIndex: 0 | 1 = questionIndex < SHEET_LAYOUT.rowsPerColumn ? 0 : 1;
  const rowIndex = questionIndex % SHEET_LAYOUT.rowsPerColumn;
  const col = SHEET_LAYOUT.columns[columnIndex];
  const yFrameMm = SHEET_LAYOUT.firstRowYFrameMm + rowIndex * SHEET_LAYOUT.rowPitchMm;
  return {
    questionIndex,
    questionNumber: questionIndex + 1,
    columnIndex,
    rowIndex,
    yFrameMm,
    yPageMm: FIDUCIAL_TL.y + yFrameMm,
    questionNumXFrameMm: col.questionNumXFrameMm,
    questionNumXPageMm: FIDUCIAL_TL.x + col.questionNumXFrameMm,
  };
}

export function getBubbleFrameMm(questionIndex: number, optionIndex: OptionIndex): Point2D {
  const row = getQuestionRowGeometry(questionIndex);
  const col = SHEET_LAYOUT.columns[row.columnIndex];
  return {
    x: col.optionXFrameMm[optionIndex],
    y: row.yFrameMm,
  };
}

export function getBubbleNorm(questionIndex: number, optionIndex: OptionIndex): Point2D {
  return frameMmToNorm(getBubbleFrameMm(questionIndex, optionIndex));
}

export function getBubblePageMm(questionIndex: number, optionIndex: OptionIndex): Point2D {
  return frameMmToPageMm(getBubbleFrameMm(questionIndex, optionIndex));
}

export function getBubbleWarpPx(questionIndex: number, optionIndex: OptionIndex): Point2D {
  return normToWarpPx(getBubbleNorm(questionIndex, optionIndex));
}

export function getColumnHeaderOptionPageMm(columnIndex: 0 | 1, optionIndex: OptionIndex): Point2D {
  const col = SHEET_LAYOUT.columns[columnIndex];
  return frameMmToPageMm({
    x: col.optionXFrameMm[optionIndex],
    y: SHEET_LAYOUT.columnHeaderYFrameMm,
  });
}

export function getColumnHeaderNumPageMm(columnIndex: 0 | 1): Point2D {
  const col = SHEET_LAYOUT.columns[columnIndex];
  return frameMmToPageMm({
    x: col.questionNumXFrameMm,
    y: SHEET_LAYOUT.columnHeaderYFrameMm,
  });
}
