import { afterAll, beforeAll, it } from 'vitest';
import { build } from 'esbuild';
import { chromium, expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { resolve } from 'node:path';

// Issue #1724: the find trigger is disabled with an explanatory title while the
// transcript has no messages, the Ctrl+F shortcut is a no-op then, and the bar
// closes itself if the last message disappears while it is open.
const entry = `import { createRoot } from 'react-dom/client';
import { useRef, useState } from 'react';
import { ConversationFind } from './apps/web/src/ConversationFind';
function App() {
  const transcript = useRef<HTMLDivElement>(null);
  const scope = useRef<HTMLDivElement>(null);
  const [messages, setMessages] = useState<string[]>([]);
  (window as unknown as { fixture: object }).fixture = {
    add: () => setMessages(list => [...list, 'message ' + (list.length + 1)]),
    clear: () => setMessages([]),
  };
  return <div ref={scope}>
    <ConversationFind ownerKey="t" transcript={transcript} scope={scope} />
    <div ref={transcript}>{messages.map((text, index) => <div key={index} data-message-id={String(index)} data-conversation-text className="message">{text}</div>)}</div>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App />);
`;

let browser: Browser, javascript: string, css: string;
beforeAll(async () => {
  const bundle = await build({ stdin: { contents: entry, resolveDir: resolve('.'), loader: 'tsx' }, bundle: true, write: false, outfile: 'fixture.js', format: 'iife', platform: 'browser', jsx: 'automatic', jsxImportSource: 'react', define: { 'process.env.NODE_ENV': '"production"' } });
  javascript = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text;
  css = bundle.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '';
  browser = await chromium.launch({ headless: true, ...(process.env.GEN_TEST_CHROMIUM_EXECUTABLE ? { executablePath: process.env.GEN_TEST_CHROMIUM_EXECUTABLE } : {}) });
}, 30_000);
afterAll(async () => { await browser?.close(); });

async function mount(): Promise<Page> {
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: javascript });
  await page.getByRole('button', { name: 'Find in conversation' }).waitFor();
  return page;
}
const fixture = (page: Page, action: 'add' | 'clear') => page.evaluate(act => (window as unknown as { fixture: Record<string, () => void> }).fixture[act](), action);

it('disables the trigger with the empty-transcript title at zero messages', async () => {
  const page = await mount();
  const trigger = page.getByRole('button', { name: 'Find in conversation' });
  await browserExpect(trigger).toBeDisabled();
  await browserExpect(trigger).toHaveAttribute('title', 'No messages to search');
  await page.close();
});

it('enables the trigger with the shortcut title once a message arrives', async () => {
  const page = await mount();
  await fixture(page, 'add');
  const trigger = page.getByRole('button', { name: 'Find in conversation' });
  await browserExpect(trigger).toBeEnabled();
  await browserExpect(trigger).toHaveAttribute('title', 'Find in conversation (Ctrl+F)');
  await page.close();
});

it('makes the Ctrl+F shortcut a no-op on an empty transcript', async () => {
  const page = await mount();
  await page.locator('body').click();
  await page.keyboard.press('Control+f');
  await browserExpect(page.locator('.conversation-find')).toHaveCount(0);
  await page.close();
});

it('closes the open bar when the last message disappears', async () => {
  const page = await mount();
  await fixture(page, 'add');
  const trigger = page.getByRole('button', { name: 'Find in conversation' });
  await trigger.click();
  await page.locator('.conversation-find').waitFor();
  await fixture(page, 'clear');
  await browserExpect(page.locator('.conversation-find')).toHaveCount(0);
  await browserExpect(trigger).toBeDisabled();
  await page.close();
});
