import { SHEET_LAYOUT } from '../shared/sheetLayout';
import type { Point2D } from '../shared/types';
import type { OpenCv, RawRgbaImage } from './opencvLoader';

export interface FiducialQuad {
  tl: Point2D;
  tr: Point2D;
  bl: Point2D;
  br: Point2D;
}

export interface WarpResult {
  warpedRgba: Uint8ClampedArray;
  width: number;
  height: number;
  fiducials: FiducialQuad;
}

interface FiducialCandidate {
  x: number;
  y: number;
  area: number;
  halfSize: number;
  contrast: number;
  rectangularity: number;
  score: number;
}

/**
 * Ergonomic default framing thresholds enforced by live viewfinder auto-capture (`livePreview.ts`).
 * Allows natural sitting/standing distance (~18% frame coverage) and comfortable tilt (~1.42x)
 * while relying on post-warp `verifyPostWarpAlignment` + QR decode as the true accuracy safeguard.
 */
export const FIDUCIAL_QUALITY_THRESHOLDS = {
  /** Minimum enclosed fiducial-quad area as a fraction of frame area (~18%) */
  minCoverage: 0.18,
  /** Maximum ratio between opposite quad sides (top/bottom or left/right) */
  maxSkewRatio: 1.42,
} as const;

/**
 * More permissive thresholds used by `detectFiducialsAndWarp` (manual capture override, flexible mode,
 * native camera, gallery uploads, and batch scans), relying on post-warp `verifyPostWarpAlignment`
 * to reject genuinely curled, folded, or misaligned sheets.
 */
export const FULL_CAPTURE_FIDUCIAL_THRESHOLDS = {
  /** Minimum enclosed fiducial-quad area as a fraction of frame area (~12%) */
  minCoverage: 0.12,
  /** Maximum ratio between opposite quad sides (top/bottom or left/right) */
  maxSkewRatio: 1.6,
} as const;

/**
 * Looser candidate search bounds used so live viewfinder and warp diagnostics can still
 * locate a distant or tilted sheet and display a targeted Hebrew nudge instead of "not found".
 */
export const FIDUCIAL_SEARCH_LOOSE_BOUNDS = {
  minCoverage: 0.08,
  maxSkewRatio: 1.8,
} as const;

export interface FiducialQuadMetrics {
  /** Enclosed fiducial-quad area divided by frame area (0..1) */
  coverage: number;
  /** max(top, bottom) / min(top, bottom) */
  horizontalSkewRatio: number;
  /** max(left, right) / min(left, right) */
  verticalSkewRatio: number;
  /** Worst-case opposite-side trapezoid skew ratio */
  maxSkewRatio: number;
}

export interface FiducialSearchOptions {
  maxWorkDimension?: number;
  minCoverage?: number;
  maxSkewRatio?: number;
}

const MAX_WORK_DIMENSION = 1600;

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function cross(o: Point2D, a: Point2D, b: Point2D): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function quadArea(tl: Point2D, tr: Point2D, br: Point2D, bl: Point2D): number {
  return (
    Math.abs(
      tl.x * tr.y -
        tl.y * tr.x +
        (tr.x * br.y - tr.y * br.x) +
        (br.x * bl.y - br.y * bl.x) +
        (bl.x * tl.y - bl.y * tl.x)
    ) / 2
  );
}

/**
 * Computes frame coverage and opposite-edge trapezoid skew ratios for a detected fiducial quad.
 */
