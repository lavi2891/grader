import { describe, expect, it } from 'vitest';
import { createMemoryStore } from '../storage/db';
import {
  computeQuizSignature,
  normalizeStudentName,
  parseStudentLines,
  recomputeScanGrading,
} from '../storage/signature';

describe('Storage signature & roster line helpers', () => {
  it('computes identical signatures for equivalent quiz metadata and distinct signatures for different versions/keys', () => {
    const sigA = computeQuizSignature({ t: ' מבחן במתמטיקה ', v: 'טור א', k: '0123' });
    const sigASame = computeQuizSignature({ t: 'מבחן במתמטיקה', v: ' טור א ', k: '0123' });
    const sigB = computeQuizSignature({ t: 'מבחן במתמטיקה', v: 'טור ב', k: '0123' });
    const sigDifferentKey = computeQuizSignature({ t: 'מבחן במתמטיקה', v: 'טור א', k: '0122' });

    expect(sigA).toBe(sigASame);
    expect(sigA).not.toBe(sigB);
    expect(sigA).not.toBe(sigDifferentKey);
  });

  it('parses pasted Excel/Mashov student lines, collapses tabs, skips blank lines, and flags duplicates', () => {
    const raw = `
      נועה\tישראלי
      
      יוסי כהן
      דנה   לוי
      נועה ישראלי
    `;
    const parsed = parseStudentLines(raw);
    expect(parsed.students).toEqual(['נועה ישראלי', 'יוסי כהן', 'דנה לוי', 'נועה ישראלי']);
    expect(parsed.duplicateNames).toEqual(['נועה ישראלי']);
    expect(normalizeStudentName('  נועה   ישראלי ')).toBe('נועה ישראלי');
  });

  it('recomputes scan grading accurately after manual edits', () => {
    const graded = recomputeScanGrading('0123', [0, 2, null, 3]);
    expect(graded.statuses).toEqual(['correct', 'wrong', 'blank', 'correct']);
    expect(graded.correctCount).toBe(2);
    expect(graded.totalCount).toBe(4);
    expect(graded.scorePercent).toBe(50);
  });
});

