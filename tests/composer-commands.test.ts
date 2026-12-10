import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {build} from 'esbuild';
import {chromium, type Browser, type Page} from '@playwright/test';
import {builtinCommands, builtinOptions, commandPaletteHeight, commandToken, replaceCommandToken, skillBindingSchema} from '../apps/web/src/composer-commands';

it('finds slash commands at the caret after text without interpreting URLs or paths', () => {
  expect(commandToken('Please explain /', 16)).toEqual({start: 15, end: 16, query: ''});
  expect(commandToken('/model', 4)).toEqual({start: 0, end: 6, query: 'mod'});
  expect(commandToken('x\n/skill:test', 13)).toEqual({start: 2, end: 13, query: 'skill:test'});
  for (const text of ['https://example.test/model', 'C:/model', './model', '/usr/local', '/foo\\bar', 'text/model', '/']) {
    if (text === '/') continue;
    expect(commandToken(text, text.length), text).toBeNull();
  }
  expect(commandToken('/', 1, 0)).toBeNull();
});
it('replaces only the exact command token and preserves surrounding text and caret', () => {
  const text = 'Before /mod after', token = commandToken(text, 11)!;
  expect(replaceCommandToken(text, token)).toEqual({text: 'Before after', caret: 7});
  expect(() => replaceCommandToken('changed', token)).toThrow();
});
it('offers the deferred /snippets builtin only when an onSnippets handoff exists', () => {
  expect(builtinCommands(true).map(item => item.id)).toEqual(['model', 'plan', 'build', 'snippets']);
  expect(builtinCommands(false).map(item => item.id)).toEqual(['model', 'plan', 'build']);
});
it('collapses exactly one doubled literal space when a mid-sentence token is replaced (#2306)', () => {
  const mid = commandToken('hi /mo there', 6)!;
  expect(replaceCommandToken('hi /mo there', mid)).toEqual({text: 'hi there', caret: 3});
  const atStart = commandToken('/mo there', 3)!;
  expect(replaceCommandToken('/mo there', atStart)).toEqual({text: 'there', caret: 0});
  const atEnd = commandToken('hi /mo', 6)!;
  expect(replaceCommandToken('hi /mo', atEnd)).toEqual({text: 'hi ', caret: 3});
  const whole = commandToken('/mo', 3)!;
  expect(replaceCommandToken('/mo', whole)).toEqual({text: '', caret: 0});
});
it('never collapses tab or newline neighbors and never deletes more than one space (#2306)', () => {
  const tabTail = {start: 3, end: 6, query: 'mo'};
  expect(replaceCommandToken('hi /mo\tthere', tabTail)).toEqual({text: 'hi \tthere', caret: 3});
  const newlineHead = {start: 3, end: 6, query: 'mo'};
  expect(replaceCommandToken('hi\n/mo there', newlineHead)).toEqual({text: 'hi\n there', caret: 3});
  const twoSpaces = {start: 4, end: 7, query: 'mo'};
  expect(replaceCommandToken('hi  /mo  there', twoSpaces)).toEqual({text: 'hi   there', caret: 4});
});
it('hides the active mode command while keeping /model and query filtering', () => {
  expect(builtinOptions('', 'build').map(item => item.id)).toEqual(['model', 'plan']);
  expect(builtinOptions('', 'plan').map(item => item.id)).toEqual(['model', 'build']);
  expect(builtinOptions('build', 'plan').map(item => [item.id, item.description])).toEqual([['build', 'Switch to Build']]);
  expect(builtinOptions('b', 'plan').map(item => item.id)).toEqual(['build']);
  expect(builtinOptions('build', 'build')).toEqual([]);
  expect(builtinOptions('default', 'plan')).toEqual([]);
  expect(builtinOptions('plan', 'plan')).toEqual([]);
  expect(builtinOptions('mod', 'build').map(item => item.id)).toEqual(['model']);
  expect(builtinOptions('').map(item => item.id)).toEqual(['model', 'plan', 'build']);
});
it('admits a bounded Personal selection identity without converting literal text into a skill', () => {
  const ref = {version: 1, scope: {kind: 'personal'}, sourceId: 'personal:test', skillId: 'id', locator: 'a'.repeat(64), revision: 'b'.repeat(64), digest: 'c'.repeat(64), sourceBinding: 'd'.repeat(64)};
  const binding = {id: crypto.randomUUID(), name: 'Test', source: 'Personal', ref};
  expect(skillBindingSchema.parse(binding)).toEqual(binding);
  expect(skillBindingSchema.safeParse({...binding, ref: {...ref, scope: {kind: 'provider', providerId: 'private', scopeId: 'company'}}}).success).toBe(false);
  expect(skillBindingSchema.safeParse('/skill:Test').success).toBe(false);
});

