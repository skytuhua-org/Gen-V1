import {test, expect, type Page} from '@playwright/test';

async function fixture(page: Page) {
  const requests: string[] = [], errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://127.0.0.1:5802' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/widget-runtime')) {
      requests.push(url.href); return route.abort();
    }
    return route.continue();
  });
  await page.goto('/tests/e2e/fixtures/inbox-controls.html');
  await expect(page.locator('.ui-list-row')).toHaveCount(5);
  return {requests, errors};
}
const filter = (page: Page) => page.getByRole('combobox', {name: 'Inbox filter', exact: true});
const rows = (page: Page) => page.locator('.ui-list-row-main');
const calls = (page: Page) => page.evaluate(() => window.inboxControls.calls);
async function choose(page: Page, label: string) {
  await filter(page).click(); await page.getByRole('option', {name: label, exact: true}).click();
  await expect(filter(page)).toBeFocused(); await expect(filter(page)).toHaveText(label);
}

for(const width of [280,1100])test(`short Inbox controls remain reachable at ${width} pixels`,async({page})=>{
  await page.setViewportSize({width:width+16,height:720});
  await fixture(page);
  const host=page.locator('.fixture-inbox');
  await host.evaluate(element=>{(element as HTMLElement).style.height='120px';});
  const inbox=page.getByRole('region',{name:'Agent inbox',exact:true});
  await expect.poll(()=>inbox.evaluate(node=>node.getBoundingClientRect().height)).toBe(120);
  await expect(inbox).toHaveAttribute('data-columns',width===280?'list':'both');
  const hit=(control:ReturnType<Page['getByRole']>)=>control.evaluate(node=>{
    const {x,y,width,height}=node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(x+width/2,y+height/2));
  });
  for(const control of [filter(page),page.getByRole('button',{name:'Refresh inbox'}),page.getByRole('searchbox',{name:'Search Inbox'})]){
    await control.scrollIntoViewIfNeeded();
    await expect.poll(()=>hit(control)).toBe(true);
  }
  const row=rows(page).filter({hasText:'Review'});
  await row.scrollIntoViewIfNeeded();
  await expect.poll(()=>hit(row)).toBe(true);
  await row.click();
  await expect(inbox).toHaveAttribute('data-columns',width===280?'item':'both');
  await host.evaluate(element=>{
    const wrapper=element as HTMLElement;
    wrapper.style.position='relative';
    const summary=document.createElement('div');
    Object.assign(summary.style,{position:'absolute',left:'0',right:'0',bottom:'0',height:'56px',zIndex:'2',background:'var(--surface)'});
    summary.textContent='Project overview';
    wrapper.append(summary);
  });
  const open=page.getByRole('button',{name:'Open conversation',exact:true});
  await open.evaluate(node=>node.scrollIntoView({block:'end'}));
  await expect.poll(()=>hit(open)).toBe(true);
  await open.click();
  expect(await calls(page)).toEqual([{type:'open',id:'thread-review'}]);
});

test('the rendered Inbox is capped while search and unread use all 1000 results', async ({page}) => {
  await page.setViewportSize({width: 1100, height: 560});
  await page.goto('/tests/e2e/fixtures/inbox-controls.html?long=1000');
  await expect(rows(page)).toHaveCount(200);
  const note = page.getByRole('button', {name: 'Show all 1000 items', exact: true});
  await expect(note).toBeAttached();
  await expect(page.locator('.inbox-unread-count')).toHaveText('4');
  const first = rows(page).first(), last = rows(page).last();
  await first.focus(); await page.keyboard.press('End');
  await expect(last).toBeFocused(); await expect(last).toBeInViewport();
  await page.keyboard.press('ArrowDown'); await expect(last).toBeFocused();
  await page.keyboard.press('Home'); await expect(first).toBeFocused();
  // Settled keyboard selections mark their row read after 500ms. Home selects
  // the unread 'Question' row, so the deterministic settled count is 3.
  await expect(page.locator('.inbox-unread-count')).toHaveText('3');
  const search = page.getByRole('searchbox', {name: 'Search Inbox'});
  await search.fill('Result 994');
  await expect(rows(page)).toHaveCount(1); await expect(rows(page).first()).toContainText('Result 994');
  await expect(note).toHaveCount(0);
  await expect(page.locator('.inbox-unread-count')).toHaveText('3');
});

test('the Inbox cap footer expands every item for the mount and resets on reload', async ({page}) => {
  await page.setViewportSize({width: 1100, height: 560});
  await page.goto('/tests/e2e/fixtures/inbox-controls.html?long=1000');
  const note = page.getByRole('button', {name: 'Show all 1000 items', exact: true});
  await expect(note).toBeAttached();
  await note.click();
  await expect(rows(page)).toHaveCount(1000);
  await expect(note).toHaveCount(0);
  await page.reload();
  await expect(rows(page)).toHaveCount(200);
  await expect(page.getByRole('button', {name: 'Show all 1000 items', exact: true})).toBeAttached();
});

test('an Inbox action failure reserves space below the list and reader',async({page})=>{
  await page.setViewportSize({width:1100,height:380});
  await page.goto('/tests/e2e/fixtures/inbox-controls.html?long=1000');
  await expect(rows(page)).toHaveCount(200);
  await rows(page).first().click();
  await page.evaluate(()=>{window.inboxControls.refreshMode='reject';});
  await page.getByRole('button',{name:'Refresh inbox',exact:true}).click();
  const error=page.getByRole('alert').filter({hasText:'Refresh failed.'});
  await expect(error).toHaveAttribute('data-tone','danger');
  await expect(error).toHaveAttribute('aria-atomic','true');
  const scroll=page.locator('.inbox-tasks-scroll'),reader=page.locator('.inbox-view-items'),last=rows(page).last();
  await last.scrollIntoViewIfNeeded();
  const bottom=async(locator:typeof scroll)=>{const box=await locator.boundingBox();return box!.y+box!.height;};
  const errorBox=await error.boundingBox();
  expect(await bottom(scroll)).toBeLessThanOrEqual(errorBox!.y);
  expect(await bottom(reader)).toBeLessThanOrEqual(errorBox!.y);
  expect(await last.evaluate(node=>{const {x,y,width,height}=node.getBoundingClientRect();return node.contains(document.elementFromPoint(x+width/2,y+height/2));})).toBe(true);
});

