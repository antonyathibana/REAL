import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { brand } from './brand';

const webPublicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../apps/web/public');

/**
 * Contrast is part of the brand contract. These tests compute WCAG 2.1
 * contrast ratios for every colour pair the UI puts text on, in both themes,
 * so a palette change that makes text unreadable fails here instead of
 * reaching users.
 */
function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const AA_TEXT = 4.5;
const AA_NON_TEXT = 3;
const WHITE = '#FFFFFF';

describe('brand colour contrast (WCAG 2.1 AA)', () => {
  it('white text is readable on every fill', () => {
    for (const fill of [brand.colors.primary, brand.colors.primaryHover, brand.colors.accent, brand.colors.danger]) {
      expect(contrast(WHITE, fill), `white on ${fill}`).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it('white initials are readable on every avatar tint', () => {
    for (const tint of brand.colors.avatarTints) expect(contrast(WHITE, tint), `white on ${tint}`).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it.each(['light', 'dark'] as const)('%s theme: every text colour is readable on every surface it sits on', (theme) => {
    const p = brand.colors[theme];
    const surfaces = { bg: p.bg, surface: p.surface, surfaceMuted: p.surfaceMuted, primarySoft: p.primarySoft, accentSoft: p.accentSoft };
    const texts = { text: p.text, textMuted: p.textMuted, primaryText: p.primaryText, accentText: p.accentText, dangerText: p.dangerText, success: p.success, warning: p.warning };
    for (const [textName, text] of Object.entries(texts)) {
      for (const [surfaceName, surface] of Object.entries(surfaces)) {
        expect(contrast(text, surface), `${theme}: ${textName} on ${surfaceName}`).toBeGreaterThanOrEqual(AA_TEXT);
      }
    }
  });

  it.each(['light', 'dark'] as const)('%s theme: fills and chart marks stand out from the page', (theme) => {
    const p = brand.colors[theme];
    for (const mark of [brand.colors.primary, brand.colors.accent, brand.colors.chart[theme]]) {
      expect(contrast(mark, p.bg), `${theme}: ${mark} on bg`).toBeGreaterThanOrEqual(AA_NON_TEXT);
      expect(contrast(mark, p.surface), `${theme}: ${mark} on surface`).toBeGreaterThanOrEqual(AA_NON_TEXT);
    }
  });
});

describe('brand identity', () => {
  it('is REAL, with no trace of an earlier name', () => {
    expect(brand.name).toBe('REAL');
    expect(brand.slug).toBe('real');
    // Spelled in pieces so this file does not itself contain the retired names.
    const retired = new RegExp(['san' + 'gam', 'social' + 'x'].join('|'), 'i');
    expect(JSON.stringify(brand)).not.toMatch(retired);
  });

  it('has one logo: the supplied wordmark, black for light surfaces and white for dark', () => {
    expect(brand.wordmark.source.onLight).toBe('/brand/real-black-wordmark.png');
    expect(brand.wordmark.source.onDark).toBe('/brand/real-white-wordmark.png');
    expect(brand.wordmark.onLight).toContain('real-black-wordmark');
    expect(brand.wordmark.onDark).toContain('real-white-wordmark');
    // No icon, and no hand-drawn mark, anywhere in the brand definition.
    expect(JSON.stringify(brand)).not.toMatch(/real-logo|"icon"|"mark"/);
  });

  /** Width, height and colour type from a PNG's signature and IHDR chunk. */
  function png(relative: string): { width: number; height: number; colourType: number } {
    const bytes = readFileSync(path.join(webPublicDir, relative));
    expect(bytes.subarray(0, 8).toString('hex'), `${relative} is a PNG`).toBe('89504e470d0a1a0a');
    expect(bytes.subarray(12, 16).toString('latin1')).toBe('IHDR');
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), colourType: bytes[25]! };
  }

  it.each(['onLight', 'onDark'] as const)('%s: the supplied file is present, a real transparent PNG, 3:1', (variant) => {
    const file = png(brand.wordmark.source[variant]);
    expect(file).toEqual({ width: brand.wordmark.source.width, height: brand.wordmark.source.height, colourType: 6 });
    expect(file.width / file.height).toBe(3);
  });

  it.each(['onLight', 'onDark'] as const)('%s: the file pages load is the same artwork, scaled in proportion, alpha kept', (variant) => {
    const file = png(brand.wordmark[variant]);
    // Colour type 6 = RGBA: a real alpha channel, not a baked-in background.
    expect(file).toEqual({ width: brand.wordmark.width, height: brand.wordmark.height, colourType: 6 });
    // Exactly the supplied proportions: not cropped, not stretched.
    expect(file.width / file.height).toBe(brand.wordmark.source.width / brand.wordmark.source.height);
  });
});
