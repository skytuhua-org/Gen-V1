import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ResourceGrant } from '../packages/contracts/index.ts';
import { Service } from '../packages/core/service.ts';
import { Store } from '../packages/storage/store.ts';
import { useBundledBrowserServer } from './fixtures/bundled-browser-server.ts';

function makeService() {
  const dir = mkdtempSync(join(tmpdir(), 'gen-artifact-attach-'));
  const store = new Store(dir);
  const service = new Service(store, { configure: () => {}, models: async () => [], start: async () => { throw new Error('unused'); } } as never);
  return { dir, store, service, close: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const tinyPngBase64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]).toString('base64');

describe('artifact-sourced attachment provenance in Service (resource.upload)', () => {
  it('persists artifact provenance, replays idempotently without duplicates, and leaves plain uploads without provenance', async () => {
    const { store, service, close } = makeService();
    try {
      const thread = (await service.command({ id: 't-create', type: 'thread.create', payload: { title: 'Catalog' } })).result as { id: string };
      const artCmd = {
        id: 'upload-sig-1',
        type: 'resource.upload',
        threadId: thread.id,
        payload: {
          name: 'signature.png',
          mimeType: 'image/png',
          base64: tinyPngBase64,
          provenance: { kind: 'artifact', artifactId: 'art-catalog', artifactTitle: 'Component catalog' },
        },
      };
      const first = (await service.command(artCmd)).result as ResourceGrant;
      expect(first.kind).toBe('attachment');
      expect(first.label).toBe('signature.png');
      expect(first.provenance).toEqual({ kind: 'artifact', artifactId: 'art-catalog', artifactTitle: 'Component catalog' });

      // Exact command replay returns the original grant without creating a duplicate chip.
      const replay = (await service.command(artCmd)).result as ResourceGrant;
      expect(replay.id).toBe(first.id);
      expect(store.all<ResourceGrant>('resource', thread.id)).toHaveLength(1);

      // Normal file upload without provenance keeps provenance undefined.
      const plain = (await service.command({
        id: 'upload-plain-1',
        type: 'resource.upload',
        threadId: thread.id,
        payload: { name: 'report.pdf', mimeType: 'application/pdf', base64: Buffer.from('pdf').toString('base64') },
      })).result as ResourceGrant;
      expect(plain.provenance).toBeUndefined();
    } finally {
      close();
    }
  });

  it('rejects malformed provenance on resource.upload without storing a grant', async () => {
    const { store, service, close } = makeService();
    try {
      const thread = (await service.command({ id: 't-create', type: 'thread.create', payload: { title: 'Catalog' } })).result as { id: string };
      for (const bad of [
        { kind: 'other', artifactId: 'a1', artifactTitle: 'Catalog' },
        { kind: 'artifact', artifactId: '   ', artifactTitle: 'Catalog' },
        { kind: 'artifact', artifactId: 'a1', artifactTitle: '' },
        ['artifact'],
      ]) {
        await expect(service.command({
          id: `bad-${Math.random()}`,
          type: 'resource.upload',
          threadId: thread.id,
          payload: { name: 'signature.png', mimeType: 'image/png', base64: tinyPngBase64, provenance: bad },
        })).rejects.toThrow(/Invalid attachment provenance/);
      }
      expect(store.all<ResourceGrant>('resource', thread.id)).toHaveLength(0);
    } finally {
      close();
    }
  });
});

const attachNoticeCss = `${readFileSync('apps/web/src/styles.css', 'utf8')}\n${readFileSync('apps/web/src/composer-entry.css', 'utf8')}`;

const browserFixture = useBundledBrowserServer(`
  import React, { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { ComposerAttachments, ComposerAttachNotice, useArtifactAttachNotice } from './apps/web/src/ComposerAttachments';

  const makeGrant = (id, label, provenance) => ({
    id,
    threadId: 't1',
    path: '/tmp/' + label,
    label,
    kind: 'attachment',
    writable: false,
    createdAt: '',
    ...(provenance ? { provenance } : {}),
  });

  function Host() {
    const [resources, setResources] = useState([makeGrant('r-base', 'agreement.pdf')]);
    const [failRemove, setFailRemove] = useState(false);
    const [dismissMs] = useState(() => (window as any).__dismissMs ?? 8000);
    const attachNotice = useArtifactAttachNotice({
      dismissMs,
      onRemoveResource: async (resource) => {
        if (failRemove) throw new Error('Network error');
        setResources((list) => list.filter((x) => x.id !== resource.id));
      },
    });
    (window as any).__setFailRemove = setFailRemove;
    (window as any).__addPlain = (id, label) => setResources((list) => [...list, makeGrant(id, label)]);
    (window as any).__addArtifact = (id, label, title) =>
      setResources((list) => [...list, makeGrant(id, label, { kind: 'artifact', artifactId: 'art-1', artifactTitle: title })]);

    return (
      <div className="app-shell" style={{ padding: 16 }}>
        <button
          id="artifact-action"
          type="button"
          onClick={() => (window as any).__addArtifact('r-sig', 'signature.png', 'Component catalog')}
        >
          Another style
        </button>
        <div className="composer-dock" style={{ marginTop: 24, maxWidth: '100%' }}>
          <ComposerAttachNotice
            notice={attachNotice.notice}
            undoing={attachNotice.undoing}
            onUndo={(resource) => void attachNotice.removeResource(resource)}
            onPause={attachNotice.pause}
            onResume={attachNotice.resume}
          />
          <form className="composer" style={{ border: '1px solid var(--border)', borderRadius: 12, padding: 10 }}>
            <ComposerAttachments
              resources={resources}
              onRemoveResource={attachNotice.removeResource}
              onArtifactAttached={attachNotice.showAttached}
              externalAnnouncement={attachNotice.announcement}
              announceRemovalExternally
            />
          </form>
        </div>
      </div>
    );
  }
  createRoot(document.getElementById('root')).render(<Host />);
`, {
  edgeOnWindows: true,
  html: `<!doctype html><html><head><style>${attachNoticeCss}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`,
});

