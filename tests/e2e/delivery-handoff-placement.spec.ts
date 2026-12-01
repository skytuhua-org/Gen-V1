import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { taskDesignScenes } from '../../scripts/task-design-scenes';
import { serveTaskFixture, taskFixture } from './task-interface-fixture';

test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });

test('desktop delivery keeps the form reachable beside the same docked and floated draft', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const scene = taskDesignScenes().find(item => item.id === 'delivery')!;
  const snapshot = taskFixture(scene.spec, scene.inputs, scene.values);
  snapshot.settings.theme = 'dark';
  snapshot.messages[0].role = 'user';
  snapshot.messages[0].content = scene.request;
  snapshot.artifacts[0].actions.proposeDelivery = { kind: 'agent' };
  const host = await serveTaskFixture(page, snapshot);
  await page.goto('/');
  const documentWindow = page.getByRole('region', { name: 'Delivery handoff document window', exact: true });
  const prepare = page.getByRole('button', { name: 'Prepare download', exact: true });
  const note = page.getByRole('textbox', { name: 'Delivery note', exact: true });
  await expect(documentWindow).toHaveAttribute('data-placement', 'embedded');
  await documentWindow.getByRole('button', { name: 'Edit draft', exact: true }).click();
  const editor = documentWindow.getByRole('textbox', { name: 'Document text', exact: true });
  const originalEditor = await editor.elementHandle();
  const source = String(scene.inputs.handoff);
  const draft = source + '\n\nAttach the reviewed source.';
  await editor.fill(draft);
  await note.fill('For local review');

  const canClick = () => prepare.evaluate(button => {
    const rect = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  });
  const formUsesReleasedColumn = () => prepare.evaluate(button => {
    const split = button.closest('.surface-split')!.getBoundingClientRect();
    const form = button.closest('form')!.getBoundingClientRect();
    return { inset: Math.abs(form.left - split.left), width: form.width / split.width, right: form.right };
  });

  const dock = () => documentWindow.getByRole('button', { name: 'Dock document', exact: true }).click();
  await dock();
  await expect(documentWindow).toHaveAttribute('data-placement', 'docked');
  await expect.poll(canClick, { message: 'Prepare download remains pointer reachable after docking' }).toBe(true);
  const docked = (await documentWindow.boundingBox())!;
  const workareaRight = await documentWindow.evaluate(window => window.closest('.shell-workarea')!.getBoundingClientRect().right);
  expect(workareaRight - docked.x - docked.width).toBeCloseTo(12, 0);
  const dockedForm = await formUsesReleasedColumn();
  expect(dockedForm.inset).toBeLessThan(2);
  expect(dockedForm.width).toBeGreaterThan(.95);
  expect(docked.x).toBeGreaterThan(dockedForm.right);

  await documentWindow.getByRole('button', { name: 'Float document', exact: true }).press('Enter');
  await expect(documentWindow).toHaveAttribute('data-placement', 'floating');
  await expect.poll(canClick).toBe(true);
  const floatedForm = await formUsesReleasedColumn();
  expect(floatedForm.width).toBeGreaterThan(.95);
  expect((await documentWindow.boundingBox())!.x).toBeGreaterThan(floatedForm.right);
  expect(await editor.evaluate((node, first) => node === first, originalEditor)).toBe(true);
  await expect(editor).toHaveValue(draft);

  await dock();
  await expect(documentWindow).toHaveAttribute('data-placement', 'docked');
  const handle = documentWindow.getByRole('button', { name: 'Move Delivery handoff', exact: true });
  const beforeDrag = (await documentWindow.boundingBox())!;
  const grip = (await handle.boundingBox())!;
  await page.mouse.move(grip.x + 25, grip.y + 12);
  await page.mouse.down();
  await page.mouse.move(grip.x - 39, grip.y + 44, { steps: 4 });
  await page.mouse.up();
  await expect(documentWindow).toHaveAttribute('data-placement', 'floating');
  const afterDrag = (await documentWindow.boundingBox())!;
  expect(afterDrag.x - beforeDrag.x).toBeCloseTo(-64, 0);
  expect(afterDrag.y - beforeDrag.y).toBeCloseTo(32, 0);
  await handle.press('ArrowRight');
  expect((await documentWindow.boundingBox())!.x - afterDrag.x).toBeCloseTo(12, 0);

  await editor.press('Escape');
  await expect(documentWindow).toHaveAttribute('data-placement', 'embedded');
  await expect(editor).toBeFocused();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
  await dock();
  await expect.poll(canClick).toBe(true);
  await documentWindow.getByRole('button', { name: 'Return to handoff', exact: true }).click();
  await expect(documentWindow).toHaveAttribute('data-placement', 'embedded');
  await expect(editor).toBeFocused();
  expect(await editor.evaluate((node, first) => node === first, originalEditor)).toBe(true);

  await prepare.click();
  const submitted = () => host.commands.filter(command => command.type === 'action.submit');
  await expect.poll(submitted).toHaveLength(1);
  expect(submitted()[0].payload.actionId).toBe('proposeDelivery');
  expect(submitted()[0].payload.payload).toEqual({
    note: 'For local review', format: 'pdf', includeOriginal: true,
    document: { text: draft, baseHash: createHash('sha256').update(source).digest('hex'), sourceId: 'binding:handoff' },
  });
});
