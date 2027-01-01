import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanDirectory } from './scan';

describe('scanDirectory', () => {
  it('gives videos an extension, which the import step requires', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'deshia-scan-'));
    try {
      await writeFile(path.join(dir, 'Clip.MP4'), 'not really a video');
      const { entries, supported } = await scanDirectory(dir);
      expect(supported).toBe(1);
      expect(entries[0]).toMatchObject({ mediaKind: 'VIDEO', extension: 'mp4' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
