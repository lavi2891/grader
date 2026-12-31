import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DetailedGuideModal } from '../components/DetailedGuideModal';
import { OnboardingModal } from '../components/OnboardingModal';
import { AI_GUIDE_TEXT } from '../help/aiGuideText';
import {
  copyTextToClipboard,
  type DocumentCopyLike,
  type FallbackTextareaLike,
} from '../help/clipboard';
import { copyAiGuidePrompt, createOnboardingFlowActions } from '../help/helpFlow';
import { ONBOARDING_MEDIA_CONFIG, resolveOnboardingMedia } from '../help/onboardingMedia';
import {
  ONBOARDING_SEEN_KEY,
  applyOnboardingDismissPreference,
  loadOnboardingSeen,
  markOnboardingSeen,
  saveOnboardingSeen,
} from '../help/onboardingStorage';

function createMockStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    removeItem(key: string): void {
      map.delete(key);
    },
    raw: map,
  };
}

function createMockDocument(execResult: boolean | 'throw') {
  const appended: FallbackTextareaLike[] = [];
  const removed: FallbackTextareaLike[] = [];
  const execCommand = vi.fn(() => {
    if (execResult === 'throw') {
      throw new Error('execCommand blocked');
    }
    return execResult;
  });

  const doc: DocumentCopyLike = {
    body: {
      appendChild(node) {
        appended.push(node);
        return node;
      },
      removeChild(node) {
        removed.push(node);
        return node;
      },
    },
    createElement() {
      return {
        value: '',
        style: {},
        setAttribute: vi.fn(),
        focus: vi.fn(),
        select: vi.fn(),
        setSelectionRange: vi.fn(),
      };
    },
    execCommand,
  };

  return { doc, appended, removed, execCommand };
}

describe('First-visit onboarding localStorage persistence ("אל תציג שוב")', () => {
  it('defaults to false on first visit and persists seen flag across reloads', () => {
    const storage = createMockStorage();

    expect(loadOnboardingSeen(storage)).toBe(false);

    markOnboardingSeen(storage);
    expect(storage.raw.get(ONBOARDING_SEEN_KEY)).toBe('true');
    expect(loadOnboardingSeen(storage)).toBe(true);

    saveOnboardingSeen(false, storage);
    expect(storage.raw.get(ONBOARDING_SEEN_KEY)).toBe('false');
    expect(loadOnboardingSeen(storage)).toBe(false);
  });

  it('only persists dismissal when "אל תציג שוב" is checked, and clears if later unchecked', () => {
    const storage = createMockStorage();

    // Closing without checking "אל תציג שוב" leaves storage untouched
    applyOnboardingDismissPreference(false, storage);
    expect(storage.raw.has(ONBOARDING_SEEN_KEY)).toBe(false);
    expect(loadOnboardingSeen(storage)).toBe(false);

    // Checking "אל תציג שוב" persists dismissal
    applyOnboardingDismissPreference(true, storage);
    expect(storage.raw.get(ONBOARDING_SEEN_KEY)).toBe('true');
    expect(loadOnboardingSeen(storage)).toBe(true);

    // Explicitly unchecking "אל תציג שוב" clears persisted dismissal
    applyOnboardingDismissPreference(false, storage);
    expect(storage.raw.has(ONBOARDING_SEEN_KEY)).toBe(false);
    expect(loadOnboardingSeen(storage)).toBe(false);
  });

  it('treats arbitrary non-true values as unseen', () => {
    const storage = createMockStorage();
    storage.setItem(ONBOARDING_SEEN_KEY, '1');
    expect(loadOnboardingSeen(storage)).toBe(false);
    storage.setItem(ONBOARDING_SEEN_KEY, 'yes');
    expect(loadOnboardingSeen(storage)).toBe(false);
  });

  it('fails safe when storage is null or throws errors', () => {
    expect(loadOnboardingSeen(null)).toBe(false);
    expect(() => saveOnboardingSeen(true, null)).not.toThrow();
    expect(() => markOnboardingSeen(null)).not.toThrow();
    expect(() => applyOnboardingDismissPreference(true, null)).not.toThrow();

    const throwingStorage = {
      getItem(): string | null {
        throw new Error('SecurityError');
      },
      setItem(): void {
        throw new Error('QuotaExceededError');
      },
      removeItem(): void {
        throw new Error('SecurityError');
      },
    };

    expect(loadOnboardingSeen(throwingStorage)).toBe(false);
    expect(() => saveOnboardingSeen(true, throwingStorage)).not.toThrow();
    expect(() => markOnboardingSeen(throwingStorage)).not.toThrow();
    expect(() => applyOnboardingDismissPreference(true, throwingStorage)).not.toThrow();
    expect(() => applyOnboardingDismissPreference(false, throwingStorage)).not.toThrow();
  });
});

