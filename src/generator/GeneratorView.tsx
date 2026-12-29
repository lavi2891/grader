import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  answersToCompactKey,
  createEmptyAnswerDraft,
  formatAnswerKey,
  formatMissingQuestionsAlertHe,
  formatPartialAnswerKey,
  getMissingQuestionNumbers,
  isCompleteAnswerDraft,
  parseHebrewAnswerKey,
  parsePartialHebrewAnswerKey,
  resizeAnswerDraft,
  type DraftAnswer,
} from '../shared/answerKey';
import {
  encodeQrPayload,
  getVersionLabel,
  sanitizeExternalUrl,
  type EncodedQrResult,
} from '../shared/qrCodec';
import {
  MAX_QUESTION_WEIGHT,
  areAllWeightsOne,
  formatPoints,
  getDefaultCustomWeight,
  roundPoints,
} from '../shared/scoring';
import { SHEET_LAYOUT } from '../shared/sheetLayout';
import { HEBREW_OPTIONS, type ClassRoster, type OptionIndex } from '../shared/types';
import { getGraderStore } from '../storage/db';
import { computeQuizSignature } from '../storage/signature';
import { PrintableSheet } from './PrintableSheet';
import { buildQrSvgData, type QrSvgData } from './qrSvg';
import { RosterManager, type RosterSelection } from './RosterManager';

export interface GeneratorViewProps {
  /** Optional class ID preselected when navigating from the Classes tab */
  initialClassId?: string | null;
  onClearInitialClass?: () => void;
  onGoToClasses?: () => void;
  /** Incremented when local storage is imported/cleared from Settings */
  dataVersion?: number;
}

type PrintMode = 'single' | 'named_class';
type VersionCount = 1 | 2 | 3 | 4;

interface NamedBatchSheet {
  key: string;
  studentName: string;
  studentId?: string;
  qrText: string;
}

interface PendingFocusTarget {
  tab: OptionIndex;
  qIdx: number;
  nonce: number;
}

const DEFAULT_QUESTION_COUNT = 10;
const OPTION_INDICES: readonly OptionIndex[] = [0, 1, 2, 3];

const VERSION_COUNT_OPTIONS: readonly { count: VersionCount; label: string }[] = [
  { count: 1, label: 'טור אחד' },
  { count: 2, label: '2 טורים (א–ב)' },
  { count: 3, label: '3 טורים (א–ג)' },
  { count: 4, label: '4 טורים (א–ד)' },
];

const SAMPLE_20_KEY =
  '1א, 2ב, 3ג, 4ד, 5א, 6ג, 7ב, 8ד, 9א, 10ב, 11ג, 12ד, 13ב, 14א, 15ג, 16ד, 17א, 18ב, 19ג, 20ד';

const SAMPLE_30_KEY = Array.from(
  { length: 30 },
  (_, i) => `${i + 1}${HEBREW_OPTIONS[(i * 3 + 1) % 4]!}`
).join(', ');

function buildShiftedAnswers(base: readonly OptionIndex[], shift: number): OptionIndex[] {
  return base.map((ans) => ((ans + shift) % 4) as OptionIndex);
}

