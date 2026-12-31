import { describe, expect, it } from 'vitest';
import {
  AI_ANALYSIS_LEGEND,
  AI_ANALYSIS_PROMPT_HEADER,
  buildAiAnalysisExport,
  classifyStudentAnswer,
  computeScoreBands,
  type AiAnalysisSessionShape,
} from '../results/aiAnalysisExport';
import type { OptionIndex, QuestionStatus, StoredScanRecord } from '../shared/types';

function makeScan(
  overrides: Partial<StoredScanRecord> & {
    id: string;
    studentName: string;
    answers: (OptionIndex | null)[];
    scorePercent: number;
  }
): StoredScanRecord {
  const defaultStatuses: QuestionStatus[] = overrides.answers.map((a) =>
    a === null ? 'blank' : 'correct'
  );
  return {
    sessionSignature: 'secret-session-sig-999',
    normalizedStudentName: overrides.studentName.toLowerCase(),
    fromQrStudent: true,
    statuses: overrides.statuses ?? defaultStatuses,
    correctCount: overrides.correctCount ?? 0,
    totalCount: overrides.totalCount ?? overrides.answers.length,
    flaggedCount: overrides.flaggedCount ?? 0,
    overrideCount: overrides.overrideCount ?? 0,
    scannedAt: overrides.scannedAt ?? 1_700_000_000_000,
    updatedAt: overrides.updatedAt ?? 1_700_000_000_000,
    ...overrides,
  };
}