export function measureFiducialQuadMetrics(
  quad: FiducialQuad,
  frameWidth: number,
  frameHeight: number
): FiducialQuadMetrics {
  const topLen = dist(quad.tl, quad.tr);
  const botLen = dist(quad.bl, quad.br);
  const leftLen = dist(quad.tl, quad.bl);
  const rightLen = dist(quad.tr, quad.br);

  const horizontalSkewRatio =
    Math.max(topLen, botLen) / Math.max(1e-6, Math.min(topLen, botLen));
  const verticalSkewRatio =
    Math.max(leftLen, rightLen) / Math.max(1e-6, Math.min(leftLen, rightLen));
  const enclosedArea = quadArea(quad.tl, quad.tr, quad.br, quad.bl);
  const frameArea = Math.max(1, frameWidth * frameHeight);

  return {
    coverage: enclosedArea / frameArea,
    horizontalSkewRatio,
    verticalSkewRatio,
    maxSkewRatio: Math.max(horizontalSkewRatio, verticalSkewRatio),
  };
}

/**
 * Checks that a candidate region is a uniformly solid dark square surrounded by brighter white paper.
 * This cleanly rejects QR finder patterns (which have a bright inner ring) and dark table backgrounds.
 */
function measureFiducialPhotometry(
  grayData: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  halfSize: number
): { valid: boolean; contrast: number } {
  const innerR = Math.max(2, Math.floor(halfSize * 0.58));
  const outerR1 = Math.max(innerR + 2, Math.floor(halfSize * 1.35));
  const outerR2 = Math.max(outerR1 + 2, Math.floor(halfSize * 1.9));

  const ix0 = Math.max(0, Math.round(cx - innerR));
  const ix1 = Math.min(width - 1, Math.round(cx + innerR));
  const iy0 = Math.max(0, Math.round(cy - innerR));
  const iy1 = Math.min(height - 1, Math.round(cy + innerR));

  if (ix1 <= ix0 || iy1 <= iy0) return { valid: false, contrast: 0 };

  let innerSum = 0;
  let innerCount = 0;
  let innerBrightCount = 0;

  for (let y = iy0; y <= iy1; y++) {
    const rowOff = y * width;
    for (let x = ix0; x <= ix1; x++) {
      const val = grayData[rowOff + x]!;
      innerSum += val;
      innerCount++;
      if (val > 145) innerBrightCount++;
    }
  }

  if (innerCount === 0) return { valid: false, contrast: 0 };
  const innerMean = innerSum / innerCount;

  // Reject hollow rings (like QR finder squares) or faint gray shapes
  if (innerMean > 135 || innerBrightCount / innerCount > 0.22) {
    return { valid: false, contrast: 0 };
  }

  // Sample surrounding white quiet zone ring
  const ox0 = Math.max(0, Math.round(cx - outerR2));
  const ox1 = Math.min(width - 1, Math.round(cx + outerR2));
  const oy0 = Math.max(0, Math.round(cy - outerR2));
  const oy1 = Math.min(height - 1, Math.round(cy + outerR2));

  const outerSamples: number[] = [];
  const step = Math.max(1, Math.floor((outerR2 - outerR1) / 3));
  for (let y = oy0; y <= oy1; y += step) {
    const dy = Math.abs(y - cy);
    const rowOff = y * width;
    for (let x = ox0; x <= ox1; x += step) {
      const dx = Math.abs(x - cx);
      if (dx <= outerR1 && dy <= outerR1) continue;
      outerSamples.push(grayData[rowOff + x]!);
    }
  }

  if (outerSamples.length < 8) return { valid: false, contrast: 0 };
  outerSamples.sort((a, b) => a - b);
  // 70th percentile of surrounding ring ignores edge shadows or nearby text while measuring paper white
  const outerWhite = outerSamples[Math.floor(outerSamples.length * 0.7)]!;
  const contrast = outerWhite - innerMean;

  if (contrast < 40 || outerWhite < 110) {
    return { valid: false, contrast };
  }

  return { valid: true, contrast };
}

function deduplicateCandidates(candidates: FiducialCandidate[]): FiducialCandidate[] {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const kept: FiducialCandidate[] = [];
  for (const cand of sorted) {
    const nearExisting = kept.some(
      (k) => dist(k, cand) < Math.max(k.halfSize, cand.halfSize) * 1.4
    );
    if (!nearExisting) {
      kept.push(cand);
    }
  }
  return kept;
}