test('failure strip Retry reuses the refresh owner, disables in flight, and restores focus after recovery',async({page})=>{
  await fixture(page);
  await page.evaluate(()=>{window.inboxControls.refreshMode='reject';});
  await page.getByRole('button',{name:'Refresh inbox',exact:true}).click();
  const strip=page.locator('.agent-inbox-error');
  await expect(strip).toContainText('Refresh failed.');
  const retry=strip.getByRole('button',{name:'Retry',exact:true});
  await expect(retry).toBeVisible();
  await page.evaluate(()=>{window.inboxControls.refreshMode='success';window.inboxControls.holdRefresh=new Promise(resolve=>window.addEventListener('release-refresh',()=>resolve(),{once:true}));});
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect.poll(()=>calls(page)).toEqual([{type:'refresh'},{type:'refresh'}]);
  await expect(retry).toBeDisabled();
  await page.keyboard.press('Enter');
  await page.evaluate(()=>window.dispatchEvent(new Event('release-refresh')));
  await expect(strip).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Refresh inbox',exact:true})).toBeFocused();
  expect(await calls(page)).toEqual([{type:'refresh'},{type:'refresh'}]);
});

test('Inbox reconnect is polite and clears when the real client resynchronizes',async({page})=>{
  await page.addInitScript(()=>{
    window.EventSource=class extends EventTarget{
      onopen:()=>void=()=>{};onerror:()=>void=()=>{};
      constructor(){super();queueMicrotask(()=>this.onopen());window.addEventListener('fixture-disconnect',()=>this.onerror(),{once:true});}
      close(){}
    } as unknown as typeof EventSource;
  });
  await page.route('**/api/bootstrap',route=>route.fulfill({json:{csrfToken:'fixture-csrf',widgetOrigin:'http://127.0.0.1:5802'}}));
  let snapshots=0,release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/attention',async route=>{
    if(++snapshots>1)await gate;
    return route.fulfill({json:{items:[],unread:0,sequence:snapshots}});
  });
  await page.goto('/tests/e2e/fixtures/inbox-controls.html?network');
  await expect.poll(()=>snapshots).toBe(1);
  await page.evaluate(()=>window.dispatchEvent(new Event('fixture-disconnect')));
  const status=page.getByRole('status').filter({hasText:'Inbox is reconnecting…'});
  try{
    await expect(status).toHaveAttribute('data-tone','info');
    await expect(status).toHaveAttribute('aria-atomic','true');
    await expect(page.locator('.agent-inbox-error').getByRole('button',{name:'Retry',exact:true})).toHaveCount(0);
    await expect.poll(()=>snapshots).toBe(2);
  }finally{release();}
  await expect(status).toHaveCount(0);
});

test('filter keyboard owns its listbox without selecting or reading Inbox rows', async ({page}) => {
  const {requests, errors} = await fixture(page);
  await filter(page).focus(); await page.keyboard.press('Home'); await page.keyboard.press('End');
  await filter(page).dispatchEvent('keydown', {key: 'j', isComposing: true});
  expect(await calls(page)).toEqual([]);
  await page.keyboard.press('ArrowDown');
  const list = page.getByRole('listbox', {name: 'Inbox filter', exact: true});
  await expect(list).toBeVisible(); await expect(list.getByRole('option', {selected: true})).toHaveText('All');
  await expect(page.getByRole('option', {name: 'All', exact: true})).toBeFocused();
  expect(await calls(page)).toEqual([]);
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await expect(filter(page)).toHaveText('Needs you'); await expect(filter(page)).toBeFocused();
  await expect(rows(page)).toHaveCount(3);
  await filter(page).press('ArrowUp'); await expect(page.getByRole('option', {name: 'Completed', exact: true})).toBeFocused();
  await expect(list.getByRole('option', {selected: true})).toHaveText('Needs you');
  await page.keyboard.press('Home'); await page.keyboard.press('End'); await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0); await expect(filter(page)).toBeFocused();
  await expect(filter(page)).toHaveText('Needs you');
  await filter(page).press('u'); await page.keyboard.press('Enter');
  await expect(filter(page)).toHaveText('Unread'); await expect(rows(page)).toHaveCount(3);
  await expect(page.locator('.ui-list-row[data-current=true]')).toHaveCount(0);
  expect(await calls(page)).toEqual([]); expect(requests).toEqual([]); expect(errors).toEqual([]);
});

for (const width of [296, 1100]) test(`filter menu shows complete option labels at ${width} pixels`, async ({page}) => {
  await page.setViewportSize({width, height: 720});
  await fixture(page);
  await filter(page).click();
  const list = page.getByRole('listbox', {name: 'Inbox filter', exact: true});
  await expect(list).toBeVisible();
  const menuBox = await list.boundingBox();
  expect(menuBox).not.toBeNull();
  expect(menuBox!.width).toBeGreaterThanOrEqual(96);
  expect(menuBox!.width).toBeLessThanOrEqual(200);
  if (width === 296) {
    const inboxBox = await page.getByRole('region', {name: 'Agent inbox', exact: true}).boundingBox();
    expect(inboxBox).not.toBeNull();
    expect(menuBox!.x).toBeGreaterThanOrEqual(inboxBox!.x);
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(inboxBox!.x + inboxBox!.width + 1);
  }
  for (const label of ['All', 'Needs you', 'Unread', 'Completed']) {
    const metrics = await list.getByRole('option', {name: label, exact: true}).evaluate(node => {
      const span = node.querySelector('span')!;
      return {scroll: span.scrollWidth, client: span.clientWidth};
    });
    expect(metrics.scroll, label).toBeLessThanOrEqual(metrics.client);
  }
});