describe('Onboarding flow actions (CTA, switch to Detailed Guide, and opt-out)', () => {
  it('handles "התחל לבנות מחוון": closes onboarding, navigates to generator, and persists only when checked', () => {
    const storage = createMockStorage();
    const closeOnboarding = vi.fn();
    const navigateToGenerator = vi.fn();
    const openDetailedGuide = vi.fn();

    const actions = createOnboardingFlowActions({
      closeOnboarding,
      navigateToGenerator,
      openDetailedGuide,
      storage,
    });

    // Click primary CTA without checking "אל תציג שוב"
    actions.startBuildingKey(false);
    expect(closeOnboarding).toHaveBeenCalledTimes(1);
    expect(navigateToGenerator).toHaveBeenCalledTimes(1);
    expect(openDetailedGuide).not.toHaveBeenCalled();
    expect(loadOnboardingSeen(storage)).toBe(false);

    // Click primary CTA with "אל תציג שוב" checked
    actions.startBuildingKey(true);
    expect(closeOnboarding).toHaveBeenCalledTimes(2);
    expect(navigateToGenerator).toHaveBeenCalledTimes(2);
    expect(loadOnboardingSeen(storage)).toBe(true);
  });

  it('handles switching from Onboarding to Detailed Guide ("למדריך המפורט ←")', () => {
    const storage = createMockStorage();
    const callOrder: string[] = [];

    const actions = createOnboardingFlowActions({
      closeOnboarding: () => callOrder.push('closeOnboarding'),
      navigateToGenerator: () => callOrder.push('navigateToGenerator'),
      openDetailedGuide: () => callOrder.push('openDetailedGuide'),
      storage,
    });

    actions.openDetailedGuide(false);
    expect(callOrder).toEqual(['closeOnboarding', 'openDetailedGuide']);
    expect(loadOnboardingSeen(storage)).toBe(false);

    actions.openDetailedGuide(true);
    expect(loadOnboardingSeen(storage)).toBe(true);
  });

  it('copies AI_GUIDE_TEXT via shared copyAiGuidePrompt used by both Onboarding and Detailed Guide', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const copiedState = await copyAiGuidePrompt({ clipboard: { writeText }, doc: null });
    expect(copiedState).toBe('copied');
    expect(writeText).toHaveBeenCalledWith(AI_GUIDE_TEXT);

    const failedState = await copyAiGuidePrompt({ clipboard: null, doc: null });
    expect(failedState).toBe('failed');
  });
});