describe('artifact attach notice, chip provenance, undo, and a11y in real browser', () => {
  it('shows inline notice above composer, preserves focus, exposes aria-describedby provenance, and supports Undo', async () => {
    const page = await browserFixture.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${browserFixture.origin}/`);

    const action = page.locator('#artifact-action');
    await action.focus();
    await page.keyboard.press('Enter');

    const notice = page.locator('.composer-attach-notice');
    await expect.poll(async () => notice.isVisible()).toBe(true);
    expect(await notice.locator('.composer-attach-notice-text').textContent()).toBe('Attached signature.png from Component catalog');
    expect(await notice.locator('.composer-attach-notice-undo').textContent()).toBe('Undo');

    // Focus must stay on the activated artifact control.
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('artifact-action');

    // Notice is positioned above the composer form with 8px bottom margin.
    const geometry = await page.evaluate(() => {
      const n = document.querySelector('.composer-attach-notice')!.getBoundingClientRect();
      const f = document.querySelector('form.composer')!.getBoundingClientRect();
      return { above: n.bottom <= f.top, gap: Math.round(f.top - n.bottom), rightAligned: Math.abs(n.right - f.right) <= 2 };
    });
    expect(geometry.above).toBe(true);
    expect(geometry.gap).toBe(8);
    expect(geometry.rightAligned).toBe(true);

    // Polite live-region announcement.
    await expect.poll(async () => page.locator('[role="status"]').first().textContent()).toBe('signature.png added to attachments');

    // Chip provenance via aria-describedby.
    const describedText = await page.evaluate(() => {
      const chip = document.querySelector('.resource-chip[data-source="artifact"]');
      const id = chip?.getAttribute('aria-describedby');
      return id ? document.getElementById(id)?.textContent : null;
    });
    expect(describedText).toBe('Added by "Component catalog"');

    // Undo removes only signature.png, keeps agreement.pdf, clears notice, and announces removal.
    await notice.locator('.composer-attach-notice-undo').click();
    await expect.poll(async () => page.locator('.composer-attach-notice').count()).toBe(0);
    await expect.poll(async () => page.locator('.resource-chip').count()).toBe(1);
    expect(await page.locator('.resource-chip').first().textContent()).toContain('agreement.pdf');
    await expect.poll(async () => page.locator('[role="status"]').first().textContent()).toBe('signature.png removed');
  });

  it('keeps chip and displays recovery error in the same notice region when Undo/removal fails', async () => {
    const page = await browserFixture.newPage();
    await page.goto(`${browserFixture.origin}/`);
    await page.locator('#artifact-action').click();
    await expect.poll(async () => page.locator('.composer-attach-notice').isVisible()).toBe(true);

    await page.evaluate(() => { (window as any).__setFailRemove(true); });
    await page.locator('.composer-attach-notice-undo').click();

    await expect.poll(async () => page.locator('.composer-attach-notice[role="alert"]').isVisible()).toBe(true);
    expect(await page.locator('.composer-attach-notice-text').textContent()).toBe('Could not remove signature.png. Try again.');
    expect(await page.locator('.resource-chip[data-source="artifact"]').count()).toBe(1);
  });

  it('does not show attach notice for ordinary file uploads and respects reduced motion and 400px narrow layout', async () => {
    const page = await browserFixture.newPage();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 400, height: 700 });
    await page.goto(`${browserFixture.origin}/`);

    // Ordinary file upload keeps existing status copy and does not open the artifact notice.
    await page.evaluate(() => { (window as any).__addPlain('r-plain', 'report.pdf'); });
    await expect.poll(async () => page.locator('[role="status"]').first().textContent()).toBe('Attached report.pdf');
    expect(await page.locator('.composer-attach-notice').count()).toBe(0);

    // Artifact attach under reduced-motion and 400px viewport has no animation transform and no overflow.
    await page.locator('#artifact-action').focus();
    await page.keyboard.press('Space');
    const notice = page.locator('.composer-attach-notice');
    await expect.poll(async () => notice.isVisible()).toBe(true);
    const check = await page.evaluate(() => {
      const el = document.querySelector('.composer-attach-notice') as HTMLElement;
      const cs = getComputedStyle(el);
      return {
        animationName: cs.animationName,
        transform: cs.transform,
        overflows: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });
    expect(check.animationName).toBe('none');
    expect(check.transform).toBe('none');
    expect(check.overflows).toBe(false);
  });

  it('pauses auto-dismiss while hovered/focused and dismisses after leaving', async () => {
    const page = await browserFixture.newPage();
    await page.addInitScript(() => { (window as any).__dismissMs = 250; });
    await page.goto(`${browserFixture.origin}/`);
    await page.locator('#artifact-action').click();
    const notice = page.locator('.composer-attach-notice');
    await expect.poll(async () => notice.isVisible()).toBe(true);

    // Focus the Undo button to pause auto-dismiss past the 250ms budget.
    await notice.locator('.composer-attach-notice-undo').focus();
    await page.waitForTimeout(350);
    expect(await notice.isVisible()).toBe(true);

    // Blur to resume and let it auto-dismiss.
    await page.locator('#artifact-action').focus();
    await expect.poll(async () => page.locator('.composer-attach-notice').count()).toBe(0);
  });
});
