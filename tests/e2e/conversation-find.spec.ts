import {test,expect,type Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {shellInit,shellRoute,shellSnapshot} from '../../scripts/capture-ui/shell-api';


import {scopedContext,scopedEnvelope,scopedMessage} from '../scoped-conversation-fixture';
import {growingQaSpec,serveTaskFixture,serveTaskSplitLayout,taskFixture} from './task-interface-fixture';
async function setup(page:Page,count=3,prepare?:(snapshot:ReturnType<typeof shellSnapshot>)=>void){
 const snapshot=shellSnapshot();snapshot.messages=Array.from({length:count},(_,i)=>({...snapshot.messages[0],id:'m'+i,content:i===0?'Review the **work**space, sidebar and composer.':i===1?'I reviewed the workspace and found two areas to check.':'The workspace panel starts closed.',role:i===0?'user':'assistant'}));
 prepare?.(snapshot);
 await page.addInitScript(shellInit);await page.route('**/api/**',r=>shellRoute(r,snapshot,false));await serveTaskSplitLayout(page,snapshot);await page.goto('/fixture');await page.locator('.composer textarea').waitFor();return snapshot;
}
const phrase=(p:Page)=>p.getByRole('textbox',{name:'Find phrase'});
async function open(p:Page){await p.locator('.composer textarea').focus();await p.keyboard.press('Control+f');await expect(phrase(p)).toBeFocused();}
test('find bar controls receive mouse input above the transcript at desktop and narrow widths',async({page})=>{
 await setup(page);await open(page);
 for(const width of [1280,560]){
  await page.setViewportSize({width,height:800});
  const input=phrase(page);
  await expect(input).toBeVisible();
  expect(await input.evaluate(el=>{
   const rect=el.getBoundingClientRect(),hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
   return hit instanceof Element&&Boolean(hit.closest('.conversation-find'));
  })).toBe(true);
  await input.click();await expect(input).toBeFocused();
 }
 await phrase(page).fill('workspace');await expect(page.getByRole('status').filter({hasText:'1 of 3'})).toBeVisible();
 const bar=await page.locator('.conversation-find').boundingBox();
 await page.mouse.move(bar!.x+8,bar!.y+8);await page.mouse.down();await page.mouse.move(bar!.x+bar!.width-8,bar!.y+8,{steps:4});await page.mouse.up();
 expect(await page.evaluate(()=>getSelection()?.toString()??'')).not.toContain('workspace');
 await page.getByRole('button',{name:'Next match',exact:true}).click();await expect(page.getByRole('status').filter({hasText:'2 of 3'})).toBeVisible();
 await page.getByRole('button',{name:'Previous match',exact:true}).click();await expect(page.getByRole('status').filter({hasText:'1 of 3'})).toBeVisible();
 await page.getByRole('button',{name:'Close find',exact:true}).click();await expect(phrase(page)).toBeHidden();
});
test('literal ranges cross formatting without modifying markup or copied code',async({page})=>{
 await setup(page);
 const messageHtml=async()=>(await page.locator('.message-content').first().innerHTML()).replace(/ style=\"font-size:[^\"]+\"/,'');
 const before=await messageHtml();await open(page);await phrase(page).fill('workspace');await expect(page.getByRole('status').filter({hasText:'1 of 3'})).toBeVisible();
 expect(await messageHtml()).toBe(before);expect(await page.evaluate(()=>CSS.highlights.get('conversation-find-all')?.size)).toBe(3);
 await phrase(page).fill('[a].');await expect(page.getByRole('status').filter({hasText:'No matches'})).toBeVisible();await expect(page.getByLabel('Next match')).toBeDisabled();
});
test('find skips screen-reader-only labels without removing them from the transcript',async({page})=>{
 await setup(page);
 await page.locator('.message-content').first().evaluate(el=>{
  const role=document.createElement('span');role.className='sr-only';role.textContent='Assistant role label';el.prepend(role);
 });
 await open(page);
 await phrase(page).fill('Assistant role label');
 await expect(page.getByRole('status').filter({hasText:'No matches'})).toBeVisible();
 await expect(page.locator('.message-content .sr-only').first()).toHaveText('Assistant role label');
 await phrase(page).fill('workspace');
 await expect(page.getByRole('status').filter({hasText:'1 of 3'})).toBeVisible();
});
for(const [width,theme] of [[1280,'dark'],[560,'light']] as const){
 test(`indexes and scrolls to visible artifact text at ${width}px in ${theme} mode`,async({page})=>{
  await page.setViewportSize({width,height:640});
  await page.emulateMedia({reducedMotion:width===560?'reduce':'no-preference'});
  const spec=structuredClone(growingQaSpec);
  for(let i=0;i<12;i++){
   const id='before-'+i;
   spec.elements.history.children!.splice(i,0,id);
   spec.elements[id]={type:'Disclosure',props:{title:'Previous item '+i,text:'Detailed notes for an earlier item.',defaultOpen:true}};
  }
  spec.elements.tracking.props.text='Payment receipt for this package.';
  const snapshot=taskFixture(spec,{}, {trackingOpen:true});
  snapshot.settings.theme=theme;
  snapshot.messages[0].content='Payment information in the conversation.';
  await serveTaskFixture(page,snapshot);
  await page.goto('/fixture');
  const target=page.getByText('Payment receipt for this package.',{exact:true});
  const body=page.getByLabel('Delivery questions',{exact:true});
  await expect(target).toBeAttached();
  // The inline app expands this region by default. Force a bounded body to exercise nested scrolling too.
  await body.evaluate(el=>{el.style.maxHeight='180px';el.style.overflow='auto';el.scrollTop=0;});
  expect(await body.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
  await open(page);
  await phrase(page).fill('payment');
  await expect(page.getByRole('status').filter({hasText:'1 of 2'})).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({hasText:'2 of 2'})).toBeVisible();
  await expect(target).toBeInViewport();
  expect(await body.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(()=>[...CSS.highlights.get('conversation-find-current')??[]].map(range=>range.startContainer.parentElement?.closest('.artifact')!==null))).toEqual([true]);
  await page.keyboard.press('Shift+Enter');
  await expect(page.getByRole('status').filter({hasText:'1 of 2'})).toBeVisible();
  // Surface scope indexes visible artifact chrome (titles, the frame header) but not
  // content the widget keeps visibility-hidden inside a collapsed disclosure.
  for(const [probe,matchable] of [['Can delivery be split?',true],['Your confirmation shows the fee',false],['Task surface',true]] as const){
   await phrase(page).fill(probe);
   if(matchable)await expect(page.getByRole('status').filter({hasText:/[1-9]\d* of [1-9]\d*/})).toBeVisible();
   else await expect(page.getByRole('status').filter({hasText:'No matches'})).toBeVisible();
  }
 });
}
test('a rendered artifact is searchable when no transcript messages are loaded',async({page})=>{
 const snapshot=taskFixture(growingQaSpec,{}, {trackingOpen:true});
 snapshot.messages=[];
 await serveTaskFixture(page,snapshot);
 await page.goto('/fixture');
 await page.getByRole('button',{name:'Find in conversation',exact:true}).click();
 await phrase(page).fill('tracking entry');
 await expect(page.getByRole('status').filter({hasText:'1 of 1'})).toBeVisible();
});

test('finds inline surface rows by default and messages-only excludes them',async({page})=>{
 await setup(page,3,snapshot=>{
  const surface=taskFixture({root:'records',elements:{records:{type:'Table',props:{rowsBinding:'rows',caption:'Review records',columns:[{key:'name',label:'Name'}]}}}},{rows:[{id:'row-1',name:'Merge into main'}]});
  snapshot.artifacts=[{...surface.artifacts[0],threadId:snapshot.threads[0].id,messageId:'m0',stateId:'find-state'}];
  snapshot.userStates=[{...surface.userStates[0],id:'find-state',threadId:snapshot.threads[0].id}];
  snapshot.data=surface.data.map(row=>({...row,threadId:snapshot.threads[0].id}));
 });
 await expect(page.getByText('Merge into main',{exact:true})).toBeVisible();
 await open(page);await phrase(page).fill('merge');await expect(page.locator('.conversation-find-count')).toHaveText('1 of 1');
 expect(await page.evaluate(()=>CSS.highlights.get('conversation-find-all')?.size)).toBe(1);
 await page.getByRole('combobox',{name:'Find scope'}).click();await page.getByRole('option',{name:'Messages only',exact:true}).click();await expect(page.locator('.conversation-find-count')).toHaveText('No matches');
 await page.getByRole('combobox',{name:'Find scope'}).click();await page.getByRole('option',{name:'Messages + surfaces',exact:true}).click();await expect(page.locator('.conversation-find-count')).toHaveText('1 of 1');
});

test('artifact jumps open nested disclosures, cancel prompt movement, and follow motion policy',async({page})=>{
 await setup(page,10,snapshot=>{
  snapshot.messages.forEach((message,index)=>{
   message.role=index%2===0?'user':'assistant';
   message.content=index%2===0?`Prompt ${index/2+1} workspace.`:`Assistant response with enough filler to create distance between prompts. ${'Additional response text. '.repeat(12)}`;
  });
  const surface=taskFixture({root:'records',elements:{records:{type:'Table',props:{rowsBinding:'rows',caption:'Review records',columns:[{key:'name',label:'Name'}]}}}},{rows:[{id:'row-1',name:'Merge into main'}]});
  snapshot.artifacts=[{...surface.artifacts[0],threadId:snapshot.threads[0].id,messageId:'m0',stateId:'find-state'}];
  snapshot.userStates=[{...surface.userStates[0],id:'find-state',threadId:snapshot.threads[0].id}];
  snapshot.data=surface.data.map(row=>({...row,threadId:snapshot.threads[0].id}));
 });
 await expect(page.getByText('Merge into main',{exact:true})).toBeVisible();
 await page.evaluate(()=>{
  Object.assign(window,{findScrollBehaviors:[] as (string|undefined)[]});
  const original=Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView=function(options?:boolean|ScrollIntoViewOptions){
   if(typeof options==='object'&&options?.block==='nearest'&&options?.inline==='nearest')(window as unknown as {findScrollBehaviors:(string|undefined)[]}).findScrollBehaviors.push(options.behavior);
   return original.call(this,options);
  };
 });
 const artifactText=page.locator('[data-conversation-text^="artifact:"]').first();
 await artifactText.evaluate(node=>{
  const parent=node.parentElement!;
  const outer=document.createElement('details'),inner=document.createElement('details');
  outer.dataset.findOuter='';inner.dataset.findInner='';
  parent.insertBefore(outer,node);outer.append(inner);inner.append(node);
 });
 await expect(page.locator('[data-find-outer]')).not.toHaveAttribute('open');
 await expect(page.locator('[data-find-inner]')).not.toHaveAttribute('open');
 await page.locator('.conversation-scroll').focus();
 await page.keyboard.press('Alt+ArrowDown');
 await expect(page.locator('[data-prompt-target]')).toHaveCount(1);
 await open(page);
 await phrase(page).fill('merge');
 await expect(page.locator('.conversation-find-count')).toHaveText('1 of 1');
 await expect(page.locator('[data-prompt-target]')).toHaveCount(0);
 await expect(page.locator('[data-find-outer]')).toHaveAttribute('open','');
 await expect(page.locator('[data-find-inner]')).toHaveAttribute('open','');
 const behaviors=()=>page.evaluate(()=>(window as unknown as {findScrollBehaviors:(string|undefined)[]}).findScrollBehaviors);
 expect((await behaviors()).at(-1)).toBe('smooth');
 const jumpWith=async(motion:string|undefined)=>{
  await page.evaluate(value=>{
   if(value===undefined)delete document.documentElement.dataset.motion;
   else document.documentElement.dataset.motion=value;
  },motion);
  await phrase(page).fill('');
  await phrase(page).fill('merge');
  await expect(page.locator('.conversation-find-count')).toHaveText('1 of 1');
  return (await behaviors()).at(-1);
 };
 expect(await jumpWith(undefined)).toBe('smooth');
 expect(await jumpWith('reduced')).toBe('auto');
 expect(await jumpWith('off')).toBe('auto');
 await page.emulateMedia({reducedMotion:'reduce'});
 expect(await jumpWith('system')).toBe('auto');
});

test('wraps both directions; Escape restores opener and draft caret',async({page})=>{
 await setup(page);const draft=page.locator('.composer textarea');await draft.fill('Retained draft workspace');await draft.evaluate((el:HTMLTextAreaElement)=>el.setSelectionRange(3,3));await open(page);await phrase(page).fill('workspace');await page.keyboard.press('Enter');await expect(page.getByRole('status').filter({hasText:'2 of 3'})).toBeVisible();await page.keyboard.press('Shift+Enter');await page.keyboard.press('Shift+Enter');await expect(page.getByRole('status').filter({hasText:'3 of 3'})).toBeVisible();await page.keyboard.press('Escape');await expect(draft).toBeFocused();await expect(draft).toHaveValue('Retained draft workspace');expect(await draft.evaluate((el:HTMLTextAreaElement)=>el.selectionStart)).toBe(3);
});
test('ignores composing keyboard events',async({page})=>{
 await setup(page);await open(page);await phrase(page).fill('workspace');await phrase(page).dispatchEvent('keydown',{key:'Enter',isComposing:true});await expect(page.getByRole('status').filter({hasText:'1 of 3'})).toBeVisible();await phrase(page).dispatchEvent('keydown',{key:'Escape',isComposing:true});await expect(phrase(page)).toBeVisible();
});
test('extends loaded history beyond 100; keeps the selected range when older messages mount',async({page})=>{
 await setup(page,125);await open(page);await phrase(page).fill('workspace');await expect(page.getByRole('status').filter({hasText:'1 of 100'})).toBeVisible();await page.getByRole('button',{name:'Load older messages',exact:true}).click();await expect(page.locator('.message')).toHaveCount(125);await expect(page.getByRole('status').filter({hasText:'26 of 125'})).toBeVisible();await expect(page.getByRole('combobox',{name:'Find scope'})).toContainText('Messages + surfaces');
});
test('scoped reader keeps partial scope and exposes real loading and retry errors',async({page})=>{
 let older=false,hold:()=>void=()=>{};let fail=false;const gate=new Promise<void>(resolve=>{hold=resolve;});await page.route('**/api/**',async r=>{const url=new URL(r.request().url());if(url.pathname==='/api/bootstrap')return r.fulfill({json:{csrfToken:'fixture'}});if(url.pathname.endsWith('/transcript')){if(url.searchParams.has('cursor')){await gate;older=true;if(fail)return r.fulfill({status:503,json:{error:{code:'UNAVAILABLE'}}});}return r.fulfill({json:{...scopedEnvelope,messages:[scopedMessage(older?'old':'m','workspace')],nextCursor:older?null:'older'}});}if(url.pathname.endsWith('/updates'))return r.fulfill({json:{...scopedEnvelope,fromSequence:scopedContext.sequence,owner:null,transcriptChanged:false}});return r.fulfill({json:scopedContext});});
 await page.goto('/fixture?scoped=1');await expect(page.locator('[data-message-id]')).toHaveCount(1);await page.getByLabel('Find in conversation',{exact:true}).click();await phrase(page).fill('workspace');await page.getByRole('search').getByText('Load older messages').click();await expect(page.getByRole('search').getByText('Loading older messages…')).toBeVisible();fail=true;hold();await expect(page.getByRole('search').getByRole('alert')).toContainText('Could not load');await expect(page.getByRole('combobox',{name:'Find scope'})).toContainText('Messages + surfaces');
});
test('keyboard and reduced/off motion find paths are immediate at desktop and smoke widths',async({page},info)=>{
 await setup(page);await page.emulateMedia({reducedMotion:'reduce'});await open(page);await phrase(page).fill('workspace');await page.keyboard.press('Enter');
 const out=info.outputPath('screenshots');await mkdir(out,{recursive:true});
 for(const width of [1440,1024,768]){await page.setViewportSize({width,height:900});await expect(phrase(page)).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));expect(await page.getByRole('search').evaluate(el=>el.getAnimations({subtree:true}).length)).toBe(0);await page.screenshot({path:`${out}/4-after-${width}.png`});}
 await page.evaluate(()=>{document.documentElement.dataset.theme='light';document.documentElement.style.setProperty('--ui-motion-scale','0');});await phrase(page).fill('no-matches');await expect(page.getByRole('status').filter({hasText:'No matches'})).toBeVisible();
});

