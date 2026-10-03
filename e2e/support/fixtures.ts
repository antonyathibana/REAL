import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { API_URL } from './env';
import type { ApiSession } from './helpers';

const run = promisify(execFile);
const dir = mkdtempSync(path.join(tmpdir(), 'real-e2e-'));

/** A real JPEG, written to disk so the browser's file chooser can pick it. */
export async function photoFile(name = 'e2e-photo.jpg'): Promise<string> {
  const file = path.join(dir, name);
  await sharp({ create: { width: 1200, height: 900, channels: 3, background: { r: 11, g: 122, b: 117 } } })
    .composite([{ input: Buffer.from('<svg width="1200" height="900"><circle cx="600" cy="450" r="260" fill="#E2570F"/></svg>'), top: 0, left: 0 }])
    .jpeg({ quality: 85 })
    .toFile(file);
  return file;
}

/** A short vertical clip, or null when ffmpeg is not installed. */
export async function reelBytes(): Promise<Buffer | null> {
  const file = path.join(dir, 'e2e-reel.mp4');
  try {
    await run('ffmpeg', [
      '-y', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=3:size=360x640:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=330:duration=3',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file,
    ]);
    return await readFile(file);
  } catch {
    return null;
  }
}

/** The client upload flow (signed URL, direct PUT, confirm), done from Node for set-up. */
export async function uploadAs(session: ApiSession, spec: { kind: 'IMAGE' | 'VIDEO'; purpose: 'POST' | 'STORY'; mimeType: string; bytes: Buffer }): Promise<string> {
  const ticket = await session.call<{ mediaId: string; upload: { url: string; headers: Record<string, string> } }>('post', '/media/uploads', {
    kind: spec.kind,
    purpose: spec.purpose,
    mimeType: spec.mimeType,
    sizeBytes: spec.bytes.length,
  });
  const put = await fetch(ticket.upload.url, { method: 'PUT', headers: ticket.upload.headers, body: new Uint8Array(spec.bytes) });
  if (!put.ok) throw new Error(`upload failed: ${put.status}`);
  await session.call('post', `/media/${ticket.mediaId}/complete`);
  return ticket.mediaId;
}

export async function waitUntilReady(session: ApiSession, mediaId: string, timeoutMs = 90_000): Promise<void> {
  const started = Date.now();
  for (;;) {
    const media = await session.call<{ status: string }>('get', `/media/${mediaId}`);
    if (media.status === 'READY') return;
    if (media.status === 'FAILED' || media.status === 'REJECTED') throw new Error(`media ${mediaId} ${media.status}`);
    if (Date.now() - started > timeoutMs) throw new Error(`media ${mediaId} still ${media.status}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

export { API_URL };