/**
 * Orders 4 points into a convex clockwise quadrilateral [TL, TR, BR, BL],
 * automatically orienting portrait sheets (short side = width, long side = height)
 * even if photographed sideways (90°/270° rotated).
 */
function orderQuadPortrait(pts: [FiducialCandidate, FiducialCandidate, FiducialCandidate, FiducialCandidate]): FiducialQuad | null {
  const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
  const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;

  // Sort clockwise around centroid (in screen coordinates: +x right, +y down)
  const cw = [...pts].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)
  );

  // Verify strict convexity
  for (let i = 0; i < 4; i++) {
    const p0 = cw[i]!;
    const p1 = cw[(i + 1) % 4]!;
    const p2 = cw[(i + 2) % 4]!;
    if (cross(p0, p1, p2) <= 0) {
      return null;
    }
  }

  // Start from the point closest to top-left (min x + y)
  let tlIdx = 0;
  let minSum = Infinity;
  for (let i = 0; i < 4; i++) {
    const sum = cw[i]!.x + cw[i]!.y;
    if (sum < minSum) {
      minSum = sum;
      tlIdx = i;
    }
  }

  const p0 = cw[tlIdx]!;
  const p1 = cw[(tlIdx + 1) % 4]!;
  const p2 = cw[(tlIdx + 2) % 4]!;
  const p3 = cw[(tlIdx + 3) % 4]!;

  // Screen-space edges: top = p0->p1, right = p1->p2, bottom = p2->p3, left = p3->p0
  const avgTopBottom = (dist(p0, p1) + dist(p2, p3)) / 2;
  const avgLeftRight = (dist(p1, p2) + dist(p3, p0)) / 2;

  // If the camera was held sideways (landscape), rotate indices by 90° so the shorter edge is width (178 mm)
  if (avgTopBottom > avgLeftRight * 1.15) {
    return {
      tl: { x: p3.x, y: p3.y },
      tr: { x: p0.x, y: p0.y },
      br: { x: p1.x, y: p1.y },
      bl: { x: p2.x, y: p2.y },
    };
  }

  return {
    tl: { x: p0.x, y: p0.y },
    tr: { x: p1.x, y: p1.y },
    br: { x: p2.x, y: p2.y },
    bl: { x: p3.x, y: p3.y },
  };
}

