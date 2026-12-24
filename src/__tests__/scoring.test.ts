import { describe, expect, it } from 'vitest';
import { applyManualOverrides, regradeScanForVersion } from '../omr/pipeline';
import {
  countActiveAdjustments,
  getDefaultCustomWeight,
  gradeAnswersWithRules,
  hasCustomScoringConfig,
  normalizeBonusIndices,
  normalizeQuestionWeights,
  pruneSessionAdjustments,
  resolveEffectiveQuestionRules,
} from '../shared/scoring';
import type {
  BubbleScore,
  OptionIndex,
  QuestionResult,
  SessionQuestionAdjustments,
} from '../shared/types';

describe('Shared scoring engine (weights, bonus, retroactive adjustments)', () => {
  it('computes equal-weight scores identically to baseline grading', () => {
    const res = gradeAnswersWithRules('0123', [0, 2, null, 3]);
    expect(res.statuses).toEqual(['correct', 'wrong', 'blank', 'correct']);
    expect(res.correctCount).toBe(2);
    expect(res.totalCount).toBe(4);
    expect(res.earnedPoints).toBe(2);
    expect(res.baseMaxPoints).toBe(4);
    expect(res.bonusMaxPoints).toBe(0);
    expect(res.scorePercent).toBe(50);
    expect(res.flaggedCount).toBe(0);
  });

  it('computes custom weighted scores including fractional point values', () => {
    // Weights: Q1=10, Q2=20, Q3=30, Q4=40 -> baseMax=100
    const res = gradeAnswersWithRules('0123', [0, 1, 0, 3], {
      baseWeights: [10, 20, 30, 40],
    });
    expect(res.statuses).toEqual(['correct', 'correct', 'wrong', 'correct']);
    expect(res.correctCount).toBe(3);
    expect(res.totalCount).toBe(4);
    expect(res.earnedPoints).toBe(70);
    expect(res.baseMaxPoints).toBe(100);
    expect(res.bonusMaxPoints).toBe(0);
    expect(res.scorePercent).toBe(70);

    // Decimal weights (e.g. 2.5 + 7.5 = 10)
    const dec = gradeAnswersWithRules('01', [0, 1], {
      baseWeights: [2.5, 7.5],
    });
    expect(dec.earnedPoints).toBe(10);
    expect(dec.baseMaxPoints).toBe(10);
    expect(dec.scorePercent).toBe(100);
  });

  it('supports bonus questions allowing scorePercent > 100 and excludes bonus from baseMax', () => {
    // Q1..Q4 worth 25 each (baseMax=100), Q5 is bonus worth 10
    const fullWithBonus = gradeAnswersWithRules('01230', [0, 1, 2, 3, 0], {
      baseWeights: [25, 25, 25, 25, 10],
      baseBonusIndices: [4],
    });
    expect(fullWithBonus.earnedPoints).toBe(110);
    expect(fullWithBonus.baseMaxPoints).toBe(100);
    expect(fullWithBonus.bonusMaxPoints).toBe(10);
    expect(fullWithBonus.scorePercent).toBe(110);
    expect(fullWithBonus.correctCount).toBe(5);
    expect(fullWithBonus.totalCount).toBe(5);

    // Missing bonus still yields 100% if all base questions are correct
    const withoutBonus = gradeAnswersWithRules('01230', [0, 1, 2, 3, null], {
      baseWeights: [25, 25, 25, 25, 10],
      baseBonusIndices: [4],
    });
    expect(withoutBonus.earnedPoints).toBe(100);
    expect(withoutBonus.baseMaxPoints).toBe(100);
    expect(withoutBonus.scorePercent).toBe(100);
  });

  it('returns scorePercent 0 safely when baseMaxPoints is 0 (e.g. all questions bonus or dropped)', () => {
    const allBonus = gradeAnswersWithRules('01', [0, 1], {
      baseWeights: [5, 5],
      baseBonusIndices: [0, 1],
    });
    expect(allBonus.baseMaxPoints).toBe(0);
    expect(allBonus.earnedPoints).toBe(10);
    expect(allBonus.scorePercent).toBe(0);

    const allDropped = gradeAnswersWithRules('01', [0, 1], {
      versionAdjustments: {
        0: { mode: 'dropped' },
        1: { mode: 'dropped' },
      },
    });
    expect(allDropped.baseMaxPoints).toBe(0);
    expect(allDropped.totalCount).toBe(0);
    expect(allDropped.scorePercent).toBe(0);
    expect(allDropped.statuses).toEqual(['dropped', 'dropped']);
  });

  it('applies retroactive dropped, full_credit, multi-answer, and weight/bonus overrides', () => {
    // Key: Q1=0(א), Q2=1(ב), Q3=2(ג), Q4=3(ד)
    // Adjustments:
    // - Q1: accept both א(0) and ג(2), weight 20
    // - Q2: dropped
    // - Q3: full_credit (even though student left blank), weight 30
    // - Q4: retroactive bonus worth 10
    const versionAdjustments = {
      0: { mode: 'normal' as const, acceptedOptions: [0, 2] as OptionIndex[], weight: 20 },
      1: { mode: 'dropped' as const },
      2: { mode: 'full_credit' as const, weight: 30 },
      3: { mode: 'normal' as const, weight: 10, isBonus: true },
    };

    // Student marked ג(2) on Q1, wrong on Q2, blank on Q3, correct ד(3) on Q4
    // Base active questions: Q1 (20) + Q3 (30) = 50; Bonus: Q4 (10)
    // Earned: Q1 (20) + Q3 (30) + Q4 (10) = 60 -> 60/50 = 120%
    const res = gradeAnswersWithRules('0123', [2, 0, null, 3], {
      versionAdjustments,
      uncertainIndices: new Set([1, 2]), // dropped & full_credit should clear OMR uncertainty
    });

    expect(res.statuses).toEqual(['correct', 'dropped', 'correct', 'correct']);
    expect(res.correctCount).toBe(3);
    expect(res.totalCount).toBe(3); // Q2 dropped
    expect(res.earnedPoints).toBe(60);
    expect(res.baseMaxPoints).toBe(50);
    expect(res.bonusMaxPoints).toBe(10);
    expect(res.scorePercent).toBe(120);
    expect(res.flaggedCount).toBe(0);
  });

  it('preserves OMR uncertainty in normal mode when unedited', () => {
    const res = gradeAnswersWithRules('01', [0, 1], {
      uncertainIndices: new Set([1]),
    });
    expect(res.statuses).toEqual(['correct', 'uncertain']);
    expect(res.flaggedCount).toBe(1);
    expect(res.correctCount).toBe(1);
    expect(res.scorePercent).toBe(50);
  });

  it('prunes no-op adjustments back to undefined cleanly', () => {
    const raw: SessionQuestionAdjustments = {
      0: {
        // Matches original key (0), base weight (10), base bonus (false) -> no-op
        0: { mode: 'normal', acceptedOptions: [0], weight: 10, isBonus: false },
        // Real adjustment (dropped)
        1: { mode: 'dropped' },
      },
    };
    const pruned = pruneSessionAdjustments(['012'], raw, [10, 10, 10], []);
    expect(pruned).toEqual({ 0: { 1: { mode: 'dropped' } } });
    expect(countActiveAdjustments(pruned)).toBe(1);

    const allNoop = pruneSessionAdjustments(
      ['012'],
      { 0: { 0: { mode: 'normal', acceptedOptions: [0] } } },
      undefined,
      undefined
    );
    expect(allNoop).toBeUndefined();
    expect(countActiveAdjustments(allNoop)).toBe(0);
  });

  it('computes neat default custom weights and validates inputs', () => {
    expect(getDefaultCustomWeight(10)).toBe(10);
    expect(getDefaultCustomWeight(20)).toBe(5);
    expect(getDefaultCustomWeight(25)).toBe(4);
    expect(getDefaultCustomWeight(12)).toBe(1);

    expect(normalizeQuestionWeights([10, 5.556], 2)).toEqual([10, 5.56]);
    expect(() => normalizeQuestionWeights([10, 0], 2)).toThrow();
    expect(() => normalizeQuestionWeights([10], 2)).toThrow();

    expect(normalizeBonusIndices([3, 1, 3], 5)).toEqual([1, 3]);
    expect(normalizeBonusIndices([], 5)).toBeUndefined();
    expect(() => normalizeBonusIndices([5], 5)).toThrow();

    expect(hasCustomScoringConfig({})).toBe(false);
    expect(hasCustomScoringConfig({ weights: [1, 1, 1] })).toBe(false);
    expect(hasCustomScoringConfig({ weights: [10, 10, 10] })).toBe(true);
    expect(hasCustomScoringConfig({ bonusQuestions: [2] })).toBe(true);

    const rules = resolveEffectiveQuestionRules('01', {
      baseWeights: [40, 60],
      baseBonusIndices: [1],
    });
    expect(rules[0]?.isAdjusted).toBe(false);
    expect(rules[1]?.isBonus).toBe(true);
  });

  it('syncs scanner applyManualOverrides & regradeScanForVersion with QR w/b and session adjustments', () => {
    const makeBubbleScores = (
      marked: OptionIndex | null
    ): [BubbleScore, BubbleScore, BubbleScore, BubbleScore] =>
      ([0, 1, 2, 3] as OptionIndex[]).map((opt) => ({
        optionIndex: opt,
        fillScore: marked === opt ? 0.72 : 0.02,
        innerMean: marked === opt ? 60 : 240,
        bgMean: 245,
        darkFraction: marked === opt ? 0.8 : 0.0,
      })) as [BubbleScore, BubbleScore, BubbleScore, BubbleScore];

    // 3 questions: Version A key '012', Version B key '120'; QR weights [40, 60, 15], Q3 bonus
    const baseQuestions: QuestionResult[] = [
      {
        questionNumber: 1,
        questionIndex: 0,
        correctOption: 0,
        detectedOption: 1, // Marked ב(1)
        status: 'wrong',
        needsReview: false,
        bubbleScores: makeBubbleScores(1),
      },
      {
        questionNumber: 2,
        questionIndex: 1,
        correctOption: 1,
        detectedOption: null, // Uncertain double mark on Q2
        status: 'uncertain',
        needsReview: true,
        reviewReason: 'multiple_marks',
        reviewMessageHe: 'שאלה 2 לבדיקה ידנית — זוהה סימון כפול',
        bubbleScores: makeBubbleScores(null),
      },
      {
        questionNumber: 3,
        questionIndex: 2,
        correctOption: 2,
        detectedOption: 0, // Marked א(0) -> matches Version B bonus Q3!
        status: 'wrong',
        needsReview: false,
        bubbleScores: makeBubbleScores(0),
      },
    ];

    // 1. Single-version applyManualOverrides with QR w/b + Q2 full_credit (clears uncertainty!)
    const singleSynced = applyManualOverrides(
      baseQuestions,
      { 0: 0 }, // teacher overrides Q1 to א(0)
      {
        baseWeights: [40, 60, 15],
        baseBonusIndices: [2],
        versionAdjustments: { 1: { mode: 'full_credit' } },
      }
    );
    expect(singleSynced.flaggedCount).toBe(0);
    expect(singleSynced.questions[1]?.needsReview).toBe(false);
    expect(singleSynced.questions[1]?.status).toBe('correct');
    expect(singleSynced.earnedPoints).toBe(100);
    expect(singleSynced.baseMaxPoints).toBe(100);
    expect(singleSynced.scorePercent).toBe(100);

    // 2. Multi-version regradeScanForVersion for Version B ('120') with Q2 dropped -> baseMax=40, earned=40+15=55 -> 138%
    const multiSynced = regradeScanForVersion(
      {
        payload: {
          t: 'מבחן רב-טורי משוקלל',
          ks: ['012', '120'],
          w: [40, 60, 15],
          b: [2],
        },
        questions: baseQuestions,
      },
      1,
      {},
      { 1: { mode: 'dropped' } }
    );
    expect(multiSynced.flaggedCount).toBe(0);
    expect(multiSynced.questions[0]?.status).toBe('correct'); // ב(1) matches ks[1][0]='1' (40 pts)
    expect(multiSynced.questions[1]?.status).toBe('dropped'); // dropped (0 baseMax)
    expect(multiSynced.questions[2]?.status).toBe('correct'); // א(0) matches ks[1][2]='0' (+15 bonus)
    expect(multiSynced.earnedPoints).toBe(55);
    expect(multiSynced.baseMaxPoints).toBe(40);
    expect(multiSynced.bonusMaxPoints).toBe(15);
    expect(multiSynced.scorePercent).toBe(138);
  });
});
