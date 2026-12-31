import { AI_GUIDE_TEXT } from './aiGuideText';
import { copyTextToClipboard, type CopyTextDeps } from './clipboard';
import { applyOnboardingDismissPreference } from './onboardingStorage';

export type OnboardingStorageLike =
  | (Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>)
  | null;

export type CopyFeedbackState = 'idle' | 'copied' | 'failed';

/**
 * Copies the audited `AI_GUIDE_TEXT` to clipboard and returns the UI feedback state.
 * Used identically by both the short Onboarding modal and the Detailed Guide modal.
 */
export async function copyAiGuidePrompt(deps?: CopyTextDeps): Promise<'copied' | 'failed'> {
  const ok = await copyTextToClipboard(AI_GUIDE_TEXT, deps);
  return ok ? 'copied' : 'failed';
}

export interface OnboardingFlowActions {
  /** Persists the "אל תציג שוב" preference (only when checked) and closes onboarding. */
  dismiss: (dontShowAgain: boolean) => void;
  /** Handles primary CTA "התחל לבנות מחוון": applies preference, closes onboarding, navigates to generator. */
  startBuildingKey: (dontShowAgain: boolean) => void;
  /** Handles "למדריך המפורט ←": applies preference, closes onboarding, opens Detailed Guide. */
  openDetailedGuide: (dontShowAgain: boolean) => void;
}

export interface OnboardingFlowCallbacks {
  closeOnboarding: () => void;
  navigateToGenerator: () => void;
  openDetailedGuide: () => void;
  storage?: OnboardingStorageLike;
}

/**
 * Pure controller wiring the Onboarding modal's close, primary CTA, and switch-to-guide flows.
 */
export function createOnboardingFlowActions(
  callbacks: OnboardingFlowCallbacks
): OnboardingFlowActions {
  const persistPreference = (dontShowAgain: boolean) => {
    if (callbacks.storage !== undefined) {
      applyOnboardingDismissPreference(dontShowAgain, callbacks.storage);
    } else {
      applyOnboardingDismissPreference(dontShowAgain);
    }
  };

  return {
    dismiss(dontShowAgain: boolean) {
      persistPreference(dontShowAgain);
      callbacks.closeOnboarding();
    },
    startBuildingKey(dontShowAgain: boolean) {
      persistPreference(dontShowAgain);
      callbacks.closeOnboarding();
      callbacks.navigateToGenerator();
    },
    openDetailedGuide(dontShowAgain: boolean) {
      persistPreference(dontShowAgain);
      callbacks.closeOnboarding();
      callbacks.openDetailedGuide();
    },
  };
}
