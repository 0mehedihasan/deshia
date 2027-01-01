import type { AnnotationObject, NormalizedBox } from '@/types/domain';
import type { ImageSize } from '@/types/domain';
import { geometryBounds, geometryToPolygon, isRotatedGeometry } from '@/core/geometry/convert';
import { allLabels, nodePath } from '@/schemas/traverse';
import type { RecursiveSchema } from '@/schemas/nodes';
import type { LabelMap } from './labelmap';
import { clamp01 } from '@/core/annotation/bbox';
import { interpolateTrackObject } from '@/core/annotation/interpolation';
import { escapeXml } from './voc';

/**
 * Export adapters for the generalized (many-objects-per-image) annotation
 * model. Formats that cannot represent a geometry never drop it silently: the
 * conversion is explicit and every loss is reported to the caller.
 */

export interface ExportLoss {
  /** Stable code for reports/tests. */
  code:
    | 'AABB_FALLBACK'
    | 'SKIPPED_SHAPE'
    | 'SKIPPED_VIDEO'
    | 'ATTRIBUTES_OMITTED'
    | 'POINTS_AS_BOX';
  count: number;
  message: string;
}

export interface ExportedObject {
  id: string;
  name: string;
  box: NormalizedBox;
  labelId: string;
  attributes: AnnotationObject['attributes'];
  occluded: boolean;
  zOrder: number;
  trackId: string | null;
}

/** Readable, unique class name per label id: the name, else its full path, else plus its id. */
export function labelExportNames(schema: RecursiveSchema): Map<string, string> {
  const labels = allLabels(schema);
  const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
  const names = new Map<string, string>();
  const used = new Set<string>();
  const counts = new Map<string, number>();
  for (const l of labels) counts.set(oneLine(l.name), (counts.get(oneLine(l.name)) ?? 0) + 1);
  for (const l of labels) {
    let name = oneLine(l.name);
    if (counts.get(name)! > 1) {
      name = nodePath(schema.roots, l.id)
        .map((n) => oneLine(n.name))
        .join('/');
    }
    if (used.has(name)) name = `${name} (${l.id})`;
    used.add(name);
    names.set(l.id, name);
  }
  return names;
}

/** Build a stable class map from the recursive schema's annotatable labels. */
export function buildObjectLabelMap(schema: RecursiveSchema): LabelMap {
  const keys = [...labelExportNames(schema).values()];
  return {
    keys,
    index: new Map(keys.map((key, i) => [key, i])),
  };
}

/** Axis-aligned bounding box of an object in normalized coordinates. */
export function objectNormalizedBox(obj: AnnotationObject, size: ImageSize): NormalizedBox {
  const b = geometryBounds(obj.geometry, size);
  // Rotated corners and ellipse extents can poke past the image edge.
  return {
    xMin: clamp01(b.xMin),
    yMin: clamp01(b.yMin),
    xMax: clamp01(b.xMax),
    yMax: clamp01(b.yMax),
  };
}

/** Objects eligible for export: visible, present in the scene, with a label. */
export function exportableObjects(objects: readonly AnnotationObject[]): AnnotationObject[] {
  return objects.filter((o) => o.visible && !o.outside && !!o.labelId);
}

/**
 * Convert objects to the simple `{name, box}` shape shared by the existing VOC,
 * COCO and YOLO writers. Non-box geometries fall back to their AABB; each
 * fallback is counted so the caller can report the loss.
 */
export function objectsToBoxes(
  objects: readonly AnnotationObject[],
  size: ImageSize,
  names?: ReadonlyMap<string, string>,
): { objects: ExportedObject[]; losses: ExportLoss[] } {
  const losses: ExportLoss[] = [];
  const bump = (code: ExportLoss['code'], message: string) => {
    const existing = losses.find((l) => l.code === code);
    if (existing) existing.count += 1;
    else losses.push({ code, count: 1, message });
  };
  const out: ExportedObject[] = [];
  for (const obj of exportableObjects(objects)) {
    if (isRotatedGeometry(obj.geometry)) {
      bump('AABB_FALLBACK', 'Rotated shapes were exported as their enclosing axis-aligned box.');
    }
    if (obj.geometry.kind === 'polygon') {
      bump(
        'AABB_FALLBACK',
        'Polygons were reduced to bounding boxes (use COCO segmentation for lossless export).',
      );
    }
    if (
      obj.geometry.kind === 'polyline' ||
      obj.geometry.kind === 'points' ||
      obj.geometry.kind === 'cuboid'
    ) {
      bump('POINTS_AS_BOX', 'Paths, keypoint groups and cuboids were reduced to bounding boxes.');
    }
    if (obj.geometry.kind === 'point') {
      bump('SKIPPED_SHAPE', 'Point annotations have no detection-box equivalent and were skipped.');
      continue;
    }
    out.push({
      id: obj.id,
      name: names?.get(obj.labelId) ?? obj.labelId,
      labelId: obj.labelId,
      box: objectNormalizedBox(obj, size),
      attributes: obj.attributes,
      occluded: obj.occluded,
      zOrder: obj.zOrder,
      trackId: obj.trackId,
    });
  }
  if (out.some((o) => Object.keys(o.attributes).length > 0)) {
    bump(
      'ATTRIBUTES_OMITTED',
      'Pascal VOC, COCO and YOLO do not carry custom attributes here; use CVAT XML or the native project.',
    );
  }
  return { objects: out, losses };
}