test('arrow keys on a row read-toggle continue list navigation instead of trapping focus', async ({page}) => {
  await fixture(page);
  await rows(page).first().click();
  const firstToggle = page.getByRole('button', {name: 'Mark as read', exact: true}).first();
  await firstToggle.focus();
  await expect(firstToggle).toBeFocused();
  await page.keyboard.press('ArrowDown');
  // List navigation must still own the keys: selection advances and focus leaves
  // the toggle for the next row, exactly as it does from the row button itself.
  await expect(firstToggle).not.toBeFocused();
  await expect(page.locator('.ui-list-row-main').nth(1)).toBeFocused();
  expect(await page.evaluate(() => window.inboxControls.calls.filter((c: {type: string}) => c.type !== 'refresh').length)).toBe(0);
});

test('exclusive filters keep the reader honest to the visible list', async ({page}) => {
  await fixture(page);
  await rows(page).filter({hasText: 'Review'}).click();
  const reader = page.getByRole('region', {name: 'Review', exact: true});
  await expect(reader).toBeVisible();
  for (const [label, titles, readerShown] of [
    ['Needs you', ['Question', 'Review', 'Failed task'], true],
    ['Unread', ['Question', 'Failed task', 'Completed task'], false],
    ['Completed', ['Completed task', 'Resolved question'], false],
    ['All', ['Question', 'Review', 'Failed task', 'Completed task', 'Resolved question'], true],
  ] as const) {
    await choose(page, label); await expect(page.locator('.ui-list-row-title')).toHaveText(titles.map(title => title === 'Question' || title === 'Failed task' || title === 'Completed task' ? 'Unread. ' + title : title));
    if (readerShown) {
      await expect(reader).toBeVisible(); await expect(reader.getByRole('button', {name: 'Open conversation'})).toBeVisible();
    } else {
      await expect(reader).toHaveCount(0); await expect(page.getByRole('heading', {name: 'Select an item', exact: true})).toBeVisible();
    }
    await filter(page).click(); await expect(page.getByRole('option', {selected: true})).toHaveText(label); await page.keyboard.press('Escape');
  }
  await page.getByRole('searchbox', {name: 'Search Inbox'}).fill('Failed');
  await choose(page, 'Completed'); await expect(page.getByText('Nothing matches', {exact: true})).toBeVisible();
  await choose(page, 'Needs you'); await expect(rows(page)).toHaveCount(1);
  await page.getByRole('searchbox').press('Escape'); await expect(rows(page)).toHaveCount(3);
  expect(await calls(page)).toEqual([]);
  expect(await page.evaluate(() => window.inboxControls.items.map(item => [item.id, item.state, item.actionable]))).toEqual([
    ['question', 'needs-input', true], ['review', 'needs-review', true], ['failed', 'failed', false], ['completed', 'completed', false], ['resolved', 'resolved', false],
  ]);
});

test('Escape, outside click, focus departure and Tab dismiss without changing the filter', async ({page}) => {
  await fixture(page); await choose(page, 'Completed');
  await filter(page).click(); await page.keyboard.press('ArrowUp'); await page.keyboard.press('Escape');
  await expect(filter(page)).toBeFocused(); await expect(filter(page)).toHaveText('Completed');
  await filter(page).click(); await page.getByRole('heading', {name: 'Inbox', exact: true}).click();
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await filter(page).click(); await page.getByRole('searchbox').focus();
  await expect(page.getByRole('listbox')).toHaveCount(0); await expect(page.getByRole('searchbox')).toBeFocused();
  await filter(page).click(); await page.keyboard.press('Tab');
  await expect(page.getByRole('listbox')).toHaveCount(0); await expect(page.getByRole('button', {name: 'Mark all as read', exact: true})).toBeFocused();
  await expect(filter(page)).toHaveText('Completed');
  expect(await calls(page)).toEqual([]);
});

test('refresh succeeds through the supplied handler while retaining filter, selection and unread state', async ({page}) => {
  const {requests, errors} = await fixture(page);
  await rows(page).filter({hasText: 'Review'}).click(); await choose(page, 'Needs you');
  const refresh = page.getByRole('button', {name: 'Refresh inbox', exact: true});
  await refresh.focus(); await page.keyboard.press('Enter');
  await expect(page.getByRole('region', {name: 'Review', exact: true})).toContainText('Refreshed.');
  await expect(filter(page)).toHaveText('Needs you'); await expect(rows(page)).toHaveCount(3); await expect(refresh).toBeFocused();
  expect(await calls(page)).toEqual([{type: 'refresh'}]);
  expect(await page.evaluate(() => window.inboxControls.items.filter(item => !item.read).map(item => item.id))).toEqual(['question', 'failed', 'completed']);
  expect(requests).toEqual([]); expect(errors).toEqual([]);
});

for (const mode of ['reject', 'throw', 'source-error'] as const) {
  test(`refresh ${mode} retains records and reports the existing failure`, async ({page}) => {
    const {errors} = await fixture(page);
    await page.evaluate(mode => {window.inboxControls.refreshMode = mode;}, mode);
    await choose(page, 'Unread'); await page.getByRole('button', {name: 'Refresh inbox', exact: true}).click();
    await expect(page.getByRole('alert').filter({hasText:mode === 'source-error' ? 'Inbox could not load.' : 'Refresh failed.'})).toBeVisible();
    await expect(filter(page)).toHaveText('Unread'); await expect(rows(page)).toHaveCount(3);
    expect(await calls(page)).toEqual([{type: 'refresh'}]); expect(errors).toEqual([]);
  });
}

