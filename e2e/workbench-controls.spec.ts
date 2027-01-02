import { test, expect } from '@playwright/test';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

/** Zoom, panels and keyboard shortcuts of the Components workflow, and the image list. */
test('annotate with the keyboard on a zoomed and panned photo', async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), 'deshia-controls-e2e-'));
  const sourceDir = join(root, 'source');
  const outputDir = join(root, 'out');
  mkdirSync(sourceDir);
  mkdirSync(outputDir);
  for (const [name, background] of [
    ['a.png', '#446688'],
    ['b.png', '#886644'],
  ] as const) {
    await sharp({ create: { width: 400, height: 400, channels: 3, background } })
      .png()
      .toFile(join(sourceDir, name));
  }

  await page.goto('/');
  await page.getByPlaceholder('Rickshaw dataset').fill('E2E Controls');
  await page.getByPlaceholder('/path/to/source/images').fill(sourceDir);
  await page.getByPlaceholder('/path/to/output').fill(outputDir);
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await page.waitForURL(/\/workspace\/[^/]+$/);
  await page.getByRole('button', { name: /Scan source/ }).click();
  await expect(page.getByText(/2 imported/)).toBeVisible({ timeout: 30_000 });

  // The list shows real previews, and a click anywhere on a row opens the photo.
  const preview = page.locator('tbody img').first();
  await expect.poll(() => preview.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(96);
  await page
    .getByRole('row', { name: /a\.png/ })
    .getByText('400×400')
    .click();
  await page.waitForURL(/\/annotate/);
  await expect(page.getByText('1 of 2')).toBeVisible();

  await page.getByLabel('Class', { exact: true }).selectOption({ label: 'Rickshaw' });
  await page.getByLabel('View', { exact: true }).selectOption({ label: 'Back' });

  const canvas = page.locator('section canvas').first();
  await expect(canvas).toBeVisible();
  const narrow = (await canvas.boundingBox())!.width;
  await page.keyboard.press('[');
  await page.keyboard.press(']');
  await expect(page.getByText(/Boxes \(0\)/)).toBeHidden();
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThan(narrow + 300);

  // Twice zoomed in about the middle of the canvas, then the photo is dragged by (-60, 40).
  const area = (await canvas.boundingBox())!;
  const middle = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  await page.keyboard.press('+');
  await page.keyboard.press('+');
  await page.mouse.move(middle.x, middle.y);
  await page.mouse.down();
  await page.mouse.move(middle.x - 60, middle.y + 40, { steps: 4 });
  await page.mouse.up();

  const zoom = 1.25 * 1.25;
  const side = Math.min(area.width - 52, area.height);
  const left = middle.x - 26 * zoom - (side * zoom) / 2 - 60;
  const top = middle.y - (side * zoom) / 2 + 40;
  const at = (x: number, y: number) => [left + x * side * zoom, top + y * side * zoom] as const;

  await page.keyboard.press('1');
  await page.mouse.move(...at(0.4, 0.4));
  await page.mouse.down();
  await page.mouse.move(...at(0.6, 0.7), { steps: 6 });
  await page.mouse.up();

  await page.keyboard.press('f');
  await page.keyboard.press(']');
  await expect(page.getByText(/Boxes \(1\)/)).toBeVisible();

  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await page.keyboard.press('d');
  await expect(page.getByText('2 of 2')).toBeVisible();
  await page.keyboard.press('a');
  await expect(page.getByText('1 of 2')).toBeVisible();
  await expect(page.getByText(/Boxes \(1\)/)).toBeVisible();

  await page.keyboard.press('[');
  await page.getByRole('button', { name: 'Not visible' }).last().click();
  await expect(page.getByText('Ready to submit.')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByText('1/2 done')).toBeVisible({ timeout: 30_000 });

  const xml = readFileSync(
    join(
      outputDir,
      'DeshiA_Output/ANNOTATED/rickshaw/back/annotations/annotated_rickshaw_back_000.xml',
    ),
    'utf8',
  );
  const edge = (tag: string) => Number(new RegExp(`<${tag}>(\\d+)</${tag}>`).exec(xml)![1]);
  for (const [tag, expected] of [
    ['xmin', 160],
    ['ymin', 160],
    ['xmax', 240],
    ['ymax', 280],
  ] as const) {
    expect(Math.abs(edge(tag) - expected), tag).toBeLessThanOrEqual(3);
  }
});

test('closing the recovery window restores the unsaved work', async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), 'deshia-recovery-e2e-'));
  const sourceDir = join(root, 'source');
  const outputDir = join(root, 'out');
  mkdirSync(sourceDir);
  mkdirSync(outputDir);
  await sharp({ create: { width: 400, height: 400, channels: 3, background: '#446688' } })
    .png()
    .toFile(join(sourceDir, 'a.png'));

  await page.goto('/');
  await page.getByPlaceholder('Rickshaw dataset').fill('E2E Recovery');
  await page.getByPlaceholder('/path/to/source/images').fill(sourceDir);
  await page.getByPlaceholder('/path/to/output').fill(outputDir);
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await page.waitForURL(/\/workspace\/[^/]+$/);
  await page.getByRole('button', { name: /Scan source/ }).click();
  await expect(page.getByText(/1 imported/)).toBeVisible({ timeout: 30_000 });
  await page.getByRole('row', { name: /a\.png/ }).click();
  await page.waitForURL(/\/annotate/);

  // No save reaches the server, so the edit exists only in this browser.
  await page.route('**/*', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  );
  const classSelect = page.getByLabel('Class', { exact: true });
  await classSelect.selectOption({ label: 'Rickshaw' });
  await expect(page.getByText(/Lost connection/).first()).toBeVisible();
  await page.unrouteAll();
  await page.reload();

  await expect(page.getByText('Recover unsaved work?')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Recover unsaved work?')).toBeHidden();
  await expect(classSelect).toHaveValue('rickshaw');
});