export function GeneratorView({
  initialClassId = null,
  onClearInitialClass,
  onGoToClasses,
  dataVersion = 0,
}: GeneratorViewProps = {}) {
  const [printMode, setPrintMode] = useState<PrintMode>(
    initialClassId ? 'named_class' : 'single'
  );
  const [title, setTitle] = useState('');
  const [titleTouched, setTitleTouched] = useState(false);
  const [versionCount, setVersionCount] = useState<VersionCount>(1);
  const [activeVersionTab, setActiveVersionTab] = useState<OptionIndex>(0);

  // Saved classes for optional class-to-quiz linking in single-sheet mode
  const [savedClasses, setSavedClasses] = useState<ClassRoster[]>([]);
  const [singleModeClassId, setSingleModeClassId] = useState<string>('');
  const [preselectedRosterId, setPreselectedRosterId] = useState<string | null>(initialClassId);

  // 4-slot per-version answer drafts initialized unselected (null) — NEVER auto-filled with 'א'
  const [versionAnswers, setVersionAnswers] = useState<
    [DraftAnswer[], DraftAnswer[], DraftAnswer[], DraftAnswer[]]
  >(() => [
    createEmptyAnswerDraft(DEFAULT_QUESTION_COUNT),
    createEmptyAnswerDraft(DEFAULT_QUESTION_COUNT),
    createEmptyAnswerDraft(DEFAULT_QUESTION_COUNT),
    createEmptyAnswerDraft(DEFAULT_QUESTION_COUNT),
  ]);
  const [versionKeyInputs, setVersionKeyInputs] = useState<[string, string, string, string]>([
    '',
    '',
    '',
    '',
  ]);
  const [versionSyntaxErrors, setVersionSyntaxErrors] = useState<
    [string | null, string | null, string | null, string | null]
  >([null, null, null, null]);
  const [versionUrls, setVersionUrls] = useState<[string, string, string, string]>([
    '',
    '',
    '',
    '',
  ]);

  // Pre-print validation alert & auto-scroll/focus target
  const [showMissingAlert, setShowMissingAlert] = useState(false);
  const [pendingFocusTarget, setPendingFocusTarget] = useState<PendingFocusTarget | null>(null);
  const [questionCountDraft, setQuestionCountDraft] = useState(String(DEFAULT_QUESTION_COUNT));

  // Optional custom point weights & bonus questions (OFF by default — progressive disclosure)
  const [customScoringEnabled, setCustomScoringEnabled] = useState(false);
  const [questionWeights, setQuestionWeights] = useState<number[]>(() =>
    Array.from({ length: DEFAULT_QUESTION_COUNT }, () =>
      getDefaultCustomWeight(DEFAULT_QUESTION_COUNT)
    )
  );
  const [weightDrafts, setWeightDrafts] = useState<string[]>(() =>
    Array.from({ length: DEFAULT_QUESTION_COUNT }, () =>
      String(getDefaultCustomWeight(DEFAULT_QUESTION_COUNT))
    )
  );
  const [bonusFlags, setBonusFlags] = useState<boolean[]>(() =>
    Array.from({ length: DEFAULT_QUESTION_COUNT }, () => false)
  );
  const hasUserEditedWeightsRef = useRef(false);

  // Refs for scrolling to and focusing fields / first missing question row
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const questionRowRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const firstOptionBtnRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const pasteFlagRef = useRef(false);

  // Single-sheet QR state
  const [encodedQr, setEncodedQr] = useState<EncodedQrResult | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);

  // Named class batch state
  const [rosterSelection, setRosterSelection] = useState<RosterSelection>({ students: [] });
  const [batchSheets, setBatchSheets] = useState<NamedBatchSheet[]>([]);
  const [isEncodingBatch, setIsEncodingBatch] = useState(false);
  const [previewStudentIndex, setPreviewStudentIndex] = useState(0);

  // Load saved classes for single-mode optional linking
  useEffect(() => {
    let cancelled = false;
    getGraderStore()
      .listRosters()
      .then((list) => {
        if (!cancelled) {
          setSavedClasses(list);
          setSingleModeClassId((prev) => (prev && list.some((r) => r.id === prev) ? prev : ''));
        }
      })
      .catch(() => {
        // Non-fatal
      });
    return () => {
      cancelled = true;
    };
  }, [dataVersion]);

  // Honor class preselection when navigating from the Classes tab
  useEffect(() => {
    if (!initialClassId) return;
    setPreselectedRosterId(initialClassId);
    setPrintMode('named_class');
    onClearInitialClass?.();
  }, [initialClassId, onClearInitialClass]);

  const isMultiVersion = versionCount > 1;
  const effectiveTab: OptionIndex = isMultiVersion
    ? (Math.min(activeVersionTab, versionCount - 1) as OptionIndex)
    : 0;

  const activeLinkedClassId =
    printMode === 'named_class' ? rosterSelection.rosterId : singleModeClassId || undefined;

  const handleRosterChange = useCallback((selection: RosterSelection) => {
    setRosterSelection(selection);
  }, []);

  const activeVersionDrafts = useMemo(
    () => versionAnswers.slice(0, versionCount),
    [versionAnswers, versionCount]
  );

  const activeAnswers = versionAnswers[effectiveTab]!;
  const activeSyntaxError = versionSyntaxErrors[effectiveTab] ?? null;

  const versionMissingLists = useMemo(
    () => versionAnswers.map((draft) => getMissingQuestionNumbers(draft)),
    [versionAnswers]
  );

  const activeVersionMissingLists = useMemo(
    () => versionMissingLists.slice(0, versionCount),
    [versionMissingLists, versionCount]
  );

  const activeMissingQuestions = versionMissingLists[effectiveTab]!;
  const activeAnsweredCount = activeAnswers.length - activeMissingQuestions.length;
  const hasAnySyntaxError = versionSyntaxErrors.slice(0, versionCount).some(Boolean);
  const hasAnyMissingAnswers = activeVersionMissingLists.some((missing) => missing.length > 0);

  const activeUrlErrors = useMemo(
    () =>
      versionUrls.slice(0, versionCount).map((raw) => {
        const trimmed = raw.trim();
        if (!trimmed) return null;
        return sanitizeExternalUrl(trimmed)
          ? null
          : 'כתובת הקישור אינה תקינה — יש להתחיל ב-https:// או http://';
      }),
    [versionUrls, versionCount]
  );

  const activeUrlError = activeUrlErrors[effectiveTab] ?? null;
  const hasAnyUrlError = activeUrlErrors.some(Boolean);

  // Validate that all active versions have the exact same question count
  const versionLengthMismatchHe = useMemo(() => {
    if (!isMultiVersion) return null;
    if (hasAnySyntaxError) return null;
    const counts = activeVersionDrafts.map((draft) => draft.length);
    const firstLen = counts[0]!;
    if (counts.every((c) => c === firstLen)) return null;
    const detail = counts
      .map((c, idx) => `${getVersionLabel(idx as OptionIndex)}: ${c}`)
      .join(', ');
    return `לכל הטורים חייב להיות אותו מספר שאלות (${detail}).`;
  }, [isMultiVersion, hasAnySyntaxError, activeVersionDrafts]);

  // Derived custom scoring metrics & validation (active only when toggle is ON)
  const customScoringStats = useMemo(() => {
    const count = activeAnswers.length;
    let baseMax = 0;
    let bonusMax = 0;
    const bonusIndices: number[] = [];
    let hasInvalidWeight = false;
    const normalizedWeights: number[] = [];

    for (let i = 0; i < count; i++) {
      const draftStr = weightDrafts[i] ?? String(questionWeights[i] ?? 1);
      const parsed = Number(draftStr);
      const isValid =
        draftStr.trim().length > 0 &&
        Number.isFinite(parsed) &&
        parsed > 0 &&
        parsed <= MAX_QUESTION_WEIGHT;
      if (!isValid) {
        hasInvalidWeight = true;
      }
      const w = isValid ? roundPoints(parsed) : questionWeights[i] ?? 1;
      normalizedWeights.push(w);
      if (bonusFlags[i]) {
        bonusMax += w;
        bonusIndices.push(i);
      } else {
        baseMax += w;
      }
    }

    const baseMaxPoints = roundPoints(baseMax);
    const bonusMaxPoints = roundPoints(bonusMax);
    const allBonus = count > 0 && baseMaxPoints <= 0;

    return {
      normalizedWeights,
      bonusIndices,
      baseMaxPoints,
      bonusMaxPoints,
      hasInvalidWeight,
      allBonus,
    };
  }, [activeAnswers.length, weightDrafts, questionWeights, bonusFlags]);

  const isCustomScoringValid =
    !customScoringEnabled ||
    (!customScoringStats.hasInvalidWeight && !customScoringStats.allBonus);

  const allKeysComplete =
    !hasAnySyntaxError && activeVersionDrafts.every((draft) => isCompleteAnswerDraft(draft));
  const isTitleValid = title.trim().length > 0;
  const isFormValid =
    isTitleValid &&
    allKeysComplete &&
    !versionLengthMismatchHe &&
    !hasAnyUrlError &&
    isCustomScoringValid;

  const activeCompactKeys = useMemo(() => {
    if (!allKeysComplete) return null;
    return activeVersionDrafts.map((draft) => answersToCompactKey(draft as OptionIndex[]));
  }, [allKeysComplete, activeVersionDrafts]);

  const activeTrimmedUrls = useMemo(
    () => versionUrls.slice(0, versionCount).map((u) => u.trim()),
    [versionUrls, versionCount]
  );

  // Keep numeric count input and custom scoring arrays synced with activeAnswers.length
  useEffect(() => {
    const targetLen = activeAnswers.length;
    setQuestionCountDraft(String(targetLen));

    setQuestionWeights((prev) => {
      if (prev.length === targetLen) return prev;
      if (!customScoringEnabled && !hasUserEditedWeightsRef.current) {
        const def = getDefaultCustomWeight(targetLen);
        return Array.from({ length: targetLen }, () => def);
      }
      const fallback = prev[prev.length - 1] ?? getDefaultCustomWeight(targetLen);
      return Array.from({ length: targetLen }, (_, idx) => prev[idx] ?? fallback);
    });
    setWeightDrafts((prev) => {
      if (prev.length === targetLen) return prev;
      if (!customScoringEnabled && !hasUserEditedWeightsRef.current) {
        const def = String(getDefaultCustomWeight(targetLen));
        return Array.from({ length: targetLen }, () => def);
      }
      const fallback = prev[prev.length - 1] ?? String(getDefaultCustomWeight(targetLen));
      return Array.from({ length: targetLen }, (_, idx) => prev[idx] ?? fallback);
    });
    setBonusFlags((prev) => {
      if (prev.length === targetLen) return prev;
      return Array.from({ length: targetLen }, (_, idx) => prev[idx] ?? false);
    });
  }, [activeAnswers.length, customScoringEnabled]);

  // Auto-dismiss missing-answer validation alert once all active versions are complete
  useEffect(() => {
    if (showMissingAlert && !hasAnyMissingAnswers) {
      setShowMissingAlert(false);
    }
  }, [showMissingAlert, hasAnyMissingAnswers]);

  // Scroll to and focus the first missing question row after tab switch / validation click
  useEffect(() => {
    if (!pendingFocusTarget || pendingFocusTarget.tab !== effectiveTab) return;
    const rowEl = questionRowRefs.current.get(pendingFocusTarget.qIdx);
    const btnEl = firstOptionBtnRefs.current.get(pendingFocusTarget.qIdx);
    rowEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    btnEl?.focus({ preventScroll: true });
    setPendingFocusTarget(null);
  }, [pendingFocusTarget, effectiveTab]);

  // Keep previewStudentIndex in bounds whenever student list shrinks
  useEffect(() => {
    if (rosterSelection.students.length === 0) {
      setPreviewStudentIndex(0);
    } else if (previewStudentIndex >= rosterSelection.students.length) {
      setPreviewStudentIndex(rosterSelection.students.length - 1);
    }
  }, [rosterSelection.students.length, previewStudentIndex]);

  function handleVersionCountChange(nextCount: VersionCount) {
    if (nextCount > versionCount) {
      const targetLen = versionAnswers[0]!.length;
      setVersionAnswers((prev) => {
        const next: [DraftAnswer[], DraftAnswer[], DraftAnswer[], DraftAnswer[]] = [...prev];
        for (let i: number = versionCount; i < nextCount; i++) {
          next[i] = resizeAnswerDraft(prev[i]!, targetLen);
        }
        return next;
      });
      setVersionKeyInputs((prev) => {
        const next: [string, string, string, string] = [...prev];
        for (let i: number = versionCount; i < nextCount; i++) {
          next[i] = formatPartialAnswerKey(resizeAnswerDraft(versionAnswers[i]!, targetLen));
        }
        return next;
      });
      setVersionSyntaxErrors((prev) => {
        const next: [string | null, string | null, string | null, string | null] = [...prev];
        for (let i: number = versionCount; i < nextCount; i++) {
          next[i] = null;
        }
        return next;
      });
    }
    setVersionCount(nextCount);
    if (activeVersionTab >= nextCount) {
      setActiveVersionTab((nextCount - 1) as OptionIndex);
    }
  }

  const qrCustomWeights = useMemo(() => {
    if (!customScoringEnabled) return undefined;
    return !areAllWeightsOne(customScoringStats.normalizedWeights)
      ? customScoringStats.normalizedWeights
      : undefined;
  }, [customScoringEnabled, customScoringStats.normalizedWeights]);

  const qrCustomBonus = useMemo(() => {
    if (!customScoringEnabled) return undefined;
    return customScoringStats.bonusIndices.length > 0
      ? customScoringStats.bonusIndices
      : undefined;
  }, [customScoringEnabled, customScoringStats.bonusIndices]);

  // Persist optional quiz document link(s) & linked class strictly as local app metadata (never encoded in QR or printed)
  const persistLocalQuizLinks = useCallback(() => {
    if (!isFormValid || !activeCompactKeys) return;
    const hasAnyUrl = activeTrimmedUrls.some(Boolean);
    if (!hasAnyUrl && !activeLinkedClassId) return;

    const expectedLen = activeCompactKeys[0]!.length;
    const weightsForSig =
      qrCustomWeights && qrCustomWeights.length === expectedLen ? qrCustomWeights : undefined;
    const bonusForSig =
      qrCustomBonus && qrCustomBonus.every((idx) => idx < expectedLen) ? qrCustomBonus : undefined;

    const signature = computeQuizSignature(
      isMultiVersion
        ? {
            t: title.trim(),
            ks: activeCompactKeys,
            w: weightsForSig,
            b: bonusForSig,
          }
        : {
            t: title.trim(),
            v: '',
            k: activeCompactKeys[0]!,
            w: weightsForSig,
            b: bonusForSig,
          }
    );

    void getGraderStore()
      .saveQuizLocalMetadata(
        isMultiVersion
          ? {
              signature,
              ...(activeLinkedClassId ? { classId: activeLinkedClassId } : {}),
              ...(hasAnyUrl ? { quizUrls: activeTrimmedUrls } : {}),
            }
          : {
              signature,
              ...(activeLinkedClassId ? { classId: activeLinkedClassId } : {}),
              ...(hasAnyUrl ? { quizUrl: activeTrimmedUrls[0] || undefined } : {}),
            }
      )
      .catch(() => {
        // Non-fatal; printing still succeeds offline
      });
  }, [
    isFormValid,
    activeCompactKeys,
    activeTrimmedUrls,
    activeLinkedClassId,
    isMultiVersion,
    title,
    qrCustomWeights,
    qrCustomBonus,
  ]);

  useEffect(() => {
    if (!isFormValid || !activeCompactKeys) return;
    if (!activeTrimmedUrls.some(Boolean) && !activeLinkedClassId) return;
    const timer = setTimeout(() => {
      persistLocalQuizLinks();
    }, 250);
    return () => clearTimeout(timer);
  }, [isFormValid, activeCompactKeys, activeTrimmedUrls, activeLinkedClassId, persistLocalQuizLinks]);

  // Encode single-sheet QR (instant, only when all answers are complete & valid — never encodes URLs)
  useEffect(() => {
    if (printMode !== 'single') return;
    let cancelled = false;

    if (!isFormValid || !activeCompactKeys) {
      setEncodedQr(null);
      setQrError(null);
      return;
    }

    const expectedLen = activeCompactKeys[0]!.length;
    const weightsForQr =
      qrCustomWeights && qrCustomWeights.length === expectedLen ? qrCustomWeights : undefined;
    const bonusForQr =
      qrCustomBonus && qrCustomBonus.every((idx) => idx < expectedLen)
        ? qrCustomBonus
        : undefined;

    const payload = isMultiVersion
      ? {
          t: title.trim(),
          ks: activeCompactKeys,
          w: weightsForQr,
          b: bonusForQr,
        }
      : {
          t: title.trim(),
          v: '',
          k: activeCompactKeys[0]!,
          w: weightsForQr,
          b: bonusForQr,
        };

    encodeQrPayload(payload)
      .then((result) => {
        if (!cancelled) {
          setEncodedQr(result);
          setQrError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setEncodedQr(null);
          setQrError(err instanceof Error ? err.message : 'שגיאה בקידוד ה-QR');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    printMode,
    isFormValid,
    isMultiVersion,
    activeCompactKeys,
    title,
    qrCustomWeights,
    qrCustomBonus,
  ]);

  // Encode per-student QR codes in named batch mode (includes studentName + optional compact studentId; never encodes URLs)
  useEffect(() => {
    if (printMode !== 'named_class') return;
    let cancelled = false;

    if (!isFormValid || !activeCompactKeys || rosterSelection.students.length === 0) {
      setBatchSheets([]);
      setIsEncodingBatch(false);
      setQrError(null);
      return;
    }

    setIsEncodingBatch(true);
    const timer = setTimeout(() => {
      const trimmedTitle = title.trim();
      const expectedLen = activeCompactKeys[0]!.length;
      const weightsForQr =
        qrCustomWeights && qrCustomWeights.length === expectedLen ? qrCustomWeights : undefined;
      const bonusForQr =
        qrCustomBonus && qrCustomBonus.every((idx) => idx < expectedLen)
          ? qrCustomBonus
          : undefined;

      Promise.all(
        rosterSelection.students.map(async (student, idx): Promise<NamedBatchSheet> => {
          const encoded = await encodeQrPayload(
            isMultiVersion
              ? {
                  t: trimmedTitle,
                  ks: activeCompactKeys,
                  s: student.name,
                  id: student.studentId,
                  w: weightsForQr,
                  b: bonusForQr,
                }
              : {
                  t: trimmedTitle,
                  v: '',
                  k: activeCompactKeys[0]!,
                  s: student.name,
                  id: student.studentId,
                  w: weightsForQr,
                  b: bonusForQr,
                }
          );
          return {
            key: `${idx}-${student.name}-${student.studentId ?? ''}`,
            studentName: student.name,
            studentId: student.studentId,
            qrText: encoded.qrText,
          };
        })
      )
        .then((sheets) => {
          if (!cancelled) {
            setBatchSheets(sheets);
            setIsEncodingBatch(false);
            setQrError(null);
          }
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setBatchSheets([]);
            setIsEncodingBatch(false);
            setQrError(err instanceof Error ? err.message : 'שגיאה בקידוד קודי ה-QR לכיתה');
          }
        });
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    printMode,
    isFormValid,
    isMultiVersion,
    activeCompactKeys,
    title,
    rosterSelection.students,
    qrCustomWeights,
    qrCustomBonus,
  ]);

  // Compute QR density diagnostics (in named batch mode, inspect the longest student name / worst case)
  const qrMetrics: QrSvgData | null = useMemo(() => {
    if (printMode === 'single') {
      if (!encodedQr) return null;
      try {
        return buildQrSvgData(encodedQr.qrText);
      } catch {
        return null;
      }
    }

    if (batchSheets.length === 0) return null;
    let densestSheet = batchSheets[0]!;
    for (const s of batchSheets) {
      if (s.qrText.length > densestSheet.qrText.length) {
        densestSheet = s;
      }
    }
    try {
      return buildQrSvgData(densestSheet.qrText);
    } catch {
      return null;
    }
  }, [printMode, encodedQr, batchSheets]);

  const questionCount = activeAnswers.length;

  const activePreviewSheet =
    printMode === 'named_class' ? (batchSheets[previewStudentIndex] ?? null) : null;
  const activePreviewStudent =
    printMode === 'named_class'
      ? (rosterSelection.students[previewStudentIndex] ?? null)
      : null;
  const activePreviewStudentName = activePreviewStudent?.name;
  const activePreviewStudentId = activePreviewStudent?.studentId;

  const canPrint =
    printMode === 'single'
      ? isFormValid && Boolean(encodedQr)
      : isFormValid &&
        rosterSelection.students.length > 0 &&
        !isEncodingBatch &&
        batchSheets.length === rosterSelection.students.length;

  // Keep Print clickable when missing title or answers are the blocker so clicking alerts + scrolls to the missing field
  const canClickPrintOrValidate =
    canPrint ||
    ((hasAnyMissingAnswers || !isTitleValid) &&
      !isEncodingBatch &&
      (printMode === 'single' || rosterSelection.students.length > 0));

  function updateVersionUrl(tabIdx: OptionIndex, value: string) {
    setVersionUrls((prev) => {
      const next = [...prev] as [string, string, string, string];
      next[tabIdx] = value;
      return next;
    });
  }

  function handleKeyTextChange(tabIdx: OptionIndex, value: string) {
    const prevValue = versionKeyInputs[tabIdx]!;
    const wasPaste = pasteFlagRef.current || value.length - prevValue.length > 4;
    pasteFlagRef.current = false;

    setVersionKeyInputs((prev) => {
      const next = [...prev] as [string, string, string, string];
      next[tabIdx] = value;
      return next;
    });

    const parsed = parsePartialHebrewAnswerKey(value);
    if (!parsed.ok) {
      setVersionSyntaxErrors((prev) => {
        const next = [...prev] as [string | null, string | null, string | null, string | null];
        next[tabIdx] = parsed.errorHe;
        return next;
      });
      return;
    }

    setVersionSyntaxErrors((prev) => {
      const next = [...prev] as [string | null, string | null, string | null, string | null];
      next[tabIdx] = null;
      return next;
    });

    setVersionAnswers((prev) => {
      const next = [...prev] as [DraftAnswer[], DraftAnswer[], DraftAnswer[], DraftAnswer[]];
      const currentLen = prev[tabIdx]!.length;

      if (parsed.answers.length === 0) {
        next[tabIdx] = createEmptyAnswerDraft(currentLen);
        return next;
      }

      // Adopt pasted length when a full key is pasted; otherwise expand if larger or preserve current count
      const isCompletePaste = wasPaste && parsed.missingQuestions.length === 0;
      const targetLen = isCompletePaste
        ? parsed.answers.length
        : Math.max(currentLen, parsed.answers.length);

      next[tabIdx] = Array.from({ length: targetLen }, (_, idx) => parsed.answers[idx] ?? null);
      return next;
    });
  }

  function handleOptionClick(qIndex: number, optIdx: OptionIndex) {
    const nextDraft = [...activeAnswers];
    nextDraft[qIndex] = optIdx;

    setVersionAnswers((prev) => {
      const next = [...prev] as [DraftAnswer[], DraftAnswer[], DraftAnswer[], DraftAnswer[]];
      next[effectiveTab] = nextDraft;
      return next;
    });
    setVersionKeyInputs((prev) => {
      const next = [...prev] as [string, string, string, string];
      next[effectiveTab] = formatPartialAnswerKey(nextDraft);
      return next;
    });
    setVersionSyntaxErrors((prev) => {
      const next = [...prev] as [string | null, string | null, string | null, string | null];
      next[effectiveTab] = null;
      return next;
    });
  }

  function handleQuestionCountChange(newCount: number) {
    const clamped = Math.max(1, Math.min(SHEET_LAYOUT.maxQuestions, Math.round(newCount)));
    const countToUpdate = isMultiVersion ? versionCount : 1;

    const resizedAll: [DraftAnswer[], DraftAnswer[], DraftAnswer[], DraftAnswer[]] = [
      ...versionAnswers,
    ];
    for (let i = 0; i < countToUpdate; i++) {
      resizedAll[i] = resizeAnswerDraft(versionAnswers[i]!, clamped);
    }

    setVersionAnswers(resizedAll);
    setVersionKeyInputs((prev) => {
      const next = [...prev] as [string, string, string, string];
      for (let i = 0; i < countToUpdate; i++) {
        next[i] = formatPartialAnswerKey(resizedAll[i]!);
      }
      return next;
    });
    setVersionSyntaxErrors((prev) => {
      const next = [...prev] as [string | null, string | null, string | null, string | null];
      for (let i = 0; i < countToUpdate; i++) {
        next[i] = null;
      }
      return next;
    });
  }

  function handleClearActiveAnswers() {
    const cleared = createEmptyAnswerDraft(activeAnswers.length);
    setVersionAnswers((prev) => {
      const next = [...prev] as [DraftAnswer[], DraftAnswer[], DraftAnswer[], DraftAnswer[]];
      next[effectiveTab] = cleared;
      return next;
    });
    setVersionKeyInputs((prev) => {
      const next = [...prev] as [string, string, string, string];
      next[effectiveTab] = '';
      return next;
    });
    setVersionSyntaxErrors((prev) => {
      const next = [...prev] as [string | null, string | null, string | null, string | null];
      next[effectiveTab] = null;
      return next;
    });
    setShowMissingAlert(false);
  }

  function handleLoadSample(sampleKey: string) {
    const parsedSample = parseHebrewAnswerKey(sampleKey);
    if (!parsedSample.ok) return;

    const countToUpdate = isMultiVersion ? versionCount : 1;
    const nextAnswers: [DraftAnswer[], DraftAnswer[], DraftAnswer[], DraftAnswer[]] = [
      ...versionAnswers,
    ];
    const nextInputs: [string, string, string, string] = [...versionKeyInputs];
    const nextErrors: [string | null, string | null, string | null, string | null] = [
      ...versionSyntaxErrors,
    ];

    for (let i = 0; i < countToUpdate; i++) {
      const answers = isMultiVersion
        ? buildShiftedAnswers(parsedSample.answers, i)
        : [...parsedSample.answers];
      nextAnswers[i] = answers;
      nextInputs[i] = formatAnswerKey(answers);
      nextErrors[i] = null;
    }

    setVersionAnswers(nextAnswers);
    setVersionKeyInputs(nextInputs);
    setVersionSyntaxErrors(nextErrors);
    setShowMissingAlert(false);
  }

  function handleCopyFromVersionA() {
    if (effectiveTab === 0) return;
    const copied = [...versionAnswers[0]!];
    setVersionAnswers((prev) => {
      const next = [...prev] as [DraftAnswer[], DraftAnswer[], DraftAnswer[], DraftAnswer[]];
      next[effectiveTab] = copied;
      return next;
    });
    setVersionKeyInputs((prev) => {
      const next = [...prev] as [string, string, string, string];
      next[effectiveTab] = formatPartialAnswerKey(copied);
      return next;
    });
    setVersionSyntaxErrors((prev) => {
      const next = [...prev] as [string | null, string | null, string | null, string | null];
      next[effectiveTab] = null;
      return next;
    });
  }

  function focusQuestionRow(tab: OptionIndex, qIdx: number) {
    if (tab !== effectiveTab) {
      setActiveVersionTab(tab);
    }
    setPendingFocusTarget((prev) => ({
      tab,
      qIdx,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  }

  function validateMissingAnswersBeforeAction(): boolean {
    if (!isTitleValid) {
      setTitleTouched(true);
      titleInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      titleInputRef.current?.focus({ preventScroll: true });
      return false;
    }

    if (!hasAnyMissingAnswers) return true;

    // Prefer the active tab if it has missing answers; otherwise jump to the first incomplete version tab
    let targetTab: OptionIndex = effectiveTab;
    if (versionMissingLists[effectiveTab]!.length === 0) {
      for (let i = 0; i < versionCount; i++) {
        if (versionMissingLists[i]!.length > 0) {
          targetTab = i as OptionIndex;
          break;
        }
      }
    }

    const firstMissingQuestionNumber = versionMissingLists[targetTab]![0]!;
    setShowMissingAlert(true);
    focusQuestionRow(targetTab, firstMissingQuestionNumber - 1);
    return false;
  }

  function handlePrint() {
    if (!validateMissingAnswersBeforeAction()) return;
    if (!canPrint) return;
    persistLocalQuizLinks();
    window.print();
  }

  function handleDownloadSvg() {
    if (!validateMissingAnswersBeforeAction()) return;
    if (!canPrint) return;
    persistLocalQuizLinks();
    const svgEl = document.getElementById('printable-sheet-svg');
    if (!svgEl) return;
    const serializer = new XMLSerializer();
    const rawSvg = '<?xml version="1.0" encoding="UTF-8"?>\n' + serializer.serializeToString(svgEl);
    const blob = new Blob([rawSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const baseName =
      printMode === 'named_class' && activePreviewStudentName
        ? `${title.trim() || 'answer-sheet'}_${activePreviewStudentName}`
        : title.trim() || 'answer-sheet';
    const safeName = baseName.replace(/[^\u0590-\u05FFa-zA-Z0-9_-]+/g, '_');
    a.href = url;
    a.download = `${safeName}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const currentUrlValue = versionUrls[effectiveTab]!;

  const activeMissingAlertHe =
    showMissingAlert && activeMissingQuestions.length > 0
      ? formatMissingQuestionsAlertHe(
          activeMissingQuestions,
          isMultiVersion ? getVersionLabel(effectiveTab) : undefined
        )
      : null;

  const progressPercent =
    activeAnswers.length > 0 ? Math.round((activeAnsweredCount / activeAnswers.length) * 100) : 0;

  // Vertical column slices matching the printed A4 sheet 1:1 (SHEET_LAYOUT.rowsPerColumn = 15)
  const rowsPerColumn = SHEET_LAYOUT.rowsPerColumn;
  const rightColIndices = Array.from(
    { length: Math.min(activeAnswers.length, rowsPerColumn) },
    (_, i) => i
  );
  const leftColIndices =
    activeAnswers.length > rowsPerColumn
      ? Array.from({ length: activeAnswers.length - rowsPerColumn }, (_, i) => rowsPerColumn + i)
      : [];

  function handleToggleCustomScoring(enabled: boolean) {
    if (enabled && !hasUserEditedWeightsRef.current) {
      const def = getDefaultCustomWeight(activeAnswers.length);
      setQuestionWeights(Array.from({ length: activeAnswers.length }, () => def));
      setWeightDrafts(Array.from({ length: activeAnswers.length }, () => String(def)));
    }
    setCustomScoringEnabled(enabled);
  }

  function handleWeightDraftChange(qIdx: number, raw: string) {
    hasUserEditedWeightsRef.current = true;
    setWeightDrafts((prev) => {
      const next = [...prev];
      next[qIdx] = raw;
      return next;
    });
    const parsed = Number(raw);
    if (raw.trim().length > 0 && Number.isFinite(parsed) && parsed > 0 && parsed <= MAX_QUESTION_WEIGHT) {
      const rounded = roundPoints(parsed);
      setQuestionWeights((prev) => {
        const next = [...prev];
        next[qIdx] = rounded;
        return next;
      });
    }
  }

  function handleWeightBlur(qIdx: number) {
    const raw = weightDrafts[qIdx] ?? '';
    const parsed = Number(raw);
    if (raw.trim().length > 0 && Number.isFinite(parsed) && parsed > 0 && parsed <= MAX_QUESTION_WEIGHT) {
      const rounded = roundPoints(parsed);
      setQuestionWeights((prev) => {
        const next = [...prev];
        next[qIdx] = rounded;
        return next;
      });
      setWeightDrafts((prev) => {
        const next = [...prev];
        next[qIdx] = formatPoints(rounded);
        return next;
      });
    } else {
      const fallback = questionWeights[qIdx] ?? getDefaultCustomWeight(activeAnswers.length);
      setWeightDrafts((prev) => {
        const next = [...prev];
        next[qIdx] = formatPoints(fallback);
        return next;
      });
    }
  }

  function handleToggleBonus(qIdx: number) {
    hasUserEditedWeightsRef.current = true;
    setBonusFlags((prev) => {
      const next = [...prev];
      next[qIdx] = !prev[qIdx];
      return next;
    });
  }

  function handleResetEqualWeights() {
    const def = getDefaultCustomWeight(activeAnswers.length);
    setQuestionWeights(Array.from({ length: activeAnswers.length }, () => def));
    setWeightDrafts(Array.from({ length: activeAnswers.length }, () => formatPoints(def)));
    setBonusFlags(Array.from({ length: activeAnswers.length }, () => false));
    hasUserEditedWeightsRef.current = false;
  }

  function renderQuestionRow(qIdx: number, compact = false) {
    const ans = activeAnswers[qIdx] ?? null;
    const isMissing = ans === null;
    const qNumber = qIdx + 1;
    const isBonus = customScoringEnabled && Boolean(bonusFlags[qIdx]);
    const weightDraftVal = weightDrafts[qIdx] ?? String(questionWeights[qIdx] ?? 1);
    const parsedWeight = Number(weightDraftVal);
    const isWeightInvalid =
      customScoringEnabled &&
      (weightDraftVal.trim().length === 0 ||
        !Number.isFinite(parsedWeight) ||
        parsedWeight <= 0 ||
        parsedWeight > MAX_QUESTION_WEIGHT);

    return (
      <div
        key={qIdx}
        ref={(el) => {
          if (el) {
            questionRowRefs.current.set(qIdx, el);
          } else {
            questionRowRefs.current.delete(qIdx);
          }
        }}
        data-question-number={qNumber}
        data-missing={isMissing ? 'true' : 'false'}
        className={`flex items-center justify-between rounded-lg border py-1.5 transition ${
          customScoringEnabled ? 'flex-wrap gap-1.5 px-2' : compact ? 'gap-1 px-2 xl:gap-1.5 xl:px-2.5' : 'gap-2 px-2.5'
        } ${
          isMissing
            ? showMissingAlert
              ? 'border-amber-400 bg-amber-50 shadow-2xs ring-1 ring-amber-300/70'
              : 'border-amber-200/90 bg-amber-50/45'
            : isBonus
              ? 'border-indigo-200 bg-indigo-50/35'
              : 'border-slate-200 bg-white'
        }`}
      >
        <div className="flex items-center gap-1.5">
          <span
            className={`shrink-0 text-xs font-bold ${
              compact ? 'w-5 xl:w-6' : 'w-6'
            } ${isMissing ? 'text-amber-800' : 'text-slate-600'}`}
          >
            {qNumber}.
          </span>
          <div
            role="radiogroup"
            aria-label={`תשובה נכונה לשאלה ${qNumber}`}
            className={`flex items-center ${compact ? 'gap-0.5 xl:gap-1' : 'gap-1'}`}
          >
            {OPTION_INDICES.map((optIdx) => {
              const isSelected = ans === optIdx;
              return (
                <button
                  key={optIdx}
                  ref={
                    optIdx === 0
                      ? (el) => {
                          if (el) {
                            firstOptionBtnRefs.current.set(qIdx, el);
                          } else {
                            firstOptionBtnRefs.current.delete(qIdx);
                          }
                        }
                      : undefined
                  }
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  onClick={() => handleOptionClick(qIdx, optIdx)}
                  className={`rounded-md text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 ${
                    compact ? 'h-6 w-6 xl:h-7 xl:w-7' : 'h-7 w-7'
                  } ${
                    isSelected
                      ? 'bg-blue-700 text-white shadow-2xs'
                      : isMissing
                        ? 'border border-amber-200/80 bg-white text-slate-700 hover:border-amber-300 hover:bg-amber-100/70 hover:text-amber-950'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {HEBREW_OPTIONS[optIdx]}
                </button>
              );
            })}
          </div>
        </div>

        {customScoringEnabled && (
          <div className="flex items-center gap-1">
            <input
              type="number"
              inputMode="decimal"
              min={0.5}
              max={MAX_QUESTION_WEIGHT}
              step="any"
              aria-label={`ניקוד לשאלה ${qNumber}`}
              title={`ניקוד לשאלה ${qNumber}`}
              value={weightDraftVal}
              onChange={(e) => handleWeightDraftChange(qIdx, e.target.value)}
              onBlur={() => handleWeightBlur(qIdx)}
              className={`h-6 w-12 rounded-md border bg-white px-1 text-center text-[11px] font-bold focus:outline-none focus:ring-2 ${
                isWeightInvalid
                  ? 'border-red-400 text-red-700 focus:border-red-500 focus:ring-red-500/20'
                  : 'border-slate-300 text-slate-800 focus:border-blue-600 focus:ring-blue-600/20'
              }`}
            />
            <button
              type="button"
              aria-pressed={isBonus}
              onClick={() => handleToggleBonus(qIdx)}
              className={`h-6 rounded-md px-1.5 text-[10px] font-bold transition ${
                isBonus
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
              }`}
              title={isBonus ? 'בטל סימון בונוס' : 'סמן כשאלת בונוס'}
            >
              בונוס
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="no-print mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-start">
          {/* Teacher Configuration Form (Right column in RTL) */}
          <section className="space-y-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 lg:col-span-5">
            <div>
              <h2 className="text-lg font-bold text-slate-900">בניית מחוון ודף תשובות (A4)</h2>
              <p className="mt-1 text-sm text-slate-500">
                מפתח התשובות מוצפן בתוך הקוד שעל הדף — ללא צורך בשרת או בהרשמה.
              </p>
            </div>

            {/* Mode Toggle: Single Sheet vs Named Class Printing */}
            <div
              role="radiogroup"
              aria-label="מצב הדפסה"
              className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1"
            >
              <button
                type="button"
                role="radio"
                aria-checked={printMode === 'single'}
                onClick={() => setPrintMode('single')}
                className={`rounded-lg px-3 py-2 text-xs font-bold transition sm:text-sm ${
                  printMode === 'single'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                דף בודד (כללי)
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={printMode === 'named_class'}
                onClick={() => setPrintMode('named_class')}
                className={`rounded-lg px-3 py-2 text-xs font-bold transition sm:text-sm ${
                  printMode === 'named_class'
                    ? 'bg-white text-blue-800 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                הדפסה שמית לכיתה
              </button>
            </div>

            {/* Named Class Quick Selector (shown in named batch mode) */}
            {printMode === 'named_class' && (
              <RosterManager
                onChange={handleRosterChange}
                initialRosterId={preselectedRosterId}
                onManageClasses={onGoToClasses}
                dataVersion={dataVersion}
              />
            )}

            {/* Optional Class Archive link selector in Single Sheet mode (only when saved classes exist) */}
            {printMode === 'single' && savedClasses.length > 0 && (
              <div>
                <label
                  htmlFor="single-mode-class-select"
                  className="block text-sm font-semibold text-slate-800"
                >
                  שיוך לכיתה <span className="font-normal text-slate-400">(אופציונלי)</span>
                </label>
                <select
                  id="single-mode-class-select"
                  value={singleModeClassId}
                  onChange={(e) => setSingleModeClassId(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 shadow-xs focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
                >
                  <option value="">ללא שיוך לכיתה</option>
                  {savedClasses.map((cls) => (
                    <option key={cls.id} value={cls.id}>
                      {cls.name}
                      {cls.schoolYear ? ` (${cls.schoolYear})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Quiz Title */}
            <div>
              <label htmlFor="quiz-title" className="block text-sm font-semibold text-slate-800">
                שם המבחן <span className="text-red-500">*</span>
              </label>
              <input
                ref={titleInputRef}
                id="quiz-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onBlur={() => setTitleTouched(true)}
                placeholder="לדוגמה: מבחן במתמטיקה — פרק 3"
                maxLength={80}
                className={`mt-1.5 w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-slate-900 shadow-xs transition focus:ring-2 focus:outline-none ${
                  !isTitleValid && titleTouched
                    ? 'border-red-400 focus:border-red-500 focus:ring-red-500/20'
                    : 'border-slate-300 focus:border-blue-600 focus:ring-blue-600/20'
                }`}
              />
              {!isTitleValid && titleTouched && (
                <p className="mt-1 text-xs font-medium text-red-600">יש להזין שם למבחן.</p>
              )}
            </div>

            {/* Number of Versions (1 = classic single-version, 2..4 = universal multi-version sheet) */}
            <div>
              <span className="block text-sm font-semibold text-slate-800">מספר טורים במבחן</span>
              <div
                role="radiogroup"
                aria-label="מספר טורים במבחן"
                className="mt-1.5 grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1 sm:grid-cols-4"
              >
                {VERSION_COUNT_OPTIONS.map((opt) => (
                  <button
                    key={opt.count}
                    type="button"
                    role="radio"
                    aria-checked={versionCount === opt.count}
                    onClick={() => handleVersionCountChange(opt.count)}
                    className={`rounded-lg px-2 py-1.5 text-xs font-bold transition ${
                      versionCount === opt.count
                        ? 'bg-white text-blue-800 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {isMultiVersion && (
                <p className="mt-1.5 text-xs text-blue-800">
                  דף אוניברסלי אחד לכל הכיתה: כל {versionCount} מפתחות התשובות מוצפנים ב-QR, והתלמיד/ה מסמן/ת את הטור שקיבל/ה בראש הדף.
                </p>
              )}
            </div>

            {/* Multi-version tab bar (only for 2–4 version quizzes) */}
            {isMultiVersion && (
              <div className="space-y-2">
                <div
                  role="tablist"
                  aria-label="בחירת טור לעריכה"
                  className="flex flex-wrap gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-1.5"
                >
                  {Array.from({ length: versionCount }, (_, i) => {
                    const idx = i as OptionIndex;
                    const draft = versionAnswers[idx]!;
                    const missingCount = versionMissingLists[idx]!.length;
                    const answeredCount = draft.length - missingCount;
                    const hasHardErr =
                      Boolean(versionSyntaxErrors[idx]) || Boolean(activeUrlErrors[idx]);
                    const isIncomplete = !hasHardErr && missingCount > 0;
                    const isSelected = effectiveTab === idx;
                    return (
                      <button
                        key={idx}
                        type="button"
                        role="tab"
                        aria-selected={isSelected}
                        onClick={() => setActiveVersionTab(idx)}
                        className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-extrabold transition ${
                          isSelected
                            ? 'bg-blue-700 text-white shadow-xs'
                            : 'bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <span>{getVersionLabel(idx)}</span>
                        {hasHardErr ? (
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                              isSelected ? 'bg-red-500 text-white' : 'bg-red-100 text-red-700'
                            }`}
                          >
                            !
                          </span>
                        ) : isIncomplete ? (
                          <span
                            dir="ltr"
                            className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                              isSelected
                                ? 'bg-amber-400 text-amber-950'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {answeredCount}/{draft.length}
                          </span>
                        ) : (
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                              isSelected
                                ? 'bg-blue-600 text-blue-50'
                                : 'bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            {`${draft.length}✓`}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {versionLengthMismatchHe && (
                  <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                    {versionLengthMismatchHe}
                  </p>
                )}
              </div>
            )}

            {/* Optional Quiz Document URL (per active version when multi-version) */}
            <div>
              <label htmlFor="quiz-url" className="block text-sm font-semibold text-slate-800">
                {isMultiVersion
                  ? `קישור למסמך ${getVersionLabel(effectiveTab)}`
                  : 'קישור למסמך המבחן'}{' '}
                <span className="font-normal text-slate-400">(אופציונלי)</span>
              </label>
              <input
                id="quiz-url"
                type="url"
                dir="ltr"
                value={currentUrlValue}
                onChange={(e) => updateVersionUrl(effectiveTab, e.target.value)}
                placeholder="https://drive.google.com/file/d/.../view"
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-left text-sm text-slate-900 shadow-xs transition focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
              />
              {activeUrlError ? (
                <p className="mt-1 text-xs font-medium text-red-600">{activeUrlError}</p>
              ) : (
                <p className="mt-1 text-xs text-slate-500">
                  נשמר מקומית במכשיר בלבד (לא מקודד ב-QR ולא מודפס על הדף) — יופיע ככפתור פתיחה במסך התוצאות.
                </p>
              )}
            </div>

            {/* Answer Key Input (for active version) */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="answer-key" className="block text-sm font-semibold text-slate-800">
                  {isMultiVersion
                    ? `מפתח תשובות — ${getVersionLabel(effectiveTab)}`
                    : 'מפתח תשובות'}{' '}
                  <span className="text-red-500">*</span>
                  <span className="mr-2 inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-700">
                    <span dir="ltr">
                      {activeAnswers.length} / {SHEET_LAYOUT.maxQuestions}
                    </span>
                    <span>שאלות</span>
                  </span>
                </label>
                <div className="flex flex-wrap items-center gap-1.5">
                  {isMultiVersion && effectiveTab > 0 && (
                    <button
                      type="button"
                      onClick={handleCopyFromVersionA}
                      className="rounded-lg bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                    >
                      העתק מטור א
                    </button>
                  )}
                  {activeAnsweredCount > 0 && (
                    <button
                      type="button"
                      onClick={handleClearActiveAnswers}
                      className="rounded-lg bg-slate-100 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-200 hover:text-slate-900"
                    >
                      נקה
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleLoadSample(SAMPLE_20_KEY)}
                    className="rounded-lg bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200"
                  >
                    דוגמה (20)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleLoadSample(SAMPLE_30_KEY)}
                    className="rounded-lg bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200"
                  >
                    דוגמה (30)
                  </button>
                </div>
              </div>

              <textarea
                id="answer-key"
                rows={2}
                value={versionKeyInputs[effectiveTab]}
                onPaste={() => {
                  pasteFlagRef.current = true;
                }}
                onChange={(e) => handleKeyTextChange(effectiveTab, e.target.value)}
                placeholder="הדבקה מהירה (לדוגמה: 1א, 2ב, 3ג, 4ד) או סימון ישיר בטבלה למטה"
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 shadow-xs transition focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
              />

              {activeSyntaxError && (
                <p
                  role="alert"
                  className="mt-1.5 rounded-lg bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
                >
                  {activeSyntaxError}
                </p>
              )}

              {/* Quick-edit vertical answer key grid (always visible, defaults unselected) */}
              <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700">
                    {isMultiVersion
                      ? `עריכה מהירה — ${getVersionLabel(effectiveTab)}`
                      : 'עריכה מהירה לפי שאלה'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleQuestionCountChange(activeAnswers.length - 1)}
                      disabled={activeAnswers.length <= 1}
                      className="h-7 w-7 rounded-md border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                      title="הסר שאלה אחרונה"
                      aria-label="הסר שאלה אחרונה"
                    >
                      −
                    </button>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={SHEET_LAYOUT.maxQuestions}
                      aria-label="מספר שאלות"
                      value={questionCountDraft}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setQuestionCountDraft(raw);
                        const parsedNum = Number.parseInt(raw, 10);
                        if (
                          Number.isFinite(parsedNum) &&
                          parsedNum >= 1 &&
                          parsedNum <= SHEET_LAYOUT.maxQuestions
                        ) {
                          handleQuestionCountChange(parsedNum);
                        }
                      }}
                      onBlur={() => {
                        const parsedNum = Number.parseInt(questionCountDraft, 10);
                        if (Number.isFinite(parsedNum)) {
                          const clamped = Math.max(
                            1,
                            Math.min(SHEET_LAYOUT.maxQuestions, parsedNum)
                          );
                          handleQuestionCountChange(clamped);
                          setQuestionCountDraft(String(clamped));
                        } else {
                          setQuestionCountDraft(String(activeAnswers.length));
                        }
                      }}
                      className="h-7 w-12 rounded-md border border-slate-300 bg-white text-center text-xs font-bold text-slate-800 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleQuestionCountChange(activeAnswers.length + 1)}
                      disabled={activeAnswers.length >= SHEET_LAYOUT.maxQuestions}
                      className="h-7 w-7 rounded-md border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                      title="הוסף שאלה"
                      aria-label="הוסף שאלה"
                    >
                      +
                    </button>
                  </div>
                </div>

                {/* Progressive disclosure: Optional custom point weights & bonus questions (OFF by default) */}
                <div className="mb-2.5 space-y-2">
                  <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs">
                    <span className="font-semibold text-slate-700">ניקוד מותאם / שאלת בונוס</span>
                    <input
                      type="checkbox"
                      checked={customScoringEnabled}
                      onChange={(e) => handleToggleCustomScoring(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                    />
                  </label>

                  {customScoringEnabled && (
                    <div className="space-y-1.5 rounded-lg border border-indigo-200/80 bg-indigo-50/50 px-2.5 py-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 font-bold text-indigo-950">
                          <span>סה״כ בסיס: {formatPoints(customScoringStats.baseMaxPoints)} נק׳</span>
                          {customScoringStats.bonusMaxPoints > 0 && (
                            <span className="rounded-md bg-indigo-100 px-1.5 py-0.5 text-[11px] text-indigo-800">
                              + {formatPoints(customScoringStats.bonusMaxPoints)} בונוס
                              {customScoringStats.baseMaxPoints > 0
                                ? ` (עד ${Math.round(
                                    ((customScoringStats.baseMaxPoints +
                                      customScoringStats.bonusMaxPoints) /
                                      customScoringStats.baseMaxPoints) *
                                      100
                                  )}%)`
                                : ''}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={handleResetEqualWeights}
                          className="rounded-md bg-white px-2 py-0.5 text-[11px] font-semibold text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-100/70"
                        >
                          איפוס שווה
                        </button>
                      </div>

                      {customScoringStats.allBonus && (
                        <p role="alert" className="text-[11px] font-semibold text-red-700">
                          יש להשאיר לפחות שאלת בסיס אחת (שאינה בונוס).
                        </p>
                      )}
                      {customScoringStats.hasInvalidWeight && (
                        <p role="alert" className="text-[11px] font-semibold text-red-700">
                          יש להזין ניקוד חיובי (עד {MAX_QUESTION_WEIGHT}) לכל שאלה.
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* Progress indicator above the key grid */}
                <div className="mb-3 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                    <span
                      className={`font-semibold ${
                        activeMissingQuestions.length === 0
                          ? 'text-emerald-700'
                          : showMissingAlert
                            ? 'text-amber-900'
                            : 'text-slate-700'
                      }`}
                    >
                      סומנו {activeAnsweredCount} מתוך {activeAnswers.length} שאלות
                      {activeMissingQuestions.length === 0 ? ' ✓' : ''}
                    </span>
                    <span
                      className={`text-[11px] font-medium ${
                        activeMissingQuestions.length === 0 ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {activeMissingQuestions.length === 0
                        ? 'המפתח מלא'
                        : activeMissingQuestions.length === 1
                          ? 'חסרה תשובה אחת'
                          : `חסרות ${activeMissingQuestions.length} תשובות`}
                    </span>
                  </div>
                  <div
                    className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200"
                    role="progressbar"
                    aria-valuenow={activeAnsweredCount}
                    aria-valuemin={0}
                    aria-valuemax={activeAnswers.length}
                    aria-label="התקדמות מילוי מפתח התשובות"
                  >
                    <div
                      className={`h-full rounded-full transition-all duration-200 ${
                        activeMissingQuestions.length === 0
                          ? 'bg-emerald-500'
                          : showMissingAlert
                            ? 'bg-amber-500'
                            : 'bg-blue-600'
                      }`}
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                </div>

                {/* Pre-print Hebrew alert listing exact missing question numbers */}
                {activeMissingAlertHe && (
                  <div
                    role="alert"
                    className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800"
                  >
                    <span>{activeMissingAlertHe}</span>
                    <button
                      type="button"
                      onClick={() =>
                        focusQuestionRow(effectiveTab, activeMissingQuestions[0]! - 1)
                      }
                      className="shrink-0 rounded-md bg-white px-2 py-1 text-[11px] font-bold text-red-700 ring-1 ring-red-200 hover:bg-red-100"
                    >
                      עבור לשאלה {activeMissingQuestions[0]}
                    </button>
                  </div>
                )}

                {/* Vertical top-to-bottom column layout matching the printed A4 sheet 1:1 */}
                {leftColIndices.length === 0 ? (
                  <div className="flex flex-col gap-1.5" data-layout="single-column">
                    {rightColIndices.map((qIdx) => renderQuestionRow(qIdx, false))}
                  </div>
                ) : (
                  <div
                    className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:items-start xl:gap-3"
                    data-layout="two-vertical-columns"
                  >
                    {/* Right column in RTL: Questions 1–15 top-to-bottom */}
                    <div className="flex flex-col gap-1.5" data-column="right">
                      <div className="px-1 text-[11px] font-semibold text-slate-500">
                        שאלות 1–{rowsPerColumn}
                      </div>
                      {rightColIndices.map((qIdx) => renderQuestionRow(qIdx, true))}
                    </div>

                    {/* Left column in RTL: Questions 16–N top-to-bottom */}
                    <div className="flex flex-col gap-1.5" data-column="left">
                      <div className="px-1 text-[11px] font-semibold text-slate-500">
                        שאלות {rowsPerColumn + 1}–{activeAnswers.length}
                      </div>
                      {leftColIndices.map((qIdx) => renderQuestionRow(qIdx, true))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {qrError && (
              <p className="rounded-xl bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                {qrError}
              </p>
            )}

            {/* Pending notice while title or answers are incomplete */}
            {!qrMetrics && (hasAnyMissingAnswers || !isTitleValid) && !qrError && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs font-medium text-amber-900">
                {!isTitleValid
                  ? 'הזן שם למבחן והשלם את כל התשובות כדי ליצור את הדף להדפסה.'
                  : 'הדף יהיה מוכן להדפסה מיד לאחר השלמת כל התשובות במפתח.'}
              </div>
            )}

            {/* Plain-Hebrew high-density warning (only shown if QR gets unusually dense) */}
            {qrMetrics && qrMetrics.version > 10 && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900">
                מספר הטורים, הניקוד המותאם או אורך השמות מגדילים את צפיפות הקוד. מומלץ לקצר כותרת
                ארוכה כדי לשפר את מהירות הסריקה בטלפון.
              </div>
            )}

            {/* Primary Print Action */}
            <div className="space-y-2.5 pt-1">
              <button
                type="button"
                onClick={handlePrint}
                disabled={!canClickPrintOrValidate}
                className="w-full rounded-xl bg-blue-700 px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300"
              >
                {printMode === 'single'
                  ? 'הדפסת דף תשובות (A4)'
                  : isEncodingBatch
                    ? `מכין ${rosterSelection.students.length} דפים שמיים...`
                    : rosterSelection.students.length > 0
                      ? `הדפסת ${rosterSelection.students.length} דפים שמיים (A4)`
                      : 'בחר כיתה או הזן שמות להדפסה'}
              </button>

              {/* Advanced options & technical diagnostics hidden behind a collapsible toggle */}
              <details className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-xs text-slate-600">
                <summary className="cursor-pointer font-semibold text-slate-600 select-none hover:text-slate-900">
                  אפשרויות מתקדמות
                </summary>
                <div className="mt-2.5 space-y-2.5 border-t border-slate-200/80 pt-2.5">
                  <button
                    type="button"
                    onClick={handleDownloadSvg}
                    disabled={!canClickPrintOrValidate}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {printMode === 'named_class' ? 'הורדת קובץ דף נוכחי' : 'הורדת קובץ להדפסה'}
                  </button>

                  {qrMetrics && (
                    <div className="text-[11px] text-slate-500">
                      צפיפות קוד{printMode === 'named_class' ? ' (מקסימלית בכיתה)' : ''}: גרסה{' '}
                      {qrMetrics.version} ({qrMetrics.matrixModules}×{qrMetrics.matrixModules}) •{' '}
                      {qrMetrics.moduleSizeMm.toFixed(2)} מ״מ ליחידה
                    </div>
                  )}
                </div>
              </details>
            </div>
          </section>

          {/* Live A4 Sheet Preview (Left column in RTL) */}
          <section className="lg:col-span-7">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-700">תצוגה מקדימה להדפסה (A4)</h2>
            </div>

            {/* Student preview pager in named class mode */}
            {printMode === 'named_class' && rosterSelection.students.length > 0 && (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2 font-bold text-blue-950">
                  <span>
                    דף {previewStudentIndex + 1} מתוך {rosterSelection.students.length}:
                  </span>
                  <span className="rounded-md bg-white px-2 py-0.5 text-blue-800 shadow-2xs">
                    {activePreviewStudentName}
                  </span>
                  {activePreviewStudentId && (
                    <span
                      dir="ltr"
                      className="rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800"
                    >
                      ת.ז. {activePreviewStudentId}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPreviewStudentIndex((i) => Math.max(0, i - 1))}
                    disabled={previewStudentIndex === 0}
                    className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 font-bold text-blue-800 hover:bg-blue-100 disabled:opacity-40"
                  >
                    הקודם
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewStudentIndex((i) =>
                        Math.min(rosterSelection.students.length - 1, i + 1)
                      )
                    }
                    disabled={previewStudentIndex >= rosterSelection.students.length - 1}
                    className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 font-bold text-blue-800 hover:bg-blue-100 disabled:opacity-40"
                  >
                    הבא
                  </button>
                </div>
              </div>
            )}

            <div className="mx-auto max-w-[660px] overflow-hidden rounded-xl border border-slate-300 bg-white shadow-lg">
              <PrintableSheet
                svgId="printable-sheet-svg"
                title={title}
                version=""
                versionCount={versionCount}
                questionCount={questionCount}
                qrText={
                  printMode === 'single'
                    ? (encodedQr?.qrText ?? '')
                    : (activePreviewSheet?.qrText ?? '')
                }
                studentName={printMode === 'named_class' ? activePreviewStudentName : undefined}
                classNameLabel={
                  printMode === 'named_class' ? rosterSelection.savedClassName : undefined
                }
                className="block h-auto w-full"
              />
            </div>
          </section>
        </div>
      </div>

      {/* Exact A4 sheet(s) shown exclusively during window.print() — 1 page per student, zero trailing blank page */}
      <div className="print-deck hidden">
        {printMode === 'single' ? (
          <div className="print-only-sheet">
            <PrintableSheet
              title={title}
              version=""
              versionCount={versionCount}
              questionCount={questionCount}
              qrText={encodedQr?.qrText ?? ''}
              className="block h-auto w-full"
            />
          </div>
        ) : (
          batchSheets.map((sheet) => (
            <div key={sheet.key} className="print-only-sheet">
              <PrintableSheet
                title={title}
                version=""
                versionCount={versionCount}
                questionCount={questionCount}
                qrText={sheet.qrText}
                studentName={sheet.studentName}
                classNameLabel={rosterSelection.savedClassName}
                className="block h-auto w-full"
              />
            </div>
          ))
        )}
      </div>
    </>
  );
}
