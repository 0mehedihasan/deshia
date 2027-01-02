/**
 * Save → submit → edit → submit again, against a real temporary SQLite file.
 * Run with `pnpm test:db` (Node's test runner): the native SQLite module can
 * crash Vitest workers on small CI machines.
 */
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import type * as Repositories from '@/db/repositories';
import type * as AnnotationActions from './annotation';
import type { DraftPayload } from './annotation';

const root = mkdtempSync(path.join(tmpdir(), 'deshia-db-test-'));
process.env.DESHIA_DB_PATH = path.join(root, 'deshia.db');
delete process.env.DESHIA_MULTIUSER;

let sourceDir = path.join(root, 'source');
let outputDir = path.join(root, 'out');
const output = (...parts: string[]) => path.join(outputDir, 'DeshiA_Output', ...parts);
const firstRaw = () => output('RAW', 'rickshaw', 'front', 'raw_rickshaw_front_000.jpg');

let actions: typeof AnnotationActions;
let repos: typeof Repositories;
let scan: () => Promise<unknown>;
let workspaceId: string;

const box = { xMin: 0.1, yMin: 0.1, xMax: 0.5, yMax: 0.5 };
const image = (index: number) => repos.imageRepo.listImages(workspaceId)[index]!;
const writePhoto = (file: string, background: string, width = 200, orientation = 1) =>
  sharp({ create: { width, height: 100, channels: 3, background } })
    .jpeg()
    .withMetadata({ orientation })
    .toFile(file);

function payload(index: number, change: Partial<DraftPayload> = {}): DraftPayload {
  const imageId = image(index).id;
  return {
    imageId,
    workspaceId,
    classKey: 'rickshaw',
    viewKey: 'front',
    componentVisibility: {},
    boxes: ['rickshaw_body', 'steering_head'].map((componentKey) => ({
      componentKey,
      box,
      visibility: 'VISIBLE' as const,
    })),
    objects: [],
    redactions: [],
    expectedRevision: repos.annotationRepo.getAnnotationByImage(imageId)?.saveRevision ?? 0,
    ...change,
  };
}

before(async () => {
  mkdirSync(sourceDir);
  mkdirSync(outputDir);
  await writePhoto(path.join(sourceDir, 'a.jpg'), '#336699');
  await writePhoto(path.join(sourceDir, 'b.jpg'), '#996633', 200, 6); // Rotated when shown.
  const { ensureDatabaseReady } = await import('@/db/bootstrap');
  ensureDatabaseReady();
  repos = await import('@/db/repositories');
  actions = await import('./annotation');
  const { scanAndImportAction } = await import('./scan');
  const { RICKSHAW_SCHEMA } = await import('@/schemas');
  workspaceId = repos.workspaceRepo.createWorkspace({
    name: 'Test',
    sourceDir,
    outputDir,
    schemaId: RICKSHAW_SCHEMA.id,
    schemaVersion: RICKSHAW_SCHEMA.version,
  }).id;
  // Outside Next.js the final page refresh fails, after all rows are written.
  scan = () => scanAndImportAction(workspaceId);
  await scan();
});

after(() => rmSync(root, { recursive: true, force: true }));

test('submitting writes the files and completes image, annotation and job together', async () => {
  for (const index of [0, 1]) {
    const result = await actions.submitImageAction(payload(index), 'components');
    assert.deepEqual(result.ok ? [] : result.errors, []);
    assert.equal(image(index).status, 'ANNOTATED');
    const saved = repos.annotationRepo.getAnnotationByImage(image(index).id)!;
    assert.equal(saved.status, 'SUBMITTED');
    assert.ok(repos.exportJobRepo.latestSucceededExportForImage(image(index).id));
  }
  assert.ok(existsSync(output('ANNOTATED', 'classes.txt')));
  assert.ok(existsSync(firstRaw()));
});

