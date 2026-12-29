import {
  areAllWeightsOne,
  normalizeBonusIndices,
  normalizeQuestionWeights,
} from './scoring';
import { SHEET_LAYOUT } from './sheetLayout';
import { HEBREW_OPTIONS, type OptionIndex, type QrPayload } from './types';

/**
 * Stateless QR payload codec:
 * 1. Smart Google Drive / Docs / Slides / Sheets URL compaction (lossless for special params)
 * 2. Compact JSON { t, v, k, u? } -> UTF-8 bytes
 * 3. Optional deflate-raw compression (1-byte flag: 0x00 raw, 0x01 deflate-raw)
 * 4. Authenticated AES-128-GCM obfuscation (12B random IV + ciphertext + 16B tag)
 * 5. Base45 (RFC 9285) with "GR1:" prefix -> pure QR Alphanumeric Mode
 */

export const QR_PREFIX = 'GR1:';
const FLAG_RAW = 0x00;
const FLAG_DEFLATE_RAW = 0x01;
const IV_LENGTH_BYTES = 12;

/**
 * Embedded 128-bit obfuscation key for stateless client-side scrambling.
 * Prevents students scanning the QR with a regular phone camera from seeing answers.
 */
const APP_OBFUSCATION_KEY_BYTES = new Uint8Array([
  0x47, 0x72, 0x61, 0x64, 0x65, 0x72, 0x4f, 0x4d,
  0x52, 0x2d, 0x48, 0x65, 0x62, 0x51, 0x52, 0x31,
]);

// RFC 9285 Base45 alphabet (exact subset of QR Alphanumeric Mode)
const BASE45_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const BASE45_DECODE_MAP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE45_ALPHABET.length; i++) {
  BASE45_DECODE_MAP[BASE45_ALPHABET.charCodeAt(i)] = i;
}

export function encodeBase45(data: Uint8Array): string {
  const out: string[] = [];
  for (let i = 0; i < data.length; i += 2) {
    const a = data[i]!;
    if (i + 1 < data.length) {
      const b = data[i + 1]!;
      const x = a * 256 + b;
      const e = Math.floor(x / (45 * 45));
      const rem = x % (45 * 45);
      const d = Math.floor(rem / 45);
      const c = rem % 45;
      out.push(BASE45_ALPHABET[c]!, BASE45_ALPHABET[d]!, BASE45_ALPHABET[e]!);
    } else {
      const d = Math.floor(a / 45);
      const c = a % 45;
      out.push(BASE45_ALPHABET[c]!, BASE45_ALPHABET[d]!);
    }
  }
  return out.join('');
}

export function decodeBase45(input: string): Uint8Array {
  if (input.length % 3 === 1) {
    throw new Error('אורך Base45 לא תקין.');
  }

  const out: number[] = [];
  for (let i = 0; i < input.length; i += 3) {
    const cCode = input.charCodeAt(i);
    const dCode = input.charCodeAt(i + 1);
    if (cCode >= 128 || dCode >= 128) {
      throw new Error('תו לא תקין ב-Base45.');
    }
    const c = BASE45_DECODE_MAP[cCode]!;
    const d = BASE45_DECODE_MAP[dCode]!;
    if (c < 0 || d < 0) {
      throw new Error('תו לא תקין ב-Base45.');
    }

    if (i + 2 < input.length) {
      const eCode = input.charCodeAt(i + 2);
      if (eCode >= 128) {
        throw new Error('תו לא תקין ב-Base45.');
      }
      const e = BASE45_DECODE_MAP[eCode]!;
      if (e < 0) {
        throw new Error('תו לא תקין ב-Base45.');
      }
      const x = c + d * 45 + e * 45 * 45;
      if (x > 0xffff) {
        throw new Error('גלישת ערך ב-Base45.');
      }
      out.push(x >> 8, x & 0xff);
    } else {
      const x = c + d * 45;
      if (x > 0xff) {
        throw new Error('גלישת ערך ב-Base45.');
      }
      out.push(x);
    }
  }

  return new Uint8Array(out);
}

const GOOGLE_ID_REGEX = /^[A-Za-z0-9_-]{10,128}$/;

/**
 * Validates that a URL uses strictly http: or https: (prevents javascript:/data: XSS).
 */
export function sanitizeExternalUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function hasOnlyHarmlessGoogleQueryParams(searchParams: URLSearchParams, allowedKeys: readonly string[]): boolean {
  for (const key of searchParams.keys()) {
    if (!allowedKeys.includes(key)) {
      return false;
    }
  }
  return true;
}

