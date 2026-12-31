import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { DetailedGuidePage } from '../components/DetailedGuidePage';
import { NewQuizFab } from '../components/NewQuizFab';
import { OnboardingModal } from '../components/OnboardingModal';
import { AI_GUIDE_TEXT } from '../help/aiGuideText';
import {
  copyTextToClipboard,
  type DocumentCopyLike,
  type FallbackTextareaLike,
} from '../help/clipboard';
import { copyAiGuidePrompt, createOnboardingFlowActions } from '../help/helpFlow';
import {
  GUIDE_SECTION_MEDIA,
  ONBOARDING_MEDIA_CONFIG,
  resolveGuideSectionScreenshots,
  resolveOnboardingMedia,
} from '../help/onboardingMedia';
import {
  ONBOARDING_SEEN_KEY,
  applyOnboardingDismissPreference,
  loadOnboardingSeen,
  markOnboardingSeen,
  saveOnboardingSeen,
} from '../help/onboardingStorage';
import { buildHashRoute, parseHashRoute } from '../shared/hashRouter';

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

describe('Onboarding flow actions (CTA, switch to full-page Detailed Guide, and opt-out)', () => {
  it('handles "+ בוחן חדש": closes onboarding, navigates to generator, and persists only when checked', () => {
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

  it('handles "למדריך המפורט ←" navigating to full-page Detailed Guide (#/guide) and returning cleanly', () => {
    const storage = createMockStorage();
    let currentView = parseHashRoute('#/scan').view;
    let onboardingVisible = true;
    const historyStack: string[] = ['#/scan'];

    const actions = createOnboardingFlowActions({
      closeOnboarding: () => {
        onboardingVisible = false;
      },
      navigateToGenerator: () => {
        currentView = 'generate';
        historyStack.push(buildHashRoute('generate'));
      },
      openDetailedGuide: () => {
        currentView = 'guide';
        historyStack.push(buildHashRoute('guide'));
      },
      storage,
    });

    actions.openDetailedGuide(false);
    expect(onboardingVisible).toBe(false);
    expect(currentView).toBe('guide');
    expect(historyStack).toEqual(['#/scan', '#/guide']);
    expect(loadOnboardingSeen(storage)).toBe(false);

    // Simulating "← חזרה לאפליקציה" / browser Back returns cleanly to previous route
    historyStack.pop();
    currentView = parseHashRoute(historyStack[historyStack.length - 1] ?? '#/').view;
    expect(currentView).toBe('scan');

    // Re-opening onboarding and switching with "אל תציג שוב" checked persists dismissal
    actions.openDetailedGuide(true);
    expect(currentView).toBe('guide');
    expect(loadOnboardingSeen(storage)).toBe(true);
  });

  it('copies AI_GUIDE_TEXT via shared copyAiGuidePrompt used by DetailedGuidePage and quick-paste helper', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const copiedState = await copyAiGuidePrompt({ clipboard: { writeText }, doc: null });
    expect(copiedState).toBe('copied');
    expect(writeText).toHaveBeenCalledWith(AI_GUIDE_TEXT);

    const failedState = await copyAiGuidePrompt({ clipboard: null, doc: null });
    expect(failedState).toBe('failed');
  });
});

describe('OnboardingModal copy, home indigo FAB, header ? trigger, and DetailedGuidePage rendering', () => {
  it('renders simplified marketing copy without AI copy button, uses indigo "+ בוחן חדש" CTA, and hides empty media slot', () => {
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

    // Updated marketing headline & subheadline (jargon-free)
    expect(html).toContain('בדיקת בחנים אמריקאיים תוך שתי דקות.');
    expect(html).toContain('ללא צורך בהרשמה. מגדירים בוחן חדש, סורקים מהפלאפון ומקבלים ציונים.');
    expect(html).not.toContain('מחוון');

    // Updated 3-step strip
    expect(html).toContain('מגדירים בוחן חדש');
    expect(html).toContain('ומדפיסים דפי תשובות');
    expect(html).toContain('סורקים מהפלאפון');
    expect(html).toContain('סריקה מהירה של הכיתה');
    expect(html).toContain('מקבלים ציונים');
    expect(html).toContain('וניתוח שאלות במקום');

    // Single prominent indigo primary CTA, no AI copy button
    expect(html).toContain('+ בוחן חדש');
    expect(html).toContain('bg-indigo-600');
    expect(html).toContain('hover:bg-indigo-700');
    expect(html).toContain('active:bg-indigo-800');
    expect(html).toContain('shadow-md shadow-indigo-600/20');
    expect(html).not.toContain('bg-purple-');
    expect(html).not.toContain('העתק הנחיות לבניית בוחן ב-AI');
    expect(html).not.toContain('התחל לבנות מחוון');

    // Discreet guide link & opt-out checkbox
    expect(html).toContain('למדריך המפורט ←');
    expect(html).toContain('אל תציג שוב');

    // Subtle bottom disclaimer
    expect(html).toContain(
      'המידע נשמר על המכשיר בלבד. את הבוחן עצמו ניתן להכין בכל כלי שנוח לכם (Word, PDF או AI).'
    );

    // Empty media slot renders nothing
    expect(html).not.toContain('הדגמה והצצה למסכים');
    expect(html).not.toContain('<img');
  });

  it('wires App header ? / עזרה button to OnboardingModal, replaces מחוון labels, and renders indigo home FAB', () => {
    const appHtml = renderToStaticMarkup(createElement(App));

    // Header ? / עזרה button points to quick-start OnboardingModal
    expect(appHtml).toContain('aria-label="עזרה והתחלה מהירה"');
    expect(appHtml).toContain('>עזרה<');
    // First-visit OnboardingModal opens with updated marketing headline & no AI button
    expect(appHtml).toContain('בדיקת בחנים אמריקאיים תוך שתי דקות.');
    expect(appHtml).not.toContain('העתק הנחיות לבניית בוחן ב-AI');
    // Detailed guide is no longer a modal overlay
    expect(appHtml).not.toContain('id="detailed-guide-title"');

    // Home screen uses clear "בוחן חדש" terminology instead of "מחוון"
    expect(appHtml).toContain('בוחן חדש');
    expect(appHtml).not.toContain('בניית מחוון');
    expect(appHtml).not.toContain('מחוון');

    // Prominent indigo quick-action FAB renders on the main home screen
    expect(appHtml).toContain('data-testid="home-new-quiz-fab"');
    expect(appHtml).toContain('aria-label="+ בוחן חדש"');
    expect(appHtml).toContain('bg-indigo-600');
    expect(appHtml).not.toContain('bg-purple-');
  });

  it('NewQuizFab renders indigo RTL bottom-left floating button with + icon and invokes navigation callback', () => {
    let currentRoute = buildHashRoute('home');
    const onClick = vi.fn(() => {
      currentRoute = buildHashRoute('generate');
    });

    const element = NewQuizFab({ onClick });
    const html = renderToStaticMarkup(element);

    expect(html).toContain('data-testid="home-new-quiz-fab"');
    expect(html).toContain('aria-label="+ בוחן חדש"');
    expect(html).toContain('bg-indigo-600');
    expect(html).toContain('hover:bg-indigo-700');
    expect(html).toContain('active:bg-indigo-800');
    expect(html).toContain('shadow-md shadow-indigo-600/20');
    expect(html).not.toContain('bg-purple-');
    expect(html).toContain('בוחן חדש');
    expect(html).toContain('<svg');
    expect(html).toContain('safe-area-inset-bottom');
    expect(html).toContain('no-print');

    // Clicking FAB navigates directly to quiz creation
    element.props.onClick();
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(parseHashRoute(currentRoute).view).toBe('generate');
  });

  it('uses "בוחן חדש" in top nav and hides home FAB when viewing non-home routes', () => {
    const originalWindow = (globalThis as { window?: unknown }).window;
    try {
      (globalThis as { window?: unknown }).window = {
        location: { hash: '#/scan', href: 'https://example.test/#/scan' },
        history: { state: null, replaceState: vi.fn(), pushState: vi.fn(), back: vi.fn() },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        scrollTo: vi.fn(),
      };

      const scanViewHtml = renderToStaticMarkup(createElement(App));
      expect(scanViewHtml).toContain('aria-label="ניווט ראשי"');
      expect(scanViewHtml).toContain('בוחן חדש');
      expect(scanViewHtml).not.toContain('בניית מחוון');
      expect(scanViewHtml).not.toContain('data-testid="home-new-quiz-fab"');
    } finally {
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = originalWindow;
      }
    }
  });

  it('validates http/https demo URL, rejects unsafe protocols, and renders populated onboardingMedia cleanly', () => {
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

  it('renders DetailedGuidePage as a full-page view with back button, updated terminology, AI copy button, and optional screenshots', () => {
    // Default per-section media map is empty
    expect(resolveGuideSectionScreenshots('generate', GUIDE_SECTION_MEDIA)).toEqual([]);
    expect(resolveGuideSectionScreenshots('scan', GUIDE_SECTION_MEDIA)).toEqual([]);

    const emptyMediaHtml = renderToStaticMarkup(
      createElement(DetailedGuidePage, {
        onBack: () => {},
      })
    );

    // Full-page article (not a dialog overlay) with top & bottom return buttons
    expect(emptyMediaHtml).toContain('<article');
    expect(emptyMediaHtml).not.toContain('role="dialog"');
    expect(emptyMediaHtml).toContain('← חזרה לאפליקציה');
    expect(emptyMediaHtml).toContain('מדריך מפורט — סורק הבחנים (OMR)');

    // Complete tab walkthrough with updated terminology
    expect(emptyMediaHtml).toContain('בוחן חדש');
    expect(emptyMediaHtml).toContain('בוחן חדש לכיתה');
    expect(emptyMediaHtml).toContain('מפתח תשובות');
    expect(emptyMediaHtml).not.toContain('מחוון');
    expect(emptyMediaHtml).toContain('הדבקת מפתח טקסטואלי');
    expect(emptyMediaHtml).toContain('סריקה');
    expect(emptyMediaHtml).toContain('סריקה גמישה');
    expect(emptyMediaHtml).toContain('צלם עכשיו');
    expect(emptyMediaHtml).toContain('ציונים');
    expect(emptyMediaHtml).toContain('התאמת שאלות / ביטול שאלה');
    expect(emptyMediaHtml).toContain('ניתוח שאלות ומסיחים');
    expect(emptyMediaHtml).toContain('ייצוא למשו״ב');
    expect(emptyMediaHtml).toContain('כיתות');
    expect(emptyMediaHtml).toContain('הגדרות וגיבוי');
    expect(emptyMediaHtml).toContain('ייצוא גיבוי (JSON)');

    // AI guide copy button & preview toggle remain available in DetailedGuidePage
    expect(emptyMediaHtml).toContain('העתק מדריך ל-AI');
    expect(emptyMediaHtml).toContain('הצג את הטקסט המועתק');
    expect(emptyMediaHtml).toContain('המידע נשמר מקומית בלבד:');

    // No broken/empty images when unconfigured
    expect(emptyMediaHtml).not.toContain('<img');

    // Populated section screenshot slot renders cleanly
    const withMediaHtml = renderToStaticMarkup(
      createElement(DetailedGuidePage, {
        onBack: () => {},
        sectionMedia: {
          scan: [{ src: './guide/scan-step.png', alt: 'מסך סריקה', caption: 'סריקה מהירה' }],
        },
      })
    );
    expect(withMediaHtml).toContain('src="./guide/scan-step.png"');
    expect(withMediaHtml).toContain('סריקה מהירה');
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
