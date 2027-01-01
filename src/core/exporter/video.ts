import { stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { validateObjects } from '@/core/annotation/objects';
import { assertInside, outputRoot } from '@/core/filesystem/paths';
import { allLabels } from '@/schemas/traverse';
import type { RecursiveSchema } from '@/schemas/nodes';
import type { AnnotationObject } from '@/types/domain';
import { formatIndex } from './filenames';
import {
  generateCvatVideoXml,
  groupTracks,
  nativeObjectProject,
  trackFrames,
} from './object-formats';
import { ensureExportTarget } from './output-tree';

/**
 * Export one annotated video: CVAT for video 1.1 XML plus the lossless native
 * project. The video itself is not copied; the XML names it. Writes files only,
 * the caller updates the database after this returns ok.
 */
export async function exportVideo(params: {
  outputDir: string;
  video: {
    id: string;
    datasetIndex: number;
    originalFilename: string;
    width: number;
    height: number;
    frameCount: number | null;
  };
  objects: readonly AnnotationObject[];
  schema: RecursiveSchema;
}): Promise<{ ok: true; relativePaths: string[] } | { ok: false; errors: string[] }> {
  const { outputDir, video, objects, schema } = params;
  const size = { width: video.width, height: video.height };
  if (size.width <= 0 || size.height <= 0) {
    return {
      ok: false,
      errors: ['The video size is unknown. Install ffmpeg, then rescan the source folder.'],
    };
  }
  const labels = new Map(allLabels(schema).map((l) => [l.id, l]));
  const tracks = groupTracks(objects);
  const errors = [
    ...validateObjects([...objects], labels).map((i) => i.message),
    ...objects
      .filter((o) => !labels.has(o.labelId))
      .map((o) => `Label "${o.labelName}" is not in the active schema. Relabel or remove it.`),
    // A CVAT track has one label and one shape type.
    ...tracks
      .filter((t) =>
        t.some((o) => o.labelId !== t[0]!.labelId || o.geometry.kind !== t[0]!.geometry.kind),
      )
      .map(
        (t) =>
          `Track "${t[0]!.labelName}" from frame ${t[0]!.frameNumber} mixes labels or shape types. Use one of each per track.`,
      ),
  ];
  if (!tracks.some((t) => trackFrames(t, size, video.frameCount).length > 0)) {
    errors.push('Draw at least one visible object before submitting.');
  }
  if (errors.length > 0) return { ok: false, errors: [...new Set(errors)] };

  try {
    const dir = (await ensureExportTarget(outputDir, 'objects', 'all')).annotatedAnnotations;
    const stem = path.join(dir, `objects_${formatIndex(video.datasetIndex)}`);
    const files = [
      [
        `${stem}.xml`,
        generateCvatVideoXml({
          fileName: video.originalFilename,
          size,
          frameCount: video.frameCount,
          objects,
          schema,
        }),
      ],
      [`${stem}.json`, nativeObjectProject({ schema, objects, mediaId: video.id, ...size })],
    ] as const;
    for (const [file, content] of files) {
      assertInside(outputRoot(outputDir), file);
      await writeFile(file, content, 'utf8');
      if ((await stat(file)).size === 0) throw new Error(`Output file empty: ${file}`);
    }
    return { ok: true, relativePaths: files.map(([file]) => path.relative(outputDir, file)) };
  } catch (err) {
    return { ok: false, errors: [(err as Error).message] };
  }
}