describe('AI Analysis Export Formatter', () => {
  it('returns empty string when there are 0 graded students', () => {
    const session: AiAnalysisSessionShape = {
      title: 'בוחן במתמטיקה',
      version: 'טור א',
      answerKey: '0123',
    };
    expect(buildAiAnalysisExport(session, [])).toBe('');
  });

  it('guarantees strict anonymity (zero student names, IDs, or record IDs in output)', () => {
    const session: AiAnalysisSessionShape = {
      title: 'בוחן בביולוגיה - תא',
      version: 'טור א',
      answerKey: '0123',
    };

    const records: StoredScanRecord[] = [
      makeScan({
        id: 'rec-secret-alpha',
        studentName: 'נועה ישראלי',
        studentId: '034567891',
        answers: [0, 1, 2, 3],
        scorePercent: 100,
      }),
      makeScan({
        id: 'rec-secret-beta',
        studentName: 'אבי כהן',
        studentId: '208991122',
        answers: [0, 0, 2, null],
        scorePercent: 50,
      }),
      makeScan({
        id: 'rec-secret-gamma',
        studentName: 'Dana Levi',
        studentId: '001122334',
        answers: [1, 1, 2, 3],
        scorePercent: 75,
      }),
    ];

    const output = buildAiAnalysisExport(session, records);

    // Exact 2-line prompt header & legend
    expect(output.startsWith(AI_ANALYSIS_PROMPT_HEADER)).toBe(true);
    expect(output).toContain(AI_ANALYSIS_LEGEND);

    // Strictly zero PII
    for (const forbidden of [
      'נועה',
      'ישראלי',
      'אבי',
      'כהן',
      'Dana',
      'Levi',
      '034567891',
      '208991122',
      '001122334',
      'rec-secret-alpha',
      'rec-secret-beta',
      'rec-secret-gamma',
      'secret-session-sig-999',
    ]) {
      expect(output).not.toContain(forbidden);
    }

    // Output must be identical regardless of input order or student names/IDs
    const renamedShuffled = [...records]
      .reverse()
      .map((r, i) => ({ ...r, studentName: `שם אחר ${i}`, studentId: `99999999${i}` }));
    expect(buildAiAnalysisExport(session, renamedShuffled)).toBe(output);
  });

  it('computes accurate summary stats (average, median, min-max, score bands) and omits column comparison for single-column quizzes', () => {
    const session: AiAnalysisSessionShape = {
      title: 'בוחן היסטוריה',
      version: 'טור א',
      answerKey: '012',
    };

    // Scores: 0, 54, 55, 69, 70, 84, 85, 100 -> count=8, sum=517, avg=64.6, median=(69+70)/2=69.5, range=0-100
    // Bands: 0-54: 2 | 55-69: 2 | 70-84: 2 | 85-100: 2
    const scores = [0, 54, 55, 69, 70, 84, 85, 100];
    const records = scores.map((score, i) =>
      makeScan({
        id: `s-${i}`,
        studentName: `תלמיד ${i + 1}`,
        answers: [0, 1, 2],
        scorePercent: score,
      })
    );

    expect(computeScoreBands(records)).toEqual({
      band0To54: 2,
      band55To69: 2,
      band70To84: 2,
      band85To100: 2,
      above100: 0,
    });

    const output = buildAiAnalysisExport(session, records);

    expect(output).toContain('בוחן: בוחן היסטוריה');
    expect(output).toContain('נבחנים: 8 | ממוצע: 64.6 | חציון: 69.5 | טווח: 0-100');
    expect(output).toContain('התפלגות ציונים: 0-54: 2 | 55-69: 2 | 70-84: 2 | 85-100: 2');
    expect(output).not.toContain('100+:');

    // Single-column quiz must omit multi-column comparison & raw טור column
    expect(output).not.toContain('השוואת טורים:');
    expect(output).toContain('מזהה | ציון | תשובות (ש1..ש3)');
    expect(output).toContain('S01 | 100 | א,ב,ג');
    expect(output).toContain('S08 | 0 | א,ב,ג');
  });

  it('tracks bonus scores above 100 cleanly in score bands', () => {
    const session: AiAnalysisSessionShape = {
      title: 'בוחן פיזיקה',
      version: '',
      answerKey: '01',
      questionWeights: [100, 10],
      bonusQuestions: [1],
    };

    const records = [
      makeScan({ id: '1', studentName: 'א', answers: [0, 1], scorePercent: 110 }),
      makeScan({ id: '2', studentName: 'ב', answers: [0, null], scorePercent: 100 }),
      makeScan({ id: '3', studentName: 'ג', answers: [1, 1], scorePercent: 10 }),
    ];

    const output = buildAiAnalysisExport(session, records);
    expect(output).toContain('נבחנים: 3 | ממוצע: 73.3 | חציון: 100 | טווח: 10-110');
    expect(output).toContain(
      'התפלגות ציונים: 0-54: 1 | 55-69: 0 | 70-84: 0 | 85-100: 1 | 100+: 1'
    );
  });

  it('includes per-column comparison and per-column distractor tables for multi-column quizzes', () => {
    const session: AiAnalysisSessionShape = {
      title: 'בוחן באלגברה',
      version: '2 טורים (א–ב)',
      answerKey: '01',
      answerKeys: ['01', '23'], // טור א': Q1=א, Q2=ב | טור ב': Q1=ג, Q2=ד
    };

    const records: StoredScanRecord[] = [
      makeScan({
        id: '1',
        studentName: 'יעל',
        detectedVersionIndex: 0,
        versionLabel: 'טור א',
        answers: [0, 1],
        scorePercent: 100,
      }),
      makeScan({
        id: '2',
        studentName: 'רון',
        detectedVersionIndex: 0,
        versionLabel: 'טור א',
        answers: [0, 0],
        scorePercent: 50,
      }),
      makeScan({
        id: '3',
        studentName: 'תמר',
        detectedVersionIndex: 1,
        versionLabel: 'טור ב',
        answers: [2, 0],
        scorePercent: 50,
      }),
      makeScan({
        id: '4',
        studentName: 'עידו',
        detectedVersionIndex: 1,
        versionLabel: 'טור ב',
        answers: [1, 0],
        scorePercent: 0,
      }),
    ];

    const output = buildAiAnalysisExport(session, records);

    // Overall summary: [100, 50, 50, 0] -> avg 50, median 50, range 0-100
    expect(output).toContain('נבחנים: 4 | ממוצע: 50 | חציון: 50 | טווח: 0-100');

    // Per-column comparison section included
    expect(output).toContain('השוואת טורים:');
    expect(output).toContain("- טור א': 2 נבחנים | ממוצע: 75 | חציון: 75 | טווח: 50-100");
    expect(output).toContain("- טור ב': 2 נבחנים | ממוצע: 25 | חציון: 25 | טווח: 0-50");

    // Separate per-column distractor tables using each column's own key
    expect(output).toContain("ניתוח שאלות ומסיחים - טור א' (2 נבחנים):");
    expect(output).toContain('1 | א | 100% | 2 | 0 | 0 | 0 | 0 | 0');
    expect(output).toContain('2 | ב | 50% | 1 | 1 | 0 | 0 | 0 | 0');

    expect(output).toContain("ניתוח שאלות ומסיחים - טור ב' (2 נבחנים):");
    expect(output).toContain('1 | ג | 50% | 0 | 1 | 1 | 0 | 0 | 0');
    expect(output).toContain('2 | ד | 0% | 2 | 0 | 0 | 0 | 0 | 0');

    // Raw data block includes column letter
    expect(output).toContain('מזהה | טור | ציון | תשובות (ש1..ש2)');
    expect(output).toContain('S01 | א | 100 | א,ב');
    expect(output).toContain('S02 | א | 50 | א,א');
    expect(output).toContain('S03 | ב | 50 | ג,א');
    expect(output).toContain('S04 | ב | 0 | ב,א');
  });

  it('clearly distinguishes blank (-) from multiple-mark (*) in both summary table and raw data', () => {
    const session: AiAnalysisSessionShape = {
      title: 'בוחן אזרחות',
      version: '',
      answerKey: '0123',
    };

    const records: StoredScanRecord[] = [
      makeScan({
        id: '1',
        studentName: 'תלמיד א',
        answers: [0, null, null, 3],
        statuses: ['correct', 'blank', 'uncertain', 'correct'],
        scorePercent: 50,
      }),
      makeScan({
        id: '2',
        studentName: 'תלמיד ב',
        answers: [null, 1, null, 2],
        statuses: ['uncertain', 'correct', 'blank', 'wrong'],
        scorePercent: 25,
      }),
      makeScan({
        id: '3',
        studentName: 'תלמיד ג',
        answers: [0, null, 2, null],
        statuses: ['correct', 'uncertain', 'correct', 'blank'],
        scorePercent: 50,
      }),
      makeScan({
        id: '4',
        studentName: 'תלמיד ד',
        answers: [1, 0, null, null],
        statuses: ['wrong', 'wrong', 'uncertain', 'uncertain'],
        scorePercent: 0,
      }),
    ];

    expect(classifyStudentAnswer(records[0]!, 1)).toEqual({ kind: 'blank' });
    expect(classifyStudentAnswer(records[0]!, 2)).toEqual({ kind: 'multiple' });
    expect(classifyStudentAnswer(records[0]!, 0)).toEqual({ kind: 'option', optionIndex: 0 });

    const output = buildAiAnalysisExport(session, records);

    // Table header (no exceptions => no הערות column)
    expect(output).toContain('שאלה | נכון | %הצלחה | א | ב | ג | ד | ריק | כפול');
    expect(output).not.toContain('| הערות');

    // Q1 (key א): א=2, ב=1, ג=0, ד=0, ריק=0, כפול=1 -> 50%
    expect(output).toContain('1 | א | 50% | 2 | 1 | 0 | 0 | 0 | 1');
    // Q2 (key ב): א=1, ב=1, ג=0, ד=0, ריק=1, כפול=1 -> 25%
    expect(output).toContain('2 | ב | 25% | 1 | 1 | 0 | 0 | 1 | 1');
    // Q3 (key ג): א=0, ב=0, ג=1, ד=0, ריק=1, כפול=2 -> 25%
    expect(output).toContain('3 | ג | 25% | 0 | 0 | 1 | 0 | 1 | 2');
    // Q4 (key ד): א=0, ב=0, ג=1, ד=1, ריק=1, כפול=1 -> 25%
    expect(output).toContain('4 | ד | 25% | 0 | 0 | 1 | 1 | 1 | 1');

    // Raw data rows preserve exact '-' vs '*' distinction
    expect(output).toContain(AI_ANALYSIS_LEGEND);
    expect(output).toContain('50 | א,-,*,ד');
    expect(output).toContain('50 | א,*,ג,-');
    expect(output).toContain('25 | *,ב,-,ג');
    expect(output).toContain('0 | ב,א,*,*');
  });

  it('explicitly annotates rubric exceptions (dropped, full credit, multi-answer, custom weight, bonus)', () => {
    const session: AiAnalysisSessionShape = {
      title: 'בוחן מדעים',
      version: '',
      answerKey: '01230',
      questionWeights: [10, 20, 20, 30, 10],
      bonusQuestions: [4],
      questionAdjustments: {
        0: {
          1: { mode: 'dropped' },
          2: { mode: 'full_credit' },
          3: { mode: 'normal', acceptedOptions: [2, 3], weight: 40 },
        },
      },
    };

    const records: StoredScanRecord[] = [
      makeScan({
        id: '1',
        studentName: 'נועה',
        answers: [0, 1, 0, 2, 0],
        statuses: ['correct', 'dropped', 'correct', 'correct', 'correct'],
        scorePercent: 114,
      }),
      makeScan({
        id: '2',
        studentName: 'איתי',
        answers: [1, 0, null, 3, null],
        statuses: ['wrong', 'dropped', 'correct', 'correct', 'blank'],
        scorePercent: 86,
      }),
    ];

    const output = buildAiAnalysisExport(session, records);

    expect(output).toContain('שאלה | נכון | %הצלחה | א | ב | ג | ד | ריק | כפול | הערות');
    // Q1: custom weight 10
    expect(output).toContain("1 | א | 50% | 1 | 1 | 0 | 0 | 0 | 0 | משקל 10 נק'");
    // Q2: dropped + weight 20
    expect(output).toContain("2 | — | — | 1 | 1 | 0 | 0 | 0 | 0 | בוטלה (לא נכללת בציון), משקל 20 נק'");
    // Q3: full credit to all -> 100% + weight 20
    expect(output).toContain("3 | ג | 100% | 1 | 0 | 0 | 0 | 1 | 0 | ניקוד מלא לכולם, משקל 20 נק'");
    // Q4: multi-answer ג/ד -> 100% + retroactive weight 40
    expect(output).toContain("4 | ג/ד | 100% | 0 | 0 | 1 | 1 | 0 | 0 | מספר תשובות נכונות (ג/ד), משקל 40 נק'");
    // Q5: bonus + weight 10
    expect(output).toContain("5 | א | 50% | 1 | 0 | 0 | 0 | 1 | 0 | בונוס, משקל 10 נק'");
  });

  it('annotates only the single adjusted question weight when remaining questions use default weight 1', () => {
    const session: AiAnalysisSessionShape = {
      title: 'בוחן לשון',
      version: '',
      answerKey: '0123',
      questionAdjustments: {
        0: {
          2: { mode: 'normal', weight: 2 },
        },
      },
    };

    const records = [
      makeScan({ id: '1', studentName: 'שיר', answers: [0, 1, 2, 3], scorePercent: 100 }),
    ];

    const output = buildAiAnalysisExport(session, records);
    expect(output).toContain('1 | א | 100% | 1 | 0 | 0 | 0 | 0 | 0 | —');
    expect(output).toContain('2 | ב | 100% | 0 | 1 | 0 | 0 | 0 | 0 | —');
    expect(output).toContain("3 | ג | 100% | 0 | 0 | 1 | 0 | 0 | 0 | משקל 2 נק'");
    expect(output).toContain('4 | ד | 100% | 0 | 0 | 0 | 1 | 0 | 0 | —');
  });
});
