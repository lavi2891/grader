import { sanitizeExternalUrl } from '../shared/qrCodec';
import type {
  ClassRoster,
  OptionIndex,
  QrPayload,
  QuestionStatus,
  QuizSession,
  StoredScanRecord,
} from '../shared/types';
import {
  computeQuizSignature,
  normalizeStudentName,
  recomputeScanGrading,
} from './signature';

export const DEFAULT_DB_NAME = 'hebrew-omr-grader-db';
export const DB_VERSION = 1;

const STORE_ROSTERS = 'rosters';
const STORE_SESSIONS = 'sessions';
const STORE_SCANS = 'scans';

export interface SessionSummary extends QuizSession {
  scanCount: number;
  averageScore: number | null;
}

export interface SaveRosterInput {
  id?: string;
  name: string;
  students: string[];
}

export interface SaveScanInput {
  payload: QrPayload;
  studentName: string;
  fromQrStudent: boolean;
  answers: (OptionIndex | null)[];
  statuses: QuestionStatus[];
  correctCount: number;
  totalCount: number;
  scorePercent: number;
  flaggedCount: number;
  overrideCount: number;
  /** If provided, replaces an existing scan record in-place instead of inserting a duplicate row */
  replaceRecordId?: string;
}

export interface UpdateScanPatch {
  studentName?: string;
  answers?: (OptionIndex | null)[];
}

export interface GraderStore {
  listRosters(): Promise<ClassRoster[]>;
  saveRoster(input: SaveRosterInput): Promise<ClassRoster>;
  deleteRoster(id: string): Promise<void>;

  listSessions(): Promise<SessionSummary[]>;
  getSession(signature: string): Promise<QuizSession | null>;
  listScansForSession(sessionSignature: string): Promise<StoredScanRecord[]>;
  findDuplicateScans(sessionSignature: string, studentName: string): Promise<StoredScanRecord[]>;
  saveScan(input: SaveScanInput): Promise<{ session: QuizSession; record: StoredScanRecord }>;
  updateScanRecord(id: string, patch: UpdateScanPatch): Promise<StoredScanRecord>;
  deleteScanRecord(id: string): Promise<void>;
  deleteSession(signature: string): Promise<void>;
}

function generateId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function buildSessionSummaries(
  sessions: QuizSession[],
  scans: StoredScanRecord[]
): SessionSummary[] {
  const bySession = new Map<string, StoredScanRecord[]>();
  for (const scan of scans) {
    const arr = bySession.get(scan.sessionSignature);
    if (arr) {
      arr.push(scan);
    } else {
      bySession.set(scan.sessionSignature, [scan]);
    }
  }

  return sessions
    .map((session) => {
      const list = bySession.get(session.signature) ?? [];
      const scanCount = list.length;
      const averageScore =
        scanCount > 0
          ? Math.round(list.reduce((sum, r) => sum + r.scorePercent, 0) / scanCount)
          : null;
      return {
        ...session,
        scanCount,
        averageScore,
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('שגיאת גישה למסד הנתונים המקומי.'));
  });
}

function idbTransactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('שגיאה בשמירת נתונים מקומיים.'));
    tx.onabort = () => reject(tx.error ?? new Error('פעולת השמירה המקומית בוטלה.'));
  });
}

function openGraderDatabase(dbName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof globalThis.indexedDB === 'undefined') {
      reject(new Error('IndexedDB אינו זמין בדפדפן זה.'));
      return;
    }

    const request = globalThis.indexedDB.open(dbName, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(STORE_ROSTERS)) {
        const rosterStore = db.createObjectStore(STORE_ROSTERS, { keyPath: 'id' });
        rosterStore.createIndex('by_updatedAt', 'updatedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
        const sessionStore = db.createObjectStore(STORE_SESSIONS, { keyPath: 'signature' });
        sessionStore.createIndex('by_updatedAt', 'updatedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_SCANS)) {
        const scanStore = db.createObjectStore(STORE_SCANS, { keyPath: 'id' });
        scanStore.createIndex('by_session', 'sessionSignature', { unique: false });
        scanStore.createIndex('by_session_student', ['sessionSignature', 'normalizedStudentName'], {
          unique: false,
        });
        scanStore.createIndex('by_scannedAt', 'scannedAt', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('לא ניתן לפתוח מסד נתונים מקומי.'));
  });
}

