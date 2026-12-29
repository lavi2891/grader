import { describe, expect, it } from 'vitest';
import {
  SAME_SHEET_DEBOUNCE_DEFAULTS,
  buildSheetFingerprint,
  createBatchReadErrorItem,
  processScanForBatch,
  shouldSuppressSameSheet,
} from '../scanner/batchQueue';
import type {
  BubbleScore,
  OptionIndex,
  QrPayload,
  QuestionResult,
  ScanResult,
  VersionDetectionResult,
} from '../shared/types';
import { createMemoryStore } from '../storage/db';
import { computeQuizSignature } from '../storage/signature';

function makeDummyImageData(): ImageData {
  return {
    data: new Uint8ClampedArray(16),
    width: 2,
    height: 2,
    colorSpace: 'srgb',
  } as ImageData;
}

function makeBubbleScores(marked: OptionIndex | null, extraMarked?: OptionIndex): [
  BubbleScore,
  BubbleScore,
  BubbleScore,
  BubbleScore,
] {
  return ([0, 1, 2, 3] as OptionIndex[]).map((optIdx) => {
    const isMarked = optIdx === marked || optIdx === extraMarked;
    return {
      optionIndex: optIdx,
      fillScore: isMarked ? 0.72 : 0.01,
      innerMean: isMarked ? 55 : 242,
      bgMean: 245,
      darkFraction: isMarked ? 0.75 : 0.0,
    };
  }) as [BubbleScore, BubbleScore, BubbleScore, BubbleScore];
}

function makeSyntheticScan(options: {
  payload: QrPayload;
  rawQrText?: string;
  answers: (OptionIndex | null)[];
  flaggedIndices?: number[];
  versionDetection?: VersionDetectionResult;
  versionNeedsReview?: boolean;
}): ScanResult {
  const key = options.payload.ks
    ? (options.payload.ks[options.versionDetection?.detectedVersionIndex ?? 0] ??
        options.payload.ks[0]!)
    : options.payload.k!;
  const flaggedSet = new Set(options.flaggedIndices ?? []);

  const questions: QuestionResult[] = options.answers.map((ans, idx) => {
    const correctOption = Number(key[idx]!) as OptionIndex;
    const isFlagged = flaggedSet.has(idx);
    const status = isFlagged
      ? 'uncertain'
      : ans === null
        ? 'blank'
        : ans === correctOption
          ? 'correct'
          : 'wrong';
    const extraOpt = isFlagged ? (((ans ?? 0) + 1) % 4) as OptionIndex : undefined;
    return {
      questionNumber: idx + 1,
      questionIndex: idx,
      correctOption,
      detectedOption: isFlagged ? null : ans,
      status,
      needsReview: isFlagged,
      reviewReason: isFlagged ? 'multiple_marks' : undefined,
      reviewMessageHe: isFlagged ? `שאלה ${idx + 1} לבדיקה ידנית — זוהה סימון כפול` : undefined,
      bubbleScores: makeBubbleScores(ans, extraOpt),
    };
  });

  const correctCount = questions.filter((q) => q.status === 'correct').length;
  const flaggedCount = questions.filter((q) => q.needsReview).length;

  return {
    payload: options.payload,
    rawQrText: options.rawQrText,
    questions,
    correctCount,
    totalCount: questions.length,
    scorePercent: Math.round((correctCount / questions.length) * 100),
    flaggedCount,
    rotated180: false,
    warpedWidth: 2,
    warpedHeight: 2,
    warpedImageData: makeDummyImageData(),
    versionDetection: options.versionDetection,
    versionNeedsReview: options.versionNeedsReview,
  };
}

