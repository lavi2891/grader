import {
  getMultiVersionSummaryLabel,
  getVersionLabel,
  isMultiVersionPayload,
  sanitizeExternalUrl,
  sanitizeQrStudentId,
} from '../shared/qrCodec';
import { areAllWeightsOne, pruneSessionAdjustments } from '../shared/scoring';
import type {
  ClassRoster,
  OptionIndex,
  QrPayload,
  QuestionAdjustment,
  QuestionStatus,
  QuizLocalMetadata,
  QuizSession,
  RosterStudent,
  SessionQuestionAdjustments,
  StoredScanRecord,
} from '../shared/types';
import {
  computeQuizSignature,
  getSessionKeyForVersion,
  getSessionVersionAdjustments,
  normalizeRosterStudents,
  normalizeStudentName,
  recomputeScanGrading,
} from './signature';

export const DEFAULT_DB_NAME = 'hebrew-omr-grader-db';
export const DB_VERSION = 2;

const STORE_ROSTERS = 'rosters';
const STORE_SESSIONS = 'sessions';
const STORE_SCANS = 'scans';
const STORE_QUIZ_META = 'quiz_metadata';

export interface SessionSummary extends QuizSession {
  scanCount: number;
  averageScore: number | null;
}

export interface SaveRosterInput {
  id?: string;
  name: string;
  /** Accepts structured RosterStudent entries or legacy string[] for backward compatibility */
  students: readonly (RosterStudent | string)[];
}

export interface SaveQuizLocalMetadataInput {
  signature: string;
  quizUrl?: string;
  quizUrls?: string[];
}

export interface SaveScanInput {
  payload: QrPayload;
  studentName: string;
  /** Optional student ID (ת.ז., ASCII digits string preserving leading zeros) */
  studentId?: string;
  fromQrStudent: boolean;
  /** Version index 0..3 (א..ד) for multi-version quizzes */
  detectedVersionIndex?: OptionIndex;
  /** Human-readable version label (e.g. "טור ב") for multi-version quizzes */
  versionLabel?: string;
  answers: (OptionIndex | null)[];
  statuses: QuestionStatus[];
  correctCount: number;
  totalCount: number;
  scorePercent: number;
  earnedPoints?: number;
  baseMaxPoints?: number;
  bonusMaxPoints?: number;
  flaggedCount: number;
  overrideCount: number;
  /** If provided, replaces an existing scan record in-place instead of inserting a duplicate row */
  replaceRecordId?: string;
}

export interface UpdateScanPatch {
  studentName?: string;
  /** Optional student ID update (empty string clears studentId) */
  studentId?: string;
  answers?: (OptionIndex | null)[];
  detectedVersionIndex?: OptionIndex;
}

export interface GraderStore {
  listRosters(): Promise<ClassRoster[]>;
  saveRoster(input: SaveRosterInput): Promise<ClassRoster>;
  deleteRoster(id: string): Promise<void>;

  getQuizLocalMetadata(signature: string): Promise<QuizLocalMetadata | null>;
  saveQuizLocalMetadata(input: SaveQuizLocalMetadataInput): Promise<QuizLocalMetadata>;

  listSessions(): Promise<SessionSummary[]>;
  getSession(signature: string): Promise<QuizSession | null>;
  listScansForSession(sessionSignature: string): Promise<StoredScanRecord[]>;
  findDuplicateScans(
    sessionSignature: string,
    studentName: string,
    studentId?: string
  ): Promise<StoredScanRecord[]>;
  saveScan(input: SaveScanInput): Promise<{ session: QuizSession; record: StoredScanRecord }>;
  updateScanRecord(id: string, patch: UpdateScanPatch): Promise<StoredScanRecord>;
  updateSessionAdjustments(
    signature: string,
    adjustments: SessionQuestionAdjustments | undefined
  ): Promise<{ session: QuizSession; records: StoredScanRecord[] }>;
  deleteScanRecord(id: string): Promise<void>;
  deleteSession(signature: string): Promise<void>;
}