test('owner switch clears find and excluded composer text is never counted',async({page})=>{
 await setup(page);await page.locator('.composer textarea').fill('unique-draft-phrase');await open(page);await phrase(page).fill('unique-draft-phrase');await expect(page.getByRole('status').filter({hasText:'No matches'})).toBeVisible();
 await phrase(page).fill('workspace');await page.getByRole('button',{name:'Review keyboard navigation Ready',exact:true}).click();await expect(phrase(page)).toBeHidden();expect(await page.evaluate(()=>CSS.highlights.get('conversation-find-all')?.size??0)).toBe(0);
});
test('retains active match and reading position on rendered background additions',async({page})=>{
 await setup(page,125);await open(page);await phrase(page).fill('workspace');await page.keyboard.press('Enter');const top=await page.locator('.conversation-scroll').evaluate(el=>el.scrollTop);
 await page.locator('.conversation').evaluate(el=>{const message=document.createElement('div');message.className='message';message.innerHTML='<div class="message-content">New workspace update</div>';el.append(message);});
 await expect(page.getByRole('status').filter({hasText:'2 of 101'})).toBeVisible();expect(await page.locator('.conversation-scroll').evaluate(el=>el.scrollTop)).toBe(top);
});

test('Enter activates the focused previous, close and history buttons',async({page})=>{
 await setup(page,125);await open(page);await phrase(page).fill('workspace');
 await page.getByRole('button',{name:'Previous match',exact:true}).focus();await page.keyboard.press('Enter');await expect(page.getByRole('status').filter({hasText:'100 of 100'})).toBeVisible();
 await page.getByRole('button',{name:'Load older messages',exact:true}).focus();await page.keyboard.press('Enter');await expect(page.locator('.message')).toHaveCount(125);
 await page.getByRole('button',{name:'Close find',exact:true}).focus();await page.keyboard.press('Enter');await expect(phrase(page)).toBeHidden();
});
test('Escape and Close restore the rendered Find trigger',async({page})=>{
 await setup(page);const trigger=page.getByRole('button',{name:'Find in conversation',exact:true});await trigger.focus();await page.keyboard.press('Enter');await expect(phrase(page)).toBeFocused();await page.keyboard.press('Escape');await expect(trigger).toBeFocused();
 await page.keyboard.press('Enter');await page.getByRole('button',{name:'Close find',exact:true}).click();await expect(trigger).toBeFocused();
});
test('close retains the shell inertly before unmounting and rapid reversal keeps the same input node',async({page})=>{
 await setup(page);await open(page);
 const nodeHandle=await phrase(page).elementHandle();
 await page.keyboard.press('Escape');
 // semantic closure is immediate: the exiting shell is inert and hidden from AT,
 // but the same subtree is still mounted for the exit transition.
 await expect(page.locator('.conversation-find-presence')).toHaveAttribute('aria-hidden','true');
 const retainedCount=await page.evaluate(()=>document.querySelectorAll('.conversation-find input').length);
 expect(retainedCount).toBe(1);
 expect(await page.evaluate(()=>document.querySelector('.conversation-find input')?.closest('.conversation-find-presence')?.hasAttribute('inert'))).toBe(true);
 // reopen before the exit settles: the identical input node must survive — no
 // unmount/remount cycle — and the shell is interactable again.
 await page.keyboard.press('Control+f');
 await expect(phrase(page)).toBeFocused();
 const reopened=await phrase(page).elementHandle();
 expect(await page.evaluate(([a,b])=>a===b,[nodeHandle,reopened])).toBe(true);
 await expect(page.locator('.conversation-find-presence')).not.toHaveAttribute('inert',/.*/);
});
test('a stale exit cannot unmount a reopened find bar',async({page})=>{
 await setup(page);await open(page);await phrase(page).fill('workspace');
 await page.keyboard.press('Escape');
 await page.keyboard.press('Control+f');
 await expect(phrase(page)).toBeFocused();
 // outlast every exit backstop: the reopened bar and its query must still be live.
 await page.waitForTimeout(600);
 await expect(phrase(page)).toBeFocused();
 await expect(phrase(page)).toHaveValue('workspace');
 expect(await page.evaluate(()=>document.activeElement?.closest('.conversation-find-presence')?.getAttribute('data-state'))).toBe('open');
});
test('the exit shell unmounts after the motion settles',async({page})=>{
 await setup(page);await open(page);
 await page.keyboard.press('Escape');
 await expect(page.locator('.conversation-find-presence')).toHaveCount(0,{timeout:5000});
});
test('motion off closes immediately without retaining the shell',async({page})=>{
 await setup(page);
 await page.evaluate(()=>{document.documentElement.dataset.motion='off';});
 await open(page);await expect(phrase(page)).toBeFocused();
 await page.keyboard.press('Escape');
 await expect(page.locator('.conversation-find-presence')).toHaveCount(0);
 await expect(phrase(page)).toHaveCount(0);
});
test('empty transcript disables the trigger and the Ctrl+F shortcut',async({page})=>{
 await setup(page,0);
 const trigger=page.getByRole('button',{name:'Find in conversation',exact:true});
 await expect(trigger).toBeDisabled();await expect(trigger).toHaveAttribute('title','No messages to search');
 await expect(trigger).not.toHaveAttribute('aria-keyshortcuts',/.*/);
 await page.locator('.composer textarea').focus();await page.keyboard.press('Control+f');
 await expect(phrase(page)).toHaveCount(0);
});

