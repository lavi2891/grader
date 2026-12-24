import { describe, expect, it } from 'vitest';
import {
  compactKeyToAnswers,
  createEmptyAnswerDraft,
  formatAnswerKey,
  formatMissingQuestionsAlertHe,
  formatPartialAnswerKey,
  getMissingQuestionNumbers,
  isCompleteAnswerDraft,
  parseHebrewAnswerKey,
  parsePartialHebrewAnswerKey,
  resizeAnswerDraft,
} from '../shared/answerKey';

describe('parseHebrewAnswerKey', () => {
  it('parses standard comma-separated numbered Hebrew answers', () => {
    const res = parseHebrewAnswerKey('1א, 2ב, 3ג, 4ד');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.answers).toEqual([0, 1, 2, 3]);
      expect(res.compactKey).toBe('0123');
      expect(res.formatted).toBe('1א, 2ב, 3ג, 4ד');
    }
  });

  it('parses multiline punctuation formats and out-of-order question numbers', () => {
    const res = parseHebrewAnswerKey('3) ג\n1. א\n4 - ד\n2: ב');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.answers).toEqual([0, 1, 2, 3]);
    }
  });

  it('parses sequential unnumbered letters with or without separators', () => {
    const a = parseHebrewAnswerKey('א, ב, ג, ד, א');
    expect(a.ok).toBe(true);
    if (a.ok) expect(a.answers).toEqual([0, 1, 2, 3, 0]);

    const b = parseHebrewAnswerKey('אבגד');
    expect(b.ok).toBe(true);
    if (b.ok) expect(b.answers).toEqual([0, 1, 2, 3]);
  });

  it('strips invisible bidi control characters from pasted Hebrew text', () => {
    const res = parseHebrewAnswerKey('\u200F1א, \u200E2ב, 3ג');
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.answers).toEqual([0, 1, 2]);
  });

  it('supports up to 30 questions and rejects 31', () => {
    const thirty = Array.from({ length: 30 }, (_, i) => `${i + 1}${['א', 'ב', 'ג', 'ד'][i % 4]}`).join(', ');
    const ok30 = parseHebrewAnswerKey(thirty);
    expect(ok30.ok).toBe(true);
    if (ok30.ok) expect(ok30.answers).toHaveLength(30);

    const thirtyOne = `${thirty}, 31א`;
    const err31 = parseHebrewAnswerKey(thirtyOne);
    expect(err31.ok).toBe(false);
  });

  it('rejects missing question gaps, duplicates, and invalid letters with Hebrew errors', () => {
    const gap = parseHebrewAnswerKey('1א, 3ג');
    expect(gap.ok).toBe(false);
    if (!gap.ok) expect(gap.errorHe).toContain('2');

    const dup = parseHebrewAnswerKey('1א, 2ב, 2ג');
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.errorHe).toContain('2');

    const badChar = parseHebrewAnswerKey('1א, 2ה');
    expect(badChar.ok).toBe(false);

    const empty = parseHebrewAnswerKey('   ');
    expect(empty.ok).toBe(false);
  });

  it('round-trips compactKeyToAnswers and formatAnswerKey', () => {
    const answers = compactKeyToAnswers('3210');
    expect(answers).toEqual([3, 2, 1, 0]);
    expect(formatAnswerKey(answers)).toBe('1ד, 2ג, 3ב, 4א');
  });
});

describe('answer key draft helpers (unselected defaults & validation)', () => {
  it('initializes new drafts as null (never auto-filled with א)', () => {
    const draft = createEmptyAnswerDraft(10);
    expect(draft).toHaveLength(10);
    expect(draft.every((v) => v === null)).toBe(true);
    expect(isCompleteAnswerDraft(draft)).toBe(false);
    expect(getMissingQuestionNumbers(draft)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(formatPartialAnswerKey(draft)).toBe('');
  });

  it('resizes drafts upward with null for added questions and preserves existing answers', () => {
    const initial = [0, null, 2] as const;
    const grown = resizeAnswerDraft(initial, 5);
    expect(grown).toEqual([0, null, 2, null, null]);
    expect(getMissingQuestionNumbers(grown)).toEqual([2, 4, 5]);
    expect(formatPartialAnswerKey(grown)).toBe('1א, 3ג');

    const shrunk = resizeAnswerDraft(grown, 2);
    expect(shrunk).toEqual([0, null]);
  });

  it('formats Hebrew missing-question alerts for single, multiple, and multi-version keys', () => {
    expect(formatMissingQuestionsAlertHe([])).toBe('');
    expect(formatMissingQuestionsAlertHe([4])).toBe(
      'יש להשלים תשובה נכונה לשאלה 4 לפני ההדפסה'
    );
    expect(formatMissingQuestionsAlertHe([4, 7, 9])).toBe(
      'יש להשלים תשובה נכונה לשאלות: 4, 7, 9 לפני ההדפסה'
    );
    expect(formatMissingQuestionsAlertHe([2, 5], 'טור ב')).toBe(
      'טור ב — יש להשלים תשובה נכונה לשאלות: 2, 5 לפני ההדפסה'
    );
  });

  it('parses partial numbered keys with gaps as null while rejecting syntax errors', () => {
    const empty = parsePartialHebrewAnswerKey('   ');
    expect(empty.ok).toBe(true);
    if (empty.ok) {
      expect(empty.answers).toEqual([]);
      expect(empty.missingQuestions).toEqual([]);
    }

    const partial = parsePartialHebrewAnswerKey('1א, 3ג, 5ד');
    expect(partial.ok).toBe(true);
    if (partial.ok) {
      expect(partial.answers).toEqual([0, null, 2, null, 3]);
      expect(partial.missingQuestions).toEqual([2, 4]);
    }

    const complete = parsePartialHebrewAnswerKey('1א, 2ב, 3ג');
    expect(complete.ok).toBe(true);
    if (complete.ok) {
      expect(isCompleteAnswerDraft(complete.answers)).toBe(true);
      expect(complete.missingQuestions).toEqual([]);
    }

    const bad = parsePartialHebrewAnswerKey('1א, 2ה');
    expect(bad.ok).toBe(false);
  });
});
