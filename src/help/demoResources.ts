export interface DemoScreenshot {
  src: string;
  alt: string;
  caption?: string;
}

export interface HelpDemoConfig {
  /** Optional http/https URL to a demo video or walkthrough guide. Leave empty to hide. */
  demoUrl: string;
  /** Button label shown when `demoUrl` is configured. */
  demoLinkLabel: string;
  /** Optional preview screenshots to render inside the help modal. Leave empty to hide. */
  screenshots: readonly DemoScreenshot[];
}

export interface ResolvedHelpDemoContent {
  hasContent: boolean;
  safeDemoUrl: string | null;
  demoLinkLabel: string;
  screenshots: DemoScreenshot[];
}

/**
 * Configure a demo video/guide link and/or preview screenshots here.
 * When left empty, the demo section is hidden gracefully from the Help modal.
 */
export const HELP_DEMO_CONFIG: HelpDemoConfig = {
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
 * Validates configured demo URL (http/https only) and filters usable screenshots.
 * Returns `hasContent: false` when nothing valid is configured so the UI hides the section cleanly.
 */
export function resolveHelpDemoContent(
  config: HelpDemoConfig = HELP_DEMO_CONFIG
): ResolvedHelpDemoContent {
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