it('sizes the slash palette for every footer block before the cap forces scrolling', () => {
  const base = {loading: false, error: false, skillStatus: false, unavailableSources: 0, nextCursor: false};
  const height = (over: Partial<Parameters<typeof commandPaletteHeight>[0]>) => commandPaletteHeight({...base, options: 3, ...over});
  const bare = height({});
  expect(bare).toBe(3 * 42 + 26 + 16);
  expect(height({unavailableSources: 2}) - bare).toBe(Math.min(76, 2 * 17 + 19));
  expect(height({unavailableSources: 8}) - height({unavailableSources: 6})).toBe(0);
  expect(height({nextCursor: true}) - bare).toBe(30);
  expect(height({skillStatus: true}) - bare).toBe(29);
  expect(height({loading: true, skillStatus: true}) - bare).toBe(58);
  expect(height({loading: true, error: true}) - bare).toBe(58);
  expect(commandPaletteHeight({...base, options: 0, unavailableSources: 2, nextCursor: true})).toBe(137);
  expect(commandPaletteHeight({...base, options: 1, unavailableSources: 8})).toBeGreaterThanOrEqual(76 + 26 + 16 + 42);
  expect(commandPaletteHeight({...base, options: 0})).toBe(113);
  expect(commandPaletteHeight({...base, options: 50, skillStatus: true, unavailableSources: 8, nextCursor: true})).toBe(352);
  expect(height({unavailableSources: 2})).toBeGreaterThan(170);
});

const paletteFixture = `
import React, {useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ComposerCommands, type ComposerCommandsHandle} from './apps/web/src/ComposerCommands';

const defaultCatalog = {scope:{kind:'personal'},sources:[],skills:[],inventoryRevision:'a'.repeat(64),nextCursor:null};
window.fetch = (input: RequestInfo | URL) => Promise.resolve(new Response(JSON.stringify(
  String(input).startsWith('/api/bootstrap') ? {csrfToken:'fixture'} : window.__skillCatalog ?? defaultCatalog
), {status:200, headers:{'Content-Type':'application/json'}}));

function Fixture(){
  const input = useRef<HTMLTextAreaElement>(null), handle = useRef<ComposerCommandsHandle>(null);
  const [draft, setDraft] = useState('');
  return <>
    <textarea id="ta" ref={input} value={draft}
      onChange={event => setDraft(event.target.value)}
      onKeyDown={event => handle.current?.keyDown(event)}/>
    <ComposerCommands ref={handle} input={input} draft={draft} threadId="t1" projectId="p1"
      onDraft={setDraft} onModel={async()=>{}} onMode={async()=>{}} skills={[]} onSkill={()=>{}}/>
  </>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
`;

