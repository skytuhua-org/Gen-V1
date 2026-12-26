import {describe, expect, it} from 'vitest';
import {bundledBrowserFixture} from './fixtures/bundled-browser.ts';

const fixture = `import React from 'react';
import {createRoot} from 'react-dom/client';
import {Composer} from './apps/web/src/Composer';
import {EMPTY_USAGE} from './packages/contracts';

const baseThread = {
  id: 't1',
  title: 'New chat',
  projectName: 'Gen-V1',
  projectId: 'p1',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  status: 'ready' as const,
  epoch: 0,
  runId: null,
  modelId: 'openai/gpt-6.2-sol',
  sessionPath: null,
};
const models = [{id: 'openai/gpt-6.2-sol', provider: 'openai', name: 'GPT-6.2 Sol', thinkingLevels: ['low', 'high']}];
const baseSnapshot = {
  seq: 1,
  threads: [baseThread],
  messages: [],
  artifacts: [],
  userStates: [],
  data: [],
  requests: [],
  operations: [],
  resources: [],
  usage: {t1: EMPTY_USAGE},
  settings: {theme: 'dark' as const, modelId: 'openai/gpt-6.2-sol'},
  activeThreadId: 't1',
};
const noop = async () => {};
function Harness(){
  return <div>
    <section id="with-project">
      <Composer thread={baseThread} models={models} modelId={models[0].id} setModelId={() => {}} snapshot={baseSnapshot}
        ensureThread={async () => 't1'} busy={false} runAction={fn => fn()} refresh={noop} setup={() => {}} openResource={() => {}} reportError={() => {}}/>
    </section>
    <section id="without-project">
      <Composer thread={{...baseThread, id: 't2', projectId: undefined, projectName: null}} models={models} modelId={models[0].id} setModelId={() => {}}
        snapshot={{...baseSnapshot, threads: [{...baseThread, id: 't2', projectId: undefined, projectName: null}], activeThreadId: 't2'}}
        ensureThread={async () => 't2'} busy={false} runAction={fn => fn()} refresh={noop} setup={() => {}} openResource={() => {}} reportError={() => {}}/>
    </section>
    <section id="with-message">
      <Composer thread={{...baseThread, id: 't3'}} models={models} modelId={models[0].id} setModelId={() => {}}
        snapshot={{...baseSnapshot, threads: [{...baseThread, id: 't3'}], messages: [{id: 'm1', threadId: 't3', role: 'user', content: 'Hello', runId: null, createdAt: '2026-12-01T00:00:00.000Z'}], activeThreadId: 't3'}}
        ensureThread={async () => 't3'} busy={false} runAction={fn => fn()} refresh={noop} setup={() => {}} openResource={() => {}} reportError={() => {}}/>
    </section>
  </div>;
}
createRoot(document.getElementById('root')).render(<Harness/>);`;

describe('composer project control label-in-name and visibility (#1301 UI-002)', () => {
  const fixturePage = bundledBrowserFixture(fixture, { timeout: 120_000 });
  it('accessible name contains the visible project label when a project is selected', async () => {
    const page = await fixturePage.open();
    const button = page.locator('#with-project .composer-project');
    await expect.poll(() => button.count()).toBe(1);
    const name = await button.getAttribute('aria-label');
    const visible = await button.locator('span').textContent();
    expect(visible).toBe('Gen-V1');
    expect(name).toContain('Gen-V1');
    expect(name).toContain('Select project');
  });
  it('falls back to the plain name when no project is selected', async () => {
    const page = await fixturePage.open();
    const button = page.locator('#without-project .composer-project');
    await expect.poll(() => button.count()).toBe(1);
    expect(await button.getAttribute('aria-label')).toBe('Select project');
  });
  it('hides the project chooser after the first message', async () => {
    const page = await fixturePage.open();
    await expect.poll(() => page.locator('#with-project .composer-project').count()).toBe(1);
    expect(await page.locator('#with-message .composer-project').count()).toBe(0);
  });
});