describe('Batch scanning classification & exceptions routing', () => {
  it('auto-saves a clean named single-version sheet immediately to the store', async () => {
    const store = createMemoryStore();
    const scan = makeSyntheticScan({
      payload: { t: 'מבחן היסטוריה', k: '0123', s: 'נועה ישראלי' },
      rawQrText: 'GR1:CLEAN_NOA',
      answers: [0, 1, 2, 0], // 3/4 = 75
    });

    const outcome = await processScanForBatch(scan, store, { sourceLabel: 'noa.jpg' });
    expect(outcome.outcome).toBe('auto_saved');
    if (outcome.outcome !== 'auto_saved') return;

    expect(outcome.record.studentName).toBe('נועה ישראלי');
    expect(outcome.record.fromQrStudent).toBe(true);
    expect(outcome.record.correctCount).toBe(3);
    expect(outcome.record.scorePercent).toBe(75);

    const saved = await store.listScansForSession(outcome.sessionSignature);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.studentName).toBe('נועה ישראלי');
  });

  it('auto-saves a clean named multi-version sheet using the detected version key and honors session adjustments', async () => {
    const store = createMemoryStore();
    const payload: QrPayload = {
      t: 'מבחן פיזיקה',
      ks: ['0123', '3210'],
      s: 'יוסי כהן',
    };

    // Pre-seed a session retroactive adjustment on version 1 (טור ב): drop Q4 (index 3)
    const sig = computeQuizSignature(payload);
    await store.saveScan({
      payload: { ...payload, s: 'דנה לוי' },
      studentName: 'דנה לוי',
      fromQrStudent: true,
      detectedVersionIndex: 1,
      versionLabel: 'טור ב',
      answers: [3, 2, 1, 0],
      statuses: ['correct', 'correct', 'correct', 'correct'],
      correctCount: 4,
      totalCount: 4,
      scorePercent: 100,
      flaggedCount: 0,
      overrideCount: 0,
    });
    await store.updateSessionAdjustments(sig, {
      1: { 3: { mode: 'dropped' } },
    });

    const scan = makeSyntheticScan({
      payload,
      answers: [3, 2, 1, 3], // Q1-Q3 match טור ב ('3210'); Q4 is dropped => 3/3 = 100%
      versionNeedsReview: false,
      versionDetection: {
        versionCount: 2,
        detectedVersionIndex: 1,
        needsReview: false,
        bubbleScores: makeBubbleScores(1),
      },
    });

    const outcome = await processScanForBatch(scan, store);
    expect(outcome.outcome).toBe('auto_saved');
    if (outcome.outcome !== 'auto_saved') return;

    expect(outcome.record.detectedVersionIndex).toBe(1);
    expect(outcome.record.versionLabel).toBe('טור ב');
    expect(outcome.record.correctCount).toBe(3);
    expect(outcome.record.totalCount).toBe(3);
    expect(outcome.record.scorePercent).toBe(100);
  });

  it('routes flagged bubbles to the exception queue without auto-saving', async () => {
    const store = createMemoryStore();
    const scan = makeSyntheticScan({
      payload: { t: 'בוחן מתמטיקה', k: '0123', s: 'תמר אברהם' },
      answers: [0, 1, 2, 3],
      flaggedIndices: [1, 3],
    });

    const outcome = await processScanForBatch(scan, store, { sourceLabel: 'tamar.jpg' });
    expect(outcome.outcome).toBe('exception');
    if (outcome.outcome !== 'exception') return;

    expect(outcome.item.reasons).toEqual(['flagged_bubbles']);
    expect(outcome.item.reasonLabelsHe).toEqual(['2 שאלות לבדיקה ידנית']);
    expect(outcome.item.sourceLabel).toBe('tamar.jpg');

    const saved = await store.listScansForSession(outcome.item.sessionSignature);
    expect(saved).toHaveLength(0);
  });

  it('routes missing/unclear version on multi-version sheets to the exception queue', async () => {
    const store = createMemoryStore();
    const scan = makeSyntheticScan({
      payload: { t: 'בוחן דו-טורי', ks: ['0123', '3210'], s: 'אורי לוי' },
      answers: [0, 1, 2, 3],
      versionNeedsReview: true,
      versionDetection: {
        versionCount: 2,
        detectedVersionIndex: null,
        needsReview: true,
        reviewReason: 'version_blank',
        reviewMessageHe: 'לא זוהה סימון טור על הדף — יש לבחור טור ידנית',
        bubbleScores: makeBubbleScores(null),
      },
    });

    const outcome = await processScanForBatch(scan, store);
    expect(outcome.outcome).toBe('exception');
    if (outcome.outcome !== 'exception') return;

    expect(outcome.item.reasons).toEqual(['version_needs_review']);
    expect(outcome.item.reasonLabelsHe).toEqual(['טור לא זוהה']);
    expect(await store.listScansForSession(outcome.item.sessionSignature)).toHaveLength(0);
  });

  it('routes unnamed sheets (missing QR student name) to the exception queue', async () => {
    const store = createMemoryStore();
    const scan = makeSyntheticScan({
      payload: { t: 'בוחן כללי', k: '0123' },
      answers: [0, 1, 2, 3],
    });

    const outcome = await processScanForBatch(scan, store);
    expect(outcome.outcome).toBe('exception');
    if (outcome.outcome !== 'exception') return;

    expect(outcome.item.reasons).toEqual(['missing_student_name']);
    expect(outcome.item.reasonLabelsHe).toEqual(['חסר שם תלמיד/ה']);
    expect(await store.listScansForSession(outcome.item.sessionSignature)).toHaveLength(0);
  });

  it('routes duplicate student scans to the exception queue with reference to existing record', async () => {
    const store = createMemoryStore();
    const firstScan = makeSyntheticScan({
      payload: { t: 'מבחן אנגלית', k: '0123', s: 'מיכל דוד' },
      rawQrText: 'GR1:MICHAL_1',
      answers: [0, 1, 2, 3],
    });

    const firstOutcome = await processScanForBatch(firstScan, store);
    expect(firstOutcome.outcome).toBe('auto_saved');

    // Second scan of same student in same quiz session -> must NOT overwrite or duplicate silently
    const secondScan = makeSyntheticScan({
      payload: { t: 'מבחן אנגלית', k: '0123', s: 'מיכל   דוד' },
      rawQrText: 'GR1:MICHAL_2',
      answers: [0, 1, 0, 0],
    });

    const secondOutcome = await processScanForBatch(secondScan, store);
    expect(secondOutcome.outcome).toBe('exception');
    if (secondOutcome.outcome !== 'exception') return;

    expect(secondOutcome.item.reasons).toEqual(['duplicate_student']);
    expect(secondOutcome.item.reasonLabelsHe).toEqual(['תלמיד/ה כבר נסרק/ה']);
    expect(secondOutcome.item.duplicateExistingRecord?.studentName).toBe('מיכל דוד');

    const saved = await store.listScansForSession(secondOutcome.item.sessionSignature);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.scorePercent).toBe(100);
  });

  it('auto-saves two same-name students with distinct studentIds cleanly and flags duplicate only when studentId matches', async () => {
    const store = createMemoryStore();
    const studentA = makeSyntheticScan({
      payload: { t: 'מבחן אנגלית', k: '0123', s: 'נועה ישראלי', id: '034567891' },
      rawQrText: 'GR1:NOA_ID_1',
      answers: [0, 1, 2, 3],
    });
    const studentB = makeSyntheticScan({
      payload: { t: 'מבחן אנגלית', k: '0123', s: 'נועה ישראלי', id: '009876543' },
      rawQrText: 'GR1:NOA_ID_2',
      answers: [0, 1, 2, 0],
    });

    const outcomeA = await processScanForBatch(studentA, store);
    expect(outcomeA.outcome).toBe('auto_saved');
    if (outcomeA.outcome !== 'auto_saved') return;
    expect(outcomeA.record.studentId).toBe('034567891');

    // Second student with identical name but distinct studentId auto-saves without duplicate alert
    const outcomeB = await processScanForBatch(studentB, store, {
      expectedSessionSignature: outcomeA.sessionSignature,
    });
    expect(outcomeB.outcome).toBe('auto_saved');
    if (outcomeB.outcome !== 'auto_saved') return;
    expect(outcomeB.record.studentId).toBe('009876543');

    const saved = await store.listScansForSession(outcomeA.sessionSignature);
    expect(saved).toHaveLength(2);
    expect(saved.map((r) => r.studentId)).toEqual(['034567891', '009876543']);

    // Re-scanning studentA (same studentId) DOES route to duplicate_student and references studentA
    const rescanA = makeSyntheticScan({
      payload: { t: 'מבחן אנגלית', k: '0123', s: 'נועה ישראלי', id: '034567891' },
      rawQrText: 'GR1:NOA_ID_1_RESCAN',
      answers: [0, 0, 0, 0],
    });
    const outcomeRescan = await processScanForBatch(rescanA, store, {
      expectedSessionSignature: outcomeA.sessionSignature,
    });
    expect(outcomeRescan.outcome).toBe('exception');
    if (outcomeRescan.outcome !== 'exception') return;
    expect(outcomeRescan.item.reasons).toEqual(['duplicate_student']);
    expect(outcomeRescan.item.duplicateExistingRecord?.id).toBe(outcomeA.record.id);
    expect(outcomeRescan.item.duplicateExistingRecord?.studentId).toBe('034567891');

    // Fallback fingerprints without rawQrText distinguish same-name students by studentId
    const fpA = buildSheetFingerprint({ ...studentA, rawQrText: undefined });
    const fpB = buildSheetFingerprint({ ...studentB, rawQrText: undefined });
    expect(fpA).not.toBe(fpB);
  });

  it('routes sheets with any blank active question to manual review without auto-saving', async () => {
    const store = createMemoryStore();
    const scan = makeSyntheticScan({
      payload: { t: 'מבחן ביולוגיה', k: '0123', s: 'עומר שרון' },
      answers: [0, null, 2, 3], // Q2 is blank (unanswered or missed faint/thin mark)
    });

    const outcome = await processScanForBatch(scan, store, { sourceLabel: 'omer.jpg' });
    expect(outcome.outcome).toBe('exception');
    if (outcome.outcome !== 'exception') return;

    expect(outcome.item.reasons).toEqual(['blank_questions']);
    expect(outcome.item.reasonLabelsHe).toEqual(['שאלה אחת ללא סימון']);
    expect(await store.listScansForSession(outcome.item.sessionSignature)).toHaveLength(0);

    // Two blank active questions produce plural Hebrew label
    const twoBlankScan = makeSyntheticScan({
      payload: { t: 'מבחן ביולוגיה', k: '0123', s: 'עומר שרון' },
      answers: [null, 1, null, 3],
    });
    const twoBlankOutcome = await processScanForBatch(twoBlankScan, store);
    expect(twoBlankOutcome.outcome).toBe('exception');
    if (twoBlankOutcome.outcome !== 'exception') return;
    expect(twoBlankOutcome.item.reasons).toEqual(['blank_questions']);
    expect(twoBlankOutcome.item.reasonLabelsHe).toEqual(['2 שאלות ללא סימון']);
  });

  it('allows auto-save when a blank answer is on a retroactively dropped question (all active questions clearly marked)', async () => {
    const store = createMemoryStore();
    const payload: QrPayload = { t: 'מבחן כימיה', k: '0123', s: 'יעל בר' };
    const sig = computeQuizSignature(payload);

    // Seed session and retroactively drop Q2 (index 1)
    await store.saveScan({
      payload: { ...payload, s: 'רוני לוי' },
      studentName: 'רוני לוי',
      fromQrStudent: true,
      answers: [0, 1, 2, 3],
      statuses: ['correct', 'correct', 'correct', 'correct'],
      correctCount: 4,
      totalCount: 4,
      scorePercent: 100,
      flaggedCount: 0,
      overrideCount: 0,
    });
    await store.updateSessionAdjustments(sig, {
      0: { 1: { mode: 'dropped' } },
    });

    const scan = makeSyntheticScan({
      payload,
      answers: [0, null, 2, 0], // Q2 is dropped; Q1, Q3, Q4 all clearly marked
    });
    const outcome = await processScanForBatch(scan, store, {
      expectedSessionSignature: sig,
    });
    expect(outcome.outcome).toBe('auto_saved');
    if (outcome.outcome !== 'auto_saved') return;
    expect(outcome.record.correctCount).toBe(2);
    expect(outcome.record.totalCount).toBe(3);
  });

  it('routes a sheet from a different quiz/signature to manual review instead of silently auto-saving', async () => {
    const store = createMemoryStore();
    const activeBatchSig = computeQuizSignature({ t: 'מבחן מתמטיקה כיתה ח', k: '0123' });

    const straySheet = makeSyntheticScan({
      payload: { t: 'מבחן אנגלית כיתה ט', k: '3210', s: 'איתי מזרחי' },
      answers: [3, 2, 1, 0], // 100% clean sheet, but belongs to a different quiz!
    });

    const outcome = await processScanForBatch(straySheet, store, {
      expectedSessionSignature: activeBatchSig,
    });
    expect(outcome.outcome).toBe('exception');
    if (outcome.outcome !== 'exception') return;

    expect(outcome.item.reasons).toEqual(['quiz_mismatch']);
    expect(outcome.item.reasonLabelsHe).toEqual(['שייך למבחן אחר']);
    // Must NOT have silently saved under the stray quiz's session
    expect(await store.listScansForSession(outcome.item.sessionSignature)).toHaveLength(0);
  });

  it('wraps alignment/read failures cleanly into read_error queue items', () => {
    const err = new Error(
      'זוהתה אי-התאמה ביישור הדף (דף מקופל, עקום או פינה לא מדויקת) — יש ליישר את הדף על שולחן ולסרוק שוב.'
    );
    const item = createBatchReadErrorItem(err, 'sheet_07.jpg', 'blob:preview-7');

    expect(item.kind).toBe('read_error');
    expect(item.reasons).toEqual(['read_error']);
    expect(item.reasonLabelsHe).toEqual(['שגיאת קריאה / יישור']);
    expect(item.sourceLabel).toBe('sheet_07.jpg');
    expect(item.errorMessage).toContain('אי-התאמה ביישור הדף');
    expect(item.previewUrl).toBe('blob:preview-7');
  });
});

