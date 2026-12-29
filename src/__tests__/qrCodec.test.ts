import QRCode from 'qrcode';
import { describe, expect, it } from 'vitest';
import {
  QR_PREFIX,
  compactQuizUrl,
  decodeBase45,
  decodeQrPayload,
  encodeBase45,
  encodeQrPayload,
  expandQuizUrl,
  getMultiVersionSummaryLabel,
  getPayloadKeyForVersion,
  getPayloadQuestionCount,
  getPayloadUrlForVersion,
  getPayloadVersionCount,
  getVersionLabel,
  isMultiVersionPayload,
  sanitizeExternalUrl,
} from '../shared/qrCodec';

describe('Base45 RFC 9285 codec', () => {
  it('round-trips empty, odd, even, and full byte range inputs using pure QR Alphanumeric chars', () => {
    const qrAlphanumeric = /^[0-9A-Z $%*+\-./:]*$/;
    const samples = [
      new Uint8Array([]),
      new Uint8Array([0]),
      new Uint8Array([255]),
      new Uint8Array([0, 255, 128]),
      Uint8Array.from({ length: 256 }, (_, i) => i),
    ];

    for (const sample of samples) {
      const encoded = encodeBase45(sample);
      expect(encoded).toMatch(qrAlphanumeric);
      expect(decodeBase45(encoded)).toEqual(sample);
    }
  });
});

