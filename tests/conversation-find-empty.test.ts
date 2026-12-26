import { it } from 'vitest';
import { expect as browserExpect, type Page } from '@playwright/test';
import { bundledAssetPageFixture } from './fixtures/bundled-browser.ts';

// Issue #1724: the find trigger is disabled with an explanatory title while the
// transcript has no messages, the Ctrl+F shortcut is a no-op then, and the bar
// closes itself if the last message disappears while it is open.
const entry = `import { createRoot } from 'react-dom/client';
import { useRef, useState } from 'react';
import { useConversationFindControls } from './apps/web/src/ConversationFind';
function ConversationFind(props) { const find = useConversationFindControls(props); return <div className="conversation-find-owner">{find.open ? find.bar : find.trigger}</div>; }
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
const openStyled = bundledAssetPageFixture(entry, {launch: process.env.GEN_TEST_CHROMIUM_EXECUTABLE ? {executablePath: process.env.GEN_TEST_CHROMIUM_EXECUTABLE} : {}});

async function mount(): Promise<Page> {
  const page = await openStyled();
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


// PR #4076 post-review recovery regression: retrying a transcript surface
// boundary replaces the transcript element without rerendering the sibling
// Find owner. The open search must re-arm against the recovered element rather
// than continuing to observe the discarded one.
const recoveryEntry = `import { createRoot } from 'react-dom/client';
import { useRef, useState } from 'react';
import { useConversationFindControls } from './apps/web/src/ConversationFind';
function ConversationFind(props) { const find = useConversationFindControls(props); return <div className="conversation-find-owner">{find.open ? find.bar : find.trigger}</div>; }
import { SurfaceBoundary } from './apps/web/src/SurfaceBoundary';
function Transcript({ broken, messages, transcript }: { broken: boolean; messages: string[]; transcript: React.RefObject<HTMLDivElement | null> }) {
  if (broken) throw new Error('fixture transcript failure');
  return <div ref={transcript}>{messages.map((text, index) => <div key={index} data-message-id={String(index)} data-conversation-text className="message">{text}</div>)}</div>;
}
function App() {
  const transcript = useRef<HTMLDivElement>(null);
  const scope = useRef<HTMLDivElement>(null);
  const [broken, setBroken] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);
  (window as unknown as { fixture: object }).fixture = {
    seed: () => setMessages(['first needle']),
    break: () => setBroken(true),
    recover: () => { setBroken(false); setMessages(['first needle', 'noise', 'second needle']); },
  };
  return <div ref={scope}>
    <ConversationFind ownerKey="t" transcript={transcript} scope={scope} />
    <SurfaceBoundary label="conversation" resetKey="t"><Transcript broken={broken} messages={messages} transcript={transcript} /></SurfaceBoundary>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App />);
`;
const openRecovery = bundledAssetPageFixture(recoveryEntry, {launch: process.env.GEN_TEST_CHROMIUM_EXECUTABLE ? {executablePath: process.env.GEN_TEST_CHROMIUM_EXECUTABLE} : {}});
const recoveryFixture = (page: Page, action: 'seed' | 'break' | 'recover') => page.evaluate(act => (window as unknown as { fixture: Record<string, () => void> }).fixture[act](), action);

it('rescans an open search after boundary retry replaces the transcript element', async () => {
  const page = await openRecovery();
  await recoveryFixture(page, 'seed');
  await page.getByRole('button', { name: 'Find in conversation' }).click();
  await page.getByLabel('Find phrase').fill('needle');
  await browserExpect(page.locator('.conversation-find-count')).toHaveText('1 of 1');
  await recoveryFixture(page, 'break');
  const retry = page.getByRole('button', { name: 'Retry rendering' });
  await retry.waitFor();
  await recoveryFixture(page, 'recover');
  await retry.click();
  await browserExpect(page.locator('[data-message-id]')).toHaveCount(3);
  await browserExpect(page.locator('.conversation-find-count')).toHaveText('1 of 2');
  await page.close();
});