test('reading and failed canonical navigation never approve or falsely mark an unread item read', async ({page}) => {
  const {requests, errors} = await fixture(page);
  await rows(page).filter({hasText: 'Question'}).first().click();
  await expect(page.getByRole('button', {name: 'Question, Needs your input', exact: true})).toBeVisible();
  await page.locator('.inbox-item-toolbar').getByRole('button', {name: 'Mark as unread'}).click();
  await page.evaluate(() => {window.inboxControls.openMode = 'reject';});
  await page.getByRole('button', {name: 'Open conversation'}).click();
  await expect(page.getByRole('alert').filter({hasText:'Navigation failed.'})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Question, Needs your input, unread', exact: true})).toHaveAttribute('aria-current', 'true');
  expect(await calls(page)).toEqual([{type: 'read', id: 'question'}, {type: 'unread', id: 'question'}, {type: 'open', id: 'thread-question'}]);
  expect(await page.evaluate(() => window.inboxControls.items.find(item => item.id === 'question'))).toMatchObject({read: false, state: 'needs-input', actionable: true});
  expect(requests).toEqual([]); expect(errors).toEqual([]);
});

test('read-state rejection remains visible without changing read state or invoking navigation', async ({page}) => {
  await fixture(page); await page.evaluate(() => {window.inboxControls.readMode = 'reject';});
  await rows(page).filter({hasText: 'Question'}).first().click();
  await expect(page.getByRole('alert').filter({hasText:'Read state could not save.'})).toBeVisible();
  expect(await calls(page)).toEqual([{type: 'read', id: 'question'}]);
  expect(await page.evaluate(() => window.inboxControls.items[0])).toMatchObject({read: false, state: 'needs-input', actionable: true});
});

test('narrow themed controls and popup fit without overflow and retain list/reader Escape ownership', async ({page}, info) => {
  await fixture(page); await page.emulateMedia({reducedMotion: 'reduce'});
  for (const [theme, width] of [['dark', 320], ['light', 390], ['light', 1100], ['dark', 1100]] as const) {
    await page.setViewportSize({width, height: 620}); await page.evaluate(theme => {document.documentElement.dataset.theme = theme;}, theme);
    await choose(page, 'Completed'); await filter(page).click();
    const popup = page.getByRole('listbox'); await expect(popup).toBeVisible();
    for (const control of [filter(page), page.getByRole('button', {name: 'Refresh inbox', exact: true}), popup]) {
      const box = await control.boundingBox(); expect(box).not.toBeNull(); expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({path: info.outputPath(`${theme}-${width}.png`)});
    await page.keyboard.press('Escape'); await expect(filter(page)).toBeFocused();
  }
  await page.setViewportSize({width: 390, height: 620}); await choose(page, 'All');
  await rows(page).first().click(); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'item');
  await page.keyboard.press('Escape'); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'list'); await expect(rows(page).first()).toBeFocused();
});


test('Mark read settles immediately and the delayed automatic read does not double-write', async ({page}) => {
  await fixture(page);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 100));
  await rows(page).filter({hasText: 'Question'}).first().click();
  expect(await calls(page)).toEqual([]);
  await page.locator('.inbox-item-toolbar').getByRole('button', {name: 'Mark as read', exact: true}).click();
  await page.clock.runFor(600);
  expect(await calls(page)).toEqual([{type: 'read', id: 'question'}]);
  await expect(page.getByRole('button', {name: 'Question, Needs your input', exact: true})).toBeVisible();
});

test('automatic read stays unwritten at 499ms and settles once at 500ms', async ({page}) => {
  await fixture(page);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 100));
  await rows(page).filter({hasText: 'Question'}).first().click();
  await page.clock.runFor(499);
  expect(await calls(page)).toEqual([]);
  await page.clock.runFor(1);
  await expect.poll(() => calls(page)).toEqual([{type: 'read', id: 'question'}]);
  await expect.poll(() => page.evaluate(() => window.inboxControls.items.find(item => item.id === 'question')?.read)).toBe(true);
  await page.clock.runFor(500);
  expect(await calls(page)).toEqual([{type: 'read', id: 'question'}]);
});

test('an automatic read in flight disables the reader action until it settles', async ({page}) => {
  await fixture(page);
  await page.evaluate(() => {
    window.inboxControls.holdRead = new Promise(resolve => window.addEventListener('fixture-release-read', () => resolve(), {once:true}));
  });
  await rows(page).filter({hasText: 'Question'}).first().click();
  await expect.poll(() => calls(page)).toEqual([{type: 'read', id: 'question'}]);
  await expect(page.locator('.inbox-item-toolbar').getByRole('button', {name: 'Mark as read', exact: true})).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('fixture-release-read')));
  const unreadAction=page.locator('.inbox-item-toolbar').getByRole('button', {name: 'Mark as unread', exact: true});
  await expect(unreadAction).toBeEnabled();
  await unreadAction.click();
  await expect.poll(() => calls(page)).toEqual([{type: 'read', id: 'question'}, {type: 'unread', id: 'question'}]);
  await expect(page.getByRole('button', {name: 'Question, Needs your input, unread', exact: true})).toBeVisible();
});


