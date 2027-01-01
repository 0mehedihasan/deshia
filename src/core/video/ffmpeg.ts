import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  describeFfmpegError,
  parseVideoProbe,
  seekSecondsForFrame,
  type VideoProbe,
} from './probe';

/**
 * Optional ffmpeg/ffprobe bridge. Both binaries are looked up on PATH; when
 * they are missing the callers degrade gracefully (no video preview) rather
 * than crashing. Source media is only ever read — frames are produced in
 * memory and written only to the HTTP response cache, never into the source.
 */

const run = promisify(execFile);

const FFMPEG = process.env.DESHIA_FFMPEG ?? 'ffmpeg';
const FFPROBE = process.env.DESHIA_FFPROBE ?? 'ffprobe';

async function probeJson(filePath: string): Promise<string | null> {
  try {
    const { stdout } = await run(
      FFPROBE,
      ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', filePath],
      { maxBuffer: 8 * 1024 * 1024, timeout: 30_000 },
    );
    return stdout;
  } catch {
    return null;
  }
}

export async function probeVideoFile(filePath: string): Promise<VideoProbe | null> {
  const json = await probeJson(filePath);
  return json === null ? null : parseVideoProbe(json);
}

const frameCache = new Map<string, Buffer>();
const FRAME_CACHE_LIMIT = 32;

/** Decode one frame as a downscaled JPEG. Returns null when ffmpeg is absent. */
export async function decodeVideoFrame(
  filePath: string,
  frameNumber: number,
  maxWidth = 1280,
): Promise<Buffer | null> {
  const frame = Math.max(0, Math.trunc(frameNumber));
  const key = `${filePath}:${frame}:${maxWidth}`;
  const cached = frameCache.get(key);
  if (cached) return cached;

  try {
    // Seeking skips decoding everything before the frame. Without a fixed frame
    // rate the exact frame can only be found by counting from the start.
    const json = frame > 0 ? await probeJson(filePath) : null;
    const seek = json === null ? null : seekSecondsForFrame(json, frame);
    // Land early, then step forward: a jump straight to a frame that is stored
    // after a later keyframe would return that keyframe instead.
    const coarse = Math.max(0, (seek ?? 0) - 1);
    const { stdout } = await run(
      FFMPEG,
      [
        '-v',
        'error',
        ...(seek === null ? [] : ['-ss', coarse.toFixed(6)]),
        '-i',
        filePath,
        ...(seek === null ? [] : ['-ss', (seek - coarse).toFixed(6)]),
        '-vf',
        `${seek === null ? `select=eq(n\\,${frame}),` : ''}scale='min(${maxWidth}\\,iw)':-2`,
        '-frames:v',
        '1',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, timeout: 60_000 },
    );
    const buffer = Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout), 'binary');
    if (buffer.length === 0) return null;
    if (frameCache.size >= FRAME_CACHE_LIMIT) frameCache.clear();
    frameCache.set(key, buffer);
    return buffer;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`Video frame ${frame} unavailable: ${describeFfmpegError(String(err))}`);
    return null;
  }
}
