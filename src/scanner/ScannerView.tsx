import { useCallback, useEffect, useRef, useState } from 'react';
import { isOpenCvLoaded, loadOpenCv, type RawRgbaImage } from '../omr/opencvLoader';
import { gradeAnswerSheetImage } from '../omr/pipeline';
import type { ScanResult } from '../shared/types';
import { ResultsView } from './ResultsView';

const MAX_UPLOAD_DIMENSION = 2400;

async function decodeFileToRgba(file: File): Promise<RawRgbaImage> {
  const objectUrl = URL.createObjectURL(file);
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

export function ScannerView() {
  const [cvStatus, setCvStatus] = useState<'loading' | 'ready' | 'error'>(
    isOpenCvLoaded() ? 'ready' : 'loading'
  );
  const [cvError, setCvError] = useState<string | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraCaptureInputRef = useRef<HTMLInputElement | null>(null);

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
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  async function startCamera() {
    setCameraError(null);
    setScanError(null);

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        'הדפדפן אינו תומך בגישה ישירה למצלמה חיה — ניתן להשתמש בכפתור "צילום / בחירת תמונה".'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });

      streamRef.current = stream;
      setCameraActive(true);

      // Attach stream once <video> mounts
      requestAnimationFrame(() => {
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          video.play().catch(() => {
            // Autoplay fallback handled by playsInline + muted
          });
        }
      });
    } catch {
      setCameraError(
        'לא ניתן לפתוח את המצלמה (יש לאשר הרשאת מצלמה בחיבור HTTPS, או להשתמש בהעלאת תמונה).'
      );
      stopCamera();
    }
  }

  async function processRgbaImage(image: RawRgbaImage) {
    setIsProcessing(true);
    setScanError(null);

    try {
      const result = await gradeAnswerSheetImage(image);
      stopCamera();
      setScanResult(result);
    } catch (err: unknown) {
      setScanError(
        err instanceof Error
          ? err.message
          : 'אירעה שגיאה בלתי צפויה בעיבוד דף התשובות. נסה לצלם שוב בתאורה טובה.'
      );
    } finally {
      setIsProcessing(false);
    }
  }

  async function handleCaptureLiveFrame() {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      setScanError('המצלמה עדיין מתמקדת — נסה שוב בעוד רגע.');
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      setScanError('לא ניתן ללכוד תמונה מהמצלמה.');
      return;
    }

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
    await processRgbaImage({
      data: frame.data,
      width: frame.width,
      height: frame.height,
    });
  }

  async function handleFileSelected(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Reset input value so picking the same file again triggers onChange
    event.target.value = '';
    if (!file) return;

    setIsProcessing(true);
    setScanError(null);
    try {
      const rgba = await decodeFileToRgba(file);
      await processRgbaImage(rgba);
    } catch (err: unknown) {
      setIsProcessing(false);
      setScanError(err instanceof Error ? err.message : 'שגיאה בקריאת התמונה.');
    }
  }

  if (scanResult) {
    return (
      <ResultsView
        scan={scanResult}
        onScanAnother={() => {
          setScanResult(null);
          setScanError(null);
        }}
      />
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6">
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

        {/* Live Camera Viewfinder */}
        {cameraActive ? (
          <div className="space-y-4">
            <div className="relative overflow-hidden rounded-2xl bg-slate-950 shadow-inner">
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className="block max-h-[70vh] w-full object-contain"
              />
              {/* Subtle corner fiducial alignment guides */}
              <div
                className="pointer-events-none absolute inset-4 rounded-xl border-2 border-dashed border-white/50 sm:inset-8"
                aria-hidden="true"
              >
                <span className="absolute top-2 right-2 h-6 w-6 border-t-4 border-r-4 border-emerald-400" />
                <span className="absolute top-2 left-2 h-6 w-6 border-t-4 border-l-4 border-emerald-400" />
                <span className="absolute bottom-2 right-2 h-6 w-6 border-b-4 border-r-4 border-emerald-400" />
                <span className="absolute bottom-2 left-2 h-6 w-6 border-b-4 border-l-4 border-emerald-400" />
              </div>
              <div className="pointer-events-none absolute right-0 bottom-3 left-0 text-center">
                <span className="rounded-full bg-slate-900/75 px-3 py-1 text-xs font-medium text-white">
                  וודא שכל 4 הריבועים השחורים שבפינות הדף נמצאים במסגרת
                </span>
              </div>
            </div>

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleCaptureLiveFrame}
                disabled={isProcessing || cvStatus !== 'ready'}
                className="flex-1 rounded-xl bg-emerald-600 px-5 py-3.5 text-base font-extrabold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300"
              >
                {isProcessing ? 'בודק את הדף...' : 'צלם ובדוק דף'}
              </button>
              <button
                type="button"
                onClick={stopCamera}
                disabled={isProcessing}
                className="rounded-xl border border-slate-300 bg-white px-4 py-3.5 text-sm font-bold text-slate-700 hover:bg-slate-50"
              >
                סגור מצלמה
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Capture / Upload Action Cards */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={startCamera}
                disabled={isProcessing || cvStatus === 'error'}
                className="flex flex-col items-center justify-center gap-2 rounded-2xl bg-blue-700 px-5 py-6 text-white shadow-sm transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300"
              >
                <span className="text-2xl" aria-hidden="true">
                  📷
                </span>
                <span className="text-base font-extrabold">פתיחת מצלמה חיה</span>
                <span className="text-xs text-blue-100">
                  צילום מהיר ישירות מתוך הדפדפן
                </span>
              </button>

              <button
                type="button"
                onClick={() => cameraCaptureInputRef.current?.click()}
                disabled={isProcessing || cvStatus === 'error'}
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
                disabled={isProcessing || cvStatus === 'error'}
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
              onChange={handleFileSelected}
              className="hidden"
            />
            <input
              ref={fileInputRef}
              id="scanner-file-input"
              type="file"
              accept="image/*"
              onChange={handleFileSelected}
              className="hidden"
            />
          </div>
        )}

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
          </ul>
        </div>
      </section>
    </div>
  );
}