for(const action of ['refresh','unread','open'] as const){
  test(`successful ${action} retry clears only its current failure`,async({page})=>{
    await fixture(page);await rows(page).filter({hasText:'Review'}).click();
    const button=action==='unread'?page.locator('.inbox-item-toolbar').getByRole('button',{name:'Mark as unread',exact:true}):page.getByRole('button',{name:action==='refresh'?'Refresh inbox':'Open conversation',exact:true});
    await page.evaluate(action=>{const state=window.inboxControls;if(action==='refresh')state.refreshMode='reject';else if(action==='unread')state.unreadMode='reject';else state.openMode='reject';},action);
    await button.click();await expect(page.locator('.agent-inbox-error')).toContainText(action==='refresh'?'Refresh failed.':action==='unread'?'Unread state could not save.':'Navigation failed.');
    await page.evaluate(action=>{const state=window.inboxControls;if(action==='refresh')state.refreshMode='success';else if(action==='unread')state.unreadMode='success';else state.openMode='success';},action);
    await button.click();await expect(page.locator('.agent-inbox-error')).toHaveCount(0);
  });
}
for(const outcome of ['success','reject'] as const){
  test(`late ${outcome} for item A cannot replace item B's current error`,async({page})=>{
    await fixture(page);await rows(page).filter({hasText:'Review'}).click();
    await page.evaluate(outcome=>{window.inboxControls.unreadMode=outcome;window.inboxControls.holdUnread=new Promise(resolve=>window.addEventListener('release-unread',()=>resolve(),{once:true}));},outcome);
    await page.locator('.inbox-item-toolbar').getByRole('button',{name:'Mark as unread',exact:true}).click();
    await expect.poll(()=>calls(page)).toEqual([{type:'unread',id:'review'}]);
    await page.evaluate(()=>{window.inboxControls.readMode='reject';});
    await rows(page).filter({hasText:'Failed task'}).click();
    await expect(page.locator('.agent-inbox-error > span')).toHaveText('Read state could not save.');
    await page.evaluate(()=>window.dispatchEvent(new Event('release-unread')));
    await page.evaluate(async()=>{await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);});
    await expect(page.locator('.agent-inbox-error > span')).toHaveText('Read state could not save.');
  });
  test(`repeated activations during a refresh issue exactly one fetch (${outcome})`,async({page})=>{
    await fixture(page);
    await page.evaluate(()=>{window.inboxControls.holdRefresh=new Promise(resolve=>window.addEventListener('release-refresh',()=>resolve(),{once:true}));});
    const refresh=page.getByRole('button',{name:'Refresh inbox',exact:true});
    await refresh.click();
    await expect.poll(()=>calls(page)).toEqual([{type:'refresh'}]);
    // issue #2337: the in-flight refresh disables the action so double-clicks cannot queue another fetch
    await expect(refresh).toBeDisabled();
    await expect(refresh).toHaveAttribute('aria-busy','true');
    await expect(refresh).toHaveAttribute('title','Refreshing…');
    await page.keyboard.press('Enter');
    await page.evaluate(()=>window.dispatchEvent(new Event('release-refresh')));
    await expect(refresh).toBeEnabled();
    expect(await calls(page)).toEqual([{type:'refresh'}]);
  });
}


test('a deferred automatic read cannot clear a newer navigation failure',async({page})=>{
  await fixture(page);await page.clock.install();await page.clock.pauseAt(new Date(Date.now()+100));
  await rows(page).filter({hasText:'Question'}).first().click();
  await page.evaluate(()=>{window.inboxControls.openMode='reject';});
  await page.getByRole('button',{name:'Open conversation',exact:true}).click();
  await expect(page.locator('.agent-inbox-error > span')).toHaveText('Navigation failed.');
  await page.clock.runFor(600);
  await expect.poll(()=>calls(page)).toEqual([{type:'open',id:'thread-question'},{type:'read',id:'question'}]);
  await expect(page.locator('.agent-inbox-error > span')).toHaveText('Navigation failed.');
});

test('reselecting an item observes its held read failure without another write',async({page})=>{
  await fixture(page);await page.clock.install();await page.clock.pauseAt(new Date(Date.now()+100));
  await page.evaluate(()=>{window.inboxControls.readMode='reject';window.inboxControls.holdRead=new Promise(resolve=>window.addEventListener('release-read',()=>resolve(),{once:true}));});
  const question=rows(page).filter({hasText:'Question'}).first();await question.click();await page.clock.runFor(600);
  await expect.poll(()=>calls(page)).toEqual([{type:'read',id:'question'}]);
  await question.click();await page.clock.runFor(600);
  expect(await calls(page)).toEqual([{type:'read',id:'question'}]);
  await page.evaluate(()=>window.dispatchEvent(new Event('release-read')));
  await expect(page.locator('.agent-inbox-error > span')).toHaveText('Read state could not save.');
  expect(await calls(page)).toEqual([{type:'read',id:'question'}]);
});

async function twoFrames(page: Page) {
  await page.evaluate(async() => {await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);});
}

async function controlFrames(page: Page) {
  await page.evaluate(() => {
    type Entry = {callback: FrameRequestCallback; cancelled: boolean};
    const entries: Entry[] = [];
    (window as unknown as {inboxRafEntries: Entry[]}).inboxRafEntries = entries;
    window.requestAnimationFrame = callback => {entries.push({callback, cancelled: false}); return entries.length;};
    window.cancelAnimationFrame = id => {const entry = entries[id - 1]; if (entry) entry.cancelled = true;};
  });
}

async function flushFrames(page: Page) {
  await page.evaluate(() => {
    const entries = (window as unknown as {inboxRafEntries: Array<{callback: FrameRequestCallback; cancelled: boolean}>}).inboxRafEntries.splice(0);
    for (const entry of entries) if (!entry.cancelled) entry.callback(performance.now());
  });
}

test('wide Escape dismisses the reader to a full list and returns focus to the same row', async ({page}) => {
  await fixture(page); await page.setViewportSize({width: 1100, height: 760});
  const review = rows(page).filter({hasText: 'Review'}).first();
  await review.click(); await expect(page.getByRole('region', {name: 'Review', exact: true})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'list');
  await expect(page.getByRole('region', {name: 'Review', exact: true})).toHaveCount(0);
  await expect(page.getByRole('region', {name: 'Selected inbox item', exact: true})).toHaveCount(0);
  await expect(review).toBeFocused();
});

test('after explicit dismissal j traverses from the focused row instead of reselecting the first row', async ({page}) => {
  await fixture(page); await page.setViewportSize({width: 1100, height: 760});
  const review = rows(page).filter({hasText: 'Review'}).first(), failed = rows(page).filter({hasText: 'Failed task'}).first();
  await review.click(); await page.keyboard.press('Escape'); await expect(review).toBeFocused();
  await page.keyboard.press('j');
  await expect(failed).toBeFocused();
  await expect(page.locator('.ui-list-row[data-current=true]').filter({hasText: 'Failed task'})).toHaveCount(1);
});

test('explicit dismissal survives resize until the next explicit choose restores measured columns', async ({page}) => {
  await fixture(page); await page.setViewportSize({width: 1100, height: 760});
  const review = rows(page).filter({hasText: 'Review'}).first();
  await review.click(); await page.keyboard.press('Escape'); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'list');
  await page.setViewportSize({width: 390, height: 760}); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'list');
  await page.setViewportSize({width: 1100, height: 760}); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'list');
  await review.click(); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'both');
  await page.setViewportSize({width: 390, height: 760}); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'item');
});

