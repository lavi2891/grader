export const HEBREW_OPTIONS = ['א', 'ב', 'ג', 'ד'] as const;
export type HebrewOption = (typeof HEBREW_OPTIONS)[number];
export type OptionIndex = 0 | 1 | 2 | 3;

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface Rect2D {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface QuizConfig {
  title: string;
  version: string;
  quizUrl?: string;
  answers: OptionIndex[];
}

export interface QrPayload {
  /** Quiz title */
  t: string;
  /** Version / column name (e.g. "טור א") */
  v: string;
  /** Compact answer key digits '0'-'3' (א=0, ב=1, ג=2, ד=3) */
  k: string;
  /** Optional canonical http(s) URL to the quiz document */
  u?: string;
  /** Optional pre-printed student name (Phase B named batch printing) */
  s?: string;
}

export interface ClassRoster {
  id: string;
  name: string;
  students: string[];
  createdAt: number;
  updatedAt: number;
}

export interface QuizSession {
  /** Deterministic canonical key derived from (title, version, answerKey) */
  signature: string;
  title: string;
  version: string;
  /** Compact '0'-'3' answer key digits */
  answerKey: string;
  /** Optional sanitized http(s) quiz document URL */
  quizUrl?: string;
  createdAt: number;
  updatedAt: number;
}

export interface StoredScanRecord {
  id: string;
  sessionSignature: string;
  /** Student display name (from QR `s`, manual entry, or default "תלמיד #N") */
  studentName: string;
  /** Normalized name for duplicate detection within a session */
  normalizedStudentName: string;
  /** True when studentName originated from QR payload `s` */
  fromQrStudent: boolean;
  /** Final per-question answers after any manual overrides (null = blank / unresolved) */
  answers: (OptionIndex | null)[];
  /** Final per-question statuses after any manual overrides */
  statuses: QuestionStatus[];
  correctCount: number;
  totalCount: number;
  scorePercent: number;
  flaggedCount: number;
  overrideCount: number;
  scannedAt: number;
  updatedAt: number;
}

export interface BubbleScore {
  optionIndex: OptionIndex;
  fillScore: number;
  innerMean: number;
  bgMean: number;
  darkFraction: number;
}

export type QuestionStatus = 'correct' | 'wrong' | 'blank' | 'uncertain';

export type ManualReviewReason = 'multiple_marks' | 'faint_mark' | 'ambiguous_mark';

export interface QuestionResult {
  /** 1-based question number */
  questionNumber: number;
  /** 0-based index */
  questionIndex: number;
  correctOption: OptionIndex;
  detectedOption: OptionIndex | null;
  status: QuestionStatus;
  needsReview: boolean;
  reviewReason?: ManualReviewReason;
  reviewMessageHe?: string;
  bubbleScores: [BubbleScore, BubbleScore, BubbleScore, BubbleScore];
}

export interface ScanResult {
  payload: QrPayload;
  questions: QuestionResult[];
  correctCount: number;
  totalCount: number;
  scorePercent: number;
  flaggedCount: number;
  rotated180: boolean;
  warpedWidth: number;
  warpedHeight: number;
  warpedImageData: ImageData;
}