describe('Optional onboardingMedia config & modal rendering', () => {
  it('hides media slot cleanly when default config is empty', () => {
    const resolved = resolveOnboardingMedia(ONBOARDING_MEDIA_CONFIG);
    expect(resolved.hasContent).toBe(false);
    expect(resolved.safeDemoUrl).toBeNull();
    expect(resolved.screenshots).toEqual([]);

    const html = renderToStaticMarkup(
      createElement(OnboardingModal, {
        open: true,
        dontShowAgain: false,
        onDontShowAgainChange: () => {},
        onClose: () => {},
        onStartBuildingKey: () => {},
        onOpenDetailedGuide: () => {},
      })
    );

    // Core onboarding elements present
    expect(html).toContain('בודק מבחנים אמריקאיים מהטלפון');
    expect(html).toContain('סורקים כיתה שלמה בדקות — ומזהים מיד איפה הכיתה נפלה.');
    expect(html).toContain('האתר לא כותב את השאלות');
    expect(html).toContain('בונים מחוון');
    expect(html).toContain('סורקים');
    expect(html).toContain('מנתחים ציונים');
    expect(html).toContain('התחל לבנות מחוון');
    expect(html).toContain('העתק הנחיות לבניית בוחן ב-AI');
    expect(html).toContain('למדריך המפורט ←');
    expect(html).toContain('אל תציג שוב');

    // Empty media slot renders nothing
    expect(html).not.toContain('הדגמה והצצה למסכים');
    expect(html).not.toContain('<img');
  });

  it('validates http/https demo URL, rejects unsafe protocols, and renders populated screenshots cleanly', () => {
    const unsafe = resolveOnboardingMedia({
      demoUrl: 'javascript:alert(1)',
      demoLinkLabel: 'bad',
      screenshots: [],
    });
    expect(unsafe.hasContent).toBe(false);
    expect(unsafe.safeDemoUrl).toBeNull();

    const populatedConfig = {
      demoUrl: 'https://youtu.be/example-demo',
      demoLinkLabel: 'צפייה בהדגמה קצרה',
      screenshots: [
        { src: '  ./demo/scan.png  ', alt: 'מסך סריקה', caption: '  סריקה מהטלפון  ' },
        { src: './demo/analytics.png', alt: 'ניתוח שאלות', caption: 'זיהוי שאלות חלשות' },
        { src: '   ', alt: 'חסר קישור' },
      ],
    };

    const resolved = resolveOnboardingMedia(populatedConfig);
    expect(resolved.hasContent).toBe(true);
    expect(resolved.safeDemoUrl).toBe('https://youtu.be/example-demo');
    expect(resolved.screenshots).toEqual([
      { src: './demo/scan.png', alt: 'מסך סריקה', caption: 'סריקה מהטלפון' },
      { src: './demo/analytics.png', alt: 'ניתוח שאלות', caption: 'זיהוי שאלות חלשות' },
    ]);

    const html = renderToStaticMarkup(
      createElement(OnboardingModal, {
        open: true,
        dontShowAgain: true,
        onDontShowAgainChange: () => {},
        onClose: () => {},
        onStartBuildingKey: () => {},
        onOpenDetailedGuide: () => {},
        mediaConfig: populatedConfig,
      })
    );

    expect(html).toContain('הדגמה והצצה למסכים');
    expect(html).toContain('src="./demo/scan.png"');
    expect(html).toContain('src="./demo/analytics.png"');
    expect(html).toContain('href="https://youtu.be/example-demo"');
    expect(html).toContain('צפייה בהדגמה קצרה');
  });

  it('renders DetailedGuideModal with full tab feature map, AI guide button, preview toggle, and close button', () => {
    const html = renderToStaticMarkup(
      createElement(DetailedGuideModal, {
        open: true,
        onClose: () => {},
      })
    );

    expect(html).toContain('מדריך מפורט — סורק הבחנים (OMR)');
    expect(html).toContain('מה יש, מה אין ופרטיות מקומית');
    expect(html).toContain('בניית מחוון');
    expect(html).toContain('הדבקת מפתח טקסטואלי');
    expect(html).toContain('סריקה');
    expect(html).toContain('סריקה גמישה');
    expect(html).toContain('צלם עכשיו');
    expect(html).toContain('ציונים');
    expect(html).toContain('התאמת שאלות / ביטול שאלה');
    expect(html).toContain('ניתוח שאלות ומסיחים');
    expect(html).toContain('ייצוא למשו״ב');
    expect(html).toContain('כיתות');
    expect(html).toContain('הגדרות וגיבוי');
    expect(html).toContain('ייצוא גיבוי (JSON)');
    expect(html).toContain('העתק מדריך ל-AI');
    expect(html).toContain('הצג את הטקסט המועתק');
    expect(html).toContain('סגור וחזור');
  });
});