/**
 * Compacts standard Google Drive, Docs, Slides, and Sheets URLs into short prefix tokens:
 * - drive.google.com/file/d/<id>          -> gd:<id>
 * - drive.google.com/open?id=<id>         -> gd:<id>
 * - drive.google.com/drive/folders/<id>   -> gdf:<id>
 * - docs.google.com/document/d/<id>       -> gdoc:<id>
 * - docs.google.com/presentation/d/<id>   -> gslides:<id>
 * - docs.google.com/spreadsheets/d/<id>   -> gsheets:<id>
 *
 * URLs with special query params (e.g. resourcekey, gid) or hash fragments are left intact.
 */
export function compactQuizUrl(rawUrl: string): string {
  const sanitized = sanitizeExternalUrl(rawUrl);
  if (!sanitized) {
    throw new Error('קישור המבחן אינו תקין — יש להזין כתובת http:// או https:// תקינה.');
  }

  const parsed = new URL(sanitized);
  // Preserve any fragment (#slide=..., #gid=...) by skipping compaction
  if (parsed.hash && parsed.hash.length > 1) {
    return sanitized;
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;

  if (host === 'drive.google.com') {
    // https://drive.google.com/file/d/<ID>(/view|/edit|/preview)?
    const fileMatch = path.match(/^\/(?:u\/\d+\/)?file\/d\/([A-Za-z0-9_-]{10,128})(?:\/(?:view|edit|preview))?\/?$/);
    if (fileMatch?.[1] && hasOnlyHarmlessGoogleQueryParams(parsed.searchParams, ['usp'])) {
      return `gd:${fileMatch[1]}`;
    }

    // https://drive.google.com/open?id=<ID>
    if (path === '/open' || path === '/open/') {
      const id = parsed.searchParams.get('id');
      if (id && GOOGLE_ID_REGEX.test(id) && hasOnlyHarmlessGoogleQueryParams(parsed.searchParams, ['id', 'usp'])) {
        return `gd:${id}`;
      }
    }

    // https://drive.google.com/drive(/u/0)?/folders/<ID>
    const folderMatch = path.match(/^\/drive(?:\/u\/\d+)?\/folders\/([A-Za-z0-9_-]{10,128})\/?$/);
    if (folderMatch?.[1] && hasOnlyHarmlessGoogleQueryParams(parsed.searchParams, ['usp'])) {
      return `gdf:${folderMatch[1]}`;
    }
  }

  if (host === 'docs.google.com') {
    if (!hasOnlyHarmlessGoogleQueryParams(parsed.searchParams, ['usp'])) {
      return sanitized;
    }

    const docMatch = path.match(/^\/document(?:\/u\/\d+)?\/d\/([A-Za-z0-9_-]{10,128})(?:\/(?:edit|view|preview))?\/?$/);
    if (docMatch?.[1]) {
      return `gdoc:${docMatch[1]}`;
    }

    const slidesMatch = path.match(/^\/presentation(?:\/u\/\d+)?\/d\/([A-Za-z0-9_-]{10,128})(?:\/(?:edit|view|preview|present))?\/?$/);
    if (slidesMatch?.[1]) {
      return `gslides:${slidesMatch[1]}`;
    }

    const sheetsMatch = path.match(/^\/spreadsheets(?:\/u\/\d+)?\/d\/([A-Za-z0-9_-]{10,128})(?:\/(?:edit|view|preview))?\/?$/);
    if (sheetsMatch?.[1]) {
      return `gsheets:${sheetsMatch[1]}`;
    }
  }

  return sanitized;
}

/**
 * Expands compact Google URL tokens back to canonical https:// URLs,
 * and validates any URL strictly against http: / https:.
 */
export function expandQuizUrl(storedUrl: string): string | undefined {
  const trimmed = storedUrl.trim();
  if (!trimmed) return undefined;

  const compactMatch = trimmed.match(/^(gd|gdf|gdoc|gslides|gsheets):([A-Za-z0-9_-]{10,128})$/);
  if (compactMatch) {
    const [, prefix, id] = compactMatch;
    if (!id || !GOOGLE_ID_REGEX.test(id)) return undefined;
    switch (prefix) {
      case 'gd':
        return `https://drive.google.com/file/d/${id}/view`;
      case 'gdf':
        return `https://drive.google.com/drive/folders/${id}`;
      case 'gdoc':
        return `https://docs.google.com/document/d/${id}/edit`;
      case 'gslides':
        return `https://docs.google.com/presentation/d/${id}/edit`;
      case 'gsheets':
        return `https://docs.google.com/spreadsheets/d/${id}/edit`;
      default:
        return undefined;
    }
  }

  return sanitizeExternalUrl(trimmed) ?? undefined;
}

let cachedCryptoKeyPromise: Promise<CryptoKey> | null = null;

function getCryptoKey(): Promise<CryptoKey> {
  if (!cachedCryptoKeyPromise) {
    cachedCryptoKeyPromise = globalThis.crypto.subtle.importKey(
      'raw',
      APP_OBFUSCATION_KEY_BYTES,
      { name: 'AES-GCM' },
      false,
      ['encrypt', 'decrypt']
    );
  }
  return cachedCryptoKeyPromise;
}

async function readStreamToUint8Array(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function tryDeflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    // Start reading before writing/closing to avoid backpressure deadlock in Chromium
    const readPromise = readStreamToUint8Array(cs.readable);
    await writer.write(copy);
    await writer.close();
    return await readPromise;
  } catch {
    return null;
  }
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('הדפדפן אינו תומך בפריסת נתוני QR דחוסים.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  // Start reading before writing/closing to avoid backpressure deadlock in Chromium
  const readPromise = readStreamToUint8Array(ds.readable);
  await writer.write(copy);
  await writer.close();
  return await readPromise;
}

export interface EncodedQrResult {
  qrText: string;
  rawJsonBytes: number;
  wireBytes: number;
  wasCompressed: boolean;
  compactedUrl?: string;
  compactedUrls?: string[];
}

export const MAX_STUDENT_NAME_LENGTH = 60;
export const MAX_STUDENT_ID_LENGTH = 15;
export const MIN_MULTI_VERSIONS = 2;
export const MAX_MULTI_VERSIONS = 4;

const COMPACT_KEY_REGEX = /^[0-3]{1,30}$/;
const ASCII_DIGITS_ID_REGEX = new RegExp(`^\\d{1,${MAX_STUDENT_ID_LENGTH}}$`);

export function isMultiVersionPayload(payload: Pick<QrPayload, 'ks'>): boolean {
  return Array.isArray(payload.ks) && payload.ks.length >= MIN_MULTI_VERSIONS;
}

export function getVersionLabel(versionIndex: OptionIndex): string {
  return `טור ${HEBREW_OPTIONS[versionIndex]}`;
}

export function getMultiVersionSummaryLabel(versionCount: number): string {
  const clamped = Math.max(MIN_MULTI_VERSIONS, Math.min(MAX_MULTI_VERSIONS, versionCount));
  const lastLetter = HEBREW_OPTIONS[(clamped - 1) as OptionIndex];
  return `טורים א–${lastLetter}`;
}

export function getPayloadVersionCount(payload: Pick<QrPayload, 'ks'>): number {
  return isMultiVersionPayload(payload) ? payload.ks!.length : 1;
}

export function getPayloadQuestionCount(payload: Pick<QrPayload, 'k' | 'ks'>): number {
  if (isMultiVersionPayload(payload)) {
    return payload.ks![0]?.length ?? 0;
  }
  return payload.k?.length ?? 0;
}

export function getPayloadKeyForVersion(
  payload: Pick<QrPayload, 'k' | 'ks'>,
  versionIndex: OptionIndex | null
): string | undefined {
  if (isMultiVersionPayload(payload)) {
    if (versionIndex === null || versionIndex < 0 || versionIndex >= payload.ks!.length) {
      return undefined;
    }
    return payload.ks![versionIndex];
  }
  return payload.k;
}

export function getPayloadUrlForVersion(
  payload: Pick<QrPayload, 'u' | 'us' | 'ks'>,
  versionIndex: OptionIndex | null
): string | undefined {
  if (isMultiVersionPayload(payload)) {
    if (versionIndex === null || !payload.us || versionIndex >= payload.us.length) {
      return undefined;
    }
    const raw = payload.us[versionIndex]?.trim();
    return raw ? raw : undefined;
  }
  return payload.u?.trim() || undefined;
}

export function sanitizeQrStudentName(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const collapsed = raw.trim().replace(/\s+/g, ' ');
  if (!collapsed) return undefined;
  return collapsed.slice(0, MAX_STUDENT_NAME_LENGTH);
}

/**
 * Sanitizes a student ID (ת.ז.) to strictly ASCII digits while preserving leading zeros
 * (e.g. "034567891" -> "034567891", "034-567-891" -> "034567891").
 * Returns undefined for empty or non-numeric inputs.
 */
export function sanitizeQrStudentId(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().replace(/^'+/, '').replace(/[\s-]+/g, '');
  if (!cleaned || !ASCII_DIGITS_ID_REGEX.test(cleaned)) {
    return undefined;
  }
  return cleaned;
}

export async function encodeQrPayload(payload: QrPayload): Promise<EncodedQrResult> {
  const title = payload.t.trim();
  if (!title) {
    throw new Error('יש להזין כותרת למבחן.');
  }

  let wireObj: QrPayload;

  if (Array.isArray(payload.ks) && payload.ks.length > 0) {
    if (payload.ks.length < MIN_MULTI_VERSIONS || payload.ks.length > MAX_MULTI_VERSIONS) {
      throw new Error(
        `במבחן רב-טורי יש להגדיר בין ${MIN_MULTI_VERSIONS} ל-${MAX_MULTI_VERSIONS} טורים.`
      );
    }

    const cleanedKeys = payload.ks.map((k) => k.trim());
    const expectedLen = cleanedKeys[0]!.length;
    for (const key of cleanedKeys) {
      if (!COMPACT_KEY_REGEX.test(key) || key.length > SHEET_LAYOUT.maxQuestions) {
        throw new Error(`מפתח התשובות חייב להכיל 1 עד ${SHEET_LAYOUT.maxQuestions} תשובות תקינות.`);
      }
      if (key.length !== expectedLen) {
        throw new Error('לכל הטורים במבחן חייב להיות אותו מספר שאלות.');
      }
    }

    wireObj = {
      t: title,
      ks: cleanedKeys,
    };
  } else {
    const version = (payload.v ?? '').trim();
    const key = (payload.k ?? '').trim();

    if (!COMPACT_KEY_REGEX.test(key) || key.length > SHEET_LAYOUT.maxQuestions) {
      throw new Error(`מפתח התשובות חייב להכיל 1 עד ${SHEET_LAYOUT.maxQuestions} תשובות תקינות.`);
    }

    wireObj = {
      t: title,
      v: version,
      k: key,
    };
  }

  const studentName = sanitizeQrStudentName(payload.s);
  if (studentName) {
    wireObj.s = studentName;
  }

  const studentId = sanitizeQrStudentId(payload.id);
  if (studentId) {
    wireObj.id = studentId;
  }

  const questionCount = getPayloadQuestionCount(wireObj);
  if (payload.w !== undefined) {
    const normalizedWeights = normalizeQuestionWeights(payload.w, questionCount);
    if (normalizedWeights && !areAllWeightsOne(normalizedWeights)) {
      wireObj.w = normalizedWeights;
    }
  }
  if (payload.b !== undefined) {
    const normalizedBonus = normalizeBonusIndices(payload.b, questionCount);
    if (normalizedBonus && normalizedBonus.length > 0) {
      wireObj.b = normalizedBonus;
    }
  }

  const jsonBytes = new TextEncoder().encode(JSON.stringify(wireObj));
  const compressed = await tryDeflateRaw(jsonBytes);

  const useCompressed = compressed !== null && compressed.byteLength < jsonBytes.byteLength;
  const bodyBytes = useCompressed ? compressed : jsonBytes;

  const plaintext = new Uint8Array(1 + bodyBytes.byteLength);
  plaintext[0] = useCompressed ? FLAG_DEFLATE_RAW : FLAG_RAW;
  plaintext.set(bodyBytes, 1);

  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_LENGTH_BYTES));
  const cryptoKey = await getCryptoKey();
  const ciphertextBuffer = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    plaintext
  );
  const ciphertext = new Uint8Array(ciphertextBuffer);

  const wire = new Uint8Array(iv.byteLength + ciphertext.byteLength);
  wire.set(iv, 0);
  wire.set(ciphertext, iv.byteLength);

  const qrText = QR_PREFIX + encodeBase45(wire);

  return {
    qrText,
    rawJsonBytes: jsonBytes.byteLength,
    wireBytes: wire.byteLength,
    wasCompressed: useCompressed,
  };
}

