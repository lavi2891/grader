import { describe, expect, it } from 'vitest';
import {
  WEAK_QUESTION_THRESHOLD_PERCENT,
  computeClassSummary,
  computeItemAnalysis,
  computeMultiVersionItemAnalysis,
  sortScanRecords,
} from '../results/analytics';
import {
  UTF8_BOM,
  buildClipboardTsv,
  buildExcelCsv,
  buildMashovCsv,
  escapeCsvField,
} from '../results/exportGrades';
import type { ClassRoster, OptionIndex, StoredScanRecord } from '../shared/types';

function makeRecord(
  id: string,
  studentName: string,
  answers: (OptionIndex | null)[],
  scorePercent: number,
  correctCount: number,
  scannedAt: number,
  extra?: Partial<Pick<StoredScanRecord, 'detectedVersionIndex' | 'versionLabel' | 'studentId'>>
): StoredScanRecord {
  return {
    id,
    sessionSignature: 'sig-1',
    studentName,
    normalizedStudentName: studentName.toLowerCase(),
    fromQrStudent: true,
    answers,
    statuses: answers.map((a) => (a === null ? 'blank' : 'correct')),
    correctCount,
    totalCount: answers.length,
    scorePercent,
    flaggedCount: 0,
    overrideCount: 0,
    scannedAt,
    updatedAt: scannedAt,
    ...extra,
  };
}

