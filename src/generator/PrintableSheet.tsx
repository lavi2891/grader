import { useId, useMemo } from 'react';
import { getMultiVersionSummaryLabel } from '../shared/qrCodec';
import {
  SHEET_LAYOUT,
  getBubblePageMm,
  getColumnHeaderNumPageMm,
  getColumnHeaderOptionPageMm,
  getQuestionRowGeometry,
  getVersionBubblePageMm,
  getVersionLabelPageMm,
  getVersionPromptPageMm,
} from '../shared/sheetLayout';
import { HEBREW_OPTIONS, type OptionIndex } from '../shared/types';
import { buildQrSvgData, type QrSvgData } from './qrSvg';

export interface PrintableSheetProps {
  title: string;
  version: string;
  questionCount: number;
  qrText: string;
  /** Number of quiz versions (1 = single-version sheet; 2..4 = multi-version sheet with versionRow bubbles) */
  versionCount?: number;
  /** Optional pre-printed student name (named class printing mode) */
  studentName?: string;
  /** Optional pre-printed saved class roster name on the "כיתה:" header line */
  classNameLabel?: string;
  className?: string;
  svgId?: string;
}

const OPTION_INDICES: readonly OptionIndex[] = [0, 1, 2, 3];

export function PrintableSheet({
  title,
  version,
  questionCount,
  qrText,
  versionCount = 1,
  studentName,
  classNameLabel,
  className,
  svgId,
}: PrintableSheetProps) {
  const uniqueId = useId().replace(/:/g, '');
  const studentClipId = `student-clip-${uniqueId}`;
  const classClipId = `class-clip-${uniqueId}`;

  const clampedCount = Math.max(1, Math.min(SHEET_LAYOUT.maxQuestions, questionCount));
  const clampedVersionCount = Math.max(
    1,
    Math.min(SHEET_LAYOUT.versionRow.maxVersions, Math.round(versionCount))
  );
  const isMultiVersion = clampedVersionCount > 1;
  const activeVersionIndices = OPTION_INDICES.slice(0, clampedVersionCount);

  const hasSecondColumn = clampedCount > SHEET_LAYOUT.rowsPerColumn;
  const activeColumns: readonly (0 | 1)[] = hasSecondColumn ? [0, 1] : [0];

  const qrSvg: QrSvgData | null = useMemo(() => {
    if (!qrText) return null;
    try {
      return buildQrSvgData(qrText);
    } catch {
      return null;
    }
  }, [qrText]);

  const {
    pageMm,
    fiducialRectsPageMm,
    qrPageMm,
    headerBlockPageMm,
    headerDividerPageMm,
    versionRow,
    columnSeparatorPageMm,
    bubbleRadiusMm,
    bubbleStrokeMm,
    bubbleStrokeColorHex,
    bubbleFillColorHex,
  } = SHEET_LAYOUT;

  const headerRightX = headerBlockPageMm.x + headerBlockPageMm.w;
  const headerLeftX = headerBlockPageMm.x;
  const displayTitle = title.trim() || 'דף תשובות למבחן';
  const titleFontSize = displayTitle.length > 34 ? 4.4 : displayTitle.length > 24 ? 5.2 : 6.0;
  const subtitleParts = [
    isMultiVersion ? getMultiVersionSummaryLabel(clampedVersionCount) : version.trim(),
    `${clampedCount} ${clampedCount === 1 ? 'שאלה' : 'שאלות'}`,
  ].filter(Boolean);

  const versionPromptPt = getVersionPromptPageMm();
  const dividerYPageMm = isMultiVersion ? versionRow.dividerYPageMm : headerDividerPageMm.y;

  const trimmedStudent = studentName?.trim() ?? '';
  const trimmedClass = classNameLabel?.trim() ?? '';
  const studentFontSize =
    trimmedStudent.length > 30 ? 3.2 : trimmedStudent.length > 22 ? 3.6 : 4.2;
  const classFontSize =
    trimmedClass.length > 16 ? 2.9 : trimmedClass.length > 11 ? 3.3 : 3.7;

  return (
    <svg
      id={svgId}
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${pageMm.w} ${pageMm.h}`}
      preserveAspectRatio="xMidYMid meet"
      className={className}
      role="img"
      aria-label={
        trimmedStudent
          ? `דף תשובות להדפסה — ${displayTitle} — ${trimmedStudent}`
          : `דף תשובות להדפסה — ${displayTitle}`
      }
      style={{
        fontFamily: "'Rubik', 'Assistant', 'Heebo', Arial, sans-serif",
      }}
    >
      <defs>
        {/* Clip printed student & class fields strictly inside headerBlockPageMm so they never encroach on QR */}
        <clipPath id={studentClipId}>
          <rect
            x={headerLeftX}
            y={headerBlockPageMm.y + 15.5}
            width={headerBlockPageMm.w - 24}
            height={9}
          />
        </clipPath>
        <clipPath id={classClipId}>
          <rect
            x={headerRightX - 42}
            y={headerBlockPageMm.y + 24.5}
            width={31}
            height={8}
          />
        </clipPath>
      </defs>

      {/* Pure white A4 background */}
      <rect x={0} y={0} width={pageMm.w} height={pageMm.h} fill="#FFFFFF" />

      {/* 4 solid black corner fiducial markers (exact coordinates from sheetLayout.ts) */}
      <g data-section="fiducials" fill="#000000">
        <rect
          x={fiducialRectsPageMm.tl.x}
          y={fiducialRectsPageMm.tl.y}
          width={fiducialRectsPageMm.tl.w}
          height={fiducialRectsPageMm.tl.h}
        />
        <rect
          x={fiducialRectsPageMm.tr.x}
          y={fiducialRectsPageMm.tr.y}
          width={fiducialRectsPageMm.tr.w}
          height={fiducialRectsPageMm.tr.h}
        />
        <rect
          x={fiducialRectsPageMm.bl.x}
          y={fiducialRectsPageMm.bl.y}
          width={fiducialRectsPageMm.bl.w}
          height={fiducialRectsPageMm.bl.h}
        />
        <rect
          x={fiducialRectsPageMm.br.x}
          y={fiducialRectsPageMm.br.y}
          width={fiducialRectsPageMm.br.w}
          height={fiducialRectsPageMm.br.h}
        />
      </g>

      {/* Obfuscated QR Code (38 x 38 mm, Error Correction M) rendered via <g transform> (no nested <svg>) */}
      <g data-section="qr-code" transform={`translate(${qrPageMm.x}, ${qrPageMm.y})`}>
        <rect x={0} y={0} width={qrPageMm.w} height={qrPageMm.h} fill="#FFFFFF" />
        {qrSvg ? (
          <path d={qrSvg.pathDMm} fill="#000000" shapeRendering="crispEdges" />
        ) : (
          <rect
            x={1}
            y={1}
            width={qrPageMm.w - 2}
            height={qrPageMm.h - 2}
            fill="#F8FAFC"
            stroke="#CBD5E1"
            strokeWidth={0.4}
            strokeDasharray="1.5 1.5"
          />
        )}
      </g>

      {/* Hebrew RTL Header Block (Top-Right, strictly clear of TR fiducial and QR box) */}
      <g data-section="header-rtl">
        {/* Quiz Title */}
        <text
          x={headerRightX}
          y={headerBlockPageMm.y + 5.8}
          fontSize={titleFontSize}
          fontWeight={700}
          fill="#0F172A"
          direction="rtl"
          unicodeBidi="plaintext"
          textAnchor="start"
        >
          {displayTitle}
        </text>

        {/* Version / Column & Question Count */}
        <text
          x={headerRightX}
          y={headerBlockPageMm.y + 12.6}
          fontSize={3.9}
          fontWeight={600}
          fill="#334155"
          direction="rtl"
          unicodeBidi="plaintext"
          textAnchor="start"
        >
          {subtitleParts.join('  •  ')}
        </text>

        {/* Student Name writing line (or pre-printed student name in named class mode) */}
        <text
          x={headerRightX}
          y={headerBlockPageMm.y + 21.8}
          fontSize={3.6}
          fontWeight={500}
          fill="#1E293B"
          direction="rtl"
          textAnchor="start"
        >
          שם התלמיד/ה:
        </text>
        {trimmedStudent && (
          <g clipPath={`url(#${studentClipId})`}>
            <text
              x={headerRightX - 24.8}
              y={headerBlockPageMm.y + 21.4}
              fontSize={studentFontSize}
              fontWeight={700}
              fill="#0F172A"
              direction="rtl"
              unicodeBidi="plaintext"
              textAnchor="start"
            >
              {trimmedStudent}
            </text>
          </g>
        )}
        <line
          x1={headerLeftX}
          y1={headerBlockPageMm.y + 22.4}
          x2={headerRightX - 24}
          y2={headerBlockPageMm.y + 22.4}
          stroke={trimmedStudent ? '#94A3B8' : '#64748B'}
          strokeWidth={0.35}
        />

        {/* Class & ID writing lines (pre-prints saved class roster name when active) */}
        <text
          x={headerRightX}
          y={headerBlockPageMm.y + 30.0}
          fontSize={3.6}
          fontWeight={500}
          fill="#1E293B"
          direction="rtl"
          textAnchor="start"
        >
          כיתה:
        </text>
        {trimmedClass && (
          <g clipPath={`url(#${classClipId})`}>
            <text
              x={headerRightX - 11.6}
              y={headerBlockPageMm.y + 29.7}
              fontSize={classFontSize}
              fontWeight={600}
              fill="#0F172A"
              direction="rtl"
              unicodeBidi="plaintext"
              textAnchor="start"
            >
              {trimmedClass}
            </text>
          </g>
        )}
        <line
          x1={headerRightX - 42}
          y1={headerBlockPageMm.y + 30.6}
          x2={headerRightX - 11}
          y2={headerBlockPageMm.y + 30.6}
          stroke={trimmedClass ? '#94A3B8' : '#64748B'}
          strokeWidth={0.35}
        />

        <text
          x={headerRightX - 47}
          y={headerBlockPageMm.y + 30.0}
          fontSize={3.6}
          fontWeight={500}
          fill="#1E293B"
          direction="rtl"
          textAnchor="start"
        >
          ת.ז. / תאריך:
        </text>
        <line
          x1={headerLeftX}
          y1={headerBlockPageMm.y + 30.6}
          x2={headerRightX - 68}
          y2={headerBlockPageMm.y + 30.6}
          stroke="#64748B"
          strokeWidth={0.35}
        />

        {/* Filling instruction + visual legend */}
        <text
          x={headerRightX}
          y={headerBlockPageMm.y + 37.2}
          fontSize={3.0}
          fontWeight={400}
          fill="#475569"
          direction="rtl"
          textAnchor="start"
        >
          הוראות: יש להשחיר את העיגול המתאים במלואו בעט כחול/שחור או בעיפרון כהה
        </text>
        {/* Example filled bubble icon at left end of instruction row */}
        <circle
          cx={headerLeftX + 2.2}
          cy={headerBlockPageMm.y + 36.2}
          r={1.7}
          fill="#0F172A"
          stroke="#0F172A"
          strokeWidth={0.25}
        />
      </g>

      {/* Dedicated Multi-Version Selection Row (printed ONLY when versionCount > 1) */}
      {isMultiVersion && (
        <g data-section="version-row">
          <text
            x={versionPromptPt.x}
            y={versionPromptPt.y + 1.4}
            fontSize={3.8}
            fontWeight={700}
            fill="#0F172A"
            direction="rtl"
            textAnchor="start"
          >
            סמן טור:
          </text>
          {activeVersionIndices.map((vIdx) => {
            const bubblePt = getVersionBubblePageMm(vIdx);
            const labelPt = getVersionLabelPageMm(vIdx);
            return (
              <g key={`ver-${vIdx}`}>
                <text
                  x={labelPt.x}
                  y={labelPt.y + 1.5}
                  fontSize={4.2}
                  fontWeight={700}
                  fill="#334155"
                  textAnchor="middle"
                >
                  {HEBREW_OPTIONS[vIdx]}
                </text>
                <circle
                  cx={bubblePt.x}
                  cy={bubblePt.y}
                  r={bubbleRadiusMm}
                  fill={bubbleFillColorHex}
                  stroke={bubbleStrokeColorHex}
                  strokeWidth={bubbleStrokeMm}
                />
              </g>
            );
          })}
        </g>
      )}

      {/* Horizontal header divider line (sits cleanly below versionRow on multi-version sheets) */}
      <line
        x1={headerDividerPageMm.x1}
        y1={dividerYPageMm}
        x2={headerDividerPageMm.x2}
        y2={dividerYPageMm}
        stroke="#CBD5E1"
        strokeWidth={0.35}
      />

      {/* Optional subtle vertical separator between Column 0 (Q1-15) and Column 1 (Q16-30) */}
      {hasSecondColumn && (
        <line
          x1={columnSeparatorPageMm.x}
          y1={columnSeparatorPageMm.y1}
          x2={columnSeparatorPageMm.x}
          y2={columnSeparatorPageMm.y2}
          stroke="#E2E8F0"
          strokeWidth={0.3}
        />
      )}

      {/* Column Header Row (y = 79.0 mm page): Option letters א, ב, ג, ד appear ONLY here */}
      <g data-section="column-headers" fill="#475569">
        {activeColumns.map((colIdx) => {
          const numHeaderPt = getColumnHeaderNumPageMm(colIdx);
          return (
            <g key={`col-header-${colIdx}`}>
              <text
                x={numHeaderPt.x}
                y={numHeaderPt.y + 1.4}
                fontSize={3.8}
                fontWeight={700}
                direction="rtl"
                textAnchor="start"
              >
                שאלה
              </text>
              {OPTION_INDICES.map((optIdx) => {
                const optPt = getColumnHeaderOptionPageMm(colIdx, optIdx);
                return (
                  <text
                    key={`col-${colIdx}-opt-${optIdx}`}
                    x={optPt.x}
                    y={optPt.y + 1.6}
                    fontSize={4.6}
                    fontWeight={700}
                    textAnchor="middle"
                  >
                    {HEBREW_OPTIONS[optIdx]}
                  </text>
                );
              })}
            </g>
          );
        })}
      </g>

      {/* Answer Bubble Grid: Pure #FFFFFF interior, #888888 stroke, NO letters inside bubbles, NO row shading */}
      <g data-section="bubble-grid">
        {Array.from({ length: clampedCount }, (_, qIdx) => {
          const row = getQuestionRowGeometry(qIdx);
          return (
            <g key={`q-row-${qIdx}`}>
              {/* Question number on the right side of its RTL column */}
              <text
                x={row.questionNumXPageMm}
                y={row.yPageMm + 1.5}
                fontSize={4.2}
                fontWeight={600}
                fill="#334155"
                direction="rtl"
                textAnchor="start"
              >
                {row.questionNumber}.
              </text>

              {/* 4 empty pure-white #888888 bubbles ordered RTL (א, ב, ג, ד) */}
              {OPTION_INDICES.map((optIdx) => {
                const center = getBubblePageMm(qIdx, optIdx);
                return (
                  <circle
                    key={`q-${qIdx}-o-${optIdx}`}
                    cx={center.x}
                    cy={center.y}
                    r={bubbleRadiusMm}
                    fill={bubbleFillColorHex}
                    stroke={bubbleStrokeColorHex}
                    strokeWidth={bubbleStrokeMm}
                  />
                );
              })}
            </g>
          );
        })}
      </g>

      {/* Subtle footer note centered well clear of bottom corner fiducials */}
      <text
        x={pageMm.w / 2}
        y={282.5}
        fontSize={2.8}
        fill="#94A3B8"
        textAnchor="middle"
        direction="rtl"
      >
        נא לא לקפל את הדף ולא לסמן על הריבועים השחורים שבפינות
      </text>
    </svg>
  );
}
