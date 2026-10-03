import { spawn } from 'node:child_process';

/**
 * Thin wrappers over the ffmpeg / ffprobe binaries.
 *
 * Arguments are always passed as an array (never through a shell), and file
 * paths are ones we generated, so nothing user-controlled is interpreted as a
 * command. Binaries can be overridden with FFMPEG_PATH / FFPROBE_PATH.
 */

const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH ?? 'ffprobe';

export class MediaToolError extends Error {
  constructor(
    public readonly tool: string,
    message: string,
    /** True when the tool itself is missing — a deployment problem, not a bad file. */
    public readonly missingBinary = false,
  ) {
    super(message);
    this.name = 'MediaToolError';
  }
}

function run(command: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new MediaToolError(command, `timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < 2_000_000) stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      // Keep only the tail: ffmpeg is chatty and the error is at the end.
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(new MediaToolError(command, err.code === 'ENOENT' ? `${command} is not installed` : err.message, err.code === 'ENOENT'));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new MediaToolError(command, `exited with code ${code}: ${stderr.trim().split('\n').slice(-3).join(' | ')}`));
    });
  });
}

export interface ProbeResult {
  durationMs: number | null;
  width: number | null;
  height: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  videoCodec: string | null;
}

interface FfprobeOutput {
  format?: { duration?: string };
  streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; tags?: { rotate?: string }; side_data_list?: { rotation?: number }[] }[];
}

/** Container / stream metadata, with width and height already rotation-corrected. */
export async function probe(file: string): Promise<ProbeResult> {
  const { stdout } = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], 30_000);
  const data = JSON.parse(stdout) as FfprobeOutput;
  const video = data.streams?.find((s) => s.codec_type === 'video');
  const audio = data.streams?.find((s) => s.codec_type === 'audio');
  const duration = Number(data.format?.duration);

  let width = video?.width ?? null;
  let height = video?.height ?? null;
  const rotation = Math.abs(Number(video?.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? video?.tags?.rotate ?? 0));
  if (width && height && (rotation === 90 || rotation === 270)) [width, height] = [height, width];

  return {
    durationMs: Number.isFinite(duration) && duration > 0 ? Math.round(duration * 1000) : null,
    width,
    height,
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    videoCodec: video?.codec_name ?? null,
  };
}

export interface TranscodeOptions {
  /** Target length of the shorter side, e.g. 720. Never upscales. */
  shortSide: number;
  videoBitrateK: number;
  hasAudio: boolean;
}

/**
 * Re-encode to H.264 / AAC in an MP4 container: the combination every phone
 * and browser can play. `+faststart` moves the index to the front so playback
 * can begin before the file has fully downloaded from the CDN. Re-encoding
 * also drops container metadata (location, device) the uploader may not have
 * meant to share.
 */
export async function transcode(input: string, output: string, options: TranscodeOptions): Promise<void> {
  const { shortSide, videoBitrateK, hasAudio } = options;
  // Scale so the shorter side is `shortSide`, keeping aspect ratio and even dimensions.
  const scale = `scale='if(gt(iw,ih),-2,min(${shortSide},iw))':'if(gt(iw,ih),min(${shortSide},ih),-2)'`;
  const args = [
    '-hide_banner', '-nostdin', '-y',
    '-i', input,
    '-map', '0:v:0',
    ...(hasAudio ? ['-map', '0:a:0'] : []),
    '-vf', `${scale},format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-crf', '23',
    '-maxrate', `${videoBitrateK}k`, '-bufsize', `${videoBitrateK * 2}k`,
    '-r', '30', '-g', '60',
    ...(hasAudio ? ['-c:a', 'aac', '-b:a', '128k', '-ac', '2'] : ['-an']),
    '-map_metadata', '-1',
    '-movflags', '+faststart',
    output,
  ];
  await run(FFMPEG, args, 30 * 60_000);
}

/** Grab one frame as a JPEG poster. */
export async function extractPoster(input: string, output: string, atSeconds: number): Promise<void> {
  await run(
    FFMPEG,
    ['-hide_banner', '-nostdin', '-y', '-ss', atSeconds.toFixed(2), '-i', input, '-frames:v', '1', '-q:v', '3', output],
    60_000,
  );
}

/** Whether ffmpeg and ffprobe can be executed (used by the readiness check). */
export async function mediaToolsAvailable(): Promise<boolean> {
  try {
    await Promise.all([run(FFMPEG, ['-version'], 10_000), run(FFPROBE, ['-version'], 10_000)]);
    return true;
  } catch {
    return false;
  }
}