describe('Class analytics (KPIs, item/distractor breakdown, sorting)', () => {
  it('computes empty, odd, and even medians alongside average/min/max', () => {
    expect(computeClassSummary([])).toEqual({
      count: 0,
      average: null,
      median: null,
      min: null,
      max: null,
      flaggedScansCount: 0,
    });

    const odd = [
      makeRecord('1', 'גיל', [0, 1], 50, 1, 1000),
      makeRecord('2', 'אבי', [0, 1], 100, 2, 2000),
      makeRecord('3', 'דנה', [0, 1], 75, 1, 3000),
    ];
    const oddStats = computeClassSummary(odd);
    expect(oddStats.count).toBe(3);
    expect(oddStats.average).toBe(75);
    expect(oddStats.median).toBe(75);
    expect(oddStats.min).toBe(50);
    expect(oddStats.max).toBe(100);

    const even = [...odd, makeRecord('4', 'בני', [0, 1], 90, 2, 4000)];
    const evenStats = computeClassSummary(even);
    expect(evenStats.median).toBe(82.5);
  });

  it('computes per-question distractor percentages, top distractor, and <60% weak flag', () => {
    // Key: Q1=א(0), Q2=ב(1), Q3=ג(2)
    const records = [
      makeRecord('1', 'תלמיד 1', [0, 0, 2], 67, 2, 1000),
      makeRecord('2', 'תלמיד 2', [0, 0, 2], 67, 2, 2000),
      makeRecord('3', 'תלמיד 3', [0, 1, null], 67, 2, 3000),
      makeRecord('4', 'תלמיד 4', [1, 0, 2], 33, 1, 4000),
    ];

    const items = computeItemAnalysis('012', records);
    expect(WEAK_QUESTION_THRESHOLD_PERCENT).toBe(60);
    expect(items).toHaveLength(3);

    // Q1: 3/4 correct (75%) -> strong
    expect(items[0]?.correctPercent).toBe(75);
    expect(items[0]?.isWeak).toBe(false);
    expect(items[0]?.optionCounts).toEqual([3, 1, 0, 0]);
    expect(items[0]?.topDistractor).toEqual({ optionIndex: 1, count: 1, percent: 25 });

    // Q2: 1/4 correct (25%) -> weak (<60%), distractor א chosen by 3/4 (75%)
    expect(items[1]?.correctPercent).toBe(25);
    expect(items[1]?.isWeak).toBe(true);
    expect(items[1]?.optionCounts).toEqual([3, 1, 0, 0]);
    expect(items[1]?.topDistractor).toEqual({ optionIndex: 0, count: 3, percent: 75 });

    // Q3: 3/4 correct (75%), 1 blank (25%), no wrong distractor
    expect(items[2]?.correctPercent).toBe(75);
    expect(items[2]?.blankCount).toBe(1);
    expect(items[2]?.blankPercent).toBe(25);
    expect(items[2]?.topDistractor).toBeNull();
  });

  it('computes cross-version accuracy cleanly when versions have different keys', () => {
    // Q1 same key (0) in both versions; Q2 differs (1 in A, 2 in B)
    const keys = ['01', '02'];
    const records = [
      makeRecord('1', 'אבי', [0, 1], 100, 2, 1000, { detectedVersionIndex: 0, versionLabel: 'טור א' }),
      makeRecord('2', 'בני', [0, 2], 100, 2, 2000, { detectedVersionIndex: 1, versionLabel: 'טור ב' }),
      makeRecord('3', 'גיל', [1, 0], 0, 0, 3000, { detectedVersionIndex: 1, versionLabel: 'טור ב' }),
    ];

    const allItems = computeMultiVersionItemAnalysis(keys, records);
    // Q1: 2/3 correct (67%), shared key = 0, topDistractor = 1
    expect(allItems[0]?.correctOption).toBe(0);
    expect(allItems[0]?.correctPercent).toBe(67);
    expect(allItems[0]?.topDistractor).toEqual({ optionIndex: 1, count: 1, percent: 33 });

    // Q2: 2/3 correct (67%), differing keys -> correctOption=null, topDistractor=null
    expect(allItems[1]?.correctOption).toBeNull();
    expect(allItems[1]?.correctPercent).toBe(67);
    expect(allItems[1]?.topDistractor).toBeNull();

    // Filtering specifically to טור ב yields exact distractor stats against keys[1]
    const verBOnly = computeItemAnalysis(
      keys[1]!,
      records.filter((r) => r.detectedVersionIndex === 1)
    );
    expect(verBOnly[1]?.correctOption).toBe(2);
    expect(verBOnly[1]?.correctPercent).toBe(50);
    expect(verBOnly[1]?.topDistractor).toEqual({ optionIndex: 0, count: 1, percent: 50 });
  });

  it('sorts records cleanly by Hebrew alphabetical order (א–ת) and by score', () => {
    const records = [
      makeRecord('1', 'נועה', [0], 80, 1, 1000),
      makeRecord('2', 'אבי', [0], 100, 1, 2000),
      makeRecord('3', 'גיל', [0], 60, 1, 3000),
    ];

    expect(sortScanRecords(records, 'name_asc').map((r) => r.studentName)).toEqual([
      'אבי',
      'גיל',
      'נועה',
    ]);
    expect(sortScanRecords(records, 'score_desc').map((r) => r.scorePercent)).toEqual([100, 80, 60]);
    expect(sortScanRecords(records, 'score_asc').map((r) => r.scorePercent)).toEqual([60, 80, 100]);
  });
});

