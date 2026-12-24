import type {
  OptionIndex,
  QuestionAdjustment,
  QuestionAdjustmentMode,
  QuestionStatus,
  SessionQuestionAdjustments,
} from './types';

export const MAX_QUESTION_WEIGHT = 1000;

export interface EffectiveQuestionRule {
  questionIndex: number;
  originalCorrectOption: OptionIndex;
  mode: QuestionAdjustmentMode;
  acceptedOptions: OptionIndex[];
  weight: number;
  isBonus: boolean;
  isAdjusted: boolean;
}

export interface ScoringOptions {
  baseWeights?: readonly number[];
  baseBonusIndices?: readonly number[];
  versionAdjustments?: Record<number, QuestionAdjustment>;
  /** Question indices that remain OMR-uncertain in normal mode (cleared automatically for dropped/full_credit) */
  uncertainIndices?: ReadonlySet<number>;
}

export interface GradeAnswersResult {
  answers: (OptionIndex | null)[];
  statuses: QuestionStatus[];
  correctCount: number;
  totalCount: number;
  earnedPoints: number;
  baseMaxPoints: number;
  bonusMaxPoints: number;
  scorePercent: number;
  flaggedCount: number;
}

export function roundPoints(value: number): number {
  return Math.round(value * 100) / 100;
}

export function formatPoints(value: number): string {
  const rounded = roundPoints(value);
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

/**
 * Neat default point weight when teacher enables custom weights:
 * divides 100 cleanly (e.g. 10 questions -> 10 pts, 20 -> 5 pts), else 1.
 */
export function getDefaultCustomWeight(questionCount: number): number {
  if (questionCount > 0 && 100 % questionCount === 0) {
    return 100 / questionCount;
  }
  return 1;
}

export function isValidOptionIndex(val: unknown): val is OptionIndex {
  return val === 0 || val === 1 || val === 2 || val === 3;
}

export function normalizeAcceptedOptions(
  options: readonly unknown[] | undefined
): OptionIndex[] | undefined {
  if (!Array.isArray(options) || options.length === 0) return undefined;
  const set = new Set<OptionIndex>();
  for (const item of options) {
    if (isValidOptionIndex(item)) {
      set.add(item);
    }
  }
  if (set.size === 0) return undefined;
  return [...set].sort((a, b) => a - b);
}

export function areAllWeightsOne(weights: readonly number[] | undefined): boolean {
  if (!weights || weights.length === 0) return true;
  return weights.every((w) => roundPoints(w) === 1);
}

/**
 * Validates and normalizes an array of per-question positive weights.
 * Throws a Hebrew error if any entry is invalid or length mismatches questionCount.
 */
export function normalizeQuestionWeights(
  weights: readonly unknown[] | undefined,
  questionCount: number
): number[] | undefined {
  if (weights === undefined) return undefined;
  if (!Array.isArray(weights) || weights.length !== questionCount) {
    throw new Error('מספר ערכי הניקוד חייב להיות זהה למספר השאלות במבחן.');
  }

  const normalized: number[] = [];
  for (let i = 0; i < weights.length; i++) {
    const raw = weights[i];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new Error(`ניקוד לא תקין לשאלה ${i + 1} — יש להזין מספר חיובי.`);
    }
    const rounded = roundPoints(raw);
    if (rounded <= 0 || rounded > MAX_QUESTION_WEIGHT) {
      throw new Error(
        `ניקוד שאלה ${i + 1} חייב להיות גדול מ-0 ועד ${MAX_QUESTION_WEIGHT}.`
      );
    }
    normalized.push(rounded);
  }
  return normalized;
}

/**
 * Validates, deduplicates, and sorts 0-based bonus question indices.
 * Returns undefined when empty.
 */
export function normalizeBonusIndices(
  bonusIndices: readonly unknown[] | undefined,
  questionCount: number
): number[] | undefined {
  if (bonusIndices === undefined) return undefined;
  if (!Array.isArray(bonusIndices)) {
    throw new Error('רשימת שאלות הבונוס אינה תקינה.');
  }

  const unique = new Set<number>();
  for (const raw of bonusIndices) {
    if (
      typeof raw !== 'number' ||
      !Number.isInteger(raw) ||
      raw < 0 ||
      raw >= questionCount
    ) {
      throw new Error('אינדקס שאלת בונוס אינו תקין.');
    }
    unique.add(raw);
  }

  if (unique.size === 0) return undefined;
  return [...unique].sort((a, b) => a - b);
}