describe('GraderStore (rosters, sessions, scans, duplicate guard)', () => {
  it('supports class roster CRUD', async () => {
    const store = createMemoryStore();
    const created = await store.saveRoster({
      name: 'ח׳2 — מתמטיקה',
      students: ['נועה ישראלי', 'יוסי כהן', 'דנה לוי'],
    });
    expect(created.id).toBeTruthy();

    const updated = await store.saveRoster({
      id: created.id,
      name: 'ח׳2 — מתמטיקה מואץ',
      students: ['נועה ישראלי', 'יוסי כהן'],
    });
    expect(updated.id).toBe(created.id);
    expect(updated.students).toHaveLength(2);

    const list = await store.listRosters();
    expect(list).toHaveLength(1);
    expect(list[0]?.name).toBe('ח׳2 — מתמטיקה מואץ');

    await store.deleteRoster(created.id);
    expect(await store.listRosters()).toHaveLength(0);
  });

  it('groups scans by quiz signature, detects duplicates, supports replace vs separate, and cascades delete', async () => {
    const store = createMemoryStore();
    const payload = {
      t: 'מבחן במדעים',
      v: 'טור א',
      k: '0123',
      u: 'https://drive.google.com/file/d/1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW/view',
      s: 'נועה ישראלי',
    };

    const first = await store.saveScan({
      payload,
      studentName: 'נועה ישראלי',
      fromQrStudent: true,
      answers: [0, 1, 2, 0],
      statuses: ['correct', 'correct', 'correct', 'wrong'],
      correctCount: 3,
      totalCount: 4,
      scorePercent: 75,
      flaggedCount: 0,
      overrideCount: 0,
    });

    // Duplicate detection by normalized name
    const dupes = await store.findDuplicateScans(first.session.signature, '  נועה   ישראלי ');
    expect(dupes).toHaveLength(1);
    expect(dupes[0]?.id).toBe(first.record.id);

    // Replace existing record in-place
    const replaced = await store.saveScan({
      payload,
      studentName: 'נועה ישראלי',
      fromQrStudent: true,
      answers: [0, 1, 2, 3],
      statuses: ['correct', 'correct', 'correct', 'correct'],
      correctCount: 4,
      totalCount: 4,
      scorePercent: 100,
      flaggedCount: 0,
      overrideCount: 1,
      replaceRecordId: first.record.id,
    });
    expect(replaced.record.id).toBe(first.record.id);
    expect(replaced.record.scorePercent).toBe(100);

    // Save as separate record (no replaceRecordId)
    const separate = await store.saveScan({
      payload,
      studentName: 'נועה ישראלי',
      fromQrStudent: true,
      answers: [0, 0, 0, 0],
      statuses: ['correct', 'wrong', 'wrong', 'wrong'],
      correctCount: 1,
      totalCount: 4,
      scorePercent: 25,
      flaggedCount: 0,
      overrideCount: 0,
    });
    expect(separate.record.id).not.toBe(first.record.id);

    const scans = await store.listScansForSession(first.session.signature);
    expect(scans).toHaveLength(2);

    // Edit record name + answers recalculates score
    const edited = await store.updateScanRecord(separate.record.id, {
      studentName: 'נועה ישראלי (מועד ב׳)',
      answers: [0, 1, null, 3],
    });
    expect(edited.studentName).toBe('נועה ישראלי (מועד ב׳)');
    expect(edited.scorePercent).toBe(75);
    expect(edited.statuses).toEqual(['correct', 'correct', 'blank', 'correct']);

    // Session summary reflects updated average
    const summaries = await store.listSessions();
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.scanCount).toBe(2);
    expect(summaries[0]?.averageScore).toBe(88);

    // Cascade delete removes session and its scans
    await store.deleteSession(first.session.signature);
    expect(await store.listSessions()).toHaveLength(0);
    expect(await store.listScansForSession(first.session.signature)).toHaveLength(0);
  });

  it('groups all versions of a multi-version quiz into ONE unified QuizSession and regrades on version edit', async () => {
    const store = createMemoryStore();
    const multiPayload = {
      t: 'מבחן רב-טורי בגאוגרפיה',
      ks: ['0123', '3210', '1111'],
      us: [
        'https://drive.google.com/file/d/1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW/view',
        '',
        'https://docs.google.com/document/d/9Z8y7X6w5V4u3T2s1R0qPoNmLkJiHgFeD/edit',
      ],
    };

    const sig1 = computeQuizSignature(multiPayload);
    const sig2 = computeQuizSignature({ t: ' מבחן רב-טורי בגאוגרפיה ', ks: ['0123', '3210', '1111'] });
    const sigSingle = computeQuizSignature({ t: 'מבחן רב-טורי בגאוגרפיה', v: 'טור א', k: '0123' });
    expect(sig1).toBe(sig2);
    expect(sig1).not.toBe(sigSingle);

    // Save Student 1 on טור א (index 0) and Student 2 on טור ב (index 1)
    const scanA = await store.saveScan({
      payload: { ...multiPayload, s: 'נועה ישראלי' },
      studentName: 'נועה ישראלי',
      fromQrStudent: true,
      detectedVersionIndex: 0,
      versionLabel: 'טור א',
      answers: [0, 1, 2, 3],
      statuses: ['correct', 'correct', 'correct', 'correct'],
      correctCount: 4,
      totalCount: 4,
      scorePercent: 100,
      flaggedCount: 0,
      overrideCount: 0,
    });

    const scanB = await store.saveScan({
      payload: { ...multiPayload, s: 'יוסי כהן' },
      studentName: 'יוסי כהן',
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

    expect(scanA.session.signature).toBe(scanB.session.signature);
    expect(scanA.session.version).toBe('טורים א–ג');
    expect(scanA.session.answerKeys).toEqual(['0123', '3210', '1111']);
    expect(scanA.session.quizUrls).toEqual(multiPayload.us);
    expect(scanA.record.detectedVersionIndex).toBe(0);
    expect(scanA.record.versionLabel).toBe('טור א');
    expect(scanB.record.detectedVersionIndex).toBe(1);
    expect(scanB.record.versionLabel).toBe('טור ב');

    // Only ONE unified session exists
    const sessions = await store.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.scanCount).toBe(2);

    // Changing Student 2's version to טור ג ('1111') automatically regrades against ks[2]
    const updatedB = await store.updateScanRecord(scanB.record.id, {
      detectedVersionIndex: 2,
    });
    expect(updatedB.detectedVersionIndex).toBe(2);
    expect(updatedB.versionLabel).toBe('טור ג');
    expect(updatedB.correctCount).toBe(1); // only Q3 ('1') matches '1111'
    expect(updatedB.scorePercent).toBe(25);
  });

  it('persists retroactive question adjustments and immediately recalculates all scanned students across versions', async () => {
    const store = createMemoryStore();
    // Weighted + bonus single-version quiz: Q1..Q3 = 20, 30, 50 (baseMax=100), Q4 = 10 bonus
    const weightedPayload = {
      t: 'מבחן בפיזיקה',
      v: 'טור א',
      k: '0123',
      w: [20, 30, 50, 10],
      b: [3],
    };

    // Equal-weight signature vs weighted signature remain distinct; equal-weight stays unchanged
    expect(computeQuizSignature({ t: 'מבחן בפיזיקה', v: 'טור א', k: '0123' })).toBe(
      JSON.stringify(['מבחן בפיזיקה', 'טור א', '0123'])
    );
    expect(computeQuizSignature(weightedPayload)).not.toBe(
      computeQuizSignature({ t: 'מבחן בפיזיקה', v: 'טור א', k: '0123' })
    );

    const s1 = await store.saveScan({
      payload: weightedPayload,
      studentName: 'אבי',
      fromQrStudent: false,
      answers: [0, 2, 2, 3], // Q1 ok (20), Q2 wrong (marked ג=2), Q3 ok (50), Q4 bonus ok (10) -> 80/100
      statuses: ['correct', 'wrong', 'correct', 'correct'],
      correctCount: 3,
      totalCount: 4,
      scorePercent: 80,
      earnedPoints: 80,
      baseMaxPoints: 100,
      bonusMaxPoints: 10,
      flaggedCount: 0,
      overrideCount: 0,
    });

    const s2 = await store.saveScan({
      payload: weightedPayload,
      studentName: 'דנה',
      fromQrStudent: false,
      answers: [0, 1, null, 3], // Q1 ok (20), Q2 ok (30), Q3 blank (0), Q4 bonus ok (10) -> 60/100
      statuses: ['correct', 'correct', 'blank', 'correct'],
      correctCount: 3,
      totalCount: 4,
      scorePercent: 60,
      earnedPoints: 60,
      baseMaxPoints: 100,
      bonusMaxPoints: 10,
      flaggedCount: 0,
      overrideCount: 0,
    });

    const sig = s1.session.signature;
    expect(s1.session.questionWeights).toEqual([20, 30, 50, 10]);
    expect(s1.session.bonusQuestions).toEqual([3]);

    // 1. Accept both ב(1) and ג(2) on Q2 + give full credit on Q3
    // Now baseMax=100, bonusMax=10.
    // אבי: Q1(20) + Q2(30 via multi-answer ג) + Q3(50 via full_credit) + Q4(10 bonus) = 110 / 100 -> 110%
    // דנה: Q1(20) + Q2(30) + Q3(50 via full_credit even though blank!) + Q4(10 bonus) = 110 / 100 -> 110%
    const adj1 = await store.updateSessionAdjustments(sig, {
      0: {
        1: { mode: 'normal', acceptedOptions: [1, 2] },
        2: { mode: 'full_credit' },
      },
    });
    expect(adj1.records).toHaveLength(2);
    const avi1 = adj1.records.find((r) => r.id === s1.record.id)!;
    const dana1 = adj1.records.find((r) => r.id === s2.record.id)!;
    expect(avi1.scorePercent).toBe(110);
    expect(avi1.earnedPoints).toBe(110);
    expect(avi1.baseMaxPoints).toBe(100);
    expect(dana1.scorePercent).toBe(110);
    expect(dana1.statuses[2]).toBe('correct');

    // 2. Drop Q3 instead (baseMax becomes Q1=20 + Q2=30 = 50; bonus=10)
    // אבי: Q1(20) + Q2(30) + Q4(10) = 60 / 50 -> 120%, totalCount=3
    // דנה: Q1(20) + Q2(30) + Q4(10) = 60 / 50 -> 120%, statuses[2]='dropped'
    const adj2 = await store.updateSessionAdjustments(sig, {
      0: {
        1: { mode: 'normal', acceptedOptions: [1, 2] },
        2: { mode: 'dropped' },
      },
    });
    const dana2 = adj2.records.find((r) => r.id === s2.record.id)!;
    expect(dana2.statuses[2]).toBe('dropped');
    expect(dana2.totalCount).toBe(3);
    expect(dana2.baseMaxPoints).toBe(50);
    expect(dana2.earnedPoints).toBe(60);
    expect(dana2.scorePercent).toBe(120);

    // 3. Scanning a new student preserves existing session adjustments!
    const s3 = await store.saveScan({
      payload: weightedPayload,
      studentName: 'גיל',
      fromQrStudent: false,
      answers: [0, 2, 0, null],
      statuses: ['correct', 'correct', 'dropped', 'blank'],
      correctCount: 2,
      totalCount: 3,
      scorePercent: 100,
      earnedPoints: 50,
      baseMaxPoints: 50,
      bonusMaxPoints: 10,
      flaggedCount: 0,
      overrideCount: 0,
    });
    expect(s3.session.questionAdjustments).toEqual({
      0: {
        1: { mode: 'normal', acceptedOptions: [1, 2] },
        2: { mode: 'dropped' },
      },
    });

    // 4. Resetting all adjustments restores original QR weighted+bonus grading for all 3 students
    const reset = await store.updateSessionAdjustments(sig, undefined);
    expect(reset.session.questionAdjustments).toBeUndefined();
    const aviReset = reset.records.find((r) => r.id === s1.record.id)!;
    const danaReset = reset.records.find((r) => r.id === s2.record.id)!;
    expect(aviReset.scorePercent).toBe(80);
    expect(danaReset.scorePercent).toBe(60);
    expect(danaReset.statuses[2]).toBe('blank');
  });
});
