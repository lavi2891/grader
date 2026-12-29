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
  /** Version / column name for single-version quizzes (e.g. "טור א") */
  v?: string;
  /** Compact answer key digits '0'-'3' for single-version quizzes (א=0, ב=1, ג=2, ד=3) */
  k?: string;
  /** Multi-version answer keys (2..4 equal-length compact '0'-'3' strings, indexed 0..3 for א..ד) */
  ks?: string[];
  /** Optional canonical http(s) URL to the quiz document (single-version) */
  u?: string;
  /** Optional per-version canonical http(s) URLs (multi-version, indexed 0..ks.length-1; '' when omitted) */
  us?: string[];
  /** Optional pre-printed student name (Phase B named batch printing) */
  s?: string;
  /** Optional per-question point weights (length === questionCount, each > 0). Omitted for equal-weight quizzes. */
  w?: number[];
  /** Optional sorted, unique 0-based bonus question indices. Omitted when empty or equal-weight. */
  b?: number[];
}

export type QuestionAdjustmentMode = 'normal' | 'dropped' | 'full_credit';

export interface QuestionAdjustment {
  /**
   * 'normal'      = standard grading against acceptedOptions (or original key)
   * 'dropped'     = "ביטול שאלה" — excluded from baseMax denominator and earned points
   * 'full_credit' = "ניקוד מלא לכולם" — grants full question weight to every student
   */
  mode: QuestionAdjustmentMode;
  /**
   * Optional accepted correct options in 'normal' mode (e.g. [0, 2] accepts both א and ג).
   * When omitted or empty, falls back to the original answer key option.
   */
  acceptedOptions?: OptionIndex[];
  /** Optional retroactive point weight override (finite > 0) */
  weight?: number;
  /** Optional retroactive bonus question flag override */
  isBonus?: boolean;
}

/**
 * Retroactive per-version, per-question adjustments persisted on a QuizSession.
 * Keyed by version index (0 for single-version; 0..3 for multi-version),
 * then by 0-based question index. Sparse map.
 */
export type SessionQuestionAdjustments = Partial<
  Record<OptionIndex, Record<number, QuestionAdjustment>>
>;

export interface ClassRoster {
  id: string;
  name: string;
  students: string[];
  createdAt: number;
  updatedAt: number;
}

export interface QuizSession {
  /** Deterministic canonical key derived from (title, version, answerKey) or (title, answerKeys) plus optional QR weights/bonus */
  signature: string;
  title: string;
  version: string;
  /** Compact '0'-'3' answer key digits (for multi-version, equals answerKeys[0] for question count) */
  answerKey: string;
  /** Multi-version answer keys (present only for 2..4 version sessions, indexed 0..3 for א..ד) */
  answerKeys?: string[];
  /** Optional sanitized http(s) quiz document URL (single-version) */
  quizUrl?: string;
  /** Optional per-version sanitized http(s) quiz document URLs (multi-version, '' when omitted) */
  quizUrls?: string[];
  /** Base per-question point weights decoded from QR `w` (omitted for equal-weight quizzes) */
  questionWeights?: number[];
  /** Base 0-based bonus question indices decoded from QR `b` (omitted when none) */
  bonusQuestions?: number[];
  /** Retroactive per-version, per-question adjustments ("תיקון שאלה בדיעבד") */
  questionAdjustments?: SessionQuestionAdjustments;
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
  /** Version index 0..3 (א..ד) for multi-version quizzes; undefined for single-version quizzes */
  detectedVersionIndex?: OptionIndex;
  /** Human-readable version label (e.g. "טור ב") for multi-version quizzes */
  versionLabel?: string;
  /** Final per-question answers after any manual overrides (null = blank / unresolved) */
  answers: (OptionIndex | null)[];
  /** Final per-question statuses after any manual overrides / retroactive adjustments */
  statuses: QuestionStatus[];
  correctCount: number;
  totalCount: number;
  scorePercent: number;
  /** Total points earned (sum of weights of credited questions, including bonus) */
  earnedPoints?: number;
  /** Denominator base points (sum of weights of active non-bonus questions) */
  baseMaxPoints?: number;
  /** Sum of weights of active bonus questions */
  bonusMaxPoints?: number;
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

export type QuestionStatus = 'correct' | 'wrong' | 'blank' | 'uncertain' | 'dropped';

export type ManualReviewReason = 'multiple_marks' | 'faint_mark' | 'ambiguous_mark';

export type VersionReviewReason =
  | 'version_blank'
  | 'version_multiple_marks'
  | 'version_ambiguous'
  | 'version_faint_mark'
  | 'version_out_of_range';

export interface VersionDetectionResult {
  versionCount: number;
  detectedVersionIndex: OptionIndex | null;
  needsReview: boolean;
  reviewReason?: VersionReviewReason;
  reviewMessageHe?: string;
  bubbleScores: [BubbleScore, BubbleScore, BubbleScore, BubbleScore];
}

export interface QuestionResult {
  /** 1-based question number */
  questionNumber: number;
  /** 0-based index */
  questionIndex: number;
  correctOption: OptionIndex;
  /** Effective accepted options when multi-answer or key adjustment is active */
  acceptedOptions?: OptionIndex[];
  /** Effective question point weight (defaults to 1) */
  weight?: number;
  /** True when question is configured as a bonus question */
  isBonus?: boolean;
  /** Effective retroactive adjustment mode ('normal' | 'dropped' | 'full_credit') */
  adjustmentMode?: QuestionAdjustmentMode;
  detectedOption: OptionIndex | null;
  status: QuestionStatus;
  needsReview: boolean;
  reviewReason?: ManualReviewReason;
  reviewMessageHe?: string;
  bubbleScores: [BubbleScore, BubbleScore, BubbleScore, BubbleScore];
}

export interface ScanResult {
  payload: QrPayload;
  /** Raw decoded GR1: QR text (used for same-sheet debounce in batch mode) */
  rawQrText?: string;
  questions: QuestionResult[];
  correctCount: number;
  totalCount: number;
  scorePercent: number;
  /** Total points earned (including bonus) */
  earnedPoints?: number;
  /** Denominator base points (sum of active non-bonus weights) */
  baseMaxPoints?: number;
  /** Sum of active bonus question weights */
  bonusMaxPoints?: number;
  flaggedCount: number;
  rotated180: boolean;
  warpedWidth: number;
  warpedHeight: number;
  warpedImageData: ImageData;
  /** Present only for multi-version (2..4) quizzes */
  versionDetection?: VersionDetectionResult;
  /** True when multi-version sheet requires manual version selection by teacher */
  versionNeedsReview?: boolean;
}
