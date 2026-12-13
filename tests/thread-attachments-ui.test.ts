import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { useBundledBrowserServer } from './fixtures/bundled-browser-server.ts';

const stylesCss = readFileSync('apps/web/src/styles.css', 'utf8');
const composerCss = readFileSync('apps/web/src/composer-entry.css', 'utf8');

const browserFixture = useBundledBrowserServer(`
  import React, { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { ComposerAttachments } from './apps/web/src/ComposerAttachments';
  import { MessageAttachments } from './apps/web/src/MessageAttachments';

  function Host() {
    const [resources, setResources] = useState([
      { id: 'att-1', threadId: 't1', kind: 'attachment', path: '/tmp/agreement.pdf', label: 'agreement.pdf', writable: false, createdAt: '' },
      { id: 'att-2', threadId: 't1', kind: 'attachment', path: '/tmp/very-long-architecture-specification-diagram-export.png', label: 'very-long-architecture-specification-diagram-export.png', writable: false, createdAt: '' },
      { id: 'file-1', threadId: 't1', kind: 'file', path: '/tmp/readme.md', label: 'readme.md', writable: true, createdAt: '' },
    ]);
    const [sent, setSent] = useState([]);
    const sendAccepted = () => {
      const pending = resources.filter(r => r.kind === 'attachment' && !r.consumedByInputId);
      setResources(list => list.map(r => r.kind === 'attachment' && !r.consumedByInputId ? { ...r, consumedByInputId: 'cmd-1' } : r));
      setSent(pending.map(r => ({ id: r.id, label: r.label, writable: r.writable })));
    };
    (window as any).__sendAccepted = sendAccepted;
    return (
      <div className="app-shell" data-panel-animations="false" style={{ width: '360px', padding: '12px' }}>
        <div className="message message-user">
          <div className="message-content">
            <div>Review these files</div>
            <MessageAttachments attachments={sent} />
          </div>
        </div>
        <ComposerAttachments resources={resources} />
      </div>
    );
  }
  createRoot(document.getElementById('root')).render(<Host />);
`, {
  edgeOnWindows: true,
  html: `<!doctype html><style>${stylesCss}\n${composerCss}</style><div id="root"></div><script src="/bundle.js"></script>`,
});

it('clears consumed attachments from tray, preserves persistent grants, and renders accessible wrapping links on sent bubble', async () => {
  const page = await browserFixture.newPage();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 400, height: 700 });
  await page.goto(`${browserFixture.origin}/`);

  // Before send: 2 pending attachments + 1 persistent file grant in tray; no sent attachment list.
  await expect.poll(async () => page.locator('.composer-attachment-band .resource-chip').count()).toBe(3);
  await expect.poll(async () => page.locator('.message-attachments').count()).toBe(0);

  // Simulate accepted send transaction marking only kind=attachment grants as consumed.
  await page.evaluate(() => { (window as any).__sendAccepted(); });

  // Tray clears consumed attachments immediately while persistent file grant remains independent.
  await expect.poll(async () => page.locator('.composer-attachment-band .resource-chip').count()).toBe(1);
  expect(await page.locator('.composer-attachment-band .resource-chip').textContent()).toContain('readme.md');

  // Sent bubble renders <ul aria-label="2 attachments"> with authorized download links and read-only semantics.
  const list = page.locator('.message-user .message-attachments');
  expect(await list.getAttribute('aria-label')).toBe('2 attachments');
  const links = list.locator('a.message-attachment-chip');
  expect(await links.count()).toBe(2);
  expect(await links.nth(0).getAttribute('href')).toBe('/api/resources/att-1/content');
  expect(await links.nth(0).getAttribute('aria-label')).toBe('agreement.pdf, read only');
  expect(await links.nth(1).getAttribute('href')).toBe('/api/resources/att-2/content');
  expect(await links.nth(1).getAttribute('aria-label')).toBe('very-long-architecture-specification-diagram-export.png, read only');
  expect(await list.locator('button').count()).toBe(0);
  expect(await list.locator('.message-attachment-readonly').count()).toBe(2);

  // Keyboard focus reaches chips in order and wraps cleanly within the 400px narrow viewport.
  await links.nth(0).focus();
  expect(await page.evaluate(() => document.activeElement?.getAttribute('href'))).toBe('/api/resources/att-1/content');
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('href'))).toBe('/api/resources/att-2/content');

  const metrics = await page.evaluate(() => {
    const bubble = document.querySelector('.message-user .message-content')!.getBoundingClientRect();
    const chips = Array.from(document.querySelectorAll('.message-attachment-chip')).map(el => el.getBoundingClientRect());
    const labelWidths = Array.from(document.querySelectorAll('.message-attachment-label')).map(el => el.getBoundingClientRect().width);
    return { bubbleRight: bubble.right, chips, labelWidths };
  });
  for (const chip of metrics.chips) {
    expect(chip.height).toBeCloseTo(24, 0);
    expect(chip.right).toBeLessThanOrEqual(metrics.bubbleRight + 1);
  }
  expect(metrics.labelWidths[1]!).toBeLessThanOrEqual(160.5);
});