test('saving without a change keeps an image annotated; an edit reopens it', async () => {
  assert.equal((await actions.saveDraftAction(payload(0))).ok, true);
  assert.equal(image(0).status, 'ANNOTATED');

  const stale = payload(0);
  const edited = payload(0, { boxes: [{ ...stale.boxes[0]!, box: { ...box, xMax: 0.6 } }] });
  assert.equal((await actions.saveDraftAction(edited)).ok, true);
  assert.equal(image(0).status, 'IN_PROGRESS');

  const conflict = await actions.saveDraftAction(stale);
  assert.equal(conflict.ok, false);
  assert.ok('conflict' in conflict && conflict.conflict);

  const skipped = await actions.skipImageAction(workspaceId, image(0).id);
  assert.equal(skipped.ok, false, 'exported images cannot be skipped');
});

test('a save during an export leaves the image unfinished', async () => {
  const stored = () => repos.annotationRepo.getAnnotationByImage(image(1).id)!;
  const blur = (r: number) => ({ redactions: [{ id: 'r', cx: 0.5, cy: 0.5, r }] });
  const before = stored().saveRevision;
  const submitted = actions.submitImageAction(payload(1, blur(0.1)), 'components');
  // Once the submit has stored its draft, it is writing files.
  while (stored().saveRevision === before) await new Promise(setImmediate);
  assert.equal((await actions.saveDraftAction(payload(1, blur(0.2)))).ok, true);

  const result = await submitted;
  assert.match(result.ok ? '' : result.errors.join(), /another window/);
  assert.equal(image(1).status, 'IN_PROGRESS');
  assert.equal(stored().redactions[0]!.r, 0.2);

  const again = await actions.submitImageAction(payload(1), 'components');
  assert.deepEqual(again.ok ? [] : again.errors, []);
  assert.equal(image(1).status, 'ANNOTATED');
});

test('switching one image to Objects keeps the class list the others need', async () => {
  const { allLabels } = await import('@/schemas/traverse');
  const { migrateFlatToRecursive } = await import('@/schemas/migrate');
  const { RICKSHAW_SCHEMA } = await import('@/schemas');
  const label = allLabels(migrateFlatToRecursive(RICKSHAW_SCHEMA))[0]!;
  const now = Date.now();
  const objects: DraftPayload['objects'] = [
    {
      id: 'object_1',
      labelId: label.id,
      labelName: label.name,
      geometry: { kind: 'box', box },
      attributes: {},
      occluded: false,
      zOrder: 0,
      visible: true,
      locked: false,
      trackId: null,
      frameNumber: 0,
      outside: false,
      source: 'MANUAL',
      score: null,
      createdAt: now,
      updatedAt: now,
    },
  ];
  const result = await actions.submitImageAction(payload(0, { objects }), 'objects');
  assert.deepEqual(result.ok ? [] : result.errors, []);
  assert.ok(existsSync(output('ANNOTATED', 'classes.txt')));
  assert.ok(existsSync(output('ANNOTATED', 'objects', 'classes.txt')));
  assert.ok(!existsSync(firstRaw()));
});

test('the export check accepts a rotated photo and leaves out Objects exports', async () => {
  const { validateExportFormats } = await import('@/core/analytics/export-validation');
  const { RICKSHAW_SCHEMA } = await import('@/schemas');
  const check = async () => {
    const rows = repos.analyticsRepo.getWorkspaceAnalyticsRows(workspaceId);
    const results = await validateExportFormats(
      outputDir,
      rows.images as Parameters<typeof validateExportFormats>[1],
      rows.boxes as Parameters<typeof validateExportFormats>[2],
      RICKSHAW_SCHEMA,
    );
    return results.map((r) => `${r.expected} ${r.status}`);
  };
  // Image 0 was switched to Objects above, so only the rotated image 1 is checked.
  assert.deepEqual(await check(), ['1 PASS', '1 PASS', '1 PASS']);
});

