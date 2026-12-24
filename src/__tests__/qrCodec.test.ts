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
  it('encrypts, obfuscates, randomizes IV, and round-trips Hebrew quiz metadata + Google Drive URL', async () => {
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
    expect(enc1.compactedUrl).toBe('gd:1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW');

    const decoded = await decodeQrPayload(enc1.qrText);
    expect(decoded).toEqual({
      t: input.t,
      v: input.v,
      k: input.k,
      u: 'https://drive.google.com/file/d/1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW/view',
    });

    // Verify QR density stays compact (<= Version 9 at ECC M, >= 0.71 mm/module on 38mm box)
    const qr = QRCode.create(enc1.qrText, { errorCorrectionLevel: 'M' });
    expect(qr.version).toBeLessThanOrEqual(9);
  });

  it('rejects foreign or tampered QR codes cleanly', async () => {
    await expect(decodeQrPayload('https://example.com')).rejects.toThrow();

    const encoded = await encodeQrPayload({ t: 'בוחן', v: 'טור ב', k: '0123' });
    const lastChar = encoded.qrText.slice(-1);
    const flipped = lastChar === 'A' ? 'B' : 'A';
    const tampered = encoded.qrText.slice(0, -1) + flipped;
    await expect(decodeQrPayload(tampered)).rejects.toThrow();
  });

  it('round-trips optional Hebrew student name `s` while remaining backward compatible when omitted', async () => {
    // Without `s` (Phase A sheet)
    const legacy = await encodeQrPayload({
      t: 'מבחן היסטוריה',
      v: 'טור א',
      k: '01230123',
      s: '   ',
    });
    const decodedLegacy = await decodeQrPayload(legacy.qrText);
    expect(decodedLegacy.s).toBeUndefined();
    expect('s' in decodedLegacy).toBe(false);

    // With Hebrew student name + Drive URL + 30 questions
    const named = await encodeQrPayload({
      t: 'מבחן במתמטיקה — כיתה ח׳',
      v: 'טור א',
      k: '012301230123012301230123012301',
      u: 'https://drive.google.com/file/d/1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW/view?usp=sharing',
      s: '  נועה   ישראלי  ',
    });

    expect(named.qrText.startsWith(QR_PREFIX)).toBe(true);
    expect(named.qrText).not.toContain('נועה');

    const decodedNamed = await decodeQrPayload(named.qrText);
    expect(decodedNamed.s).toBe('נועה ישראלי');

    // QR density should stay comfortably scannable (<= Version 10 at ECC M)
    const qr = QRCode.create(named.qrText, { errorCorrectionLevel: 'M' });
    expect(qr.version).toBeLessThanOrEqual(10);
  });

  it('round-trips multi-version (2-4) ks + compacted us + student name inside GR1:', async () => {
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
    });

    expect(encoded.qrText.startsWith(QR_PREFIX)).toBe(true);
    expect(encoded.qrText).not.toContain(ks[0]!);
    expect(encoded.qrText).not.toContain('drive.google.com');
    expect(encoded.compactedUrls).toEqual([
      'gd:1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW',
      '',
      'gdoc:9Z8y7X6w5V4u3T2s1R0qPoNmLkJiHgFeD',
    ]);

    const decoded = await decodeQrPayload(encoded.qrText);
    expect(decoded).toEqual({
      t: 'מבחן רב-טורי במתמטיקה',
      ks,
      us: [
        'https://drive.google.com/file/d/1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW/view',
        '',
        'https://docs.google.com/document/d/9Z8y7X6w5V4u3T2s1R0qPoNmLkJiHgFeD/edit',
      ],
      s: 'נועה ישראלי',
    });
    expect('k' in decoded).toBe(false);
    expect('v' in decoded).toBe(false);

    // Helper functions
    expect(isMultiVersionPayload(decoded)).toBe(true);
    expect(getPayloadVersionCount(decoded)).toBe(3);
    expect(getPayloadQuestionCount(decoded)).toBe(20);
    expect(getPayloadKeyForVersion(decoded, 0)).toBe(ks[0]);
    expect(getPayloadKeyForVersion(decoded, 2)).toBe(ks[2]);
    expect(getPayloadKeyForVersion(decoded, 3)).toBeUndefined();
    expect(getPayloadUrlForVersion(decoded, 0)).toBe(
      'https://drive.google.com/file/d/1A2b3C4d5E6f7G8h9I0jKlMnOpQrStUvW/view'
    );
    expect(getPayloadUrlForVersion(decoded, 1)).toBeUndefined();
    expect(getPayloadUrlForVersion(decoded, 2)).toBe(
      'https://docs.google.com/document/d/9Z8y7X6w5V4u3T2s1R0qPoNmLkJiHgFeD/edit'
    );
    expect(getVersionLabel(1)).toBe('טור ב');
    expect(getMultiVersionSummaryLabel(3)).toBe('טורים א–ג');

    // 4-version x 30-question named sheet without URLs stays comfortably scannable (<= Version 10)
    const fourVersions = await encodeQrPayload({
      t: 'מבחן מסכם במדעים — כיתה ט׳',
      ks: [
        '012301230123012301230123012301',
        '123012301230123012301230123012',
        '230123012301230123012301230123',
        '301230123012301230123012301230',
      ],
      s: 'נועה ישראלי',
    });
    const qr = QRCode.create(fourVersions.qrText, { errorCorrectionLevel: 'M' });
    expect(qr.version).toBeLessThanOrEqual(10);
  });

  it('rejects invalid multi-version payloads (mismatched lengths, <2 or >4 versions, XSS URLs)', async () => {
    await expect(
      encodeQrPayload({ t: 'בוחן', ks: ['0123'] })
    ).rejects.toThrow();

    await expect(
      encodeQrPayload({ t: 'בוחן', ks: ['01', '10', '23', '32', '00'] })
    ).rejects.toThrow();

    await expect(
      encodeQrPayload({ t: 'בוחן', ks: ['0123', '012'] })
    ).rejects.toThrow(/אותו מספר שאלות/);

    await expect(
      encodeQrPayload({ t: 'בוחן', ks: ['0123', '1230'], us: ['javascript:alert(1)'] })
    ).rejects.toThrow();
  });
});