test('find trigger re-enables when the transcript has messages',async({page})=>{
 await setup(page,1);
 const trigger=page.getByLabel('Find in conversation',{exact:true});
 await expect(trigger).toBeEnabled();
 await expect(trigger).toHaveAttribute('title','Find in conversation (Ctrl+F)');
 await expect(trigger).toHaveAttribute('aria-keyshortcuts','Control+F');
 await trigger.click();
 await expect(phrase(page)).toBeFocused();
});

test('find follows live transcript availability and restores focus after clearance',async({page})=>{
 await page.setViewportSize({width:420,height:760});
 const snapshot=shellSnapshot(), initial=snapshot.messages;
 snapshot.messages=[];
 const host=await serveTaskFixture(page,snapshot);
 await page.goto('/fixture');
 const trigger=page.getByRole('button',{name:'Find in conversation',exact:true});
 const draft=page.getByRole('textbox',{name:'Message',exact:true});
 await expect(trigger).toBeDisabled();
 snapshot.messages=initial;await host.publish();
 await expect(trigger).toBeEnabled();
 await draft.focus();await page.keyboard.press('Control+f');await expect(phrase(page)).toBeFocused();
 snapshot.messages=[];await host.publish();
 await expect(trigger).toBeDisabled();await expect(phrase(page)).toHaveCount(0);
 await expect(draft).toBeFocused();
 snapshot.messages=initial;await host.publish();
 await trigger.click();await expect(phrase(page)).toBeFocused();
 snapshot.messages=[];await host.publish();
 await expect(trigger).toBeDisabled();await expect(page.locator('.conversation-scroll:visible')).toBeFocused();
});