describe('AI_GUIDE_TEXT constant integrity', () => {
  it('is non-empty and contains all required sections and exact UI labels', () => {
    expect(AI_GUIDE_TEXT.trim().length).toBeGreaterThan(200);

    // Required sections
    expect(AI_GUIDE_TEXT).toContain('### 1. כללים לבניית בוחן תואם');
    expect(AI_GUIDE_TEXT).toContain('### 2. פורמט מחוון מהיר');
    expect(AI_GUIDE_TEXT).toContain('### 3. מה האפליקציה שלי יודעת לעשות ואיפה מוצאים כל דבר');

    // Key rules & constraints
    expect(AI_GUIDE_TEXT).toContain("א', ב', ג', ד'");
    expect(AI_GUIDE_TEXT).toContain("טור א' וטור ב'");
    expect(AI_GUIDE_TEXT).toContain('1-א, 2-ג, 3-ב');

    // Exact app navigation & feature labels across all screens
    // Generator (בניית מחוון)
    expect(AI_GUIDE_TEXT).toContain('בניית מחוון');
    expect(AI_GUIDE_TEXT).toContain('דף בודד');
    expect(AI_GUIDE_TEXT).toContain('רשימת שמות מהירה');
    expect(AI_GUIDE_TEXT).toContain('הדבקת מפתח טקסטואלי');
    expect(AI_GUIDE_TEXT).toContain('ניקוד מותאם / בונוס');
    expect(AI_GUIDE_TEXT).toContain('קישור למסמך הבוחן');

    // Scanner (סריקה)
    expect(AI_GUIDE_TEXT).toContain('סריקה');
    expect(AI_GUIDE_TEXT).toContain('סריקה בודדת');
    expect(AI_GUIDE_TEXT).toContain('מצב אצווה / סריקה רציפה');
    expect(AI_GUIDE_TEXT).toContain('העלאת תמונות מהמכשיר');
    expect(AI_GUIDE_TEXT).toContain('סריקה גמישה');
    expect(AI_GUIDE_TEXT).toContain('צלם עכשיו');

    // Results (ציונים): retroactive adjustments, analytics, quiz actions & exports
    expect(AI_GUIDE_TEXT).toContain('ציונים');
    expect(AI_GUIDE_TEXT).toContain('התאמת שאלות / ביטול שאלה');
    expect(AI_GUIDE_TEXT).toContain('ביטול שאלה');
    expect(AI_GUIDE_TEXT).toContain('ניקוד מלא לכולם');
    expect(AI_GUIDE_TEXT).toContain('ניתוח שאלות ומסיחים');
    expect(AI_GUIDE_TEXT).toContain('שנה שם בוחן');
    expect(AI_GUIDE_TEXT).toContain('העבר לארכיון');
    expect(AI_GUIDE_TEXT).toContain('שחזר מארכיון');
    expect(AI_GUIDE_TEXT).toContain('צור כיתה מבוחן זה');
    expect(AI_GUIDE_TEXT).toContain('ייצוא למשו״ב');
    expect(AI_GUIDE_TEXT).toContain('CSV לאקסל');

    // Classes & Settings/Backup
    expect(AI_GUIDE_TEXT).toContain('כיתות');
    expect(AI_GUIDE_TEXT).toContain('הגדרות וגיבוי');
    expect(AI_GUIDE_TEXT).toContain('ייצוא גיבוי (JSON)');
    expect(AI_GUIDE_TEXT).toContain('ייבוא מקובץ (JSON)');

    // Closing prompt to initiate AI conversation
    expect(AI_GUIDE_TEXT).toContain('עכשיו אמור לי שאתה מוכן');
  });
});

describe('copyTextToClipboard helper', () => {
  it('uses navigator.clipboard.writeText when available and skips DOM fallback', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const { doc, execCommand } = createMockDocument(true);

    const result = await copyTextToClipboard('שלום עולם', {
      clipboard: { writeText },
      doc,
    });

    expect(result).toBe(true);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('שלום עולם');
    expect(execCommand).not.toHaveBeenCalled();
  });

  it('falls back to execCommand when clipboard API is unavailable', async () => {
    const { doc, appended, removed, execCommand } = createMockDocument(true);

    const result = await copyTextToClipboard('טקסט להעתקה', {
      clipboard: null,
      doc,
    });

    expect(result).toBe(true);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(appended).toHaveLength(1);
    expect(appended[0]?.value).toBe('טקסט להעתקה');
    expect(removed).toHaveLength(1);
    expect(removed[0]).toBe(appended[0]);
  });

  it('falls back to execCommand when clipboard.writeText rejects', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    const { doc, appended, removed, execCommand } = createMockDocument(true);

    const result = await copyTextToClipboard(AI_GUIDE_TEXT, {
      clipboard: { writeText },
      doc,
    });

    expect(result).toBe(true);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(appended[0]?.value).toBe(AI_GUIDE_TEXT);
    expect(removed).toHaveLength(1);
  });

  it('returns false and cleans up DOM node when both clipboard API and execCommand fail', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('Blocked'));
    const { doc, appended, removed } = createMockDocument(false);

    const resultFalse = await copyTextToClipboard('abc', {
      clipboard: { writeText },
      doc,
    });
    expect(resultFalse).toBe(false);
    expect(appended).toHaveLength(1);
    expect(removed).toHaveLength(1);

    const throwing = createMockDocument('throw');
    const resultThrow = await copyTextToClipboard('abc', {
      clipboard: null,
      doc: throwing.doc,
    });
    expect(resultThrow).toBe(false);
    expect(throwing.appended).toHaveLength(1);
    expect(throwing.removed).toHaveLength(1);

    const resultNoEnv = await copyTextToClipboard('abc', {
      clipboard: null,
      doc: null,
    });
    expect(resultNoEnv).toBe(false);
  });
});
