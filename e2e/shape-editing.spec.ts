import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Geometry } from '../src/core/geometry/types';

/** Move, resize and rotate shapes on the real canvas, then check what was exported. */

type Point = [number, number];

/** Open a square photo in the Objects editor with a label picked. */
async function openEditor(page: Page) {
  const root = mkdtempSync(join(tmpdir(), 'deshia-shapes-e2e-'));
  const sourceDir = join(root, 'source');
  const outputDir = join(root, 'out');
  mkdirSync(sourceDir);
  mkdirSync(outputDir);
  await sharp({ create: { width: 400, height: 400, channels: 3, background: '#777777' } })
    .png()
    .toFile(join(sourceDir, 'scene.png'));

  await page.goto('/');
  await page.getByPlaceholder('Rickshaw dataset').fill('E2E Shapes');
  await page.getByPlaceholder('/path/to/source/images').fill(sourceDir);
  await page.getByPlaceholder('/path/to/output').fill(outputDir);
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await page.waitForURL(/\/workspace\/[^/]+$/);
  await page.getByRole('button', { name: /Scan source/ }).click();
  await expect(page.getByText(/1 imported/)).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /Start annotating/ }).click();
  await page.waitForURL(/\/annotate/);
  await page.getByRole('button', { name: 'Objects', exact: true }).click();
  await page
    .getByRole('button', { name: /Rickshaw Body/ })
    .first()
    .click();
  await expect(page.locator('section canvas').first()).toBeVisible();
  return outputDir;
}

async function drag(page: Page, from: Point, to: Point) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 5 });
  await page.mouse.move(...to, { steps: 5 });
  await page.mouse.up();
}

/** Map 0..1 image positions to the screen, as the canvas fits the photo between its rails. */
async function imageToScreen(page: Page) {
  const area = (await page.locator('section canvas').first().boundingBox())!;
  const toolRail = 80;
  const zoomRail = 52;
  const free = area.width - toolRail - zoomRail;
  const side = Math.min(free, area.height);
  const left = area.x + toolRail + (free - side) / 2;
  const top = area.y + (area.height - side) / 2;
  return (x: number, y: number): Point => [left + x * side, top + y * side];
}

async function drawTriangle(page: Page, at: (x: number, y: number) => Point) {
  await page.getByRole('button', { name: 'Polygon', exact: true }).click();
  const corners: Point[] = [at(0.4, 0.4), at(0.6, 0.4), at(0.5, 0.6), at(0.4, 0.4)];
  for (const corner of corners) {
    await page.mouse.click(...corner);
    await page.waitForTimeout(450); // Two quick clicks would count as a double click.
  }
  await expect(page.getByText(/Objects \(1\)/)).toBeVisible();
  await page.getByRole('button', { name: 'Select', exact: true }).click();
}

/** Submit the only image and read its one exported shape. */
async function submitAndRead(page: Page, outputDir: string): Promise<Geometry> {
  await page.getByRole('button', { name: 'Submit' }).click();
  await page.waitForURL(/\/workspace\/[^/]+$/, { timeout: 20_000 }); // No image is left.
  const dir = join(outputDir, 'DeshiA_Output', 'ANNOTATED', 'objects', 'all', 'annotations');
  const project = JSON.parse(readFileSync(join(dir, 'objects_000.json'), 'utf8')) as {
    objects: Array<{ geometry: Geometry }>;
  };
  expect(project.objects).toHaveLength(1);
  return project.objects[0]!.geometry;
}

function expectPoints(geometry: Geometry, expected: Point[]) {
  if (geometry.kind !== 'polygon') throw new Error(`Expected a polygon, got ${geometry.kind}.`);
  expect(geometry.points).toHaveLength(expected.length);
  geometry.points.forEach((p, i) => {
    expect(Math.abs(p.x - expected[i]![0])).toBeLessThan(0.02);
    expect(Math.abs(p.y - expected[i]![1])).toBeLessThan(0.02);
  });
}

test.describe('DeshiA shape editing', () => {
  test('a moved polygon lands where it was dropped', async ({ page }) => {
    const out = await openEditor(page);
    const at = await imageToScreen(page);
    await drawTriangle(page, at);
    await drag(page, at(0.5, 0.47), at(0.6, 0.57));
    expectPoints(await submitAndRead(page, out), [
      [0.5, 0.5],
      [0.7, 0.5],
      [0.6, 0.7],
    ]);
  });

  test('a resized polygon keeps its points', async ({ page }) => {
    const out = await openEditor(page);
    const at = await imageToScreen(page);
    await drawTriangle(page, at);
    await page.mouse.click(...at(0.5, 0.47));
    // The bottom-right handle of its frame; the top-left corner stays fixed.
    await drag(page, at(0.6, 0.6), at(0.8, 0.8));
    expectPoints(await submitAndRead(page, out), [
      [0.4, 0.4],
      [0.8, 0.4],
      [0.6, 0.8],
    ]);
  });

  test('a rotated box turns around its center', async ({ page }) => {
    const out = await openEditor(page);
    const at = await imageToScreen(page);
    await page.getByRole('button', { name: 'Rotated box', exact: true }).click();
    await drag(page, at(0.3, 0.4), at(0.7, 0.6));
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.mouse.click(...at(0.5, 0.5));
    // Konva draws the rotation handle 50px outside the top edge.
    const [x, top] = at(0.5, 0.4);
    const [right, y] = at(0.6, 0.5);
    await drag(page, [x, top - 50], [right + 50, y]);
    const g = await submitAndRead(page, out);
    if (g.kind !== 'rotated_box') throw new Error(`Expected a rotated box, got ${g.kind}.`);
    expect(Math.abs(g.angle - 90)).toBeLessThan(2);
    expect(Math.abs(g.cx - 0.5)).toBeLessThan(0.01);
    expect(Math.abs(g.cy - 0.5)).toBeLessThan(0.01);
    expect(Math.abs(g.w - 0.4)).toBeLessThan(0.01);
  });

  test('a box dragged past the edge stops there at full size', async ({ page }) => {
    const out = await openEditor(page);
    const at = await imageToScreen(page);
    await drag(page, at(0.6, 0.4), at(0.9, 0.6)); // Picking a label armed the rectangle.
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await drag(page, at(0.75, 0.5), at(0.95, 0.5));
    const g = await submitAndRead(page, out);
    if (g.kind !== 'box') throw new Error(`Expected a box, got ${g.kind}.`);
    expect(g.box.xMax).toBeLessThanOrEqual(1);
    expect(Math.abs(g.box.xMax - 1)).toBeLessThan(0.001);
    expect(Math.abs(g.box.xMax - g.box.xMin - 0.3)).toBeLessThan(0.01);
  });
});
