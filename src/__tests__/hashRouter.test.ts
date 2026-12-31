import { describe, expect, it } from 'vitest';
import {
  buildHashRoute,
  parseHashRoute,
  readAppHistoryState,
  type AppView,
} from '../shared/hashRouter';

describe('parseHashRoute', () => {
  it('maps empty and root hashes to home', () => {
    expect(parseHashRoute('')).toEqual({ view: 'home', quizSignature: null });
    expect(parseHashRoute('   ')).toEqual({ view: 'home', quizSignature: null });
    expect(parseHashRoute('#')).toEqual({ view: 'home', quizSignature: null });
    expect(parseHashRoute('#/')).toEqual({ view: 'home', quizSignature: null });
    expect(parseHashRoute('#/home')).toEqual({ view: 'home', quizSignature: null });
  });

  it('parses all canonical app routes', () => {
    expect(parseHashRoute('#/classes')).toEqual({ view: 'classes', quizSignature: null });
    expect(parseHashRoute('#/generator')).toEqual({ view: 'generate', quizSignature: null });
    expect(parseHashRoute('#/scan')).toEqual({ view: 'scan', quizSignature: null });
    expect(parseHashRoute('#/results')).toEqual({ view: 'results', quizSignature: null });
    expect(parseHashRoute('#/guide')).toEqual({ view: 'guide', quizSignature: null });
  });

  it('normalizes missing slashes, trailing slashes, and casing', () => {
    expect(parseHashRoute('#classes')).toEqual({ view: 'classes', quizSignature: null });
    expect(parseHashRoute('#/classes/')).toEqual({ view: 'classes', quizSignature: null });
    expect(parseHashRoute('#/GENERATOR/')).toEqual({ view: 'generate', quizSignature: null });
    expect(parseHashRoute('  #/Scan///  ')).toEqual({ view: 'scan', quizSignature: null });
    expect(parseHashRoute('#/RESULTS')).toEqual({ view: 'results', quizSignature: null });
    expect(parseHashRoute('#/GUIDE/')).toEqual({ view: 'guide', quizSignature: null });
  });

  it('parses optional quiz signature query parameter on #/results', () => {
    const signature = JSON.stringify(['בוחן במדעים', 'א', '0123']);
    const encoded = `#/results?quiz=${encodeURIComponent(signature)}`;

    expect(parseHashRoute(encoded)).toEqual({
      view: 'results',
      quizSignature: signature,
    });
  });

  it('returns null quizSignature for blank quiz param or non-results routes', () => {
    expect(parseHashRoute('#/results?quiz=')).toEqual({ view: 'results', quizSignature: null });
    expect(parseHashRoute('#/results?quiz=%20%20')).toEqual({
      view: 'results',
      quizSignature: null,
    });
    expect(parseHashRoute('#/classes?quiz=abc')).toEqual({
      view: 'classes',
      quizSignature: null,
    });
  });

  it('falls back to home on unknown, nested, or prototype-key hashes', () => {
    const unknownHashes = [
      '#/unknown',
      '#/settings',
      '#/results/extra',
      '#/classes/123',
      '#random-anchor',
      '#/__proto__',
      '#/constructor',
      '#/toString',
    ];

    for (const hash of unknownHashes) {
      expect(parseHashRoute(hash), `expected fallback to home for ${hash}`).toEqual({
        view: 'home',
        quizSignature: null,
      });
    }
  });
});

describe('buildHashRoute', () => {
  it('builds canonical hash strings for all views and round-trips through parseHashRoute', () => {
    const expected: Record<AppView, string> = {
      home: '#/',
      classes: '#/classes',
      generate: '#/generator',
      scan: '#/scan',
      results: '#/results',
      guide: '#/guide',
    };

    for (const [view, hash] of Object.entries(expected) as [AppView, string][]) {
      expect(buildHashRoute(view)).toBe(hash);
      expect(parseHashRoute(hash)).toEqual({ view, quizSignature: null });
    }
  });

  it('encodes optional quizSignature only for results route', () => {
    const sig = JSON.stringify(['מבחן היסטוריה', '', '3210']);
    const built = buildHashRoute('results', { quizSignature: sig });
    expect(built).toBe(`#/results?quiz=${encodeURIComponent(sig)}`);
    expect(parseHashRoute(built)).toEqual({ view: 'results', quizSignature: sig });

    // Non-results views ignore quizSignature
    expect(buildHashRoute('classes', { quizSignature: sig })).toBe('#/classes');
    expect(buildHashRoute('results', { quizSignature: '   ' })).toBe('#/results');
  });
});

describe('readAppHistoryState', () => {
  it('safely extracts typed fields from history state', () => {
    expect(readAppHistoryState(null)).toEqual({});
    expect(readAppHistoryState(undefined)).toEqual({});
    expect(readAppHistoryState('not-an-object')).toEqual({});
    expect(readAppHistoryState({ settingsModal: true, quizSignature: 'sig-1' })).toEqual({
      settingsModal: true,
      quizSignature: 'sig-1',
    });
    expect(readAppHistoryState({ settingsModal: 'yes', quizSignature: '   ' })).toEqual({
      settingsModal: false,
      quizSignature: null,
    });
    expect(readAppHistoryState({ helpModal: true })).toEqual({
      settingsModal: false,
      quizSignature: null,
      helpModal: true,
    });
  });
});
