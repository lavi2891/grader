import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActionMenu, type ActionMenuItem } from '../components/ActionMenu';
import { CreateClassFromQuizModal } from '../components/CreateClassFromQuizModal';
import { optionIndexToHebrew } from '../shared/answerKey';
import {
  MAX_STUDENT_ID_LENGTH,
  MAX_STUDENT_NAME_LENGTH,
  getVersionLabel,
  sanitizeExternalUrl,
} from '../shared/qrCodec';
import {
  MAX_QUESTION_WEIGHT,
  countActiveAdjustments,
  countVersionAdjustments,
  formatPoints,
  hasCustomScoringConfig,
  resolveEffectiveQuestionRules,
  roundPoints,
  type EffectiveQuestionRule,
} from '../shared/scoring';
import {
  HEBREW_OPTIONS,
  type ClassRoster,
  type OptionIndex,
  type QuestionAdjustment,
  type QuestionAdjustmentMode,
  type SessionQuestionAdjustments,
  type StoredScanRecord,
} from '../shared/types';
import {
  MAX_CUSTOM_QUIZ_TITLE_LENGTH,
  extractUniqueStudentsFromScans,
  getGraderStore,
  type SessionSummary,
} from '../storage/db';
import { getSessionKeyForVersion, getSessionVersionAdjustments } from '../storage/signature';
import { buildAiAnalysisExport } from './aiAnalysisExport';
import {
  WEAK_QUESTION_THRESHOLD_PERCENT,
  computeClassSummary,
  computeItemAnalysis,
  computeMultiVersionItemAnalysis,
  sortScanRecords,
  type GradesSortMode,
} from './analytics';
import {
  buildClipboardTsv,
  copyTextToClipboard,
  downloadExcelCsv,
  downloadMashovCsv,
} from './exportGrades';

export interface ClassResultsViewProps {
  selectedSessionSignature: string | null;
  onSelectSession: (signature: string | null) => void;
  onGoToScanner: () => void;
  onSessionsChanged?: () => void;
  /** Incremented when Settings imports or clears local data */
  dataVersion?: number;
}

const OPTION_INDICES: readonly OptionIndex[] = [0, 1, 2, 3];
const ADJUSTMENT_MODE_OPTIONS: readonly { mode: QuestionAdjustmentMode; label: string }[] = [
  { mode: 'normal', label: 'רגיל' },
  { mode: 'dropped', label: 'ביטול שאלה' },
  { mode: 'full_credit', label: 'ניקוד מלא לכולם' },
];

