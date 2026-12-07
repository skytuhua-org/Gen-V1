import {expect, test, type Page} from '@playwright/test';
import {resolve} from 'node:path';
import type {ShellSettingsReadModel, ThreadNavigationRow} from '../../packages/contracts/shell-read-models';
import type {HostCommand} from '../../packages/contracts';
import {DEFAULT_PREFERENCES, getPreferences} from '../../packages/contracts/preferences.ts';

const thread = (id: string): ThreadNavigationRow => ({id, title: 'Archived ' + id, status: 'ready', projectName: 'Synthetic project', runId: null, createdAt: '2026-11-06T00:00:00.000Z', updatedAt: '2026-11-06T00:00:00.000Z'});
async function setup(page: Page, { archiveTotal=125, archiveListed=archiveTotal, desktop=false }: { archiveTotal?:number; archiveListed?:number; desktop?:boolean } = {}) {
  const grants = Array.from({length: 125}, (_, i) => ({id: 'r' + i, threadId: 'authorized-thread', threadTitle: 'Sign the agreement', kind: 'file' as const, label: 'Exact grant ' + i, path: 'C:/authorized/' + i, writable: false}));
  // Three grants to two owners share the same resource and permission.
  for (const index of [2, 3]) Object.assign(grants[index], {path: grants[1].path, label: grants[1].label});
  Object.assign(grants[3], {threadId: 'other-thread', threadTitle: 'Review the agreement'});
  const archives = Array.from({length: archiveListed}, (_, i) => thread('a' + i));
  const model: ShellSettingsReadModel = {sequence: 7, settings: {theme: 'dark', modelId: 'model-one', selectedAccounts: {openai: 'account-one'}, preferences: DEFAULT_PREFERENCES}, accounts: [{id: 'account-one', providerId: 'openai', label: 'First account', enabled: true, createdAt: '2026-11-06T00:00:00.000Z', updatedAt: '2026-11-06T00:00:00.000Z'}, {id: 'account-two', providerId: 'openai', label: 'Second account', enabled: true, createdAt: '2026-11-06T00:00:00.000Z', updatedAt: '2026-11-06T00:00:00.000Z'}], skills: [{name: 'saved-skill', description: 'Synthetic saved skill', category: 'general', revision: 2, state: 'active', enabled: true, protected: false, origin: 'user', managed: true, author: 'user', createdAt: '2026-11-06T00:00:00.000Z', updatedAt: '2026-11-06T00:00:00.000Z', lastUsedAt: null, useCount: 4, patchCount: 1}], skillProposals: [], learning: {supported: true, status: 'idle', lastReview: null}, projects: [{id: 'project', name: 'Synthetic project'}], resources: grants.slice(0, 100), resourcePage: {total: 125, nextCursor: 'resource-100'}, counts: {threads: 205, archivedThreads: archiveTotal, artifacts: 37, resources: 125, uncertainOperations: 4}};
  const commands: HostCommand[] = [], reads: string[] = [];
  page.on('request', request => reads.push(new URL(request.url()).pathname + new URL(request.url()).search));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname;
    if (path === '/api/bootstrap') return route.fulfill({json: {csrfToken: 'fixture'}});
    if (path === '/api/shell/settings') return route.fulfill({json: model});
    if (path === '/api/shell/resources') return route.fulfill({json: {sequence: 7, total: 125, items: grants.slice(100), nextCursor: null}});
    if (path === '/api/shell/archive') return route.fulfill({json: {sequence: 7, total: archives.length, items: url.searchParams.has('cursor') ? archives.slice(100) : archives.slice(0, 100), nextCursor: !url.searchParams.has('cursor') && archives.length > 100 ? 'archive-100' : null}});
    if (path === '/api/models') return route.fulfill({json: {models: [{id: model.settings.selectedAccounts?.openai === 'account-two' ? 'model-two' : 'model-one', name: model.settings.selectedAccounts?.openai === 'account-two' ? 'Second model' : 'First model', provider: 'openai'}]}});
    if (path === '/api/commands') {
      const command = route.request().postDataJSON() as HostCommand; commands.push(command);
      if (command.type === 'account.select') model.settings.selectedAccounts = {openai: command.payload.accountId as string};
      if (command.type === 'settings.update') model.settings = {...model.settings, ...command.payload, preferences: getPreferences({preferences: {...model.settings.preferences, ...(command.payload.preferences as Record<string, unknown> | undefined)}})};
      if (command.type === 'thread.restore') {archives.splice(archives.findIndex(row => row.id === command.threadId), 1); model.counts.archivedThreads--;}
      return route.fulfill({json: {commandId: command.id, seq: ++model.sequence, result: {}}});
    }
    if (path === '/api/environment') return route.fulfill({json: {revision: 0, entries: [], secretStorageAvailable: false}});
    if (path === '/api/workspace') return route.fulfill({json: {projects: [], state: {version: 1, revision: 0, activeCanvasId: 'workspace', canvases: [{id: 'workspace', name: 'Workspace', preset: 'workspace', version: 1, panels: [], filter: 'active', projectIds: [], viewport: {x: 0, y: 0, zoom: 1}}], profiles: [], disabledKinds: [], integrations: {}}}});
    if (path === '/api/integrations') return route.fulfill({json: {integrations: []}});
    if (path === '/api/account-auth') return route.fulfill({json: {state: 'signed-out', message: 'Synthetic readiness', identity: {availability: 'unavailable'}}});
    return route.fulfill({status: 500, json: {error: {message: 'Unexpected fixture read: ' + path}}});
  });
  const fixture = '/@fs/' + resolve('tests/e2e/compact-settings-fixture.tsx').replaceAll('\\', '/');
  await page.route(url=>url.pathname==='/compact-settings-fixture', route => route.fulfill({contentType: 'text/html', body: `<html data-theme="dark"><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${encodeURI(fixture)}');</script></body></html>`}));
  const params = new URLSearchParams();
  if (archiveTotal > 0 && archiveListed === 0) params.set('unlisted', String(archiveTotal));
  if (desktop) params.set('desktop', 'true');
  const open = () => page.goto('/compact-settings-fixture?' + params);
  const dialog = page.getByRole('dialog', {name: 'Settings', exact: true});
  const nav = dialog.getByRole('tablist', {name: 'Settings sections'});
  return {model, commands, reads, open, dialog, nav};
}
for(const total of [0,5])test(`archive records stay with the row when ${total} threads are archived and none are listed`,async({page})=>{
  const host=await setup(page,{archiveTotal:total,archiveListed:0});
  await host.open();
  await host.nav.getByRole('tab',{name:'Data & Recovery',exact:true}).click();
  const archive=host.dialog.locator('[data-setting-id="archive"]');
  await expect(archive.getByRole('heading',{name:'Archived threads',exact:true})).toBeVisible();
  const records=host.dialog.locator('[data-setting-id="archive"] + .settings-records');
  const message=total?'No archived conversations are available in navigation.':'No archived threads.';
  await expect(records.getByText(message,{exact:true})).toBeVisible();
  await expect(host.dialog.getByText(message,{exact:true})).toHaveCount(1);
  await expect(archive.getByText(`${total} archived`,{exact:true})).toHaveCount(total?1:0);
  const order=await records.evaluate(node=>{
    const devices=document.querySelector('[data-setting-id="harness-paired-devices"]')!;
    return Boolean(node.compareDocumentPosition(devices)&Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(order).toBe(true);
});
test('populated archive keeps the complete list next to its row and can restore the final entry',async({page})=>{
  const host=await setup(page);await host.open();
  await host.nav.getByRole('tab',{name:'Data & Recovery',exact:true}).click();
  const records=host.dialog.locator('[data-setting-id="archive"] + .settings-records');
  await expect(records.getByRole('button',{name:'Restore thread'})).toHaveCount(125);
  await records.locator('.settings-row').filter({has:page.getByRole('heading',{name:'Archived a124',exact:true})}).getByRole('button',{name:'Restore thread'}).click();
  await expect(records.getByRole('button',{name:'Restore thread'})).toHaveCount(124);
  await expect(host.dialog.getByText('124 archived',{exact:true})).toBeVisible();
});
test('project records stay attached to their rows in DOM and keyboard order', async ({page}) => {
  const run = async (testPage: Page, viewport: {width: number; height: number}) => {
    await testPage.setViewportSize(viewport);
    const host = await setup(testPage); await host.open();
    if (viewport.width <= 700) {
      await host.dialog.getByRole('combobox', {name: 'Settings section', exact: true}).click();
      await testPage.getByRole('option', {name: 'Projects & Working Copies', exact: true}).click();
    } else await host.nav.getByRole('tab', {name: 'Projects & Working Copies', exact: true}).click();
    await expect(host.dialog.locator('[data-setting-id="project-overview"] + .settings-records').getByText('Exact grant 0', {exact: true})).toBeVisible();
    await expect(host.dialog.locator('[data-setting-id="project-model-defaults"] + .settings-records').getByText('No project defaults yet.', {exact: true})).toBeVisible();
    const order = await host.dialog.evaluate(() => {
      const before = (left: Element | null, right: Element | null) => Boolean(left && right && left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING);
      const grants = document.querySelector('[data-setting-id="project-overview"] + .settings-records');
      const defaultsRow = document.querySelector('[data-setting-id="project-model-defaults"]');
      const defaults = document.querySelector('[data-setting-id="project-model-defaults"] + .settings-records');
      const protection = document.querySelector('[data-setting-id="agent-file-protection"]');
      return {grantsBeforeDefaults: before(grants, defaultsRow), defaultsBeforeProtection: before(defaults, protection)};
    });
    expect(order).toEqual({grantsBeforeDefaults: true, defaultsBeforeProtection: true});
    await host.dialog.getByRole('button', {name: 'Add resource', exact: true}).focus();
    await testPage.keyboard.press('Tab');
    await expect(host.dialog.getByRole('button', {name: 'Exact grant 0 options', exact: true})).toBeFocused();
    const overflowing = await host.dialog.evaluate(() => [...document.querySelectorAll('.settings-content button, .settings-content textarea, .settings-content select')].filter(element => element.getClientRects().length).map(element => element.getBoundingClientRect()).filter(box => box.x < 0 || box.right > innerWidth || box.width <= 0 || box.height <= 0));
    expect(overflowing).toEqual([]);
  };
  await run(page, {width: 1280, height: 800});
  const narrow = await page.context().newPage();
  await run(narrow, {width: 520, height: 720});
  await narrow.close();
});

test('desktop Settings rail keeps one tab stop and selects the section moved to with the keyboard', async ({page}) => {
  const host = await setup(page);
  await host.open();
  await expect(host.nav).toHaveAttribute('aria-orientation', 'vertical');
  const general = host.nav.getByRole('tab', {name: 'General', exact: true});
  const appearance = host.nav.getByRole('tab', {name: 'Appearance', exact: true});
  await general.focus();
  await expect(general).toHaveAttribute('aria-selected', 'true');
  await expect(host.nav.locator('[tabindex="0"]')).toHaveCount(1);
  await general.press('ArrowDown');
  await expect(appearance).toBeFocused();
  await expect(appearance).toHaveAttribute('aria-selected', 'true');
  await expect(appearance).toHaveAttribute('tabindex', '0');
  await expect(general).toHaveAttribute('tabindex', '-1');
  await expect(host.dialog.getByRole('tabpanel', {name: 'Appearance', exact: true})).toBeVisible();
  await appearance.press('End');
  const last = host.nav.getByRole('tab').last();
  await expect(last).toBeFocused();
  await expect(last).toHaveAttribute('aria-selected', 'true');
  await last.press('ArrowDown');
  await expect(general).toBeFocused();
  await expect(general).toHaveAttribute('aria-selected', 'true');
  await expect(host.dialog.getByRole('tabpanel', {name: 'General', exact: true})).toBeVisible();
});

test('actual compact Settings uses every real section, complete grants/archive and zero forbidden reads', async ({page}) => {
  const host = await setup(page, {desktop: true}); await host.open();
  const labels = ['General', 'Appearance', 'Chat & Composer', 'Models & Accounts', 'Projects & Working Copies', 'Source Control & Reviews', 'Skills & Integrations', 'Notifications & Usage', 'Browser', 'Keyboard Shortcuts', 'Data & Recovery', 'About & Licenses'];
  for (const label of labels) {await host.nav.getByRole('tab', {name: label, exact: true}).click(); await expect(host.dialog.getByRole('heading', {level: 1, name: label, exact: true})).toBeVisible();}
  await host.nav.getByRole('tab', {name: 'Projects & Working Copies', exact: true}).click(); await expect(host.dialog.getByText('Exact grant 124', {exact: true})).toBeVisible();
  await host.nav.getByRole('tab', {name: 'Data & Recovery', exact: true}).click();
  await expect(host.dialog.getByText('125 archived', {exact: true})).toBeVisible();
  await expect(host.dialog.getByText(/205 threads.*37 artifacts.*125 grants.*4 uncertain/)).toBeVisible();
  await host.dialog.locator('.settings-row').filter({has: page.getByRole('heading', {name: 'Archived a124', exact: true})}).getByRole('button', {name: 'Restore thread'}).click();
  await expect(host.dialog.getByText('124 archived', {exact: true})).toBeVisible();
  await host.dialog.getByRole('button', {name: 'Refresh settings', exact: true}).click();
  await host.nav.getByRole('tab', {name: 'General', exact: true}).click(); await host.dialog.getByRole('switch', {name: 'Archive confirmation', exact: true}).click();
  await expect.poll(() => host.commands.some(command => command.type === 'settings.update')).toBe(true);
  expect(host.reads.filter(path => /snapshot|\/api\/events|\/src\/App\.tsx|\/content|\/tree|draft-references|\/api\/skills\//.test(path))).toEqual([]);
});
test('account defaults refresh the unbound model catalog and model selection keeps exact command authority', async ({page}) => {
  const host = await setup(page); await host.open(); await host.nav.getByRole('tab', {name: 'Models & Accounts', exact: true}).click();
  const provider = host.dialog.locator('[data-provider="openai"]'); await provider.getByRole('radio', {name: 'Second account', exact: true}).check(); await provider.getByRole('button', {name: 'Use account', exact: true}).click();
  await expect(provider.getByRole('button', {name: 'Use account', exact: true})).toBeDisabled();
  await expect(host.dialog.getByRole('combobox', {name: 'Default model', exact: true})).toBeEnabled();
  await host.dialog.getByRole('combobox', {name: 'Default model', exact: true}).click(); await page.getByRole('option', {name: 'Second model', exact: true}).click();
  await expect.poll(() => host.commands.some(command => command.type === 'settings.update' && command.payload.modelId === 'model-two')).toBe(true);
  expect(host.commands.find(command => command.type === 'account.select')?.payload).toEqual({providerId: 'openai', accountId: 'account-two'});
  expect(host.reads.filter(path => path.startsWith('/api/models')).every(path => !path.includes('threadId'))).toBe(true);
  expect(host.reads.some(path => path.includes('refresh=1'))).toBe(true);
});
test('saved skill details use only the explicit endpoint when inspected', async ({page}) => {
  const host = await setup(page); let details = 0;
  await page.route('**/api/skills/saved-skill*', route => {details++; return route.fulfill({json: {skill: {...host.model.skills[0], createdAt: '2026-11-06T00:00:00.000Z', updatedAt: '2026-11-06T00:00:00.000Z'}, content: 'Exact saved instructions', files: [], versions: [], nextVersionOffset: null}});});
  await host.open(); await host.nav.getByRole('tab', {name: 'Skills & Integrations', exact: true}).click(); expect(details).toBe(0);
  await host.dialog.getByRole('button', {name: 'Inspect saved-skill', exact: true}).click(); await expect(host.dialog.getByRole('textbox', {name: 'Instructions for saved-skill'})).toHaveValue('Exact saved instructions'); expect(details).toBe(1);
});
test('failed loading is explicit and retry loads real settings', async ({page}) => {
  const host = await setup(page); let fail = true; await page.route('**/api/shell/settings', route => fail ? route.fulfill({status: 503, json: {error: {message: 'Synthetic metadata failure'}}}) : route.fallback());
  await host.open(); await expect(host.dialog.getByRole('alert')).toContainText('Synthetic metadata failure'); expect(host.reads).not.toContain('/api/snapshot');
  fail = false; await host.dialog.getByRole('button', {name: 'Reload settings', exact: true}).click(); await expect(host.nav).toBeVisible();
});
test('malformed shell metadata fails closed instead of populating settings', async ({page}) => {
  const host = await setup(page); let malformed = true;
  await page.route('**/api/shell/settings', route => malformed ? route.fulfill({json: {...host.model, counts: {...host.model.counts, resources: -1}, operations: []}}) : route.fallback());
  await host.open(); await expect(host.dialog.getByRole('alert')).toContainText('The shell metadata response is invalid.');
  expect(host.dialog.getByText('Synthetic project', {exact: true})).toHaveCount(0);
  malformed = false; await host.dialog.getByRole('button', {name: 'Reload settings', exact: true}).click(); await expect(host.nav).toBeVisible();
});
test('a changed scope aborts late metadata and the old result cannot replace the new scope', async ({page}) => {
  const host = await setup(page); let calls = 0, release!: () => void;
  const held = new Promise<void>(resolve => {release = resolve;});
  await page.route('**/api/shell/settings', async route => {calls++; if (calls === 1) {await held; await route.fulfill({json: {...host.model, projects: [{id: 'stale', name: 'Stale scope'}]}}).catch(() => {});} else await route.fallback();});
  await host.open(); await expect(host.dialog.getByRole('status')).toContainText('Opening settings');
  await page.evaluate(() => (document.querySelector('button') as HTMLButtonElement).click());
  await expect(host.nav).toBeVisible(); release();
  await host.nav.getByRole('tab', {name: 'Appearance', exact: true}).click(); await expect(host.dialog.getByText('Synthetic project', {exact: true})).toBeVisible(); await expect(host.dialog.getByText('Stale scope')).toHaveCount(0);
});
test('late model reads cannot replace the catalog after account selection', async ({page}) => {
  const host = await setup(page); let calls = 0, release!: () => void;
  const held = new Promise<void>(resolve => {release = resolve;});
  await page.route('**/api/models*', async route => {
    if (++calls !== 1) return route.fallback();
    await held; await route.fulfill({json: {models: [{id: 'stale-model', name: 'Stale model', provider: 'openai'}]}}).catch(() => {});
  });
  await host.open(); await host.nav.getByRole('tab', {name: 'Models & Accounts', exact: true}).click();
  const provider = host.dialog.locator('[data-provider="openai"]');
  await provider.getByRole('radio', {name: 'Second account', exact: true}).check(); await provider.getByRole('button', {name: 'Use account', exact: true}).click();
  await expect.poll(() => calls).toBeGreaterThan(1); release();
  await host.dialog.getByRole('combobox', {name: 'Default model', exact: true}).click();
  await expect(page.getByRole('option', {name: 'Second model', exact: true})).toBeVisible(); await expect(page.getByRole('option', {name: 'Stale model', exact: true})).toHaveCount(0);
});
test('actual compact draft export preserves the signature guard and sends only exact journal keys', async ({page}) => {
  const host = await setup(page); const requested: unknown[] = [];
  await page.route('**/api/shell/draft-references', route => {requested.push(route.request().postDataJSON()); return route.fulfill({json: {threads: [{id: 'signature-only'}], skills: [], userStates: [], requests: []}});});
  await host.open(); await host.nav.getByRole('tab', {name: 'Data & Recovery', exact: true}).click();
  await page.evaluate(async () => {
    const path = '/src/journal.ts'; const journal = await import(path); await journal.journalWrite('draft:new', 'Private local browser draft');
    localStorage.setItem('harness:signature-assets:v1:signature-only:state', JSON.stringify([{id: 'mark', stateKey: 'signature', base64: 'mark'}]));
  });
  await host.dialog.getByRole('button', {name: 'Export local drafts', exact: true}).click();
  await expect(host.dialog.getByRole('alert').filter({hasText:'pending signature'})).toContainText('pending signature'); expect(requested).toEqual([{keys: ['draft:new']}]);
  await page.evaluate(() => localStorage.removeItem('harness:signature-assets:v1:signature-only:state'));
  const download = page.waitForEvent('download'); await host.dialog.getByRole('button', {name: 'Export local drafts', exact: true}).click();
  expect((await download).suggestedFilename()).toBe('harness-drafts.json');
  expect(JSON.stringify(requested)).not.toContain('Private local browser draft'); expect(host.reads).not.toContain('/api/snapshot');
});
test('the injected browser callback receives the accepted start page and closes Settings', async ({page}) => {
  const host = await setup(page, {desktop: true}); host.model.settings.preferences = {...DEFAULT_PREFERENCES, browserStartUrl: 'https://example.com/accepted'};
  await host.open(); await host.nav.getByRole('tab', {name: 'Browser', exact: true}).click();
  await host.dialog.getByRole('textbox', {name: 'Browser start page', exact: true}).fill('https://example.com/unsaved');
  await host.dialog.getByRole('button', {name: 'Open browser', exact: true}).click();
  expect(await page.evaluate(() => (window as unknown as {openedUrl: string}).openedUrl)).toBe('https://example.com/accepted'); await expect(host.dialog).toHaveCount(0);
});
test('accepted appearance applies immediately in the standalone compact consumer', async ({page}) => {
  const host = await setup(page); await host.open(); await host.nav.getByRole('tab', {name: 'Appearance', exact: true}).click();
  await host.dialog.getByRole('combobox', {name: 'Density', exact: true}).click(); await page.getByRole('option', {name: /^Touch/}).click();
  await host.dialog.getByRole('combobox', {name: 'Color scheme', exact: true}).click(); await page.getByRole('option', {name: 'Light', exact: true}).click();
  await host.dialog.getByRole('button', {name: 'Apply', exact: true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-density', 'touch'); await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('the shortcut reference is revealed by search and follows a saved rebinding', async ({page}) => {
  const host = await setup(page); await host.open();
  await host.nav.getByRole('tab', {name: 'General', exact: true}).click();
  await host.dialog.getByRole('searchbox', {name: 'Search all settings', exact: true}).fill('cheat sheet');
  await host.dialog.getByRole('button', {name: /Shortcut reference/}).click();
  const reference = host.dialog.locator('[data-setting-id="harness-keyboard-reference"]');
  await expect(reference).toBeVisible();
  await expect(reference.locator('[data-binding-id="search"] kbd')).toHaveText(/^(Ctrl\+K|⌘K)$/);
  await expect(reference.locator('[data-binding-id="find-in-conversation"] kbd')).toHaveText(/^(Ctrl\+F|⌘F)$/);
  await expect(reference.locator('[data-binding-id="window-move"]')).toContainText('Shift to resize');
  const recorder = host.dialog.getByRole('textbox', {name: 'Search threads shortcut', exact: true});
  await recorder.click(); await page.keyboard.press('Alt+k');
  await expect.poll(() => host.commands.filter(command => command.type === 'settings.update').map(command => command.payload)).toContainEqual({preferences: {keybindings: {search: 'Alt+K'}}});
  await expect(reference.locator('[data-binding-id="search"] kbd')).toHaveText(/^(Alt\+K|⌥K)$/);
});

test('the Saved chip clears on section switch, search, external refresh and after four seconds', async ({page}) => {
  const host = await setup(page); await host.open();
  const chip = host.dialog.locator('.settings-save-state');
  const save = async () => { await host.nav.getByRole('tab', {name: 'General', exact: true}).click(); await host.dialog.getByRole('switch', {name: 'Archive confirmation', exact: true}).click(); };
  await save(); await expect(chip).toContainText('Saved');
  await host.nav.getByRole('tab', {name: 'Appearance', exact: true}).click(); await expect(chip).toBeEmpty();
  await save(); await expect(chip).toContainText('Saved');
  await host.dialog.getByRole('searchbox').fill('theme'); await expect(chip).toBeEmpty();
  await host.dialog.getByRole('searchbox').fill(''); await save(); await expect(chip).toContainText('Saved');
  await host.nav.getByRole('tab', {name: 'Data & Recovery', exact: true}).click();
  await host.dialog.getByRole('button', {name: 'Refresh settings', exact: true}).click(); await expect(chip).toBeEmpty();
  await save(); await expect(chip).toContainText('Saved'); await expect(chip).toBeEmpty({timeout: 8000});
});
test('a refused or unconfirmed saved credential shows its readiness, explanation and recheck', async ({page}) => {
  const host = await setup(page); let state = 'rejected'; const checks: string[] = [];
  const messages: Record<string, string> = {rejected: 'Kimi Code rejected this saved credential. Sign in again through the connection console. No app-side API billing fallback.', unavailable: 'Kimi Code could not confirm this saved credential (deadline, rate limit or provider error). Retry the check. No app-side API billing fallback.'};
  await page.route('**/api/account-auth?*', route => {const providerId = new URL(route.request().url()).searchParams.get('providerId')!; checks.push(providerId); return route.fulfill({json: {providerId, accountId: null, state, identity: {availability: 'unavailable', subject: null, email: null, organization: null, subscription: null}, lastCheckedAt: '2026-11-19T00:00:00.000Z', localSignout: true, message: messages[state]}});});
  await host.open(); await host.nav.getByRole('tab', {name: 'Models & Accounts', exact: true}).click(); await host.dialog.getByRole('radio', {name: 'Kimi Code', exact: true}).click();
  const provider = host.dialog.locator('[data-provider="kimi-coding"]'), auth = provider.locator('.connection-account-auth');
  await expect(auth).toHaveAttribute('data-state', 'rejected'); await expect(auth.locator('.connection-auth-summary strong')).toHaveText('Not accepted'); await expect(auth).toContainText(messages.rejected);
  state = 'unavailable'; const kimiChecks = () => checks.filter(id => id === 'kimi-coding').length, before = kimiChecks(); await provider.getByRole('button', {name: 'Check connection', exact: true}).click();
  await expect(auth).toHaveAttribute('data-state', 'unavailable'); await expect(auth.locator('.connection-auth-summary strong')).toHaveText('Unavailable'); await expect(auth).toContainText(messages.unavailable);
  expect(kimiChecks()).toBeGreaterThan(before);
});


test('grant rows identify one thread by title and count distinct owners of shared resources', async ({page}) => {
  const host = await setup(page);
  await host.open();
  await host.nav.getByRole('tab', {name: 'Projects & Working Copies', exact: true}).click();
  const row = (label: string) => host.dialog.locator('.grant-row').filter({has: page.getByRole('button', {name: label + ' options', exact: true})});
  await expect(row('Exact grant 0').getByText('Granted to Sign the agreement', {exact: true})).toBeVisible();
  await expect(row('Exact grant 1').getByText('Granted to 2 threads', {exact: true})).toBeVisible();
});