describe('Live batch same-sheet debounce & fingerprinting', () => {
  it('suppresses identical sheet within cooldown and while held motionless, but allows next student immediately', () => {
    const t0 = 10_000;
    const lastCapture = { fingerprint: 'GR1:SHEET_NOA', timestampMs: t0 };

    // 1. Same sheet 800ms later (within 2.5s cooldown) -> suppressed even if briefly cleared
    expect(
      shouldSuppressSameSheet({
        fingerprint: 'GR1:SHEET_NOA',
        nowMs: t0 + 800,
        lastCapture,
        sheetClearedSinceLastCapture: true,
      })
    ).toBe(true);

    // 2. Same sheet 3.5s later STILL sitting under camera (never cleared) -> suppressed up to 6s stickyHoldMs
    expect(
      shouldSuppressSameSheet({
        fingerprint: 'GR1:SHEET_NOA',
        nowMs: t0 + SAME_SHEET_DEBOUNCE_DEFAULTS.cooldownMs + 1000,
        lastCapture,
        sheetClearedSinceLastCapture: false,
      })
    ).toBe(true);

    // 3. Same sheet removed (cleared) and placed back after cooldown -> allowed
    expect(
      shouldSuppressSameSheet({
        fingerprint: 'GR1:SHEET_NOA',
        nowMs: t0 + SAME_SHEET_DEBOUNCE_DEFAULTS.cooldownMs + 100,
        lastCapture,
        sheetClearedSinceLastCapture: true,
      })
    ).toBe(false);

    // 4. Same sheet held past stickyHoldMs (6s) -> allowed if teacher intentionally re-scans
    expect(
      shouldSuppressSameSheet({
        fingerprint: 'GR1:SHEET_NOA',
        nowMs: t0 + SAME_SHEET_DEBOUNCE_DEFAULTS.stickyHoldMs + 100,
        lastCapture,
        sheetClearedSinceLastCapture: false,
      })
    ).toBe(false);

    // 5. Different student's sheet just 150ms later -> NEVER suppressed (fast stack scanning)
    expect(
      shouldSuppressSameSheet({
        fingerprint: 'GR1:SHEET_YOSSI',
        nowMs: t0 + 150,
        lastCapture,
        sheetClearedSinceLastCapture: false,
      })
    ).toBe(false);
  });

  it('uses a shorter 1.5s cooldown without 6s sticky hold for generic (unnamed) sheets', () => {
    const t0 = 20_000;
    const lastGeneric = {
      fingerprint: 'GR1:GENERIC_QUIZ_QR',
      timestampMs: t0,
      isGenericSheet: true,
    };

    // Within 1.5s generic cooldown -> suppressed
    expect(
      shouldSuppressSameSheet({
        fingerprint: 'GR1:GENERIC_QUIZ_QR',
        nowMs: t0 + SAME_SHEET_DEBOUNCE_DEFAULTS.genericCooldownMs - 200,
        lastCapture: lastGeneric,
        sheetClearedSinceLastCapture: false,
      })
    ).toBe(true);

    // Just past 1.5s (even without clearing the viewfinder!) -> allowed so consecutive generic sheets aren't blocked
    expect(
      shouldSuppressSameSheet({
        fingerprint: 'GR1:GENERIC_QUIZ_QR',
        nowMs: t0 + SAME_SHEET_DEBOUNCE_DEFAULTS.genericCooldownMs + 50,
        lastCapture: lastGeneric,
        sheetClearedSinceLastCapture: false,
      })
    ).toBe(false);
  });

  it('builds distinct sheet fingerprints preferring rawQrText and falling back cleanly', () => {
    const withRaw = makeSyntheticScan({
      payload: { t: 'בוחן', k: '0123', s: 'נועה' },
      rawQrText: 'GR1:UNIQUE_IV_1',
      answers: [0, 1, 2, 3],
    });
    expect(buildSheetFingerprint(withRaw)).toBe('GR1:UNIQUE_IV_1');

    const unnamedA = makeSyntheticScan({
      payload: { t: 'בוחן', k: '0123' },
      answers: [0, 1, 2, 3],
    });
    const unnamedB = makeSyntheticScan({
      payload: { t: 'בוחן', k: '0123' },
      answers: [0, 1, 2, 0],
    });
    expect(buildSheetFingerprint(unnamedA)).not.toBe(buildSheetFingerprint(unnamedB));
  });
});
