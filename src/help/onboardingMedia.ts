export interface OnboardingScreenshot {
  src: string;
  alt: string;
  caption?: string;
}

export interface OnboardingMediaConfig {
  /** Optional http/https URL to a short demo video or interactive walkthrough. Leave empty to hide. */
  demoUrl: string;
  /** Label shown on the demo link button when `demoUrl` is configured. */
  demoLinkLabel: string;
  /** Optional 2–3 preview screenshots for the onboarding modal. Leave empty to hide. */
  screenshots: readonly OnboardingScreenshot[];
}

export interface ResolvedOnboardingMedia {
  hasContent: boolean;
  safeDemoUrl: string | null;
  demoLinkLabel: string;
  screenshots: OnboardingScreenshot[];
}

export type GuideSectionId = 'generate' | 'scan' | 'results' | 'classes' | 'settings';

export type GuideSectionMediaMap = Partial<Record<GuideSectionId, readonly OnboardingScreenshot[]>>;

/**
 * Configurable optional screenshots (2–3 items) and demo video/guide link for the
 * short Welcome / Onboarding modal. When left empty, nothing renders for the media slot.
 */
export const ONBOARDING_MEDIA_CONFIG: OnboardingMediaConfig = {
  demoUrl: '',
  demoLinkLabel: 'צפייה בסרטון הדגמה קצר',
  screenshots: [],
};

/**
 * Configurable optional screenshots for each tab section in the full-page Detailed Guide.
 * Empty arrays hide the screenshot slot gracefully without placeholders or empty chrome.
 */
export const GUIDE_SECTION_MEDIA: Record<GuideSectionId, readonly OnboardingScreenshot[]> = {
  generate: [],
  scan: [],
  results: [],
  classes: [],
  settings: [],
};

function sanitizeExternalHttpUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function sanitizeScreenshots(items: readonly OnboardingScreenshot[]): OnboardingScreenshot[] {
  return items
    .map((item) => ({
      src: item.src.trim(),
      alt: item.alt.trim(),
      caption: item.caption?.trim() || undefined,
    }))
    .filter((item) => item.src.length > 0 && item.alt.length > 0);
}

/**
 * Validates the configured demo URL (http/https only) and filters usable screenshots.
 * Returns `hasContent: false` when empty so the Onboarding modal renders nothing for this slot.
 */
export function resolveOnboardingMedia(
  config: OnboardingMediaConfig = ONBOARDING_MEDIA_CONFIG
): ResolvedOnboardingMedia {
  const safeDemoUrl = sanitizeExternalHttpUrl(config.demoUrl);
  const screenshots = sanitizeScreenshots(config.screenshots);

  return {
    hasContent: safeDemoUrl !== null || screenshots.length > 0,
    safeDemoUrl,
    demoLinkLabel: config.demoLinkLabel.trim() || 'צפייה בסרטון הדגמה',
    screenshots,
  };
}

/**
 * Returns sanitized screenshots for a specific section of the full-page Detailed Guide.
 * Returns an empty array when unconfigured so the page renders cleanly with no empty slots.
 */
export function resolveGuideSectionScreenshots(
  sectionId: GuideSectionId,
  mediaMap: GuideSectionMediaMap = GUIDE_SECTION_MEDIA
): OnboardingScreenshot[] {
  const raw = mediaMap[sectionId];
  if (!raw || raw.length === 0) return [];
  return sanitizeScreenshots(raw);
}