function selectBestFiducialQuad(
  candidates: FiducialCandidate[],
  workW: number,
  workH: number,
  constraints: { minCoverage: number; maxSkewRatio: number } = FULL_CAPTURE_FIDUCIAL_THRESHOLDS
): FiducialQuad | null {
  if (candidates.length < 4) return null;

  // Keep up to 16 top candidates (always include extreme corners + best scored)
  let pool = candidates;
  if (pool.length > 16) {
    const picked = new Set<FiducialCandidate>();
    const addExtremes = (fn: (c: FiducialCandidate) => number) => {
      const sorted = [...candidates].sort((a, b) => fn(a) - fn(b));
      for (const c of sorted.slice(0, 3)) picked.add(c);
    };
    addExtremes((c) => c.x + c.y);
    addExtremes((c) => -(c.x + c.y));
    addExtremes((c) => c.x - c.y);
    addExtremes((c) => c.y - c.x);
    for (const c of candidates) {
      if (picked.size >= 16) break;
      picked.add(c);
    }
    pool = Array.from(picked);
  }

  const targetRatio = SHEET_LAYOUT.frameMm.w / SHEET_LAYOUT.frameMm.h; // 178 / 265 ≈ 0.672
  const workArea = workW * workH;
  const minSide = Math.min(workW, workH) * 0.18;

  let bestQuad: FiducialQuad | null = null;
  let bestScore = -Infinity;

  for (let i = 0; i < pool.length - 3; i++) {
    for (let j = i + 1; j < pool.length - 2; j++) {
      for (let k = j + 1; k < pool.length - 1; k++) {
        for (let l = k + 1; l < pool.length; l++) {
          const tuple: [FiducialCandidate, FiducialCandidate, FiducialCandidate, FiducialCandidate] = [
            pool[i]!,
            pool[j]!,
            pool[k]!,
            pool[l]!,
          ];

          const areas = tuple.map((c) => c.area);
          const minA = Math.min(...areas);
          const maxA = Math.max(...areas);
          // Under ~1.6-1.8x perspective tilt, far fiducials foreshorten cubically (~4.5-6x area ratio)
          if (maxA / minA > 6.0) continue;

          const quad = orderQuadPortrait(tuple);
          if (!quad) continue;

          const topLen = dist(quad.tl, quad.tr);
          const botLen = dist(quad.bl, quad.br);
          const leftLen = dist(quad.tl, quad.bl);
          const rightLen = dist(quad.tr, quad.br);

          const avgW = (topLen + botLen) / 2;
          const avgH = (leftLen + rightLen) / 2;
          if (avgW < minSide || avgH < minSide) continue;

          // Reject tilted/degenerate trapezoids exceeding maxSkewRatio
          if (Math.max(topLen, botLen) / Math.min(topLen, botLen) > constraints.maxSkewRatio) {
            continue;
          }
          if (Math.max(leftLen, rightLen) / Math.min(leftLen, rightLen) > constraints.maxSkewRatio) {
            continue;
          }

          const ratio = avgW / avgH;
          if (ratio < 0.38 || ratio > 1.05) continue;

          const enclosedArea = quadArea(quad.tl, quad.tr, quad.br, quad.bl);
          if (enclosedArea < workArea * constraints.minCoverage) continue;

          // Fiducial physical area ratio check: on A4, each 10x10 mm square is 100 / (178*265) ≈ 0.00212 of frame area
          const avgFidArea = (areas[0]! + areas[1]! + areas[2]! + areas[3]!) / 4;
          const fidToFrameRatio = avgFidArea / enclosedArea;
          if (fidToFrameRatio < 0.0006 || fidToFrameRatio > 0.009) continue;

          const ratioPenalty = 1 / (1 + Math.abs(ratio - targetRatio) * 3);
          const areaConsistency = minA / maxA;
          const avgCandScore =
            (tuple[0].score + tuple[1].score + tuple[2].score + tuple[3].score) / 4;

          const totalScore =
            (enclosedArea / workArea) * ratioPenalty * (0.5 + 0.5 * areaConsistency) * avgCandScore;

          if (totalScore > bestScore) {
            bestScore = totalScore;
            bestQuad = quad;
          }
        }
      }
    }
  }

  return bestQuad;
}

/**
 * Detects the 4 solid black corner fiducial markers in an RGBA frame and returns
 * their sub-pixel centroids in input-image pixel coordinates (or null if not found).
 * All OpenCV cv.Mat / cv.MatVector instances are strictly freed inside try/finally blocks.
 */