export function hasCustomScoringConfig(config: {
  weights?: readonly number[];
  bonusQuestions?: readonly number[];
  adjustments?: SessionQuestionAdjustments;
}): boolean {
  if (config.weights && !areAllWeightsOne(config.weights)) return true;
  if (config.bonusQuestions && config.bonusQuestions.length > 0) return true;
  if (config.adjustments) {
    for (const versionMap of Object.values(config.adjustments)) {
      if (!versionMap) continue;
      for (const adj of Object.values(versionMap)) {
        if (!adj) continue;
        if (adj.weight !== undefined && roundPoints(adj.weight) !== 1) return true;
        if (adj.isBonus === true) return true;
      }
    }
  }
  return false;
}

function sameOptionList(a: readonly OptionIndex[], b: readonly OptionIndex[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Resolves effective per-question grading rules by combining:
 * 1. Original answer key ('0'-'3')
 * 2. Base QR weights & bonus indices
 * 3. Optional retroactive QuestionAdjustment overrides for this version
 */
export function resolveEffectiveQuestionRules(
  answerKey: string,
  options?: Pick<ScoringOptions, 'baseWeights' | 'baseBonusIndices' | 'versionAdjustments'>
): EffectiveQuestionRule[] {
  const questionCount = answerKey.length;
  const baseBonusSet = new Set<number>(options?.baseBonusIndices ?? []);
  const rules: EffectiveQuestionRule[] = [];

  for (let qIdx = 0; qIdx < questionCount; qIdx++) {
    const originalCorrectOption = Number(answerKey[qIdx]) as OptionIndex;
    const baseWeightRaw = options?.baseWeights?.[qIdx];
    const baseWeight =
      typeof baseWeightRaw === 'number' && Number.isFinite(baseWeightRaw) && baseWeightRaw > 0
        ? roundPoints(baseWeightRaw)
        : 1;
    const baseIsBonus = baseBonusSet.has(qIdx);

    const adj = options?.versionAdjustments?.[qIdx];
    const mode: QuestionAdjustmentMode =
      adj?.mode === 'dropped' || adj?.mode === 'full_credit' ? adj.mode : 'normal';

    const customAccepted = normalizeAcceptedOptions(adj?.acceptedOptions);
    const acceptedOptions: OptionIndex[] = customAccepted ?? [originalCorrectOption];

    const weight =
      adj?.weight !== undefined &&
      Number.isFinite(adj.weight) &&
      adj.weight > 0 &&
      adj.weight <= MAX_QUESTION_WEIGHT
        ? roundPoints(adj.weight)
        : baseWeight;

    const isBonus = adj?.isBonus !== undefined ? adj.isBonus : baseIsBonus;

    const isAdjusted =
      mode !== 'normal' ||
      !sameOptionList(acceptedOptions, [originalCorrectOption]) ||
      weight !== baseWeight ||
      isBonus !== baseIsBonus;

    rules.push({
      questionIndex: qIdx,
      originalCorrectOption,
      mode,
      acceptedOptions,
      weight,
      isBonus,
      isAdjusted,
    });
  }

  return rules;
}

/**
 * Single source of truth for grading a student's answers array against an answer key,
 * base weights/bonus, and retroactive question adjustments.
 *
 * Formula:
 * - baseMaxPoints = sum(weight of active non-bonus questions)
 * - bonusMaxPoints = sum(weight of active bonus questions)
 * - earnedPoints = sum(weight of every credited question, including bonus)
 * - scorePercent = baseMaxPoints > 0 ? Math.round((earnedPoints / baseMaxPoints) * 100) : 0
 *   (explicitly allows > 100 when bonus questions are answered correctly)
 */
export function gradeAnswersWithRules(
  answerKey: string,
  answers: readonly (OptionIndex | null)[],
  options?: ScoringOptions
): GradeAnswersResult {
  const rules = resolveEffectiveQuestionRules(answerKey, options);
  const normalizedAnswers: (OptionIndex | null)[] = [];
  const statuses: QuestionStatus[] = [];

  let correctCount = 0;
  let totalCount = 0;
  let earnedSum = 0;
  let baseMaxSum = 0;
  let bonusMaxSum = 0;
  let flaggedCount = 0;

  for (const rule of rules) {
    const qIdx = rule.questionIndex;
    const rawAns = qIdx < answers.length ? (answers[qIdx] ?? null) : null;
    normalizedAnswers.push(rawAns);

    if (rule.mode === 'dropped') {
      statuses.push('dropped');
      continue;
    }

    totalCount++;
    if (rule.isBonus) {
      bonusMaxSum += rule.weight;
    } else {
      baseMaxSum += rule.weight;
    }

    if (rule.mode === 'full_credit') {
      statuses.push('correct');
      correctCount++;
      earnedSum += rule.weight;
      continue;
    }

    if (options?.uncertainIndices?.has(qIdx)) {
      statuses.push('uncertain');
      flaggedCount++;
      continue;
    }

    if (rawAns === null) {
      statuses.push('blank');
    } else if (rule.acceptedOptions.includes(rawAns)) {
      statuses.push('correct');
      correctCount++;
      earnedSum += rule.weight;
    } else {
      statuses.push('wrong');
    }
  }

  const earnedPoints = roundPoints(earnedSum);
  const baseMaxPoints = roundPoints(baseMaxSum);
  const bonusMaxPoints = roundPoints(bonusMaxSum);
  const scorePercent =
    baseMaxPoints > 0 ? Math.round((earnedPoints / baseMaxPoints) * 100) : 0;

  return {
    answers: normalizedAnswers,
    statuses,
    correctCount,
    totalCount,
    earnedPoints,
    baseMaxPoints,
    bonusMaxPoints,
    scorePercent,
    flaggedCount,
  };
}

/**
 * Strips no-op adjustment entries that match the quiz's base key/weight/bonus defaults.
 * Returns undefined when no active adjustments remain.
 */
export function pruneSessionAdjustments(
  answerKeys: readonly string[],
  adjustments: SessionQuestionAdjustments | undefined,
  baseWeights?: readonly number[],
  baseBonusIndices?: readonly number[]
): SessionQuestionAdjustments | undefined {
  if (!adjustments) return undefined;

  const baseBonusSet = new Set<number>(baseBonusIndices ?? []);
  const pruned: SessionQuestionAdjustments = {};
  let hasAny = false;

  for (let vIdx = 0; vIdx < answerKeys.length; vIdx++) {
    const key = answerKeys[vIdx];
    const vKey = vIdx as OptionIndex;
    const rawMap = adjustments[vKey];
    if (!key || !rawMap) continue;

    const cleanVersionMap: Record<number, QuestionAdjustment> = {};
    let hasVersionAdj = false;

    for (const [rawQIdx, adj] of Object.entries(rawMap)) {
      const qIdx = Number(rawQIdx);
      if (!Number.isInteger(qIdx) || qIdx < 0 || qIdx >= key.length || !adj) continue;

      const originalOpt = Number(key[qIdx]) as OptionIndex;
      const baseWeightRaw = baseWeights?.[qIdx];
      const baseWeight =
        typeof baseWeightRaw === 'number' && Number.isFinite(baseWeightRaw) && baseWeightRaw > 0
          ? roundPoints(baseWeightRaw)
          : 1;
      const baseIsBonus = baseBonusSet.has(qIdx);

      const mode: QuestionAdjustmentMode =
        adj.mode === 'dropped' || adj.mode === 'full_credit' ? adj.mode : 'normal';
      const normalizedAccepted = normalizeAcceptedOptions(adj.acceptedOptions);
      const effectiveAccepted = normalizedAccepted ?? [originalOpt];
      const hasAcceptedOverride = !sameOptionList(effectiveAccepted, [originalOpt]);

      const normalizedWeight =
        adj.weight !== undefined &&
        Number.isFinite(adj.weight) &&
        adj.weight > 0 &&
        adj.weight <= MAX_QUESTION_WEIGHT
          ? roundPoints(adj.weight)
          : undefined;
      const hasWeightOverride = normalizedWeight !== undefined && normalizedWeight !== baseWeight;

      const hasBonusOverride = adj.isBonus !== undefined && adj.isBonus !== baseIsBonus;

      if (mode === 'normal' && !hasAcceptedOverride && !hasWeightOverride && !hasBonusOverride) {
        continue;
      }

      const cleanEntry: QuestionAdjustment = { mode };
      if (hasAcceptedOverride) {
        cleanEntry.acceptedOptions = effectiveAccepted;
      }
      if (hasWeightOverride) {
        cleanEntry.weight = normalizedWeight;
      }
      if (hasBonusOverride) {
        cleanEntry.isBonus = adj.isBonus;
      }

      cleanVersionMap[qIdx] = cleanEntry;
      hasVersionAdj = true;
    }

    if (hasVersionAdj) {
      pruned[vKey] = cleanVersionMap;
      hasAny = true;
    }
  }

  return hasAny ? pruned : undefined;
}

export function countVersionAdjustments(
  adjustments: SessionQuestionAdjustments | undefined,
  versionIndex: OptionIndex
): number {
  const versionMap = adjustments?.[versionIndex];
  return versionMap ? Object.keys(versionMap).length : 0;
}

export function countActiveAdjustments(
  adjustments: SessionQuestionAdjustments | undefined
): number {
  if (!adjustments) return 0;
  let total = 0;
  for (const versionMap of Object.values(adjustments)) {
    if (versionMap) {
      total += Object.keys(versionMap).length;
    }
  }
  return total;
}