describe('Smart Google URL compaction & expansion', () => {
  const sampleId = '1aBcDeFgHiJkLmNoPqRsTuVwXyZ012345';

  it('compacts and expands Google Drive file, open, and folder links', () => {
    expect(
      compactQuizUrl(`https://drive.google.com/file/d/${sampleId}/view?usp=sharing`)
    ).toBe(`gd:${sampleId}`);
    expect(compactQuizUrl(`https://drive.google.com/open?id=${sampleId}`)).toBe(`gd:${sampleId}`);
    expect(expandQuizUrl(`gd:${sampleId}`)).toBe(
      `https://drive.google.com/file/d/${sampleId}/view`
    );

    expect(
      compactQuizUrl(`https://drive.google.com/drive/folders/${sampleId}?usp=drive_link`)
    ).toBe(`gdf:${sampleId}`);
    expect(expandQuizUrl(`gdf:${sampleId}`)).toBe(
      `https://drive.google.com/drive/folders/${sampleId}`
    );
  });

  it('compacts and expands Google Docs, Slides, and Sheets links', () => {
    expect(
      compactQuizUrl(`https://docs.google.com/document/d/${sampleId}/edit?usp=sharing`)
    ).toBe(`gdoc:${sampleId}`);
    expect(expandQuizUrl(`gdoc:${sampleId}`)).toBe(
      `https://docs.google.com/document/d/${sampleId}/edit`
    );

    expect(
      compactQuizUrl(`https://docs.google.com/presentation/u/0/d/${sampleId}/edit?usp=sharing`)
    ).toBe(`gslides:${sampleId}`);
    expect(expandQuizUrl(`gslides:${sampleId}`)).toBe(
      `https://docs.google.com/presentation/d/${sampleId}/edit`
    );

    expect(
      compactQuizUrl(`https://docs.google.com/spreadsheets/d/${sampleId}/edit?usp=sharing`)
    ).toBe(`gsheets:${sampleId}`);
    expect(expandQuizUrl(`gsheets:${sampleId}`)).toBe(
      `https://docs.google.com/spreadsheets/d/${sampleId}/edit`
    );
  });

  it('leaves URLs with special parameters (resourcekey, gid) or fragments untouched', () => {
    const withResourceKey = `https://drive.google.com/file/d/${sampleId}/view?usp=sharing&resourcekey=0-abcdef`;
    expect(compactQuizUrl(withResourceKey)).toBe(withResourceKey);

    const withFragment = `https://docs.google.com/presentation/d/${sampleId}/edit#slide=id.p3`;
    expect(compactQuizUrl(withFragment)).toBe(withFragment);

    const nonGoogle = 'https://school.example.org/quizzes/math-2026.pdf';
    expect(compactQuizUrl(nonGoogle)).toBe(nonGoogle);
  });

  it('rejects javascript: and data: URLs to prevent XSS', () => {
    expect(sanitizeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeExternalUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(() => compactQuizUrl('javascript:alert(1)')).toThrow();
    expect(expandQuizUrl('javascript:alert(1)')).toBeUndefined();
    expect(expandQuizUrl('gd:../../evil')).toBeUndefined();
  });
});

describe('QR obfuscated payload codec', () => {
  it('encrypts, obfuscates, randomizes IV, omits URLs from QR, and round-trips Hebrew quiz metadata', async () => {
    const driveUrl =
      'https://drive.google.com/file/d/1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW/view?usp=sharing';
    const input = {
      t: 'מבחן במתמטיקה — כיתה ח׳',
      v: 'טור א',
      k: '012301230123012301230123012301', // 30 questions
      u: driveUrl,
    };

    const enc1 = await encodeQrPayload(input);
    const enc2 = await encodeQrPayload(input);

    expect(enc1.qrText.startsWith(QR_PREFIX)).toBe(true);
    expect(enc1.qrText).toMatch(/^[0-9A-Z $%*+\-./:]+$/);
    // Randomized IV produces different ciphertext each time
    expect(enc1.qrText).not.toBe(enc2.qrText);
    // Obfuscated: does not contain plain title, answers, or URL
    expect(enc1.qrText).not.toContain(input.k);
    expect(enc1.qrText).not.toContain('drive.google.com');

    const decoded = await decodeQrPayload(enc1.qrText);
    // Quiz URLs are strictly local app metadata and are never encoded into the QR
    expect(decoded).toEqual({
      t: input.t,
      v: input.v,
      k: input.k,
    });
    expect('u' in decoded).toBe(false);

    // Verify QR density stays compact (<= Version 8 at ECC M)
    const qr = QRCode.create(enc1.qrText, { errorCorrectionLevel: 'M' });
    expect(qr.version).toBeLessThanOrEqual(8);
  });

  it('rejects foreign or tampered QR codes cleanly', async () => {
    await expect(decodeQrPayload('https://example.com')).rejects.toThrow();

    const encoded = await encodeQrPayload({ t: 'בוחן', v: 'טור ב', k: '0123' });
    const lastChar = encoded.qrText.slice(-1);
    const flipped = lastChar === 'A' ? 'B' : 'A';
    const tampered = encoded.qrText.slice(0, -1) + flipped;
    await expect(decodeQrPayload(tampered)).rejects.toThrow();
  });

  it('round-trips Hebrew student name `s` + compact `id` (preserving leading zeros) and remains backward compatible when omitted', async () => {
    // Without `s` or `id` (Phase A sheet)
    const legacy = await encodeQrPayload({
      t: 'מבחן היסטוריה',
      v: 'טור א',
      k: '01230123',
      s: '   ',
      id: '   ',
    });
    const decodedLegacy = await decodeQrPayload(legacy.qrText);
    expect(decodedLegacy.s).toBeUndefined();
    expect(decodedLegacy.id).toBeUndefined();
    expect('s' in decodedLegacy).toBe(false);
    expect('id' in decodedLegacy).toBe(false);

    // Non-numeric studentId is ignored (strictly ASCII digits only)
    const badId = await encodeQrPayload({
      t: 'מבחן היסטוריה',
      v: 'טור א',
      k: '01230123',
      s: 'נועה ישראלי',
      id: 'abc-123',
    });
    const decodedBadId = await decodeQrPayload(badId.qrText);
    expect(decodedBadId.s).toBe('נועה ישראלי');
    expect(decodedBadId.id).toBeUndefined();

    // With Hebrew student name + 9-digit Israeli ID with leading zero + 30 questions
    const namedWithId = await encodeQrPayload({
      t: 'מבחן במתמטיקה — כיתה ח׳',
      v: 'טור א',
      k: '012301230123012301230123012301',
      u: 'https://drive.google.com/file/d/1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW/view?usp=sharing',
      s: '  נועה   ישראלי  ',
      id: '034567891',
    });

    expect(namedWithId.qrText.startsWith(QR_PREFIX)).toBe(true);
    expect(namedWithId.qrText).not.toContain('נועה');
    expect(namedWithId.qrText).not.toContain('034567891');

    const decodedNamed = await decodeQrPayload(namedWithId.qrText);
    expect(decodedNamed).toEqual({
      t: 'מבחן במתמטיקה — כיתה ח׳',
      v: 'טור א',
      k: '012301230123012301230123012301',
      s: 'נועה ישראלי',
      id: '034567891',
    });

    // QR density stays very low (<= Version 9 at ECC M) because URLs are excluded
    const qr = QRCode.create(namedWithId.qrText, { errorCorrectionLevel: 'M' });
    expect(qr.version).toBeLessThanOrEqual(9);
  });

  it('round-trips multi-version (2-4) ks + studentName + studentId inside GR1: while omitting us from QR', async () => {
    const urlA =
      'https://drive.google.com/file/d/1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW/view?usp=sharing';
    const urlC =
      'https://docs.google.com/document/d/9Z8y7X6w5V4u3T2s1R0qPoNmLkJiHgFeD/edit?usp=sharing';

    const ks = [
      '01230123012301230123',
      '12301230123012301230',
      '23012301230123012301',
    ];

    const encoded = await encodeQrPayload({
      t: 'מבחן רב-טורי במתמטיקה',
      ks,
      us: [urlA, '', urlC],
      s: 'נועה ישראלי',
      id: '001234567',
    });

    expect(encoded.qrText.startsWith(QR_PREFIX)).toBe(true);
    expect(encoded.qrText).not.toContain(ks[0]!);
    expect(encoded.qrText).not.toContain('drive.google.com');
    expect(encoded.qrText).not.toContain('001234567');

    const decoded = await decodeQrPayload(encoded.qrText);
    expect(decoded).toEqual({
      t: 'מבחן רב-טורי במתמטיקה',
      ks,
      s: 'נועה ישראלי',
      id: '001234567',
    });
    expect('k' in decoded).toBe(false);
    expect('v' in decoded).toBe(false);
    expect('us' in decoded).toBe(false);

    // Helper functions (including legacy payload URL resolution)
    expect(isMultiVersionPayload(decoded)).toBe(true);
    expect(getPayloadVersionCount(decoded)).toBe(3);
    expect(getPayloadQuestionCount(decoded)).toBe(20);
    expect(getPayloadKeyForVersion(decoded, 0)).toBe(ks[0]);
    expect(getPayloadKeyForVersion(decoded, 2)).toBe(ks[2]);
    expect(getPayloadKeyForVersion(decoded, 3)).toBeUndefined();
    expect(
      getPayloadUrlForVersion({ ks, us: [urlA, '', urlC] }, 0)
    ).toBe(urlA);
    expect(getPayloadUrlForVersion({ ks, us: [urlA, '', urlC] }, 1)).toBeUndefined();
    expect(getPayloadUrlForVersion({ ks, us: [urlA, '', urlC] }, 2)).toBe(urlC);
    expect(getVersionLabel(1)).toBe('טור ב');
    expect(getMultiVersionSummaryLabel(3)).toBe('טורים א–ג');

    // 4-version x 30-question named sheet with studentId stays comfortably scannable (<= Version 10)
    const fourVersions = await encodeQrPayload({
      t: 'מבחן מסכם במדעים — כיתה ט׳',
      ks: [
        '012301230123012301230123012301',
        '123012301230123012301230123012',
        '230123012301230123012301230123',
        '301230123012301230123012301230',
      ],
      s: 'נועה ישראלי',
      id: '034567891',
    });
    const qr = QRCode.create(fourVersions.qrText, { errorCorrectionLevel: 'M' });
    expect(qr.version).toBeLessThanOrEqual(10);
  });

  it('rejects invalid multi-version payloads (mismatched lengths, <2 or >4 versions)', async () => {
    await expect(
      encodeQrPayload({ t: 'בוחן', ks: ['0123'] })
    ).rejects.toThrow();

    await expect(
      encodeQrPayload({ t: 'בוחן', ks: ['01', '10', '23', '32', '00'] })
    ).rejects.toThrow();

    await expect(
      encodeQrPayload({ t: 'בוחן', ks: ['0123', '012'] })
    ).rejects.toThrow(/אותו מספר שאלות/);
  });

  it('omits w and b completely for default equal-weight quizzes and round-trips custom weights & bonus', async () => {
    // 1. Default equal-weight payload omits w and b
    const equalEncoded = await encodeQrPayload({
      t: 'בוחן שווה משקל',
      v: 'טור א',
      k: '0123',
    });
    const equalDecoded = await decodeQrPayload(equalEncoded.qrText);
    expect('w' in equalDecoded).toBe(false);
    expect('b' in equalDecoded).toBe(false);

    // Explicit all-ones weights and empty bonus array also omit w and b for minimal QR density
    const redundantEncoded = await encodeQrPayload({
      t: 'בוחן שווה משקל',
      v: 'טור א',
      k: '0123',
      w: [1, 1, 1, 1],
      b: [],
    });
    const redundantDecoded = await decodeQrPayload(redundantEncoded.qrText);
    expect('w' in redundantDecoded).toBe(false);
    expect('b' in redundantDecoded).toBe(false);

    // 2. Single-version weighted + bonus round-trip (unsorted/duplicate bonus normalized)
    const weightedEncoded = await encodeQrPayload({
      t: 'מבחן משוקלל',
      v: 'טור א',
      k: '01230',
      w: [20, 20, 30, 30, 10.5],
      b: [4, 4],
    });
    const weightedDecoded = await decodeQrPayload(weightedEncoded.qrText);
    expect(weightedDecoded.w).toEqual([20, 20, 30, 30, 10.5]);
    expect(weightedDecoded.b).toEqual([4]);

    // 3. Multi-version weighted + bonus round-trip & QR density check (30 questions)
    const weights30 = Array.from({ length: 30 }, (_, i) => (i >= 28 ? 5 : 3.5));
    const multiWeighted = await encodeQrPayload({
      t: 'מבחן מסכם במתמטיקה',
      ks: [
        '012301230123012301230123012301',
        '123012301230123012301230123012',
      ],
      w: weights30,
      b: [29, 28],
    });
    const multiDecoded = await decodeQrPayload(multiWeighted.qrText);
    expect(multiDecoded.w).toEqual(weights30);
    expect(multiDecoded.b).toEqual([28, 29]);

    const qr = QRCode.create(multiWeighted.qrText, { errorCorrectionLevel: 'M' });
    expect(qr.version).toBeLessThanOrEqual(10);

    // 4. Rejects invalid w / b
    await expect(
      encodeQrPayload({ t: 'בוחן', v: 'א', k: '0123', w: [10, 20] })
    ).rejects.toThrow();
    await expect(
      encodeQrPayload({ t: 'בוחן', v: 'א', k: '0123', w: [10, 0, 10, 10] })
    ).rejects.toThrow();
    await expect(
      encodeQrPayload({ t: 'בוחן', v: 'א', k: '0123', b: [4] })
    ).rejects.toThrow();
  });

  it('supports single-version sheets with empty or omitted v while staying backward-compatible with legacy v', async () => {
    const emptyV = await encodeQrPayload({ t: 'בוחן כיתה ז׳', v: '', k: '0123' });
    expect(await decodeQrPayload(emptyV.qrText)).toEqual({
      t: 'בוחן כיתה ז׳',
      v: '',
      k: '0123',
    });

    const omittedV = await encodeQrPayload({ t: 'בוחן כיתה ז׳', k: '0123' });
    expect(await decodeQrPayload(omittedV.qrText)).toEqual({
      t: 'בוחן כיתה ז׳',
      v: '',
      k: '0123',
    });

    const legacyV = await encodeQrPayload({ t: 'בוחן כיתה ז׳', v: 'טור א', k: '0123' });
    expect(await decodeQrPayload(legacyV.qrText)).toEqual({
      t: 'בוחן כיתה ז׳',
      v: 'טור א',
      k: '0123',
    });
  });
});
