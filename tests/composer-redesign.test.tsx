import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bundledBrowserFixture } from './fixtures/bundled-browser.ts';

const records = vi.hoisted(() => new Map<string, { value: unknown; generation: string }>());
const commands = vi.hoisted(() => [] as { type: string; payload: unknown; threadId?: string }[]);

vi.mock('../apps/web/src/journal', () => ({
  journalReadRecord: async (key: string) => records.get(key),
  journalWrite: async (key: string, value: unknown) => {
    const generation = crypto.randomUUID();
    records.set(key, { value, generation });
    return generation;
  },
  journalGeneration: (key: string) => records.get(key)?.generation,
  journalCompareAndSwap: async (key: string, generation: string | undefined, value: unknown) => {
    if (records.get(key)?.generation !== generation) return false;
    records.set(key, { value, generation: crypto.randomUUID() });
    return true;
  },
}));

vi.mock('../apps/web/src/api', () => ({
  command: async (type: string, payload: unknown, threadId?: string) => {
    commands.push({ type, payload, threadId });
    return { commandId: 'cmd', seq: 1 };
  },
}));

import { migrateComposerDraftKeys } from '../apps/web/src/composer-draft-migration';

beforeEach(() => {
  records.clear();
  commands.length = 0;
});

describe('draft migration from new to real thread', () => {
  it('moves all six journal keys and Plan mode and retires source keys', async () => {
    const skill = {
      id: crypto.randomUUID(),
      name: 'Release check',
      source: 'Personal',
      ref: {
        version: 1,
        scope: { kind: 'personal' as const },
        sourceId: 'personal:test',
        skillId: 'release',
        locator: 'a'.repeat(64),
        revision: 'b'.repeat(64),
        digest: 'c'.repeat(64),
        sourceBinding: 'd'.repeat(64),
      },
    };
    const paste = {
      version: 1 as const,
      id: crypto.randomUUID(),
      createdAt: '2026-12-01T00:00:00.000Z',
      text: 'Long pasted body',
    };
    records.set('draft:new', { value: 'Draft text', generation: 'g-draft' });
    records.set('modelChoice:new', { value: 'openai/gpt-6.2-sol', generation: 'g-model' });
    records.set('thinkingExplicit:new', { value: '1', generation: 'g-explicit' });
    records.set('draft-skills:new', { value: [skill], generation: 'g-skills' });
    records.set('draft-pastes:new', { value: [paste], generation: 'g-pastes' });

    const seenTargets: string[] = [];
    const result = await migrateComposerDraftKeys({
      fromKey: 'new',
      toId: 'thread-real',
      fallbackDraft: 'fallback',
      thinkingLevel: 'high',
      retireSource: true,
      isNewThread: true,
      draftMode: 'plan',
      onTargetChanged: id => seenTargets.push(id),
    });

    expect(seenTargets).toEqual(['thread-real']);
    expect(result.source).toEqual({ value: 'Draft text', generation: 'g-draft' });
    expect(records.get('draft:thread-real')?.value).toBe('Draft text');
    expect(records.get('thinking:thread-real')?.value).toBe('high');
    expect(records.get('modelChoice:thread-real')?.value).toBe('openai/gpt-6.2-sol');
    expect(records.get('thinkingExplicit:thread-real')?.value).toBe('1');
    expect(records.get('draft-skills:thread-real')?.value).toEqual([skill]);
    expect(records.get('draft-pastes:thread-real')?.value).toEqual([paste]);
    expect(commands).toEqual([{ type: 'thread.mode', payload: { mode: 'plan' }, threadId: 'thread-real' }]);

    expect(records.get('draft:new')?.value).toBe('');
    expect(records.get('modelChoice:new')?.value).toBe('');
    expect(records.get('thinkingExplicit:new')?.value).toBe('');
    expect(records.get('draft-skills:new')?.value).toEqual([]);
    expect(records.get('draft-pastes:new')?.value).toEqual([]);
  });
});

