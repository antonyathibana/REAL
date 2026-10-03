/**
 * Generate what the web app serves from the official REAL wordmark files
 * (apps/web/public/brand/real-{black,white}-wordmark.png, kept as supplied):
 *
 *   apps/web/public/brand/real-black-wordmark-480.png  the wordmark, for light surfaces
 *   apps/web/public/brand/real-white-wordmark-480.png  the wordmark, for dark surfaces
 *   apps/web/public/icons/favicon-32.png         browser tab
 *   apps/web/public/icons/icon-192.png           PWA icon
 *   apps/web/public/icons/icon-512.png           PWA icon
 *   apps/web/public/icons/icon-maskable-512.png  PWA icon with safe-zone padding
 *   apps/web/public/icons/apple-touch-icon.png   iOS home screen
 *
 * The two `-480` files are the supplied artwork scaled down in proportion and
 * nothing else. REAL has no separate icon: every app icon is the supplied
 * white wordmark, scaled in proportion and centred on the dark surface colour.
 * Nothing is redrawn, recoloured, cropped or stretched.
 *
 * Run with `npm run brand:assets` after the wordmark files or the surface
 * colour change. The output is committed, so a normal build does not need it.
 */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { brand } from '@app/config';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(root, 'apps/web/public');
const wordmarkFile = path.join(publicDir, brand.wordmark.source.onDark);
const background = brand.colors.dark.bg;

/**
 * A `size`×`size` icon with the wordmark occupying `share` of its width.
 * Maskable icons may be cropped to a circle, so their artwork must stay inside
 * the middle 80% "safe zone" and uses a smaller share.
 */
async function icon(size: number, share: number, file: string): Promise<void> {
  const width = Math.round(size * share);
  const wordmark = await sharp(wordmarkFile).resize({ width }).png().toBuffer();
  await sharp({ create: { width: size, height: size, channels: 4, background } })
    .composite([{ input: wordmark, gravity: 'centre' }])
    .flatten({ background })
    .png({ compressionLevel: 9 })
    .toFile(path.join(publicDir, file));
  console.log(`[brand] ${file}`);
}

/** The supplied wordmark at the size pages load, same proportions, alpha kept. */
async function wordmark(variant: 'onLight' | 'onDark'): Promise<void> {
  const { width, height } = brand.wordmark;
  await sharp(path.join(publicDir, brand.wordmark.source[variant]))
    .resize({ width, height, fit: 'fill', kernel: 'lanczos3' })
    .png({ compressionLevel: 9 })
    .toFile(path.join(publicDir, brand.wordmark[variant]));
  console.log(`[brand] ${brand.wordmark[variant].replace(/^\//, '')}`);
}

async function main(): Promise<void> {
  await mkdir(path.join(publicDir, 'icons'), { recursive: true });
  await wordmark('onLight');
  await wordmark('onDark');
  await icon(32, 0.94, 'icons/favicon-32.png');
  await icon(192, 0.86, 'icons/icon-192.png');
  await icon(512, 0.86, 'icons/icon-512.png');
  await icon(512, 0.62, 'icons/icon-maskable-512.png');
  await icon(180, 0.86, 'icons/apple-touch-icon.png');
}

main().catch((err) => {
  console.error('[brand] failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