function generateId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function cloneRosterStudents(students: readonly RosterStudent[]): RosterStudent[] {
  return students.map((s) => (s.studentId ? { name: s.name, studentId: s.studentId } : { name: s.name }));
}

/**
 * Normalizes a ClassRoster read from IndexedDB, transparently upgrading legacy `string[]`
 * student lists to structured `RosterStudent[]` without losing data.
 */
export function normalizeStoredRoster(
  raw: Omit<ClassRoster, 'students'> & { students: unknown }
): ClassRoster {
  return {
    id: raw.id,
    name: raw.name,
    students: normalizeRosterStudents(raw.students),
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

function cloneQuizLocalMetadata(meta: QuizLocalMetadata): QuizLocalMetadata {
  return {
    ...meta,
    ...(meta.quizUrls ? { quizUrls: [...meta.quizUrls] } : {}),
  };
}

function sanitizeQuizUrlsArray(urls: readonly string[] | undefined): string[] | undefined {
  if (!Array.isArray(urls) || urls.length === 0) return undefined;
  const sanitized = urls.map((raw) => (raw.trim() ? (sanitizeExternalUrl(raw) ?? '') : ''));
  while (sanitized.length > 0 && sanitized[sanitized.length - 1] === '') {
    sanitized.pop();
  }
  return sanitized.length > 0 ? sanitized : undefined;
}

function cloneAdjustments(
  adjustments: SessionQuestionAdjustments | undefined
): SessionQuestionAdjustments | undefined {
  if (!adjustments) return undefined;
  const copy: SessionQuestionAdjustments = {};
  for (const [vKey, qMap] of Object.entries(adjustments)) {
    if (!qMap) continue;
    const nextMap: Record<number, QuestionAdjustment> = {};
    for (const [qKey, adj] of Object.entries(qMap)) {
      if (!adj) continue;
      nextMap[Number(qKey)] = {
        ...adj,
        acceptedOptions: adj.acceptedOptions ? [...adj.acceptedOptions] : undefined,
      };
    }
    copy[Number(vKey) as OptionIndex] = nextMap;
  }
  return copy;
}

function cloneSession(session: QuizSession): QuizSession {
  return {
    ...session,
    answerKeys: session.answerKeys ? [...session.answerKeys] : undefined,
    quizUrls: session.quizUrls ? [...session.quizUrls] : undefined,
    questionWeights: session.questionWeights ? [...session.questionWeights] : undefined,
    bonusQuestions: session.bonusQuestions ? [...session.bonusQuestions] : undefined,
    questionAdjustments: cloneAdjustments(session.questionAdjustments),
  };
}

function cloneRecord(record: StoredScanRecord): StoredScanRecord {
  return {
    ...record,
    answers: [...record.answers],
    statuses: [...record.statuses],
  };
}

function buildSessionFromPayload(
  signature: string,
  payload: QrPayload,
  existingSession: QuizSession | undefined,
  localMeta: QuizLocalMetadata | undefined,
  now: number
): QuizSession {
  const payloadWeights =
    Array.isArray(payload.w) && payload.w.length > 0 && !areAllWeightsOne(payload.w)
      ? [...payload.w]
      : undefined;
  const payloadBonus =
    Array.isArray(payload.b) && payload.b.length > 0 ? [...payload.b] : undefined;

  const questionWeights = payloadWeights ?? existingSession?.questionWeights;
  const bonusQuestions = payloadBonus ?? existingSession?.bonusQuestions;
  const questionAdjustments = existingSession?.questionAdjustments;

  if (isMultiVersionPayload(payload)) {
    const answerKeys = payload.ks!.map((k) => k.trim());
    const payloadUrls = sanitizeQuizUrlsArray(payload.us?.slice(0, answerKeys.length));
    const localUrls = sanitizeQuizUrlsArray(localMeta?.quizUrls?.slice(0, answerKeys.length));
    const resolvedUrls = payloadUrls ?? localUrls ?? existingSession?.quizUrls;

    return {
      signature,
      title: payload.t.trim(),
      version: getMultiVersionSummaryLabel(answerKeys.length),
      answerKey: answerKeys[0]!,
      answerKeys,
      ...(resolvedUrls ? { quizUrls: resolvedUrls } : {}),
      ...(questionWeights ? { questionWeights } : {}),
      ...(bonusQuestions ? { bonusQuestions } : {}),
      ...(questionAdjustments ? { questionAdjustments } : {}),
      createdAt: existingSession?.createdAt ?? now,
      updatedAt: now,
    };
  }

  const safePayloadUrl = payload.u ? (sanitizeExternalUrl(payload.u) ?? undefined) : undefined;
  const safeLocalUrl = localMeta?.quizUrl
    ? (sanitizeExternalUrl(localMeta.quizUrl) ?? undefined)
    : undefined;
  const resolvedUrl = safePayloadUrl ?? safeLocalUrl ?? existingSession?.quizUrl;

  return {
    signature,
    title: payload.t.trim(),
    version: (payload.v ?? '').trim(),
    answerKey: (payload.k ?? '').trim(),
    ...(resolvedUrl ? { quizUrl: resolvedUrl } : {}),
    ...(questionWeights ? { questionWeights } : {}),
    ...(bonusQuestions ? { bonusQuestions } : {}),
    ...(questionAdjustments ? { questionAdjustments } : {}),
    createdAt: existingSession?.createdAt ?? now,
    updatedAt: now,
  };
}

function buildStoredRecord(
  input: SaveScanInput,
  signature: string,
  displayName: string,
  existingRecord: StoredScanRecord | undefined,
  now: number
): StoredScanRecord {
  const resolvedStudentId =
    input.studentId !== undefined
      ? sanitizeQrStudentId(input.studentId)
      : sanitizeQrStudentId(input.payload.id);

  const record: StoredScanRecord = {
    id: existingRecord?.id ?? generateId(),
    sessionSignature: signature,
    studentName: displayName,
    normalizedStudentName: normalizeStudentName(displayName),
    ...(resolvedStudentId ? { studentId: resolvedStudentId } : {}),
    fromQrStudent: input.fromQrStudent,
    answers: [...input.answers],
    statuses: [...input.statuses],
    correctCount: input.correctCount,
    totalCount: input.totalCount,
    scorePercent: input.scorePercent,
    ...(input.earnedPoints !== undefined ? { earnedPoints: input.earnedPoints } : {}),
    ...(input.baseMaxPoints !== undefined ? { baseMaxPoints: input.baseMaxPoints } : {}),
    ...(input.bonusMaxPoints !== undefined ? { bonusMaxPoints: input.bonusMaxPoints } : {}),
    flaggedCount: input.flaggedCount,
    overrideCount: input.overrideCount,
    scannedAt: existingRecord?.scannedAt ?? now,
    updatedAt: now,
  };

  if (input.detectedVersionIndex !== undefined) {
    record.detectedVersionIndex = input.detectedVersionIndex;
    record.versionLabel = input.versionLabel ?? getVersionLabel(input.detectedVersionIndex);
  } else if (input.versionLabel) {
    record.versionLabel = input.versionLabel;
  }

  return record;
}

function recalculateRecordForSession(
  existing: StoredScanRecord,
  session: QuizSession,
  now: number
): StoredScanRecord {
  const key = getSessionKeyForVersion(session, existing.detectedVersionIndex);
  const uncertainIndices = new Set<number>();
  for (let i = 0; i < existing.statuses.length; i++) {
    if (existing.statuses[i] === 'uncertain') {
      uncertainIndices.add(i);
    }
  }

  const graded = recomputeScanGrading(key, existing.answers, {
    baseWeights: session.questionWeights,
    baseBonusIndices: session.bonusQuestions,
    versionAdjustments: getSessionVersionAdjustments(session, existing.detectedVersionIndex),
    uncertainIndices: uncertainIndices.size > 0 ? uncertainIndices : undefined,
  });

  return {
    ...existing,
    answers: graded.answers,
    statuses: graded.statuses,
    correctCount: graded.correctCount,
    totalCount: graded.totalCount,
    scorePercent: graded.scorePercent,
    earnedPoints: graded.earnedPoints,
    baseMaxPoints: graded.baseMaxPoints,
    bonusMaxPoints: graded.bonusMaxPoints,
    flaggedCount: graded.flaggedCount,
    updatedAt: now,
  };
}

function applyScanRecordPatch(
  existing: StoredScanRecord,
  session: QuizSession | undefined,
  patch: UpdateScanPatch,
  now: number
): StoredScanRecord {
  const nextName =
    patch.studentName !== undefined
      ? patch.studentName.trim().replace(/\s+/g, ' ')
      : existing.studentName;
  if (!nextName) {
    throw new Error('שם התלמיד/ה אינו יכול להיות ריק.');
  }

  const nextVersionIndex =
    patch.detectedVersionIndex !== undefined
      ? patch.detectedVersionIndex
      : existing.detectedVersionIndex;

  let updated: StoredScanRecord = {
    ...existing,
    studentName: nextName,
    normalizedStudentName: normalizeStudentName(nextName),
    updatedAt: now,
  };

  if (patch.studentId !== undefined) {
    const cleanId = sanitizeQrStudentId(patch.studentId);
    if (cleanId) {
      updated.studentId = cleanId;
    } else {
      delete updated.studentId;
    }
  }

  if (patch.detectedVersionIndex !== undefined) {
    updated.detectedVersionIndex = patch.detectedVersionIndex;
    updated.versionLabel = getVersionLabel(patch.detectedVersionIndex);
  }

  if ((patch.answers !== undefined || patch.detectedVersionIndex !== undefined) && session) {
    const key = getSessionKeyForVersion(session, nextVersionIndex);
    const graded = recomputeScanGrading(key, patch.answers ?? existing.answers, {
      baseWeights: session.questionWeights,
      baseBonusIndices: session.bonusQuestions,
      versionAdjustments: getSessionVersionAdjustments(session, nextVersionIndex),
    });
    updated = {
      ...updated,
      answers: graded.answers,
      statuses: graded.statuses,
      correctCount: graded.correctCount,
      totalCount: graded.totalCount,
      scorePercent: graded.scorePercent,
      earnedPoints: graded.earnedPoints,
      baseMaxPoints: graded.baseMaxPoints,
      bonusMaxPoints: graded.bonusMaxPoints,
      flaggedCount: 0,
    };
  }

  return updated;
}

function buildSanitizedQuizLocalMetadata(
  input: SaveQuizLocalMetadataInput,
  now: number
): QuizLocalMetadata {
  const safeUrl = input.quizUrl ? (sanitizeExternalUrl(input.quizUrl) ?? undefined) : undefined;
  const safeUrls = sanitizeQuizUrlsArray(input.quizUrls);
  return {
    signature: input.signature,
    ...(safeUrl ? { quizUrl: safeUrl } : {}),
    ...(safeUrls ? { quizUrls: safeUrls } : {}),
    updatedAt: now,
  };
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

      if (!db.objectStoreNames.contains(STORE_QUIZ_META)) {
        const metaStore = db.createObjectStore(STORE_QUIZ_META, { keyPath: 'signature' });
        metaStore.createIndex('by_updatedAt', 'updatedAt', { unique: false });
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
      const all = (await idbRequest(tx.objectStore(STORE_ROSTERS).getAll())) as Array<
        Omit<ClassRoster, 'students'> & { students: unknown }
      >;
      return all.map(normalizeStoredRoster).sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async saveRoster(input: SaveRosterInput): Promise<ClassRoster> {
      const name = input.name.trim();
      if (!name) {
        throw new Error('יש להזין שם לכיתה.');
      }
      const students = normalizeRosterStudents(input.students);
      if (students.length === 0) {
        throw new Error('יש להזין לפחות תלמיד/ה אחד ברשימת הכיתה.');
      }

      const db = await getDb();
      const tx = db.transaction(STORE_ROSTERS, 'readwrite');
      const store = tx.objectStore(STORE_ROSTERS);
      const now = Date.now();
      const existing = input.id
        ? ((await idbRequest(store.get(input.id))) as
            | (Omit<ClassRoster, 'students'> & { students: unknown })
            | undefined)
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
      return { ...roster, students: cloneRosterStudents(roster.students) };
    },

    async deleteRoster(id: string): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(STORE_ROSTERS, 'readwrite');
      tx.objectStore(STORE_ROSTERS).delete(id);
      await idbTransactionDone(tx);
    },

    async getQuizLocalMetadata(signature: string): Promise<QuizLocalMetadata | null> {
      const db = await getDb();
      const tx = db.transaction(STORE_QUIZ_META, 'readonly');
      const found = (await idbRequest(tx.objectStore(STORE_QUIZ_META).get(signature))) as
        | QuizLocalMetadata
        | undefined;
      return found ? cloneQuizLocalMetadata(found) : null;
    },

    async saveQuizLocalMetadata(input: SaveQuizLocalMetadataInput): Promise<QuizLocalMetadata> {
      const db = await getDb();
      const tx = db.transaction([STORE_QUIZ_META, STORE_SESSIONS], 'readwrite');
      const metaStore = tx.objectStore(STORE_QUIZ_META);
      const sessionStore = tx.objectStore(STORE_SESSIONS);
      const now = Date.now();

      const meta = buildSanitizedQuizLocalMetadata(input, now);
      metaStore.put(meta);

      const existingSession = (await idbRequest(sessionStore.get(input.signature))) as
        | QuizSession
        | undefined;
      if (existingSession) {
        const nextSession: QuizSession = { ...existingSession, updatedAt: now };
        if (meta.quizUrl) {
          nextSession.quizUrl = meta.quizUrl;
        }
        if (meta.quizUrls) {
          nextSession.quizUrls = [...meta.quizUrls];
        }
        sessionStore.put(nextSession);
      }

      await idbTransactionDone(tx);
      return cloneQuizLocalMetadata(meta);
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
      studentName: string,
      studentId?: string
    ): Promise<StoredScanRecord[]> {
      const cleanStudentId = sanitizeQrStudentId(studentId);
      const db = await getDb();
      const tx = db.transaction(STORE_SCANS, 'readonly');
      const scanStore = tx.objectStore(STORE_SCANS);

      if (cleanStudentId) {
        const sessionRows = (await idbRequest(
          scanStore.index('by_session').getAll(sessionSignature)
        )) as StoredScanRecord[];
        return sessionRows
          .filter((row) => row.studentId === cleanStudentId)
          .sort((a, b) => b.updatedAt - a.updatedAt);
      }

      const normalized = normalizeStudentName(studentName);
      if (!normalized) return [];

      const rows = (await idbRequest(
        scanStore.index('by_session_student').getAll([sessionSignature, normalized])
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
      const tx = db.transaction([STORE_SESSIONS, STORE_SCANS, STORE_QUIZ_META], 'readwrite');
      const sessionStore = tx.objectStore(STORE_SESSIONS);
      const scanStore = tx.objectStore(STORE_SCANS);
      const metaStore = tx.objectStore(STORE_QUIZ_META);
      const now = Date.now();

      const [existingSession, localMeta] = (await Promise.all([
        idbRequest(sessionStore.get(signature)),
        idbRequest(metaStore.get(signature)),
      ])) as [QuizSession | undefined, QuizLocalMetadata | undefined];

      const session = buildSessionFromPayload(
        signature,
        input.payload,
        existingSession,
        localMeta,
        now
      );
      sessionStore.put(session);

      const existingRecord = input.replaceRecordId
        ? ((await idbRequest(scanStore.get(input.replaceRecordId))) as StoredScanRecord | undefined)
        : undefined;

      const record = buildStoredRecord(input, signature, displayName, existingRecord, now);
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
      const updated = applyScanRecordPatch(existing, session, patch, now);

      scanStore.put(updated);
      if (session) {
        sessionStore.put({ ...session, updatedAt: now });
      }

      await idbTransactionDone(tx);
      return updated;
    },

    async updateSessionAdjustments(
      signature: string,
      adjustments: SessionQuestionAdjustments | undefined
    ): Promise<{ session: QuizSession; records: StoredScanRecord[] }> {
      const db = await getDb();
      const tx = db.transaction([STORE_SESSIONS, STORE_SCANS], 'readwrite');
      const sessionStore = tx.objectStore(STORE_SESSIONS);
      const scanStore = tx.objectStore(STORE_SCANS);

      const existingSession = (await idbRequest(sessionStore.get(signature))) as
        | QuizSession
        | undefined;
      if (!existingSession) {
        throw new Error('סשן המבחן לא נמצא.');
      }

      const now = Date.now();
      const answerKeys = existingSession.answerKeys ?? [existingSession.answerKey];
      const pruned = pruneSessionAdjustments(
        answerKeys,
        adjustments,
        existingSession.questionWeights,
        existingSession.bonusQuestions
      );

      const updatedSession: QuizSession = {
        ...existingSession,
        updatedAt: now,
      };
      if (pruned) {
        updatedSession.questionAdjustments = pruned;
      } else {
        delete updatedSession.questionAdjustments;
      }
      sessionStore.put(updatedSession);

      const idx = scanStore.index('by_session');
      const existingScans = (await idbRequest(idx.getAll(signature))) as StoredScanRecord[];
      const recalculated = existingScans
        .map((rec) => {
          const next = recalculateRecordForSession(rec, updatedSession, now);
          scanStore.put(next);
          return next;
        })
        .sort((a, b) => a.scannedAt - b.scannedAt);

      await idbTransactionDone(tx);
      return { session: updatedSession, records: recalculated };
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
  const quizMeta = new Map<string, QuizLocalMetadata>();
  const sessions = new Map<string, QuizSession>();
  const scans = new Map<string, StoredScanRecord>();

  return {
    async listRosters(): Promise<ClassRoster[]> {
      return [...rosters.values()]
        .map((r) => normalizeStoredRoster(r))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async saveRoster(input: SaveRosterInput): Promise<ClassRoster> {
      const name = input.name.trim();
      if (!name) throw new Error('יש להזין שם לכיתה.');
      const students = normalizeRosterStudents(input.students);
      if (students.length === 0) throw new Error('יש להזין לפחות תלמיד/ה אחד ברשימת הכיתה.');

      const now = Date.now();
      const existing = input.id ? rosters.get(input.id) : undefined;
      const roster: ClassRoster = {
        id: existing?.id ?? input.id ?? generateId(),
        name,
        students: cloneRosterStudents(students),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      rosters.set(roster.id, roster);
      return { ...roster, students: cloneRosterStudents(roster.students) };
    },

    async deleteRoster(id: string): Promise<void> {
      rosters.delete(id);
    },

    async getQuizLocalMetadata(signature: string): Promise<QuizLocalMetadata | null> {
      const found = quizMeta.get(signature);
      return found ? cloneQuizLocalMetadata(found) : null;
    },

    async saveQuizLocalMetadata(input: SaveQuizLocalMetadataInput): Promise<QuizLocalMetadata> {
      const now = Date.now();
      const meta = buildSanitizedQuizLocalMetadata(input, now);
      quizMeta.set(meta.signature, meta);

      const existingSession = sessions.get(input.signature);
      if (existingSession) {
        const nextSession: QuizSession = { ...existingSession, updatedAt: now };
        if (meta.quizUrl) {
          nextSession.quizUrl = meta.quizUrl;
        }
        if (meta.quizUrls) {
          nextSession.quizUrls = [...meta.quizUrls];
        }
        sessions.set(input.signature, nextSession);
      }

      return cloneQuizLocalMetadata(meta);
    },

    async listSessions(): Promise<SessionSummary[]> {
      return buildSessionSummaries(
        [...sessions.values()].map(cloneSession),
        [...scans.values()].map(cloneRecord)
      );
    },

    async getSession(signature: string): Promise<QuizSession | null> {
      const found = sessions.get(signature);
      return found ? cloneSession(found) : null;
    },

    async listScansForSession(sessionSignature: string): Promise<StoredScanRecord[]> {
      return [...scans.values()]
        .filter((s) => s.sessionSignature === sessionSignature)
        .map(cloneRecord)
        .sort((a, b) => a.scannedAt - b.scannedAt);
    },

    async findDuplicateScans(
      sessionSignature: string,
      studentName: string,
      studentId?: string
    ): Promise<StoredScanRecord[]> {
      const cleanStudentId = sanitizeQrStudentId(studentId);
      if (cleanStudentId) {
        return [...scans.values()]
          .filter((s) => s.sessionSignature === sessionSignature && s.studentId === cleanStudentId)
          .map(cloneRecord)
          .sort((a, b) => b.updatedAt - a.updatedAt);
      }

      const norm = normalizeStudentName(studentName);
      if (!norm) return [];
      return [...scans.values()]
        .filter(
          (s) => s.sessionSignature === sessionSignature && s.normalizedStudentName === norm
        )
        .map(cloneRecord)
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async saveScan(input: SaveScanInput): Promise<{ session: QuizSession; record: StoredScanRecord }> {
      const signature = computeQuizSignature(input.payload);
      const displayName = input.studentName.trim().replace(/\s+/g, ' ');
      if (!displayName) throw new Error('שם התלמיד/ה אינו יכול להיות ריק.');

      const now = Date.now();
      const existingSession = sessions.get(signature);
      const localMeta = quizMeta.get(signature);
      const session = buildSessionFromPayload(
        signature,
        input.payload,
        existingSession,
        localMeta,
        now
      );
      sessions.set(signature, session);

      const existingRecord = input.replaceRecordId ? scans.get(input.replaceRecordId) : undefined;
      const record = buildStoredRecord(input, signature, displayName, existingRecord, now);
      scans.set(record.id, record);

      return {
        session: cloneSession(session),
        record: cloneRecord(record),
      };
    },

    async updateScanRecord(id: string, patch: UpdateScanPatch): Promise<StoredScanRecord> {
      const existing = scans.get(id);
      if (!existing) throw new Error('רשומת הסריקה לא נמצאה.');
      const session = sessions.get(existing.sessionSignature);
      const now = Date.now();
      const updated = applyScanRecordPatch(existing, session, patch, now);

      scans.set(id, updated);
      if (session) {
        sessions.set(session.signature, { ...session, updatedAt: now });
      }
      return cloneRecord(updated);
    },

    async updateSessionAdjustments(
      signature: string,
      adjustments: SessionQuestionAdjustments | undefined
    ): Promise<{ session: QuizSession; records: StoredScanRecord[] }> {
      const existingSession = sessions.get(signature);
      if (!existingSession) {
        throw new Error('סשן המבחן לא נמצא.');
      }

      const now = Date.now();
      const answerKeys = existingSession.answerKeys ?? [existingSession.answerKey];
      const pruned = pruneSessionAdjustments(
        answerKeys,
        adjustments,
        existingSession.questionWeights,
        existingSession.bonusQuestions
      );

      const updatedSession: QuizSession = {
        ...existingSession,
        updatedAt: now,
      };
      if (pruned) {
        updatedSession.questionAdjustments = pruned;
      } else {
        delete updatedSession.questionAdjustments;
      }
      sessions.set(signature, updatedSession);

      const recalculated: StoredScanRecord[] = [];
      for (const [id, rec] of scans.entries()) {
        if (rec.sessionSignature === signature) {
          const next = recalculateRecordForSession(rec, updatedSession, now);
          scans.set(id, next);
          recalculated.push(cloneRecord(next));
        }
      }
      recalculated.sort((a, b) => a.scannedAt - b.scannedAt);

      return {
        session: cloneSession(updatedSession),
        records: recalculated,
      };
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