export async function decodeQrPayload(qrText: string): Promise<QrPayload> {
  const trimmed = qrText.trim();
  if (!trimmed.startsWith(QR_PREFIX)) {
    throw new Error('קוד ה-QR אינו שייך למערכת בדיקת המבחנים.');
  }

  const wire = decodeBase45(trimmed.slice(QR_PREFIX.length));
  if (wire.byteLength <= IV_LENGTH_BYTES + 16) {
    throw new Error('קוד ה-QR פגום או חלקי.');
  }

  const iv = wire.slice(0, IV_LENGTH_BYTES);
  const ciphertext = wire.slice(IV_LENGTH_BYTES);

  let plaintext: Uint8Array;
  try {
    const cryptoKey = await getCryptoKey();
    const decrypted = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      cryptoKey,
      ciphertext
    );
    plaintext = new Uint8Array(decrypted);
  } catch {
    throw new Error('פענוח קוד ה-QR נכשל — הקוד פגום או לא תקין.');
  }

  if (plaintext.byteLength < 2) {
    throw new Error('תוכן קוד ה-QR ריק או לא תקין.');
  }

  const flag = plaintext[0];
  const body = plaintext.slice(1);
  let jsonBytes: Uint8Array;
  if (flag === FLAG_RAW) {
    jsonBytes = body;
  } else if (flag === FLAG_DEFLATE_RAW) {
    jsonBytes = await inflateRaw(body);
  } else {
    throw new Error('גרסת דחיסת QR אינה נתמכת.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(jsonBytes));
  } catch {
    throw new Error('מבנה הנתונים בקוד ה-QR אינו תקין.');
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('מבנה הנתונים בקוד ה-QR אינו תקין.');
  }

  const obj = parsed as Record<string, unknown>;
  if (typeof obj.t !== 'string' || !obj.t.trim()) {
    throw new Error('חסרים שדות חובה בקוד ה-QR.');
  }

  let result: QrPayload;

  if (Array.isArray(obj.ks)) {
    if (obj.ks.length < MIN_MULTI_VERSIONS || obj.ks.length > MAX_MULTI_VERSIONS) {
      throw new Error('מספר הטורים בקוד ה-QR אינו תקין.');
    }
    const keys: string[] = [];
    let expectedLen: number | null = null;
    for (const item of obj.ks) {
      if (
        typeof item !== 'string' ||
        !COMPACT_KEY_REGEX.test(item) ||
        item.length > SHEET_LAYOUT.maxQuestions
      ) {
        throw new Error('מפתח התשובות בקוד ה-QR אינו תקין.');
      }
      if (expectedLen === null) {
        expectedLen = item.length;
      } else if (item.length !== expectedLen) {
        throw new Error('אורך מפתחות התשובות בקוד ה-QR אינו תואם בין הטורים.');
      }
      keys.push(item);
    }

    result = {
      t: obj.t,
      ks: keys,
    };

    if (Array.isArray(obj.us)) {
      const expandedUrls: string[] = [];
      const limit = Math.min(obj.us.length, keys.length);
      for (let i = 0; i < limit; i++) {
        const rawEntry = obj.us[i];
        if (typeof rawEntry === 'string' && rawEntry.trim().length > 0) {
          expandedUrls.push(expandQuizUrl(rawEntry) ?? '');
        } else {
          expandedUrls.push('');
        }
      }
      while (expandedUrls.length > 0 && expandedUrls[expandedUrls.length - 1] === '') {
        expandedUrls.pop();
      }
      if (expandedUrls.length > 0) {
        result.us = expandedUrls;
      }
    }
  } else {
    if (typeof obj.k !== 'string' || (obj.v !== undefined && typeof obj.v !== 'string')) {
      throw new Error('חסרים שדות חובה בקוד ה-QR.');
    }
    if (!COMPACT_KEY_REGEX.test(obj.k) || obj.k.length > SHEET_LAYOUT.maxQuestions) {
      throw new Error('מפתח התשובות בקוד ה-QR אינו תקין.');
    }

    result = {
      t: obj.t,
      v: typeof obj.v === 'string' ? obj.v : '',
      k: obj.k,
    };

    if (typeof obj.u === 'string' && obj.u.trim().length > 0) {
      const expanded = expandQuizUrl(obj.u);
      if (expanded) {
        result.u = expanded;
      }
    }
  }

  if (typeof obj.s === 'string') {
    const studentName = sanitizeQrStudentName(obj.s);
    if (studentName) {
      result.s = studentName;
    }
  }

  if (typeof obj.id === 'string') {
    const studentId = sanitizeQrStudentId(obj.id);
    if (studentId) {
      result.id = studentId;
    }
  }

  const questionCount = getPayloadQuestionCount(result);
  if (obj.w !== undefined) {
    const normalizedWeights = normalizeQuestionWeights(obj.w as readonly unknown[], questionCount);
    if (normalizedWeights && !areAllWeightsOne(normalizedWeights)) {
      result.w = normalizedWeights;
    }
  }
  if (obj.b !== undefined) {
    const normalizedBonus = normalizeBonusIndices(obj.b as readonly unknown[], questionCount);
    if (normalizedBonus && normalizedBonus.length > 0) {
      result.b = normalizedBonus;
    }
  }

  return result;
}
