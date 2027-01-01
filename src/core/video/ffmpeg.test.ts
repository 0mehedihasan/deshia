import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { decodeVideoFrame } from './ffmpeg';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

/** The slow, exact answer: decode from the start and count frames. */
function countedFrame(file: string, frame: number): Buffer {
  // prettier-ignore
  return execFileSync('ffmpeg', [
    '-v', 'error', '-i', file, '-vf', `select=eq(n\\,${frame}),scale='min(1280\\,iw)':-2`,
    '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1',
  ]);
}

const source = ['-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=30000/1001:duration=4'];
const encode = ['-c:v', 'mpeg4', '-bf', '2', '-g', '30'];
// prettier-ignore
const videos: Array<[string, string, string[]]> = [
  ['a fixed frame rate', 'cfr.mp4', [...source, ...encode]],
  ['audio that starts before the video', 'offset.mov', [
    '-f', 'lavfi', '-i', 'sine=duration=5', '-itsoffset', '0.7', ...source, ...encode, '-c:a', 'pcm_s16le',
  ]],
  ['a variable frame rate', 'vfr.mkv', [
    ...source, '-vf', "select='not(eq(mod(n,7),3))'", '-fps_mode', 'vfr', ...encode,
  ]],
];

describe.skipIf(!hasFfmpeg)('decodeVideoFrame', () => {
  it('returns the requested frame', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'deshia-video-'));
    try {
      const file = path.join(dir, 'ramp.mp4');
      // Frame n is a flat gray of brightness 20 + 20n.
      execFileSync(
        'ffmpeg',
        `-v error -f lavfi -i color=black:s=64x64:r=5:d=2 -vf geq=lum='20+20*N':cb=128:cr=128 -pix_fmt yuv420p`
          .replaceAll("'", '')
          .split(' ')
          .concat(file),
      );
      const brightness = async (n: number) => {
        const { channels } = await sharp((await decodeVideoFrame(file, n))!).stats();
        return channels[0]!.mean;
      };
      const [first, sixth, last] = [await brightness(0), await brightness(5), await brightness(9)];
      expect(sixth - first).toBeGreaterThan(80);
      expect(last - sixth).toBeGreaterThan(60);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(videos)('returns exactly the numbered frame with %s', async (_label, name, args) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'deshia-video-'));
    try {
      const file = path.join(dir, name);
      execFileSync('ffmpeg', ['-v', 'error', ...args, file]);
      for (const frame of [0, 1, 29, 30, 61, 95]) {
        const bytes = await decodeVideoFrame(file, frame);
        expect(bytes?.equals(countedFrame(file, frame)), `frame ${frame}`).toBe(true);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