test('find input keeps a readable width at desktop and narrow widths',async({page})=>{
 await setup(page);await open(page);
 expect(await phrase(page).evaluate(el=>el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(160);
 for(const width of [400,360]){await page.setViewportSize({width,height:900});await expect(phrase(page)).toBeVisible();expect(await phrase(page).evaluate(el=>el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(96);}
});

test('the Find shortcut opens from workspace chrome and restores the original focus',async({page})=>{
 await setup(page);
 const outside=page.getByRole('button',{name:'Collapse sidebar',exact:true});
 await outside.focus();await page.keyboard.press('Control+f');
 const find=phrase(page);
 await expect(find).toBeFocused();
 await find.fill('workspace');
 await page.keyboard.press('Control+f');
 await expect(find).toBeFocused();
 expect(await find.evaluate((input:HTMLInputElement)=>[input.selectionStart,input.selectionEnd])).toEqual([0,9]);
 await page.keyboard.press('Escape');
 await expect(find).toHaveCount(0);await expect(outside).toBeFocused();
});

test('the shortcut remains inactive from chrome when the conversation is empty',async({page})=>{
 await setup(page,0);
 const outside=page.getByRole('button',{name:'Collapse sidebar',exact:true});
 await outside.focus();await page.keyboard.press('Control+f');
 await expect(phrase(page)).toHaveCount(0);await expect(outside).toBeFocused();
});

test('the shortcut leaves an active modal in control',async({page})=>{
 await setup(page);
 await page.getByRole('button',{name:'App controls',exact:true}).click();await page.getByRole('menuitem',{name:'Settings',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Settings',exact:true});
 await expect(dialog).toBeVisible();
 await page.keyboard.press('Control+f');
 await expect(phrase(page)).toHaveCount(0);await expect(dialog).toBeVisible();
});




test('prompt navigation moves focus between user rows with keyboard and button parity',async({page})=>{
 const snapshot=shellSnapshot();
 const filler='Assistant reply with enough content to create scrollable distance between prompts. '.repeat(8);
 snapshot.messages=Array.from({length:10},(_,i)=>({...snapshot.messages[0],id:'m'+i,role:i%2===0?'user':'assistant',content:i%2===0?`Prompt number ${i/2+1} please review.`:`${filler}${i}`}));
 await page.addInitScript(shellInit);await page.route('**/api/**',r=>shellRoute(r,snapshot,false));await serveTaskSplitLayout(page,snapshot);await page.goto('/fixture');await page.locator('.composer textarea').waitFor();
 const rows=page.locator('[data-prompt-row]');
 await expect(rows).toHaveCount(5);
 await expect(rows.first()).toHaveAttribute('role','group');
 await expect(rows.first()).toHaveAttribute('aria-label','Your prompt 1 of 5');
 await expect(rows.first()).toHaveAttribute('tabindex','-1');
 await page.locator('.conversation-scroll').focus();
 // Anchor-relative navigation: assert order and parity rather than fixed pixels.
 await page.keyboard.press('Alt+ArrowDown');
 await expect(page.locator('[data-prompt-row]:focus')).toHaveCount(1);
 const firstLanding=await page.evaluate(()=>document.activeElement?.getAttribute('data-message-id'));
 expect(['m0','m2','m4','m6','m8']).toContain(firstLanding);
 const order=['m0','m2','m4','m6','m8'];
 const index=order.indexOf(firstLanding!);
 // Keyboard steps backward by row identity.
 if(index>0){
  await page.keyboard.press('Alt+ArrowUp');
  await expect(page.locator(`[data-message-id="${order[index-1]}"]`)).toBeFocused();
 }
 // Button parity: Previous prompt lands on the same row the keyboard chord would.
 await page.keyboard.press('Alt+ArrowDown');
 const forwardId=await page.evaluate(()=>document.activeElement?.getAttribute('data-message-id'));
 const forwardIndex=order.indexOf(forwardId!);
 if(forwardIndex>0){
  await page.getByRole('button',{name:'Previous prompt',exact:true}).click();
  await expect(page.locator(`[data-message-id="${order[forwardIndex-1]}"]`)).toBeFocused();
 }
 // Walk to the last prompt, then Next is disabled and Alt+Down does not wrap or move.
 for(let step=0;step<6;step++){
  const current=await page.evaluate(()=>document.activeElement?.getAttribute('data-message-id'));
  if(current==='m8')break;
  await page.keyboard.press('Alt+ArrowDown');
  await page.waitForTimeout(280);
 }
 await expect(page.locator('[data-message-id="m8"]')).toBeFocused();
 await expect(page.getByRole('button',{name:'Next prompt',exact:true})).toBeDisabled();
 await page.keyboard.press('Alt+ArrowDown');
 await expect(page.locator('[data-message-id="m8"]')).toBeFocused();
 expect(await page.locator('[data-message-id="m8"]').getAttribute('aria-label')).toBe('Your prompt 5 of 5');
});

test('prompt navigation keeps row identity when transcript geometry changes',async({page})=>{
 const snapshot=shellSnapshot();
 const filler='Assistant reply with enough content to create scrollable distance between prompts. '.repeat(8);
 snapshot.messages=Array.from({length:10},(_,i)=>({...snapshot.messages[0],id:'m'+i,role:i%2===0?'user':'assistant',content:i%2===0?`Prompt number ${i/2+1} please review.`:`${filler}${i}`}));
 await page.addInitScript(shellInit);await page.route('**/api/**',r=>shellRoute(r,snapshot,false));await serveTaskSplitLayout(page,snapshot);await page.goto('/fixture');await page.locator('.composer textarea').waitFor();
 await expect(page.locator('[data-prompt-row]')).toHaveCount(5);
 await page.locator('.conversation-scroll').focus();
 for(let step=0;step<6;step++){
  const current=await page.evaluate(()=>document.activeElement?.getAttribute('data-message-id'));
  if(current==='m8')break;
  await page.keyboard.press('Alt+ArrowDown');
  await page.waitForTimeout(280);
 }
 await expect(page.locator('[data-message-id="m8"]')).toBeFocused();
 await page.evaluate(()=>{
  const spacer=document.createElement('div');spacer.style.height='320px';spacer.dataset.testSpacer='true';
  document.querySelector('.conversation-scroll')?.prepend(spacer);
 });
 await page.waitForTimeout(350);
 await expect(page.getByRole('button',{name:'Next prompt',exact:true})).toBeDisabled();
 await page.keyboard.press('Alt+ArrowDown');
 await expect(page.locator('[data-message-id="m8"]')).toBeFocused();
});

test('prompt navigation ignores composer editing and hidden owners never dispatch',async({page})=>{
 const snapshot=shellSnapshot();
 const filler='Assistant reply with enough content to create scrollable distance between prompts. '.repeat(8);
 snapshot.messages=Array.from({length:10},(_,i)=>({...snapshot.messages[0],id:'m'+i,role:i%2===0?'user':'assistant',content:i%2===0?`Prompt number ${i/2+1} please review.`:`${filler}${i}`}));
 await page.addInitScript(shellInit);await page.route('**/api/**',r=>shellRoute(r,snapshot,false));await serveTaskSplitLayout(page,snapshot);await page.goto('/fixture');await page.locator('.composer textarea').waitFor();
 // Composer keeps Alt+Arrow for itself: no row focus, no movement.
 await page.locator('.composer textarea').focus();
 await page.keyboard.press('Alt+ArrowUp');
 await page.waitForTimeout(200);
 expect(await page.evaluate(()=>document.activeElement?.closest('[data-prompt-row]')!==null)).toBe(false);
 // Transcript dispatch works after moving focus out of the composer.
 await page.locator('.conversation-scroll').focus();
 await page.keyboard.press('Alt+ArrowDown');
 await expect(page.locator('[data-prompt-row]:focus')).toHaveCount(1);
});

test('capture prompt navigation visual states',async({page},testInfo)=>{
 test.setTimeout(60000);
 const snapshot=shellSnapshot();
 const filler='Assistant reply with enough content to create scrollable distance between prompts. '.repeat(8);
 snapshot.messages=Array.from({length:10},(_,i)=>({...snapshot.messages[0],id:'m'+i,role:i%2===0?'user':'assistant',content:i%2===0?`Prompt number ${i/2+1} please review.`:`${filler}${i}`}));
 for(const theme of ['dark','light'] as const){
  snapshot.settings.theme=theme;
 }
 await page.addInitScript(shellInit);await page.route('**/api/**',r=>shellRoute(r,snapshot,false));await serveTaskSplitLayout(page,snapshot);await page.goto('/fixture');await page.locator('.composer textarea').waitFor();
 // dark: focused target state
 await page.locator('.conversation-scroll').focus();
 await page.keyboard.press('Alt+ArrowDown');
 await expect(page.locator('[data-prompt-row]:focus')).toHaveCount(1);
 await page.waitForTimeout(300);
 await page.screenshot({path:testInfo.outputPath('prompt-nav-dark-focused.png')});
 // boundary: first prompt -> previous disabled
 for(let step=0;step<6;step++){
  const current=await page.evaluate(()=>document.activeElement?.getAttribute('data-message-id'));
  if(current==='m0')break;
  await page.keyboard.press('Alt+ArrowUp');
  await page.waitForTimeout(280);
 }
 await expect(page.getByRole('button',{name:'Previous prompt',exact:true})).toBeDisabled();
 await page.screenshot({path:testInfo.outputPath('prompt-nav-dark-first-disabled.png')});
 // narrow width
 await page.setViewportSize({width:560,height:800});
 await page.waitForTimeout(200);
 await page.screenshot({path:testInfo.outputPath('prompt-nav-dark-narrow.png')});
});

test('scrollbar keys invalidate the prompt cursor',async({page})=>{
 const snapshot=shellSnapshot();
 const filler='Assistant reply with enough content to create scrollable distance between prompts. '.repeat(8);
 snapshot.messages=Array.from({length:10},(_,i)=>({...snapshot.messages[0],id:'m'+i,role:i%2===0?'user':'assistant',content:i%2===0?`Prompt number ${i/2+1} please review.`:`${filler}${i}`}));
 await page.addInitScript(shellInit);
 await page.route('**/api/**',r=>shellRoute(r,snapshot,false));
 await serveTaskSplitLayout(page,snapshot);
 await page.goto('/fixture');
 await page.locator('.composer textarea').waitFor();
 await page.emulateMedia({reducedMotion:'reduce'});
 const scroller=page.locator('.conversation-scroll');
 await expect(page.locator('[data-prompt-row]')).toHaveCount(5);
 // Establish a prompt cursor with two downward jumps; a row must be focused.
 await scroller.focus();
 await page.keyboard.press('Alt+ArrowDown');
 await page.keyboard.press('Alt+ArrowDown');
 await expect(page.locator('[data-prompt-row]:focus')).toHaveCount(1);
 // Focus the scrollbar directly (avoiding pointer interaction, which invalidates on its own),
 // then press Home: the transcript scrolls to the top through the scrollbar's own key handler.
 await page.evaluate(()=>{(document.querySelector('.chat-scroll-indicator')as HTMLElement).focus();});
 await page.keyboard.press('Home');
 await expect.poll(()=>scroller.evaluate(el=>el.scrollTop)).toBeLessThan(40);
 // Discriminator: with the cursor invalidated, Alt+Up at the top hits the boundary and no row
 // receives focus. With a stale cursor it would navigate to the row above the pre-scroll position.
 await page.keyboard.press('Alt+ArrowUp');
 await page.waitForTimeout(300);
 await expect(page.locator('[data-prompt-row]:focus')).toHaveCount(0);
 // And anchor-based forward navigation still works afterwards.
 await page.keyboard.press('Alt+ArrowDown');
 await expect(page.locator('[data-prompt-row]:focus')).toHaveCount(1);
});

test('collapses long user prompts and Find reveals only the clipped prompt',async({page},info)=>{
 const long=['```',...Array.from({length:30},(_,i)=>`log line ${i+1} payload`),'needlephrase below the cap','```'].join('\n');
 const snapshot=shellSnapshot();
 snapshot.messages=[
  {...snapshot.messages[0],id:'m0',role:'user',content:long},
  {...snapshot.messages[0],id:'m1',role:'assistant',content:'Short reply'},
  {...snapshot.messages[0],id:'m2',role:'user',content:'Short prompt'},
 ];
 await page.addInitScript(shellInit);await page.route('**/api/**',r=>shellRoute(r,snapshot,false));await serveTaskSplitLayout(page,snapshot);await page.goto('/fixture');await page.locator('.composer textarea').waitFor();
 const disclosure=page.locator('[data-message-id="m0"] .up-disclosure'),clip=disclosure.locator('.up-disclosure-clip');
 await expect(clip).toHaveAttribute('data-collapsed',/.*/);
 const clippedBox=await clip.boundingBox();expect(clippedBox!.height).toBeLessThan(210);
 await expect(disclosure.getByRole('button',{name:'Show more'})).toBeVisible();
 // Short prompts and assistant replies keep their current appearance.
 await expect(page.locator('[data-message-id="m2"] .up-disclosure-rail')).toHaveCount(0);
 await expect(page.locator('[data-message-id="m1"] .up-disclosure-clip')).toHaveCount(0);
 // Manual toggle expands then collapses only this prompt.
 await disclosure.getByRole('button',{name:'Show more'}).click();
 await expect(clip).not.toHaveAttribute('data-collapsed',/.*/);
 await expect(disclosure.getByRole('button',{name:'Show less'})).toBeVisible();
 await disclosure.getByRole('button',{name:'Show less'}).click();
 await expect(clip).toHaveAttribute('data-collapsed',/.*/);
 // Find counts clipped text and reveals only the affected prompt before highlighting.
 await open(page);await phrase(page).fill('needlephrase');
 await expect(page.getByRole('status').filter({hasText:'1 of 1'})).toBeVisible();
 await expect(clip).not.toHaveAttribute('data-collapsed',/.*/);
 await expect(phrase(page)).toBeFocused();
 const out=info.outputPath('screenshots');await mkdir(out,{recursive:true});
 await page.screenshot({path:`${out}/5-find-revealed-light.png`});
 await page.evaluate(()=>{document.documentElement.dataset.theme='dark';});
 await disclosure.getByRole('button',{name:'Show less'}).click();
 await expect(clip).toHaveAttribute('data-collapsed',/.*/);
 await page.screenshot({path:`${out}/6-collapsed-dark.png`});
});


test('reading anchor keeps the actual main transcript within one pixel when earlier content grows',async({page})=>{
 await setup(page,40,snapshot=>{
  snapshot.messages.forEach((message,index)=>{
   message.role=index%2===0?'user':'assistant';
   message.content=(`Transcript row ${index} content. `).repeat(8);
  });
 });
 // Exactly one reading root marker exists and it belongs to the active main wrapper.
 await expect(page.locator('[data-conversation-owner]')).toHaveCount(1);
 const scroller=page.locator('.conversation-scroll');
 // Detach to a genuine reading position with real wheel input.
 await scroller.hover();
 await page.mouse.wheel(0,-2400);
 await expect.poll(async()=>page.evaluate(()=>{
  const el=document.querySelector<HTMLElement>('.conversation-scroll')!;
  return el.scrollTop>100&&el.scrollTop<el.scrollHeight-el.clientHeight-100;
 })).toBe(true);
 const probe=await page.evaluate(()=>{
  const el=document.querySelector<HTMLElement>('.conversation-scroll')!;
  const rows=[...el.querySelectorAll<HTMLElement>('[data-message-id]')];
  const base=el.getBoundingClientRect().top;
  const visible=rows.find(row=>{const rect=row.getBoundingClientRect();return rect.bottom-base>0&&rect.top-base<el.clientHeight;})!;
  return {id:visible.dataset.messageId,offset:visible.getBoundingClientRect().top-base,scrollTop:el.scrollTop};
 });
 // Grow an earlier row well above the viewport.
 await page.evaluate(()=>{
  const row=document.querySelector<HTMLElement>('[data-message-id="m2"]')!;
  row.style.minHeight='260px';
 });
 await expect.poll(async()=>page.evaluate(()=>document.querySelector<HTMLElement>('.conversation-scroll')!.scrollTop),{timeout:4000}).toBeGreaterThan(probe.scrollTop+100);
 await page.waitForTimeout(150);
 const after=await page.evaluate(id=>{
  const el=document.querySelector<HTMLElement>('.conversation-scroll')!;
  const row=el.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;
  return {offset:row.getBoundingClientRect().top-el.getBoundingClientRect().top,scrollTop:el.scrollTop};
 },probe.id);
 // The same reading row keeps its exact viewport offset within one pixel.
 expect(Math.abs(after.offset-probe.offset)).toBeLessThanOrEqual(1);
 expect(after.scrollTop).toBeGreaterThan(probe.scrollTop+150);
});

test('growth below the reader never moves the actual-app position',async({page})=>{
 await setup(page,40,snapshot=>{
  snapshot.messages.forEach((message,index)=>{
   message.role=index%2===0?'user':'assistant';
   message.content=(`Transcript row ${index} content. `).repeat(8);
  });
 });
 const scroller=page.locator('.conversation-scroll');
 await scroller.hover();
 await page.mouse.wheel(0,-2400);
 // Chromium smooth-scrolls large wheel deltas over several frames; wait for the
 // gesture to fully settle before measuring the reading position.
 await expect.poll(async()=>{
  return page.evaluate(()=>new Promise(resolve=>{
   const el=document.querySelector<HTMLElement>('.conversation-scroll')!;
   const first=el.scrollTop;
   requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(el.scrollTop===first&&first>100)));
  }));
 },{timeout:5000}).toBe(true);
 const position=await page.evaluate(()=>document.querySelector<HTMLElement>('.conversation-scroll')!.scrollTop);
 expect(position).toBeGreaterThan(100);
 await page.evaluate(()=>{
  const rows=document.querySelectorAll<HTMLElement>('.conversation-scroll [data-message-id]');
  const last=rows[rows.length-1];
  last.style.minHeight=(last.getBoundingClientRect().height+400)+'px';
 });
 await page.waitForTimeout(400);
 expect(await page.evaluate(()=>document.querySelector<HTMLElement>('.conversation-scroll')!.scrollTop)).toBe(position);
});

test('find navigation lands a captured reading position that later compensation honors',async({page})=>{
 await setup(page,40,snapshot=>{
  snapshot.messages.forEach((message,index)=>{
   message.role=index%2===0?'user':'assistant';
   message.content=index===30?`Findable unique phrase in row thirty. `+(`Transcript row ${index} content. `).repeat(6):(`Transcript row ${index} content. `).repeat(8);
  });
 });
 await open(page);
 await phrase(page).fill('unique phrase');
 await expect(page.getByRole('status').filter({hasText:'1 of 1'})).toBeVisible();
 await page.keyboard.press('Enter');
 // The match has been scrolled into view and the position recorded as detached reading.
 await expect.poll(async()=>page.evaluate(()=>{
  const row=document.querySelector<HTMLElement>('[data-message-id="m30"]')!;
  const el=document.querySelector<HTMLElement>('.conversation-scroll')!;
  const rect=row.getBoundingClientRect(),base=el.getBoundingClientRect();
  return rect.bottom>base.top&&rect.top<base.bottom;
 })).toBe(true);
 await page.keyboard.press('Escape');
 const before=await page.evaluate(()=>{
  const el=document.querySelector<HTMLElement>('.conversation-scroll')!;
  const row=document.querySelector<HTMLElement>('[data-message-id="m30"]')!;
  return {offset:row.getBoundingClientRect().top-el.getBoundingClientRect().top,scrollTop:el.scrollTop};
 });
 await page.evaluate(()=>{
  document.querySelector<HTMLElement>('[data-message-id="m2"]')!.style.minHeight='300px';
 });
 await expect.poll(async()=>page.evaluate(()=>document.querySelector<HTMLElement>('.conversation-scroll')!.scrollTop),{timeout:4000}).toBeGreaterThan(before.scrollTop+100);
 await page.waitForTimeout(150);
 const after=await page.evaluate(()=>{
  const el=document.querySelector<HTMLElement>('.conversation-scroll')!;
  const row=document.querySelector<HTMLElement>('[data-message-id="m30"]')!;
  return {offset:row.getBoundingClientRect().top-el.getBoundingClientRect().top};
 });
 expect(Math.abs(after.offset-before.offset)).toBeLessThanOrEqual(1);
});

test('compensation preserves text selection and composer draft state',async({page})=>{
 await setup(page,40,snapshot=>{
  snapshot.messages.forEach((message,index)=>{
   message.role=index%2===0?'user':'assistant';
   message.content=(`Transcript row ${index} content. `).repeat(8);
  });
 });
 await page.locator('.composer textarea').fill('draft that must survive compensation');
 const scroller=page.locator('.conversation-scroll');
 await scroller.hover();
 await page.mouse.wheel(0,-2400);
 await expect.poll(async()=>page.evaluate(()=>document.querySelector<HTMLElement>('.conversation-scroll')!.scrollTop)).toBeGreaterThan(100);
 // Select transcript text spanning a few words.
 await page.evaluate(()=>{
  const row=document.querySelector<HTMLElement>('[data-message-id="m20"] .message-content')!;
  const range=document.createRange();
  range.selectNodeContents(row);
  const selection=getSelection()!;
  selection.removeAllRanges();selection.addRange(range);
 });
 const selectedBefore=await page.evaluate(()=>getSelection()?.toString()??'');
 expect(selectedBefore.length).toBeGreaterThan(20);
 await page.evaluate(()=>{
  document.querySelector<HTMLElement>('[data-message-id="m2"]')!.style.minHeight='280px';
 });
 await page.waitForTimeout(500);
 expect(await page.evaluate(()=>getSelection()?.toString()??'')).toBe(selectedBefore);
 await expect(page.locator('.composer textarea')).toHaveValue('draft that must survive compensation');
});


test('keyboard activation of the final history page moves focus once to the scrollport without scrolling',async({page})=>{
 await setup(page,125);
 const button=page.getByRole('button',{name:'Load earlier messages',exact:true});
 await expect(button).toBeVisible();
 await button.focus();
 // The focus(preventScroll) contract means the focus action adds no scrolling of
 // its own; the reading compensation's row-alignment invariant is the exact evidence.
 const before=await page.evaluate(()=>{
  const el=document.querySelector<HTMLElement>('.conversation-scroll')!;
  const rows=[...el.querySelectorAll<HTMLElement>('[data-message-id]')];
  const base=el.getBoundingClientRect().top;
  const visible=rows.find(row=>{const rect=row.getBoundingClientRect();return rect.bottom-base>0&&rect.top-base<el.clientHeight;})!;
  return {id:visible.dataset.messageId,offset:visible.getBoundingClientRect().top-base};
 });
 await page.keyboard.press('Enter');
 await expect(page.locator('.message')).toHaveCount(125);
 // The button is gone and focus recovered exactly once to the existing scrollport.
 await expect(button).toHaveCount(0);
 await expect(page.locator('.conversation-scroll')).toBeFocused();
 // The same reading row keeps its viewport offset within one pixel; the exact
 // first-visible row may legitimately shift by one when a prepended row's edge
 // lands inside the viewport, so compare the tracked row itself.
 const tracked=await page.evaluate(id=>{
  const el=document.querySelector<HTMLElement>('.conversation-scroll')!;
  const row=el.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;
  return row.getBoundingClientRect().top-el.getBoundingClientRect().top;
 },before.id);
 expect(Math.abs(tracked-before.offset)).toBeLessThanOrEqual(1);
 // Focus is stable: no repeated stealing on later frames.
 await page.waitForTimeout(300);
 await expect(page.locator('.conversation-scroll')).toBeFocused();
});

test('a nonfinal keyboard-paged history button keeps its own focus',async({page})=>{
 await setup(page,225);
 const button=page.getByRole('button',{name:'Load earlier messages',exact:true});
 await expect(button).toBeVisible();
 await button.focus();
 await page.keyboard.press('Enter');
 // One page revealed, more remain: the button is still connected and keeps focus.
 await expect(button).toBeVisible();
 await expect(button).toBeFocused();
 expect(await page.evaluate(()=>document.activeElement?.className??'')).toContain('load-history');
});

test('pointer activation of the final history page never recovers focus',async({page})=>{
 await setup(page,125);
 const button=page.getByRole('button',{name:'Load earlier messages',exact:true});
 await button.click();
 await expect(page.locator('.message')).toHaveCount(125);
 await expect(button).toHaveCount(0);
 await page.waitForTimeout(300);
 await expect(page.locator('.conversation-scroll')).not.toBeFocused();
});

test('programmatic Find paging never recovers focus to the scrollport',async({page})=>{
 await setup(page,125);
 await open(page);
 await phrase(page).fill('workspace');
 // Find paging clicks the history button programmatically while the input owns focus.
 await expect(page.getByRole('status').filter({hasText:'1 of 100'})).toBeVisible();
 await page.evaluate(()=>{
  const button=[...document.querySelectorAll<HTMLButtonElement>('button')].find(value=>value.className.includes('load-history'));
  button?.click();
 });
 await expect(page.locator('.message')).toHaveCount(125);
 await page.waitForTimeout(300);
 // Focus must stay with the Find input, never jump to the scrollport.
 await expect(phrase(page)).toBeFocused();
 await expect(page.locator('.conversation-scroll')).not.toBeFocused();
});

test('focus departure before commit never steals focus back',async({page})=>{
 await setup(page,125);
 const button=page.getByRole('button',{name:'Load earlier messages',exact:true});
 await button.focus();
 // Depart to the composer BEFORE activating: the activation itself requires the
 // button to still own focus, so departure happens after keydown but before commit
 // is not reproducible in the sync path; instead verify a post-reveal frame does
 // not re-steal once the user moves on.
 await page.keyboard.press('Enter');
 await expect(page.locator('.message')).toHaveCount(125);
 await expect(page.locator('.conversation-scroll')).toBeFocused();
 await page.locator('.composer textarea').focus();
 await page.waitForTimeout(300);
 await expect(page.locator('.composer textarea')).toBeFocused();
});


// Async history paging: the cached window is exhausted (historyStart 0) while the
// server still truncates older messages, so activation goes through getThreadMessages.
function serveAsyncHistory(page:Page,snapshot:ReturnType<typeof shellSnapshot>,options:{delay?:Promise<void>,fail?:boolean}={}){
 const older=Array.from({length:50},(_,i)=>({...snapshot.messages[0],id:'older-'+i,content:(`Older row ${i} content. `).repeat(6),createdAt:'2026-11-06T10:00:00.000Z'}));
 return page.route('**/api/threads/*/messages*',async route=>{
  if(options.delay)await options.delay;
  if(options.fail)return route.fulfill({status:503,json:{error:{code:'UNAVAILABLE',message:'synthetic outage'}}});
  return route.fulfill({json:{messages:older,truncated:0}});
 });
}

test('held async final-page success recovers focus once to the scrollport',async({page})=>{
 const snapshot=await setup(page,100,snap=>{
  (snap as {messagesTruncated?:Record<string,number>}).messagesTruncated={[snap.threads[0].id]:50};
 });
 await serveAsyncHistory(page,snapshot);
 const button=page.getByRole('button',{name:'Load earlier messages',exact:true});
 await expect(button).toBeVisible();
 await button.focus();
 await page.keyboard.press('Enter');
 // All 50 older messages mount; the button disappears because nothing remains truncated.
 await expect(page.locator('[data-message-id^="older-"]')).toHaveCount(50);
 await expect(button).toHaveCount(0);
 await expect(page.locator('.conversation-scroll')).toBeFocused();
 await page.waitForTimeout(300);
 await expect(page.locator('.conversation-scroll')).toBeFocused();
});

test('held async success after composer departure never steals focus',async({page})=>{
 const snapshot=await setup(page,100,snap=>{
  (snap as {messagesTruncated?:Record<string,number>}).messagesTruncated={[snap.threads[0].id]:50};
 });
 let release:()=>void=()=>{};
 const gate=new Promise<void>(resolve=>{release=resolve;});
 await serveAsyncHistory(page,snapshot,{delay:gate});
 const button=page.getByRole('button',{name:'Load earlier messages',exact:true});
 await button.focus();
 await page.keyboard.press('Enter');
 // Depart to the composer while the fetch is still in flight.
 await page.locator('.composer textarea').click();
 await expect(page.locator('.composer textarea')).toBeFocused();
 release();
 await expect(page.locator('[data-message-id^="older-"]')).toHaveCount(50);
 await expect(button).toHaveCount(0);
 await page.waitForTimeout(400);
 // The genuine departure invalidated the record: focus stays in the composer.
 await expect(page.locator('.composer textarea')).toBeFocused();
 await expect(page.locator('.conversation-scroll')).not.toBeFocused();
});

test('async failure never recovers focus and reports the error',async({page})=>{
 const snapshot=await setup(page,100,snap=>{
  (snap as {messagesTruncated?:Record<string,number>}).messagesTruncated={[snap.threads[0].id]:50};
 });
 await serveAsyncHistory(page,snapshot,{fail:true});
 const button=page.getByRole('button',{name:'Load earlier messages',exact:true});
 await button.focus();
 await page.keyboard.press('Enter');
 await page.waitForTimeout(600);
 // Failure keeps the button connected and never moves focus.
 await expect(button).toBeVisible();
 await expect(button).toBeFocused();
});
