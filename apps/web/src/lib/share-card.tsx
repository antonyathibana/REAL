import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ImageResponse } from 'next/og';
import { brand } from '@app/config/brand';

/** The default share card (1200×630): the official wordmark and the tagline. */
export const shareCardAlt = `${brand.name} — ${brand.tagline}`;
export const shareCardSize = { width: 1200, height: 630 };

const WORDMARK_WIDTH = 720;

export async function renderShareCard(): Promise<ImageResponse> {
  // The supplied file, embedded as-is and scaled in proportion.
  const file = await readFile(path.join(process.cwd(), 'public', brand.wordmark.source.onLight));
  const wordmark = `data:image/png;base64,${file.toString('base64')}`;
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: brand.colors.light.bg,
          color: brand.colors.light.text,
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- next/og renders plain <img> only */}
        <img src={wordmark} alt="" width={WORDMARK_WIDTH} height={(WORDMARK_WIDTH * brand.wordmark.height) / brand.wordmark.width} />
        <div style={{ marginTop: 12, fontSize: 48, fontWeight: 600 }}>{brand.tagline}</div>
        <div style={{ marginTop: 20, fontSize: 30, color: brand.colors.light.textMuted }}>The verified social network for college life</div>
      </div>
    ),
    shareCardSize,
  );
}
