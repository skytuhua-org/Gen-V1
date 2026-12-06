import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {readFile} from 'node:fs/promises';
import {chromium, type Browser} from '@playwright/test';

/** While an artifact is pending its body must never paint an empty region. */
describe('artifact-restoring placeholder', () => {
  let browser: Browser, css: string;
  beforeAll(async () => {
    css = await readFile('apps/web/src/styles.css', 'utf8');
    browser = await chromium.launch({headless: true, ...(process.platform === 'win32' ? {channel: 'msedge'} : {})});
  });
  afterAll(async () => { await browser?.close(); });

  it('covers the reserved content region while artifact content is pending', async () => {
    const page = await browser.newPage();
    await page.setContent(`<style>${css}</style><div class="artifact artifact-frame-card" data-artifact-pending><div class="artifact-body" aria-busy="true"><div class="artifact-content" style="height:40px"></div><div class="artifact-restoring"><p role="status">Restoring Signed PDF…</p></div></div></div>`);
    const restoring = page.locator('.artifact-restoring');
    const styles = await restoring.evaluate(el => getComputedStyle(el));
    expect(styles.display).toBe('flex');
    expect(styles.position).toBe('absolute');
    expect(await page.locator('.artifact-restoring [role="status"]').innerText()).toBe('Restoring Signed PDF…');
    const box = await restoring.boundingBox(), body = await page.locator('.artifact-body').boundingBox();
    expect(box!.height).toBe(body!.height);
    expect(await page.getByRole('status').isVisible()).toBe(true);
    await page.close();
  });

  it('covers the reserved content region inside the canvas frame', async () => {
    const page = await browser.newPage();
    await page.setContent(`<style>${css}</style><div class="artifact artifact-frame-canvas" data-artifact-pending><div class="artifact-body" aria-busy="true"><div class="artifact-content" style="height:40px"></div><div class="artifact-restoring"><p role="status">Restoring</p></div></div></div>`);
    const box = await page.locator('.artifact-restoring').boundingBox(), body = await page.locator('.artifact-body').boundingBox();
    expect(box!.height).toBe(body!.height);
    expect(await page.getByRole('status').isVisible()).toBe(true);
    await page.close();
  });

  it('does not move the transcript below when the indicator swaps to content', async () => {
    const page = await browser.newPage();
    await page.setContent(`<style>${css}</style><div class="artifact artifact-frame-card" data-artifact-pending><div class="artifact-body" aria-busy="true"><div class="artifact-content" style="height:40px"></div><div class="artifact-restoring"><p role="status">Restoring…</p></div></div></div><p id="below">next message</p>`);
    const before = (await page.locator('#below').boundingBox())!.y;
    await page.evaluate(() => {
      document.querySelector('.artifact')!.removeAttribute('data-artifact-pending');
      document.querySelector('.artifact-restoring')!.remove();
    });
    const after = (await page.locator('#below').boundingBox())!.y;
    expect(after).toBe(before);
    await page.close();
  });
});