describe('slash-command palette', () => {
  let browser: Browser, script: string;
  beforeAll(async () => {
    script = (await build({stdin:{contents:paletteFixture,resolveDir:process.cwd(),loader:'tsx'},loader:{'.css':'empty'},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}})).outputFiles[0]!.text;
    browser = await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'msedge'}:{})});
  });
  afterAll(async () => { await browser?.close(); });
  async function openPage(catalog?: unknown): Promise<Page> {
    const page = await browser.newPage();
    await page.setContent('<div id="root"></div>');
    if (catalog) await page.evaluate(value => {(window as unknown as {__skillCatalog?: unknown}).__skillCatalog = value;}, catalog);
    await page.addScriptTag({content: script});
    return page;
  }
  const palette = (page: Page) => page.locator('.composer-command-popover[data-state="open"]');

  it('shows the final command without scrolling when fixed footer rows are present', async () => {
    const source = (id: string, label: string) => ({id, kind: 'personal', label, availability: {status: 'unavailable', reason: 'missing'}});
    const catalog = {scope: {kind: 'personal'}, sources: [source('one', 'Missing one'), source('two', 'Missing two')], skills: [], inventoryRevision: 'a'.repeat(64), nextCursor: null};
    const page = await openPage(catalog);
    try {
      const area = page.locator('#ta');
      await area.click();
      await area.pressSequentially('/');
      const popup = palette(page);
      await popup.waitFor();
      await expect.poll(() => popup.locator('.composer-command-option').count()).toBe(3);
      await expect.poll(() => popup.locator('.composer-command-unavailable').textContent()).toContain('Missing two');
      const metrics = await popup.evaluate(node => {
        const list = node.querySelector('.composer-command-list')!;
        const last = node.querySelectorAll('.composer-command-option')[2]!;
        const listBox = list.getBoundingClientRect(), lastBox = last.getBoundingClientRect();
        return {scrollable: list.scrollHeight - list.clientHeight, clipped: lastBox.bottom - listBox.bottom, height: (node as HTMLElement).offsetHeight};
      });
      expect(metrics.height).toBeGreaterThan(170);
      expect(metrics.scrollable).toBeLessThanOrEqual(1);
      expect(metrics.clipped).toBeLessThanOrEqual(1);
    } finally { await page.close(); }
  });

  it('carries the heading geometry and separation rules in the stylesheet', async () => {
    const {readFileSync} = await import('node:fs');
    const css = readFileSync('apps/web/src/composer-commands.css', 'utf8');
    expect(css).toContain('.composer-command-unavailable-heading{font-size:10px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--muted,#969696);padding:2px 0 1px}');
    expect(css).toMatch(/\.composer-command-unavailable\{[^}]*border-top:1px solid var\(--border,#333\)/);
  });

  it('labels the unavailable skill-sources section with a separated heading', async () => {
    const source = (id: string, label: string) => ({id, kind: 'personal', label, availability: {status: 'unavailable', reason: 'missing'}});
    const catalog = {scope: {kind: 'personal'}, sources: [source('one', 'Missing one')], skills: [], inventoryRevision: 'a'.repeat(64), nextCursor: null};
    const page = await openPage(catalog);
    try {
      const {readFileSync} = await import('node:fs');
      await page.addStyleTag({content: readFileSync('apps/web/src/composer-commands.css', 'utf8')});
      const area = page.locator('#ta');
      await area.click();
      await area.pressSequentially('/');
      const popup = palette(page);
      await popup.waitFor();
      const section = popup.locator('.composer-command-unavailable');
      await expect.poll(() => section.locator('.composer-command-unavailable-heading').textContent()).toBe('Skill sources unavailable');
      const metrics = await section.evaluate(node => {
        const heading = node.querySelector('.composer-command-unavailable-heading')!;
        const cs = getComputedStyle(heading), row = getComputedStyle(node);
        return {first: node.firstElementChild === heading, role: node.getAttribute('role'), label: node.getAttribute('aria-label'), padding: cs.padding, fontSize: cs.fontSize, transform: cs.textTransform, borderTop: row.borderTopWidth};
      });
      expect(metrics.first).toBe(true);
      expect(metrics.role).toBe('status');
      expect(metrics.label).toBe('Unavailable skill sources');
      expect(metrics.padding).toBe('2px 0px 1px');
      expect(metrics.fontSize).toBe('10px');
      expect(metrics.transform).toBe('uppercase');
      expect(metrics.borderTop).toBe('1px');
    } finally { await page.close(); }
  });

  it('keeps one command row visible when a narrow short viewport squeezes the palette', async () => {
    const source = (id: string, label: string) => ({id, kind: 'personal', label, availability: {status: 'unavailable', reason: 'missing'}});
    const catalog = {scope: {kind: 'personal'}, sources: [1, 2, 3, 4].map(index => source('s' + index, 'Missing source ' + index)), skills: [], inventoryRevision: 'a'.repeat(64), nextCursor: null};
    const page = await openPage(catalog);
    try {
      await page.setViewportSize({width: 400, height: 220});
      await page.addStyleTag({content: '*{box-sizing:border-box}body{margin:0}'});
      await page.addStyleTag({path: 'apps/web/src/composer-commands.css'});
      await page.locator('#ta').evaluate((node: HTMLTextAreaElement) => Object.assign(node.style, {position: 'fixed', left: '8px', top: '140px', width: '360px', height: '44px'}));
      const area = page.locator('#ta');
      await area.click();
      await area.pressSequentially('/');
      const popup = palette(page);
      await popup.waitFor();
      await expect.poll(() => popup.locator('.composer-command-unavailable').textContent()).toContain('Missing source 4');
      const metrics = await popup.evaluate(node => {
        const list = node.querySelector('.composer-command-list')!, sources = node.querySelector('.composer-command-unavailable')!, first = node.querySelector('.composer-command-option')!;
        const listBox = list.getBoundingClientRect(), firstBox = first.getBoundingClientRect();
        return {popup: (node as HTMLElement).offsetHeight, list: list.clientHeight, sources: sources.clientHeight, firstVisible: firstBox.top >= listBox.top && firstBox.bottom <= listBox.bottom + 1};
      });
      expect(metrics.popup).toBeLessThan(150);
      expect(metrics.list).toBeGreaterThanOrEqual(42);
      expect(metrics.sources).toBeLessThan(59);
      expect(metrics.firstVisible).toBe(true);
      const sourceMaxHeight = () => popup.locator('.composer-command-unavailable').evaluate(node => getComputedStyle(node).maxHeight);
      await page.setViewportSize({width: 481, height: 220});
      await expect.poll(sourceMaxHeight).toBe('76px');
      await page.setViewportSize({width: 480, height: 220});
      await expect.poll(sourceMaxHeight).toBe('59px');
      await page.setViewportSize({width: 479, height: 220});
      await expect.poll(sourceMaxHeight).toBe('59px');
    } finally { await page.close(); }
  });

  it('keeps the palette dismissed while editing the token after Escape', async () => {
    const page = await openPage();
    try {
      const area = page.locator('#ta');
      await area.click();
      await area.pressSequentially('/');
      await palette(page).waitFor();
      await area.press('Escape');
      await palette(page).waitFor({state:'detached'});
      await area.pressSequentially('x');
      await expect.poll(async () => await palette(page).count(), {timeout:1000}).toBe(0);
    } finally { await page.close(); }
  });

  it('reopens for the next slash token after the dismissed one is deleted', async () => {
    const page = await openPage();
    try {
      const area = page.locator('#ta');
      await area.click();
      await area.pressSequentially('/');
      await palette(page).waitFor();
      await area.press('Escape');
      await area.press('Backspace');
      await area.pressSequentially('/');
      await palette(page).waitFor();
    } finally { await page.close(); }
  });

  it('stays closed when the dismissed token regains focus', async () => {
    const page = await openPage();
    try {
      const area = page.locator('#ta');
      await area.click();
      await area.pressSequentially('hello /mod');
      await palette(page).waitFor();
      await area.press('Escape');
      await palette(page).waitFor({state:'detached'});
      await page.locator('body').click();
      await area.click();
      await expect.poll(async () => await palette(page).count(), {timeout:1000}).toBe(0);
    } finally { await page.close(); }
  });

  it('stays closed when the dismissed token is edited through a selection', async () => {
    const page = await openPage();
    try {
      const area = page.locator('#ta');
      await area.click();
      await area.pressSequentially('hello /mod');
      await palette(page).waitFor();
      await area.press('Escape');
      await palette(page).waitFor({state:'detached'});
      await area.evaluate(element => {(element as HTMLTextAreaElement).setSelectionRange(7, 9); element.dispatchEvent(new Event('select'));});
      await area.pressSequentially('x');
      await expect.poll(async () => await palette(page).count(), {timeout:1000}).toBe(0);
    } finally { await page.close(); }
  });

  it('reopens on refocus after an outside click without Escape', async () => {
    const page = await openPage();
    try {
      const area = page.locator('#ta');
      await area.click();
      await area.pressSequentially('/mod');
      await palette(page).waitFor();
      await page.locator('body').click();
      await palette(page).waitFor({state:'detached'});
      await area.click();
      await palette(page).waitFor();
    } finally { await page.close(); }
  });

  it('reopens when the token is deleted and retyped after an outside dismiss without blur', async () => {
    const page = await openPage();
    try {
      const area = page.locator('#ta');
      await area.click();
      await area.pressSequentially('hello /mod');
      await palette(page).waitFor();
      await page.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true})));
      await palette(page).waitFor({state:'detached'});
      for (let i = 0; i < 4; i++) await area.press('Backspace');
      await area.pressSequentially('/');
      await palette(page).waitFor();
    } finally { await page.close(); }
  });

  it('forgets an outside dismissal after editing and restoring the same query', async () => {
    const page = await openPage();
    try {
      const area = page.locator('#ta');
      await area.fill('/mod');
      await palette(page).waitFor();
      await page.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true})));
      await palette(page).waitFor({state: 'detached'});
      await area.pressSequentially('x');
      await palette(page).waitFor();
      await area.press('Backspace');
      expect(await area.inputValue()).toBe('/mod');
      await expect.poll(() => palette(page).count(), {timeout: 1000}).toBe(1);
    } finally { await page.close(); }
  });

  it('resets Escape dismissal when selection navigation leaves and returns to the token', async () => {
    const page = await openPage();
    try {
      const area = page.locator('#ta');
      await area.fill('hello /mod');
      await palette(page).waitFor();
      await area.press('Escape');
      await palette(page).waitFor({state: 'detached'});
      await area.press('Shift+ArrowLeft');
      await area.press('Home');
      await area.press('End');
      expect(await area.inputValue()).toBe('hello /mod');
      await expect.poll(() => palette(page).count(), {timeout: 1000}).toBe(1);
    } finally { await page.close(); }
  });

  it('captures selection exits before React batches the native listener updates', async () => {
    const page = await openPage();
    try {
      const area = page.locator('#ta');
      await area.fill('hello /mod');
      await palette(page).waitFor();
      await area.press('Escape');
      await palette(page).waitFor({state: 'detached'});
      await area.evaluate(element => {
        const input = element as HTMLTextAreaElement;
        input.setSelectionRange(9, 10); input.dispatchEvent(new Event('select'));
        input.setSelectionRange(0, 0); input.dispatchEvent(new Event('select'));
        input.setSelectionRange(10, 10); input.dispatchEvent(new Event('select'));
      });
      expect(await area.inputValue()).toBe('hello /mod');
      await expect.poll(() => palette(page).count(), {timeout: 1000}).toBe(1);
    } finally { await page.close(); }
  });
});