function formatDateTimeHe(epochMs: number): string {
  try {
    return new Date(epochMs).toLocaleString('he-IL', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function ClassResultsView({
  selectedSessionSignature,
  onSelectSession,
  onGoToScanner,
  onSessionsChanged,
  dataVersion = 0,
}: ClassResultsViewProps) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [rosters, setRosters] = useState<ClassRoster[]>([]);
  const [records, setRecords] = useState<StoredScanRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);

  const [showArchived, setShowArchived] = useState(false);
  const showArchivedRef = useRef(false);
  const [isUpdatingArchive, setIsUpdatingArchive] = useState(false);

  const [sortMode, setSortMode] = useState<GradesSortMode>('name_asc');
  const [showWeakOnly, setShowWeakOnly] = useState(false);
  const [itemVersionFilter, setItemVersionFilter] = useState<'all' | OptionIndex>('all');
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [aiCopyState, setAiCopyState] = useState<'idle' | 'copied'>('idle');
  const aiCopyResetTimerRef = useRef<number | null>(null);
  const [confirmDeleteSession, setConfirmDeleteSession] = useState(false);
  const [confirmDeleteRowId, setConfirmDeleteRowId] = useState<string | null>(null);

  // Secondary quiz panels opened on demand from the quiz header ⋮ menu
  const [adjustmentsOpen, setAdjustmentsOpen] = useState(false);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [classAssignOpen, setClassAssignOpen] = useState(false);
  const [createClassOpen, setCreateClassOpen] = useState(false);
  const [isUpdatingClassLink, setIsUpdatingClassLink] = useState(false);

  // Rename quiz inline bar state
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [isRenaming, setIsRenaming] = useState(false);

  const [adjustmentVersionTab, setAdjustmentVersionTab] = useState<OptionIndex>(0);
  const [isUpdatingAdjustments, setIsUpdatingAdjustments] = useState(false);
  const [weightInputDrafts, setWeightInputDrafts] = useState<Record<string, string>>({});

  // Inline row editor state
  const [editingRecordId, setEditingRecordId] = useState<string | null>(null);
  const [editStudentName, setEditStudentName] = useState('');
  const [editStudentId, setEditStudentId] = useState('');
  const [editAnswers, setEditAnswers] = useState<(OptionIndex | null)[]>([]);
  const [editVersionIndex, setEditVersionIndex] = useState<OptionIndex | undefined>(undefined);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const loadSessionsAndRecords = useCallback(
    async (
      preferredSig: string | null,
      options?: { includeArchived?: boolean; revealIfArchived?: boolean }
    ) => {
      setIsLoading(true);
      setErrorMessage(null);
      try {
        const store = getGraderStore();
        const [allSessions, allRosters] = await Promise.all([
          store.listSessions(),
          store.listRosters(),
        ]);
        setSessions(allSessions);
        setRosters(allRosters);

        if (allSessions.length === 0) {
          setRecords([]);
          if (preferredSig !== null) {
            onSelectSession(null);
          }
          return;
        }

        const activeOnly = allSessions.filter((s) => !s.archived);
        const hasArchived = allSessions.some((s) => Boolean(s.archived));
        let includeArchived = options?.includeArchived ?? showArchivedRef.current;

        // If an archived quiz was explicitly requested (e.g. opened from Classes archive), reveal it automatically
        const preferredMatch = preferredSig
          ? allSessions.find((s) => s.signature === preferredSig)
          : undefined;
        if (preferredMatch?.archived && options?.revealIfArchived) {
          includeArchived = true;
          showArchivedRef.current = true;
          setShowArchived(true);
        } else if (!hasArchived && includeArchived) {
          includeArchived = false;
          showArchivedRef.current = false;
          setShowArchived(false);
        }

        const visibleList = includeArchived ? allSessions : activeOnly;
        if (visibleList.length === 0) {
          setRecords([]);
          if (preferredSig !== null) {
            onSelectSession(null);
          }
          return;
        }

        const active =
          (preferredSig ? visibleList.find((s) => s.signature === preferredSig) : null) ??
          visibleList[0]!;

        if (active.signature !== preferredSig) {
          onSelectSession(active.signature);
        }

        const sessionScans = await store.listScansForSession(active.signature);
        setRecords(sessionScans);
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : 'שגיאה בטעינת הציונים.');
      } finally {
        setIsLoading(false);
      }
    },
    [onSelectSession]
  );

  useEffect(() => {
    void loadSessionsAndRecords(selectedSessionSignature, {
      includeArchived: showArchivedRef.current,
      revealIfArchived: true,
    });
  }, [selectedSessionSignature, dataVersion, loadSessionsAndRecords]);

  // Reset per-session filters & secondary drawers whenever active session changes
  useEffect(() => {
    setItemVersionFilter('all');
    setAdjustmentsOpen(false);
    setAnalyticsOpen(false);
    setClassAssignOpen(false);
    setCreateClassOpen(false);
    setRenameOpen(false);
    setConfirmDeleteSession(false);
    setConfirmDeleteRowId(null);
    setAdjustmentVersionTab(0);
    setWeightInputDrafts({});
    setAiCopyState('idle');
    if (aiCopyResetTimerRef.current !== null) {
      window.clearTimeout(aiCopyResetTimerRef.current);
      aiCopyResetTimerRef.current = null;
    }
  }, [selectedSessionSignature]);

  useEffect(() => {
    return () => {
      if (aiCopyResetTimerRef.current !== null) {
        window.clearTimeout(aiCopyResetTimerRef.current);
      }
    };
  }, []);

  const activeSessions = useMemo(() => sessions.filter((s) => !s.archived), [sessions]);
  const archivedSessions = useMemo(() => sessions.filter((s) => Boolean(s.archived)), [sessions]);
  const visibleSessions = useMemo(
    () => (showArchived ? sessions : activeSessions),
    [showArchived, sessions, activeSessions]
  );

  const activeSession = useMemo(
    () =>
      visibleSessions.find((s) => s.signature === selectedSessionSignature) ??
      visibleSessions[0] ??
      null,
    [visibleSessions, selectedSessionSignature]
  );

  const rosterById = useMemo(() => {
    const map = new Map<string, ClassRoster>();
    for (const r of rosters) {
      map.set(r.id, r);
    }
    return map;
  }, [rosters]);

  const linkedClass = activeSession?.classId ? (rosterById.get(activeSession.classId) ?? null) : null;

  const extractedStudents = useMemo(() => extractUniqueStudentsFromScans(records), [records]);

  const isMultiVersion = Boolean(
    activeSession?.answerKeys && activeSession.answerKeys.length > 1
  );
  const versionCount = isMultiVersion ? activeSession!.answerKeys!.length : 1;
  const effectiveAdjVersionTab: OptionIndex = isMultiVersion
    ? (Math.min(adjustmentVersionTab, versionCount - 1) as OptionIndex)
    : 0;

  const hasCustomPoints = useMemo(() => {
    if (!activeSession) return false;
    return hasCustomScoringConfig({
      weights: activeSession.questionWeights,
      bonusQuestions: activeSession.bonusQuestions,
      adjustments: activeSession.questionAdjustments,
    });
  }, [activeSession]);

  const activeAdjustmentsCount = useMemo(
    () => countActiveAdjustments(activeSession?.questionAdjustments),
    [activeSession?.questionAdjustments]
  );

  const adjustmentRules = useMemo(() => {
    if (!activeSession) return [];
    const key = getSessionKeyForVersion(activeSession, effectiveAdjVersionTab);
    return resolveEffectiveQuestionRules(key, {
      baseWeights: activeSession.questionWeights,
      baseBonusIndices: activeSession.bonusQuestions,
      versionAdjustments: getSessionVersionAdjustments(activeSession, effectiveAdjVersionTab),
    });
  }, [activeSession, effectiveAdjVersionTab]);

  const safeQuizUrl = useMemo(
    () => (activeSession?.quizUrl ? sanitizeExternalUrl(activeSession.quizUrl) : null),
    [activeSession?.quizUrl]
  );

  const safeVersionUrls = useMemo(() => {
    if (!isMultiVersion || !activeSession?.quizUrls) return [];
    const list: { versionIndex: OptionIndex; label: string; url: string }[] = [];
    for (let i = 0; i < Math.min(activeSession.quizUrls.length, versionCount); i++) {
      const raw = activeSession.quizUrls[i];
      const safe = raw ? sanitizeExternalUrl(raw) : null;
      if (safe) {
        list.push({
          versionIndex: i as OptionIndex,
          label: getVersionLabel(i as OptionIndex),
          url: safe,
        });
      }
    }
    return list;
  }, [isMultiVersion, activeSession?.quizUrls, versionCount]);

  const summary = useMemo(() => computeClassSummary(records), [records]);

  const versionRecordCounts = useMemo(() => {
    const counts = [0, 0, 0, 0];
    for (const r of records) {
      if (r.detectedVersionIndex !== undefined && r.detectedVersionIndex < 4) {
        counts[r.detectedVersionIndex] = (counts[r.detectedVersionIndex] ?? 0) + 1;
      }
    }
    return counts;
  }, [records]);

  const itemAnalysisRecords = useMemo(() => {
    if (!isMultiVersion || itemVersionFilter === 'all') return records;
    return records.filter((r) => r.detectedVersionIndex === itemVersionFilter);
  }, [isMultiVersion, itemVersionFilter, records]);

  const itemStats = useMemo(() => {
    if (!activeSession) return [];
    if (isMultiVersion && activeSession.answerKeys) {
      if (itemVersionFilter === 'all') {
        return computeMultiVersionItemAnalysis(activeSession.answerKeys, records, {
          baseWeights: activeSession.questionWeights,
          baseBonusIndices: activeSession.bonusQuestions,
          sessionAdjustments: activeSession.questionAdjustments,
        });
      }
      const key = activeSession.answerKeys[itemVersionFilter] ?? activeSession.answerKey;
      return computeItemAnalysis(key, itemAnalysisRecords, {
        baseWeights: activeSession.questionWeights,
        baseBonusIndices: activeSession.bonusQuestions,
        versionAdjustments: getSessionVersionAdjustments(activeSession, itemVersionFilter),
      });
    }
    return computeItemAnalysis(activeSession.answerKey, records, {
      baseWeights: activeSession.questionWeights,
      baseBonusIndices: activeSession.bonusQuestions,
      versionAdjustments: getSessionVersionAdjustments(activeSession, 0),
    });
  }, [activeSession, isMultiVersion, itemVersionFilter, records, itemAnalysisRecords]);

  const weakItemsCount = useMemo(
    () => itemStats.filter((item) => item.isWeak).length,
    [itemStats]
  );

  const visibleItems = useMemo(
    () => (showWeakOnly ? itemStats.filter((item) => item.isWeak) : itemStats),
    [itemStats, showWeakOnly]
  );

  const sortedRecords = useMemo(() => sortScanRecords(records, sortMode), [records, sortMode]);

  async function persistAdjustments(nextAdjustments: SessionQuestionAdjustments | undefined) {
    if (!activeSession) return;
    setIsUpdatingAdjustments(true);
    setErrorMessage(null);
    try {
      const { session: updatedSession, records: updatedRecords } =
        await getGraderStore().updateSessionAdjustments(activeSession.signature, nextAdjustments);
      setRecords(updatedRecords);
      const newAvg =
        updatedRecords.length > 0
          ? Math.round(
              updatedRecords.reduce((sum, r) => sum + r.scorePercent, 0) / updatedRecords.length
            )
          : null;
      setSessions((prev) =>
        prev.map((s) =>
          s.signature === updatedSession.signature
            ? {
                ...updatedSession,
                scanCount: updatedRecords.length,
                averageScore: newAvg,
              }
            : s
        )
      );
      onSessionsChanged?.();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה בשמירת התאמות השאלות.');
    } finally {
      setIsUpdatingAdjustments(false);
    }
  }

  function mutateQuestionAdjustment(
    versionIdx: OptionIndex,
    qIdx: number,
    updater: (rule: EffectiveQuestionRule, current?: QuestionAdjustment) => QuestionAdjustment | undefined
  ) {
    if (!activeSession) return;
    const rule = adjustmentRules[qIdx];
    if (!rule) return;

    const currentSessionAdj = activeSession.questionAdjustments ?? {};
    const nextSessionAdj: SessionQuestionAdjustments = { ...currentSessionAdj };
    const nextVersionMap: Record<number, QuestionAdjustment> = {
      ...(currentSessionAdj[versionIdx] ?? {}),
    };

    const nextEntry = updater(rule, nextVersionMap[qIdx]);
    if (nextEntry) {
      nextVersionMap[qIdx] = nextEntry;
    } else {
      delete nextVersionMap[qIdx];
    }

    if (Object.keys(nextVersionMap).length > 0) {
      nextSessionAdj[versionIdx] = nextVersionMap;
    } else {
      delete nextSessionAdj[versionIdx];
    }

    void persistAdjustments(Object.keys(nextSessionAdj).length > 0 ? nextSessionAdj : undefined);
  }

  function handleSetQuestionMode(
    versionIdx: OptionIndex,
    qIdx: number,
    mode: QuestionAdjustmentMode
  ) {
    mutateQuestionAdjustment(versionIdx, qIdx, (rule, current) => ({
      ...current,
      mode,
      acceptedOptions: current?.acceptedOptions ?? rule.acceptedOptions,
      weight: current?.weight,
      isBonus: current?.isBonus,
    }));
  }

  function handleToggleAcceptedOption(
    versionIdx: OptionIndex,
    qIdx: number,
    optIdx: OptionIndex
  ) {
    mutateQuestionAdjustment(versionIdx, qIdx, (rule, current) => {
      const hasOpt = rule.acceptedOptions.includes(optIdx);
      let nextAccepted: OptionIndex[];
      if (hasOpt) {
        if (rule.acceptedOptions.length <= 1) {
          return current; // Keep at least one accepted option
        }
        nextAccepted = rule.acceptedOptions.filter((o) => o !== optIdx);
      } else {
        nextAccepted = [...rule.acceptedOptions, optIdx].sort((a, b) => a - b);
      }

      return {
        ...current,
        mode: 'normal',
        acceptedOptions: nextAccepted,
      };
    });
  }

  function handleWeightDraftChange(versionIdx: OptionIndex, qIdx: number, raw: string) {
    const draftKey = `${versionIdx}:${qIdx}`;
    setWeightInputDrafts((prev) => ({ ...prev, [draftKey]: raw }));
    const parsed = Number(raw);
    if (raw.trim().length > 0 && Number.isFinite(parsed) && parsed > 0 && parsed <= MAX_QUESTION_WEIGHT) {
      const rounded = roundPoints(parsed);
      mutateQuestionAdjustment(versionIdx, qIdx, (rule, current) => ({
        ...current,
        mode: current?.mode ?? rule.mode,
        weight: rounded,
      }));
    }
  }

  function handleWeightDraftBlur(versionIdx: OptionIndex, qIdx: number) {
    const draftKey = `${versionIdx}:${qIdx}`;
    setWeightInputDrafts((prev) => {
      const next = { ...prev };
      delete next[draftKey];
      return next;
    });
  }

  function handleToggleQuestionBonus(versionIdx: OptionIndex, qIdx: number) {
    mutateQuestionAdjustment(versionIdx, qIdx, (rule, current) => ({
      ...current,
      mode: current?.mode ?? rule.mode,
      isBonus: !rule.isBonus,
    }));
  }

  function handleResetSingleQuestion(versionIdx: OptionIndex, qIdx: number) {
    const draftKey = `${versionIdx}:${qIdx}`;
    setWeightInputDrafts((prev) => {
      if (!(draftKey in prev)) return prev;
      const next = { ...prev };
      delete next[draftKey];
      return next;
    });
    mutateQuestionAdjustment(versionIdx, qIdx, () => undefined);
  }

  function handleResetAllAdjustments() {
    setWeightInputDrafts({});
    void persistAdjustments(undefined);
  }

  function startEditingRow(rec: StoredScanRecord) {
    setEditingRecordId(rec.id);
    setEditStudentName(rec.studentName);
    setEditStudentId(rec.studentId ?? '');
    setEditAnswers([...rec.answers]);
    setEditVersionIndex(rec.detectedVersionIndex);
  }

  function cancelEditingRow() {
    setEditingRecordId(null);
    setEditStudentName('');
    setEditStudentId('');
    setEditAnswers([]);
    setEditVersionIndex(undefined);
  }

  async function saveEditingRow() {
    if (!editingRecordId || !activeSession) return;
    setIsSavingEdit(true);
    setErrorMessage(null);
    try {
      await getGraderStore().updateScanRecord(editingRecordId, {
        studentName: editStudentName,
        studentId: editStudentId,
        answers: editAnswers,
        detectedVersionIndex: isMultiVersion ? editVersionIndex : undefined,
      });
      cancelEditingRow();
      await loadSessionsAndRecords(activeSession.signature);
      onSessionsChanged?.();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה בעדכון פרטי התלמיד.');
    } finally {
      setIsSavingEdit(false);
    }
  }

  async function handleDeleteRow(rec: StoredScanRecord) {
    if (!activeSession) return;
    setErrorMessage(null);
    try {
      await getGraderStore().deleteScanRecord(rec.id);
      setConfirmDeleteRowId(null);
      if (editingRecordId === rec.id) {
        cancelEditingRow();
      }
      await loadSessionsAndRecords(activeSession.signature);
      onSessionsChanged?.();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה במחיקת הסריקה.');
    }
  }

  async function handleDeleteSession() {
    if (!activeSession) return;
    setErrorMessage(null);
    try {
      await getGraderStore().deleteSession(activeSession.signature);
      setConfirmDeleteSession(false);
      cancelEditingRow();
      await loadSessionsAndRecords(null);
      onSessionsChanged?.();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה במחיקת המבחן.');
    }
  }

  async function handleUpdateSessionClass(nextClassId: string) {
    if (!activeSession) return;
    setIsUpdatingClassLink(true);
    setErrorMessage(null);
    try {
      await getGraderStore().updateSessionClass(
        activeSession.signature,
        nextClassId.trim() ? nextClassId.trim() : null
      );
      await loadSessionsAndRecords(activeSession.signature, {
        includeArchived: showArchivedRef.current,
        revealIfArchived: false,
      });
      onSessionsChanged?.();
      setClassAssignOpen(false);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה בעדכון שיוך הכיתה.');
    } finally {
      setIsUpdatingClassLink(false);
    }
  }

  function handleToggleShowArchived() {
    const nextShow = !showArchived;
    showArchivedRef.current = nextShow;
    setShowArchived(nextShow);
    setConfirmDeleteSession(false);
    setRenameOpen(false);
    cancelEditingRow();

    if (nextShow) {
      const targetSig = selectedSessionSignature ?? sessions[0]?.signature ?? null;
      if (targetSig !== selectedSessionSignature) {
        onSelectSession(targetSig);
      } else {
        void loadSessionsAndRecords(targetSig, {
          includeArchived: true,
          revealIfArchived: false,
        });
      }
    } else {
      const currentIsArchived = Boolean(activeSession?.archived);
      const nextSig = currentIsArchived
        ? (activeSessions[0]?.signature ?? null)
        : selectedSessionSignature;
      if (nextSig !== selectedSessionSignature) {
        onSelectSession(nextSig);
      } else {
        void loadSessionsAndRecords(nextSig, {
          includeArchived: false,
          revealIfArchived: false,
        });
      }
    }
  }

  async function handleSetSessionArchived(archived: boolean) {
    if (!activeSession) return;
    setIsUpdatingArchive(true);
    setErrorMessage(null);
    setStatusFeedback(null);
    try {
      const titleForFeedback = activeSession.title;
      const sig = activeSession.signature;
      await getGraderStore().setSessionArchived(sig, archived);
      setConfirmDeleteSession(false);
      setRenameOpen(false);
      cancelEditingRow();

      let nextSig: string | null = sig;
      let nextIncludeArchived = showArchivedRef.current;

      if (archived && !showArchivedRef.current) {
        const remainingActive = sessions.filter((s) => s.signature !== sig && !s.archived);
        nextSig = remainingActive[0]?.signature ?? null;
      } else if (!archived) {
        const remainingArchived = sessions.filter(
          (s) => s.signature !== sig && Boolean(s.archived)
        );
        if (remainingArchived.length === 0) {
          nextIncludeArchived = false;
          showArchivedRef.current = false;
          setShowArchived(false);
        }
      }

      if (nextSig !== selectedSessionSignature) {
        onSelectSession(nextSig);
      }
      await loadSessionsAndRecords(nextSig, {
        includeArchived: nextIncludeArchived,
        revealIfArchived: false,
      });
      onSessionsChanged?.();
      setStatusFeedback(
        archived
          ? `הבוחן "${titleForFeedback}" הועבר לארכיון — הציונים נשמרו וניתן לשחזר בכל עת.`
          : `הבוחן "${titleForFeedback}" שוחזר לרשימת הבחנים הפעילים.`
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה בעדכון מצב הארכיון.');
    } finally {
      setIsUpdatingArchive(false);
    }
  }

  async function handleSaveRename(event?: React.FormEvent, overrideTitle?: string) {
    event?.preventDefault();
    if (!activeSession) return;
    setIsRenaming(true);
    setErrorMessage(null);
    setStatusFeedback(null);
    try {
      const rawNext = overrideTitle !== undefined ? overrideTitle : renameDraft;
      const updated = await getGraderStore().renameSession(activeSession.signature, rawNext);
      setRenameOpen(false);
      await loadSessionsAndRecords(activeSession.signature, {
        includeArchived: showArchivedRef.current,
        revealIfArchived: false,
      });
      onSessionsChanged?.();
      const restoredOriginal = !rawNext.trim() || (!updated.originalTitle && overrideTitle === '');
      setStatusFeedback(
        restoredOriginal
          ? `שם הבוחן שוחזר לשם המקורי: "${updated.title}".`
          : `שם הבוחן עודכן ל-"${updated.title}".`
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'שגיאה בשינוי שם הבוחן.');
    } finally {
      setIsRenaming(false);
    }
  }

  function handleDownloadCsv() {
    if (!activeSession || sortedRecords.length === 0) return;
    downloadExcelCsv(activeSession, sortedRecords);
  }

  async function handleDownloadMashovCsv() {
    if (!activeSession || records.length === 0) return;
    let latestRosters = rosters;
    try {
      latestRosters = await getGraderStore().listRosters();
    } catch {
      // Non-fatal; export proceeds using studentId values already on scan records
    }
    downloadMashovCsv(activeSession, records, latestRosters);
  }

  async function handleCopyTable() {
    if (!activeSession || sortedRecords.length === 0) return;
    const tsv = buildClipboardTsv(activeSession, sortedRecords);
    const ok = await copyTextToClipboard(tsv);
    setCopyFeedback(
      ok
        ? 'הטבלה הועתקה ללוח — ניתן להדביק ישירות באקסל, Google Sheets או משו״ב.'
        : 'לא ניתן להעתיק אוטומטית בדפדפן זה — השתמש בהורדת CSV.'
    );
    setTimeout(() => setCopyFeedback(null), 4000);
  }

  async function handleCopyAiAnalysis() {
    if (!activeSession || records.length === 0) return;
    if (aiCopyResetTimerRef.current !== null) {
      window.clearTimeout(aiCopyResetTimerRef.current);
      aiCopyResetTimerRef.current = null;
    }

    const analysisText = buildAiAnalysisExport(activeSession, records);
    if (!analysisText) return;

    const ok = await copyTextToClipboard(analysisText);
    if (ok) {
      setErrorMessage(null);
      setAiCopyState('copied');
      aiCopyResetTimerRef.current = window.setTimeout(() => {
        setAiCopyState('idle');
        aiCopyResetTimerRef.current = null;
      }, 2000);
    } else {
      setAiCopyState('idle');
      setErrorMessage('לא ניתן להעתיק אוטומטית בדפדפן זה.');
    }
  }

  if (isLoading && sessions.length === 0) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="flex items-center justify-center gap-3 rounded-2xl border border-slate-200 bg-white p-10 text-sm font-semibold text-slate-600 shadow-xs">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-blue-700 border-t-transparent" />
          <span>טוען ציונים...</span>
        </div>
      </div>
    );
  }

  if (!activeSession) {
    if (archivedSessions.length > 0) {
      return (
        <div className="mx-auto max-w-3xl space-y-4 px-4 py-10 sm:px-6">
          {statusFeedback && (
            <div
              role="status"
              className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-bold text-emerald-800"
            >
              <span>✓ {statusFeedback}</span>
              <button
                type="button"
                onClick={() => setStatusFeedback(null)}
                className="rounded-md px-1.5 py-0.5 text-emerald-700 hover:bg-emerald-100"
                aria-label="סגור הודעה"
              >
                ✕
              </button>
            </div>
          )}

          <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-50 text-2xl">
              📦
            </div>
            <h2 className="text-xl font-extrabold text-slate-900">אין כרגע בחנים פעילים</h2>
            <p className="mx-auto max-w-md text-sm text-slate-500">
              {archivedSessions.length === 1
                ? 'בוחן שמור אחד נמצא בארכיון. כל הציונים נשמרו וניתן להציג אותם כאן בכל עת או מתוך לשונית ״כיתות״.'
                : `${archivedSessions.length} בחנים שמורים נמצאים בארכיון. כל הציונים נשמרו וניתן להציג אותם כאן בכל עת או מתוך לשונית ״כיתות״.`}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
              <button
                type="button"
                onClick={handleToggleShowArchived}
                className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-3 text-sm font-extrabold text-amber-900 shadow-2xs transition hover:bg-amber-100"
              >
                הצג ארכיון ({archivedSessions.length})
              </button>
              <button
                type="button"
                onClick={onGoToScanner}
                className="rounded-xl bg-blue-700 px-5 py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-blue-800"
              >
                עבור לסריקת מבחנים
              </button>
            </div>
          </section>
        </div>
      );
    }

    return (
      <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 text-2xl">
            📊
          </div>
          <h2 className="text-xl font-extrabold text-slate-900">אין עדיין ציונים שמורים</h2>
          <p className="mx-auto max-w-md text-sm text-slate-500">
            סרוק דפי תשובות בלשונית &ldquo;סריקה&rdquo; — כל הדפים מקובצים אוטומטית לפי מבחן
            ונשמרים מקומית במכשיר.
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={onGoToScanner}
              className="rounded-xl bg-blue-700 px-6 py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-blue-800"
            >
              עבור לסריקת מבחנים
            </button>
          </div>
        </section>
      </div>
    );
  }

  // Secondary quiz-level actions consolidated behind the quiz header ⋮ menu
  const quizMenuItems: ActionMenuItem[] = [
    {
      id: 'rename-quiz',
      label: 'שנה שם בוחן',
      onSelect: () => {
        setRenameDraft(activeSession.title);
        setRenameOpen(true);
        setConfirmDeleteSession(false);
        setClassAssignOpen(false);
      },
    },
    {
      id: 'adjustments',
      label: adjustmentsOpen ? 'הסתר התאמת שאלות / ביטול שאלה' : 'התאמת שאלות / ביטול שאלה',
      badge: activeAdjustmentsCount > 0 ? String(activeAdjustmentsCount) : undefined,
      onSelect: () => setAdjustmentsOpen((prev) => !prev),
    },
    {
      id: 'analytics',
      label: analyticsOpen ? 'הסתר ניתוח שאלות ומסיחים' : 'ניתוח שאלות ומסיחים',
      badge: weakItemsCount > 0 ? `${weakItemsCount} חלשות` : undefined,
      onSelect: () => setAnalyticsOpen((prev) => !prev),
    },
    ...(!linkedClass
      ? [
          {
            id: 'create-class-from-quiz',
            label: 'צור כיתה מבוחן זה',
            badge: extractedStudents.length > 0 ? String(extractedStudents.length) : undefined,
            onSelect: () => setCreateClassOpen(true),
          } satisfies ActionMenuItem,
        ]
      : []),
    ...(rosters.length > 0
      ? [
          {
            id: 'assign-class',
            label: linkedClass ? `שנה שיוך כיתה (${linkedClass.name})` : 'שייך לכיתה',
            onSelect: () => setClassAssignOpen((prev) => !prev),
          } satisfies ActionMenuItem,
        ]
      : []),
    ...(safeQuizUrl
      ? [
          {
            id: 'quiz-doc',
            label: 'פתח מסמך המבחן',
            href: safeQuizUrl,
            dividerBefore: true,
          } satisfies ActionMenuItem,
        ]
      : []),
    ...safeVersionUrls.map(
      (item, idx): ActionMenuItem => ({
        id: `quiz-doc-v-${item.versionIndex}`,
        label: `פתח מסמך ${item.label}`,
        href: item.url,
        dividerBefore: idx === 0 && !safeQuizUrl,
      })
    ),
    ...(activeSession.archived
      ? [
          {
            id: 'restore-archive-quiz',
            label: 'שחזר מארכיון',
            dividerBefore: true,
            disabled: isUpdatingArchive,
            onSelect: () => void handleSetSessionArchived(false),
          } satisfies ActionMenuItem,
        ]
      : []),
    {
      id: 'delete-quiz',
      label: 'מחיקת מבחן',
      danger: true,
      dividerBefore: !activeSession.archived,
      onSelect: () => {
        setRenameOpen(false);
        setConfirmDeleteSession(true);
      },
    },
  ];

  return (
    <div className="mx-auto w-full max-w-6xl min-w-0 space-y-5 overflow-x-hidden px-4 py-6 sm:px-6 lg:px-8">
      {/* Uncluttered Primary Quiz Header, Compact Summary Strip & Export Toolbar */}
      <section className="min-w-0 max-w-full space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="break-words text-xl font-extrabold text-slate-900">
                {activeSession.title}
              </h2>
              {activeSession.archived && (
                <span className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-800">
                  בארכיון
                </span>
              )}
              {linkedClass && (
                <span className="rounded-lg bg-blue-50 px-2.5 py-0.5 text-xs font-bold text-blue-800">
                  {linkedClass.name}
                  {linkedClass.schoolYear ? ` • ${linkedClass.schoolYear}` : ''}
                </span>
              )}
              {activeSession.version && (
                <span className="rounded-lg bg-slate-900 px-2 py-0.5 text-xs font-bold text-white">
                  {activeSession.version}
                </span>
              )}
              {activeAdjustmentsCount > 0 && (
                <button
                  type="button"
                  onClick={() => setAdjustmentsOpen(true)}
                  className="rounded-lg bg-indigo-100 px-2 py-0.5 text-xs font-bold text-indigo-800 transition hover:bg-indigo-200"
                >
                  {activeAdjustmentsCount === 1
                    ? 'התאמת שאלה אחת'
                    : `${activeAdjustmentsCount} התאמות פעילות`}
                </button>
              )}
            </div>
            <p className="text-xs text-slate-500">
              {activeSession.answerKey.length} שאלות • עדכון אחרון:{' '}
              {formatDateTimeHe(activeSession.updatedAt)}
            </p>
          </div>

          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            {archivedSessions.length > 0 && (
              <button
                type="button"
                aria-pressed={showArchived}
                onClick={handleToggleShowArchived}
                className={`shrink-0 rounded-xl border px-3 py-2 text-xs font-bold transition ${
                  showArchived
                    ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                    : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {showArchived
                  ? `מציג ארכיון (${archivedSessions.length})`
                  : `הצג ארכיון (${archivedSessions.length})`}
              </button>
            )}

            {visibleSessions.length > 1 && (
              <select
                id="session-selector"
                aria-label="בחר מבחן"
                value={activeSession.signature}
                onChange={(e) => {
                  setConfirmDeleteSession(false);
                  setRenameOpen(false);
                  cancelEditingRow();
                  onSelectSession(e.target.value);
                }}
                className="min-w-0 max-w-[210px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 shadow-2xs focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none sm:max-w-xs sm:text-sm"
              >
                {visibleSessions.map((s) => {
                  const cls = s.classId ? rosterById.get(s.classId) : undefined;
                  return (
                    <option key={s.signature} value={s.signature}>
                      {s.archived ? '[בארכיון] ' : ''}
                      {cls ? `[${cls.name}] ` : ''}
                      {s.title}
                      {s.version ? ` (${s.version})` : ''} — {s.scanCount}
                    </option>
                  );
                })}
              </select>
            )}

            <ActionMenu ariaLabel="פעולות נוספות למבחן" items={quizMenuItems} />
          </div>
        </div>

        {/* Compact Summary Strip */}
        <div
          aria-label="סיכום ציונים"
          className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-2 rounded-xl bg-slate-50 px-4 py-2.5 text-sm"
        >
          <div className="flex items-baseline gap-1.5">
            <span className="text-xs font-semibold text-slate-500">נבדקו:</span>
            <span className="text-lg font-black text-slate-900">{summary.count}</span>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-xs font-semibold text-slate-500">ממוצע:</span>
            <span className="text-lg font-black text-blue-700">
              {summary.average !== null ? summary.average : '—'}
            </span>
          </div>
          {summary.median !== null && (
            <div className="flex items-baseline gap-1.5">
              <span className="text-xs font-semibold text-slate-500">חציון:</span>
              <span className="font-extrabold text-slate-800">{summary.median}</span>
            </div>
          )}
          {summary.min !== null && summary.max !== null && (
            <div className="flex items-baseline gap-1.5">
              <span className="text-xs font-semibold text-slate-500">טווח:</span>
              <span dir="ltr" className="font-bold text-slate-700">
                {summary.min}–{summary.max}
              </span>
            </div>
          )}
        </div>

        {/* Primary Export & Scan Actions */}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={records.length === 0}
            onClick={() => void handleDownloadMashovCsv()}
            className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-extrabold text-white shadow-2xs transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-300"
          >
            ייצוא למשו״ב
          </button>

          <button
            type="button"
            disabled={sortedRecords.length === 0}
            onClick={handleDownloadCsv}
            className="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-extrabold text-white shadow-2xs transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300"
          >
            CSV לאקסל
          </button>

          <button
            type="button"
            disabled={sortedRecords.length === 0}
            onClick={() => void handleCopyTable()}
            className="rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-bold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            העתק טבלה
          </button>

          <button
            type="button"
            disabled={records.length === 0}
            onClick={() => void handleCopyAiAnalysis()}
            title="העתק סיכום אנונימי של תוצאות הבוחן להדבקה ב-AI (ללא שמות תלמידים)"
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2.5 text-sm font-bold transition disabled:cursor-not-allowed disabled:opacity-50 ${
              aiCopyState === 'copied'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                : 'border-slate-300 bg-white text-slate-700 hover:border-indigo-300 hover:bg-indigo-50/70 hover:text-indigo-800'
            }`}
          >
            {aiCopyState === 'copied' ? (
              <span>הועתק! ✓</span>
            ) : (
              <>
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-4 w-4 shrink-0"
                  aria-hidden="true"
                >
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
                <span>העתק ניתוח ל-AI</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onGoToScanner}
            className="rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs font-extrabold text-blue-800 transition hover:bg-blue-100 sm:mr-auto sm:text-sm"
          >
            + סרוק דף נוסף
          </button>

          {!activeSession.archived && (
            <button
              type="button"
              disabled={isUpdatingArchive}
              onClick={() => void handleSetSessionArchived(true)}
              className="rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-bold text-slate-700 transition hover:border-amber-300 hover:bg-amber-50 hover:text-amber-900 disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm"
            >
              {isUpdatingArchive ? 'מעביר לארכיון...' : 'העבר לארכיון'}
            </button>
          )}
        </div>

        {/* Inline Rename Quiz Bar (opened from quiz ⋮ menu) */}
        {renameOpen && (
          <form
            onSubmit={(e) => void handleSaveRename(e)}
            className="space-y-2 rounded-xl border border-blue-200 bg-blue-50/60 px-3.5 py-3 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="rename-quiz-input" className="font-bold text-blue-950">
                שינוי שם הבוחן (לתצוגה ולקובצי הייצוא בלבד — דפים נוספים שיסרקו ימשיכו להתחבר לבוחן זה):
              </label>
              {activeSession.originalTitle &&
                activeSession.originalTitle !== activeSession.title && (
                  <button
                    type="button"
                    disabled={isRenaming}
                    onClick={() => void handleSaveRename(undefined, '')}
                    className="rounded-lg px-2 py-1 font-bold text-blue-800 hover:bg-blue-100 disabled:opacity-50"
                  >
                    אפס לשם המקורי ({activeSession.originalTitle})
                  </button>
                )}
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <input
                id="rename-quiz-input"
                type="text"
                autoFocus
                value={renameDraft}
                maxLength={MAX_CUSTOM_QUIZ_TITLE_LENGTH}
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setRenameOpen(false);
                  }
                }}
                placeholder={activeSession.originalTitle ?? activeSession.title}
                className="min-w-0 flex-1 rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-900 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
              />
              <button
                type="submit"
                disabled={isRenaming}
                className="rounded-lg bg-blue-700 px-3.5 py-1.5 font-bold text-white transition hover:bg-blue-800 disabled:bg-slate-300"
              >
                {isRenaming ? 'שומר...' : 'שמור שם'}
              </button>
              <button
                type="button"
                disabled={isRenaming}
                onClick={() => setRenameOpen(false)}
                className="rounded-lg px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-white"
              >
                ביטול
              </button>
            </div>
          </form>
        )}

        {/* Inline Class Assignment Bar (opened from quiz ⋮ menu) */}
        {classAssignOpen && rosters.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50/60 px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="assign-session-class" className="font-bold text-blue-950">
                שיוך המבחן לכיתה:
              </label>
              <select
                id="assign-session-class"
                disabled={isUpdatingClassLink}
                value={activeSession.classId ?? ''}
                onChange={(e) => void handleUpdateSessionClass(e.target.value)}
                className="rounded-lg border border-blue-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:border-blue-600 focus:outline-none"
              >
                <option value="">ללא שיוך לכיתה</option>
                {rosters.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                    {r.schoolYear ? ` (${r.schoolYear})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => setClassAssignOpen(false)}
              className="rounded-lg px-2 py-1 font-semibold text-blue-900 hover:bg-blue-100"
            >
              סגור
            </button>
          </div>
        )}

        {/* Inline Delete Quiz Confirmation (opened from quiz ⋮ menu) */}
        {confirmDeleteSession && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs">
            <span className="font-bold text-red-900">
              למחוק את המבחן &ldquo;{activeSession.title}&rdquo; ואת כל {records.length} הסריקות?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleDeleteSession()}
                className="rounded-lg bg-red-600 px-3 py-1.5 font-bold text-white hover:bg-red-700"
              >
                אישור מחיקה
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteSession(false)}
                className="rounded-lg px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-white"
              >
                ביטול
              </button>
            </div>
          </div>
        )}

        {statusFeedback && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-800"
          >
            <span>✓ {statusFeedback}</span>
            <button
              type="button"
              onClick={() => setStatusFeedback(null)}
              className="rounded-md px-1.5 py-0.5 text-emerald-700 hover:bg-emerald-100"
              aria-label="סגור הודעה"
            >
              ✕
            </button>
          </div>
        )}

        {copyFeedback && (
          <div
            role="status"
            className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-800"
          >
            ✓ {copyFeedback}
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-800"
          >
            {errorMessage}
          </div>
        )}
      </section>

      {/* Retroactive Question Adjustments Panel (opened on demand via quiz header ⋮ menu) */}
      {adjustmentsOpen && (
        <section className="min-w-0 max-w-full overflow-hidden rounded-2xl border border-indigo-200 bg-white shadow-sm">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3.5 sm:px-6">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-extrabold text-slate-900">התאמת שאלות / ביטול שאלה</h3>
              {activeAdjustmentsCount > 0 && (
                <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-[11px] font-bold text-indigo-800">
                  {activeAdjustmentsCount === 1
                    ? 'התאמה אחת פעילה'
                    : `${activeAdjustmentsCount} התאמות פעילות`}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setAdjustmentsOpen(false)}
              className="rounded-lg px-2.5 py-1 text-xs font-bold text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            >
              סגור ✕
            </button>
          </div>

          <div className="space-y-4 px-5 pt-4 pb-5 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-500">
                כל שינוי נשמר מקומית ומחשב מיידית מחדש את כל הציונים, המדדים, ניתוח השאלות והייצוא — ללא סריקה מחדש.
              </p>
              <button
                type="button"
                disabled={isUpdatingAdjustments || activeAdjustmentsCount === 0}
                onClick={handleResetAllAdjustments}
                className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45"
              >
                איפוס התאמות
              </button>
            </div>

            {isMultiVersion && (
              <div
                role="tablist"
                aria-label="בחירת טור להתאמת שאלות"
                className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-1.5"
              >
                {OPTION_INDICES.slice(0, versionCount).map((vIdx) => {
                  const vAdjCount = countVersionAdjustments(
                    activeSession.questionAdjustments,
                    vIdx
                  );
                  const isSelected = effectiveAdjVersionTab === vIdx;
                  return (
                    <button
                      key={vIdx}
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      onClick={() => setAdjustmentVersionTab(vIdx)}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-extrabold transition ${
                        isSelected
                          ? 'bg-blue-700 text-white shadow-2xs'
                          : 'bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span>{getVersionLabel(vIdx)}</span>
                      {vAdjCount > 0 && (
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                            isSelected
                              ? 'bg-blue-500 text-white'
                              : 'bg-indigo-100 text-indigo-800'
                          }`}
                        >
                          {vAdjCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="max-h-[420px] space-y-2 overflow-y-auto pl-1">
              {adjustmentRules.map((rule) => {
                const qIdx = rule.questionIndex;
                const qNumber = qIdx + 1;
                const draftKey = `${effectiveAdjVersionTab}:${qIdx}`;
                const weightVal = weightInputDrafts[draftKey] ?? formatPoints(rule.weight);

                return (
                  <div
                    key={qIdx}
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs transition ${
                      rule.isAdjusted
                        ? 'border-indigo-300 bg-indigo-50/40'
                        : 'border-slate-200 bg-slate-50/40'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="w-7 font-extrabold text-slate-800">{qNumber}.</span>
                      <span className="text-[11px] text-slate-500">
                        מקורי:{' '}
                        <strong className="text-slate-700">
                          {optionIndexToHebrew(rule.originalCorrectOption)}
                        </strong>
                      </span>

                      {/* 3-way adjustment mode selector */}
                      <div
                        role="group"
                        aria-label={`מצב התאמה לשאלה ${qNumber}`}
                        className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5"
                      >
                        {ADJUSTMENT_MODE_OPTIONS.map((opt) => {
                          const active = rule.mode === opt.mode;
                          const activeCls =
                            opt.mode === 'dropped'
                              ? 'bg-slate-700 text-white'
                              : opt.mode === 'full_credit'
                                ? 'bg-emerald-600 text-white'
                                : 'bg-blue-700 text-white';
                          return (
                            <button
                              key={opt.mode}
                              type="button"
                              disabled={isUpdatingAdjustments}
                              onClick={() =>
                                handleSetQuestionMode(effectiveAdjVersionTab, qIdx, opt.mode)
                              }
                              className={`rounded-md px-2 py-1 text-[11px] font-bold transition ${
                                active ? activeCls : 'text-slate-600 hover:bg-slate-100'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {/* Multi-answer accepted options selector (active in normal mode) */}
                      <div
                        aria-label={`תשובות מתקבלות לשאלה ${qNumber}`}
                        className={`flex items-center gap-1 ${
                          rule.mode !== 'normal' ? 'pointer-events-none opacity-40' : ''
                        }`}
                      >
                        <span className="text-[11px] font-semibold text-slate-500">מתקבל:</span>
                        {OPTION_INDICES.map((optIdx) => {
                          const isAccepted = rule.acceptedOptions.includes(optIdx);
                          return (
                            <button
                              key={optIdx}
                              type="button"
                              aria-pressed={isAccepted}
                              disabled={isUpdatingAdjustments || rule.mode !== 'normal'}
                              onClick={() =>
                                handleToggleAcceptedOption(effectiveAdjVersionTab, qIdx, optIdx)
                              }
                              className={`h-6 w-6 rounded-md text-[11px] font-bold transition ${
                                isAccepted
                                  ? 'bg-emerald-600 text-white shadow-2xs'
                                  : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                              }`}
                            >
                              {HEBREW_OPTIONS[optIdx]}
                            </button>
                          );
                        })}
                      </div>

                      {/* Retroactive weight & bonus controls */}
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          inputMode="decimal"
                          min={0.5}
                          max={MAX_QUESTION_WEIGHT}
                          step="any"
                          disabled={isUpdatingAdjustments}
                          aria-label={`משקל נקודות לשאלה ${qNumber}`}
                          title="ניקוד השאלה"
                          value={weightVal}
                          onChange={(e) =>
                            handleWeightDraftChange(effectiveAdjVersionTab, qIdx, e.target.value)
                          }
                          onBlur={() => handleWeightDraftBlur(effectiveAdjVersionTab, qIdx)}
                          className="h-6 w-12 rounded-md border border-slate-300 bg-white px-1 text-center text-[11px] font-bold text-slate-800 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
                        />
                        <button
                          type="button"
                          aria-pressed={rule.isBonus}
                          disabled={isUpdatingAdjustments}
                          onClick={() => handleToggleQuestionBonus(effectiveAdjVersionTab, qIdx)}
                          className={`h-6 rounded-md px-1.5 text-[10px] font-bold transition ${
                            rule.isBonus
                              ? 'bg-indigo-600 text-white'
                              : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          בונוס
                        </button>
                      </div>

                      {rule.isAdjusted && (
                        <button
                          type="button"
                          disabled={isUpdatingAdjustments}
                          onClick={() => handleResetSingleQuestion(effectiveAdjVersionTab, qIdx)}
                          className="text-[11px] font-semibold text-indigo-700 underline hover:text-indigo-900"
                        >
                          איפוס
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* Item & Distractor Analysis Section (opened on demand via quiz header ⋮ menu) */}
      {analyticsOpen && (
        <section className="min-w-0 max-w-full overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-base font-extrabold text-slate-900">ניתוח שאלות ומסיחים</h3>
              <p className="mt-0.5 text-xs text-slate-500">
                התפלגות תשובות לכל שאלה (א / ב / ג / ד / ריק). שאלות מתחת ל-
                {WEAK_QUESTION_THRESHOLD_PERCENT}% מסומנות להבלטת טעויות נפוצות.
              </p>
            </div>

            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {weakItemsCount > 0 && (
                <span className="rounded-full bg-red-100 px-3 py-1 text-xs font-bold text-red-800">
                  {weakItemsCount} שאלות חלשות (&lt;{WEAK_QUESTION_THRESHOLD_PERCENT}%)
                </span>
              )}
              <div className="flex rounded-xl bg-slate-100 p-1 text-xs font-bold">
                <button
                  type="button"
                  onClick={() => setShowWeakOnly(false)}
                  className={`rounded-lg px-3 py-1 transition ${
                    !showWeakOnly ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'
                  }`}
                >
                  כל השאלות ({itemStats.length})
                </button>
                <button
                  type="button"
                  onClick={() => setShowWeakOnly(true)}
                  className={`rounded-lg px-3 py-1 transition ${
                    showWeakOnly ? 'bg-white text-red-700 shadow-2xs' : 'text-slate-600'
                  }`}
                >
                  חלשות בלבד ({weakItemsCount})
                </button>
              </div>
              <button
                type="button"
                onClick={() => setAnalyticsOpen(false)}
                className="rounded-lg px-2.5 py-1 text-xs font-bold text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                סגור ✕
              </button>
            </div>
          </div>

        {/* Multi-version filter bar so per-question stats remain meaningful per version */}
        {isMultiVersion && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
            <div
              role="tablist"
              aria-label="סינון ניתוח שאלות לפי טור"
              className="flex flex-wrap items-center gap-1.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={itemVersionFilter === 'all'}
                onClick={() => setItemVersionFilter('all')}
                className={`rounded-lg px-2.5 py-1 text-xs font-extrabold transition ${
                  itemVersionFilter === 'all'
                    ? 'bg-blue-700 text-white shadow-2xs'
                    : 'bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                כל הטורים ({records.length})
              </button>
              {OPTION_INDICES.slice(0, versionCount).map((vIdx) => (
                <button
                  key={vIdx}
                  type="button"
                  role="tab"
                  aria-selected={itemVersionFilter === vIdx}
                  onClick={() => setItemVersionFilter(vIdx)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-extrabold transition ${
                    itemVersionFilter === vIdx
                      ? 'bg-blue-700 text-white shadow-2xs'
                      : 'bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {getVersionLabel(vIdx)} ({versionRecordCounts[vIdx] ?? 0})
                </button>
              ))}
            </div>
            {itemVersionFilter === 'all' && (
              <span className="text-[11px] text-slate-500">
                בחר טור ספציפי לניתוח מסיחים מדויק לפי מפתח הטור
              </span>
            )}
          </div>
        )}

        {itemAnalysisRecords.length === 0 ? (
          <p className="mt-4 rounded-xl bg-slate-50 p-4 text-center text-xs text-slate-500">
            {isMultiVersion && itemVersionFilter !== 'all'
              ? `אין עדיין סריקות עבור ${getVersionLabel(itemVersionFilter)}.`
              : 'אין סריקות בסשן זה עדיין.'}
          </p>
        ) : visibleItems.length === 0 ? (
          <p className="mt-4 rounded-xl bg-emerald-50 p-4 text-center text-xs font-semibold text-emerald-800">
            מצוין! אין אף שאלה מתחת ל-{WEAK_QUESTION_THRESHOLD_PERCENT}% הצלחה בכיתה.
          </p>
        ) : (
          <div className="relative mt-4 w-full max-w-full overflow-x-auto overscroll-x-contain">
            <table className="w-full min-w-[680px] border-collapse text-right text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="px-3 py-2.5 font-bold">שאלה</th>
                  <th className="px-2.5 py-2.5 font-bold">מפתח</th>
                  <th className="w-40 px-3 py-2.5 font-bold">% הצלחה</th>
                  {OPTION_INDICES.map((optIdx) => (
                    <th key={optIdx} className="px-2.5 py-2.5 text-center font-bold">
                      {HEBREW_OPTIONS[optIdx]}
                    </th>
                  ))}
                  <th className="px-2.5 py-2.5 text-center font-bold">ריק</th>
                  <th className="px-3 py-2.5 font-bold">מסיח נפוץ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleItems.map((item) => {
                  const isDropped = item.adjustmentMode === 'dropped';
                  const isFullCredit = item.adjustmentMode === 'full_credit';
                  const acceptedOpts =
                    item.acceptedOptions !== undefined
                      ? item.acceptedOptions
                      : item.correctOption !== null
                        ? [item.correctOption]
                        : null;

                  const pctBarCls = item.isWeak
                    ? 'bg-red-500'
                    : item.correctPercent >= 80
                      ? 'bg-emerald-500'
                      : 'bg-blue-500';
                  const pctTextCls = item.isWeak
                    ? 'text-red-700'
                    : item.correctPercent >= 80
                      ? 'text-emerald-700'
                      : 'text-blue-700';

                  return (
                    <tr
                      key={item.questionIndex}
                      className={
                        isDropped
                          ? 'bg-slate-50/90 text-slate-500'
                          : item.isWeak
                            ? 'bg-red-50/60'
                            : 'hover:bg-slate-50/70'
                      }
                    >
                      <td className="px-3 py-2.5 font-extrabold text-slate-800">
                        <div className="flex flex-wrap items-center gap-1">
                          <span>{item.questionNumber}.</span>
                          {isDropped && (
                            <span className="rounded-md bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                              בוטלה
                            </span>
                          )}
                          {isFullCredit && (
                            <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                              ניקוד מלא
                            </span>
                          )}
                          {item.isBonus && (
                            <span className="rounded-md bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-indigo-800">
                              בונוס
                            </span>
                          )}
                          {hasCustomPoints && item.weight !== undefined && (
                            <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                              {formatPoints(item.weight)} נק׳
                            </span>
                          )}
                          {item.isWeak && (
                            <span className="rounded-md bg-red-100 px-1.5 py-0.5 text-[10px] font-extrabold text-red-800">
                              חלשה
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-2.5 py-2.5">
                        {isDropped ? (
                          <span className="text-slate-400">—</span>
                        ) : acceptedOpts !== null && acceptedOpts.length > 0 ? (
                          <span className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-md bg-emerald-100 px-1.5 text-xs font-extrabold text-emerald-800">
                            {acceptedOpts.map((o) => optionIndexToHebrew(o)).join('/')}
                          </span>
                        ) : (
                          <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                            לפי טור
                          </span>
                        )}
                      </td>

                      <td className="px-3 py-2.5">
                        {isDropped ? (
                          <span className="text-xs font-semibold text-slate-400">בוטלה</span>
                        ) : (
                          <div className="flex items-center gap-2">
                            <span className={`w-10 font-extrabold ${pctTextCls}`}>
                              {item.correctPercent}%
                            </span>
                            <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-200">
                              <div
                                className={`h-full rounded-full ${pctBarCls}`}
                                style={{ width: `${item.correctPercent}%` }}
                              />
                            </div>
                          </div>
                        )}
                      </td>

                      {OPTION_INDICES.map((optIdx) => {
                        const count = item.optionCounts[optIdx];
                        const pct = item.optionPercents[optIdx];
                        const isCorrect =
                          !isDropped && acceptedOpts !== null && acceptedOpts.includes(optIdx);
                        const isTopDistractor =
                          !isCorrect && item.topDistractor?.optionIndex === optIdx && count > 0;

                        return (
                          <td key={optIdx} className="px-2 py-2 text-center">
                            <div
                              className={`inline-flex min-w-[54px] flex-col items-center rounded-lg px-2 py-1 ${
                                isCorrect
                                  ? 'bg-emerald-100/90 font-extrabold text-emerald-900'
                                  : isTopDistractor
                                    ? 'bg-amber-100 font-bold text-amber-950'
                                    : 'text-slate-600'
                              }`}
                            >
                              <span>{pct}%</span>
                              <span className="text-[10px] opacity-75">({count})</span>
                            </div>
                          </td>
                        );
                      })}

                      <td className="px-2 py-2 text-center">
                        <div className="inline-flex min-w-[46px] flex-col items-center rounded-lg px-1.5 py-1 text-slate-500">
                          <span>{item.blankPercent}%</span>
                          <span className="text-[10px] opacity-75">({item.blankCount})</span>
                        </div>
                      </td>

                      <td className="px-3 py-2.5 text-slate-700">
                        {item.topDistractor ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 font-bold text-amber-950">
                            <span>{optionIndexToHebrew(item.topDistractor.optionIndex)}</span>
                            <span className="font-normal">
                              ({item.topDistractor.percent}%)
                            </span>
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        </section>
      )}

      {/* Clean Alphabetically Sorted Student Grades Table */}
      <section className="min-w-0 max-w-full overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-extrabold text-slate-900">
            ציוני תלמידים ({records.length})
          </h3>

          <div className="flex min-w-0 items-center gap-2">
            <label htmlFor="grades-sort-select" className="shrink-0 text-xs font-bold text-slate-600">
              מיון:
            </label>
            <select
              id="grades-sort-select"
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as GradesSortMode)}
              className="min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
            >
              <option value="name_asc">שם תלמיד/ה (א–ת)</option>
              <option value="score_desc">ציון (גבוה לנמוך)</option>
              <option value="score_asc">ציון (נמוך לגבוה)</option>
              <option value="time_desc">זמן סריקה (חדש קודם)</option>
              <option value="time_asc">זמן סריקה (ישן קודם)</option>
            </select>
          </div>
        </div>

        {sortedRecords.length === 0 ? (
          <p className="mt-4 rounded-xl bg-slate-50 p-6 text-center text-xs text-slate-500">
            אין תלמידים שמורים במבחן זה.
          </p>
        ) : (
          <div className="relative mt-4 w-full max-w-full overflow-x-auto overscroll-x-contain">
            <table className="w-full min-w-[460px] border-collapse text-right text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                  <th className="w-10 px-3 py-2.5 font-bold">#</th>
                  <th className="px-3 py-2.5 font-bold">שם תלמיד/ה</th>
                  {isMultiVersion && <th className="px-3 py-2.5 font-bold">טור</th>}
                  <th className="px-3 py-2.5 font-bold">ציון</th>
                  {hasCustomPoints && <th className="px-3 py-2.5 font-bold">נקודות</th>}
                  <th className="px-3 py-2.5 font-bold">תשובות נכונות</th>
                  <th className="hidden px-3 py-2.5 font-bold sm:table-cell">נסרק ב-</th>
                  <th aria-label="פעולות" className="w-12 px-2 py-2.5 text-left font-bold" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sortedRecords.map((rec, idx) => {
                  const isEditing = editingRecordId === rec.id;
                  const isConfirmingDelete = confirmDeleteRowId === rec.id;
                  const scoreBadgeCls =
                    rec.scorePercent >= 80
                      ? 'bg-emerald-100 text-emerald-800'
                      : rec.scorePercent >= 60
                        ? 'bg-blue-100 text-blue-800'
                        : 'bg-red-100 text-red-800';
                  const rowVersionLabel =
                    rec.versionLabel ??
                    (rec.detectedVersionIndex !== undefined
                      ? getVersionLabel(rec.detectedVersionIndex)
                      : '—');
                  const editAnswerKey = getSessionKeyForVersion(activeSession, editVersionIndex);
                  const editRules = isEditing
                    ? resolveEffectiveQuestionRules(editAnswerKey, {
                        baseWeights: activeSession.questionWeights,
                        baseBonusIndices: activeSession.bonusQuestions,
                        versionAdjustments: getSessionVersionAdjustments(
                          activeSession,
                          editVersionIndex
                        ),
                      })
                    : [];
                  const totalTableCols = 6 + (isMultiVersion ? 1 : 0) + (hasCustomPoints ? 1 : 0);

                  return (
                    <Fragment key={rec.id}>
                      <tr className="hover:bg-slate-50/80">
                        <td className="px-3 py-3 text-xs font-bold text-slate-400">{idx + 1}</td>
                        <td className="px-3 py-3 font-bold text-slate-900">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span>{rec.studentName}</span>
                            {rec.studentId && (
                              <span
                                dir="ltr"
                                title="ת.ז."
                                className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600"
                              >
                                {rec.studentId}
                              </span>
                            )}
                            {rec.flaggedCount > 0 && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                                {rec.flaggedCount} לבדיקה
                              </span>
                            )}
                          </div>
                        </td>
                        {isMultiVersion && (
                          <td className="px-3 py-3">
                            <span className="inline-flex rounded-md bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-800">
                              {rowVersionLabel}
                            </span>
                          </td>
                        )}
                        <td className="px-3 py-3">
                          <span
                            className={`inline-flex min-w-[44px] justify-center rounded-lg px-2.5 py-1 text-xs font-extrabold ${scoreBadgeCls}`}
                          >
                            {rec.scorePercent}
                          </span>
                        </td>
                        {hasCustomPoints && (
                          <td className="px-3 py-3 text-xs font-bold text-indigo-900">
                            <span dir="ltr">
                              {formatPoints(rec.earnedPoints ?? rec.correctCount)} /{' '}
                              {formatPoints(rec.baseMaxPoints ?? rec.totalCount)}
                            </span>
                          </td>
                        )}
                        <td className="px-3 py-3 text-xs font-semibold text-slate-700">
                          <span dir="ltr">
                            {rec.correctCount} / {rec.totalCount}
                          </span>
                        </td>
                        <td className="hidden px-3 py-3 text-xs text-slate-500 sm:table-cell">
                          {formatDateTimeHe(rec.scannedAt)}
                        </td>
                        <td className="px-2 py-2.5 text-left">
                          <ActionMenu
                            ariaLabel={`פעולות עבור ${rec.studentName}`}
                            size="sm"
                            buttonClassName="inline-flex h-8 w-8 items-center justify-center rounded-lg text-base font-bold text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                            items={[
                              {
                                id: 'edit',
                                label: isEditing ? 'סגור עריכה' : 'עריכת תשובות / ציון / ת.ז.',
                                onSelect: () => {
                                  setConfirmDeleteRowId(null);
                                  if (isEditing) {
                                    cancelEditingRow();
                                  } else {
                                    startEditingRow(rec);
                                  }
                                },
                              },
                              {
                                id: 'delete',
                                label: 'מחיקת סריקה',
                                danger: true,
                                dividerBefore: true,
                                onSelect: () => {
                                  cancelEditingRow();
                                  setConfirmDeleteRowId(rec.id);
                                },
                              },
                            ]}
                          />
                        </td>
                      </tr>

                      {/* Inline Row Delete Confirmation */}
                      {isConfirmingDelete && (
                        <tr className="bg-red-50/80">
                          <td colSpan={totalTableCols} className="px-4 py-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="font-bold text-red-900">
                                למחוק את הסריקה של {rec.studentName}?
                              </span>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteRow(rec)}
                                  className="rounded-lg bg-red-600 px-3 py-1 font-bold text-white hover:bg-red-700"
                                >
                                  אישור מחיקה
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteRowId(null)}
                                  className="rounded-lg px-2.5 py-1 font-semibold text-slate-700 hover:bg-white"
                                >
                                  ביטול
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}

                      {/* Inline Row Editor for Student Name, ID, Version & Per-Question Answers */}
                      {isEditing && (
                        <tr className="bg-blue-50/40">
                          <td colSpan={totalTableCols} className="p-4">
                            <div className="space-y-3 rounded-xl border border-blue-200 bg-white p-4">
                              <div className="flex flex-wrap items-center gap-3">
                                <label
                                  htmlFor={`edit-name-${rec.id}`}
                                  className="text-xs font-bold text-slate-700"
                                >
                                  שם תלמיד/ה:
                                </label>
                                <input
                                  id={`edit-name-${rec.id}`}
                                  type="text"
                                  value={editStudentName}
                                  maxLength={MAX_STUDENT_NAME_LENGTH}
                                  onChange={(e) => setEditStudentName(e.target.value)}
                                  className="min-w-[180px] flex-1 rounded-xl border border-slate-300 px-3 py-1.5 text-sm font-semibold text-slate-900 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
                                />
                                <label
                                  htmlFor={`edit-id-${rec.id}`}
                                  className="text-xs font-bold text-slate-700"
                                >
                                  ת.ז.:
                                </label>
                                <input
                                  id={`edit-id-${rec.id}`}
                                  type="text"
                                  dir="ltr"
                                  inputMode="numeric"
                                  value={editStudentId}
                                  maxLength={MAX_STUDENT_ID_LENGTH}
                                  placeholder="034567891"
                                  onChange={(e) => setEditStudentId(e.target.value)}
                                  className="w-36 rounded-xl border border-slate-300 px-3 py-1.5 text-left text-sm font-semibold text-slate-900 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
                                />
                                {isMultiVersion && (
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-xs font-bold text-slate-700">טור:</span>
                                    {OPTION_INDICES.slice(0, versionCount).map((vIdx) => (
                                      <button
                                        key={vIdx}
                                        type="button"
                                        onClick={() => setEditVersionIndex(vIdx)}
                                        className={`rounded-lg px-2.5 py-1 text-xs font-extrabold transition ${
                                          editVersionIndex === vIdx
                                            ? 'bg-blue-700 text-white'
                                            : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-200'
                                        }`}
                                      >
                                        {getVersionLabel(vIdx)}
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>

                              <div>
                                <div className="mb-2 text-xs font-bold text-slate-700">
                                  עריכת תשובות (מפתח מודגש במסגרת ירוקה):
                                </div>
                                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                                  {editRules.map((rule) => {
                                    const qIdx = rule.questionIndex;
                                    const currentAns = editAnswers[qIdx] ?? null;
                                    const isDropped = rule.mode === 'dropped';
                                    const isFullCredit = rule.mode === 'full_credit';

                                    return (
                                      <div
                                        key={qIdx}
                                        className={`flex items-center justify-between gap-1 rounded-lg border px-2 py-1 ${
                                          isDropped
                                            ? 'border-slate-200 bg-slate-100/70 opacity-75'
                                            : 'border-slate-200 bg-slate-50/60'
                                        }`}
                                      >
                                        <span className="flex items-center gap-1 text-xs font-bold text-slate-600">
                                          <span className="w-5">{qIdx + 1}.</span>
                                          {isDropped && (
                                            <span className="rounded bg-slate-200 px-1 text-[9px] text-slate-600">
                                              בוטלה
                                            </span>
                                          )}
                                          {isFullCredit && (
                                            <span className="rounded bg-emerald-100 px-1 text-[9px] text-emerald-800">
                                              מלא
                                            </span>
                                          )}
                                        </span>
                                        <div className="flex items-center gap-0.5">
                                          {OPTION_INDICES.map((optIdx) => {
                                            const selected = currentAns === optIdx;
                                            const isKey =
                                              !isDropped &&
                                              (isFullCredit ||
                                                rule.acceptedOptions.includes(optIdx));
                                            let cls =
                                              'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100';
                                            if (selected && isDropped) {
                                              cls = 'bg-slate-500 text-white';
                                            } else if (selected && isKey) {
                                              cls = 'bg-emerald-600 text-white';
                                            } else if (selected && !isKey) {
                                              cls = 'bg-red-600 text-white';
                                            } else if (isKey && !isFullCredit) {
                                              cls =
                                                'bg-emerald-50 text-emerald-800 border border-emerald-400';
                                            }

                                            return (
                                              <button
                                                key={optIdx}
                                                type="button"
                                                onClick={() =>
                                                  setEditAnswers((prev) => {
                                                    const next = [...prev];
                                                    next[qIdx] = optIdx;
                                                    return next;
                                                  })
                                                }
                                                className={`h-6 w-6 rounded text-xs font-bold transition ${cls}`}
                                              >
                                                {HEBREW_OPTIONS[optIdx]}
                                              </button>
                                            );
                                          })}
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setEditAnswers((prev) => {
                                                const next = [...prev];
                                                next[qIdx] = null;
                                                return next;
                                              })
                                            }
                                            className={`h-6 rounded px-1.5 text-[10px] font-bold transition ${
                                              currentAns === null
                                                ? 'bg-slate-700 text-white'
                                                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                                            }`}
                                          >
                                            ריק
                                          </button>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2 pt-1">
                                <button
                                  type="button"
                                  disabled={isSavingEdit || !editStudentName.trim()}
                                  onClick={() => void saveEditingRow()}
                                  className="rounded-xl bg-blue-700 px-4 py-2 text-xs font-extrabold text-white hover:bg-blue-800 disabled:bg-slate-300"
                                >
                                  {isSavingEdit ? 'שומר...' : 'שמור שינויים'}
                                </button>
                                <button
                                  type="button"
                                  disabled={isSavingEdit}
                                  onClick={cancelEditingRow}
                                  className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                                >
                                  ביטול
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <CreateClassFromQuizModal
        open={createClassOpen}
        sessionSignature={activeSession.signature}
        quizTitle={activeSession.title}
        students={extractedStudents}
        onClose={() => setCreateClassOpen(false)}
        onCreated={(roster) => {
          setCreateClassOpen(false);
          setCopyFeedback(
            `הכיתה "${roster.name}" נוצרה (${roster.students.length} תלמידים) והבוחן שויך אליה.`
          );
          setTimeout(() => setCopyFeedback(null), 5000);
          void loadSessionsAndRecords(activeSession.signature);
          onSessionsChanged?.();
        }}
      />
    </div>
  );
}