test('folders that moved are followed, and a lost export is written again', async () => {
  const { changeWorkspaceFoldersAction } = await import('./workspace');
  const change = (source: string, out: string) =>
    changeWorkspaceFoldersAction({ id: workspaceId, sourceDir: source, outputDir: out });
  const workspace = () => repos.workspaceRepo.getWorkspace(workspaceId)!;
  const before = [image(0).id, image(1).id];

  const newSource = path.join(root, 'source-moved');
  const newOutput = path.join(root, 'out-moved');
  renameSync(sourceDir, newSource);
  renameSync(outputDir, newOutput);

  const lost = await actions.reexportImageAction(workspaceId, image(1).id);
  assert.match(lost.errors[0]!, /Output folder not found/);
  assert.ok(!existsSync(outputDir), 'a missing output folder is not recreated');
  assert.equal(image(1).status, 'ANNOTATED');

  // A folder without these photos, or with someone else's exports, is refused.
  const wrong = path.join(root, 'wrong');
  mkdirSync(path.join(wrong, 'DeshiA_Output'), { recursive: true });
  writeFileSync(path.join(wrong, 'DeshiA_Output', 'x.txt'), 'x');
  const noPhotos = await change(wrong, outputDir);
  assert.match(noPhotos.ok ? '' : noPhotos.error, /None of this workspace/);
  const foreign = await change(sourceDir, wrong);
  assert.match(foreign.ok ? '' : foreign.error, /not a full copy/);
  assert.equal(workspace().sourceDir, sourceDir);

  await change(newSource, newOutput); // The page refresh fails outside Next.js.
  assert.equal(workspace().sourceDir, newSource);
  assert.equal(workspace().outputDir, newOutput);
  assert.deepEqual([image(0).id, image(1).id], before);
  assert.equal(image(1).originalPath, path.join(newSource, 'b.jpg'));
  sourceDir = newSource;
  outputDir = newOutput;

  // Image 0 was last submitted as Objects, image 1 as Components.
  rmSync(path.join(outputDir, 'DeshiA_Output'), { recursive: true });
  for (const index of [0, 1]) {
    assert.deepEqual(await actions.reexportImageAction(workspaceId, image(index).id), {
      ok: true,
      errors: [],
    });
    const { outputs } = repos.exportJobRepo.latestSucceededExportForImage(image(index).id)!;
    for (const file of outputs) assert.ok(existsSync(path.join(outputDir, file)), file);
    assert.equal(
      outputs.some((f) => f.endsWith('_cvat.zip')),
      index === 0,
    );
  }
});

test('a video is exported as CVAT tracks, without copying the video', async () => {
  const file = path.join(sourceDir, 'clip.mp4');
  writeFileSync(file, 'not decoded here');
  const checksum = createHash('sha256').update(readFileSync(file)).digest('hex');
  const [video] = repos.imageRepo.insertImages([
    {
      workspaceId,
      originalFilename: 'clip.mp4',
      originalPath: file,
      extension: 'mp4',
      fileSize: 16,
      width: 0,
      height: 0,
      checksum,
      modifiedAt: 1,
      mediaKind: 'VIDEO',
    },
  ]);
  const source = repos.annotationRepo.getAnnotationByImage(image(0).id)!.objects[0]!;
  const keyframe = (id: string, frameNumber: number) => ({
    ...source,
    id,
    frameNumber,
    trackId: 'track_1',
  });
  const draft = (objects: DraftPayload['objects']): DraftPayload => ({
    imageId: video!.id,
    workspaceId,
    classKey: null,
    viewKey: null,
    componentVisibility: {},
    boxes: [],
    redactions: [],
    objects,
  });
  const submit = (objects: DraftPayload['objects']) =>
    actions.submitImageAction(draft(objects), 'objects');

  const unknownSize = await submit([keyframe('v1', 0)]);
  assert.match(unknownSize.ok ? '' : unknownSize.errors[0]!, /video size is unknown/);
  repos.imageRepo.updateVideoProbe(video!.id, {
    width: 640,
    height: 360,
    durationMs: 1000,
    fps: 10,
    frameCount: 10,
  });

  const mixed = await submit([
    keyframe('v1', 0),
    { ...keyframe('v2', 3), geometry: { kind: 'point', point: { x: 0.5, y: 0.5 } } },
  ]);
  assert.equal(mixed.ok, false);

  const result = await submit([keyframe('v1', 0), keyframe('v2', 3)]);
  assert.deepEqual(result.ok ? [] : result.errors, []);
  assert.equal(repos.imageRepo.getImage(video!.id)!.status, 'ANNOTATED');
  const dir = output('ANNOTATED', 'objects', 'all', 'annotations');
  const xml = readFileSync(path.join(dir, 'objects_002.xml'), 'utf8');
  assert.equal(xml.match(/keyframe=/g)?.length, 5);
  assert.ok(existsSync(path.join(dir, 'objects_002.json')));
  assert.ok(!result.ok || !result.outputs.some((f) => f.endsWith('.mp4')));
});

