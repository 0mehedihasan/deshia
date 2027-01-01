import { readFile } from 'node:fs/promises';
import { NextResponse } from 'next/server';
import sharp from 'sharp';
import { isMultiUserEnabled } from '@/core/auth/config';
import { currentUser } from '@/core/auth/session';
import { ensureDatabaseReady } from '@/db/bootstrap';
import { imageRepo, workspaceRepo } from '@/db/repositories';
import { isInside } from '@/core/filesystem/paths';

/**
 * Source-image byte server.
 *
 * The annotation canvas cannot read local files directly, so it requests frames
 * through this route. Security: we only ever serve a file that (a) is a known
 * image row and (b) still resolves inside its workspace's read-only source
 * folder — never an arbitrary path. Source images are never modified.
 * `?thumb` returns a small upright copy for lists.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
};

export async function GET(req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  if (isMultiUserEnabled() && !(await currentUser())) {
    return new NextResponse('Sign in required', { status: 401 });
  }
  ensureDatabaseReady();

  const image = imageRepo.getImage(params.id);
  if (!image) return new NextResponse('Not found', { status: 404 });

  const ws = workspaceRepo.getWorkspace(image.workspaceId);
  if (!ws) return new NextResponse('Not found', { status: 404 });

  // Confine reads to the workspace source tree.
  if (!isInside(ws.sourceDir, image.originalPath)) {
    return new NextResponse('Forbidden', { status: 403 });
  }

  if (new URL(req.url).searchParams.has('thumb')) {
    try {
      const thumb = await sharp(image.originalPath, { failOn: 'none' })
        .rotate()
        .resize(96, 96, { fit: 'cover' })
        .webp()
        .toBuffer();
      return new NextResponse(new Uint8Array(thumb), {
        headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=3600' },
      });
    } catch {
      return new NextResponse('No preview', { status: 415 });
    }
  }

  try {
    const bytes = await readFile(image.originalPath);
    return new NextResponse(bytes, {
      status: 200,
      headers: {
        'Content-Type': MIME[image.extension] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    return new NextResponse('Unreadable', { status: 410 });
  }
}
