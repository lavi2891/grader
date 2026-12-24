import { SHEET_LAYOUT } from './sheetLayout';
import { HEBREW_OPTIONS, type HebrewOption, type OptionIndex } from './types';

export interface ParseAnswerKeySuccess {
  ok: true;
  answers: OptionIndex[];
  compactKey: string;
  formatted: string;
}

export interface ParseAnswerKeyError {
  ok: false;
  errorHe: string;
}

export type ParseAnswerKeyResult = ParseAnswerKeySuccess | ParseAnswerKeyError;

const HEBREW_CHAR_TO_INDEX: Record<string, OptionIndex> = {
  'א': 0,
  'ב': 1,
  'ג': 2,
  'ד': 3,
};

export function optionIndexToHebrew(index: OptionIndex): HebrewOption {
  return HEBREW_OPTIONS[index];
}

export function hebrewToOptionIndex(char: string): OptionIndex | null {
  const found = HEBREW_CHAR_TO_INDEX[char];
  return found === undefined ? null : found;
}

export function answersToCompactKey(answers: readonly OptionIndex[]): string {
  return answers.join('');
}

export function compactKeyToAnswers(compactKey: string): OptionIndex[] {
  if (!/^[0-3]{1,30}$/.test(compactKey) || compactKey.length > SHEET_LAYOUT.maxQuestions) {
    throw new Error('מפתח התשובות בקוד ה-QR אינו תקין.');
  }
  return Array.from(compactKey, (ch) => Number(ch) as OptionIndex);
}

export function formatAnswerKey(answers: readonly OptionIndex[]): string {
  return answers.map((opt, idx) => `${idx + 1}${HEBREW_OPTIONS[opt]}`).join(', ');
}

/**
 * Parses flexible Hebrew answer key formats entered by teachers:
 * - Numbered: "1א, 2ב, 3ג, 4ד", "1. א\n2. ב", "1) א  2) ב", "1 - א, 2: ב"
 * - Unnumbered sequential: "א, ב, ג, ד" or "אבגד"
 */
export function parseHebrewAnswerKey(rawInput: string): ParseAnswerKeyResult {
  const cleaned = rawInput.trim();
  if (!cleaned) {
    return {
      ok: false,
      errorHe: 'יש להזין לפחות תשובה אחת (לדוגמה: 1א, 2ב, 3ג, 4ד).',
    };
  }

  // Strip invisible bidi control characters that copy-paste often introduces in RTL text
  const normalized = cleaned.replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '');

  const hasDigits = /\d/.test(normalized);

  if (!hasDigits) {
    // Unnumbered mode: allow only א, ב, ג, ד plus common delimiters (whitespace, commas, semicolons, slashes, dots, dashes)
    const strippedDelimiters = normalized.replace(/[\s,;./\-|]+/g, '');
    if (!strippedDelimiters) {
      return {
        ok: false,
        errorHe: 'לא נמצאו תשובות תקינות. יש להשתמש באותיות א, ב, ג, ד בלבד.',
      };
    }

    const answers: OptionIndex[] = [];
    for (const ch of strippedDelimiters) {
      const idx = hebrewToOptionIndex(ch);
      if (idx === null) {
        return {
          ok: false,
          errorHe: `תו לא תקין "${ch}" — יש להשתמש באותיות א, ב, ג, ד בלבד.`,
        };
      }
      answers.push(idx);
    }

    if (answers.length > SHEET_LAYOUT.maxQuestions) {
      return {
        ok: false,
        errorHe: `ניתן להגדיר עד ${SHEET_LAYOUT.maxQuestions} שאלות בדף A4 (הוזנו ${answers.length}).`,
      };
    }

    return {
      ok: true,
      answers,
      compactKey: answersToCompactKey(answers),
      formatted: formatAnswerKey(answers),
    };
  }

  // Numbered mode: match pairs like "1א", "1. א", "1) א", "1 - א", "1: א", or reversed RTL paste "א 1"
  const tokenRegex = /(\d+)\s*[.):\-–—]?\s*([א-תA-Za-z])|([א-תA-Za-z])\s*[.):\-–—]?\s*(\d+)/g;
  const byNumber = new Map<number, OptionIndex>();
  let leftover = normalized;

  for (const match of normalized.matchAll(tokenRegex)) {
    const numStr = match[1] ?? match[4];
    const letter = match[2] ?? match[3];
    if (!numStr || !letter) continue;

    const qNum = Number.parseInt(numStr, 10);
    if (!Number.isFinite(qNum) || qNum < 1 || qNum > SHEET_LAYOUT.maxQuestions) {
      return {
        ok: false,
        errorHe: `מספר שאלה לא תקין (${numStr}) — יש להזין שאלות בין 1 ל-${SHEET_LAYOUT.maxQuestions}.`,
      };
    }

    const optIdx = hebrewToOptionIndex(letter);
    if (optIdx === null) {
      return {
        ok: false,
        errorHe: `תשובה לא תקינה לשאלה ${qNum} ("${letter}") — יש להשתמש באותיות א, ב, ג, ד בלבד.`,
      };
    }

    if (byNumber.has(qNum)) {
      return {
        ok: false,
        errorHe: `שאלה ${qNum} מופיעה יותר מפעם אחת במפתח התשובות.`,
      };
    }

    byNumber.set(qNum, optIdx);
    leftover = leftover.replace(match[0], ' ');
  }

  // Ensure no unrecognized garbage remained outside delimiters
  const stray = leftover.replace(/[\s,;.|/\-–—()[\]:]+/g, '');
  if (stray.length > 0) {
    return {
      ok: false,
      errorHe: `לא ניתן לפענח חלק ממפתח התשובות ("${stray.slice(0, 12)}"). דוגמה תקינה: 1א, 2ב, 3ג, 4ד.`,
    };
  }

  if (byNumber.size === 0) {
    return {
      ok: false,
      errorHe: 'לא נמצאו תשובות תקינות. דוגמה תקינה: 1א, 2ב, 3ג, 4ד.',
    };
  }

  const maxQ = Math.max(...byNumber.keys());
  const answers: OptionIndex[] = [];
  for (let q = 1; q <= maxQ; q++) {
    const ans = byNumber.get(q);
    if (ans === undefined) {
      return {
        ok: false,
        errorHe: `חסרה תשובה לשאלה ${q} (נמצאו שאלות עד ${maxQ}).`,
      };
    }
    answers.push(ans);
  }

  return {
    ok: true,
    answers,
    compactKey: answersToCompactKey(answers),
    formatted: formatAnswerKey(answers),
  };
}
