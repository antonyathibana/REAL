import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { brand } from '@app/config/brand';

/**
 * The wordmark is REAL's only logo and it has one home: <RealWordmark>. These
 * tests read the web app's source so that a second logo, the retired icon, or
 * a hand-typed copy of the asset path cannot creep back in.
 */
const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webDir = path.resolve(srcDir, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) return sourceFiles(file);
    return /\.(tsx?|css)$/.test(name) && !name.endsWith('.test.ts') ? [file] : [];
  });
}

const files = sourceFiles(srcDir).map((file) => ({ file: path.relative(srcDir, file), text: readFileSync(file, 'utf8') }));

describe('the REAL wordmark', () => {
  it('is the only logo: the icon file is never referenced', () => {
    const offenders = files.filter(({ text }) => /real-logo/i.test(text)).map(({ file }) => file);
    expect(offenders).toEqual([]);
    expect(readFileSync(path.join(webDir, 'public/sw.js'), 'utf8')).not.toMatch(/real-logo|icon\.svg/);
  });

  it('is rendered through <RealWordmark> only, never by a hand-typed asset path', () => {
    const offenders = files.filter(({ text }) => /\/brand\/real-(black|white)-wordmark/.test(text)).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it('never goes through the image optimiser, so the logo depends on nothing but a static file', () => {
    // An optimised image is built on first request; if that request is
    // cancelled, the size can stay unavailable to everyone after it.
    const offenders = files.filter(({ text }) => /from 'next\/image'|\/_next\/image/.test(text)).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it('reads both variants from the brand configuration and switches them with the theme', () => {
    const component = files.find(({ file }) => file === 'components/brand.tsx')!.text;
    expect(component).toContain('wordmark.onLight');
    expect(component).toContain('wordmark.onDark');
    // Black on light surfaces, white on dark ones, chosen by CSS alone.
    expect(component).toMatch(/src=\{wordmark\.onLight\} className="block [^"]*dark:hidden"/);
    expect(component).toMatch(/src=\{wordmark\.onDark\} className="hidden [^"]*dark:block"/);
    // No browser API decides the variant, so the server HTML is already right.
    expect(component).not.toMatch(/window|document|matchMedia|useEffect|use client/);
    expect(brand.wordmark.onLight).toContain('black');
    expect(brand.wordmark.onDark).toContain('white');
  });

  it('has no drawn or typed substitute for the logo', () => {
    // The old monogram was an inline SVG path stored in the brand config.
    const offenders = files.filter(({ text }) => /brand\.mark\b|BrandMark|BrandLogo/.test(text)).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });
});

describe('the entry page', () => {
  const page = files.find(({ file }) => file === 'app/page.tsx')!.text;

  it('is a server component that needs no data', () => {
    expect(page).not.toMatch(/^'use client'/m);
    expect(page).not.toMatch(/\bfetch\(|api\.|useQuery|publicApi|await /);
  });

  it('carries only the wordmark, the line, two actions and the legal links', () => {
    for (const expected of ['<RealWordmark', 'Your campus.', 'Your people.', 'href="/login"', 'href="/register"', 'Verified college students', '<LegalLinks']) {
      expect(page, expected).toContain(expected);
    }
    // One heading, two calls to action, and nothing that looks like a landing page.
    expect(page.match(/<h1/g)).toHaveLength(1);
    expect(page.match(/<h[2-6]/g)).toBeNull();
    expect(page.match(/<section|<article|<ul|<img|<video/g)).toBeNull();
  });
});

describe('navigation', () => {
  const shell = files.find(({ file }) => file === 'components/shell.tsx')!.text;
  const appDir = path.join(srcDir, 'app');
  const routeExists = (href: string) =>
    ['(app)', '(wide)', '(auth)', ''].some((group) => {
      try {
        return statSync(path.join(appDir, group, href)).isDirectory();
      } catch {
        return false;
      }
    });

  it('only links to pages that exist', () => {
    const hrefs = [...shell.matchAll(/href: '(\/[a-z-]+)'/g)].map((m) => m[1]!);
    expect(hrefs.length).toBeGreaterThan(4);
    for (const href of hrefs) expect(routeExists(href), href).toBe(true);
  });

  it('does not list surfaces that are outside the campus beta', () => {
    expect(shell).not.toMatch(/href: '\/(reels|creator|business|communities|events|opportunities)'/);
  });
});
