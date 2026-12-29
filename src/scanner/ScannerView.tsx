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
import { ResultsView } from './ResultsView';

export interface ScannerViewProps {
  activeSessionSignature?: string | null;
  onSessionUpdated?: (sessionSignature: string) => void;
  onOpenClassResults?: (sessionSignature: string) => void;
}

type CaptureSource = 'live' | 'native' | 'file';

interface ExtendedTrackCapabilities extends MediaTrackCapabilities {
  torch?: boolean;
  focusMode?: string[];
}

interface ExtendedConstraintSet extends MediaTrackConstraintSet {
  torch?: boolean;
  focusMode?: string;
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

  // Live viewfinder detection & auto-capture state
  const [autoCapture, setAutoCapture] = useState(true);
  const [liveState, setLiveState] = useState<LiveDetectionState>('searching');
  const [liveNudge, setLiveNudge] = useState<string | null>(null);
  const [stableStreak, setStableStreak] = useState(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraStartTokenRef = useRef(0);
  const lastOverlayRef = useRef<{ quad: FiducialQuad | null; state: LiveDetectionState }>({
    quad: null,
    state: 'searching',
  });
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraCaptureInputRef = useRef<HTMLInputElement | null>(null);
  const lastCaptureSourceRef = useRef<CaptureSource>('file');

  const autoCaptureRef = useRef(autoCapture);
  autoCaptureRef.current = autoCapture;
  const isProcessingRef = useRef(isProcessing);
  isProcessingRef.current = isProcessing;

  const refreshActiveSessionSummary = useCallback(async (preferredSignature?: string | null) => {
    try {
      const sessions = await getGraderStore().listSessions();
      if (sessions.length === 0) {
        setActiveSessionSummary(null);
        return;
      }
      const target =
        (preferredSignature
          ? sessions.find((s) => s.signature === preferredSignature)
          : null) ?? sessions[0]!;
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
          setCvError(err instanceof Error ? err.message : 'שגיאה בטעינת OpenCV.js');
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
    setLiveNudge(null);
    setStableStreak(0);
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const startCamera = useCallback(async () => {
    setCameraError(null);
    setScanError(null);
    setLiveState('searching');
    setLiveNudge(null);
    setStableStreak(0);
    setTorchSupported(false);
    setTorchEnabled(false);
    lastOverlayRef.current = { quad: null, state: 'searching' };

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        'הדפדפן אינו תומך בגישה ישירה למצלמה חיה — ניתן להשתמש בכפתור "מצלמת הטלפון (חדות גבוהה)".'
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
        'לא ניתן לפתוח את המצלמה (יש לאשר הרשאת מצלמה בחיבור HTTPS, או להשתמש בהעלאת תמונה).'
      );
      stopCamera();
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
    if (!cameraActive || scanResult) return;
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;

    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    video.play().catch(() => {
      // Autoplay fallback handled by playsInline + muted
    });
  }, [cameraActive, scanResult]);

  // Lock background page scroll and allow Escape key to close while fullscreen camera is open
  useEffect(() => {
    if (!cameraActive || scanResult) return;

    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isProcessingRef.current) {
        stopCamera();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [cameraActive, scanResult, stopCamera]);

  // Keep fiducial overlay aligned pixel-for-pixel across mobile orientation & viewport resizes
  useEffect(() => {
    if (!cameraActive || scanResult) return;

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
  }, [cameraActive, scanResult]);

  const processRgbaImage = useCallback(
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

  const handleCaptureLiveFrame = useCallback(async () => {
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

      await processRgbaImage(capturedImage, 'live');
    } finally {
      setIsProcessing(false);
      isProcessingRef.current = false;
    }
  }, [processRgbaImage]);

  // Throttled ~3.5 FPS live fiducial + QR feedback loop while rear camera is active
  useEffect(() => {
    if (!cameraActive || cvStatus !== 'ready') return;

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

        // Lazily capture sharper frame ONLY when all 4 fiducials are detected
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
          getQrFrame
        );

        if (cancelled) return;

        lastOverlayRef.current = { quad: probe.fiducialsNorm, state: probe.state };
        drawLiveOverlay(overlay, video, probe.fiducialsNorm, probe.state);
        setLiveState(probe.state);
        setLiveNudge(probe.nudgeHe);

        if (probe.state === 'ready' && probe.fiducialsNorm) {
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
  }, [cameraActive, cvStatus, handleCaptureLiveFrame]);

  async function handleFileSelected(
    event: React.ChangeEvent<HTMLInputElement>,
    source: 'native' | 'file'
  ) {
    const file = event.target.files?.[0];
    // Reset input value so picking the same file again triggers onChange
    event.target.value = '';
    if (!file) return;

    setIsProcessing(true);
    isProcessingRef.current = true;
    setScanError(null);
    try {
      const rgba = await decodeBlobToRgba(file);
      await processRgbaImage(rgba, source);
    } catch (err: unknown) {
      setIsProcessing(false);
      isProcessingRef.current = false;
      setScanError(err instanceof Error ? err.message : 'שגיאה בקריאת התמונה.');
    }
  }

  function handleSavedAndScanNext(sessionSignature: string, record: StoredScanRecord) {
    setScanResult(null);
    setScanError(null);
    setLastSavedNotice(`נשמר: ${record.studentName} (ציון ${record.scorePercent})`);
    onSessionUpdated?.(sessionSignature);
    void refreshActiveSessionSummary(sessionSignature);

    // Seamless continuous batch scanning: reopen fullscreen live camera automatically
    if (lastCaptureSourceRef.current === 'live') {
      void startCamera();
    }
  }

  function handleSavedAndViewResults(sessionSignature: string, record: StoredScanRecord) {
    setScanResult(null);
    setScanError(null);
    setLastSavedNotice(`נשמר: ${record.studentName} (ציון ${record.scorePercent})`);
    onSessionUpdated?.(sessionSignature);
    void refreshActiveSessionSummary(sessionSignature);
    onOpenClassResults?.(sessionSignature);
  }

  const liveStatusBadge = (() => {
    if (isProcessing) {
      return {
        text: 'מעבד ובודק תשובות...',
        cls: 'bg-blue-600/90 text-white border-blue-400/40',
        dotCls: 'animate-ping bg-white',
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

  if (scanResult) {
    return (
      <ResultsView
        scan={scanResult}
        existingSessionScanCount={currentScanSessionCount}
        existingSessionAdjustments={currentSessionAdjustments}
        onSavedAndScanNext={handleSavedAndScanNext}
        onSavedAndViewResults={onOpenClassResults ? handleSavedAndViewResults : undefined}
        onDiscardAndScanAnother={() => {
          setScanResult(null);
          setCurrentSessionAdjustments(undefined);
          setScanError(null);
        }}
      />
    );
  }

  if (cameraActive) {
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
            className="pointer-events-none absolute inset-x-6 top-24 bottom-36 rounded-2xl border border-dashed border-white/30 sm:inset-x-12 sm:top-24 sm:bottom-40"
            aria-hidden="true"
          >
            <span className="absolute top-2 right-2 h-7 w-7 border-t-4 border-r-4 border-white/80" />
            <span className="absolute top-2 left-2 h-7 w-7 border-t-4 border-l-4 border-white/80" />
            <span className="absolute bottom-2 right-2 h-7 w-7 border-b-4 border-r-4 border-white/80" />
            <span className="absolute bottom-2 left-2 h-7 w-7 border-b-4 border-l-4 border-white/80" />
          </div>
        )}

        {/* Top Floating Bar: Close button, Live Status Pill, Active Session Counter */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 bg-gradient-to-b from-black/80 via-black/45 to-transparent pt-[max(0.75rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-8 pl-[max(1rem,env(safe-area-inset-left))]">
          <div className="mx-auto grid max-w-3xl grid-cols-2 items-center gap-2 sm:grid-cols-[1fr_auto_1fr]">
            <div className="justify-self-start">
              <button
                type="button"
                onClick={stopCamera}
                disabled={isProcessing}
                className="pointer-events-auto inline-flex min-h-10 items-center gap-1.5 rounded-full border border-white/25 bg-black/55 px-3.5 py-2 text-xs font-extrabold text-white shadow-sm backdrop-blur-sm transition hover:bg-black/75 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm"
              >
                <span aria-hidden="true">✕</span>
                <span>סגור</span>
              </button>
            </div>

            <div className="col-span-2 order-3 flex justify-center sm:col-span-1 sm:order-2">
              <span
                role="status"
                aria-live="polite"
                className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-extrabold shadow-md backdrop-blur-sm transition-colors sm:text-sm ${liveStatusBadge.cls}`}
              >
                <span className={`h-2 w-2 rounded-full ${liveStatusBadge.dotCls}`} />
                <span>{liveStatusBadge.text}</span>
              </span>
            </div>

            <div className="order-2 justify-self-end sm:order-3">
              {activeSessionSummary && activeSessionSummary.scanCount > 0 && (
                <span
                  aria-label={`נסרקו בסשן הפעיל ${activeSessionSummary.scanCount} דפים`}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-emerald-400/40 bg-emerald-950/75 px-3.5 py-2 text-xs font-extrabold text-emerald-100 shadow-sm backdrop-blur-sm sm:text-sm"
                >
                  <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
                  <span>נסרקו: {activeSessionSummary.scanCount}</span>
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Bottom Floating Controls: Error toast (if any), Auto-capture, Shutter, Optional Torch */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/85 via-black/55 to-transparent pt-10 pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1.25rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))]">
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

            {/* Large Centered Shutter Button */}
            <div className="justify-self-center">
              <button
                type="button"
                onClick={() => void handleCaptureLiveFrame()}
                disabled={isProcessing || cvStatus !== 'ready'}
                className="pointer-events-auto group flex flex-col items-center justify-center gap-1.5 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span
                  className={`flex h-[72px] w-[72px] items-center justify-center rounded-full border-4 p-1 shadow-xl transition-transform active:scale-95 ${
                    liveState === 'ready'
                      ? 'border-emerald-400 bg-emerald-500/20'
                      : 'border-white/95 bg-white/10'
                  }`}
                >
                  <span
                    className={`flex h-full w-full items-center justify-center rounded-full transition-colors ${
                      isProcessing
                        ? 'bg-blue-500'
                        : liveState === 'ready'
                          ? 'bg-emerald-500 group-hover:bg-emerald-400'
                          : 'bg-white group-hover:bg-slate-100'
                    }`}
                  >
                    {isProcessing && (
                      <span className="h-6 w-6 animate-spin rounded-full border-[3px] border-white border-t-transparent" />
                    )}
                  </span>
                </span>
                <span className="text-xs font-extrabold tracking-tight text-white drop-shadow">
                  {isProcessing ? 'בודק...' : 'צלם ובדוק'}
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

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 py-6 sm:px-6">
      {/* Persistent Batch Session Status Banner */}
      {activeSessionSummary && activeSessionSummary.scanCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-xs sm:text-sm">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2 font-bold text-emerald-950">
              <span>סשן כיתתי פעיל: {activeSessionSummary.title}</span>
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
              {' • '}נשמר מקומית בדפדפן
            </div>
          </div>

          {onOpenClassResults && (
            <button
              type="button"
              onClick={() => onOpenClassResults(activeSessionSummary.signature)}
              className="rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-extrabold text-white shadow-2xs transition hover:bg-emerald-800"
            >
              תוצאות כיתה וייצוא
            </button>
          )}
        </div>
      )}

      {/* Confirmation Toast after "שמור וסרוק הבא" */}
      {lastSavedNotice && (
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
            <h2 className="text-lg font-extrabold text-slate-900">סריקה ובדיקת דף תשובות</h2>
            <p className="mt-0.5 text-sm text-slate-500">
              עיבוד תמונה קלאסי מקומי (OpenCV.js + jsQR) — התמונה לעולם לא נשלחת לשרת.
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
              ? 'מנוע OMR מוכן'
              : cvStatus === 'error'
                ? 'שגיאה בטעינת מנוע OMR'
                : 'טוען OpenCV.js...'}
          </span>
        </div>

        {cvError && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800">
            {cvError}
          </div>
        )}

        <div className="space-y-4">
          {/* Capture / Upload Action Cards */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => void startCamera()}
              disabled={isProcessing || isStartingCamera || cvStatus === 'error'}
              className="flex flex-col items-center justify-center gap-2 rounded-2xl bg-blue-700 px-5 py-6 text-white shadow-sm transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              <span className="text-2xl" aria-hidden="true">
                📷
              </span>
              <span className="text-base font-extrabold">
                {isStartingCamera ? 'פותח מצלמה...' : 'פתיחת מצלמה חיה'}
              </span>
              <span className="text-xs text-blue-100">
                זיהוי חי של 4 פינות + QR וצילום אוטומטי
              </span>
            </button>

            <button
              type="button"
              onClick={() => cameraCaptureInputRef.current?.click()}
              disabled={isProcessing || isStartingCamera || cvStatus === 'error'}
              className="flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-blue-200 bg-blue-50/70 px-5 py-6 text-blue-950 transition hover:bg-blue-100/70 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="text-2xl" aria-hidden="true">
                📱
              </span>
              <span className="text-base font-extrabold">מצלמת הטלפון (חדות גבוהה)</span>
              <span className="text-xs text-blue-800/80">
                מומלץ באייפון / תאורה מאתגרת
              </span>
            </button>
          </div>

          <div className="flex items-center justify-center">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isProcessing || isStartingCamera || cvStatus === 'error'}
              className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              בחירת תמונה קיימת מהגלריה / מחשב
            </button>
          </div>

          {/* Hidden inputs for native camera capture and gallery upload */}
          <input
            ref={cameraCaptureInputRef}
            id="scanner-camera-input"
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(e) => void handleFileSelected(e, 'native')}
            className="hidden"
          />
          <input
            ref={fileInputRef}
            id="scanner-file-input"
            type="file"
            accept="image/*"
            onChange={(e) => void handleFileSelected(e, 'file')}
            className="hidden"
          />
        </div>

        {/* Processing Spinner */}
        {isProcessing && (
          <div className="flex items-center justify-center gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3.5 text-sm font-bold text-blue-900">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-blue-700 border-t-transparent" />
            <span>מזהה 4 פינות, מיישר פרספקטיבה, מפענח QR ובודק סימונים...</span>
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
          <div className="mb-1.5 font-bold text-slate-800">טיפים לסריקה מדויקת במיוחד:</div>
          <ul className="list-disc space-y-1 pr-4">
            <li>הנח את הדף על שולחן ישר כך שכל 4 הריבועים השחורים בפינות גלויים במלואם.</li>
            <li>צלם מלמעלה בתאורה אחידה (המערכת מתקנת אוטומטית הטיה ודף הפוך ב-180°).</li>
            <li>שאלות עם סימון כפול או חלש יסומנו אוטומטית בכתום לבדיקה ידנית מהירה.</li>
            <li>לחיצה על &ldquo;שמור וסרוק הבא&rdquo; שומרת את הציון מקומית וממשיכה אוטומטית לדף הבא.</li>
          </ul>
        </div>
      </section>
    </div>
  );
}
