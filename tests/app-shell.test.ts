import type {Plugin} from 'esbuild';
import {expect as pw, type Page} from '@playwright/test';
import {expect, it} from 'vitest';
import type {Snapshot} from '../packages/contracts/index.ts';
import {serveTaskFixture, taskFixture} from './e2e/task-interface-fixture.ts';
import {useBundledBrowserServer} from './fixtures/bundled-browser-server.ts';

// The real App against a synthetic host. Only the artifact renderer is replaced, by
// an editor that reports unsaved edits the way a sandboxed widget does.
const artifactStub: Plugin = {name: 'artifact-stub', setup(build) {
  build.onResolve({filter: /^\.\/Artifact$/}, () => ({path: 'artifact', namespace: 'stub'}));
  build.onLoad({filter: /.*/, namespace: 'stub'}, () => ({resolveDir: process.cwd(), loader: 'tsx', contents: `
    import {useState} from 'react';
    export const ArtifactUndoRow = () => null;
    export function Artifact({artifact, onDirtyWidget}) {
      const [value, setValue] = useState('');
      return <input aria-label={'Widget ' + artifact.threadId} value={value} onChange={event => {
        setValue(event.target.value); onDirtyWidget(artifact.id, artifact.threadId, true, async () => {});
      }}/>;
    }`}));
}};
const server = useBundledBrowserServer(
  `import {createRoot} from 'react-dom/client';import {App} from './apps/web/src/App';createRoot(document.getElementById('root')).render(<App/>);`,
  {plugins: [artifactStub], edgeOnWindows: true, timeout: 180_000},
);

async function open(prepare: (snapshot: Snapshot) => void = () => {}, storage: Record<string, string> = {}) {
  const page = await server.newPage();
  await page.setViewportSize({width: 1280, height: 800});
  await page.addInitScript(values => { for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value); },
    {'harness:selected-thread': 'a', ...storage});
  const snapshot = taskFixture({root: 'text', elements: {text: {type: 'Text', props: {text: 'Unused'}}}});
  const [base] = snapshot.threads, [message] = snapshot.messages, [artifact] = snapshot.artifacts;
  snapshot.threads = [
    {...base!, id: 'a', title: 'First', projectId: 'alpha', projectName: 'Alpha'},
    {...base!, id: 'b', title: 'Second', projectId: 'bravo', projectName: 'Bravo'},
    {...base!, id: 'c', title: 'Third', projectId: undefined, projectName: null},
  ];
  snapshot.messages = snapshot.threads.map(thread => ({...message!, id: 'message-' + thread.id, threadId: thread.id, content: 'Reply in ' + thread.id}));
  snapshot.artifacts = [{...artifact!, threadId: 'a', messageId: 'message-a'}];
  snapshot.activeThreadId = 'a';
  prepare(snapshot);
  const host = await serveTaskFixture(page, snapshot);
  await page.goto(server.origin);
  await pw(page.getByText('Reply in a')).toBeVisible();
  return {page, host};
}
const openThread = (page: Page, title: string) => page.locator('.thread-item').filter({hasText: title}).click();

it('starts with the side panel closed, then lists its surfaces when opened', async () => {
  const {page} = await open(undefined, {'harness:shell-layout:v1': JSON.stringify({rightPanelOpen: true})});
  const panel = page.getByRole('region', {name: 'Workspace panel', exact: true});
  await pw(panel).toHaveCount(0);
  await page.getByRole('button', {name: 'Open workspace panel', exact: true}).click();
  await pw(panel.getByRole('region', {name: 'Side panel surfaces'}).getByRole('button')).toHaveText(['Changes', 'Files', 'Terminal', 'Pull request', 'Plan', 'Notes']);
});

it('starts a new thread as an empty draft in the current or the chosen project, without a dialog', async () => {
  const {page, host} = await open();
  const heading = page.getByRole('heading', {level: 1});
  await page.getByRole('button', {name: 'New thread', exact: true}).click();
  await pw(heading).toHaveText('What should we build in Alpha?');
  await page.getByRole('button', {name: 'New thread in Bravo', exact: true}).click();
  await pw(heading).toHaveText('What should we build in Bravo?');
  await pw(page.getByRole('dialog')).toHaveCount(0);
  expect(host.commands.filter(command => command.type === 'thread.create')).toEqual([]);
  // A thread without a project must not inherit the last draft project.
  await openThread(page, 'Third');
  await page.getByRole('button', {name: 'New thread', exact: true}).click();
  await pw(heading).toHaveText('What should we build?');
  await openThread(page, 'First');
  await page.getByRole('button', {name: 'New thread in Personal', exact: true}).click();
  await pw(heading).toHaveText('What should we build?');

  await page.getByRole('button', {name: 'New thread in Bravo', exact: true}).click();
  await page.getByRole('textbox', {name: 'Message', exact: true}).fill('Start here');
  await page.keyboard.press('Enter');
  await expect.poll(() => host.commands.find(command => command.type === 'thread.create')?.payload).toEqual({projectId: 'bravo'});
});

it('stops the open thread, not another running one', async () => {
  const {page, host} = await open(snapshot => {
    for (const thread of snapshot.threads.slice(0, 2)) Object.assign(thread, {status: 'working', runId: 'run-' + thread.id});
  });
  await openThread(page, 'Second');
  await pw(page.getByText('Reply in b')).toBeVisible();
  await page.getByLabel('Conversation', {exact: true}).focus();
  await page.keyboard.press('Escape');
  await expect.poll(() => host.commands.filter(command => command.type === 'run.stop').map(command => command.threadId)).toEqual(['b']);
});

it('keeps a thread with unsaved widget edits mounted while another thread is open', async () => {
  const {page, host} = await open();
  const widget = page.getByLabel('Widget a');
  await widget.fill('unsaved');
  const element = await widget.elementHandle();
  await openThread(page, 'Second');
  await pw(page.getByText('Reply in b')).toBeVisible();
  await pw(widget).toBeHidden();
  expect(await element!.evaluate(node => node.isConnected)).toBe(true);
  await pw(page.getByText('Widget edits remain open in another conversation.')).toBeVisible();
  await openThread(page, 'First');
  await pw(widget).toBeVisible();
  await pw(widget).toHaveValue('unsaved');
  expect(await element!.evaluate(node => node.isConnected)).toBe(true);
  // Archiving must ask before it can discard them.
  await page.getByRole('button', {name: 'Archive First', exact: true}).click({force: true});
  await pw(page.getByRole('dialog', {name: 'Uncheckpointed widget edits'})).toBeVisible();
  expect(host.commands.some(command => command.type === 'thread.archive')).toBe(false);
});

it('moves focus into the side panel when the shortcut opens it, and back when it closes', async () => {
  const {page} = await open();
  await page.getByRole('button', {name: 'Open workspace panel', exact: true}).focus();
  await page.keyboard.press('Control+Shift+B');
  await pw(page.getByRole('region', {name: 'Workspace panel', exact: true})).toBeFocused();
  await page.keyboard.press('Control+Shift+B');
  await pw(page.locator('.workspace-panel-toggle')).toBeFocused();
});