export function detectFiducialsInImage(
  cv: OpenCv,
  input: RawRgbaImage,
  optionsOrMaxDim: number | FiducialSearchOptions = MAX_WORK_DIMENSION
): FiducialQuad | null {
  const maxWorkDimension =
    typeof optionsOrMaxDim === 'number'
      ? optionsOrMaxDim
      : (optionsOrMaxDim.maxWorkDimension ?? MAX_WORK_DIMENSION);
  const minCoverage =
    typeof optionsOrMaxDim === 'number'
      ? FULL_CAPTURE_FIDUCIAL_THRESHOLDS.minCoverage
      : (optionsOrMaxDim.minCoverage ?? FULL_CAPTURE_FIDUCIAL_THRESHOLDS.minCoverage);
  const maxSkewRatio =
    typeof optionsOrMaxDim === 'number'
      ? FULL_CAPTURE_FIDUCIAL_THRESHOLDS.maxSkewRatio
      : (optionsOrMaxDim.maxSkewRatio ?? FULL_CAPTURE_FIDUCIAL_THRESHOLDS.maxSkewRatio);

  const srcRgba = new cv.Mat(input.height, input.width, cv.CV_8UC4);
  const srcGray = new cv.Mat();
  const workGray = new cv.Mat();
  const blurred = new cv.Mat();
  const binary = new cv.Mat();
  const closed = new cv.Mat();
  const kernel = cv.Mat.ones(3, 3, cv.CV_8U);
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();

  try {
    srcRgba.data.set(input.data);
    cv.cvtColor(srcRgba, srcGray, cv.COLOR_RGBA2GRAY);

    const maxDim = Math.max(input.width, input.height);
    const scale = maxDim > maxWorkDimension ? maxWorkDimension / maxDim : 1;
    const workW = Math.round(input.width * scale);
    const workH = Math.round(input.height * scale);

    if (scale < 1) {
      cv.resize(srcGray, workGray, new cv.Size(workW, workH), 0, 0, cv.INTER_AREA);
    } else {
      srcGray.copyTo(workGray);
    }

    const minDim = Math.min(workW, workH);
    const blurK = minDim <= 640 ? 3 : 5;
    cv.GaussianBlur(workGray, blurred, new cv.Size(blurK, blurK), 0);

    const rawBlock = Math.max(15, Math.min(61, Math.round(minDim / 28)));
    const blockSize = rawBlock % 2 === 0 ? rawBlock + 1 : rawBlock;

    cv.adaptiveThreshold(
      blurred,
      binary,
      255,
      cv.ADAPTIVE_THRESH_GAUSSIAN_C,
      cv.THRESH_BINARY_INV,
      blockSize,
      10
    );

    cv.morphologyEx(binary, closed, cv.MORPH_CLOSE, kernel);
    cv.findContours(closed, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

    const workArea = workW * workH;
    const minArea = Math.max(20, workArea * 0.00012);
    const maxArea = workArea * 0.035;
    const workGrayBytes = workGray.data;

    const rawCandidates: FiducialCandidate[] = [];
    const numContours = contours.size();

    for (let i = 0; i < numContours; i++) {
      const cnt = contours.get(i);
      const approx = new cv.Mat();
      const hull = new cv.Mat();
      try {
        const area = cv.contourArea(cnt);
        if (area < minArea || area > maxArea) continue;

        const peri = cv.arcLength(cnt, true);
        if (peri <= 0) continue;

        cv.approxPolyDP(cnt, approx, 0.04 * peri, true);
        if (approx.rows !== 4 || !cv.isContourConvex(approx)) continue;

        const rotatedRect = cv.minAreaRect(cnt);
        const rw = rotatedRect.size.width;
        const rh = rotatedRect.size.height;
        if (rw <= 0 || rh <= 0) continue;

        const aspect = Math.min(rw, rh) / Math.max(rw, rh);
        if (aspect < 0.5) continue;

        const rectangularity = area / (rw * rh);
        if (rectangularity < 0.75) continue;

        cv.convexHull(cnt, hull, false, true);
        const hullArea = cv.contourArea(hull);
        if (hullArea <= 0 || area / hullArea < 0.85) continue;

        const moments = cv.moments(cnt);
        if (moments.m00 === 0) continue;
        const cx = moments.m10 / moments.m00;
        const cy = moments.m01 / moments.m00;
        const halfSize = Math.sqrt(area) / 2;

        const photo = measureFiducialPhotometry(workGrayBytes, workW, workH, cx, cy, halfSize);
        if (!photo.valid) continue;

        rawCandidates.push({
          x: cx,
          y: cy,
          area,
          halfSize,
          contrast: photo.contrast,
          rectangularity,
          score: rectangularity * aspect * (photo.contrast / 255),
        });
      } finally {
        cnt.delete();
        approx.delete();
        hull.delete();
      }
    }

    const deduped = deduplicateCandidates(rawCandidates);
    const workQuad = selectBestFiducialQuad(deduped, workW, workH, {
      minCoverage,
      maxSkewRatio,
    });
    if (!workQuad) return null;

    const invScale = 1 / scale;
    return {
      tl: { x: workQuad.tl.x * invScale, y: workQuad.tl.y * invScale },
      tr: { x: workQuad.tr.x * invScale, y: workQuad.tr.y * invScale },
      bl: { x: workQuad.bl.x * invScale, y: workQuad.bl.y * invScale },
      br: { x: workQuad.br.x * invScale, y: workQuad.br.y * invScale },
    };
  } finally {
    srcRgba.delete();
    srcGray.delete();
    workGray.delete();
    blurred.delete();
    binary.delete();
    closed.delete();
    kernel.delete();
    contours.delete();
    hierarchy.delete();
  }
}

/**
 * Detects the 4 solid black corner fiducial markers in an RGBA photo and perspective-warps
 * their sub-pixel centroids onto the canonical SHEET_LAYOUT frame (1424 x 2120 px).
 * All OpenCV cv.Mat / cv.MatVector instances are strictly freed inside try/finally blocks.
 */
export function detectFiducialsAndWarp(cv: OpenCv, input: RawRgbaImage): WarpResult {
  const fiducials = detectFiducialsInImage(cv, input, {
    maxWorkDimension: MAX_WORK_DIMENSION,
    ...FIDUCIAL_SEARCH_LOOSE_BOUNDS,
  });
  if (!fiducials) {
    throw new Error(
      'לא זוהו 4 ריבועי הפינה השחורים — יש לצלם את כל דף התשובות בתאורה אחידה כך שכל 4 הפינות גלויות.'
    );
  }

  const metrics = measureFiducialQuadMetrics(fiducials, input.width, input.height);
  if (metrics.coverage < FULL_CAPTURE_FIDUCIAL_THRESHOLDS.minCoverage) {
    throw new Error(
      'הדף רחוק מדי — יש לקרב את המצלמה כך שהטופס ימלא חלק גדול יותר מהמסך ולצלם שוב.'
    );
  }
  if (metrics.maxSkewRatio > FULL_CAPTURE_FIDUCIAL_THRESHOLDS.maxSkewRatio) {
    throw new Error(
      'זווית הצילום חדה מדי — יש ליישר את המצלמה מעל הדף ולצלם שוב.'
    );
  }

  const srcRgba = new cv.Mat(input.height, input.width, cv.CV_8UC4);
  const warped = new cv.Mat();
  let srcTri: InstanceType<OpenCv['Mat']> | null = null;
  let dstTri: InstanceType<OpenCv['Mat']> | null = null;
  let homography: InstanceType<OpenCv['Mat']> | null = null;

  try {
    srcRgba.data.set(input.data);
    const { w: warpW, h: warpH } = SHEET_LAYOUT.warpSizePx;

    srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
      fiducials.tl.x,
      fiducials.tl.y,
      fiducials.tr.x,
      fiducials.tr.y,
      fiducials.bl.x,
      fiducials.bl.y,
      fiducials.br.x,
      fiducials.br.y,
    ]);

    dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
      0,
      0,
      warpW,
      0,
      0,
      warpH,
      warpW,
      warpH,
    ]);

    homography = cv.getPerspectiveTransform(srcTri, dstTri);
    cv.warpPerspective(
      srcRgba,
      warped,
      homography,
      new cv.Size(warpW, warpH),
      cv.INTER_LINEAR,
      cv.BORDER_CONSTANT,
      new cv.Scalar(255, 255, 255, 255)
    );

    const warpedRgba = new Uint8ClampedArray(warped.data);

    return {
      warpedRgba,
      width: warpW,
      height: warpH,
      fiducials,
    };
  } finally {
    srcRgba.delete();
    warped.delete();
    srcTri?.delete();
    dstTri?.delete();
    homography?.delete();
  }
}
