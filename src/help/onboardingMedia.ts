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

/**
 * Configurable optional screenshots (2–3 items) and demo video/guide link for the
 * short Welcome / Onboarding modal. When left empty, nothing renders for the media slot.
 */
export const ONBOARDING_MEDIA_CONFIG: OnboardingMediaConfig = {
  demoUrl: '',
  demoLinkLabel: 'צפייה בסרטון הדגמה קצר',
  screenshots: [],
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

/**
 * Validates the configured demo URL (http/https only) and filters usable screenshots.
 * Returns `hasContent: false` when empty so the Onboarding modal renders nothing for this slot.
 */
export function resolveOnboardingMedia(
  config: OnboardingMediaConfig = ONBOARDING_MEDIA_CONFIG
): ResolvedOnboardingMedia {
  const safeDemoUrl = sanitizeExternalHttpUrl(config.demoUrl);
  const screenshots = config.screenshots
    .map((item) => ({
      src: item.src.trim(),
      alt: item.alt.trim(),
      caption: item.caption?.trim() || undefined,
    }))
    .filter((item) => item.src.length > 0 && item.alt.length > 0);

  return {
    hasContent: safeDemoUrl !== null || screenshots.length > 0,
    safeDemoUrl,
    demoLinkLabel: config.demoLinkLabel.trim() || 'צפייה בסרטון הדגמה',
    screenshots,
  };
}