const composerFixture = `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Composer} from './apps/web/src/Composer';
import {EMPTY_USAGE} from './packages/contracts';

const sent: unknown[] = [];
for (const name of ['SpeechRecognition', 'webkitSpeechRecognition']) Object.defineProperty(window, name, {value: undefined, writable: true, configurable: true});
(window as unknown as {__sent: unknown[]; __commands: unknown[]}).__sent = sent;
(window as unknown as {__commands: unknown[]}).__commands = [];

window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith('/api/bootstrap')) return Response.json({csrfToken: 'fixture'});
  if (url.startsWith('/api/commands')) {
    const body = JSON.parse(String(init?.body ?? '{}'));
    (window as unknown as {__commands: unknown[]}).__commands.push(body);
    if (body.type === 'message.send') sent.push(body);
    return Response.json({commandId: body.id, eventSeq: 1, result: {}});
  }
  if (url.startsWith('/api/skill-catalog')) return Response.json({scope:{kind:'personal'},sources:[],skills:[],inventoryRevision:'a'.repeat(64),nextCursor:null});
  return Response.json({});
};

const params = (window as unknown as {__opts?: {voice?: boolean; working?: boolean; messages?: boolean; plan?: boolean}}).__opts ?? {};
if (params.voice) {
  class FakeSpeechRecognition {
    continuous = false; interimResults = false; lang = 'en-US';
    onresult = null; onend = null; onerror = null; onstart = null;
    start() {} stop() {} abort() {}
  }
  (window as unknown as {SpeechRecognition?: unknown}).SpeechRecognition = FakeSpeechRecognition;
}

const models = [{id: 'openai/gpt-6.2-sol', provider: 'openai', name: 'GPT-6.2 Sol', thinkingLevels: ['low', 'high']}];
const isWorking = Boolean(params.working);
const hasMessages = Boolean(params.messages);
const isPlan = Boolean(params.plan);
const thread = {
  id: 'thread-1',
  title: 'Composer check',
  projectId: 'proj-1',
  projectName: 'Gen-V1',
  mode: isPlan ? 'plan' as const : 'build' as const,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  status: isWorking ? 'working' as const : 'ready' as const,
  epoch: 0,
  runId: isWorking ? 'run-1' : null,
  modelId: models[0].id,
  thinkingLevel: 'high',
  sessionPath: '/fixture/session.jsonl',
};
const snapshot = {
  seq: 1,
  threads: [thread],
  messages: hasMessages ? [{id: 'm1', threadId: 'thread-1', role: 'user' as const, content: 'Hi', runId: null, createdAt: '2026-12-01T00:00:00.000Z'}] : [],
  artifacts: [],
  userStates: [],
  data: [],
  requests: [],
  operations: [],
  resources: [],
  usage: {'thread-1': {...EMPTY_USAGE, contextTokens: 12000, contextWindow: 100000, sessionPercent: 18.5, weeklyPercent: 42}},
  settings: {theme: 'dark' as const, modelId: models[0].id, preferences: {sendShortcut: 'enter' as const}},
  activeThreadId: thread.id,
};

function Harness(){
  const [modelId, setModelId] = useState(models[0].id);
  return <main className="app-shell" style={{padding: 0}}>
    <Composer
      thread={thread}
      models={models}
      modelId={modelId}
      setModelId={setModelId}
      snapshot={snapshot}
      ensureThread={async () => thread.id}
      busy={false}
      runAction={fn => fn()}
      refresh={async () => {}}
      setup={() => {}}
      openResource={() => {}}
      reportError={() => {}}
    />
  </main>;
}
createRoot(document.getElementById('root')!).render(<Harness/>);
`;

const styles = () => [
  readFileSync('apps/web/src/styles.css', 'utf8'),
  readFileSync('apps/web/src/composer-toolbar.css', 'utf8'),
  readFileSync('apps/web/src/model-picker.css', 'utf8'),
  readFileSync('apps/web/src/context-inspector.css', 'utf8'),
  readFileSync('packages/ui-shell/tokens.css', 'utf8'),
  readFileSync('packages/ui-shell/controls.css', 'utf8'),
  readFileSync('apps/web/src/composer-entry.css', 'utf8'),
].join('\n').replace(/@import[^;]+;/g, '');

