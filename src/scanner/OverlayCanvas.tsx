import { useEffect, useRef } from 'react';
import { OMR_THRESHOLDS } from '../omr/bubbleReader';
import {
  SHEET_LAYOUT,
  getBubbleWarpPx,
  getQuestionRowGeometry,
  getVersionBubbleWarpPx,
} from '../shared/sheetLayout';
import type { OptionIndex, QuestionResult, VersionDetectionResult } from '../shared/types';

export interface OverlayCanvasProps {
  warpedImageData: ImageData;
  questions: readonly QuestionResult[];
  showOverlay: boolean;
  highlightedQuestionIndex: number | null;
  onSelectQuestion?: (questionIndex: number) => void;
  /** Present for multi-version (2..4) scans */
  versionDetection?: VersionDetectionResult;
  /** Active/selected version index (null while awaiting manual version selection) */
  selectedVersionIndex?: OptionIndex | null;
  /** Optional callback when teacher clicks a version bubble directly on the canvas */
  onSelectVersion?: (versionIndex: OptionIndex) => void;
}

export function OverlayCanvas({
  warpedImageData,
  questions,
  showOverlay,
  highlightedQuestionIndex,
  onSelectQuestion,
  versionDetection,
  selectedVersionIndex,
  onSelectVersion,
}: OverlayCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const { width, height } = warpedImageData;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // 1. Draw the perspective-corrected warped A4 frame
    ctx.putImageData(warpedImageData, 0, 0);

    if (!showOverlay) return;

    const r = SHEET_LAYOUT.bubbleRadiusWarpPx;
    const outerR = r * 1.18;

    // 1b. Draw versionRow overlay when multi-version scan is active
    if (versionDetection) {
      const vr = SHEET_LAYOUT.versionRow;
      const px = SHEET_LAYOUT.warpPxPerMm;
      const lastBubbleX = vr.optionXFrameMm[Math.max(0, versionDetection.versionCount - 1) as OptionIndex];
      const vx0 = (lastBubbleX - 5.2) * px;
      const vx1 = (vr.promptXFrameMm + 1.5) * px;
      const vy0 = (vr.yFrameMm - 5.0) * px;
      const vh = 10.0 * px;

      if (selectedVersionIndex !== null && selectedVersionIndex !== undefined) {
        // Highlight selected/detected version bubble in crisp royal blue
        const pt = getVersionBubbleWarpPx(selectedVersionIndex);
        ctx.save();
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, outerR, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(37, 99, 235, 0.24)';
        ctx.fill();
        ctx.lineWidth = 7;
        ctx.strokeStyle = '#2563EB';
        ctx.stroke();
        ctx.restore();
      } else {
        // Unresolved version review: amber box around versionRow + amber rings on candidate dark bubbles
        ctx.save();
        ctx.fillStyle = 'rgba(245, 158, 11, 0.16)';
        ctx.fillRect(vx0, vy0, vx1 - vx0, vh);
        ctx.strokeStyle = '#D97706';
        ctx.lineWidth = 5;
        ctx.strokeRect(vx0, vy0, vx1 - vx0, vh);
        ctx.restore();

        for (const score of versionDetection.bubbleScores) {
          if (score.fillScore >= OMR_THRESHOLDS.blankThreshold) {
            const pt = getVersionBubbleWarpPx(score.optionIndex);
            ctx.save();
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, outerR, 0, Math.PI * 2);
            ctx.lineWidth = 7;
            ctx.strokeStyle = '#D97706';
            ctx.stroke();
            ctx.restore();
          }
        }
      }
    }

    // 2. Highlight currently focused question row (if any)
    if (highlightedQuestionIndex !== null && highlightedQuestionIndex < questions.length) {
      const row = getQuestionRowGeometry(highlightedQuestionIndex);
      const col = SHEET_LAYOUT.columns[row.columnIndex];
      const rx0 = col.colLeftFrameMm * SHEET_LAYOUT.warpPxPerMm;
      const rw = (col.colRightFrameMm - col.colLeftFrameMm) * SHEET_LAYOUT.warpPxPerMm;
      const ry0 = (row.yFrameMm - SHEET_LAYOUT.rowPitchMm * 0.48) * SHEET_LAYOUT.warpPxPerMm;
      const rh = SHEET_LAYOUT.rowPitchMm * 0.96 * SHEET_LAYOUT.warpPxPerMm;

      ctx.save();
      ctx.fillStyle = 'rgba(37, 99, 235, 0.12)';
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.65)';
      ctx.lineWidth = 4;
      ctx.fillRect(rx0, ry0, rw, rh);
      ctx.strokeRect(rx0, ry0, rw, rh);
      ctx.restore();
    }

    // 3. Draw color-coded circles directly from SHEET_LAYOUT coordinates
    //    (When multi-version is unresolved, skip misleading right/wrong question rings until version is chosen)
    const suppressQuestionGrading =
      Boolean(versionDetection) &&
      (selectedVersionIndex === null || selectedVersionIndex === undefined);

    if (suppressQuestionGrading) return;

    for (const q of questions) {
      const acceptedOpts =
        q.acceptedOptions && q.acceptedOptions.length > 0 ? q.acceptedOptions : [q.correctOption];

      if (q.status === 'dropped') {
        const row = getQuestionRowGeometry(q.questionIndex);
        const col = SHEET_LAYOUT.columns[row.columnIndex];
        const rx0 = col.colLeftFrameMm * SHEET_LAYOUT.warpPxPerMm;
        const rw = (col.colRightFrameMm - col.colLeftFrameMm) * SHEET_LAYOUT.warpPxPerMm;
        const ry0 = (row.yFrameMm - SHEET_LAYOUT.rowPitchMm * 0.42) * SHEET_LAYOUT.warpPxPerMm;
        const rh = SHEET_LAYOUT.rowPitchMm * 0.84 * SHEET_LAYOUT.warpPxPerMm;

        ctx.save();
        ctx.fillStyle = 'rgba(148, 163, 184, 0.22)';
        ctx.fillRect(rx0, ry0, rw, rh);
        ctx.strokeStyle = 'rgba(100, 116, 139, 0.7)';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(rx0 + 8, ry0 + rh / 2);
        ctx.lineTo(rx0 + rw - 8, ry0 + rh / 2);
        ctx.stroke();
        ctx.restore();
      } else if (q.status === 'correct') {
        if (q.detectedOption !== null) {
          const pt = getBubbleWarpPx(q.questionIndex, q.detectedOption);
          ctx.save();
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, outerR, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(22, 163, 74, 0.24)';
          ctx.fill();
          ctx.lineWidth = 7;
          ctx.strokeStyle = '#16A34A';
          ctx.stroke();
          ctx.restore();
        } else if (q.adjustmentMode === 'full_credit') {
          // Blank answer granted full_credit -> subtle emerald highlight across accepted option(s)
          for (const opt of acceptedOpts) {
            const pt = getBubbleWarpPx(q.questionIndex, opt);
            ctx.save();
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, outerR, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(22, 163, 74, 0.16)';
            ctx.fill();
            ctx.setLineDash([10, 7]);
            ctx.lineWidth = 6;
            ctx.strokeStyle = '#16A34A';
            ctx.stroke();
            ctx.restore();
          }
        }
      } else if (q.status === 'wrong') {
        if (q.detectedOption !== null) {
          const wrongPt = getBubbleWarpPx(q.questionIndex, q.detectedOption);
          ctx.save();
          ctx.beginPath();
          ctx.arc(wrongPt.x, wrongPt.y, outerR, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(220, 38, 38, 0.24)';
          ctx.fill();
          ctx.lineWidth = 7;
          ctx.strokeStyle = '#DC2626';
          ctx.stroke();
          ctx.restore();
        }
        // Highlight all expected accepted options in dashed green
        for (const opt of acceptedOpts) {
          const correctPt = getBubbleWarpPx(q.questionIndex, opt);
          ctx.save();
          ctx.beginPath();
          ctx.arc(correctPt.x, correctPt.y, outerR, 0, Math.PI * 2);
          ctx.setLineDash([10, 7]);
          ctx.lineWidth = 6;
          ctx.strokeStyle = '#16A34A';
          ctx.stroke();
          ctx.restore();
        }
      } else if (q.status === 'uncertain') {
        // Warm amber highlight across the whole row + highlight candidate dark bubbles
        const row = getQuestionRowGeometry(q.questionIndex);
        const col = SHEET_LAYOUT.columns[row.columnIndex];
        const rx0 = col.colLeftFrameMm * SHEET_LAYOUT.warpPxPerMm;
        const rw = (col.colRightFrameMm - col.colLeftFrameMm) * SHEET_LAYOUT.warpPxPerMm;
        const ry0 = (row.yFrameMm - SHEET_LAYOUT.rowPitchMm * 0.45) * SHEET_LAYOUT.warpPxPerMm;
        const rh = SHEET_LAYOUT.rowPitchMm * 0.9 * SHEET_LAYOUT.warpPxPerMm;

        ctx.save();
        ctx.fillStyle = 'rgba(245, 158, 11, 0.16)';
        ctx.fillRect(rx0, ry0, rw, rh);
        ctx.strokeStyle = '#D97706';
        ctx.lineWidth = 4;
        ctx.strokeRect(rx0, ry0, rw, rh);
        ctx.restore();

        // Circle any suspicious bubbles in amber
        for (const score of q.bubbleScores) {
          if (score.fillScore >= OMR_THRESHOLDS.blankThreshold) {
            const pt = getBubbleWarpPx(q.questionIndex, score.optionIndex);
            ctx.save();
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, outerR, 0, Math.PI * 2);
            ctx.lineWidth = 7;
            ctx.strokeStyle = '#D97706';
            ctx.stroke();
            ctx.restore();
          }
        }

        // Subtle green dotted guide for expected accepted option(s)
        for (const opt of acceptedOpts) {
          const correctPt = getBubbleWarpPx(q.questionIndex, opt);
          ctx.save();
          ctx.beginPath();
          ctx.arc(correctPt.x, correctPt.y, r * 0.85, 0, Math.PI * 2);
          ctx.setLineDash([6, 6]);
          ctx.lineWidth = 4;
          ctx.strokeStyle = '#15803D';
          ctx.stroke();
          ctx.restore();
        }
      } else {
        // Blank question (auto or manually overridden): dashed gray ring on expected answer(s)
        for (const opt of acceptedOpts) {
          const correctPt = getBubbleWarpPx(q.questionIndex, opt);
          ctx.save();
          ctx.beginPath();
          ctx.arc(correctPt.x, correctPt.y, outerR, 0, Math.PI * 2);
          ctx.setLineDash([9, 7]);
          ctx.lineWidth = 5;
          ctx.strokeStyle = '#64748B';
          ctx.stroke();
          ctx.restore();
        }
      }
    }
  }, [
    warpedImageData,
    questions,
    showOverlay,
    highlightedQuestionIndex,
    versionDetection,
    selectedVersionIndex,
  ]);

  function handleCanvasClick(event: React.MouseEvent<HTMLCanvasElement>) {
    if (!canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const scaleX = warpedImageData.width / rect.width;
    const scaleY = warpedImageData.height / rect.height;
    const clickX = (event.clientX - rect.left) * scaleX;
    const clickY = (event.clientY - rect.top) * scaleY;

    // 1. Check versionRow bubbles first on multi-version sheets
    if (versionDetection && onSelectVersion) {
      let bestV: OptionIndex | null = null;
      let bestVDist = SHEET_LAYOUT.bubbleRadiusWarpPx * 2.6;
      for (let v = 0; v < versionDetection.versionCount; v++) {
        const pt = getVersionBubbleWarpPx(v as OptionIndex);
        const d = Math.hypot(clickX - pt.x, clickY - pt.y);
        if (d < bestVDist) {
          bestVDist = d;
          bestV = v as OptionIndex;
        }
      }
      if (bestV !== null) {
        onSelectVersion(bestV);
        return;
      }
    }

    if (!onSelectQuestion) return;

    // 2. Find nearest question row within hit threshold
    let bestQ: number | null = null;
    let bestDist = SHEET_LAYOUT.bubbleRadiusWarpPx * 2.4;

    for (const q of questions) {
      for (const o of [0, 1, 2, 3] as OptionIndex[]) {
        const pt = getBubbleWarpPx(q.questionIndex, o);
        const d = Math.hypot(clickX - pt.x, clickY - pt.y);
        if (d < bestDist) {
          bestDist = d;
          bestQ = q.questionIndex;
        }
      }
    }

    if (bestQ !== null) {
      onSelectQuestion(bestQ);
    }
  }

  return (
    <div className="space-y-2.5">
      <div className="overflow-hidden rounded-xl border border-slate-300 bg-white shadow-sm">
        <canvas
          ref={canvasRef}
          onClick={handleCanvasClick}
          className="block h-auto w-full cursor-pointer"
          aria-label="שכבת תוצאות צבעונית על גבי דף התשובות הסרוק"
        />
      </div>

      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-xs font-medium text-slate-600">
        {versionDetection && (
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-full border-2 border-blue-600 bg-blue-600/20" />
            טור נבחר
          </span>
        )}
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-full border-2 border-emerald-600 bg-emerald-600/20" />
          נכון
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-full border-2 border-red-600 bg-red-600/20" />
          שגוי
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-full border-2 border-amber-600 bg-amber-500/20" />
          לבדיקה ידנית
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-full border-2 border-dashed border-emerald-600" />
          תשובה נכונה
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-full border-2 border-dashed border-slate-500" />
          ריק
        </span>
      </div>
    </div>
  );
}