test('a moved photo is found again; a changed photo is not exported', async () => {
  mkdirSync(path.join(sourceDir, 'moved'));
  const moved = path.join(sourceDir, 'moved', 'b.jpg');
  renameSync(image(1).originalPath, moved);
  await scan();
  assert.equal(image(1).originalPath, moved);
  assert.equal(repos.imageRepo.listImages(workspaceId).length, 3);

  await writePhoto(moved, '#ffffff', 300);
  const result = await actions.submitImageAction(payload(1), 'components');
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.errors[0]!, /changed after import/);
});

test('a backup is a complete copy of the database', async () => {
  const { backupWorkspaceAction } = await import('./backup');
  const target = path.join(root, 'backup');
  mkdirSync(target);
  const result = await backupWorkspaceAction(workspaceId, target);
  assert.equal(result.error, undefined);
  const copy = new Database(path.join(result.path!, 'deshia.db'), { readonly: true });
  assert.deepEqual(copy.prepare('select count(*) as n from annotations').get(), { n: 3 });
  copy.close();
});

test('a backup can be restored, and a bad one changes nothing', async () => {
  const { backupWorkspaceAction, restoreBackupAction } = await import('./backup');
  const target = path.join(root, 'restore');
  mkdirSync(target);
  const { path: good } = await backupWorkspaceAction(workspaceId, target);
  const name = () => repos.workspaceRepo.getWorkspace(workspaceId)?.name;
  repos.workspaceRepo.renameWorkspace(workspaceId, 'Changed later');

  const checked = await restoreBackupAction(good!, false);
  assert.ok(checked.ok && checked.backup.images === 3 && !checked.previousDatabase);
  assert.equal((await restoreBackupAction(target, true)).ok, false, 'not a backup folder');

  // Same checksum in the manifest, so only the version check can refuse it.
  const { sha256OfFile } = await import('@/core/scanner/checksum');
  const newer = path.join(root, 'newer');
  cpSync(good!, newer, { recursive: true });
  const file = path.join(newer, 'deshia.db');
  const tampered = new Database(file);
  tampered
    .prepare('insert into __drizzle_migrations (hash, created_at) values (?, ?)')
    .run('x', 9e15);
  tampered.close();
  const damaged = await restoreBackupAction(newer, true);
  assert.match(damaged.ok ? '' : damaged.error, /was changed/);
  const manifest = path.join(newer, 'manifest.json');
  const json = JSON.parse(readFileSync(manifest, 'utf8'));
  json.database.sha256 = await sha256OfFile(file);
  writeFileSync(manifest, JSON.stringify(json));
  const tooNew = await restoreBackupAction(newer, true);
  assert.match(tooNew.ok ? '' : tooNew.error, /newer version/);
  assert.equal(name(), 'Changed later');

  await restoreBackupAction(good!, true); // The page refresh fails outside Next.js.
  assert.equal(name(), 'Test');
  assert.equal(repos.annotationRepo.getAnnotationByImage(image(1).id)?.status, 'SUBMITTED');
  const kept = readdirSync(root).filter((f) => f.startsWith('before-restore-'));
  assert.equal(kept.length, 1);
  const previous = new Database(path.join(root, kept[0]!), { readonly: true });
  assert.deepEqual(previous.prepare('select name from workspaces').get(), {
    name: 'Changed later',
  });
  previous.close();
  assert.ok(!existsSync(path.join(root, 'deshia.db.restore')));
});

test('an output folder that is already in use is refused', async () => {
  const { createWorkspaceAction } = await import('./workspace');
  const create = () => createWorkspaceAction({ name: 'Second', sourceDir, outputDir });
  const shared = await create();
  assert.match(shared.ok ? '' : shared.error, /already belongs to a workspace/);

  // Deleting a workspace keeps its exports, so the folder stays taken.
  repos.workspaceRepo.deleteWorkspace(workspaceId);
  const leftovers = await create();
  assert.match(leftovers.ok ? '' : leftovers.error, /contains exported files/);
});