describe('Excel UTF-8 BOM CSV, Mashov CSV preset, & TSV clipboard export', () => {
  it('prepends UTF-8 BOM, maps Hebrew answers, quotes commas, and neutralizes formula injection', () => {
    const records = [
      makeRecord('1', 'ישראלי, נועה', [0, 1, null, 3], 75, 3, Date.UTC(2026, 4, 1, 9, 30)),
      makeRecord('2', '=SUM(A1:A2)', [2, 2, 2, 2], 25, 1, Date.UTC(2026, 4, 1, 9, 35)),
    ];

    const csv = buildExcelCsv({ answerKey: '0123' }, records);
    expect(csv.startsWith(UTF8_BOM)).toBe(true);

    const lines = csv.slice(1).trim().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('שם תלמיד/ה,ציון,תשובות נכונות,סה״כ שאלות,זמן סריקה,ש1,ש2,ש3,ש4');
    expect(lines[1]).toContain('"ישראלי, נועה",75,3,4,');
    expect(lines[1]?.endsWith(',א,ב,ריק,ד')).toBe(true);
    expect(lines[2]).toContain("'=SUM(A1:A2),25,1,4,");

    expect(escapeCsvField('+1234')).toBe("'+1234");
    expect(escapeCsvField('a"b')).toBe('"a""b"');
  });

  it('builds clean tab-separated clipboard output for Excel / Google Sheets / Mashov', () => {
    const records = [
      makeRecord('1', 'דנה\tלוי', [0, null], 50, 1, 1000),
    ];

    const tsv = buildClipboardTsv({ answerKey: '01' }, records);
    const lines = tsv.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('שם תלמיד/ה\tציון\tתשובות נכונות\tסה״כ שאלות\tש1\tש2');
    expect(lines[1]).toBe('דנה לוי\t50\t1\t2\tא\tריק');
  });

  it('includes a "טור" column in CSV and TSV exports only for multi-version sessions', () => {
    const records = [
      makeRecord('1', 'נועה ישראלי', [0, 1], 100, 2, Date.UTC(2026, 4, 1, 9, 30), {
        detectedVersionIndex: 1,
        versionLabel: 'טור ב',
      }),
    ];

    const multiSession = { answerKey: '01', answerKeys: ['01', '10'] };
    const csvLines = buildExcelCsv(multiSession, records).slice(1).trim().split('\r\n');
    expect(csvLines[0]).toBe('שם תלמיד/ה,טור,ציון,תשובות נכונות,סה״כ שאלות,זמן סריקה,ש1,ש2');
    expect(csvLines[1]).toContain('נועה ישראלי,טור ב,100,2,2,');

    const tsvLines = buildClipboardTsv(multiSession, records).split('\n');
    expect(tsvLines[0]).toBe('שם תלמיד/ה\tטור\tציון\tתשובות נכונות\tסה״כ שאלות\tש1\tש2');
    expect(tsvLines[1]).toBe('נועה ישראלי\tטור ב\t100\t2\t2\tא\tב');
  });

  it('updates item/distractor stats for dropped, full_credit, and multi-answer adjustments', () => {
    // Key: Q1=א(0), Q2=ב(1), Q3=ג(2)
    const records = [
      makeRecord('1', 'תלמיד 1', [0, 0, 1], 33, 1, 1000),
      makeRecord('2', 'תלמיד 2', [2, 1, null], 33, 1, 2000),
      makeRecord('3', 'תלמיד 3', [2, 0, 0], 0, 0, 3000),
      makeRecord('4', 'תלמיד 4', [1, 0, 2], 25, 1, 4000),
    ];

    // Q1 accepts א(0) and ג(2); Q2 dropped; Q3 full_credit
    const items = computeItemAnalysis('012', records, {
      versionAdjustments: {
        0: { mode: 'normal', acceptedOptions: [0, 2] },
        1: { mode: 'dropped' },
        2: { mode: 'full_credit' },
      },
    });

    // Q1: א(1) + ג(2) = 3/4 correct (75%) -> strong; topDistractor = ב(1) with 25% (skips both א and ג!)
    expect(items[0]?.acceptedOptions).toEqual([0, 2]);
    expect(items[0]?.correctCount).toBe(3);
    expect(items[0]?.correctPercent).toBe(75);
    expect(items[0]?.isWeak).toBe(false);
    expect(items[0]?.topDistractor).toEqual({ optionIndex: 1, count: 1, percent: 25 });

    // Q2: dropped -> not weak, no distractor, raw distribution preserved
    expect(items[1]?.adjustmentMode).toBe('dropped');
    expect(items[1]?.isWeak).toBe(false);
    expect(items[1]?.topDistractor).toBeNull();
    expect(items[1]?.optionCounts).toEqual([3, 1, 0, 0]);

    // Q3: full_credit -> 100%, not weak, no distractor
    expect(items[2]?.adjustmentMode).toBe('full_credit');
    expect(items[2]?.correctCount).toBe(4);
    expect(items[2]?.correctPercent).toBe(100);
    expect(items[2]?.isWeak).toBe(false);
    expect(items[2]?.topDistractor).toBeNull();
  });

  it('includes נקודות and מקסימום בסיס columns in CSV/TSV when custom weights or bonus are active', () => {
    const rec: StoredScanRecord = {
      ...makeRecord('1', 'נועה ישראלי', [0, 1, 2], 110, 3, Date.UTC(2026, 4, 1, 9, 30)),
      earnedPoints: 110,
      baseMaxPoints: 100,
      bonusMaxPoints: 10,
    };

    const weightedSession = {
      answerKey: '012',
      questionWeights: [50, 50, 10],
      bonusQuestions: [2],
    };

    const csvLines = buildExcelCsv(weightedSession, [rec]).slice(1).trim().split('\r\n');
    expect(csvLines[0]).toBe(
      'שם תלמיד/ה,ציון,נקודות,מקסימום בסיס,תשובות נכונות,סה״כ שאלות,זמן סריקה,ש1,ש2,ש3'
    );
    expect(csvLines[1]).toContain('נועה ישראלי,110,110,100,3,3,');

    const tsvLines = buildClipboardTsv(weightedSession, [rec]).split('\n');
    expect(tsvLines[0]).toBe(
      'שם תלמיד/ה\tציון\tנקודות\tמקסימום בסיס\tתשובות נכונות\tסה״כ שאלות\tש1\tש2\tש3'
    );
    expect(tsvLines[1]).toBe('נועה ישראלי\t110\t110\t100\t3\t3\tא\tב\tג');
  });

  it('builds a Mashov UTF-8 BOM CSV sorted alphabetically with leading-zero ת.ז. and safe roster fallback', () => {
    const records = [
      // Scanned with studentId directly in QR (leading zero)
      makeRecord('1', 'נועה ישראלי', [0, 1], 95, 2, 1000, { studentId: '034567891' }),
      // Older sheet without studentId -> resolved uniquely from local ClassRoster
      makeRecord('2', 'אבי כהן', [0, 1], 88, 2, 2000),
      // Older sheet without studentId, but TWO students share "דנה לוי" in roster -> stays blank (no misattribution)
      makeRecord('3', 'דנה לוי', [0, 0], 70, 1, 3000),
      // Unknown student not in any roster -> stays blank
      makeRecord('4', 'גיל שרון', [0, 1], 100, 2, 4000),
      // Second "נועה ישראלי" with distinct QR studentId (double leading zero)
      makeRecord('5', 'נועה ישראלי', [0, 0], 60, 1, 5000, { studentId: '001234567' }),
    ];

    const rosters: ClassRoster[] = [
      {
        id: 'r-1',
        name: 'ח׳2',
        students: [
          { name: 'אבי כהן', studentId: '012345678' },
          { name: 'דנה לוי', studentId: '099999991' },
          { name: 'דנה לוי', studentId: '099999992' },
        ],
        createdAt: 100,
        updatedAt: 200,
      },
    ];

    const csv = buildMashovCsv(records, rosters);
    expect(csv.startsWith(UTF8_BOM)).toBe(true);
    expect(csv.endsWith('\r\n')).toBe(true);

    const lines = csv.slice(1).trim().split('\r\n');
    expect(lines).toEqual([
      'ת.ז.,שם תלמיד/ה,ציון',
      '012345678,אבי כהן,88',
      ',גיל שרון,100',
      ',דנה לוי,70',
      '001234567,נועה ישראלי,60',
      '034567891,נועה ישראלי,95',
    ]);

    // Full Excel CSV also includes ת.ז. column when any record has studentId, preserving leading zeros
    const excelLines = buildExcelCsv({ answerKey: '01' }, [records[0]!])
      .slice(1)
      .trim()
      .split('\r\n');
    expect(excelLines[0]).toBe('שם תלמיד/ה,ת.ז.,ציון,תשובות נכונות,סה״כ שאלות,זמן סריקה,ש1,ש2');
    expect(excelLines[1]).toContain('נועה ישראלי,034567891,95,2,2,');
  });
});
