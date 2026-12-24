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
});