test('Escape ownership is limited to chosen reader dismissal and non-composing search clearing', async ({page}) => {
  await fixture(page);
  await page.evaluate(() => {
    (window as unknown as {escapeBubbles: number}).escapeBubbles = 0;
    document.addEventListener('keydown', event => {if (event.key === 'Escape') (window as unknown as {escapeBubbles: number}).escapeBubbles++;});
  });
  await rows(page).first().focus(); await page.keyboard.press('Escape');
  expect(await page.evaluate(() => (window as unknown as {escapeBubbles: number}).escapeBubbles)).toBe(1);
  await rows(page).filter({hasText: 'Review'}).first().click(); await page.keyboard.press('Escape');
  expect(await page.evaluate(() => (window as unknown as {escapeBubbles: number}).escapeBubbles)).toBe(1);
  const search = page.getByRole('searchbox', {name: 'Search Inbox'}); await search.fill('failed');
  await search.dispatchEvent('keydown', {key: 'Escape', isComposing: true}); await expect(search).toHaveValue('failed');
  await search.dispatchEvent('keydown', {key: 'Escape', keyCode: 229}); await expect(search).toHaveValue('failed');
  await search.press('Escape'); await expect(search).toHaveValue('');
  const review = rows(page).filter({hasText: 'Review'}).first();
  await review.click(); await expect(page.getByRole('region', {name: 'Review', exact: true})).toBeVisible();
  await search.focus(); await search.press('Escape'); await expect(page.getByRole('region', {name: 'Review', exact: true})).toBeVisible();
  await review.evaluate(node => node.addEventListener('keydown', event => event.preventDefault(), {capture: true, once: true}));
  await review.focus(); await page.keyboard.press('Escape'); await expect(page.getByRole('region', {name: 'Review', exact: true})).toBeVisible();
  const reader = page.getByRole('region', {name: 'Review', exact: true});
  await filter(page).focus(); await page.keyboard.press('Escape'); await expect(reader).toBeVisible();
  await filter(page).click(); await expect(page.getByRole('listbox', {name: 'Inbox filter', exact: true})).toBeVisible();
  await page.keyboard.press('Escape'); await expect(page.getByRole('listbox', {name: 'Inbox filter', exact: true})).toHaveCount(0); await expect(reader).toBeVisible();
  await page.evaluate(() => {
    const owner = document.querySelector('.agent-inbox');
    const textarea = document.createElement('textarea'); textarea.className = 'escape-ownership-textarea';
    const editable = document.createElement('div'); editable.className = 'escape-ownership-editable'; editable.contentEditable = 'true'; editable.tabIndex = 0; editable.textContent = 'editable';
    owner?.append(textarea, editable);
  });
  await page.locator('.escape-ownership-textarea').focus(); await page.keyboard.press('Escape'); await expect(reader).toBeVisible();
  await page.locator('.escape-ownership-editable').focus(); await page.keyboard.press('Escape'); await expect(reader).toBeVisible();
});

async function setInboxWidth(page: Page, target: number) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const actual = await page.locator('.agent-inbox').evaluate(node => node.getBoundingClientRect().width), viewport = page.viewportSize();
    if (!viewport || Math.abs(actual - target) < 0.5) break;
    await page.setViewportSize({width: Math.max(320, Math.round(viewport.width + target - actual)), height: 760});
  }
  await expect.poll(() => page.locator('.agent-inbox').evaluate(node => node.getBoundingClientRect().width)).toBeCloseTo(target, 0);
}

test('choose restores measured 860/892 container hysteresis after explicit dismissal', async ({page}) => {
  await fixture(page); await setInboxWidth(page, 1100);
  const review = rows(page).filter({hasText: 'Review'}).first();
  await review.click(); await page.keyboard.press('Escape'); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'list');
  await setInboxWidth(page, 859); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'list');
  await setInboxWidth(page, 1100); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'list');
  await review.click(); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'both');
  await setInboxWidth(page, 859); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'item');
  await setInboxWidth(page, 880); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'item');
  await setInboxWidth(page, 892); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'both');
  await setInboxWidth(page, 860); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'both');
  await setInboxWidth(page, 859); await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'item');
});

test('newer Back cancels a pending choose-to-reader focus request', async ({page}) => {
  await fixture(page); await page.setViewportSize({width: 390, height: 760}); await controlFrames(page);
  const review = rows(page).filter({hasText: 'Review'}).first();
  await page.evaluate(() => {
    (window as unknown as {readerFocuses: number}).readerFocuses = 0;
    document.addEventListener('focusin', event => {if ((event.target as HTMLElement).classList.contains('inbox-view-items')) (window as unknown as {readerFocuses: number}).readerFocuses++;});
  });
  await review.click(); await expect(page.getByRole('button', {name: 'Inbox', exact: true})).toBeVisible();
  await page.getByRole('button', {name: 'Inbox', exact: true}).click();
  await flushFrames(page);
  await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'list');
  await expect(review).toBeFocused();
  await expect(page.getByRole('region', {name: 'Review', exact: true})).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as {readerFocuses: number}).readerFocuses)).toBe(0);
});

test('a list mutation cancels a pending same-row return without stealing newer focus', async ({page}) => {
  await fixture(page); await page.setViewportSize({width: 1100, height: 760}); await controlFrames(page);
  const refresh = page.getByRole('button', {name: 'Refresh inbox', exact: true}), review = rows(page).filter({hasText: 'Review'}).first();
  await review.click();
  await page.evaluate(() => {window.inboxControls.holdRefresh = new Promise(resolve => window.addEventListener('release-refresh', () => resolve(), {once: true}));});
  await refresh.click(); await expect.poll(() => calls(page)).toEqual([{type: 'refresh'}]);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.dispatchEvent(new Event('release-refresh')));
  await expect(rows(page).filter({hasText: 'Refreshed.'})).toHaveCount(5);
  await flushFrames(page);
  await expect(page.locator('.agent-inbox')).toHaveAttribute('data-columns', 'list');
  await expect(refresh).toBeFocused();
  await expect(review).not.toBeFocused();
});

