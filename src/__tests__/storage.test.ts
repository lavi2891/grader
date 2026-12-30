import { describe, expect, it } from 'vitest';
import {
  createMemoryStore,
  extractUniqueStudentsFromScans,
  isAnonymousStudentName,
  normalizeStoredRoster,
} from '../storage/db';
import {
  computeQuizSignature,
  formatStudentLines,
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

  it('parses single-column names, collapses first/last tab columns, skips blank lines, and flags duplicate names without IDs', () => {
    const raw = `
      נועה\tישראלי
      
      יוסי כהן
      דנה   לוי
      נועה ישראלי
    `;
    const parsed = parseStudentLines(raw);
    expect(parsed.students).toEqual([
      { name: 'נועה ישראלי' },
      { name: 'יוסי כהן' },
      { name: 'דנה לוי' },
      { name: 'נועה ישראלי' },
    ]);
    expect(parsed.duplicateNames).toEqual(['נועה ישראלי']);
    expect(normalizeStudentName('  נועה   ישראלי ')).toBe('נועה ישראלי');
  });

  it('parses two-column Mashov/Excel pastes in both orders (tab & comma), preserves leading zeros, and distinguishes same-name students with distinct IDs', () => {
    const raw = `
      נועה ישראלי\t034567891
      009876543\tנועה ישראלי
      יוסי כהן, 012345678
      000123456, דנה לוי
      055512345\tאיתי\tמזרחי
      "'044400011"\t"תמר בר"
    `;
    const parsed = parseStudentLines(raw);
    expect(parsed.students).toEqual([
      { name: 'נועה ישראלי', studentId: '034567891' },
      { name: 'נועה ישראלי', studentId: '009876543' },
      { name: 'יוסי כהן', studentId: '012345678' },
      { name: 'דנה לוי', studentId: '000123456' },
      { name: 'איתי מזרחי', studentId: '055512345' },
      { name: 'תמר בר', studentId: '044400011' },
    ]);
    // Both "נועה ישראלי" entries have distinct studentIds -> NOT flagged as ambiguous duplicates
    expect(parsed.duplicateNames).toEqual([]);

    // Round-trip through formatStudentLines preserves leading zeros and names
    const formatted = formatStudentLines(parsed.students);
    expect(parseStudentLines(formatted)).toEqual(parsed);
  });

  it('flags duplicate names when any same-named student is missing a studentId or shares the same studentId', () => {
    // One with ID, one without ID -> ambiguous
    const mixed = parseStudentLines('נועה ישראלי\t034567891\nנועה ישראלי');
    expect(mixed.duplicateNames).toEqual(['נועה ישראלי']);

    // Same name + identical studentId -> duplicate
    const sameId = parseStudentLines('נועה ישראלי\t034567891\nנועה ישראלי\t034567891');
    expect(sameId.duplicateNames).toEqual(['נועה ישראלי']);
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
  it('supports structured class roster CRUD and remains 100% backward compatible with legacy string[] rosters', async () => {
    const store = createMemoryStore();
    // Legacy string[] input accepted and upgraded cleanly to RosterStudent[]
    const created = await store.saveRoster({
      name: 'ח׳2 — מתמטיקה',
      students: ['נועה ישראלי', 'יוסי כהן', 'דנה לוי'],
    });
    expect(created.id).toBeTruthy();
    expect(created.students).toEqual([
      { name: 'נועה ישראלי' },
      { name: 'יוסי כהן' },
      { name: 'דנה לוי' },
    ]);

    // Legacy IndexedDB raw record with string[] normalizes transparently
    const legacyNormalized = normalizeStoredRoster({
      id: 'legacy-1',
      name: 'ט׳1',
      students: ['  נועה   ישראלי ', 'יוסי כהן'],
      createdAt: 1000,
      updatedAt: 2000,
    });
    expect(legacyNormalized.students).toEqual([
      { name: 'נועה ישראלי' },
      { name: 'יוסי כהן' },
    ]);

    // Structured RosterStudent[] with leading-zero studentId persists cleanly
    const updated = await store.saveRoster({
      id: created.id,
      name: 'ח׳2 — מתמטיקה מואץ',
      students: [
        { name: 'נועה ישראלי', studentId: '034567891' },
        { name: 'נועה ישראלי', studentId: '009876543' },
      ],
    });
    expect(updated.id).toBe(created.id);
    expect(updated.students).toEqual([
      { name: 'נועה ישראלי', studentId: '034567891' },
      { name: 'נועה ישראלי', studentId: '009876543' },
    ]);

    const list = await store.listRosters();
    expect(list).toHaveLength(1);
    expect(list[0]?.name).toBe('ח׳2 — מתמטיקה מואץ');
    expect(list[0]?.students[0]?.studentId).toBe('034567891');

    await store.deleteRoster(created.id);
    expect(await store.listRosters()).toHaveLength(0);
  });

  it('keys duplicate-scan detection by studentId when present and falls back to studentName when absent', async () => {
    const store = createMemoryStore();
    const basePayload = { t: 'מבחן באזרחות', v: 'טור א', k: '0123' };

    const firstNoa = await store.saveScan({
      payload: { ...basePayload, s: 'נועה ישראלי', id: '034567891' },
      studentName: 'נועה ישראלי',
      studentId: '034567891',
      fromQrStudent: true,
      answers: [0, 1, 2, 3],
      statuses: ['correct', 'correct', 'correct', 'correct'],
      correctCount: 4,
      totalCount: 4,
      scorePercent: 100,
      flaggedCount: 0,
      overrideCount: 0,
    });
    expect(firstNoa.record.studentId).toBe('034567891');

    const sig = firstNoa.session.signature;

    // Different student with the EXACT same name and a different studentId -> NOT a duplicate
    expect(await store.findDuplicateScans(sig, 'נועה ישראלי', '009876543')).toEqual([]);

    // Same studentId -> duplicate match even if display name spacing differs
    const matchById = await store.findDuplicateScans(sig, 'נועה  ישראלי', '034567891');
    expect(matchById).toHaveLength(1);
    expect(matchById[0]?.id).toBe(firstNoa.record.id);

    // Save the second same-name student cleanly
    const secondNoa = await store.saveScan({
      payload: { ...basePayload, s: 'נועה ישראלי', id: '009876543' },
      studentName: 'נועה ישראלי',
      studentId: '009876543',
      fromQrStudent: true,
      answers: [0, 1, 0, 0],
      statuses: ['correct', 'correct', 'wrong', 'wrong'],
      correctCount: 2,
      totalCount: 4,
      scorePercent: 50,
      flaggedCount: 0,
      overrideCount: 0,
    });
    expect(secondNoa.record.studentId).toBe('009876543');

    // Without studentId -> falls back to normalized studentName matching
    const fallbackMatches = await store.findDuplicateScans(sig, 'נועה ישראלי');
    expect(fallbackMatches).toHaveLength(2);

    // Updating studentId on a stored scan record preserves leading zeros
    const patched = await store.updateScanRecord(secondNoa.record.id, {
      studentId: '000012345',
    });
    expect(patched.studentId).toBe('000012345');
  });

  it('stores optional quiz document links strictly as local metadata and hydrates QuizSession on scan', async () => {
    const store = createMemoryStore();
    const payload = { t: 'מבחן בתנ״ך', v: '', k: '0123', s: 'דנה לוי', id: '012345678' };
    const sig = computeQuizSignature(payload);

    await store.saveQuizLocalMetadata({
      signature: sig,
      quizUrl: 'https://drive.google.com/file/d/1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW/view',
    });

    const meta = await store.getQuizLocalMetadata(sig);
    expect(meta?.quizUrl).toBe(
      'https://drive.google.com/file/d/1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW/view'
    );

    const saved = await store.saveScan({
      payload,
      studentName: 'דנה לוי',
      studentId: '012345678',
      fromQrStudent: true,
      answers: [0, 1, 2, 3],
      statuses: ['correct', 'correct', 'correct', 'correct'],
      correctCount: 4,
      totalCount: 4,
      scorePercent: 100,
      flaggedCount: 0,
      overrideCount: 0,
    });

    expect(saved.session.quizUrl).toBe(
      'https://drive.google.com/file/d/1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW/view'
    );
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

  it('supports optional schoolYear on ClassRoster and links quizzes to a class archive without losing legacy quizzes on roster delete', async () => {
    const store = createMemoryStore();

    // Create class with optional schoolYear
    const cls = await store.saveRoster({
      name: 'ח׳2 — מתמטיקה',
      schoolYear: ' תשפ״ז ',
      students: [
        { name: 'נועה ישראלי', studentId: '034567891' },
        { name: 'יוסי כהן', studentId: '098765432' },
      ],
    });
    expect(cls.schoolYear).toBe('תשפ״ז');

    // Legacy roster without schoolYear remains 100% compatible
    const legacyRoster = normalizeStoredRoster({
      id: 'legacy-no-year',
      name: 'ט׳1',
      students: ['דנה לוי'],
      createdAt: 100,
      updatedAt: 200,
    });
    expect(legacyRoster.schoolYear).toBeUndefined();
    expect(legacyRoster.students).toEqual([{ name: 'דנה לוי' }]);

    // Link quiz via local metadata before scanning (as GeneratorView does)
    const quizPayload = { t: 'בוחן אלגברה', v: '', k: '0123' };
    const sig = computeQuizSignature(quizPayload);
    await store.saveQuizLocalMetadata({
      signature: sig,
      classId: cls.id,
      quizUrl: 'https://docs.google.com/document/d/1234567890abcdef/edit',
    });

    // Scanning hydrates both classId and quizUrl onto the QuizSession
    const saved = await store.saveScan({
      payload: { ...quizPayload, s: 'נועה ישראלי', id: '034567891' },
      studentName: 'נועה ישראלי',
      studentId: '034567891',
      fromQrStudent: true,
      answers: [0, 1, 2, 3],
      statuses: ['correct', 'correct', 'correct', 'correct'],
      correctCount: 4,
      totalCount: 4,
      scorePercent: 100,
      flaggedCount: 0,
      overrideCount: 0,
    });
    expect(saved.session.classId).toBe(cls.id);
    expect(saved.session.quizUrl).toBe('https://docs.google.com/document/d/1234567890abcdef/edit');

    // Unassigned / legacy quiz (no classId) stays accessible alongside linked quizzes
    const unassignedPayload = { t: 'מבחן היסטוריה ישן', v: 'טור א', k: '3210' };
    const unassigned = await store.saveScan({
      payload: unassignedPayload,
      studentName: 'דנה לוי',
      fromQrStudent: false,
      answers: [3, 2, 1, 0],
      statuses: ['correct', 'correct', 'correct', 'correct'],
      correctCount: 4,
      totalCount: 4,
      scorePercent: 100,
      flaggedCount: 0,
      overrideCount: 0,
    });
    expect(unassigned.session.classId).toBeUndefined();

    // Assign legacy quiz to class via updateSessionClass, preserving existing metadata
    const linked = await store.updateSessionClass(unassigned.session.signature, cls.id);
    expect(linked.classId).toBe(cls.id);

    // Unlink explicitly
    const unlinked = await store.updateSessionClass(unassigned.session.signature, null);
    expect(unlinked.classId).toBeUndefined();

    // Partial metadata update preserves quizUrl while keeping classId
    await store.saveQuizLocalMetadata({ signature: sig, classId: cls.id });
    const metaAfter = await store.getQuizLocalMetadata(sig);
    expect(metaAfter?.classId).toBe(cls.id);
    expect(metaAfter?.quizUrl).toBe('https://docs.google.com/document/d/1234567890abcdef/edit');

    // Deleting a class roster unlinks sessions cleanly without deleting any quiz or grades
    await store.deleteRoster(cls.id);
    expect(await store.listRosters()).toHaveLength(0);
    const sessionsAfterDelete = await store.listSessions();
    expect(sessionsAfterDelete).toHaveLength(2);
    expect(sessionsAfterDelete.every((s) => s.classId === undefined)).toBe(true);
    expect(await store.listScansForSession(sig)).toHaveLength(1);
  });

  it('round-trips full local JSON backup (rosters, class links, grades, adjustments) across merge, replace, validation, and clearAllData', async () => {
    const sourceStore = createMemoryStore();
    const cls = await sourceStore.saveRoster({
      name: 'י׳1 — פיזיקה',
      schoolYear: 'תשפ״ז',
      students: [
        { name: 'נועה ישראלי', studentId: '001234567' },
        { name: 'יוסי כהן', studentId: '098765432' },
      ],
    });

    const payload = { t: 'מבחן מכניקה', v: '', k: '0123' };
    const sig = computeQuizSignature(payload);
    await sourceStore.saveQuizLocalMetadata({
      signature: sig,
      classId: cls.id,
      quizUrl: 'https://drive.google.com/file/d/1A2b3C4d5E6f7G8h9I0j/view',
    });
    await sourceStore.saveScan({
      payload: { ...payload, s: 'נועה ישראלי', id: '001234567' },
      studentName: 'נועה ישראלי',
      studentId: '001234567',
      fromQrStudent: true,
      answers: [0, 1, 2, 0],
      statuses: ['correct', 'correct', 'correct', 'wrong'],
      correctCount: 3,
      totalCount: 4,
      scorePercent: 75,
      flaggedCount: 0,
      overrideCount: 0,
    });
    await sourceStore.updateSessionAdjustments(sig, {
      0: { 3: { mode: 'dropped' } },
    });

    const backup = await sourceStore.exportBackup();
    const serialized = JSON.stringify(backup);

    // Import into a second device (targetStore) that already has its own unrelated roster
    const targetStore = createMemoryStore();
    await targetStore.saveRoster({
      name: 'ז׳3 — אנגלית',
      students: [{ name: 'דנה לוי' }],
    });

    // Merge mode keeps existing roster AND imports source roster + linked quiz + adjusted scan
    const mergeSummary = await targetStore.importBackup(serialized, 'merge');
    expect(mergeSummary).toEqual({
      mode: 'merge',
      rostersCount: 1,
      sessionsCount: 1,
      scansCount: 1,
    });
    expect(await targetStore.listRosters()).toHaveLength(2);
    const mergedSessions = await targetStore.listSessions();
    expect(mergedSessions).toHaveLength(1);
    expect(mergedSessions[0]?.classId).toBe(cls.id);
    expect(mergedSessions[0]?.averageScore).toBe(100); // Q4 dropped -> 3/3 = 100
    expect(mergedSessions[0]?.questionAdjustments).toEqual({ 0: { 3: { mode: 'dropped' } } });
    const mergedScans = await targetStore.listScansForSession(sig);
    expect(mergedScans[0]?.studentId).toBe('001234567');

    // Replace mode wipes pre-existing target data and restores exact backup contents
    const replaceSummary = await targetStore.importBackup(serialized, 'replace');
    expect(replaceSummary.mode).toBe('replace');
    const replacedRosters = await targetStore.listRosters();
    expect(replacedRosters).toHaveLength(1);
    expect(replacedRosters[0]?.name).toBe('י׳1 — פיזיקה');
    expect(replacedRosters[0]?.schoolYear).toBe('תשפ״ז');

    // Malformed / invalid backups fail with clear errors and do not corrupt existing data
    await expect(targetStore.importBackup('not valid json')).rejects.toThrow();
    await expect(
      targetStore.importBackup({ format: 'wrong', version: 1, rosters: [], sessions: [], scans: [] })
    ).rejects.toThrow();
    expect(await targetStore.listRosters()).toHaveLength(1);

    // Unsafe URLs inside a hand-edited backup are stripped on import
    const tampered = {
      ...backup,
      sessions: backup.sessions.map((s) => ({ ...s, quizUrl: 'javascript:alert(1)' })),
      quizMetadata: backup.quizMetadata.map((m) => ({ ...m, quizUrl: 'javascript:alert(1)' })),
    };
    await targetStore.importBackup(tampered, 'replace');
    const sanitizedSession = await targetStore.getSession(sig);
    expect(sanitizedSession?.quizUrl).toBeUndefined();
    const sanitizedMeta = await targetStore.getQuizLocalMetadata(sig);
    expect(sanitizedMeta?.quizUrl).toBeUndefined();

    // Clear all local data wipes every store cleanly
    await targetStore.clearAllData();
    expect(await targetStore.listRosters()).toHaveLength(0);
    expect(await targetStore.listSessions()).toHaveLength(0);
    expect(await targetStore.getQuizLocalMetadata(sig)).toBeNull();
  });

  it('extracts and deduplicates unique students from quiz scans (studentId first, then normalized name, skipping empty/anonymous)', () => {
    // Anonymous & empty names are detected and skipped
    expect(isAnonymousStudentName('')).toBe(true);
    expect(isAnonymousStudentName('   ')).toBe(true);
    expect(isAnonymousStudentName('תלמיד #1')).toBe(true);
    expect(isAnonymousStudentName('תלמידה #12')).toBe(true);
    expect(isAnonymousStudentName('ללא שם')).toBe(true);
    expect(isAnonymousStudentName('תלמיד ללא שם')).toBe(true);
    expect(isAnonymousStudentName('אנונימי')).toBe(true);
    expect(isAnonymousStudentName('Anonymous')).toBe(true);
    expect(isAnonymousStudentName('Student #4')).toBe(true);
    expect(isAnonymousStudentName('---')).toBe(true);

    // Real student names are preserved
    expect(isAnonymousStudentName('נועה ישראלי')).toBe(false);
    expect(isAnonymousStudentName('דנה לוי')).toBe(false);
    expect(isAnonymousStudentName('Dana Levi')).toBe(false);

    const extracted = extractUniqueStudentsFromScans([
      // Empty & anonymous placeholders -> skipped
      { studentName: '   ' },
      { studentName: 'תלמיד #1' },
      { studentName: 'ללא שם' },
      { studentName: 'אנונימי' },
      { studentName: 'Anonymous' },
      // Two distinct students with identical name & distinct studentIds (leading zeros preserved)
      { studentName: 'נועה ישראלי', studentId: '034567891' },
      { studentName: 'נועה ישראלי', studentId: '009876543' },
      // Duplicate by studentId (even with different display spacing/spelling) -> deduplicated
      { studentName: 'נועה   ישראלי ', studentId: '034567891' },
      // Same student scanned first without ID, then with ID -> merged into single entry with ID
      { studentName: 'יוסי כהן' },
      { studentName: '  יוסי   כהן ', studentId: '012345678' },
      // Same student scanned first with ID, then without ID -> kept once with ID
      { studentName: 'איתי מזרחי', studentId: '055512345' },
      { studentName: 'איתי מזרחי' },
      // Name-only duplicate with whitespace/case differences -> deduplicated by normalized name
      { studentName: '  דנה   לוי ' },
      { studentName: 'דנה לוי' },
      { studentName: 'Dana Levi' },
      { studentName: 'dana   levi' },
    ]);

    expect(extracted).toEqual([
      { name: 'נועה ישראלי', studentId: '034567891' },
      { name: 'נועה ישראלי', studentId: '009876543' },
      { name: 'יוסי כהן', studentId: '012345678' },
      { name: 'איתי מזרחי', studentId: '055512345' },
      { name: 'דנה לוי' },
      { name: 'Dana Levi' },
    ]);
  });

  it('creates a new ClassRoster from an unassigned quiz session and automatically links the quiz', async () => {
    const store = createMemoryStore();
    const basePayload = { t: 'בוחן בגיאומטריה', v: '', k: '0123' };
    const sig = computeQuizSignature(basePayload);
    const quizUrl = 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrSt/view';

    // Save local quiz URL metadata without a classId yet
    await store.saveQuizLocalMetadata({ signature: sig, quizUrl });

    const saveScanHelper = (studentName: string, studentId?: string) =>
      store.saveScan({
        payload: { ...basePayload, s: studentName, id: studentId },
        studentName,
        studentId,
        fromQrStudent: Boolean(studentId),
        answers: [0, 1, 2, 3],
        statuses: ['correct', 'correct', 'correct', 'correct'],
        correctCount: 4,
        totalCount: 4,
        scorePercent: 100,
        flaggedCount: 0,
        overrideCount: 0,
      });

    await saveScanHelper('תלמיד #1');
    await saveScanHelper('נועה ישראלי', '034567891');
    await saveScanHelper('נועה ישראלי', '009876543');
    await saveScanHelper('נועה  ישראלי', '034567891'); // duplicate ID
    await saveScanHelper('דנה לוי');
    await saveScanHelper('  דנה   לוי '); // duplicate normalized name
    await saveScanHelper('ללא שם');

    // Confirm quiz starts unassigned
    const beforeSession = await store.getSession(sig);
    expect(beforeSession?.classId).toBeUndefined();

    // Validation: rejects blank class name
    await expect(
      store.createClassFromSession({ sessionSignature: sig, name: '   ' })
    ).rejects.toThrow();

    // Create class from quiz session
    const { roster, session } = await store.createClassFromSession({
      sessionSignature: sig,
      name: 'ח׳2 — מתמטיקה',
      schoolYear: 'תשפ״ז',
    });

    expect(roster.id).toBeTruthy();
    expect(roster.name).toBe('ח׳2 — מתמטיקה');
    expect(roster.schoolYear).toBe('תשפ״ז');
    expect(roster.students).toEqual([
      { name: 'נועה ישראלי', studentId: '034567891' },
      { name: 'נועה ישראלי', studentId: '009876543' },
      { name: 'דנה לוי' },
    ]);

    // Quiz session & local metadata are automatically linked to the new class without losing quizUrl
    expect(session.classId).toBe(roster.id);
    const persistedSession = await store.getSession(sig);
    expect(persistedSession?.classId).toBe(roster.id);
    expect(persistedSession?.quizUrl).toBe(quizUrl);

    const persistedMeta = await store.getQuizLocalMetadata(sig);
    expect(persistedMeta?.classId).toBe(roster.id);
    expect(persistedMeta?.quizUrl).toBe(quizUrl);

    const allRosters = await store.listRosters();
    expect(allRosters).toHaveLength(1);
    expect(allRosters[0]?.id).toBe(roster.id);

    // A session containing ONLY anonymous scans cannot create an empty class
    const anonPayload = { t: 'בוחן אנונימי', v: '', k: '0123' };
    const anonSig = computeQuizSignature(anonPayload);
    await store.saveScan({
      payload: anonPayload,
      studentName: 'תלמיד #1',
      fromQrStudent: false,
      answers: [0, 1, 2, 3],
      statuses: ['correct', 'correct', 'correct', 'correct'],
      correctCount: 4,
      totalCount: 4,
      scorePercent: 100,
      flaggedCount: 0,
      overrideCount: 0,
    });
    await expect(
      store.createClassFromSession({ sessionSignature: anonSig, name: 'ט׳1' })
    ).rejects.toThrow();
    expect(await store.listRosters()).toHaveLength(1);
  });

  it('supports non-destructive quiz archiving, active/archived filtering, auto-unarchive on new scan, and JSON backup round-trip', async () => {
    const store = createMemoryStore();
    const cls = await store.saveRoster({
      name: 'ח׳1 — היסטוריה',
      students: [
        { name: 'נועה ישראלי', studentId: '034567891' },
        { name: 'יוסי כהן', studentId: '098765432' },
      ],
    });

    const payloadA = { t: 'בוחן היסטוריה א׳', v: 'טור א', k: '0123' };
    const payloadB = { t: 'בוחן היסטוריה ב׳', v: 'טור א', k: '3210' };
    const sigA = computeQuizSignature(payloadA);
    const sigB = computeQuizSignature(payloadB);

    await store.saveQuizLocalMetadata({
      signature: sigA,
      classId: cls.id,
      quizUrl: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrSt/view',
    });

    await store.saveScan({
      payload: { ...payloadA, s: 'נועה ישראלי', id: '034567891' },
      studentName: 'נועה ישראלי',
      studentId: '034567891',
      fromQrStudent: true,
      answers: [0, 1, 2, 3],
      statuses: ['correct', 'correct', 'correct', 'correct'],
      correctCount: 4,
      totalCount: 4,
      scorePercent: 100,
      flaggedCount: 0,
      overrideCount: 0,
    });

    await store.saveScan({
      payload: { ...payloadB, s: 'יוסי כהן', id: '098765432' },
      studentName: 'יוסי כהן',
      studentId: '098765432',
      fromQrStudent: true,
      answers: [3, 2, 1, 0],
      statuses: ['correct', 'correct', 'correct', 'correct'],
      correctCount: 4,
      totalCount: 4,
      scorePercent: 100,
      flaggedCount: 0,
      overrideCount: 0,
    });

    // Existing quizzes default to active (archived undefined / falsy)
    const initialSessions = await store.listSessions();
    expect(initialSessions).toHaveLength(2);
    expect(initialSessions.every((s) => !s.archived)).toBe(true);

    // Nonexistent signature throws
    await expect(store.setSessionArchived('missing-sig', true)).rejects.toThrow();

    // Archive quiz A without deleting scans or metadata
    const archivedA = await store.setSessionArchived(sigA, true);
    expect(archivedA.archived).toBe(true);
    expect(archivedA.classId).toBe(cls.id);
    expect(archivedA.quizUrl).toBe('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrSt/view');

    const metaArchivedA = await store.getQuizLocalMetadata(sigA);
    expect(metaArchivedA?.archived).toBe(true);
    expect(metaArchivedA?.classId).toBe(cls.id);
    expect(metaArchivedA?.quizUrl).toBe(
      'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrSt/view'
    );

    // Active vs. archived filtering leaves B active and A archived with all scans preserved
    const afterArchive = await store.listSessions();
    const activeOnly = afterArchive.filter((s) => !s.archived);
    const archivedOnly = afterArchive.filter((s) => Boolean(s.archived));
    expect(activeOnly.map((s) => s.signature)).toEqual([sigB]);
    expect(archivedOnly.map((s) => s.signature)).toEqual([sigA]);
    expect(await store.listScansForSession(sigA)).toHaveLength(1);

    // JSON backup/restore preserves archived flag on both QuizSession and QuizLocalMetadata
    const backup = await store.exportBackup();
    const restoredStore = createMemoryStore();
    await restoredStore.importBackup(JSON.stringify(backup), 'replace');
    const restoredSessions = await restoredStore.listSessions();
    expect(restoredSessions.find((s) => s.signature === sigA)?.archived).toBe(true);
    expect(restoredSessions.find((s) => s.signature === sigB)?.archived).toBeUndefined();
    expect((await restoredStore.getQuizLocalMetadata(sigA))?.archived).toBe(true);

    // Saving a new scan for an archived quiz automatically unarchives both session & local metadata
    const newScanOnArchived = await restoredStore.saveScan({
      payload: { ...payloadA, s: 'יוסי כהן', id: '098765432' },
      studentName: 'יוסי כהן',
      studentId: '098765432',
      fromQrStudent: true,
      answers: [0, 1, 2, 0],
      statuses: ['correct', 'correct', 'correct', 'wrong'],
      correctCount: 3,
      totalCount: 4,
      scorePercent: 75,
      flaggedCount: 0,
      overrideCount: 0,
    });
    expect(newScanOnArchived.session.archived).toBeUndefined();
    expect(newScanOnArchived.session.classId).toBe(cls.id);
    expect((await restoredStore.getQuizLocalMetadata(sigA))?.archived).toBeUndefined();
    expect(await restoredStore.listScansForSession(sigA)).toHaveLength(2);

    // Explicit manual unarchive via setSessionArchived(sig, false)
    await store.setSessionArchived(sigA, false);
    expect((await store.getSession(sigA))?.archived).toBeUndefined();
    expect((await store.getQuizLocalMetadata(sigA))?.archived).toBeUndefined();
  });

  it('renames a scanned quiz without changing quizSignature, merges subsequent scans, falls back when cleared, and persists across backup/restore', async () => {
    const store = createMemoryStore();
    const qrPayload = { t: 'בוחן במתמטיקה', v: 'טור א', k: '0123' };
    const expectedSig = computeQuizSignature(qrPayload);

    const firstScan = await store.saveScan({
      payload: { ...qrPayload, s: 'נועה ישראלי', id: '034567891' },
      studentName: 'נועה ישראלי',
      studentId: '034567891',
      fromQrStudent: true,
      answers: [0, 1, 2, 3],
      statuses: ['correct', 'correct', 'correct', 'correct'],
      correctCount: 4,
      totalCount: 4,
      scorePercent: 100,
      flaggedCount: 0,
      overrideCount: 0,
    });
    expect(firstScan.session.signature).toBe(expectedSig);
    expect(firstScan.session.title).toBe('בוחן במתמטיקה');

    // Nonexistent signature throws
    await expect(store.renameSession('missing-sig', 'שם חדש')).rejects.toThrow();

    // Rename quiz — displayed title updates, originalTitle preserved, signature stays identical
    const renamed = await store.renameSession(expectedSig, '  בוחן שברים — כיתה ח׳2  ');
    expect(renamed.signature).toBe(expectedSig);
    expect(renamed.title).toBe('בוחן שברים — כיתה ח׳2');
    expect(renamed.originalTitle).toBe('בוחן במתמטיקה');

    const metaAfterRename = await store.getQuizLocalMetadata(expectedSig);
    expect(metaAfterRename?.customTitle).toBe('בוחן שברים — כיתה ח׳2');

    // Subsequent scan from the exact same printed QR merges into the SAME session and keeps custom title
    const secondScan = await store.saveScan({
      payload: { ...qrPayload, s: 'יוסי כהן', id: '098765432' },
      studentName: 'יוסי כהן',
      studentId: '098765432',
      fromQrStudent: true,
      answers: [0, 1, 0, 0],
      statuses: ['correct', 'correct', 'wrong', 'wrong'],
      correctCount: 2,
      totalCount: 4,
      scorePercent: 50,
      flaggedCount: 0,
      overrideCount: 0,
    });
    expect(secondScan.session.signature).toBe(expectedSig);
    expect(secondScan.session.title).toBe('בוחן שברים — כיתה ח׳2');
    expect(secondScan.session.originalTitle).toBe('בוחן במתמטיקה');
    expect(await store.listSessions()).toHaveLength(1);
    expect(await store.listScansForSession(expectedSig)).toHaveLength(2);

    // Backup & restore round-trip preserves renamed title, originalTitle, customTitle, and signature
    const backupJson = JSON.stringify(await store.exportBackup());
    const targetStore = createMemoryStore();
    await targetStore.importBackup(backupJson, 'replace');

    const restoredSession = await targetStore.getSession(expectedSig);
    expect(restoredSession?.signature).toBe(expectedSig);
    expect(restoredSession?.title).toBe('בוחן שברים — כיתה ח׳2');
    expect(restoredSession?.originalTitle).toBe('בוחן במתמטיקה');
    expect((await targetStore.getQuizLocalMetadata(expectedSig))?.customTitle).toBe(
      'בוחן שברים — כיתה ח׳2'
    );

    // Clearing custom title falls back cleanly to original QR title
    const cleared = await targetStore.renameSession(expectedSig, '   ');
    expect(cleared.signature).toBe(expectedSig);
    expect(cleared.title).toBe('בוחן במתמטיקה');
    expect(cleared.originalTitle).toBeUndefined();
    expect((await targetStore.getQuizLocalMetadata(expectedSig))?.customTitle).toBeUndefined();
  });
});
