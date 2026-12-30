import { useCallback, useEffect, useRef, useState } from 'react';
import type { FiducialQuad } from '../omr/fiducials';
import {
  areFiducialsStable,
  probeLiveCameraFrame,
  type LiveDetectionState,
} from '../omr/livePreview';
import { isOpenCvLoaded, loadOpenCv, type RawRgbaImage } from '../omr/opencvLoader';
import { gradeAnswerSheetImage } from '../omr/pipeline';
import type { ScanResult, SessionQuestionAdjustments, StoredScanRecord } from '../shared/types';
import { getGraderStore, type SessionSummary } from '../storage/db';
import { computeQuizSignature } from '../storage/signature';
import {
  buildSheetFingerprint,
  createBatchReadErrorItem,
  createEmptyBatchStats,
  processScanForBatch,
  shouldSuppressSameSheet,
  type BatchQueueItem,
  type BatchScanExceptionItem,
  type BatchSessionStats,
  type SameSheetDebounceState,
  type ScanMode,
} from './batchQueue';
import {
  canManualCaptureNow,
  getLiveQualityThresholds,
  hasAllFourCornersDetected,
  loadFlexibleScanModePreference,
  saveFlexibleScanModePreference,
} from './qualityGates';
import { ResultsView } from './ResultsView';

export interface ScannerViewProps {
  activeSessionSignature?: string | null;
  onSessionUpdated?: (sessionSignature: string) => void;
  onOpenClassResults?: (sessionSignature: string) => void;
}

type CaptureSource = 'live' | 'file';

interface ExtendedTrackCapabilities extends MediaTrackCapabilities {
  torch?: boolean;
  focusMode?: string[];
}

interface ExtendedConstraintSet extends MediaTrackConstraintSet {
  torch?: boolean;
  focusMode?: string;
}

interface BatchUploadProgress {
  current: number;
  total: number;
  fileName: string;
  autoSaved: number;
  exceptions: number;
}

interface LiveBatchToast {
  kind: 'saved' | 'error';
  text: string;
}

const MAX_UPLOAD_DIMENSION = 2400;
const LIVE_PREVIEW_MAX_WIDTH = 640;
const LIVE_QR_MAX_DIM = 1440;
/** ~3.5 FPS throttled live detection interval */
const LIVE_PROBE_INTERVAL_MS = 280;
/** Consecutive stable frames with 4 fiducials + GR1 QR before auto-capture triggers */
const AUTO_CAPTURE_STABLE_FRAMES = 2;
/** Max wait time for hardware still capture before falling back to <video> frame */
const TAKE_PHOTO_TIMEOUT_MS = 3000;
/** Auto-dismiss delay for live batch toast feedback */
const LIVE_BATCH_TOAST_MS = 2400;

function vibrateSafe(pattern: number | number[]) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // Non-fatal on browsers/devices without haptics
  }
}

function revokeQueuePreviewUrls(items: readonly BatchQueueItem[]) {
  for (const item of items) {
    if (item.kind === 'read_error' && item.previewUrl) {
      URL.revokeObjectURL(item.previewUrl);
    }
  }
}

