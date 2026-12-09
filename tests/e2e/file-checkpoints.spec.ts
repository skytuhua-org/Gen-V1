import {expect,test,type Page} from '@playwright/test';

const flushFrames=(page:Page)=>page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));

test.beforeEach(async({page})=>{await page.addInitScript(()=>{const calls:unknown[]=[];Object.defineProperty(window,'checkpointCalls',{value:calls});window.addEventListener('checkpoint-call',event=>calls.push((event as CustomEvent).detail));});await page.route('**/api/**',route=>route.abort('blockedbyclient'));});
for(const width of [1440,1024,768])test(`History and existing diff review fit ${width}`,async({page},testInfo)=>{
 await page.setViewportSize({width,height:1000});await page.goto('/file-checkpoints');
 await expect(page.getByRole('heading',{name:'File checkpoints',exact:true})).toBeVisible();
 await expect(page.locator('time').first()).toHaveAttribute('datetime','2026-11-10T18:42:00Z');
 await expect(page.getByRole('tabpanel')).toContainText('2 captured files');
 await page.screenshot({path:testInfo.outputPath(`5-after-${width}.png`),fullPage:true});
 await page.getByRole('button',{name:'Review Before updating workspace layout',exact:true}).click();
 await expect(page.getByRole('button',{name:'Back to History'})).toBeFocused();
 await expect(page.locator('.unified-diff').first()).toContainText('const panelWidth = 360;');
 await expect(page.locator('.unified-diff').first()).toContainText('const panelWidth = 420;');
 await expect(page.locator('.file-checkpoints-callout')).toContainText('Restoring files isn’t set up');
 await page.screenshot({path:testInfo.outputPath(`5-review-${width}.png`),fullPage:true});
 await page.getByRole('button',{name:'Back to History'}).press('Enter');
 await expect(page.getByRole('button',{name:'Review Before updating workspace layout',exact:true})).toBeFocused();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
test('Current and Recorded remain separate, keyboard reachable sources',async({page})=>{
 await page.goto('/file-checkpoints');const history=page.getByRole('tab',{name:'History',exact:true});await history.focus();
 await history.press('Home');await expect(page.getByRole('tab',{name:'Current',exact:true})).toBeFocused();
 await expect(page.getByText('Live working-copy changes',{exact:true})).toBeVisible();
 await page.keyboard.press('ArrowRight');await expect(page.getByText('Synthetic recorded executor comparison',{exact:true})).toBeVisible();
 await page.getByRole('tab',{name:'Recorded',exact:true}).dispatchEvent('keydown',{key:'ArrowRight',isComposing:true});
 await expect(page.getByRole('tab',{name:'Recorded',exact:true})).toHaveAttribute('aria-selected','true');
 const last=page.getByRole('tab',{name:'Git history',exact:true});
 await page.keyboard.press('End');await expect(last).toBeFocused();
 expect(await last.evaluate(el=>getComputedStyle(el).outlineStyle)).not.toBe('none');
});
test('Recorded empty state explains what appears there (#2767)',async({page})=>{
 await page.goto('/file-checkpoints?state=empty-recorded');await page.getByRole('tab',{name:'Recorded',exact:true}).click();
 const empty=page.locator('.panel-empty').filter({hasText:'No recorded diffs'});await expect(empty.getByText('No recorded diffs',{exact:true})).toBeVisible();await expect(empty).toContainText('Diffs the agent records while working in this conversation appear here.');
 expect(await empty.getByText('Diffs the agent records while working in this conversation appear here.',{exact:true}).evaluate(node=>getComputedStyle(node).color)).not.toBe('rgb(0, 0, 0)');
});
test('Git history unavailable states are informational while real failures keep Retry (#2773)',async({page})=>{
 let failure={code:'PROJECT_NOT_CONNECTED',message:'Connect this project to a local folder.'};
 await page.route('**/api/bootstrap',route=>route.fulfill({json:{csrfToken:'fixture'}}));
 await page.route('**/api/projects/project-one/git/history**',route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/commit'))return route.fulfill({status:400,json:{error:failure}});
  if(failure.code==='LIST_OK')return route.fulfill({json:{snapshotId:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',branch:'main',headOid:'a'.repeat(40),upstreamRef:null,commits:[{oid:'a'.repeat(40),subject:'Fixture commit',author:'Fixture author',authoredAt:'2026-11-10T18:42:00Z',filesChanged:1,pushState:'unknown'}],nextCursor:null}});
  return route.fulfill({status:400,json:{error:failure}});
 });
 await page.goto('/file-checkpoints');await page.getByRole('tab',{name:'Git history',exact:true}).click();
 const unavailable=page.locator('.file-checkpoints-history-empty').filter({hasText:'Git history unavailable'});
 await expect(unavailable).toBeVisible();
 await expect(unavailable).toContainText('Git history needs a connected project folder. Connect a folder, then refresh.');
 await expect(page.locator('.ui-error')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Retry',exact:true})).toHaveCount(0);
 await expect(page.locator('.file-checkpoints-heading').getByRole('button',{name:'Refresh history',exact:true})).toHaveCount(0);
 failure={code:'HTTP_ERROR',message:'The history service is unavailable.'};
 await page.reload();await page.getByRole('tab',{name:'Git history',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('The history service is unavailable.');
 await expect(page.getByRole('button',{name:'Retry',exact:true})).toBeVisible();
 await expect(page.locator('.file-checkpoints-heading').getByRole('button',{name:'Refresh history',exact:true})).toBeVisible();
 failure={code:'LIST_OK',message:''};await page.getByRole('button',{name:'Retry',exact:true}).click();
 const commit=page.getByRole('button',{name:/Open commit Fixture commit/});await expect(commit).toBeVisible();
 await expect(page.locator('.file-checkpoints-heading').getByRole('button',{name:'Refresh history',exact:true})).toBeVisible();
 failure={code:'CAPABILITY_DENIED',message:'Reconnect this project to read its Git history.'};
 await commit.click();
 const detailUnavailable=page.locator('.file-checkpoints-history-empty').filter({hasText:'Git history unavailable'});
 await expect(detailUnavailable).toBeVisible();
 await expect(detailUnavailable).toContainText('Git history needs a connected project folder. Connect a folder, then refresh.');
 await expect(page.locator('.ui-error')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Retry',exact:true})).toHaveCount(0);
});
test('Git history stale errors keep the header refresh available (#3158)',async({page})=>{
 await page.route('**/api/bootstrap',route=>route.fulfill({json:{csrfToken:'fixture'}}));
 await page.route('**/api/projects/project-one/git/history**',route=>route.fulfill({status:400,json:{error:{code:'HISTORY_CHANGED',message:'History changed.'}}}));
 await page.goto('/file-checkpoints');await page.getByRole('tab',{name:'Git history',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('History changed. Refresh history to continue.');
 await expect(page.locator('.file-checkpoints-heading').getByRole('button',{name:'Refresh history',exact:true})).toBeVisible();
});
test('empty, failed/retry, denied and unavailable are honest read states',async({page})=>{
 await page.goto('/file-checkpoints?state=empty');await expect(page.getByText('No file checkpoints available.',{exact:true})).toBeVisible();
 await page.goto('/file-checkpoints?state=error');await expect(page.getByRole('alert')).toContainText('could not be read');
 await page.getByRole('button',{name:'Retry',exact:true}).click();await expect(page.getByRole('button',{name:'Review Before updating workspace layout',exact:true})).toBeVisible();
 await page.goto('/file-checkpoints?state=denied');await expect(page.getByRole('alert')).toContainText('denied');
 await page.goto('/file-checkpoints?state=unavailable');await expect(page.getByRole('alert')).toContainText('No checkpoint service is connected');
 await expect(page.getByRole('button',{name:/Restore/})).toHaveCount(0);
});
test('held responses are cancelled on owner changes and cannot paint stale history',async({page})=>{
 await page.goto('/file-checkpoints?state=race');await expect(page.getByRole('status')).toContainText('Loading checkpoints');
 await page.getByRole('button',{name:'Switch owner'}).click();await expect(page.getByText('No file checkpoints available.',{exact:true})).toBeVisible();
 await page.evaluate(()=>window.dispatchEvent(new Event('checkpoint-release')));
 await expect(page.getByRole('button',{name:/Review Before/})).toHaveCount(0);
});
test('review holds, rejects foreign/expired revisions, and never invokes writes',async({page})=>{
 const requests:string[]=[];page.on('request',request=>{if(request.method()!=='GET')requests.push(request.url());});
 for(const [state,message] of [['foreign','revision changed'],['expired','review expired'],['conflict','working copy changed']]){
  await page.goto('/file-checkpoints?state='+state);await page.getByRole('button',{name:'Review Before updating workspace layout',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText(message);await expect(page.getByRole('button',{name:'Restore selected files'})).toHaveCount(0);
 }
 await page.goto('/file-checkpoints?state=review-loading');await page.getByRole('button',{name:'Review Before updating workspace layout',exact:true}).click();
 await expect(page.getByRole('status')).toContainText('Loading checkpoint review');await page.getByRole('button',{name:'Back to History'}).click();
 await page.evaluate(()=>window.dispatchEvent(new Event('checkpoint-release')));await expect(page.getByRole('region',{name:'Checkpoint review'})).toHaveCount(0);
 expect(requests).toEqual([]);
});
test('binary, missing and renamed files retain provenance',async({page})=>{
 for(const state of ['binary','missing','rename']){
  const note={binary:'Binary file, no preview',missing:'Not in your files now',rename:'No preview available'}[state]!;
  await page.goto('/file-checkpoints?state='+state);await page.getByRole('button',{name:'Review Before updating workspace layout',exact:true}).click();
  await expect(page.getByRole('region',{name:'Checkpoint review'})).toContainText(note);
  await expect(page.getByRole('region',{name:'Checkpoint review'})).not.toContainText('No recorded diffs');
  await expect(page.locator('.file-checkpoints-callout')).toContainText('Restoring files isn’t set up');
 }
});
test('stress names, light theme and 150% zoom preserve actions and immediate motion',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});await page.setViewportSize({width:1024,height:1000});await page.goto('/file-checkpoints?state=stress');
 await page.evaluate(()=>{document.documentElement.dataset.theme='light';document.documentElement.dataset.motion='off';document.documentElement.style.zoom='1.5';});
 const button=page.getByRole('button',{name:/Review Before updating/});await expect(button).toBeVisible();await button.focus();await page.keyboard.press('Enter');
 await expect(page.getByRole('button',{name:'Back to History'})).toBeFocused();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.locator('.file-checkpoints h3').first().evaluate(el=>{const color=getComputedStyle(el).color;el.animate([{color},{color}],{duration:0.01,iterations:Infinity});});
 const motion=await page.locator('.file-checkpoints').evaluate(el=>{
  const metadata=new Set(['offset','computedOffset','easing','composite']);
  const effects=el.getAnimations({subtree:true}).map(animation=>({duration:Number(animation.effect!.getComputedTiming().duration),properties:animation.effect instanceof KeyframeEffect?animation.effect.getKeyframes().flatMap(frame=>Object.keys(frame).filter(key=>!metadata.has(key))):[]}));
  const durations=[el,...el.querySelectorAll('*')].flatMap(element=>{const style=getComputedStyle(element);return [style.transitionDuration,style.animationDuration].flatMap(value=>value.split(',').map(time=>parseFloat(time)*(time.trim().endsWith('ms')?1:1000)));});
  return {reduced:matchMedia('(prefers-reduced-motion: reduce)').matches,durations,effects};
 });
 expect(motion.reduced).toBe(true);expect(Math.max(...motion.durations)).toBeLessThanOrEqual(0.01);
 for(const effect of motion.effects){expect(effect.duration).toBeLessThanOrEqual(0.01);expect(effect.properties.every(property=>['color','backgroundColor','scrollbarColor','opacity'].includes(property))).toBe(true);}
});

test('frozen detail supplies all 100 paths before review, without summary paths',async({page})=>{
 await page.goto('/file-checkpoints?state=full-100');
 await page.getByRole('button',{name:'Review Before updating workspace layout',exact:true}).click({timeout:2000});
 await expect(page.getByRole('region',{name:'Checkpoint review'}).locator('.workspace-diff')).toHaveCount(100);
 const calls=await page.evaluate(()=>(window as unknown as {checkpointCalls:{kind:string;paths?:string[]}[]}).checkpointCalls);
 expect(calls.map(call=>call.kind)).toEqual(['list','detail','review']);
 expect(calls[2].paths).toHaveLength(100);expect(calls[2].paths?.at(-1)).toBe('src/file-99.ts');
 await expect(page.locator('.file-checkpoints-callout')).toContainText('Restoring files isn’t set up');
});
test('leading-space paths reach the review adapter unchanged',async({page})=>{
 await page.goto('/file-checkpoints?state=leading-space');await page.getByRole('button',{name:'Review Before updating workspace layout',exact:true}).click();
 await expect(page.getByRole('region',{name:'Checkpoint review'}).locator('.workspace-diff')).toHaveCount(2);
 expect(await page.getByRole('region',{name:'Checkpoint review'}).locator('.workspace-diff summary').first().textContent()).toBe(' src/a');
 expect(await page.getByRole('region',{name:'Checkpoint review'}).locator('.workspace-diff summary').first().evaluate(el=>getComputedStyle(el).whiteSpace)).toBe('break-spaces');
 const calls=await page.evaluate(()=>(window as unknown as {checkpointCalls:{kind:string;paths?:string[]}[]}).checkpointCalls);
 expect(calls.find(call=>call.kind==='review')?.paths).toEqual([' src/a','src/a']);
});
test('incomplete detail or review is explicit and cannot masquerade as a full comparison',async({page})=>{
 for(const state of ['partial-detail','partial-review','empty-review']){
  await page.goto('/file-checkpoints?state='+state);await page.getByRole('button',{name:'Review Before updating workspace layout',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('incomplete');await expect(page.getByRole('region',{name:'Checkpoint review'}).locator('.workspace-diff')).toHaveCount(0);
  if(state==='partial-detail')expect(await page.evaluate(()=>(window as unknown as {checkpointCalls:{kind:string}[]}).checkpointCalls.some(call=>call.kind==='review'))).toBe(false);
 }
});
test('root binding and unified diff truncation stay visible without inventing a file pair',async({page},testInfo)=>{
 for(const state of ['root','truncated']){
  await page.goto('/file-checkpoints?state='+state);await page.getByRole('button',{name:'Review Before updating workspace layout',exact:true}).click();
  await expect(page.locator('.unified-diff').first()).toContainText('@@ -1 +1 @@');await expect(page.getByRole('region',{name:'Checkpoint review'}).locator('.workspace-diff-pair')).toHaveCount(0);
  if(state==='truncated')await expect(page.getByText('Diff truncated. Only part of this comparison is shown.').first()).toBeVisible();
  if(state==='truncated')await page.screenshot({path:testInfo.outputPath('5-review-truncated-1440.png'),fullPage:true});
  await expect(page.getByRole('region',{name:'Checkpoint review'}).locator('.file-checkpoints-meta')).toHaveAttribute('title',/layout-edit/);
 }
});
test('leaving during detail loading cancels the review request',async({page})=>{
 await page.goto('/file-checkpoints?state=detail-loading');await page.getByRole('button',{name:'Review Before updating workspace layout',exact:true}).click();
 await expect(page.getByRole('status')).toContainText('Loading checkpoint review');await page.getByRole('button',{name:'Back to History'}).click();
 await page.evaluate(()=>window.dispatchEvent(new Event('checkpoint-release')));
 expect(await page.evaluate(()=>(window as unknown as {checkpointCalls:{kind:string}[]}).checkpointCalls.some(call=>call.kind==='review'))).toBe(false);
});

for(const width of [1440,1024,768])test(`QA r2: held list does not move the painted caption at ${width}`,async({page})=>{
 await page.setViewportSize({width,height:1000});await page.goto('/file-checkpoints?state=loading');await expect(page.getByRole('status')).toBeVisible();
 await page.locator('.file-checkpoints-history').evaluate(element=>Promise.all([...element.getAnimations(),...element.parentElement!.getAnimations()].map(animation=>animation.finished)));
 const caption=page.locator('.file-checkpoints-caption'),before=(await caption.boundingBox())!;
 await page.evaluate(()=>{const shifts:number[]=[];Object.defineProperty(window,'checkpointShifts',{value:shifts});new PerformanceObserver(list=>{for(const entry of list.getEntries())if(!(entry as PerformanceEntry&{hadRecentInput:boolean}).hadRecentInput)shifts.push((entry as PerformanceEntry&{value:number}).value);}).observe({type:'layout-shift'});});
 await flushFrames(page);await page.evaluate(()=>window.dispatchEvent(new Event('checkpoint-release')));
 await expect(page.getByRole('button',{name:'Review Before updating workspace layout',exact:true})).toBeVisible();
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 expect((await caption.boundingBox())!.y).toBeCloseTo(before.y,2);
 expect(await page.evaluate(()=>(window as unknown as {checkpointShifts:number[]}).checkpointShifts.reduce((sum,value)=>sum+value,0))).toBe(0);
});
test('QA r2: long checkpoint requests remain bounded and every part keeps its identity',async({page},testInfo)=>{
 await page.goto('/file-checkpoints?state=long-100');await page.getByRole('button',{name:'Review Before updating workspace layout',exact:true}).click();
 await expect(page.getByRole('region',{name:'Checkpoint review'}).locator('.workspace-diff')).toHaveCount(100);
 const calls=await page.evaluate(()=>(window as unknown as {checkpointCalls:{kind:string;owner:{threadId:string};paths?:string[]}[]}).checkpointCalls.filter(call=>call.kind==='review'));
 expect(calls.length).toBeGreaterThan(1);expect(calls.flatMap(call=>call.paths??[])).toHaveLength(100);
 for(const call of calls)expect(new TextEncoder().encode(JSON.stringify({threadId:call.owner.threadId,paths:call.paths})).byteLength).toBeLessThanOrEqual(32*1024);
 const parts=page.getByRole('region',{name:/Review part/});await expect(parts).toHaveCount(calls.length);
 for(let i=0;i<calls.length;i++)await expect(parts.nth(i)).toHaveAttribute('data-review-id',`review-layout-${i+1}`);
 await expect(page.locator('.file-checkpoints-callout')).toContainText('Restoring files isn’t set up');
 await testInfo.attach('bounded-review-requests',{body:JSON.stringify(calls.map(call=>({paths:call.paths,utf8Bytes:new TextEncoder().encode(JSON.stringify({threadId:call.owner.threadId,paths:call.paths})).byteLength})),null,2),contentType:'application/json'});
 await page.screenshot({path:testInfo.outputPath('5-review-batched-1440.png'),fullPage:false});
});
test('later review failures or duplicate identities never present a complete checkpoint',async({page})=>{
 for(const state of ['long-fail','long-partial','long-duplicate']){
  await page.goto('/file-checkpoints?state='+state);await page.getByRole('button',{name:'Review Before updating workspace layout',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Review part 2 of 2 is incomplete.');
  await expect(page.getByRole('region',{name:'Checkpoint review'}).locator('.workspace-diff')).toHaveCount(0);
 }
});

test('QA #130 displays escaped control paths and reviews their exact original bytes',async({page},testInfo)=>{
 await page.goto('/file-checkpoints?state=controls');await page.getByRole('button',{name:'Review Before updating workspace layout',exact:true}).click();
 const summaries=page.getByRole('region',{name:'Checkpoint review'}).locator('.workspace-diff summary');await expect(summaries).toHaveCount(2);
 await expect(summaries.nth(0)).toHaveText('src/notes\\t2026.txt');await expect(summaries.nth(1)).toHaveText('src/notes\\n2026.txt');
 const paths=await page.evaluate(()=>(window as unknown as {checkpointCalls:{kind:string;paths?:string[]}[]}).checkpointCalls.find(call=>call.kind==='review')?.paths);
 expect(paths).toEqual(['src/notes\t2026.txt','src/notes\n2026.txt']);await expect(page.locator('.file-checkpoints-callout')).toContainText('Restoring files isn’t set up');await page.screenshot({path:testInfo.outputPath('control-paths.png'),fullPage:true});
});

test('recorded comparison columns respond to their panel and long code scrolls locally',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 const resize=(width:number)=>page.locator('.wo5-checkpoints-workarea').evaluate((node,value)=>{
  (node as HTMLElement).style.gridTemplateColumns=`minmax(0,1fr) ${value}px`;
 },width);
 for(const [theme,prefs] of [['dark','split'],['light','colors']] as const){
  await page.goto('/file-checkpoints?long-pair&prefs='+prefs);
  await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
  await page.getByRole('tab',{name:'Recorded',exact:true}).click();
  const pair=page.locator('.workspace-diff-pair').first();
  const columns=()=>pair.evaluate(node=>getComputedStyle(node).gridTemplateColumns.split(' ').length);
  await resize(340);
  await expect.poll(columns).toBe(1);
  const before=pair.locator('pre').first(),after=pair.locator('pre').last();
  await expect(before).toHaveAttribute('tabindex','0');
  await before.focus();await page.keyboard.press('Tab');await expect(after).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect.poll(()=>after.evaluate(node=>node.scrollLeft)).toBeGreaterThan(0);
  expect(await pair.evaluate(node=>node.scrollWidth===node.clientWidth)).toBe(true);
  const tints=await pair.locator('section').evaluateAll(nodes=>nodes.map(node=>getComputedStyle(node).backgroundColor));
  expect(new Set(tints).size).toBe(2);
  await resize(720);
  await expect.poll(columns).toBe(2);
  expect(await pair.locator('section').evaluateAll(nodes=>nodes.map(node=>getComputedStyle(node).backgroundColor))).toEqual(tints);
 }
});

test('recorded comparison preferences have real renderer effects with explicit scope (T07)',async({page})=>{
 const recorded=async(query:string)=>{
  await page.goto('/file-checkpoints'+query);
  await page.locator('.wo5-checkpoints-workarea').evaluate(node=>{(node as HTMLElement).style.gridTemplateColumns='minmax(0,1fr) 720px';});
  await page.getByRole('tab',{name:'Recorded',exact:true}).click();
 };
 await recorded('?ws=1');
 await expect(page.getByText('Layout, whitespace and color preferences apply to recorded before/after comparisons. Unified source patches are shown verbatim.')).toHaveCount(0);
 const wsPair=page.locator('.workspace-diff').filter({hasText:'whitespace.ts'});
 expect(await wsPair.locator('section').first().locator('pre').evaluate(node=>node.textContent)).toBe('alpha\n \nbeta');
 const unifiedText=await page.locator('.workspace-diff').filter({hasText:'Repository diff'}).locator('.unified-diff').evaluate(node=>node.textContent);
 expect(unifiedText).toContain('@@ -1 +1 @@');
 const defaultTint=await page.locator('.workspace-diff-pair section').first().evaluate(node=>getComputedStyle(node).backgroundColor);
 await recorded('?ws=1&prefs=ws');
 const wsHidden=page.locator('.workspace-diff').filter({hasText:'whitespace.ts'});
 expect(await wsHidden.locator('section').first().locator('pre').evaluate(node=>node.textContent)).toBe('beta');
 expect(await wsHidden.locator('section').nth(1).locator('pre').evaluate(node=>node.textContent)).toBe('beta changed');
 expect(await page.locator('.workspace-diff').filter({hasText:'Repository diff'}).locator('.unified-diff').evaluate(node=>node.textContent)).toBe(unifiedText);
 const splitColumns=await page.locator('.workspace-diff-pair').first().evaluate(node=>getComputedStyle(node).gridTemplateColumns);
 expect(splitColumns.split(' ').length).toBe(2);
 await recorded('?ws=1&prefs=stacked');
 const stackedColumns=await page.locator('.workspace-diff-pair').first().evaluate(node=>getComputedStyle(node).gridTemplateColumns);
 expect(stackedColumns.split(' ').length).toBe(1);
 expect(stackedColumns).not.toBe(splitColumns);
 await recorded('?ws=1&prefs=colors');
 const altTint=await page.locator('.workspace-diff-pair section').first().evaluate(node=>getComputedStyle(node).backgroundColor);
 expect(altTint).not.toBe(defaultTint);
});

test('each Changes source owns a unique panel and only the selected panel is tabbable', async ({page}) => {
 await page.goto('/file-checkpoints');
 const tablist=page.getByRole('tablist',{name:'Changes source'});
 const sources=['Current','Recorded','History','Git history'];
 await expect(tablist.getByRole('tab')).toHaveCount(sources.length);
 await expect(page.getByRole('tabpanel',{includeHidden:true})).toHaveCount(sources.length);
 for (const source of sources) {
  const tab=tablist.getByRole('tab',{name:source,exact:true});
  await tab.click();
  const panel=page.getByRole('tabpanel',{name:source,exact:true});
  await expect(panel).toBeVisible();
  const pairs=await tablist.getByRole('tab').evaluateAll(tabs=>tabs.map(tab=>{
   const target=tab.getAttribute('aria-controls')??'';
   const panel=document.getElementById(target);
   return {target,paired:panel?.getAttribute('aria-labelledby')===tab.id,hidden:panel?.hidden,tabIndex:panel?.tabIndex,selected:tab.getAttribute('aria-selected')==='true'};
  }));
  expect(new Set(pairs.map(pair=>pair.target)).size).toBe(sources.length);
  expect(pairs.every(pair=>pair.paired&&pair.hidden===!pair.selected&&pair.tabIndex===(pair.selected?0:-1))).toBe(true);
  await tab.focus();
  await page.keyboard.press('Tab');
  await expect(panel).toBeFocused();
 }
});

test('unavailable checkpoint History stays keyboard reachable and explains the reason without loading', async ({page}) => {
 await page.goto('/file-checkpoints?support=unavailable');
 const history=page.getByRole('tab',{name:'History',exact:true});
 await expect(history).toHaveAttribute('aria-disabled','true');
 expect(await history.evaluate(node=>node.hasAttribute('disabled'))).toBe(false);
 await expect(history).toHaveAttribute('title','Checkpoint history is unavailable: no checkpoint service is connected');
 const panel=page.getByRole('tabpanel',{name:'History',exact:true});
 await expect(panel).toBeVisible();
 await expect(panel).toContainText('Checkpoint history unavailable');
 await expect(panel).toContainText("No checkpoint service is connected, so earlier versions can't be listed here.");
 const emptyStyles=await panel.locator('.file-checkpoints-history-empty').evaluate(node=>{
  const icon=node.querySelector('svg'),strong=node.querySelector('strong'),copy=node.querySelector('p');
  return {icon:[icon?.getAttribute('width'),icon?.getAttribute('height')],strong:[getComputedStyle(strong!).fontSize,getComputedStyle(strong!).fontWeight],copy:[getComputedStyle(copy!).fontSize,getComputedStyle(copy!).lineHeight],maxWidth:parseFloat(getComputedStyle(copy!).maxWidth),focusable:node.querySelectorAll('a,button,input,select,textarea,[tabindex]').length};
 });
 expect(emptyStyles.icon).toEqual(['20','20']);
 expect(emptyStyles.strong).toEqual(['14px','600']);
 expect(emptyStyles.copy).toEqual(['13px','19.5px']);
 expect(emptyStyles.focusable).toBe(0);
 expect(emptyStyles.maxWidth).toBeGreaterThan(250);
 expect(emptyStyles.maxWidth).toBeLessThan(310);
 expect(await page.evaluate(()=>(window as unknown as {checkpointCalls:unknown[]}).checkpointCalls.length)).toBe(0);
 await history.focus();
 await page.keyboard.press('ArrowRight');
 await expect(page.getByRole('tab',{name:'Git history',exact:true})).toBeFocused();
 await page.keyboard.press('ArrowLeft');
 await expect(history).toBeFocused();
 await page.keyboard.press('ArrowLeft');
 await expect(page.getByRole('tab',{name:'Recorded',exact:true})).toBeFocused();
 await page.keyboard.press('End');
 await expect(page.getByRole('tab',{name:'Git history',exact:true})).toBeFocused();
 await page.keyboard.press('Home');
 await expect(page.getByRole('tab',{name:'Current',exact:true})).toBeFocused();
 await history.click({force:true});
 await expect(panel).toContainText('Checkpoint history unavailable');
 expect(await page.evaluate(()=>(window as unknown as {checkpointCalls:unknown[]}).checkpointCalls.length)).toBe(0);
 await page.setViewportSize({width:320,height:1000});
 await expect(history).toBeVisible();
 const wrap=await page.getByRole('tablist',{name:'Changes source'}).evaluate(node=>{
  const tabs=[...node.querySelectorAll('[role="tab"]')].map(tab=>Math.round(tab.getBoundingClientRect().top));
  return {overflow:node.scrollWidth<=node.clientWidth+1,rows:new Set(tabs).size};
 });
 expect(wrap.rows).toBeGreaterThan(1);
 expect(wrap.overflow).toBe(true);
});
test('intraline marks emphasize changed runs in Recorded and History without changing text (#1582)',async({page},testInfo)=>{
 await page.goto('/file-checkpoints?ws=1&prefs=ws');await flushFrames(page);
 // Recorded tab: paired lines mark only the changed digits.
 await page.getByRole('tab',{name:'Recorded',exact:true}).click();
 const pair=page.locator('.workspace-diff').first();
 await expect(pair.locator('.intraline-mark-removed')).toHaveText('36');
 await expect(pair.locator('.intraline-mark-added')).toHaveText('42');
 // Whitespace-only rows stay hidden; the changed row keeps its marks.
 const ws=page.locator('.workspace-diff').nth(1);
 await expect(ws.locator('section').first().locator('pre')).toHaveText('beta');
 await expect(ws.locator('section').last().locator('pre')).toContainText('beta changed');
 // Marks are plain spans: not focusable, no tooltip.
 expect(await page.locator('.intraline-mark[tabindex],.intraline-mark[title]').count()).toBe(0);
 // History tab: unified rows keep identical textContent with marks inside.
 await page.getByRole('tab',{name:'History',exact:true}).click();
 await page.getByRole('button',{name:'Review Before updating workspace layout',exact:true}).click();
 const diff=page.locator('.file-checkpoints-review .unified-diff').first();
 await expect(diff).toContainText('const panelWidth = 360;');
 await expect(diff.locator('.intraline-mark-removed').first()).toHaveText('36');
 await expect(diff.locator('.intraline-mark-added').first()).toHaveText('42');
 const text=await diff.evaluate(el=>el.textContent);
 expect(text).toContain('-const panelWidth = 360;');expect(text).toContain('+const panelWidth = 420;');
 await page.screenshot({path:testInfo.outputPath('intraline-marks.png'),fullPage:true});
});
test('intraline marks leave a truncated or malformed comparison untouched',async({page})=>{
 await page.goto('/file-checkpoints?state=truncated');await page.getByRole('button',{name:'Review Before updating workspace layout',exact:true}).click();
 await expect(page.locator('.file-checkpoints-review .unified-diff').first()).toContainText('const panelWidth = 360;');
 expect(await page.locator('.file-checkpoints-review .intraline-mark').count()).toBe(0);
});

for (const [state,copy] of [
  ['unbound-recorded','Recorded diffs appear here when a conversation is open.'],
  ['unavailable-recorded','Changes recorded for an unavailable conversation.'],
]) test(`Recorded keeps the ${state} owner empty`,async({page})=>{
  await page.goto('/file-checkpoints?state='+state);
  await page.getByRole('tab',{name:'Recorded',exact:true}).click();
  const panel=page.getByRole('tabpanel',{name:'Recorded',exact:true});
  await expect(panel).toContainText(copy);
  await expect(panel).toContainText('No recorded diffs');
  await expect(panel.locator('details')).toHaveCount(0);
});