/** COCO segmentation for polygon objects (lossless where the format supports it). */
export function cocoSegmentations(
  objects: readonly AnnotationObject[],
  size: ImageSize,
): Array<{ id: string; points: Array<[number, number]> }> {
  return exportableObjects(objects)
    .filter((o) => o.geometry.kind === 'polygon')
    .map((o) => ({
      id: o.id,
      points: geometryToPolygon(o.geometry, size).map(
        (p) => [Math.round(p.x * size.width), Math.round(p.y * size.height)] as [number, number],
      ),
    }));
}

/** One CVAT 1.1 shape element. `head` holds the attributes that differ for images and tracks. */
function shapeXml(obj: AnnotationObject, head: string, size: ImageSize): string {
  const g = obj.geometry;
  const x = (n: number) => (n * size.width).toFixed(2);
  const y = (n: number) => (n * size.height).toFixed(2);
  const list = (points: readonly { x: number; y: number }[]) =>
    `points="${points.map((p) => `${x(p.x)},${y(p.y)}`).join(';')}"`;
  const attributes = Object.entries(obj.attributes)
    .filter(([, value]) => value !== null && value !== '')
    .map(
      ([key, value]) =>
        `<attribute name="${escapeXml(key)}">${escapeXml(Array.isArray(value) ? value.join(',') : String(value))}</attribute>`,
    )
    .join('');
  const shape = (tag: string, coords: string) =>
    `    <${tag} ${head} occluded="${obj.occluded ? 1 : 0}" ${coords} z_order="${obj.zOrder}">${attributes}</${tag}>`;

  switch (g.kind) {
    case 'box':
      return shape(
        'box',
        `xtl="${x(g.box.xMin)}" ytl="${y(g.box.yMin)}" xbr="${x(g.box.xMax)}" ybr="${y(g.box.yMax)}"`,
      );
    case 'rotated_box':
      // CVAT stores the unrotated box plus an angle about its centre.
      return shape(
        'box',
        `xtl="${x(g.cx - g.w / 2)}" ytl="${y(g.cy - g.h / 2)}" xbr="${x(g.cx + g.w / 2)}" ybr="${y(g.cy + g.h / 2)}" rotation="${g.angle.toFixed(2)}"`,
      );
    case 'ellipse':
      return shape(
        'ellipse',
        `cx="${x(g.cx)}" cy="${y(g.cy)}" rx="${x(g.rx)}" ry="${y(g.ry)}" rotation="${g.angle.toFixed(2)}"`,
      );
    case 'polygon':
    case 'polyline':
    case 'points':
      return shape(g.kind, list(g.points));
    case 'point':
      return shape('points', list([g.point]));
    case 'cuboid':
      return shape(
        'cuboid',
        CVAT_CUBOID_CORNERS.map((name, i) => {
          const p = g.points[i] ?? { x: 0, y: 0 };
          return `x${name}="${x(p.x)}" y${name}="${y(p.y)}"`;
        }).join(' '),
      );
  }
}

/** CVAT corner names for our cuboid point order: front TL,TR,BR,BL then back. */
export const CVAT_CUBOID_CORNERS = [
  'tl1',
  'tr1',
  'br1',
  'bl1',
  'tl2',
  'tr2',
  'br2',
  'bl2',
] as const;