async function decodeBlobToRgba(blob: Blob): Promise<RawRgbaImage> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('לא ניתן לקרוא את קובץ התמונה שנבחר.'));
      el.src = objectUrl;
    });

    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    if (!natW || !natH) {
      throw new Error('התמונה ריקה או פגומה.');
    }

    const scale = Math.min(1, MAX_UPLOAD_DIMENSION / Math.max(natW, natH));
    const width = Math.max(1, Math.round(natW * scale));
    const height = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('לא ניתן ליצור משטח עיבוד תמונה בדפדפן.');
    }

    ctx.drawImage(img, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    return {
      data: imageData.data,
      width: imageData.width,
      height: imageData.height,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function takePhotoWithTimeout(
  videoTrack: MediaStreamTrack,
  timeoutMs = TAKE_PHOTO_TIMEOUT_MS
): Promise<Blob> {
  if (typeof ImageCapture === 'undefined') {
    throw new Error('ImageCapture API is not supported');
  }
  const imageCapture = new ImageCapture(videoTrack);
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race<Blob>([
      imageCapture.takePhoto(),
      new Promise<Blob>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error('ImageCapture.takePhoto timed out'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }
}

/**
 * Computes the exact rendered image rectangle of a `<video class="object-contain">`
 * element inside a container of size `containerW × containerH`.
 */
function computeContainedVideoRect(
  containerW: number,
  containerH: number,
  videoW: number,
  videoH: number
) {
  const scale = Math.min(containerW / videoW, containerH / videoH);
  const drawW = videoW * scale;
  const drawH = videoH * scale;
  const offsetX = (containerW - drawW) / 2;
  const offsetY = (containerH - drawH) / 2;
  return { scale, drawW, drawH, offsetX, offsetY };
}

function drawLiveOverlay(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  fiducialsNorm: FiducialQuad | null,
  state: LiveDetectionState
) {
  const rect = video.getBoundingClientRect();
  const elW = rect.width;
  const elH = rect.height;
  if (elW <= 0 || elH <= 0) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.max(1, Math.round(elW * dpr));
  const targetH = Math.max(1, Math.round(elH * dpr));
  if (canvas.width !== targetW) canvas.width = targetW;
  if (canvas.height !== targetH) canvas.height = targetH;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.setTransform(targetW / elW, 0, 0, targetH / elH, 0, 0);
  ctx.clearRect(0, 0, elW, elH);

  if (!fiducialsNorm || video.videoWidth <= 0 || video.videoHeight <= 0) return;

  // Match <video class="h-full w-full object-contain"> rendered image rect pixel-for-pixel
  const { drawW, drawH, offsetX, offsetY } = computeContainedVideoRect(
    elW,
    elH,
    video.videoWidth,
    video.videoHeight
  );

  const mapPt = (p: { x: number; y: number }) => ({
    x: offsetX + p.x * drawW,
    y: offsetY + p.y * drawH,
  });

  const tl = mapPt(fiducialsNorm.tl);
  const tr = mapPt(fiducialsNorm.tr);
  const br = mapPt(fiducialsNorm.br);
  const bl = mapPt(fiducialsNorm.bl);

  const isReady = state === 'ready';
  const strokeColor = isReady ? '#10B981' : '#F59E0B';
  const fillColor = isReady ? 'rgba(16, 185, 129, 0.14)' : 'rgba(245, 158, 11, 0.10)';

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(tl.x, tl.y);
  ctx.lineTo(tr.x, tr.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();

  ctx.fillStyle = fillColor;
  ctx.fill();

  ctx.lineWidth = isReady ? 3.5 : 2.8;
  ctx.strokeStyle = strokeColor;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Draw crisp corner dots on the 4 detected fiducial centroids
  for (const pt of [tl, tr, br, bl]) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, isReady ? 6.5 : 5.5, 0, Math.PI * 2);
    ctx.fillStyle = strokeColor;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
  }
  ctx.restore();
}

export function ScannerView({
  activeSessionSignature,
  onSessionUpdated,
  onOpenClassResults,
}: ScannerViewProps) {
  const [cvStatus, setCvStatus] = useState<'loading' | 'ready' | 'error'>(
    isOpenCvLoaded() ? 'ready' : 'loading'
  );
  const [cvError, setCvError] = useState<string | null>(null);

  // Single vs. Batch mode (defaults to Single Scan)
  const [scanMode, setScanMode] = useState<ScanMode>('single');

  const [cameraActive, setCameraActive] = useState(false);
  const [isStartingCamera, setIsStartingCamera] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchEnabled, setTorchEnabled] = useState(false);

  const [isProcessing, setIsProcessing] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [currentScanSessionCount, setCurrentScanSessionCount] = useState(0);
  const [currentSessionAdjustments, setCurrentSessionAdjustments] = useState<
    SessionQuestionAdjustments | undefined
  >(undefined);

  // Batch session banner & last-saved feedback toast
  const [activeSessionSummary, setActiveSessionSummary] = useState<SessionSummary | null>(null);
  const [lastSavedNotice, setLastSavedNotice] = useState<string | null>(null);

  // Live viewfinder detection, ergonomic flexible mode, & auto-capture state
  const [autoCapture, setAutoCapture] = useState(true);
  const [flexibleMode, setFlexibleMode] = useState<boolean>(() => loadFlexibleScanModePreference());
  const [liveState, setLiveState] = useState<LiveDetectionState>('searching');
  const [hasFourCorners, setHasFourCorners] = useState(false);
  const [liveNudge, setLiveNudge] = useState<string | null>(null);
  const [liveDebounceHold, setLiveDebounceHold] = useState(false);
  const [stableStreak, setStableStreak] = useState(0);

  // Multi-file upload Exceptions-Only Review Queue + Live Batch fix-as-you-go state (in-memory only)
  const [batchQueue, setBatchQueue] = useState<BatchQueueItem[]>([]);
  const [batchStats, setBatchStats] = useState<BatchSessionStats>(createEmptyBatchStats);
  const [liveBatchException, setLiveBatchException] = useState<BatchScanExceptionItem | null>(null);
  const [reviewingQueue, setReviewingQueue] = useState(false);
  const [batchSummary, setBatchSummary] = useState<BatchSessionStats | null>(null);
  const [batchUploadProgress, setBatchUploadProgress] = useState<BatchUploadProgress | null>(null);
  const [liveBatchToast, setLiveBatchToast] = useState<LiveBatchToast | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraStartTokenRef = useRef(0);
  const lastOverlayRef = useRef<{ quad: FiducialQuad | null; state: LiveDetectionState }>({
    quad: null,
    state: 'searching',
  });
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastCaptureSourceRef = useRef<CaptureSource>('file');

  // Refs synced with reactive state for the throttled live probe loop & cleanup
  const scanModeRef = useRef(scanMode);
  scanModeRef.current = scanMode;
  const autoCaptureRef = useRef(autoCapture);
  autoCaptureRef.current = autoCapture;
  const flexibleModeRef = useRef(flexibleMode);
  flexibleModeRef.current = flexibleMode;
  const isProcessingRef = useRef(isProcessing);
  isProcessingRef.current = isProcessing;
  const batchQueueRef = useRef(batchQueue);
  batchQueueRef.current = batchQueue;
  const batchStatsRef = useRef(batchStats);
  batchStatsRef.current = batchStats;

  const toggleFlexibleMode = useCallback(() => {
    setFlexibleMode((prev) => {
      const next = !prev;
      saveFlexibleScanModePreference(next);
      return next;
    });
  }, []);

  // Same-sheet debounce tracking for live batch mode
  const lastBatchCaptureRef = useRef<SameSheetDebounceState | null>(null);
  const sheetClearedSinceLastCaptureRef = useRef(true);
  const liveBatchToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showLiveBatchToast = useCallback((toast: LiveBatchToast) => {
    setLiveBatchToast(toast);
    if (liveBatchToastTimerRef.current !== null) {
      clearTimeout(liveBatchToastTimerRef.current);
    }
    liveBatchToastTimerRef.current = setTimeout(() => {
      setLiveBatchToast(null);
      liveBatchToastTimerRef.current = null;
    }, LIVE_BATCH_TOAST_MS);
  }, []);

  const refreshActiveSessionSummary = useCallback(async (preferredSignature?: string | null) => {
    try {
      const sessions = await getGraderStore().listSessions();
      const activeSessions = sessions.filter((s) => !s.archived);
      if (activeSessions.length === 0) {
        setActiveSessionSummary(null);
        return;
      }
      const target =
        (preferredSignature
          ? activeSessions.find((s) => s.signature === preferredSignature)
          : null) ?? activeSessions[0]!;
      setActiveSessionSummary(target);
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    void refreshActiveSessionSummary(activeSessionSignature);
  }, [activeSessionSignature, refreshActiveSessionSummary]);

  // Preload OpenCV.js WASM in the background as soon as user opens Scanner tab
  useEffect(() => {
    let cancelled = false;
    if (isOpenCvLoaded()) {
      setCvStatus('ready');
      return;
    }

    loadOpenCv()
      .then(() => {
        if (!cancelled) {
          setCvStatus('ready');
          setCvError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setCvStatus('error');
          setCvError(err instanceof Error ? err.message : 'שגיאה בטעינת מנוע הסריקה');
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const stopCamera = useCallback(() => {
    cameraStartTokenRef.current += 1;
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    lastOverlayRef.current = { quad: null, state: 'searching' };
    setIsStartingCamera(false);
    setCameraActive(false);
    setTorchSupported(false);
    setTorchEnabled(false);
    setLiveState('searching');
    setHasFourCorners(false);
    setLiveNudge(null);
    setLiveDebounceHold(false);
    setStableStreak(0);
    setLiveBatchToast(null);
    if (liveBatchToastTimerRef.current !== null) {
      clearTimeout(liveBatchToastTimerRef.current);
      liveBatchToastTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
      revokeQueuePreviewUrls(batchQueueRef.current);
    };
  }, [stopCamera]);

  const startCamera = useCallback(
    async (options?: { preserveLiveBatchStats?: boolean }) => {
      setCameraError(null);
      setScanError(null);
      setBatchSummary(null);
      setLiveBatchException(null);
      if (!options?.preserveLiveBatchStats && batchQueueRef.current.length === 0) {
        setBatchStats(createEmptyBatchStats());
      }
      setLiveState('searching');
      setHasFourCorners(false);
      setLiveNudge(null);
      setLiveDebounceHold(false);
      setStableStreak(0);
      setTorchSupported(false);
      setTorchEnabled(false);
      lastOverlayRef.current = { quad: null, state: 'searching' };
      lastBatchCaptureRef.current = null;
      sheetClearedSinceLastCaptureRef.current = true;

      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'הדפדפן אינו תומך בגישה ישירה למצלמה חיה — ניתן להעלות תמונות מהמכשיר באמצעות הכפתור למטה.'
        );
        return;
      }

      // Stop any previous stream before requesting a new one
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
        streamRef.current = null;
      }

      const requestToken = ++cameraStartTokenRef.current;
      setIsStartingCamera(true);

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });

        // If camera was closed or restarted while awaiting permission, release this stale stream
        if (requestToken !== cameraStartTokenRef.current) {
          for (const track of stream.getTracks()) {
            track.stop();
          }
          return;
        }

        const videoTrack = stream.getVideoTracks()[0];
        const capabilities = videoTrack?.getCapabilities?.() as
          | ExtendedTrackCapabilities
          | undefined;
        setTorchSupported(Boolean(capabilities?.torch));
        setTorchEnabled(false);

        if (
          videoTrack &&
          Array.isArray(capabilities?.focusMode) &&
          capabilities.focusMode.includes('continuous')
        ) {
          try {
            const focusConstraint: ExtendedConstraintSet = { focusMode: 'continuous' };
            await videoTrack.applyConstraints({
              advanced: [focusConstraint],
            });
          } catch {
            // Best-effort: some devices advertise continuous focus but reject runtime applyConstraints
          }

          // Re-check stale token after async applyConstraints
          if (requestToken !== cameraStartTokenRef.current) {
            for (const track of stream.getTracks()) {
              track.stop();
            }
            return;
          }
        }

        streamRef.current = stream;
        setIsStartingCamera(false);
        setCameraActive(true);
      } catch {
        if (requestToken !== cameraStartTokenRef.current) return;
        setCameraError(
          'לא ניתן לפתוח את המצלמה (יש לאשר הרשאת מצלמה בחיבור HTTPS, או להשתמש בהעלאת תמונות מהמכשיר).'
        );
        stopCamera();
      }
    },
    [stopCamera]
  );

  const finishLiveBatchSession = useCallback(() => {
    stopCamera();
    const stats = batchStatsRef.current;
    if (
      stats.autoSavedCount > 0 ||
      stats.resolvedExceptionsCount > 0 ||
      stats.skippedCount > 0
    ) {
      setBatchSummary({ ...stats });
      setBatchStats(createEmptyBatchStats());
    }
  }, [stopCamera]);

  const toggleTorch = useCallback(async () => {
    const videoTrack = streamRef.current?.getVideoTracks()[0];
    if (!videoTrack || !torchSupported) return;

    const nextEnabled = !torchEnabled;
    try {
      const torchConstraint: ExtendedConstraintSet = { torch: nextEnabled };
      await videoTrack.applyConstraints({
        advanced: [torchConstraint],
      });
      setTorchEnabled(nextEnabled);
    } catch {
      // Device reported torch capability but rejected runtime toggle
      setTorchSupported(false);
      setTorchEnabled(false);
    }
  }, [torchEnabled, torchSupported]);

  // Attach active MediaStream reliably whenever the fullscreen <video> mounts
  useEffect(() => {
    if (!cameraActive || scanResult || liveBatchException || reviewingQueue) return;
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;

    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    video.play().catch(() => {
      // Autoplay fallback handled by playsInline + muted
    });
  }, [cameraActive, scanResult, liveBatchException, reviewingQueue]);

  // Lock background page scroll and allow Escape key to close while fullscreen camera is open
  useEffect(() => {
    if (!cameraActive || scanResult || liveBatchException || reviewingQueue) return;

    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isProcessingRef.current) {
        if (
          scanModeRef.current === 'batch' &&
          (batchStatsRef.current.autoSavedCount > 0 ||
            batchStatsRef.current.resolvedExceptionsCount > 0)
        ) {
          finishLiveBatchSession();
        } else {
          stopCamera();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [cameraActive, scanResult, liveBatchException, reviewingQueue, stopCamera, finishLiveBatchSession]);

  // Keep fiducial overlay aligned pixel-for-pixel across mobile orientation & viewport resizes
  useEffect(() => {
    if (!cameraActive || scanResult || liveBatchException || reviewingQueue) return;

    const redrawOverlay = () => {
      const video = videoRef.current;
      const overlay = overlayCanvasRef.current;
      if (!video || !overlay) return;
      drawLiveOverlay(overlay, video, lastOverlayRef.current.quad, lastOverlayRef.current.state);
    };

    const video = videoRef.current;
    let resizeObserver: ResizeObserver | null = null;
    if (video && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(redrawOverlay);
      resizeObserver.observe(video);
    }
    window.addEventListener('resize', redrawOverlay);
    window.addEventListener('orientationchange', redrawOverlay);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', redrawOverlay);
      window.removeEventListener('orientationchange', redrawOverlay);
    };
  }, [cameraActive, scanResult, liveBatchException, reviewingQueue]);

  const processSingleRgbaImage = useCallback(
    async (image: RawRgbaImage, source: CaptureSource) => {
      lastCaptureSourceRef.current = source;
      setIsProcessing(true);
      isProcessingRef.current = true;
      setScanError(null);

      try {
        const result = await gradeAnswerSheetImage(image);
        stopCamera();

        // Look up existing scan count and any saved retroactive adjustments in this quiz session
        let existingCount = 0;
        let existingAdjustments: SessionQuestionAdjustments | undefined;
        try {
          const sig = computeQuizSignature(result.payload);
          const store = getGraderStore();
          const [existingScans, existingSession] = await Promise.all([
            store.listScansForSession(sig),
            store.getSession(sig),
          ]);
          existingCount = existingScans.length;
          existingAdjustments = existingSession?.questionAdjustments;
        } catch {
          existingCount = 0;
          existingAdjustments = undefined;
        }

        setCurrentScanSessionCount(existingCount);
        setCurrentSessionAdjustments(existingAdjustments);
        setScanResult(result);
        window.scrollTo({ top: 0 });
      } catch (err: unknown) {
        setScanError(
          err instanceof Error
            ? err.message
            : 'אירעה שגיאה בלתי צפויה בעיבוד דף התשובות. נסה לצלם שוב בתאורה טובה.'
        );
      } finally {
        setIsProcessing(false);
        isProcessingRef.current = false;
      }
    },
    [stopCamera]
  );

  const processLiveBatchImage = useCallback(
    async (image: RawRgbaImage, options?: { manualOverride?: boolean }) => {
      lastCaptureSourceRef.current = 'live';
      setIsProcessing(true);
      isProcessingRef.current = true;
      setScanError(null);

      try {
        const result = await gradeAnswerSheetImage(image);
        const nowMs = Date.now();
        const fingerprint = buildSheetFingerprint(result);
        const isGenericSheet = !result.payload.s?.trim() && !result.payload.id?.trim();

        // Safety-net same-sheet debounce after full decode (skipped on explicit manual capture override)
        if (
          !options?.manualOverride &&
          shouldSuppressSameSheet({
            fingerprint,
            nowMs,
            lastCapture: lastBatchCaptureRef.current,
            sheetClearedSinceLastCapture: sheetClearedSinceLastCaptureRef.current,
            isGenericSheet,
          })
        ) {
          setLiveDebounceHold(true);
          return;
        }

        lastBatchCaptureRef.current = { fingerprint, timestampMs: nowMs, isGenericSheet };
        sheetClearedSinceLastCaptureRef.current = false;

        const batchOutcome = await processScanForBatch(result, getGraderStore(), {
          sourceLabel: 'צילום במצלמה',
          expectedSessionSignature: batchStatsRef.current.lastSessionSignature,
        });

        if (batchOutcome.outcome === 'auto_saved') {
          setLiveDebounceHold(true);
          vibrateSafe(40);
          setBatchStats((prev) => ({
            ...prev,
            autoSavedCount: prev.autoSavedCount + 1,
            lastSessionSignature: prev.lastSessionSignature ?? batchOutcome.sessionSignature,
          }));
          showLiveBatchToast({
            kind: 'saved',
            text: `נשמר: ${batchOutcome.record.studentName} — ${batchOutcome.record.scorePercent}`,
          });
          onSessionUpdated?.(batchOutcome.sessionSignature);
          void refreshActiveSessionSummary(batchOutcome.sessionSignature);
        } else {
          // Fix-as-you-go: pause live camera immediately and open ResultsView for this single sheet
          vibrateSafe([30, 40, 30]);
          stopCamera();
          setBatchStats((prev) => ({
            ...prev,
            lastSessionSignature: prev.lastSessionSignature ?? batchOutcome.item.sessionSignature,
          }));
          setLiveBatchException(batchOutcome.item);
          window.scrollTo({ top: 0 });
        }
      } catch {
        // Alignment / read failure: show brief red feedback right on the live overlay and stay in camera
        vibrateSafe([30, 40, 30]);
        showLiveBatchToast({
          kind: 'error',
          text: 'הקריאה נכשלה — יישר וסרוק שוב',
        });
      } finally {
        setIsProcessing(false);
        isProcessingRef.current = false;
      }
    },
    [onSessionUpdated, refreshActiveSessionSummary, showLiveBatchToast, stopCamera]
  );

  const handleCaptureLiveFrame = useCallback(
    async (options?: { manualOverride?: boolean }) => {
      if (isProcessingRef.current) return;
      const video = videoRef.current;
      if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
        setScanError('המצלמה עדיין מתמקדת — נסה שוב בעוד רגע.');
        return;
      }

      // Lock immediately so auto-capture ticks and rapid taps cannot overlap during takePhoto()
      setIsProcessing(true);
      isProcessingRef.current = true;
      setScanError(null);

      let capturedImage: RawRgbaImage | null = null;

      try {
        // 1. Prefer full-resolution hardware still capture (HDR + native autofocus) when supported
        const videoTrack = streamRef.current?.getVideoTracks()[0];
        if (
          typeof ImageCapture !== 'undefined' &&
          videoTrack &&
          videoTrack.readyState === 'live'
        ) {
          try {
            const photoBlob = await takePhotoWithTimeout(videoTrack, TAKE_PHOTO_TIMEOUT_MS);
            // Abort cleanly if the camera was closed/unmounted while waiting for takePhoto()
            if (!streamRef.current) return;
            capturedImage = await decodeBlobToRgba(photoBlob);
          } catch {
            // Fall back seamlessly to full-resolution <video> capture
            capturedImage = null;
          }
        }

        // 2. Fallback: capture directly from <video> at full videoWidth × videoHeight
        if (!capturedImage) {
          if (!streamRef.current) return;
          const currentVideo = videoRef.current;
          if (!currentVideo || currentVideo.videoWidth === 0 || currentVideo.videoHeight === 0) {
            setScanError('המצלמה עדיין מתמקדת — נסה שוב בעוד רגע.');
            return;
          }

          const canvas = document.createElement('canvas');
          canvas.width = currentVideo.videoWidth;
          canvas.height = currentVideo.videoHeight;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) {
            setScanError('לא ניתן ללכוד תמונה מהמצלמה.');
            return;
          }

          ctx.drawImage(currentVideo, 0, 0, canvas.width, canvas.height);
          const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
          capturedImage = {
            data: frame.data,
            width: frame.width,
            height: frame.height,
          };
        }

        if (scanModeRef.current === 'batch') {
          await processLiveBatchImage(capturedImage, { manualOverride: options?.manualOverride });
        } else {
          await processSingleRgbaImage(capturedImage, 'live');
        }
      } finally {
        setIsProcessing(false);
        isProcessingRef.current = false;
      }
    },
    [processLiveBatchImage, processSingleRgbaImage]
  );

  // Throttled ~3.5 FPS live fiducial + QR feedback loop while rear camera is active
  useEffect(() => {
    if (!cameraActive || cvStatus !== 'ready' || scanResult || liveBatchException || reviewingQueue) {
      return;
    }

    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let lastReadyQuad: FiducialQuad | null = null;
    let consecutiveReady = 0;

    // Reusable offscreen canvases to avoid per-frame DOM allocations
    const previewCanvas = document.createElement('canvas');
    const previewCtx = previewCanvas.getContext('2d', { willReadFrequently: true });
    const qrCanvas = document.createElement('canvas');
    const qrCtx = qrCanvas.getContext('2d', { willReadFrequently: true });

    const scheduleNext = (delayMs: number) => {
      if (!cancelled) {
        timerId = setTimeout(() => {
          void runProbeTick();
        }, delayMs);
      }
    };

    const runProbeTick = async () => {
      if (cancelled) return;
      if (isProcessingRef.current) {
        scheduleNext(LIVE_PROBE_INTERVAL_MS);
        return;
      }

      const video = videoRef.current;
      const overlay = overlayCanvasRef.current;
      if (
        !video ||
        !overlay ||
        !previewCtx ||
        !qrCtx ||
        video.readyState < 2 ||
        video.videoWidth === 0 ||
        video.videoHeight === 0
      ) {
        scheduleNext(LIVE_PROBE_INTERVAL_MS);
        return;
      }

      const tickStart = performance.now();
      try {
        const { cv } = await loadOpenCv();
        if (cancelled || isProcessingRef.current) return;

        // Downscale live frame to ~640px wide for fast fiducial detection
        const previewScale = Math.min(1, LIVE_PREVIEW_MAX_WIDTH / video.videoWidth);
        const pw = Math.max(1, Math.round(video.videoWidth * previewScale));
        const ph = Math.max(1, Math.round(video.videoHeight * previewScale));
        if (previewCanvas.width !== pw) previewCanvas.width = pw;
        if (previewCanvas.height !== ph) previewCanvas.height = ph;

        previewCtx.drawImage(video, 0, 0, pw, ph);
        const previewData = previewCtx.getImageData(0, 0, pw, ph);

        // Lazily capture sharper frame ONLY when all 4 fiducials pass geometry gates
        const getQrFrame = (): RawRgbaImage => {
          const qrScale = Math.min(
            1,
            LIVE_QR_MAX_DIM / Math.max(video.videoWidth, video.videoHeight)
          );
          const qw = Math.max(1, Math.round(video.videoWidth * qrScale));
          const qh = Math.max(1, Math.round(video.videoHeight * qrScale));
          if (qrCanvas.width !== qw) qrCanvas.width = qw;
          if (qrCanvas.height !== qh) qrCanvas.height = qh;
          qrCtx.drawImage(video, 0, 0, qw, qh);
          const qd = qrCtx.getImageData(0, 0, qw, qh);
          return { data: qd.data, width: qd.width, height: qd.height };
        };

        const probe = probeLiveCameraFrame(
          cv,
          { data: previewData.data, width: pw, height: ph },
          getQrFrame,
          getLiveQualityThresholds(flexibleModeRef.current)
        );

        if (cancelled) return;

        if (probe.state === 'searching') {
          sheetClearedSinceLastCaptureRef.current = true;
          setLiveDebounceHold(false);
        }

        // Same-sheet debounce check in live batch mode using live-decoded GR1 QR fingerprint
        const isSameSheetSuppressed =
          scanModeRef.current === 'batch' &&
          probe.state === 'ready' &&
          shouldSuppressSameSheet({
            fingerprint: probe.qrText,
            nowMs: Date.now(),
            lastCapture: lastBatchCaptureRef.current,
            sheetClearedSinceLastCapture: sheetClearedSinceLastCaptureRef.current,
          });

        setLiveDebounceHold(isSameSheetSuppressed);

        const visualState: LiveDetectionState = isSameSheetSuppressed
          ? 'fiducials_only'
          : probe.state;

        lastOverlayRef.current = { quad: probe.fiducialsNorm, state: visualState };
        drawLiveOverlay(overlay, video, probe.fiducialsNorm, visualState);
        setLiveState(probe.state);
        setHasFourCorners(hasAllFourCornersDetected(probe));
        setLiveNudge(probe.nudgeHe);

        if (probe.state === 'ready' && probe.fiducialsNorm && !isSameSheetSuppressed) {
          if (areFiducialsStable(lastReadyQuad, probe.fiducialsNorm)) {
            consecutiveReady += 1;
          } else {
            consecutiveReady = 1;
          }
          lastReadyQuad = probe.fiducialsNorm;
          setStableStreak(consecutiveReady);

          if (autoCaptureRef.current && consecutiveReady >= AUTO_CAPTURE_STABLE_FRAMES) {
            consecutiveReady = 0;
            lastReadyQuad = null;
            setStableStreak(0);
            await handleCaptureLiveFrame();
            if (!cancelled) scheduleNext(LIVE_PROBE_INTERVAL_MS);
            return;
          }
        } else {
          consecutiveReady = 0;
          lastReadyQuad = null;
          setStableStreak(0);
        }
      } catch {
        // Live preview probe is best-effort; never interrupt camera stream
      }

      const elapsed = performance.now() - tickStart;
      scheduleNext(Math.max(80, LIVE_PROBE_INTERVAL_MS - elapsed));
    };

    scheduleNext(200);

    return () => {
      cancelled = true;
      if (timerId !== null) clearTimeout(timerId);
    };
  }, [
    cameraActive,
    cvStatus,
    scanResult,
    liveBatchException,
    reviewingQueue,
    handleCaptureLiveFrame,
  ]);

  async function handleFilesSelected(event: React.ChangeEvent<HTMLInputElement>) {
    const fileList = event.target.files;
    const files = fileList ? Array.from(fileList) : [];
    // Reset input value so picking the same file(s) again triggers onChange
    event.target.value = '';
    if (files.length === 0) return;

    setScanError(null);
    setBatchSummary(null);

    // Single photo in Single Scan mode => classic direct review in ResultsView
    if (files.length === 1 && scanMode === 'single') {
      const file = files[0]!;
      setIsProcessing(true);
      isProcessingRef.current = true;
      try {
        const rgba = await decodeBlobToRgba(file);
        await processSingleRgbaImage(rgba, 'file');
      } catch (err: unknown) {
        setIsProcessing(false);
        isProcessingRef.current = false;
        setScanError(err instanceof Error ? err.message : 'שגיאה בקריאת התמונה.');
      }
      return;
    }

    // Multiple photos OR Batch Mode => sequential batch ingestion with strict per-image cleanup
    revokeQueuePreviewUrls(batchQueueRef.current);
    setBatchQueue([]);
    setReviewingQueue(false);
    setIsProcessing(true);
    isProcessingRef.current = true;

    const store = getGraderStore();
    const collectedQueue: BatchQueueItem[] = [];
    const localStats = createEmptyBatchStats();

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i]!;
        setBatchUploadProgress({
          current: i + 1,
          total: files.length,
          fileName: file.name,
          autoSaved: localStats.autoSavedCount,
          exceptions: collectedQueue.length,
        });

        // Yield briefly so mobile browser repaints progress indicator between images
        await new Promise((resolve) => setTimeout(resolve, 0));

        try {
          const rgba = await decodeBlobToRgba(file);
          const scan = await gradeAnswerSheetImage(rgba);
          const batchOutcome = await processScanForBatch(scan, store, {
            sourceLabel: file.name,
            expectedSessionSignature: localStats.lastSessionSignature,
          });

          if (batchOutcome.outcome === 'auto_saved') {
            localStats.autoSavedCount += 1;
            localStats.lastSessionSignature =
              localStats.lastSessionSignature ?? batchOutcome.sessionSignature;
            onSessionUpdated?.(batchOutcome.sessionSignature);
          } else {
            localStats.lastSessionSignature =
              localStats.lastSessionSignature ?? batchOutcome.item.sessionSignature;
            collectedQueue.push(batchOutcome.item);
          }
        } catch (err: unknown) {
          const previewUrl = URL.createObjectURL(file);
          collectedQueue.push(createBatchReadErrorItem(err, file.name, previewUrl));
        }
      }

      if (localStats.lastSessionSignature) {
        void refreshActiveSessionSummary(localStats.lastSessionSignature);
      }

      if (collectedQueue.length > 0) {
        setBatchStats(localStats);
        setBatchQueue(collectedQueue);
        setReviewingQueue(true);
        window.scrollTo({ top: 0 });
      } else {
        setBatchStats(createEmptyBatchStats());
        setBatchSummary(localStats);
      }
    } finally {
      setBatchUploadProgress(null);
      setIsProcessing(false);
      isProcessingRef.current = false;
    }
  }

  function handleSingleSavedAndScanNext(sessionSignature: string, record: StoredScanRecord) {
    setScanResult(null);
    setScanError(null);
    setLastSavedNotice(`נשמר: ${record.studentName} (ציון ${record.scorePercent})`);
    onSessionUpdated?.(sessionSignature);
    void refreshActiveSessionSummary(sessionSignature);

    // Seamless continuous scanning: reopen fullscreen live camera automatically
    if (lastCaptureSourceRef.current === 'live') {
      void startCamera();
    }
  }

  function handleSingleSavedAndViewResults(sessionSignature: string, record: StoredScanRecord) {
    setScanResult(null);
    setScanError(null);
    setLastSavedNotice(`נשמר: ${record.studentName} (ציון ${record.scorePercent})`);
    onSessionUpdated?.(sessionSignature);
    void refreshActiveSessionSummary(sessionSignature);
    onOpenClassResults?.(sessionSignature);
  }

  function handleLiveBatchExceptionSaved(sessionSignature: string, record: StoredScanRecord) {
    // Free warpedImageData immediately and resume live batch camera for the next physical sheet
    setLiveBatchException(null);
    setScanError(null);
    setLastSavedNotice(`נשמר: ${record.studentName} (ציון ${record.scorePercent})`);
    setBatchStats((prev) => ({
      ...prev,
      resolvedExceptionsCount: prev.resolvedExceptionsCount + 1,
      lastSessionSignature: prev.lastSessionSignature ?? sessionSignature,
    }));
    onSessionUpdated?.(sessionSignature);
    void refreshActiveSessionSummary(sessionSignature);
    void startCamera({ preserveLiveBatchStats: true });
  }

  function handleLiveBatchExceptionSavedAndViewResults(
    sessionSignature: string,
    record: StoredScanRecord
  ) {
    setLiveBatchException(null);
    setScanError(null);
    setBatchStats(createEmptyBatchStats());
    setLastSavedNotice(`נשמר: ${record.studentName} (ציון ${record.scorePercent})`);
    onSessionUpdated?.(sessionSignature);
    void refreshActiveSessionSummary(sessionSignature);
    onOpenClassResults?.(sessionSignature);
  }

  function handleLiveBatchExceptionSkipped() {
    setLiveBatchException(null);
    setScanError(null);
    setBatchStats((prev) => ({
      ...prev,
      skippedCount: prev.skippedCount + 1,
    }));
    void startCamera({ preserveLiveBatchStats: true });
  }

  function handleFinishFromLiveBatchException() {
    const finalStats: BatchSessionStats = {
      ...batchStatsRef.current,
      skippedCount: batchStatsRef.current.skippedCount + 1,
    };
    setLiveBatchException(null);
    setScanError(null);
    setBatchStats(createEmptyBatchStats());
    setBatchSummary(finalStats);
  }

  function advanceQueue(
    updater: (prev: BatchSessionStats) => BatchSessionStats,
    consumedItem?: BatchQueueItem
  ) {
    if (consumedItem?.kind === 'read_error' && consumedItem.previewUrl) {
      URL.revokeObjectURL(consumedItem.previewUrl);
    }

    const nextStats = updater(batchStatsRef.current);
    const remaining = batchQueueRef.current.slice(1);

    setBatchQueue(remaining);
    if (remaining.length === 0) {
      setReviewingQueue(false);
      setBatchStats(createEmptyBatchStats());
      setBatchSummary(nextStats);
      window.scrollTo({ top: 0 });
    } else {
      setBatchStats(nextStats);
      window.scrollTo({ top: 0 });
    }
  }

  function handleQueueItemSaved(sessionSignature: string, record: StoredScanRecord) {
    onSessionUpdated?.(sessionSignature);
    void refreshActiveSessionSummary(sessionSignature);
    setLastSavedNotice(`נשמר: ${record.studentName} (ציון ${record.scorePercent})`);
    advanceQueue(
      (prev) => ({
        ...prev,
        resolvedExceptionsCount: prev.resolvedExceptionsCount + 1,
        lastSessionSignature: prev.lastSessionSignature ?? sessionSignature,
      }),
      batchQueueRef.current[0]
    );
  }

  function handleQueueItemSkipped() {
    const current = batchQueueRef.current[0];
    advanceQueue(
      (prev) => ({
        ...prev,
        skippedCount: prev.skippedCount + 1,
      }),
      current
    );
  }

  function handleQueueReadErrorAcknowledged() {
    const current = batchQueueRef.current[0];
    advanceQueue(
      (prev) => ({
        ...prev,
        failedCount: prev.failedCount + 1,
      }),
      current
    );
  }

  function handleExitQueueEarly() {
    const remaining = batchQueueRef.current;
    let extraFailed = 0;
    let extraSkipped = 0;
    for (const item of remaining) {
      if (item.kind === 'read_error') {
        extraFailed += 1;
      } else {
        extraSkipped += 1;
      }
    }
    revokeQueuePreviewUrls(remaining);
    const finalStats: BatchSessionStats = {
      ...batchStatsRef.current,
      failedCount: batchStatsRef.current.failedCount + extraFailed,
      skippedCount: batchStatsRef.current.skippedCount + extraSkipped,
    };
    setBatchQueue([]);
    setReviewingQueue(false);
    setBatchStats(createEmptyBatchStats());
    setBatchSummary(finalStats);
  }

  const liveStatusBadge = (() => {
    if (isProcessing) {
      return {
        text: 'מעבד ובודק תשובות...',
        cls: 'bg-blue-600/90 text-white border-blue-400/40',
        dotCls: 'animate-ping bg-white',
      };
    }
    if (liveDebounceHold && scanMode === 'batch') {
      return {
        text: 'הדף כבר נסרק — החלף לדף הבא',
        cls: 'bg-emerald-700/95 text-white border-emerald-300/50',
        dotCls: 'bg-emerald-200',
      };
    }
    if (liveState === 'ready') {
      return {
        text:
          autoCapture && stableStreak > 0
            ? 'הטופס מזוהה ומוכן! מצלם...'
            : 'הטופס מזוהה ומוכן!',
        cls: 'bg-emerald-600/95 text-white border-emerald-300/50',
        dotCls: 'bg-white',
      };
    }
    if (liveState === 'quality_warning' && liveNudge) {
      return {
        text: liveNudge,
        cls: 'bg-amber-500/95 text-slate-950 border-amber-300/60',
        dotCls: 'animate-pulse bg-slate-950',
      };
    }
    if (liveState === 'fiducials_only') {
      return {
        text: '4 פינות זוהו — בודק QR...',
        cls: 'bg-amber-500/95 text-slate-950 border-amber-300/60',
        dotCls: 'animate-pulse bg-slate-950',
      };
    }
    return {
      text: 'מחפש 4 פינות...',
      cls: 'bg-black/65 text-white border-white/20',
      dotCls: 'animate-pulse bg-slate-300',
    };
  })();

  // 1. Exceptions-Only Review Queue (steps through only flagged / failed sheets one by one)
  if (reviewingQueue && batchQueue.length > 0) {
    const activeItem = batchQueue[0]!;
    const completedExceptions =
      batchStats.resolvedExceptionsCount + batchStats.failedCount + batchStats.skippedCount;
    const totalExceptionsInBatch = completedExceptions + batchQueue.length;
    const currentNumber = completedExceptions + 1;

    return (
      <div className="space-y-4">
        {/* Compact Exceptions Queue Progress Banner */}
        <div className="mx-auto max-w-6xl px-4 pt-5 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-amber-300 bg-amber-50 px-4 py-3.5 shadow-2xs">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-lg bg-amber-500 px-2.5 py-0.5 text-xs font-extrabold text-white">
                  חריג {currentNumber} מתוך {totalExceptionsInBatch}
                </span>
                {batchStats.autoSavedCount > 0 && (
                  <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">
                    נשמרו אוטומטית: {batchStats.autoSavedCount}
                  </span>
                )}
                {activeItem.sourceLabel && (
                  <span className="text-xs font-semibold text-amber-950/80">
                    מקור: {activeItem.sourceLabel}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {activeItem.reasonLabelsHe.map((label, idx) => (
                  <span
                    key={`${activeItem.id}-r-${idx}`}
                    className="rounded-full border border-amber-300 bg-white px-2.5 py-0.5 text-xs font-bold text-amber-950"
                  >
                    {label}
                  </span>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={handleExitQueueEarly}
              className="rounded-xl border border-amber-300 bg-white px-3.5 py-2 text-xs font-bold text-amber-950 transition hover:bg-amber-100"
            >
              סיים בדיקה
            </button>
          </div>
        </div>

        {activeItem.kind === 'scan_exception' ? (
          <ResultsView
            key={activeItem.id}
            scan={activeItem.scan}
            existingSessionScanCount={activeItem.existingSessionScanCount}
            existingSessionAdjustments={activeItem.existingSessionAdjustments}
            onSavedAndScanNext={handleQueueItemSaved}
            onDiscardAndScanAnother={handleQueueItemSkipped}
            saveNextLabel={batchQueue.length > 1 ? 'שמור ועבור לחריג הבא' : 'שמור וסיים בדיקה'}
            discardLabel="דלג על דף זה"
            showBlankRowCrops
          />
        ) : (
          <div className="mx-auto max-w-3xl px-4 pb-8 sm:px-6">
            <section className="space-y-4 rounded-2xl border border-red-200 bg-white p-6 shadow-sm">
              <div className="space-y-1.5">
                <h3 className="text-lg font-extrabold text-red-900">
                  לא ניתן היה לקרוא את הדף באופן אוטומטי
                </h3>
                <p className="text-sm font-semibold text-red-800">{activeItem.errorMessage}</p>
                <p className="text-xs text-slate-500">
                  מקור: <strong>{activeItem.sourceLabel}</strong> — ניתן לצלם דף זה מחדש לאחר סיום
                  בדיקת החריגים.
                </p>
              </div>

              {activeItem.previewUrl && (
                <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
                  <img
                    src={activeItem.previewUrl}
                    alt={`תמונה שנכשלה: ${activeItem.sourceLabel}`}
                    className="mx-auto max-h-80 w-auto object-contain"
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={handleQueueReadErrorAcknowledged}
                  className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-extrabold text-white shadow-xs transition hover:bg-slate-800"
                >
                  {batchQueue.length > 1 ? 'המשך לחריג הבא' : 'סיים בדיקת חריגים'}
                </button>
              </div>
            </section>
          </div>
        )}
      </div>
    );
  }

  // 2. Live Batch Fix-As-You-Go Exception Review (pauses live camera for this single sheet, then returns straight to camera)
  if (liveBatchException) {
    const liveTotalSaved = batchStats.autoSavedCount + batchStats.resolvedExceptionsCount;
    return (
      <div className="space-y-4">
        <div className="mx-auto max-w-6xl px-4 pt-5 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-amber-300 bg-amber-50 px-4 py-3.5 shadow-2xs">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-lg bg-amber-500 px-2.5 py-0.5 text-xs font-extrabold text-white">
                  חריג במצב אצווה — תיקון מיידי
                </span>
                {liveTotalSaved > 0 && (
                  <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">
                    נשמרו בסבב: {liveTotalSaved}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {liveBatchException.reasonLabelsHe.map((label, idx) => (
                  <span
                    key={`${liveBatchException.id}-r-${idx}`}
                    className="rounded-full border border-amber-300 bg-white px-2.5 py-0.5 text-xs font-bold text-amber-950"
                  >
                    {label}
                  </span>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={handleFinishFromLiveBatchException}
              className="rounded-xl border border-amber-300 bg-white px-3.5 py-2 text-xs font-bold text-amber-950 transition hover:bg-amber-100"
            >
              סיים אצווה
            </button>
          </div>
        </div>

        <ResultsView
          key={liveBatchException.id}
          scan={liveBatchException.scan}
          existingSessionScanCount={liveBatchException.existingSessionScanCount}
          existingSessionAdjustments={liveBatchException.existingSessionAdjustments}
          onSavedAndScanNext={handleLiveBatchExceptionSaved}
          onSavedAndViewResults={
            onOpenClassResults ? handleLiveBatchExceptionSavedAndViewResults : undefined
          }
          onDiscardAndScanAnother={handleLiveBatchExceptionSkipped}
          saveNextLabel="שמור וסרוק הבא"
          discardLabel="דלג והמשך לסרוק"
          showBlankRowCrops
        />
      </div>
    );
  }

  // 3. Single Scan Results View
  if (scanResult) {
    return (
      <ResultsView
        scan={scanResult}
        existingSessionScanCount={currentScanSessionCount}
        existingSessionAdjustments={currentSessionAdjustments}
        onSavedAndScanNext={handleSingleSavedAndScanNext}
        onSavedAndViewResults={onOpenClassResults ? handleSingleSavedAndViewResults : undefined}
        onDiscardAndScanAnother={() => {
          setScanResult(null);
          setCurrentSessionAdjustments(undefined);
          setScanError(null);
        }}
      />
    );
  }

  // 4. Fullscreen Live Camera Viewfinder (supports both Single and fix-as-you-go Batch Mode)
  if (cameraActive) {
    const liveTotalSaved = batchStats.autoSavedCount + batchStats.resolvedExceptionsCount;
    const hasLiveBatchActivity = scanMode === 'batch' && liveTotalSaved > 0;
    const manualCaptureEnabled = canManualCaptureNow({
      liveState,
      hasFourCorners,
      isProcessing,
      cvReady: cvStatus === 'ready',
    });
    const isYellowManualOverride =
      manualCaptureEnabled && (liveState === 'quality_warning' || liveState === 'fiducials_only');

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="מצלמה חיה לסריקת דף תשובות"
        className="no-print fixed inset-0 z-50 h-[100dvh] w-screen overflow-hidden bg-black select-none"
      >
        {/* Pixel-aligned fullscreen video + fiducial quadrilateral overlay */}
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          onLoadedMetadata={() => {
            const video = videoRef.current;
            const overlay = overlayCanvasRef.current;
            if (video && overlay) {
              drawLiveOverlay(
                overlay,
                video,
                lastOverlayRef.current.quad,
                lastOverlayRef.current.state
              );
            }
          }}
          className="block h-full w-full object-contain"
        />

        <canvas
          ref={overlayCanvasRef}
          className="pointer-events-none absolute inset-0 h-full w-full"
          aria-hidden="true"
        />

        {/* Subtle corner framing guides while searching for the 4 black fiducials */}
        {liveState === 'searching' && (
          <div
            className="pointer-events-none absolute inset-x-6 top-24 bottom-40 rounded-2xl border border-dashed border-white/30 sm:inset-x-12 sm:top-24 sm:bottom-44"
            aria-hidden="true"
          >
            <span className="absolute top-2 right-2 h-7 w-7 border-t-4 border-r-4 border-white/80" />
            <span className="absolute top-2 left-2 h-7 w-7 border-t-4 border-l-4 border-white/80" />
            <span className="absolute bottom-2 right-2 h-7 w-7 border-b-4 border-r-4 border-white/80" />
            <span className="absolute bottom-2 left-2 h-7 w-7 border-b-4 border-l-4 border-white/80" />
          </div>
        )}

        {/* Top Floating Bar: Close/Finish Batch, Live Status Pill, Live Counter */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 bg-gradient-to-b from-black/85 via-black/50 to-transparent pt-[max(0.75rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-8 pl-[max(1rem,env(safe-area-inset-left))]">
          <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {hasLiveBatchActivity ? (
                <button
                  type="button"
                  onClick={finishLiveBatchSession}
                  disabled={isProcessing}
                  className="pointer-events-auto inline-flex min-h-10 items-center gap-1.5 rounded-full border border-emerald-300/70 bg-emerald-600 px-3.5 py-2 text-xs font-extrabold text-white shadow-sm backdrop-blur-sm transition hover:bg-emerald-500 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm"
                >
                  <span>סיום ({liveTotalSaved} נשמרו)</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={stopCamera}
                  disabled={isProcessing}
                  className="pointer-events-auto inline-flex min-h-10 items-center gap-1.5 rounded-full border border-white/25 bg-black/55 px-3.5 py-2 text-xs font-extrabold text-white shadow-sm backdrop-blur-sm transition hover:bg-black/75 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm"
                >
                  <span aria-hidden="true">✕</span>
                  <span>סגור</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {scanMode === 'batch' ? (
                <span
                  aria-label={`נשמרו בסבב ${liveTotalSaved} דפים`}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-emerald-400/45 bg-emerald-950/80 px-3 py-1 text-xs font-extrabold text-emerald-100 backdrop-blur-sm"
                >
                  <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
                  <span>נשמרו: {liveTotalSaved}</span>
                </span>
              ) : (
                activeSessionSummary &&
                activeSessionSummary.scanCount > 0 && (
                  <span
                    aria-label={`נסרקו בסשן הפעיל ${activeSessionSummary.scanCount} דפים`}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-emerald-400/40 bg-emerald-950/75 px-3 py-1 text-xs font-extrabold text-emerald-100 backdrop-blur-sm"
                  >
                    <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
                    <span>נסרקו: {activeSessionSummary.scanCount}</span>
                  </span>
                )
              )}
            </div>
          </div>

          {/* Centered Live Status Pill + Transient Batch Auto-Save / Red Error Toast */}
          <div className="mx-auto mt-2.5 flex max-w-3xl flex-col items-center gap-2">
            <span
              role="status"
              aria-live="polite"
              className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-extrabold shadow-md backdrop-blur-sm transition-colors sm:text-sm ${liveStatusBadge.cls}`}
            >
              <span className={`h-2 w-2 rounded-full ${liveStatusBadge.dotCls}`} />
              <span>{liveStatusBadge.text}</span>
            </span>

            {liveBatchToast && (
              <div
                role={liveBatchToast.kind === 'error' ? 'alert' : 'status'}
                aria-live="polite"
                className={`rounded-full border px-4 py-1.5 text-xs font-extrabold shadow-lg backdrop-blur-sm ${
                  liveBatchToast.kind === 'saved'
                    ? 'border-emerald-300 bg-emerald-600/95 text-white'
                    : 'border-red-300 bg-red-600/95 text-white'
                }`}
              >
                {liveBatchToast.kind === 'saved' ? '✓ ' : '✕ '}
                {liveBatchToast.text}
              </div>
            )}
          </div>
        </div>

        {/* Bottom Floating Controls: Mode & Flexible Toggle, Error toast, Auto-capture, Manual Capture, Optional Torch */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/90 via-black/60 to-transparent pt-10 pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1.25rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))]">
          {scanError && (
            <div
              role="alert"
              className="pointer-events-auto mx-auto mb-3 flex max-w-md items-center justify-between gap-2 rounded-xl border border-red-400/50 bg-red-950/90 px-3.5 py-2.5 text-xs font-semibold text-red-100 shadow-lg backdrop-blur-sm"
            >
              <span>{scanError}</span>
              <button
                type="button"
                onClick={() => setScanError(null)}
                className="shrink-0 rounded-md px-1.5 py-0.5 text-red-200 hover:bg-white/10 hover:text-white"
                aria-label="סגור שגיאה"
              >
                ✕
              </button>
            </div>
          )}

          {/* Single vs. Batch Mode Segmented Switch + Compact Flexible Mode Toggle */}
          <div className="mb-3 flex flex-wrap items-center justify-center gap-2">
            <div
              role="radiogroup"
              aria-label="מצב סריקה במצלמה"
              className="pointer-events-auto inline-flex rounded-full border border-white/20 bg-black/65 p-1 backdrop-blur-sm"
            >
              <button
                type="button"
                role="radio"
                aria-checked={scanMode === 'single'}
                onClick={() => {
                  setScanMode('single');
                  setLiveDebounceHold(false);
                }}
                className={`rounded-full px-3.5 py-1 text-xs font-extrabold transition ${
                  scanMode === 'single'
                    ? 'bg-white text-slate-950 shadow-xs'
                    : 'text-white/80 hover:text-white'
                }`}
              >
                סריקה בודדת
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={scanMode === 'batch'}
                onClick={() => {
                  setScanMode('batch');
                  lastBatchCaptureRef.current = null;
                  sheetClearedSinceLastCaptureRef.current = true;
                }}
                className={`rounded-full px-3.5 py-1 text-xs font-extrabold transition ${
                  scanMode === 'batch'
                    ? 'bg-emerald-500 text-white shadow-xs'
                    : 'text-white/80 hover:text-white'
                }`}
              >
                מצב אצווה (רציף)
              </button>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={flexibleMode}
              onClick={toggleFlexibleMode}
              title="סבילות גבוהה יותר לזווית, מרחק ותאורה"
              className={`pointer-events-auto inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-extrabold backdrop-blur-sm transition active:scale-95 ${
                flexibleMode
                  ? 'border-amber-300/80 bg-amber-500/30 text-amber-100'
                  : 'border-white/20 bg-black/65 text-white/80 hover:bg-black/80 hover:text-white'
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full transition-colors ${
                  flexibleMode ? 'bg-amber-300' : 'bg-white/40'
                }`}
              />
              <span>סריקה גמישה</span>
            </button>
          </div>

          <div className="mx-auto grid max-w-md grid-cols-3 items-center gap-3">
            {/* Compact Auto-Capture Toggle */}
            <div className="justify-self-start">
              <button
                type="button"
                role="switch"
                aria-checked={autoCapture}
                onClick={() => setAutoCapture((prev) => !prev)}
                className={`pointer-events-auto flex flex-col items-center justify-center gap-1.5 rounded-2xl border px-3 py-2 text-center shadow-sm backdrop-blur-sm transition active:scale-95 ${
                  autoCapture
                    ? 'border-emerald-400/60 bg-emerald-600/30 text-white'
                    : 'border-white/20 bg-black/55 text-white/80 hover:bg-black/70'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`flex h-5 w-9 items-center rounded-full p-0.5 transition-colors ${
                    autoCapture ? 'justify-end bg-emerald-500' : 'justify-start bg-white/30'
                  }`}
                >
                  <span className="h-4 w-4 rounded-full bg-white shadow-xs" />
                </span>
                <span className="text-[11px] leading-tight font-extrabold">צילום אוטומטי</span>
              </button>
            </div>

            {/* Manual "Capture Now" Shutter Button (enabled whenever all 4 corners are detected — yellow or green) */}
            <div className="justify-self-center">
              <button
                type="button"
                onClick={() => void handleCaptureLiveFrame({ manualOverride: true })}
                disabled={!manualCaptureEnabled}
                aria-label={
                  isProcessing
                    ? 'בודק דף תשובות'
                    : manualCaptureEnabled
                      ? 'צלם עכשיו'
                      : 'צלם עכשיו — ממתין לזיהוי 4 פינות'
                }
                className="pointer-events-auto group flex flex-col items-center justify-center gap-1.5 focus:outline-none disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span
                  className={`flex h-[72px] w-[72px] items-center justify-center rounded-full border-4 p-1 shadow-xl transition-all active:scale-95 ${
                    liveState === 'ready' && !liveDebounceHold
                      ? 'border-emerald-400 bg-emerald-500/20'
                      : isYellowManualOverride
                        ? 'border-amber-400 bg-amber-500/25'
                        : 'border-white/75 bg-white/10'
                  }`}
                >
                  <span
                    className={`flex h-full w-full items-center justify-center rounded-full transition-colors ${
                      isProcessing
                        ? 'bg-blue-500'
                        : liveState === 'ready' && !liveDebounceHold
                          ? 'bg-emerald-500 group-hover:bg-emerald-400'
                          : isYellowManualOverride
                            ? 'bg-amber-400 group-hover:bg-amber-300'
                            : 'bg-white/85 group-hover:bg-white'
                    }`}
                  >
                    {isProcessing && (
                      <span className="h-6 w-6 animate-spin rounded-full border-[3px] border-white border-t-transparent" />
                    )}
                  </span>
                </span>
                <span
                  className={`text-xs font-extrabold tracking-tight drop-shadow ${
                    isYellowManualOverride ? 'text-amber-200' : 'text-white'
                  }`}
                >
                  {isProcessing ? 'בודק...' : 'צלם עכשיו'}
                </span>
              </button>
            </div>

            {/* Optional Torch / Flash Toggle when supported by camera track */}
            <div className="justify-self-end">
              {torchSupported ? (
                <button
                  type="button"
                  onClick={() => void toggleTorch()}
                  aria-pressed={torchEnabled}
                  aria-label={torchEnabled ? 'כבה פנס' : 'הדלק פנס'}
                  className={`pointer-events-auto flex min-w-[74px] flex-col items-center justify-center gap-1 rounded-2xl border px-3 py-2 text-center shadow-sm backdrop-blur-sm transition active:scale-95 ${
                    torchEnabled
                      ? 'border-amber-300 bg-amber-400 text-slate-950'
                      : 'border-white/20 bg-black/55 text-white hover:bg-black/70'
                  }`}
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    className="h-5 w-5"
                    aria-hidden="true"
                  >
                    <path d="M13 2 4.5 13.5h6L9.5 22l9-11.5h-6L13 2Z" />
                  </svg>
                  <span className="text-[11px] leading-tight font-extrabold">
                    {torchEnabled ? 'פנס פועל' : 'פנס'}
                  </span>
                </button>
              ) : (
                <div aria-hidden="true" />
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 4. Cleaner Scanner Entry View
  const summarySessionSig =
    batchSummary?.lastSessionSignature ?? activeSessionSummary?.signature ?? null;

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 py-6 sm:px-6">
      {/* Persistent Active Quiz Status Banner */}
      {activeSessionSummary && activeSessionSummary.scanCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-xs sm:text-sm">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2 font-bold text-emerald-950">
              <span>מבחן פעיל: {activeSessionSummary.title}</span>
              {activeSessionSummary.version && (
                <span className="rounded-md bg-emerald-800 px-2 py-0.5 text-[11px] font-bold text-white">
                  {activeSessionSummary.version}
                </span>
              )}
            </div>
            <div className="text-xs text-emerald-800">
              נסרקו <strong>{activeSessionSummary.scanCount}</strong> דפים
              {activeSessionSummary.averageScore !== null
                ? ` • ממוצע נוכחי: ${activeSessionSummary.averageScore}`
                : ''}
            </div>
          </div>

          {onOpenClassResults && (
            <button
              type="button"
              onClick={() => onOpenClassResults(activeSessionSummary.signature)}
              className="rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-extrabold text-white shadow-2xs transition hover:bg-emerald-800"
            >
              לציונים וייצוא
            </button>
          )}
        </div>
      )}

      {/* Batch Completion Summary Card */}
      {batchSummary && (
        <section
          role="status"
          aria-label="סיכום סריקת אצווה"
          className="space-y-3 rounded-2xl border-2 border-emerald-300 bg-white p-5 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-extrabold text-emerald-950">סריקת האצווה הושלמה</h3>
            <button
              type="button"
              onClick={() => setBatchSummary(null)}
              className="rounded-lg px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              aria-label="סגור סיכום"
            >
              ✕
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs font-extrabold sm:text-sm">
            <span className="rounded-full bg-emerald-100 px-3 py-1 text-emerald-900">
              נשמרו אוטומטית: {batchSummary.autoSavedCount}
            </span>
            <span className="rounded-full bg-blue-100 px-3 py-1 text-blue-900">
              חריגים שטופלו: {batchSummary.resolvedExceptionsCount}
            </span>
            <span className="rounded-full bg-red-100 px-3 py-1 text-red-900">
              נכשלו: {batchSummary.failedCount}
            </span>
            {batchSummary.skippedCount > 0 && (
              <span className="rounded-full bg-slate-100 px-3 py-1 text-slate-700">
                דולגו: {batchSummary.skippedCount}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            {onOpenClassResults && summarySessionSig && (
              <button
                type="button"
                onClick={() => {
                  setBatchSummary(null);
                  onOpenClassResults(summarySessionSig);
                }}
                className="rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-extrabold text-white shadow-2xs transition hover:bg-emerald-700 sm:text-sm"
              >
                צפה בציונים וייצוא
              </button>
            )}
            <button
              type="button"
              onClick={() => setBatchSummary(null)}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              סריקה חדשה
            </button>
          </div>
        </section>
      )}

      {/* Pending Exceptions Banner (if user exited camera without reviewing yet) */}
      {!reviewingQueue && batchQueue.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-amber-300 bg-amber-50 px-4 py-3 text-xs sm:text-sm">
          <div className="font-bold text-amber-950">
            ממתינים לבדיקה: <strong>{batchQueue.length}</strong> חריגים מהסריקה האחרונה
          </div>
          <button
            type="button"
            onClick={() => setReviewingQueue(true)}
            className="rounded-xl bg-amber-500 px-4 py-2 text-xs font-extrabold text-white shadow-2xs transition hover:bg-amber-600"
          >
            פתח בדיקת חריגים ({batchQueue.length})
          </button>
        </div>
      )}

      {/* Confirmation Toast after single save */}
      {lastSavedNotice && !batchSummary && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-white px-4 py-2.5 text-xs font-bold text-emerald-800 shadow-2xs"
        >
          <span>✓ {lastSavedNotice}</span>
          <button
            type="button"
            onClick={() => setLastSavedNotice(null)}
            className="text-slate-400 hover:text-slate-700"
            aria-label="סגור הודעה"
          >
            ✕
          </button>
        </div>
      )}

      <section className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-extrabold text-slate-900">סריקת דפי תשובות</h2>
            <p className="mt-0.5 text-sm text-slate-500">
              עיבוד מקומי בדפדפן — התמונות לעולם לא נשלחות לשרת.
            </p>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${
              cvStatus === 'ready'
                ? 'bg-emerald-50 text-emerald-800'
                : cvStatus === 'error'
                  ? 'bg-red-50 text-red-700'
                  : 'bg-blue-50 text-blue-700'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                cvStatus === 'ready'
                  ? 'bg-emerald-500'
                  : cvStatus === 'error'
                    ? 'bg-red-500'
                    : 'animate-pulse bg-blue-500'
              }`}
            />
            {cvStatus === 'ready'
              ? 'הסורק מוכן'
              : cvStatus === 'error'
                ? 'שגיאה בטעינת הסורק'
                : 'טוען סורק...'}
          </span>
        </div>

        {cvError && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800">
            {cvError}
          </div>
        )}

        {/* Prominent Single vs. Batch Mode Selector */}
        <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <div
            role="radiogroup"
            aria-label="מצב סריקה"
            className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-200/70 p-1"
          >
            <button
              type="button"
              role="radio"
              aria-checked={scanMode === 'single'}
              onClick={() => setScanMode('single')}
              className={`rounded-lg px-3 py-2 text-xs font-extrabold transition sm:text-sm ${
                scanMode === 'single'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              סריקה בודדת
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={scanMode === 'batch'}
              onClick={() => setScanMode('batch')}
              className={`rounded-lg px-3 py-2 text-xs font-extrabold transition sm:text-sm ${
                scanMode === 'batch'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              מצב אצווה / סריקה רציפה
            </button>
          </div>

          <p className="px-1 text-xs text-slate-600">
            {scanMode === 'single'
              ? 'כל דף נפתח מיד לצפייה, תיקון ושמירה לפני המעבר לדף הבא.'
              : 'דפים תקינים נשמרים אוטומטית ברצף; בחריג (סימון כפול, טור לא ברור או כפילות) הסריקה עוצרת לתיקון מיידי וחוזרת למצלמה.'}
          </p>
        </div>

        {/* Compact Optional Flexible Mode Toggle */}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-extrabold text-slate-800 sm:text-sm">
              <span>סריקה גמישה</span>
              {flexibleMode && (
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-900">
                  פעיל
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-slate-500">
              מקל על זווית, מרחק ותאורה בסריקה חיה — אימות היישור והדיוק נשמרים במלואם.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={flexibleMode}
            aria-label="סריקה גמישה"
            onClick={toggleFlexibleMode}
            className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400 focus:ring-offset-1 ${
              flexibleMode ? 'justify-end bg-amber-500' : 'justify-start bg-slate-300'
            }`}
          >
            <span className="h-5 w-5 rounded-full bg-white shadow-xs" />
          </button>
        </div>

        {/* Single Primary Action: Live Scan */}
        <div className="space-y-3">
          <button
            type="button"
            onClick={() => void startCamera()}
            disabled={isProcessing || isStartingCamera || cvStatus === 'error'}
            className={`flex w-full flex-col items-center justify-center gap-2 rounded-2xl px-5 py-7 text-white shadow-sm transition disabled:cursor-not-allowed disabled:bg-slate-300 ${
              scanMode === 'batch'
                ? 'bg-emerald-600 hover:bg-emerald-700'
                : 'bg-blue-700 hover:bg-blue-800'
            }`}
          >
            <span className="text-3xl" aria-hidden="true">
              📷
            </span>
            <span className="text-lg font-extrabold">
              {isStartingCamera
                ? 'פותח מצלמה...'
                : scanMode === 'batch'
                  ? 'סריקה חיה — מצב אצווה'
                  : 'סריקה חיה'}
            </span>
            <span className="text-xs text-white/90">
              {scanMode === 'batch'
                ? 'שמירה אוטומטית לדפים תקינים • סרוק את כל הערימה ברצף'
                : 'זיהוי אוטומטי של הדף וצילום מהיר'}
            </span>
          </button>

          {/* Discreet Secondary Action: Upload Single or Multiple Photos from Device */}
          <div className="flex justify-center pt-1">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isProcessing || isStartingCamera || cvStatus === 'error'}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-slate-600 underline decoration-slate-300 underline-offset-4 transition hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm"
            >
              <span>העלאת תמונות מהמכשיר</span>
              <span className="text-[11px] font-medium text-slate-400 no-underline">
                (תמונה אחת או אצווה)
              </span>
            </button>
          </div>

          <input
            ref={fileInputRef}
            id="scanner-file-input"
            type="file"
            accept="image/*"
            multiple
            onChange={(e) => void handleFilesSelected(e)}
            className="hidden"
          />
        </div>

        {/* Multi-Image Batch Upload Progress Indicator */}
        {batchUploadProgress && (
          <div
            role="status"
            aria-live="polite"
            className="space-y-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3.5 text-sm text-blue-950"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
              <div className="flex items-center gap-2.5">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-blue-700 border-t-transparent" />
                <span>
                  מעבד {batchUploadProgress.current} מתוך {batchUploadProgress.total}...
                </span>
              </div>
              <span className="text-xs font-semibold text-blue-800">
                נשמרו: {batchUploadProgress.autoSaved} • חריגים: {batchUploadProgress.exceptions}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-blue-200/70">
              <div
                className="h-full rounded-full bg-blue-700 transition-all duration-200"
                style={{
                  width: `${Math.round((batchUploadProgress.current / batchUploadProgress.total) * 100)}%`,
                }}
              />
            </div>
            <div className="truncate text-xs text-blue-800/80">{batchUploadProgress.fileName}</div>
          </div>
        )}

        {/* Single-Image Processing Spinner */}
        {isProcessing && !batchUploadProgress && (
          <div className="flex items-center justify-center gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3.5 text-sm font-bold text-blue-900">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-blue-700 border-t-transparent" />
            <span>סורק ובודק תשובות...</span>
          </div>
        )}

        {/* Errors */}
        {cameraError && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-900">
            {cameraError}
          </div>
        )}

        {scanError && (
          <div
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-4 py-3.5 text-sm font-semibold text-red-800"
          >
            {scanError}
          </div>
        )}

        {/* Practical scanning tips in Hebrew */}
        <div className="rounded-xl bg-slate-50 p-4 text-xs text-slate-600">
          <div className="mb-1.5 font-bold text-slate-800">טיפים לסריקה מדויקת:</div>
          <ul className="list-disc space-y-1 pr-4">
            <li>הנח את הדף על שולחן ישר כך שכל 4 הריבועים השחורים בפינות גלויים במלואם.</li>
            <li>במצב אצווה במצלמה, החלף דף לאחר שמופיעה הודעת &ldquo;נשמר&rdquo; — חריגים נעצרים לתיקון מיידי.</li>
            <li>בהעלאת מספר תמונות מהמכשיר, דפים תקינים נשמרים אוטומטית ורק חריגים ממתינים לבדיקה מרוכזת בסוף.</li>
          </ul>
        </div>
      </section>
    </div>
  );
}