describe('redesigned 4-control composer', () => {
  const bundled = bundledBrowserFixture(composerFixture, { timeout: 120_000 });
  // The composer needs a real origin: about:blank has no IndexedDB journal and no randomUUID.
  const fixture = {
    open: (opts: { voice?: boolean; plan?: boolean; messages?: boolean; working?: boolean } = {}) => bundled.open({
      beforeScript: async page => {
        await page.route('http://localhost/', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
        await page.goto('http://localhost/');
        await page.evaluate(value => { (window as unknown as { __opts: unknown }).__opts = value; }, opts);
      },
    }),
  };

  it('shows 4 controls, exact placeholder, quiet project row while empty, no Local pill, and fits 360px', async () => {
    const page = await fixture.open();
    await page.setViewportSize({ width: 360, height: 700 });
    await page.addStyleTag({ content: styles() });
    const textarea = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect.poll(() => textarea.isEnabled()).toBe(true);
    expect(await textarea.getAttribute('placeholder')).toBe('Ask anything. / for commands');

    expect(await page.locator('.composer-footer-main button').count()).toBe(4);
    expect(await page.locator('.runtime-pill').count()).toBe(0);
    expect(await page.locator('.composer-overflow').count()).toBe(0);
    expect(await page.locator('.composer-secondary-actions').count()).toBe(0);
    expect(await page.locator('.saved-drafts-trigger').count()).toBe(0);
    expect(await page.locator('.prompt-snippets-trigger').count()).toBe(0);
    expect(await page.locator('.composer-enhance').count()).toBe(0);
    expect(await page.locator('.composer-project-row .composer-project').count()).toBe(1);
    expect(await page.getByRole('combobox', { name: 'Model', exact: true }).textContent()).toContain('GPT-6.2 Sol');
    expect(await page.getByRole('combobox', { name: 'Model', exact: true }).textContent()).toContain('High');

    const overflow = await page.locator('.composer-footer-main').evaluate(node => node.scrollWidth > node.clientWidth + 1);
    expect(overflow).toBe(false);
  });

  it('keeps every control inside a 360px row while the Plan chip shows', async () => {
    const page = await fixture.open({ plan: true });
    await page.setViewportSize({ width: 360, height: 700 });
    await page.addStyleTag({ content: styles() });
    await page.locator('.composer-plan-chip').waitFor();
    const boxes = await page.locator('.composer-footer-main button').evaluateAll(nodes => nodes.map(node => { const box = node.getBoundingClientRect(); return { left: box.left, right: box.right, width: box.width }; }));
    expect(boxes).toHaveLength(5);
    for (const [index, box] of boxes.entries()) {
      expect(box.width).toBeGreaterThan(0);
      expect(box.right).toBeLessThanOrEqual(360);
      if (index) expect(box.left).toBeGreaterThanOrEqual(boxes[index - 1].right);
    }
  });

  it('opens + menu with Attach files and Plan mode (omitting Voice when unsupported)', async () => {
    const page = await fixture.open();
    await page.getByRole('button', { name: 'Add to message', exact: true }).click();
    const menu = page.getByRole('menu', { name: 'Add to message', exact: true });
    await menu.waitFor();
    expect(await menu.getByRole('menuitem', { name: 'Attach files', exact: true }).count()).toBe(1);
    expect(await menu.getByRole('menuitemcheckbox', { name: 'Plan mode', exact: true }).getAttribute('aria-checked')).toBe('false');
    expect(await menu.getByRole('menuitemcheckbox', { name: 'Voice input', exact: true }).count()).toBe(0);
  });

  it('includes Voice input in + menu only when SpeechRecognition exists and shows Plan chip with remove button', async () => {
    const page = await fixture.open({ voice: true, plan: true, messages: true });
    expect(await page.locator('.composer-project-row').count()).toBe(0);
    expect(await page.locator('.composer-plan-chip').textContent()).toContain('Plan');
    expect(await page.getByRole('button', { name: 'Turn off Plan mode', exact: true }).count()).toBe(1);

    await page.getByRole('button', { name: 'Add to message', exact: true }).click();
    const menu = page.getByRole('menu', { name: 'Add to message', exact: true });
    await menu.waitFor();
    expect(await menu.getByRole('menuitemcheckbox', { name: 'Plan mode', exact: true }).getAttribute('aria-checked')).toBe('true');
    expect(await menu.getByRole('menuitemcheckbox', { name: 'Voice input', exact: true }).count()).toBe(1);
    await menu.press('Escape');
    await page.getByRole('button', { name: 'Turn off Plan mode', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __commands: { type: string; payload?: { mode?: string } }[] }).__commands.some(c => c.type === 'thread.mode' && c.payload?.mode === 'build'))).toBe(true);
  });

  it('does not send on IME Enter (isComposing or keyCode 229) and sends on normal Enter', async () => {
    const page = await fixture.open();
    const textarea = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect.poll(() => textarea.isEnabled()).toBe(true);
    await textarea.fill('Hello Japanese');

    await textarea.evaluate(node => {
      node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true }));
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      Object.defineProperty(event, 'keyCode', { value: 229 });
      node.dispatchEvent(event);
    });
    await page.waitForTimeout(80);
    expect(await page.evaluate(() => (window as unknown as { __sent: unknown[] }).__sent.length)).toBe(0);

    await textarea.press('Enter');
    await expect.poll(() => page.evaluate(() => (window as unknown as { __sent: unknown[] }).__sent.length)).toBe(1);
  });

  it('shows Stop in the Send slot while running', async () => {
    const page = await fixture.open({ working: true });
    const stop = page.getByRole('button', { name: 'Stop agent', exact: true });
    await expect.poll(() => stop.count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Send message', exact: true }).count()).toBe(0);
    expect(await page.locator('.composer-footer-main button').count()).toBe(4);
  });

  it('opens a small context popover with percent, tokens, limits, and Compact now without forensics', async () => {
    const page = await fixture.open();
    await page.getByRole('button', { name: 'Context usage: 12%', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Context usage', exact: true });
    await dialog.waitFor();
    const text = await dialog.textContent();
    expect(text).toContain('12%');
    expect(text).toContain('12K of 100K tokens');
    expect(text).toContain('Session limit');
    expect(text).toContain('18.5%');
    expect(text).toContain('Weekly limit');
    expect(text).toContain('42.0%');
    expect(text).toContain('Compact now');
    expect(text).not.toContain('SHA-256');
    expect(text).not.toContain('Category breakdown');
    expect(text).not.toContain('Last request');
  });
});
