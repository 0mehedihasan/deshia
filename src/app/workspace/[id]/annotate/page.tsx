import { notFound } from 'next/navigation';
import { requirePageUser } from '@/core/auth/session';
import { ensureDatabaseReady } from '@/db/bootstrap';
import { annotationRepo, imageRepo, schemaRepo, workspaceRepo } from '@/db/repositories';
import { readOrientation, uprightSize } from '@/core/scanner/metadata';
import { nextImageToPresent } from '@/core/recovery/detect';
import { getBuiltInSchema, RICKSHAW_SCHEMA } from '@/schemas';
import { AnnotationWorkbench } from '@/features/annotation/annotation-workbench';
import type { AnnotationState, ImageStatus } from '@/types/domain';

export const dynamic = 'force-dynamic';

export default async function AnnotatePage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ image?: string }>;
}) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  await requirePageUser();
  ensureDatabaseReady();
  const ws = workspaceRepo.getWorkspace(params.id);
  if (!ws) notFound();

  // The component workflow needs a flat schema; custom schemas only drive Objects mode.
  const schema = getBuiltInSchema(ws.schemaId) ?? RICKSHAW_SCHEMA;

  // Target image: explicit query param, else the next image to present.
  const targetId = searchParams.image ?? nextImageToPresent(ws.id)?.image.id ?? null;
  const image = targetId ? imageRepo.getImage(targetId) : undefined;

  const existing: AnnotationState | undefined = image
    ? annotationRepo.getAnnotationByImage(image.id)
    : undefined;

  const encoded = { width: image?.width ?? 0, height: image?.height ?? 0 };
  const displaySize =
    image && image.mediaKind !== 'VIDEO'
      ? uprightSize(encoded, await readOrientation(image.originalPath))
      : encoded;

  const customSchema = schemaRepo.getDefinition(ws.schemaId);
  const counts = imageRepo.statusCounts(ws.id);

  // Dataset-order neighbors for Previous/Next paging (independent of status).
  const neighbors = image
    ? imageRepo.neighborImages(ws.id, image.datasetIndex)
    : { prevId: null, nextId: null, ordinal: 0 };

  return (
    <AnnotationWorkbench
      workspaceId={ws.id}
      workspaceName={ws.name}
      schema={schema}
      counts={counts}
      prevImageId={neighbors.prevId}
      nextImageId={neighbors.nextId}
      position={neighbors.ordinal}
      total={counts.total}
      image={
        image
          ? {
              id: image.id,
              datasetIndex: image.datasetIndex,
              filename: image.originalFilename,
              width: image.width,
              height: image.height,
              displaySize,
              status: image.status as ImageStatus,
              extension: image.extension,
              detectedFormat: image.detectedFormat,
              mimeType: image.mimeType,
              colorMode: image.colorMode,
              metadataStatus: image.metadataStatus as 'PENDING' | 'ANALYZED' | 'FAILED',
              metadataError: image.metadataError,
              mediaKind: image.mediaKind === 'VIDEO' ? 'VIDEO' : 'IMAGE',
              frameCount: image.frameCount,
              fps: image.fps,
              durationMs: image.durationMs,
              fileSize: image.fileSize,
              checksum: image.checksum,
              importedAt: image.createdAt,
            }
          : null
      }
      initialState={existing ?? null}
      recursiveSchema={customSchema}
    />
  );
}
