import { describe, expect, it } from 'vitest';
import {
  FIDUCIAL_QUALITY_THRESHOLDS,
  FIDUCIAL_SEARCH_LOOSE_BOUNDS,
  FULL_CAPTURE_FIDUCIAL_THRESHOLDS,
  type FiducialQuad,
} from '../omr/fiducials';
import {
  FLEXIBLE_LIVE_QUALITY_THRESHOLDS,
  FLEXIBLE_SCAN_MODE_PREF_KEY,
  LIVE_QUALITY_PRESETS,
  LIVE_QUALITY_THRESHOLDS,
  canManualCaptureNow,
  getLiveQualityThresholds,
  hasAllFourCornersDetected,
  loadFlexibleScanModePreference,
  saveFlexibleScanModePreference,
} from '../scanner/qualityGates';

function createMockStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    raw: map,
  };
}

const SAMPLE_QUAD: FiducialQuad = {
  tl: { x: 0.2, y: 0.15 },
  tr: { x: 0.8, y: 0.15 },
  bl: { x: 0.18, y: 0.85 },
  br: { x: 0.82, y: 0.85 },
};

describe('Ergonomic live scanning quality gates & presets', () => {
  it('relaxes default coverage & skew thresholds while keeping a safe ordering with flexible mode and full capture', () => {
    // Relaxed defaults vs previous strict gates (0.25 coverage, 1.32 skew)
    expect(LIVE_QUALITY_THRESHOLDS.minCoverage).toBe(0.18);
    expect(LIVE_QUALITY_THRESHOLDS.maxSkewRatio).toBe(1.42);
    expect(LIVE_QUALITY_THRESHOLDS.minSharpnessVariance).toBe(550);

    expect(FIDUCIAL_QUALITY_THRESHOLDS.minCoverage).toBe(LIVE_QUALITY_THRESHOLDS.minCoverage);
    expect(FIDUCIAL_QUALITY_THRESHOLDS.maxSkewRatio).toBe(LIVE_QUALITY_THRESHOLDS.maxSkewRatio);

    // Flexible preset is strictly more permissive than standard across all 3 gates
    expect(FLEXIBLE_LIVE_QUALITY_THRESHOLDS.minCoverage).toBeLessThan(
      LIVE_QUALITY_THRESHOLDS.minCoverage
    );
    expect(FLEXIBLE_LIVE_QUALITY_THRESHOLDS.maxSkewRatio).toBeGreaterThan(
      LIVE_QUALITY_THRESHOLDS.maxSkewRatio
    );
    expect(FLEXIBLE_LIVE_QUALITY_THRESHOLDS.minSharpnessVariance).toBeLessThan(
      LIVE_QUALITY_THRESHOLDS.minSharpnessVariance
    );

    // Every green lock in Flexible mode is safely inside FULL_CAPTURE_FIDUCIAL_THRESHOLDS
    // so auto-capture never trips a pre-warp error before verifyPostWarpAlignment
    expect(FLEXIBLE_LIVE_QUALITY_THRESHOLDS.minCoverage).toBeGreaterThan(
      FULL_CAPTURE_FIDUCIAL_THRESHOLDS.minCoverage
    );
    expect(FLEXIBLE_LIVE_QUALITY_THRESHOLDS.maxSkewRatio).toBeLessThan(
      FULL_CAPTURE_FIDUCIAL_THRESHOLDS.maxSkewRatio
    );

    // Loose viewfinder search bounds stay wider than full capture so yellow nudges & manual capture work
    expect(FIDUCIAL_SEARCH_LOOSE_BOUNDS.minCoverage).toBeLessThan(
      FULL_CAPTURE_FIDUCIAL_THRESHOLDS.minCoverage
    );
    expect(FIDUCIAL_SEARCH_LOOSE_BOUNDS.maxSkewRatio).toBeGreaterThan(
      FULL_CAPTURE_FIDUCIAL_THRESHOLDS.maxSkewRatio
    );
  });

  it('resolves standard vs flexible preset from boolean toggle', () => {
    expect(getLiveQualityThresholds(false)).toEqual(LIVE_QUALITY_PRESETS.standard);
    expect(getLiveQualityThresholds(true)).toEqual(LIVE_QUALITY_PRESETS.flexible);
  });

  it('persists flexible scan mode preference in localStorage, defaulting to false and failing safe', () => {
    const storage = createMockStorage();

    expect(loadFlexibleScanModePreference(storage)).toBe(false);

    saveFlexibleScanModePreference(true, storage);
    expect(storage.raw.get(FLEXIBLE_SCAN_MODE_PREF_KEY)).toBe('true');
    expect(loadFlexibleScanModePreference(storage)).toBe(true);

    saveFlexibleScanModePreference(false, storage);
    expect(storage.raw.get(FLEXIBLE_SCAN_MODE_PREF_KEY)).toBe('false');
    expect(loadFlexibleScanModePreference(storage)).toBe(false);

    // Fail-safe when storage is absent or throws
    expect(loadFlexibleScanModePreference(null)).toBe(false);
    expect(() => saveFlexibleScanModePreference(true, null)).not.toThrow();

    const throwingStorage = {
      getItem(): string | null {
        throw new Error('SecurityError');
      },
      setItem(): void {
        throw new Error('QuotaExceededError');
      },
    };
    expect(loadFlexibleScanModePreference(throwingStorage)).toBe(false);
    expect(() => saveFlexibleScanModePreference(true, throwingStorage)).not.toThrow();
  });
});