/** CVAT for images 1.1 XML with occlusion, z-order, attributes and exact geometry. */
export function generateCvatXmlForObjects(params: {
  fileName: string;
  size: ImageSize;
  objects: readonly AnnotationObject[];
  schema: RecursiveSchema;
}): string {
  const names = labelExportNames(params.schema);
  const objectsXml = exportableObjects(params.objects)
    .map((obj) =>
      shapeXml(
        obj,
        `label="${escapeXml(names.get(obj.labelId) ?? obj.labelId)}" source="manual"`,
        params.size,
      ),
    )
    .join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<annotations>
  <version>1.1</version>
  <meta><task><labels>
${labelsXml(params.schema, names)}
  </labels></task></meta>
  <image id="0" name="${escapeXml(params.fileName)}" width="${params.size.width}" height="${params.size.height}">
${objectsXml}
  </image>
</annotations>
`;
}

function labelsXml(schema: RecursiveSchema, names: ReadonlyMap<string, string>): string {
  return allLabels(schema)
    .map((l) => {
      const attributes = (l.attributes ?? [])
        .map((a) => `<attribute><name>${escapeXml(a.key)}</name></attribute>`)
        .join('');
      return `      <label><name>${escapeXml(names.get(l.id) ?? l.id)}</name>${l.color ? `<color>${escapeXml(l.color)}</color>` : ''}<attributes>${attributes}</attributes></label>`;
    })
    .join('\n');
}

/** Keyframes that belong together: one list per track, one per untracked object. */
export function groupTracks(objects: readonly AnnotationObject[]): AnnotationObject[][] {
  const tracks = new Map<string, AnnotationObject[]>();
  for (const obj of objects) {
    const key = obj.trackId ? `track:${obj.trackId}` : `object:${obj.id}`;
    const track = tracks.get(key);
    if (track) track.push(obj);
    else tracks.set(key, [obj]);
  }
  return [...tracks.values()].map((t) => t.sort((a, b) => a.frameNumber - b.frameNumber));
}

interface TrackFrame {
  object: AnnotationObject;
  frame: number;
  keyframe: boolean;
  outside: boolean;
}

/**
 * Every frame of one track, as the editor shows it. CVAT repeats a shape until
 * told otherwise, while DeshiA never extends a track past its keyframes, so each
 * visible stretch ends with an explicit `outside` keyframe.
 */
export function trackFrames(
  keyframes: readonly AnnotationObject[],
  size: ImageSize,
  frameCount: number | null,
): TrackFrame[] {
  const out: TrackFrame[] = [];
  const push = (object: AnnotationObject | null, frame: number, keyframe: boolean) => {
    if (object && object.visible && !object.outside) {
      out.push({ object, frame, keyframe, outside: false });
      return;
    }
    const last = out[out.length - 1];
    if (last && !last.outside) out.push({ ...last, frame, keyframe: true, outside: true });
  };
  keyframes.forEach((key, i) => {
    push(key, key.frameNumber, true);
    const next = keyframes[i + 1];
    if (next) {
      for (let f = key.frameNumber + 1; f < next.frameNumber; f += 1) {
        push(interpolateTrackObject([key, next], f, size), f, false);
      }
    } else if (frameCount === null || key.frameNumber + 1 < frameCount) {
      push(null, key.frameNumber + 1, true);
    }
  });
  return out;
}

/** CVAT for video 1.1 XML: one track per object, with every interpolated frame. */
export function generateCvatVideoXml(params: {
  fileName: string;
  size: ImageSize;
  frameCount: number | null;
  objects: readonly AnnotationObject[];
  schema: RecursiveSchema;
}): string {
  const { size, frameCount } = params;
  const names = labelExportNames(params.schema);
  const tracksXml = groupTracks(params.objects)
    .map((keyframes) => ({ keyframes, frames: trackFrames(keyframes, size, frameCount) }))
    .filter((t) => t.frames.length > 0)
    .map(({ keyframes, frames }, id) => {
      const labelId = keyframes[0]!.labelId;
      const shapes = frames.map((f) =>
        shapeXml(
          f.object,
          `frame="${f.frame}" keyframe="${f.keyframe ? 1 : 0}" outside="${f.outside ? 1 : 0}"`,
          size,
        ),
      );
      return `  <track id="${id}" label="${escapeXml(names.get(labelId) ?? labelId)}" source="manual">
${shapes.join('\n')}
  </track>`;
    })
    .join('\n');
  const total = frameCount ?? Math.max(0, ...params.objects.map((o) => o.frameNumber)) + 1;
  return `<?xml version="1.0" encoding="utf-8"?>
<annotations>
  <version>1.1</version>
  <meta><task>
    <size>${total}</size>
    <mode>interpolation</mode>
    <start_frame>0</start_frame>
    <stop_frame>${total - 1}</stop_frame>
    <labels>
${labelsXml(params.schema, names)}
    </labels>
    <original_size><width>${size.width}</width><height>${size.height}</height></original_size>
    <source>${escapeXml(params.fileName)}</source>
  </task></meta>
${tracksXml}
</annotations>
`;
}

/** Native, lossless project entry for the generalized object model. */
export function nativeObjectProject(params: {
  schema: RecursiveSchema;
  objects: readonly AnnotationObject[];
  mediaId: string;
  width: number;
  height: number;
}): string {
  return JSON.stringify(
    {
      format: 'deshia-object-project',
      version: 1,
      schema: params.schema,
      media: {
        id: params.mediaId,
        width: params.width,
        height: params.height,
      },
      objects: params.objects,
    },
    null,
    2,
  );
}