test('a newer focus intent fences a pending same-row return', async ({page}) => {
  await fixture(page); await page.setViewportSize({width: 1100, height: 760});
  await rows(page).filter({hasText: 'Review'}).first().click();
  await page.evaluate(() => {
    document.querySelector('.inbox-view-items')?.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}));
    (document.querySelector('button[aria-label="Refresh inbox"]') as HTMLElement | null)?.focus();
  });
  await twoFrames(page);
  await expect(page.getByRole('button', {name: 'Refresh inbox', exact: true})).toBeFocused();
});

// #1712 T02: the reader must never show an item that left the filtered list.
test('filtering out the open item clears the reader until it re-enters the list', async ({page}) => {
  await fixture(page);
  await rows(page).filter({hasText: 'Review'}).click();
  await expect(page.getByRole('region', {name: 'Review', exact: true})).toBeVisible();
  await choose(page, 'Completed');
  await expect(page.getByRole('region', {name: 'Review', exact: true})).toHaveCount(0);
  await expect(page.getByRole('heading', {name: 'Select an item', exact: true})).toBeVisible();
  await choose(page, 'Needs you');
  await expect(page.getByRole('region', {name: 'Review', exact: true})).toBeVisible();
});

test('single-column: a filtered-out open item does not linger when the pane narrows', async ({page}) => {
  await fixture(page);
  await rows(page).filter({hasText: 'Review'}).click();
  await expect(page.getByRole('region', {name: 'Review', exact: true})).toBeVisible();
  await choose(page, 'Completed');
  await expect(page.getByRole('region', {name: 'Review', exact: true})).toHaveCount(0);
  await page.setViewportSize({width: 400, height: 800});
  await expect(page.getByRole('region', {name: 'Review', exact: true})).toHaveCount(0);
  await expect(rows(page)).toHaveCount(2);
});

test('search and filter reset controls restore results and focus', async ({page}) => {
  await page.setViewportSize({width: 320, height: 760});
  await page.emulateMedia({reducedMotion: 'reduce'});
  await fixture(page);
  const search = page.getByRole('searchbox', {name: 'Search Inbox'});
  const clear = page.getByRole('button', {name: 'Clear search', exact: true});
  const reset = page.getByRole('button', {name: 'Clear search and filter'});
  await choose(page, 'Unread');
  await search.fill('no matching inbox item');
  await expect(page.getByRole('heading', {name: 'Nothing matches'})).toBeVisible();
  await search.press('Tab');
  await expect(clear).toBeFocused();
  await clear.press('Enter');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await expect(filter(page)).toHaveText('Unread');
  await expect(rows(page)).toHaveCount(3);
  await search.fill('no matching inbox item');
  await test.info().attach('Filtered Inbox at 320 px with synthetic items', {body: await page.screenshot(), contentType: 'image/png'});
  await reset.click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await expect(filter(page)).toHaveText('All');
  await expect(rows(page)).toHaveCount(5);
  await expect(clear).toHaveCount(0);
  await expect(reset).toHaveCount(0);
  expect(await calls(page)).toEqual([]);
});

test('a genuinely empty Inbox offers search clear without a filter reset', async ({page}) => {
  await page.goto('/tests/e2e/fixtures/inbox-controls.html?empty');
  await page.getByRole('searchbox', {name: 'Search Inbox'}).fill('no matching inbox item');
  await expect(page.getByRole('heading', {name: 'You are all caught up'})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Clear search', exact: true})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Clear search and filter'})).toHaveCount(0);
});
test('a successful refresh confirms Updated HH:MM then reverts to the unread count', async ({page}) => {
  await fixture(page);
  const count = page.locator('.inbox-unread-count');
  await expect(count).toHaveText('3');
  await page.getByRole('button', {name: 'Refresh inbox', exact: true}).click();
  await expect(count).toHaveText(/^Updated \d{2}:\d{2}$/);
  await expect(count).toHaveText('3', {timeout: 6000});
});

test('a source-failed refresh reports Refresh failed briefly', async ({page}) => {
  await fixture(page);
  await page.evaluate(() => {window.inboxControls.refreshMode = 'source-error';});
  const count = page.locator('.inbox-unread-count');
  await page.getByRole('button', {name: 'Refresh inbox', exact: true}).click();
  await expect(count).toHaveText('Refresh failed');
  await expect(count).toHaveText('3', {timeout: 6000});
});

test('ArrowRight routes into the reader, Escape and ArrowLeft return to the row without clearing it', async ({page}) => {
  await fixture(page);
  const first = rows(page).filter({hasText: 'Question'}).first();
  await first.click();
  const reader = page.locator('.inbox-view-items');
  await expect(reader).toBeVisible();
  // Two-column route in: ArrowRight from the selected row focuses the reader pane.
  await first.focus();
  await page.keyboard.press('ArrowRight');
  await expect(reader).toBeFocused();
  // The reader actions are reachable by Tab from here.
  await page.keyboard.press('Tab');
  await expect(page.locator('.inbox-item-toolbar').getByRole('button', {name: /Mark as (un)?read/})).toBeFocused();
  // Escape returns focus to the row and keeps the item open.
  await page.keyboard.press('Escape');
  await expect(first).toBeFocused();
  await expect(reader).toBeVisible();
  await expect(page.getByRole('button', {name: 'Question, Needs your input', exact: true})).toBeVisible();
  // ArrowLeft from inside the reader also returns to the row.
  await page.keyboard.press('l');
  await expect(reader).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(first).toBeFocused();
  await expect(reader).toBeVisible();
});

test('ArrowRight is a no-op in single-column layouts and inside the search input', async ({page}) => {
  await page.setViewportSize({width: 700, height: 760});
  await fixture(page);
  // Single-column list mode, no selection: ArrowRight/l on a focused row do nothing.
  const first = rows(page).first();
  await first.focus();
  await page.keyboard.press('ArrowRight');
  await expect(first).toBeFocused();
  await page.keyboard.press('l');
  await expect(first).toBeFocused();
  // Single-column item mode: Escape keeps the existing back-out behavior.
  await first.click();
  const reader = page.locator('.inbox-view-items');
  await expect(reader).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(first).toBeFocused();
  await expect(page.getByRole('heading', {name: 'Inbox', exact: true})).toBeVisible();
  // Search input owns the keys: no reader focus jump, characters still type.
  await page.getByRole('searchbox', {name: 'Search Inbox'}).fill('');
  await page.getByRole('searchbox', {name: 'Search Inbox'}).focus();
  await page.keyboard.press('l');
  await expect(page.getByRole('searchbox', {name: 'Search Inbox'})).toBeFocused();
  await expect(page.getByRole('searchbox', {name: 'Search Inbox'})).toHaveValue('l');
});