describe('Manual "צלם עכשיו" capture availability', () => {
  it('enables manual capture whenever all 4 corners are detected — including yellow warning & fiducials_only states', () => {
    // 0 or <4 corners ('searching') -> disabled
    expect(hasAllFourCornersDetected({ state: 'searching', fiducialsNorm: null })).toBe(false);
    expect(
      canManualCaptureNow({
        liveState: 'searching',
        hasFourCorners: false,
        isProcessing: false,
        cvReady: true,
      })
    ).toBe(false);

    // Defensive check: mismatched searching state with stale quad still stays disabled
    expect(hasAllFourCornersDetected({ state: 'searching', fiducialsNorm: SAMPLE_QUAD })).toBe(
      false
    );
    expect(
      canManualCaptureNow({
        liveState: 'searching',
        hasFourCorners: true,
        isProcessing: false,
        cvReady: true,
      })
    ).toBe(false);

    // Yellow quality_warning (too_far, too_skewed, blurry) with 4 corners -> ENABLED
    expect(hasAllFourCornersDetected({ state: 'quality_warning', fiducialsNorm: SAMPLE_QUAD })).toBe(
      true
    );
    expect(
      canManualCaptureNow({
        liveState: 'quality_warning',
        hasFourCorners: true,
        isProcessing: false,
        cvReady: true,
      })
    ).toBe(true);

    // Yellow fiducials_only (4 corners found, QR not decoded in live preview yet) -> ENABLED
    expect(hasAllFourCornersDetected({ state: 'fiducials_only', fiducialsNorm: SAMPLE_QUAD })).toBe(
      true
    );
    expect(
      canManualCaptureNow({
        liveState: 'fiducials_only',
        hasFourCorners: true,
        isProcessing: false,
        cvReady: true,
      })
    ).toBe(true);

    // Green ready state with 4 corners -> ENABLED
    expect(hasAllFourCornersDetected({ state: 'ready', fiducialsNorm: SAMPLE_QUAD })).toBe(true);
    expect(
      canManualCaptureNow({
        liveState: 'ready',
        hasFourCorners: true,
        isProcessing: false,
        cvReady: true,
      })
    ).toBe(true);
  });

  it('disables manual capture while processing or before OpenCV is ready', () => {
    expect(
      canManualCaptureNow({
        liveState: 'quality_warning',
        hasFourCorners: true,
        isProcessing: true,
        cvReady: true,
      })
    ).toBe(false);

    expect(
      canManualCaptureNow({
        liveState: 'ready',
        hasFourCorners: true,
        isProcessing: false,
        cvReady: false,
      })
    ).toBe(false);
  });
});