/**
 * Native client-side IndexedDB store (zero external dependencies).
 */
export function createIndexedDbStore(dbName = DEFAULT_DB_NAME): GraderStore {
  let dbPromise: Promise<IDBDatabase> | null = null;

  function getDb(): Promise<IDBDatabase> {
    if (!dbPromise) {
      dbPromise = openGraderDatabase(dbName).catch((err) => {
        dbPromise = null;
        throw err;
      });
    }
    return dbPromise;
  }

  return {
    async listRosters(): Promise<ClassRoster[]> {
      const db = await getDb();
      const tx = db.transaction(STORE_ROSTERS, 'readonly');
      const all = (await idbRequest(tx.objectStore(STORE_ROSTERS).getAll())) as ClassRoster[];
      return all.sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async saveRoster(input: SaveRosterInput): Promise<ClassRoster> {
      const name = input.name.trim();
      if (!name) {
        throw new Error('יש להזין שם לכיתה.');
      }
      const students = input.students.map((s) => s.trim()).filter(Boolean);
      if (students.length === 0) {
        throw new Error('יש להזין לפחות תלמיד/ה אחד ברשימת הכיתה.');
      }

      const db = await getDb();
      const tx = db.transaction(STORE_ROSTERS, 'readwrite');
      const store = tx.objectStore(STORE_ROSTERS);
      const now = Date.now();
      const existing = input.id
        ? ((await idbRequest(store.get(input.id))) as ClassRoster | undefined)
        : undefined;

      const roster: ClassRoster = {
        id: existing?.id ?? input.id ?? generateId(),
        name,
        students,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };

      store.put(roster);
      await idbTransactionDone(tx);
      return roster;
    },

    async deleteRoster(id: string): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(STORE_ROSTERS, 'readwrite');
      tx.objectStore(STORE_ROSTERS).delete(id);
      await idbTransactionDone(tx);
    },

    async listSessions(): Promise<SessionSummary[]> {
      const db = await getDb();
      const tx = db.transaction([STORE_SESSIONS, STORE_SCANS], 'readonly');
      const [sessions, scans] = await Promise.all([
        idbRequest(tx.objectStore(STORE_SESSIONS).getAll()) as Promise<QuizSession[]>,
        idbRequest(tx.objectStore(STORE_SCANS).getAll()) as Promise<StoredScanRecord[]>,
      ]);
      return buildSessionSummaries(sessions, scans);
    },

    async getSession(signature: string): Promise<QuizSession | null> {
      const db = await getDb();
      const tx = db.transaction(STORE_SESSIONS, 'readonly');
      const found = (await idbRequest(tx.objectStore(STORE_SESSIONS).get(signature))) as
        | QuizSession
        | undefined;
      return found ?? null;
    },

    async listScansForSession(sessionSignature: string): Promise<StoredScanRecord[]> {
      const db = await getDb();
      const tx = db.transaction(STORE_SCANS, 'readonly');
      const idx = tx.objectStore(STORE_SCANS).index('by_session');
      const rows = (await idbRequest(idx.getAll(sessionSignature))) as StoredScanRecord[];
      return rows.sort((a, b) => a.scannedAt - b.scannedAt);
    },

    async findDuplicateScans(
      sessionSignature: string,
      studentName: string
    ): Promise<StoredScanRecord[]> {
      const normalized = normalizeStudentName(studentName);
      if (!normalized) return [];

      const db = await getDb();
      const tx = db.transaction(STORE_SCANS, 'readonly');
      const idx = tx.objectStore(STORE_SCANS).index('by_session_student');
      const rows = (await idbRequest(
        idx.getAll([sessionSignature, normalized])
      )) as StoredScanRecord[];
      return rows.sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async saveScan(input: SaveScanInput): Promise<{ session: QuizSession; record: StoredScanRecord }> {
      const signature = computeQuizSignature(input.payload);
      const displayName = input.studentName.trim().replace(/\s+/g, ' ');
      if (!displayName) {
        throw new Error('שם התלמיד/ה אינו יכול להיות ריק.');
      }

      const db = await getDb();
      const tx = db.transaction([STORE_SESSIONS, STORE_SCANS], 'readwrite');
      const sessionStore = tx.objectStore(STORE_SESSIONS);
      const scanStore = tx.objectStore(STORE_SCANS);
      const now = Date.now();

      const existingSession = (await idbRequest(sessionStore.get(signature))) as
        | QuizSession
        | undefined;
      const safeUrl = input.payload.u ? (sanitizeExternalUrl(input.payload.u) ?? undefined) : undefined;

      const session: QuizSession = {
        signature,
        title: input.payload.t.trim(),
        version: (input.payload.v ?? '').trim(),
        answerKey: (input.payload.k ?? input.payload.ks?.[0] ?? '').trim(),
        quizUrl: safeUrl ?? existingSession?.quizUrl,
        createdAt: existingSession?.createdAt ?? now,
        updatedAt: now,
      };
      sessionStore.put(session);

      const existingRecord = input.replaceRecordId
        ? ((await idbRequest(scanStore.get(input.replaceRecordId))) as StoredScanRecord | undefined)
        : undefined;

      const record: StoredScanRecord = {
        id: existingRecord?.id ?? generateId(),
        sessionSignature: signature,
        studentName: displayName,
        normalizedStudentName: normalizeStudentName(displayName),
        fromQrStudent: input.fromQrStudent,
        answers: [...input.answers],
        statuses: [...input.statuses],
        correctCount: input.correctCount,
        totalCount: input.totalCount,
        scorePercent: input.scorePercent,
        flaggedCount: input.flaggedCount,
        overrideCount: input.overrideCount,
        scannedAt: existingRecord?.scannedAt ?? now,
        updatedAt: now,
      };
      scanStore.put(record);

      await idbTransactionDone(tx);
      return { session, record };
    },

    async updateScanRecord(id: string, patch: UpdateScanPatch): Promise<StoredScanRecord> {
      const db = await getDb();
      const tx = db.transaction([STORE_SESSIONS, STORE_SCANS], 'readwrite');
      const sessionStore = tx.objectStore(STORE_SESSIONS);
      const scanStore = tx.objectStore(STORE_SCANS);

      const existing = (await idbRequest(scanStore.get(id))) as StoredScanRecord | undefined;
      if (!existing) {
        throw new Error('רשומת הסריקה לא נמצאה.');
      }

      const session = (await idbRequest(sessionStore.get(existing.sessionSignature))) as
        | QuizSession
        | undefined;
      const now = Date.now();

      const nextName =
        patch.studentName !== undefined
          ? patch.studentName.trim().replace(/\s+/g, ' ')
          : existing.studentName;
      if (!nextName) {
        throw new Error('שם התלמיד/ה אינו יכול להיות ריק.');
      }

      let updated: StoredScanRecord = {
        ...existing,
        studentName: nextName,
        normalizedStudentName: normalizeStudentName(nextName),
        updatedAt: now,
      };

      if (patch.answers !== undefined && session) {
        const graded = recomputeScanGrading(session.answerKey, patch.answers);
        updated = {
          ...updated,
          answers: graded.answers,
          statuses: graded.statuses,
          correctCount: graded.correctCount,
          totalCount: graded.totalCount,
          scorePercent: graded.scorePercent,
          flaggedCount: 0,
        };
      }

      scanStore.put(updated);
      if (session) {
        sessionStore.put({ ...session, updatedAt: now });
      }

      await idbTransactionDone(tx);
      return updated;
    },

    async deleteScanRecord(id: string): Promise<void> {
      const db = await getDb();
      const tx = db.transaction([STORE_SESSIONS, STORE_SCANS], 'readwrite');
      const scanStore = tx.objectStore(STORE_SCANS);
      const sessionStore = tx.objectStore(STORE_SESSIONS);

      const existing = (await idbRequest(scanStore.get(id))) as StoredScanRecord | undefined;
      if (existing) {
        scanStore.delete(id);
        const session = (await idbRequest(sessionStore.get(existing.sessionSignature))) as
          | QuizSession
          | undefined;
        if (session) {
          sessionStore.put({ ...session, updatedAt: Date.now() });
        }
      }

      await idbTransactionDone(tx);
    },

    async deleteSession(signature: string): Promise<void> {
      const db = await getDb();
      const tx = db.transaction([STORE_SESSIONS, STORE_SCANS], 'readwrite');
      const sessionStore = tx.objectStore(STORE_SESSIONS);
      const scanStore = tx.objectStore(STORE_SCANS);
      const idx = scanStore.index('by_session');

      const childScans = (await idbRequest(idx.getAll(signature))) as StoredScanRecord[];
      for (const scan of childScans) {
        scanStore.delete(scan.id);
      }
      sessionStore.delete(signature);

      await idbTransactionDone(tx);
    },
  };
}

/**
 * In-memory GraderStore with identical semantics to createIndexedDbStore.
 * Used in unit tests and as a graceful fallback when IndexedDB is unavailable.
 */
export function createMemoryStore(): GraderStore {
  const rosters = new Map<string, ClassRoster>();
  const sessions = new Map<string, QuizSession>();
  const scans = new Map<string, StoredScanRecord>();

  return {
    async listRosters(): Promise<ClassRoster[]> {
      return [...rosters.values()]
        .map((r) => ({ ...r, students: [...r.students] }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async saveRoster(input: SaveRosterInput): Promise<ClassRoster> {
      const name = input.name.trim();
      if (!name) throw new Error('יש להזין שם לכיתה.');
      const students = input.students.map((s) => s.trim()).filter(Boolean);
      if (students.length === 0) throw new Error('יש להזין לפחות תלמיד/ה אחד ברשימת הכיתה.');

      const now = Date.now();
      const existing = input.id ? rosters.get(input.id) : undefined;
      const roster: ClassRoster = {
        id: existing?.id ?? input.id ?? generateId(),
        name,
        students: [...students],
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      rosters.set(roster.id, roster);
      return { ...roster, students: [...roster.students] };
    },

    async deleteRoster(id: string): Promise<void> {
      rosters.delete(id);
    },

    async listSessions(): Promise<SessionSummary[]> {
      return buildSessionSummaries([...sessions.values()], [...scans.values()]);
    },

    async getSession(signature: string): Promise<QuizSession | null> {
      const found = sessions.get(signature);
      return found ? { ...found } : null;
    },

    async listScansForSession(sessionSignature: string): Promise<StoredScanRecord[]> {
      return [...scans.values()]
        .filter((s) => s.sessionSignature === sessionSignature)
        .map((s) => ({ ...s, answers: [...s.answers], statuses: [...s.statuses] }))
        .sort((a, b) => a.scannedAt - b.scannedAt);
    },

    async findDuplicateScans(
      sessionSignature: string,
      studentName: string
    ): Promise<StoredScanRecord[]> {
      const norm = normalizeStudentName(studentName);
      if (!norm) return [];
      return [...scans.values()]
        .filter(
          (s) => s.sessionSignature === sessionSignature && s.normalizedStudentName === norm
        )
        .map((s) => ({ ...s, answers: [...s.answers], statuses: [...s.statuses] }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async saveScan(input: SaveScanInput): Promise<{ session: QuizSession; record: StoredScanRecord }> {
      const signature = computeQuizSignature(input.payload);
      const displayName = input.studentName.trim().replace(/\s+/g, ' ');
      if (!displayName) throw new Error('שם התלמיד/ה אינו יכול להיות ריק.');

      const now = Date.now();
      const existingSession = sessions.get(signature);
      const safeUrl = input.payload.u ? (sanitizeExternalUrl(input.payload.u) ?? undefined) : undefined;

      const session: QuizSession = {
        signature,
        title: input.payload.t.trim(),
        version: (input.payload.v ?? '').trim(),
        answerKey: (input.payload.k ?? input.payload.ks?.[0] ?? '').trim(),
        quizUrl: safeUrl ?? existingSession?.quizUrl,
        createdAt: existingSession?.createdAt ?? now,
        updatedAt: now,
      };
      sessions.set(signature, session);

      const existingRecord = input.replaceRecordId ? scans.get(input.replaceRecordId) : undefined;
      const record: StoredScanRecord = {
        id: existingRecord?.id ?? generateId(),
        sessionSignature: signature,
        studentName: displayName,
        normalizedStudentName: normalizeStudentName(displayName),
        fromQrStudent: input.fromQrStudent,
        answers: [...input.answers],
        statuses: [...input.statuses],
        correctCount: input.correctCount,
        totalCount: input.totalCount,
        scorePercent: input.scorePercent,
        flaggedCount: input.flaggedCount,
        overrideCount: input.overrideCount,
        scannedAt: existingRecord?.scannedAt ?? now,
        updatedAt: now,
      };
      scans.set(record.id, record);

      return {
        session: { ...session },
        record: { ...record, answers: [...record.answers], statuses: [...record.statuses] },
      };
    },

    async updateScanRecord(id: string, patch: UpdateScanPatch): Promise<StoredScanRecord> {
      const existing = scans.get(id);
      if (!existing) throw new Error('רשומת הסריקה לא נמצאה.');
      const session = sessions.get(existing.sessionSignature);
      const now = Date.now();

      const nextName =
        patch.studentName !== undefined
          ? patch.studentName.trim().replace(/\s+/g, ' ')
          : existing.studentName;
      if (!nextName) throw new Error('שם התלמיד/ה אינו יכול להיות ריק.');

      let updated: StoredScanRecord = {
        ...existing,
        studentName: nextName,
        normalizedStudentName: normalizeStudentName(nextName),
        updatedAt: now,
      };

      if (patch.answers !== undefined && session) {
        const graded = recomputeScanGrading(session.answerKey, patch.answers);
        updated = {
          ...updated,
          answers: graded.answers,
          statuses: graded.statuses,
          correctCount: graded.correctCount,
          totalCount: graded.totalCount,
          scorePercent: graded.scorePercent,
          flaggedCount: 0,
        };
      }

      scans.set(id, updated);
      if (session) {
        sessions.set(session.signature, { ...session, updatedAt: now });
      }
      return { ...updated, answers: [...updated.answers], statuses: [...updated.statuses] };
    },

    async deleteScanRecord(id: string): Promise<void> {
      const existing = scans.get(id);
      if (!existing) return;
      scans.delete(id);
      const session = sessions.get(existing.sessionSignature);
      if (session) {
        sessions.set(session.signature, { ...session, updatedAt: Date.now() });
      }
    },

    async deleteSession(signature: string): Promise<void> {
      sessions.delete(signature);
      for (const [id, scan] of scans.entries()) {
        if (scan.sessionSignature === signature) {
          scans.delete(id);
        }
      }
    },
  };
}

let defaultStoreInstance: GraderStore | null = null;

export function getGraderStore(): GraderStore {
  if (!defaultStoreInstance) {
    defaultStoreInstance =
      typeof globalThis.indexedDB !== 'undefined' ? createIndexedDbStore() : createMemoryStore();
  }
  return defaultStoreInstance;
}
