import {
  FLEXIBLE_LIVE_QUALITY_THRESHOLDS,
  LIVE_QUALITY_THRESHOLDS,
  type LiveDetectionState,
  type LiveProbeResult,
  type LiveQualityThresholds,
} from '../omr/livePreview';

export {
  FLEXIBLE_LIVE_QUALITY_THRESHOLDS,
  LIVE_QUALITY_THRESHOLDS,
  type LiveQualityThresholds,
};

export const FLEXIBLE_SCAN_MODE_PREF_KEY = 'hebrew-omr-grader:scanner:flexible-mode';

export type LiveQualityPresetName = 'standard' | 'flexible';

export const LIVE_QUALITY_PRESETS: Record<LiveQualityPresetName, Readonly<LiveQualityThresholds>> = {
  standard: LIVE_QUALITY_THRESHOLDS,
  flexible: FLEXIBLE_LIVE_QUALITY_THRESHOLDS,
} as const;

function getDefaultLocalStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Blocked storage (e.g. strict privacy mode)
  }
  return null;
}

/**
 * Resolves the active live viewfinder quality gate thresholds based on whether
 * the teacher enabled optional "סריקה גמישה" (Flexible Mode).
 */
export function getLiveQualityThresholds(flexibleMode: boolean): Readonly<LiveQualityThresholds> {
  return flexibleMode ? LIVE_QUALITY_PRESETS.flexible : LIVE_QUALITY_PRESETS.standard;
}

/**
 * Loads the persisted teacher preference for "סריקה גמישה" (Flexible Mode).
 * Defaults to `false` and fails safe if `localStorage` is unavailable or blocked.
 */
export function loadFlexibleScanModePreference(
  storage: Pick<Storage, 'getItem'> | null = getDefaultLocalStorage()
): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(FLEXIBLE_SCAN_MODE_PREF_KEY) === 'true';
  } catch {
    return false;
  }
}

/**
 * Persists the teacher preference for "סריקה גמישה" (Flexible Mode).
 */
export function saveFlexibleScanModePreference(
  enabled: boolean,
  storage: Pick<Storage, 'setItem'> | null = getDefaultLocalStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(FLEXIBLE_SCAN_MODE_PREF_KEY, enabled ? 'true' : 'false');
  } catch {
    // Non-fatal if storage quota/privacy blocks writes
  }
}

/**
 * Returns true when the live probe has locked onto all 4 corner fiducials—even if the
 * frame is still yellow (`quality_warning` or `fiducials_only`) and not yet green (`ready`).
 */
export function hasAllFourCornersDetected(
  probe: Pick<LiveProbeResult, 'state' | 'fiducialsNorm'>
): boolean {
  return probe.fiducialsNorm !== null && probe.state !== 'searching';
}

export interface ManualCaptureAvailabilityParams {
  liveState: LiveDetectionState;
  hasFourCorners: boolean;
  isProcessing: boolean;
  cvReady: boolean;
}

/**
 * Determines whether the manual "צלם עכשיו" override button should be enabled in live scan mode.
 * Enabled whenever all 4 corners are detected (both yellow warning states and green ready state)
 * and the OMR engine is idle and ready.
 */
export function canManualCaptureNow(params: ManualCaptureAvailabilityParams): boolean {
  return (
    params.cvReady &&
    !params.isProcessing &&
    params.hasFourCorners &&
    params.liveState !== 'searching'
  );
}