test('list and reader scrollers expose a thin scrollbar instead of hiding it', async ({page}) => {
  await page.setViewportSize({width: 900, height: 320});
  await fixture(page);
  const probe = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('.inbox-tasks-scroll');
    if (!scroller) return null;
    const bar = getComputedStyle(scroller, '::-webkit-scrollbar');
    const thumb = getComputedStyle(scroller, '::-webkit-scrollbar-thumb');
    const track = getComputedStyle(scroller, '::-webkit-scrollbar-track');
    const overflowed = scroller.scrollHeight > scroller.clientHeight;
    return {
      overflowed,
      consumed: scroller.offsetWidth - scroller.clientWidth,
      width: bar.width, display: bar.display,
      thumbRadius: thumb.borderTopLeftRadius, thumbColor: thumb.backgroundColor,
      trackColor: track.backgroundColor,
      gutter: getComputedStyle(scroller).scrollbarGutter,
    };
  });
  expect(probe, 'fixture must mount .inbox-tasks-scroll').not.toBeNull();
  expect(probe!.display).not.toBe('none');
  expect(probe!.width).toBe('6px');
  expect(probe!.thumbRadius).toBe('3px');
  expect(probe!.trackColor).toBe('rgba(0, 0, 0, 0)');
  expect(probe!.gutter).toBe('auto');
  expect(probe!.overflowed, 'short viewport must overflow the list').toBe(true);
  // Overlay scrollbars (headless CI) consume no layout width; classic scrollbars
  // consume exactly the thin 6 px. Anything wider would shift content, which the
  // issue forbids.
  expect([0, 6]).toContain(probe!.consumed);
});
test('INB05 repro: a focused row removed by membership change recovers focus to the next row', async ({page}) => {
  await page.setViewportSize({width: 1100, height: 560});
  await fixture(page);
  // Unread filter shows question/failed/completed; mark the middle row read
  // through its row toggle and the membership commit removes the focused row.
  await choose(page, 'Unread');
  await expect(rows(page)).toHaveCount(3);
  // The read toggle lives in the row meta, outside .ui-list-row-main, and is
  // hover/focus-revealed; a direct click is the real gesture and lands focus
  // on the toggle inside the row.
  const failed = page.locator('.ui-list-row', {hasText: 'Failed task'});
  await failed.getByRole('button', {name: 'Mark as read', exact: true}).click();
  await expect(rows(page)).toHaveCount(2);
  // Focus must recover to the next row in the captured order, never strand on body.
  await expect(rows(page).filter({hasText: 'Completed task'})).toBeFocused();
});

test('INB05 repro: removal recovery never emits read/unread/open actions', async ({page}) => {
  await page.setViewportSize({width: 1100, height: 560});
  await fixture(page);
  await choose(page, 'Unread');
  const before = await calls(page);
  const failed = page.locator('.ui-list-row', {hasText: 'Failed task'});
  await failed.getByRole('button', {name: 'Mark as read', exact: true}).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).filter({hasText: 'Completed task'})).toBeFocused();
  // The only call is the read write the toggle itself issued; the recovery
  // focus movement must not choose, mark, or open anything.
  const after = await calls(page);
  expect(after.length).toBe(before.length + 1);
  expect(after[after.length - 1]).toEqual({type: 'read', id: 'failed'});
});
test('INB05: removing the first focused row recovers to the next row in order', async ({page}) => {
  await page.setViewportSize({width: 1100, height: 560});
  await fixture(page);
  await choose(page, 'Unread');
  // Captured order is question,failed,completed; removing the first row must
  // recover forward, never backward off the list.
  await rows(page).filter({hasText: 'Question'}).click();
  await page.evaluate(() => window.inboxControls.removeItem!('question'));
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).filter({hasText: 'Failed task'})).toBeFocused();
});

test('INB05: removing the last focused row recovers to the previous row in order', async ({page}) => {
  await page.setViewportSize({width: 1100, height: 560});
  await fixture(page);
  await choose(page, 'Unread');
  await rows(page).filter({hasText: 'Completed task'}).click();
  await page.evaluate(() => window.inboxControls.removeItem!('completed'));
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).filter({hasText: 'Failed task'})).toBeFocused();
});

test('INB05: removing every row recovers to the named Search Inbox input', async ({page}) => {
  await page.setViewportSize({width: 1100, height: 560});
  await fixture(page);
  await choose(page, 'Unread');
  await rows(page).filter({hasText: 'Question'}).click();
  // One batched membership commit removes all three rows, so no row is
  // eligible and the chain falls through to the visible named search input.
  await page.evaluate(() => {
    window.inboxControls.removeItem!('question');
    window.inboxControls.removeItem!('failed');
    window.inboxControls.removeItem!('completed');
  });
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByRole('searchbox', {name: 'Search Inbox'})).toBeFocused();
});

test('INB05: removal never steals focus already resting on a real destination', async ({page}) => {
  await page.setViewportSize({width: 1100, height: 560});
  await fixture(page);
  await choose(page, 'Unread');
  // The user, not the removal, owns focus in the search field: recovery must
  // not fire even though rows vanish in the same commit.
  const search = page.getByRole('searchbox', {name: 'Search Inbox'});
  await search.click();
  await rows(page).filter({hasText: 'Question'}).click();
  await search.click();
  await expect(search).toBeFocused();
  await page.evaluate(() => window.inboxControls.removeItem!('failed'));
  await expect(rows(page)).toHaveCount(2);
  await page.waitForTimeout(200);
  await expect(search).toBeFocused();
});
