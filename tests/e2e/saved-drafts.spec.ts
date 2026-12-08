import {test,expect,type Page} from '@playwright/test';
import type {SourceDraftState} from '../../apps/web/src/workbench-recovery';
import {shellInit,shellRoute,shellSnapshot} from '../../scripts/capture-ui/shell-api';

const owner={profileId:'fixture-profile',accountId:'fixture-account',threadId:'one',projectId:'capture-project',workingCopyId:'fixture-copy'};
async function setup(page:Page,query=''){
 const snapshot=shellSnapshot(),writes:string[]=[];await page.addInitScript(shellInit);await page.route('**/api/**',async r=>{if(r.request().method()!=='GET')writes.push(new URL(r.request().url()).pathname);return shellRoute(r,snapshot,false);});await page.goto('/fixture'+query);await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled();return writes;
}
const draft=(page:Page)=>page.getByRole('textbox',{name:'Message',exact:true});
async function open(page:Page){
 const direct=page.getByRole('button',{name:'Saved drafts',exact:true});
 if(await direct.count())await direct.click();
 else{
  await page.getByRole('button',{name:'More composer actions',exact:true}).click();
  await page.getByRole('menuitem',{name:'Saved drafts',exact:true}).click();
 }
 await expect(page.getByRole('dialog',{name:'Saved drafts',exact:true})).toBeVisible();
}
async function save(page:Page,text='Compare the changes with the checklist and flag anything missing.',name='Review the release notes'){
 await draft(page).fill(text);await open(page);await page.getByRole('button',{name:'Save current prompt'}).click();await page.getByLabel('Draft name',{exact:true}).fill(name);await page.getByRole('button',{name:'Save draft',exact:true}).click();await expect(page.getByRole('dialog',{name:'Save prompt',exact:true})).toBeHidden();
}
async function seed(page:Page,kind:'rich'|'full'|'corrupt'){
 await page.evaluate(async({owner,kind})=>{const path='/apps/web/src/saved-drafts.ts',journalPath='/apps/web/src/journal.ts',excerptPath='/apps/web/src/terminal-excerpts.ts';const s=await import(path),j=await import(journalPath),e=await import(excerptPath);const ref={version:1,scope:{kind:'personal'},sourceId:'personal:test',skillId:'review',locator:'a'.repeat(64),revision:'b'.repeat(64),digest:'c'.repeat(64),sourceBinding:'d'.repeat(64)};
 const excerpt=e.captureTerminalExcerpt({terminalId:'saved-terminal',projectId:owner.projectId,threadId:owner.threadId,selection:'Saved output'});
 const records=kind==='rich'?[s.createSavedDraft(owner,'With references','Recovered text',{resourceRefs:[{resourceId:'revoked-resource'}],skills:[ref],excerpts:[excerpt]})]:Array.from({length:20},(_,i)=>s.createSavedDraft(owner,`Long named prompt ${i} `+'unbroken-project-name-'.repeat(4),'Compare details. '.repeat(3)));
 await j.journalWrite(s.savedDraftLibraryKey(owner),kind==='corrupt'?{version:999}:{version:1,owner,records});
 if(kind==='rich')await j.journalWrite(e.excerptDraftKey(owner.threadId),[e.captureTerminalExcerpt({terminalId:'current-terminal',projectId:owner.projectId,threadId:owner.threadId,selection:'Current output'})]);
 },{owner,kind});
}
type BusyCapture={kind:'status'|'aria'|'button-text';text?:string;name?:string;value?:string|null};
async function captureBusyMutations(page:Page){
 await page.evaluate(()=>{
  const target=window as typeof window&{__savedDraftBusyCaptures?:BusyCapture[]};target.__savedDraftBusyCaptures=[];
  new MutationObserver(mutations=>{
   for(const mutation of mutations){
    if(mutation.type==='attributes'&&mutation.target instanceof HTMLButtonElement)target.__savedDraftBusyCaptures!.push({kind:'aria',name:mutation.target.textContent??'',value:mutation.target.getAttribute('aria-busy')});
    const element=mutation.target instanceof Element?mutation.target:mutation.target.parentElement,button=element?.closest('button');
    if(mutation.type!=='attributes'&&button)target.__savedDraftBusyCaptures!.push({kind:'button-text',text:button.textContent??''});
   }
   const status=document.querySelector('.saved-drafts-busy');
   if(status?.textContent)target.__savedDraftBusyCaptures!.push({kind:'status',text:status.textContent});
  }).observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['aria-busy']});
 });
}
const busyCaptures=(page:Page)=>page.evaluate(()=>(window as typeof window&{__savedDraftBusyCaptures?:BusyCapture[]}).__savedDraftBusyCaptures??[]);
function expectBusyEvidence(captures:BusyCapture[],copy:string,button:string){
 const statuses=[...new Set(captures.filter(capture=>capture.kind==='status').map(capture=>capture.text))];
 expect(statuses).toContain(copy);expect(statuses).not.toContain('Saving…');
 expect([...new Set(captures.filter(capture=>capture.kind==='aria'&&capture.value==='true').map(capture=>capture.name))]).toEqual([button]);
 expect(captures.filter(capture=>capture.kind==='button-text')).toEqual([]);
}
test('long saved prompt previews are labelled keyboard scroll regions without visual resizing',async({page})=>{
 await setup(page);const longText=Array.from({length:24},(_,i)=>`Line ${i+1} of a long saved prompt`).join('\n');await save(page,longText,'Long keyboard preview');await open(page);await page.emulateMedia({reducedMotion:'reduce'});
 const popoverPreview=page.getByRole('group',{name:'Saved prompt preview · Long keyboard preview',exact:true});await expect(popoverPreview).toBeVisible();await expect(page.getByRole('button',{name:'Save current prompt',exact:true})).toBeFocused();await page.keyboard.press('Tab');await expect(popoverPreview).toBeFocused();
 expect(await popoverPreview.evaluate(el=>{const s=getComputedStyle(el);return {tab:el.tabIndex,clipped:el.clientHeight<el.scrollHeight,maxHeight:s.maxHeight,overflowY:s.overflowY,wrap:s.overflowWrap,fontSize:s.fontSize,lineHeight:s.lineHeight};})).toEqual({tab:0,clipped:true,maxHeight:'72px',overflowY:'auto',wrap:'anywhere',fontSize:'12px',lineHeight:'18px'});
 await page.keyboard.press('ArrowDown');expect(await popoverPreview.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);await page.keyboard.press('End');expect(await popoverPreview.evaluate(el=>el.scrollTop+el.clientHeight)).toBeGreaterThanOrEqual(await popoverPreview.evaluate(el=>el.scrollHeight)-1);await page.keyboard.press('PageUp');expect(await popoverPreview.evaluate(el=>el.scrollTop+el.clientHeight)).toBeLessThan(await popoverPreview.evaluate(el=>el.scrollHeight)-1);await page.keyboard.press('Home');expect(await popoverPreview.evaluate(el=>el.scrollTop)).toBe(0);expect(await popoverPreview.evaluate(el=>el.getAnimations().length)).toBe(0);
 expect(await popoverPreview.evaluate(el=>{const s=getComputedStyle(el);return [s.outlineStyle,s.outlineWidth];})).toEqual(['solid','2px']);
 await page.getByRole('button',{name:'Restore',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Restore saved draft',exact:true}),dialogPreview=dialog.getByRole('group',{name:'Saved prompt text preview',exact:true});await expect(dialogPreview).toBeVisible();await expect(dialog.getByRole('button',{name:'Close dialog',exact:true})).toBeFocused();await page.keyboard.press('Tab');await expect(dialogPreview).toBeFocused();
 expect(await dialogPreview.evaluate(el=>{const s=getComputedStyle(el);return {tab:el.tabIndex,clipped:el.clientHeight<el.scrollHeight,maxHeight:s.maxHeight,overflowY:s.overflowY,wrap:s.overflowWrap};})).toEqual({tab:0,clipped:true,maxHeight:'200px',overflowY:'auto',wrap:'anywhere'});
 await page.keyboard.press('ArrowDown');expect(await dialogPreview.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);await page.keyboard.press('Space');await expect(dialog).toBeVisible();
 await page.setViewportSize({width:360,height:800});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await expect(dialogPreview).toBeInViewport();
});
test('named save, reload, delete/cancel and empty state stay local',async({page})=>{
 const writes=await setup(page);await open(page);await expect(page.getByText('No saved drafts yet.',{exact:false})).toBeVisible();await page.keyboard.press('Escape');await save(page);await page.reload();await expect(draft(page)).toBeEnabled();await open(page);await expect(page.getByText('Review the release notes',{exact:true})).toBeVisible();await page.getByLabel('Delete draft Review the release notes').click();await page.getByRole('button',{name:'Cancel',exact:true}).click();await open(page);await expect(page.getByText('Review the release notes',{exact:true})).toBeVisible();await page.getByLabel('Delete draft Review the release notes').click();await page.getByRole('button',{name:'Delete draft',exact:true}).click();await open(page);await expect(page.getByText('No saved drafts yet.',{exact:false})).toBeVisible();expect(writes).toEqual([]);
});
test('replace keeps recoverable text, insert respects caret and preserves selection, cancel preserves current input',async({page})=>{
 await setup(page);await save(page,'RESTORED','Named prompt');await draft(page).fill('Current draft');await open(page);await page.getByRole('button',{name:'Restore',exact:true}).click();await page.getByRole('button',{name:'Cancel',exact:true}).click();await expect(draft(page)).toHaveValue('Current draft');await open(page);await page.getByRole('button',{name:'Restore',exact:true}).click();await page.getByRole('button',{name:'Replace text'}).click();await expect(draft(page)).toHaveValue('RESTORED');await expect(draft(page)).toBeFocused();await open(page);await expect(page.getByText(/Before replacing ·/)).toBeVisible();await page.keyboard.press('Escape');await draft(page).fill('abcd');await draft(page).evaluate((el:HTMLTextAreaElement)=>el.setSelectionRange(2,3));await open(page);await page.getByRole('button',{name:'Restore',exact:true}).last().click();await page.getByRole('button',{name:'Insert text'}).click();await expect(draft(page)).toHaveValue('abRESTOREDcd');expect(await draft(page).evaluate((el:HTMLTextAreaElement)=>el.selectionStart)).toBe(10);
});
test('stale restore is rejected atomically after a concurrent window edit',async({page,context})=>{
 await setup(page);await save(page,'Saved text','Named prompt');await draft(page).fill('Original current');await open(page);await page.getByRole('button',{name:'Restore',exact:true}).click();const other=await context.newPage();await setup(other);await draft(other).fill('Concurrent edit');await expect(draft(page)).toHaveValue('Concurrent edit');await page.getByRole('button',{name:'Replace text'}).click();await expect(page.getByRole('dialog',{name:'Restore saved draft'}).getByRole('alert')).toContainText('current draft changed');await expect(draft(other)).toHaveValue('Concurrent edit');await page.getByRole('button',{name:'Cancel',exact:true}).click();await open(page);await expect(page.getByText(/Before replacing ·/)).toHaveCount(0);
});
test('rich records list missing/revoked references but restore text only, preserving current excerpts',async({page})=>{
 const writes=await setup(page);await seed(page,'rich');await draft(page).fill('Current text');await open(page);await page.getByRole('button',{name:'Restore text only',exact:true}).click();await expect(page.getByText(/Resource revoked-resource: unvalidated/)).toBeVisible();await expect(page.getByText(/Skill review: unvalidated revision/)).toBeVisible();await expect(page.getByText(/Terminal saved-terminal: saved excerpt not restored/)).toBeVisible();await expect(page.getByRole('button',{name:'Restore with references unavailable'})).toBeDisabled();await page.getByRole('button',{name:'Replace text'}).click();await expect(draft(page)).toHaveValue('Recovered text');await expect(page.getByRole('button',{name:'Terminal selection · current-terminal',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Terminal selection · saved-terminal',exact:true})).toBeHidden();expect(writes).toEqual([]);
});
test('account/profile/thread/project/working-copy libraries remain isolated',async({page})=>{
 await setup(page);await save(page);for(const field of ['account','profile','thread','project','copy']){await page.goto('/fixture?'+field+'=other');await expect(draft(page)).toBeEnabled();await open(page);await expect(page.getByText('No saved drafts yet.',{exact:false})).toBeVisible();}await page.goto('/fixture');await expect(draft(page)).toBeEnabled();await open(page);await expect(page.getByText('Review the release notes',{exact:true})).toBeVisible();
});
test('quota failure and corrupt records keep the active draft and offer retry',async({page})=>{
 await setup(page);await draft(page).fill('Keep through quota');await page.evaluate(()=>{const original=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(value,key){if(String(key).startsWith('saved-drafts:'))throw new DOMException('Quota exhausted','QuotaExceededError');return original.call(this,value,key);};});await open(page);await page.getByRole('button',{name:'Save current prompt'}).click();await page.getByLabel('Draft name').fill('Quota prompt');await captureBusyMutations(page);await page.getByRole('button',{name:'Save draft',exact:true}).click();await expect(page.getByRole('dialog',{name:'Save prompt'}).getByRole('alert')).toContainText('Quota');await expect(page.locator('.saved-drafts-busy')).toHaveCount(0);expectBusyEvidence(await busyCaptures(page),'Saving draft…','Save draft');await page.getByRole('button',{name:'Cancel',exact:true}).click();await expect(draft(page)).toHaveValue('Keep through quota');await page.reload();await expect(draft(page)).toHaveValue('Keep through quota');await seed(page,'corrupt');await open(page);await expect(page.getByRole('dialog',{name:'Saved drafts'}).getByRole('alert')).toContainText('could not load');await page.getByRole('button',{name:'Retry',exact:true}).click();await expect(draft(page)).toHaveValue('Keep through quota');
});
test('keyboard/IME does not save or send a composing name; focus returns to the trigger',async({page})=>{
 const writes=await setup(page);await draft(page).fill('IME draft');await draft(page).dispatchEvent('compositionstart');await expect(page.getByRole('button',{name:'Saved drafts',exact:true})).toBeDisabled();await draft(page).dispatchEvent('compositionend');await page.getByRole('button',{name:'Saved drafts',exact:true}).focus();await page.keyboard.press('Enter');await expect(page.getByRole('button',{name:'Save current prompt'})).toBeFocused();await page.keyboard.press('Enter');await expect(page.getByLabel('Draft name')).toBeFocused();await page.getByLabel('Draft name').fill('Name');await page.getByLabel('Draft name').dispatchEvent('keydown',{key:'Enter',isComposing:true});await expect(page.getByRole('dialog',{name:'Save prompt'})).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'Saved drafts',exact:true})).toBeFocused();expect(writes).toEqual([]);
});
test('blank draft names validate locally with exact focus and error semantics',async({page})=>{
 const writes=await setup(page);await draft(page).fill('Keep this draft');await open(page);await page.getByRole('button',{name:'Save current prompt',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Save prompt',exact:true}),input=page.getByLabel('Draft name',{exact:true}),saveButton=page.getByRole('button',{name:'Save draft',exact:true});
 await input.fill('   ');await expect(saveButton).toBeDisabled();await input.press('Enter');
 const error=dialog.locator('.saved-drafts-field-error');await expect(error).toHaveText('Enter a draft name.');await expect(error).toHaveAttribute('role','alert');
 const errorId=await error.getAttribute('id');expect(errorId).toMatch(/-draft-name-error$/);await expect(input).toHaveAttribute('aria-invalid','true');await expect(input).toHaveAttribute('aria-describedby',errorId!);
 await expect(input).toBeFocused();await expect(input).toHaveValue('   ');await expect(dialog).toBeVisible();await expect(dialog).not.toContainText('too_small');await expect(draft(page)).toHaveValue('Keep this draft');
 expect(await error.evaluate(node=>{const css=getComputedStyle(node);return [css.fontSize,css.lineHeight,css.marginTop,css.fontWeight];})).toEqual(['12px','16px','4px','400']);
 expect(await page.evaluate(async owner=>{const path='/apps/web/src/saved-drafts.ts',saved=await import(path);return (await saved.loadSavedDrafts(owner)).library.records.length;},owner)).toBe(0);
 await input.fill('Keyboard valid');await expect(error).toHaveCount(0);await expect(input).not.toHaveAttribute('aria-invalid');await expect(input).not.toHaveAttribute('aria-describedby');
 await input.press('Enter');await expect(dialog).toBeHidden();await open(page);await expect(page.getByText('Keyboard valid',{exact:true})).toBeVisible();expect(writes).toEqual([]);
});
test('busy save keeps the name input read-only and focusable',async({page})=>{
 await setup(page);await draft(page).fill('Busy draft');await open(page);await page.getByRole('button',{name:'Save current prompt',exact:true}).click();
 const input=page.getByLabel('Draft name',{exact:true});await input.fill('Busy valid');await input.focus();await expect(input).toBeFocused();
 await page.evaluate(()=>{const original=IDBObjectStore.prototype.get;IDBObjectStore.prototype.get=function(key){const request=original.call(this,key);request.addEventListener('success',event=>event.stopImmediatePropagation());return request;};});
 await input.press('Enter');
 await expect(input).toHaveAttribute('readonly','');await expect(input).not.toBeDisabled();await expect(input).toBeFocused();
 await expect(page.getByRole('button',{name:'Cancel',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Save draft',exact:true})).toBeDisabled();
});
for(const scenario of [
 {action:'save',button:'Save draft',copy:'Saving draft…'},
 {action:'insert',button:'Insert text',copy:'Inserting saved text…'},
 {action:'replace',button:'Replace text',copy:'Replacing with saved text…'},
 {action:'delete',button:'Delete draft',copy:'Deleting draft…'},
] as const)test(`${scenario.action} exposes exact action busy copy without changing labels`,async({page})=>{
 await setup(page);
 if(scenario.action!=='save')await save(page,'RESTORED','Named prompt');
 if(scenario.action==='insert'||scenario.action==='replace'){
  await draft(page).fill('abcd');await draft(page).evaluate((el:HTMLTextAreaElement)=>el.setSelectionRange(2,2));await open(page);await page.getByRole('button',{name:'Restore',exact:true}).last().click();
 }else if(scenario.action==='delete'){
  await open(page);await page.getByLabel('Delete draft Named prompt').click();
 }else{
  await draft(page).fill('Keyboard saved text');await open(page);await page.getByRole('button',{name:'Save current prompt',exact:true}).click();await page.getByLabel('Draft name',{exact:true}).fill('Busy keyboard save');
 }
 const dialog=page.getByRole('dialog',{name:scenario.action==='save'?'Save prompt':scenario.action==='delete'?'Delete saved draft':'Restore saved draft',exact:true});
 if(scenario.action==='save')expect(await page.evaluate(()=>{const host=document.querySelector('.saved-drafts-dialog')!,probe=document.createElement('p');probe.className='saved-drafts-busy';probe.textContent='probe';host.appendChild(probe);const css=getComputedStyle(probe),reference=getComputedStyle(host.querySelector('.muted')!),box=probe.getBoundingClientRect(),hostBox=host.getBoundingClientRect(),result={fontSize:css.fontSize,fontWeight:css.fontWeight,lineHeight:css.lineHeight,margin:css.margin,padding:css.padding,minHeight:css.minHeight,textAlign:css.textAlign,widthWithinDialog:box.width<=hostBox.width,colorMatchesMuted:css.color===reference.color,animations:probe.getAnimations().length};probe.remove();return result;})).toEqual({fontSize:'12px',fontWeight:'400',lineHeight:'18px',margin:'8px 0px 0px',padding:'0px',minHeight:'18px',textAlign:'left',widthWithinDialog:true,colorMatchesMuted:true,animations:0});
 await page.emulateMedia({reducedMotion:'reduce'});await captureBusyMutations(page);
 const button=dialog.getByRole('button',{name:scenario.button,exact:true});
 if(scenario.action==='save')await page.getByLabel('Draft name',{exact:true}).press('Enter');else await button.click();
 if(scenario.action==='save')await expect(dialog).toBeHidden();else if(scenario.action==='delete')await expect(dialog).toBeHidden();else await expect(draft(page)).toBeFocused();
 await expect(page.locator('.saved-drafts-busy')).toHaveCount(0);await expect(button).toHaveCount(0);
 expectBusyEvidence(await busyCaptures(page),scenario.copy,scenario.button);
 if(scenario.action==='insert')await expect(draft(page)).toHaveValue('abRESTOREDcd');
 if(scenario.action==='replace')await expect(draft(page)).toHaveValue('RESTORED');
 if(scenario.action==='delete'){await open(page);await expect(page.getByText('No saved drafts yet.',{exact:false})).toBeVisible();}
 if(scenario.action==='save'){await open(page);await expect(page.getByText('Busy keyboard save',{exact:true})).toBeVisible();}
});
test('approved list captures and stress names remain usable at 1440/1024/768 with reduced motion',async({page},info)=>{
 await setup(page);await save(page);await save(page,'Group the notes by theme and cite each source.','Summarize interview notes');await draft(page).fill('');await open(page);
 for(const width of [1440,1024,768]){await page.setViewportSize({width,height:900});await expect(page.getByRole('dialog',{name:'Saved drafts'})).toBeInViewport();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:info.outputPath(`2-after-${width}.png`)});}
 await page.emulateMedia({reducedMotion:'reduce'});await page.keyboard.press('Escape');await seed(page,'full');await open(page);await page.screenshot({path:info.outputPath('stress-list.png')});await page.getByRole('button',{name:'Save current prompt'}).click();await page.getByLabel('Draft name').fill('Overflow');await page.getByRole('button',{name:'Save draft',exact:true}).click();await expect(page.getByRole('dialog',{name:'Save prompt'}).getByRole('alert')).toBeVisible();await page.screenshot({path:info.outputPath('save-error.png')});
});

for(const failure of ['quota','abort','conflict'] as const)test(`empty-composer ${failure} restore failure shows a keyboard-reachable alert and preserves drafts`,async({page},info)=>{
 const writes=await setup(page);await save(page,'Saved prompt','Empty restore');await draft(page).fill('');
 await page.evaluate(async failure=>{const path='/apps/web/src/journal.ts';await (await import(path)).journalFlush();
  if(failure==='conflict'){const original=IDBObjectStore.prototype.get;let injected=false;IDBObjectStore.prototype.get=function(key){if(!injected&&key==='draft:one'&&this.transaction.mode==='readwrite'){injected=true;this.put({value:'Concurrent edit',updatedAt:Date.now()+1,generation:crypto.randomUUID()},key);}return original.call(this,key);};}
  else{const original=IDBObjectStore.prototype.put;let injected=false;IDBObjectStore.prototype.put=function(value,key){if(!injected&&key==='draft:one'){injected=true;throw new DOMException(failure==='quota'?'Restore quota exhausted':'Restore transaction aborted',failure==='quota'?'QuotaExceededError':'AbortError');}return original.call(this,value,key);};}
 },failure);
 await open(page);await page.getByRole('button',{name:'Restore',exact:true}).focus();await page.keyboard.press('Enter');
 const popup=page.getByRole('dialog',{name:'Saved drafts',exact:true});
 await expect(popup.getByRole('alert')).toBeVisible();await expect(popup.getByRole('alert')).toContainText(failure==='conflict'?'current draft changed':failure==='quota'?'Restore quota':'Restore transaction');
 await expect(popup.getByRole('button',{name:'Retry',exact:true})).toBeFocused();await expect(draft(page)).toHaveValue('');
 for(const width of failure==='quota'?[1440,1024,768]:[1440]){await page.setViewportSize({width,height:900});await expect(popup.getByRole('alert')).toBeInViewport();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:info.outputPath(`restore-${failure}-${width}.png`)});}
 if(failure!=='conflict'){await page.keyboard.press('Enter');await expect(popup.getByRole('alert')).toBeHidden();await expect(popup.getByRole('button',{name:'Save current prompt'})).toBeFocused();await page.keyboard.press('Tab');await expect(popup.getByRole('group',{name:'Saved prompt preview · Empty restore',exact:true})).toBeFocused();await page.keyboard.press('Tab');await expect(popup.getByRole('button',{name:'Restore',exact:true})).toBeFocused();await page.keyboard.press('Enter');await expect(draft(page)).toHaveValue('Saved prompt');await expect(draft(page)).toBeFocused();}
 await page.reload();await expect(draft(page)).toHaveValue(failure==='conflict'?'Concurrent edit':'Saved prompt');await open(page);await expect(page.getByText('Empty restore',{exact:true})).toBeVisible();expect(writes).toEqual([]);
});

for(const kind of ['excerpt','skill'] as const)test(`new ${kind}-only saves remain reviewable after the original selection is gone`,async({page})=>{
 const writes=await setup(page);await page.evaluate(async({kind,owner})=>{const jp='/apps/web/src/journal.ts',ep='/apps/web/src/terminal-excerpts.ts',j=await import(jp);
  if(kind==='excerpt'){const e=await import(ep);await j.journalWrite(e.excerptDraftKey(owner.threadId),[e.captureTerminalExcerpt({terminalId:'reference-only',threadId:owner.threadId,projectId:owner.projectId,selection:'Reviewed saved output'})]);}
  else await j.journalWrite('draft-skills:'+owner.threadId,[{id:crypto.randomUUID(),name:'Selected review skill',source:'Personal',ref:{version:1,scope:{kind:'personal'},sourceId:'personal:test',skillId:'saved-skill',locator:'a'.repeat(64),revision:'b'.repeat(64),digest:'c'.repeat(64),sourceBinding:'d'.repeat(64)}}]);
 },{kind,owner});
 await save(page,'','References only');await page.evaluate(async owner=>{const p='/apps/web/src/journal.ts',j=await import(p);await j.journalWrite('draft-excerpts:'+owner.threadId,[]);await j.journalWrite('draft-skills:'+owner.threadId,[]);},owner);
 await page.reload();await expect(draft(page)).toBeEnabled();await open(page);const review=page.getByRole('button',{name:'Review',exact:true});await expect(review).toBeEnabled();await review.focus();await page.keyboard.press('Enter');
 const modal=page.getByRole('dialog',{name:'Review saved references',exact:true});await expect(modal).toBeVisible();await expect(modal.getByText(/No prompt text was saved/)).toBeVisible();
 if(kind==='excerpt')await expect(modal.getByRole('textbox',{name:'Saved excerpt text · reference-only',exact:true})).toHaveValue('Reviewed saved output');else await expect(modal.getByText(/Skill saved-skill: unvalidated revision/)).toBeVisible();
 await expect(modal.getByRole('button',{name:'Restore with references unavailable'})).toBeDisabled();await expect(modal.getByRole('button',{name:'Insert text'})).toBeDisabled();await expect(modal.getByRole('button',{name:'Replace text'})).toBeDisabled();await expect(draft(page)).toHaveValue('');
 await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'Saved drafts',exact:true})).toBeFocused();await expect(page.getByRole('button',{name:'Terminal selection · reference-only',exact:true})).toBeHidden();expect(writes).toEqual([]);
});

test('source-only named metadata remains inspectable after selection removal without changing the current send mode',async({page})=>{
 const writes=await setup(page);
 const ref=await page.evaluate(async owner=>{
  const path='/apps/web/src/workbench-recovery.ts',recovery=await import(path);
  const logicalOwner={threadId:owner.threadId,projectId:owner.projectId,workspaceId:owner.workingCopyId};
  const ref={captureId:'named-source-capture',keepCaptured:true,source:{kind:'MESSAGE' as const,sourceId:'saved-message',sourceRevision:'saved-revision',logicalOwner,contentDigest:'a'.repeat(64),capturedAt:'2026-11-15T10:00:00.000Z',range:{encoding:'UTF16' as const,start:0,end:4,selectedTextDigest:'b'.repeat(64)}}};
  await recovery.updateSourceDraft(logicalOwner,(state:SourceDraftState)=>({...state,sourceRefs:[ref],sendMode:'AFTER_CURRENT'}));return ref;
 },owner);
 await page.getByRole('button',{name:'Saved drafts',exact:true}).click();
 await page.getByRole('button',{name:'Save current prompt',exact:true}).click();
 await page.getByLabel('Draft name',{exact:true}).fill('Saved source identity');
 await page.getByRole('button',{name:'Save draft',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'Save prompt',exact:true})).toBeHidden();
 await page.evaluate(async owner=>{const path='/apps/web/src/workbench-recovery.ts',recovery=await import(path);await recovery.updateSourceDraft({threadId:owner.threadId,projectId:owner.projectId,workspaceId:owner.workingCopyId},(state:SourceDraftState)=>({...state,sourceRefs:[],sendMode:'NOW'}));},owner);
 await page.reload();await expect(draft(page)).toBeEnabled();
 await page.getByRole('button',{name:'Saved drafts',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'Saved drafts',exact:true})).toContainText('1 sources');
 await page.getByRole('button',{name:'Review',exact:true}).click();
 const modal=page.getByRole('dialog',{name:'Review saved references',exact:true});
 await expect(modal).toContainText('Saved send mode: After current run');
 await expect(modal).toContainText('current source selections and send mode');
 await modal.getByText('Source MESSAGE saved-message · capture named-source-capture',{exact:true}).click();
 const metadata=modal.getByRole('textbox',{name:'Saved source metadata · named-source-capture',exact:true});
 await expect(metadata).toHaveAttribute('readonly','');expect(JSON.parse(await metadata.inputValue())).toEqual(ref);
 await expect(modal.getByRole('button',{name:'Insert text',exact:true})).toBeDisabled();
 await expect(modal.getByRole('button',{name:'Replace text',exact:true})).toBeDisabled();
 await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'Saved drafts',exact:true})).toBeFocused();
 expect(await page.evaluate(async owner=>{const path='/apps/web/src/workbench-recovery.ts',recovery=await import(path);const state=await recovery.readSourceDraft({threadId:owner.threadId,projectId:owner.projectId,workspaceId:owner.workingCopyId});return {sourceRefs:state.sourceRefs,sendMode:state.sendMode};},owner)).toEqual({sourceRefs:[],sendMode:'NOW'});
 expect(writes).toEqual([]);
});

test('legacy reference-only records expose IDs and keyboard-copyable excerpt text without restoring authority',async({page},info)=>{
 const writes=await setup(page);await page.evaluate(async owner=>{const sp='/apps/web/src/saved-drafts.ts',jp='/apps/web/src/journal.ts',ep='/apps/web/src/terminal-excerpts.ts',s=await import(sp),j=await import(jp),e=await import(ep);
  const ref={version:1,scope:{kind:'personal'},sourceId:'personal:test',skillId:'legacy-skill',locator:'a'.repeat(64),revision:'b'.repeat(64),digest:'c'.repeat(64),sourceBinding:'d'.repeat(64)};
  const saved=s.createSavedDraft(owner,'Legacy references','',{resourceRefs:[{resourceId:'legacy-resource'}],skills:[ref],excerpts:[e.captureTerminalExcerpt({terminalId:'legacy-terminal',threadId:owner.threadId,projectId:owner.projectId,selection:'Legacy reviewed output <literal> & café'})]});await j.journalWrite(s.savedDraftLibraryKey(owner),{version:1,owner,records:[saved]});
 },owner);
 const library=()=>page.evaluate(async owner=>{const p='/apps/web/src/saved-drafts.ts';return (await (await import(p)).loadSavedDrafts(owner)).library;},owner),before=await library();
 await open(page);const review=page.getByRole('button',{name:'Review',exact:true});await expect(review).toBeEnabled();await review.focus();await page.keyboard.press('Enter');
 const modal=page.getByRole('dialog',{name:'Review saved references',exact:true}),excerpt=modal.getByRole('textbox',{name:'Saved excerpt text · legacy-terminal',exact:true});
 await expect(modal.getByText(/Resource legacy-resource: unvalidated/)).toBeVisible();await expect(modal.getByText(/Skill legacy-skill: unvalidated/)).toBeVisible();await expect(excerpt).toHaveValue('Legacy reviewed output <literal> & café');await expect(excerpt).toHaveAttribute('readonly','');
 await modal.getByRole('button',{name:'Close dialog',exact:true}).focus();await page.keyboard.press('Tab');await expect(excerpt).toBeFocused();await page.keyboard.press('ControlOrMeta+a');expect(await excerpt.evaluate((el:HTMLTextAreaElement)=>el.value.slice(el.selectionStart,el.selectionEnd))).toBe('Legacy reviewed output <literal> & café');
 await expect(modal.getByRole('button',{name:'Restore with references unavailable'})).toBeDisabled();await expect(modal.getByRole('button',{name:'Replace text'})).toBeDisabled();
 for(const width of [1440,1024,768]){await page.setViewportSize({width,height:900});await expect(modal).toBeInViewport();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:info.outputPath(`reference-review-${width}.png`)});}
 await page.keyboard.press('Escape');await expect(draft(page)).toHaveValue('');expect(await library()).toEqual(before);await page.reload();await expect(draft(page)).toBeEnabled();expect(await library()).toEqual(before);expect(writes).toEqual([]);
});

test('approved thread capacity blocks a new draft with an alert and keeps records in every working copy',async({page})=>{
 const writes=await setup(page);await page.evaluate(async owner=>{const sp='/apps/web/src/saved-drafts.ts',jp='/apps/web/src/journal.ts',s=await import(sp),j=await import(jp),other={...owner,workingCopyId:'other-copy'};
  for(const [scope,count] of [[owner,19],[other,1]] as const)await j.journalWrite(s.savedDraftLibraryKey(scope),{version:1,owner:scope,records:Array.from({length:count},(_,i)=>s.createSavedDraft(scope,`Existing ${i}`,'Existing text'))});
 },owner);
 await draft(page).fill('Keep this current text');await open(page);await page.getByRole('button',{name:'Save current prompt'}).click();await page.getByLabel('Draft name',{exact:true}).fill('Over capacity');await page.getByRole('button',{name:'Save draft',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'Save prompt',exact:true}).getByRole('alert')).toContainText('20 per thread');await page.keyboard.press('Escape');await expect(draft(page)).toHaveValue('Keep this current text');
 expect(await page.evaluate(async owner=>{const sp='/apps/web/src/saved-drafts.ts',s=await import(sp);return [(await s.loadSavedDrafts(owner)).library.records.length,(await s.loadSavedDrafts({...owner,workingCopyId:'other-copy'})).library.records.length];},owner)).toEqual([19,1]);expect(writes).toEqual([]);
});

test('idle expiry refreshes an open list and deletes only the expired saved record',async({page})=>{
 await page.clock.install();const writes=await setup(page);await draft(page).fill('Keep the active composer');
 await page.evaluate(async owner=>{const sp='/apps/web/src/saved-drafts.ts',jp='/apps/web/src/journal.ts',lp='/apps/web/src/draft-limits.ts',s=await import(sp),j=await import(jp),limits=await import(lp),expiring=s.createSavedDraft(owner,'Expires soon','Old saved text'),fresh=s.createSavedDraft(owner,'Still recent','Recent saved text');
  expiring.updatedAt=new Date(Date.now()-limits.SAVED_DRAFT_IDLE_MS+60000).toISOString();await j.journalWrite(s.savedDraftLibraryKey(owner),{version:1,owner,records:[expiring,fresh]});
 },owner);
 await open(page);await expect(page.getByText('Expires soon',{exact:true})).toBeVisible();await page.clock.fastForward(120000);await expect(page.getByText('Expires soon',{exact:true})).toBeHidden();await expect(page.getByText('Still recent',{exact:true})).toBeVisible();
 await page.keyboard.press('Escape');await expect(draft(page)).toHaveValue('Keep the active composer');await page.reload();await expect(draft(page)).toHaveValue('Keep the active composer');await open(page);await expect(page.getByText('Expires soon',{exact:true})).toBeHidden();await expect(page.getByText('Still recent',{exact:true})).toBeVisible();expect(writes).toEqual([]);
});


async function seedInactiveExpiry(page:Page,untilExpiry:number){
 return page.evaluate(async({owner,untilExpiry})=>{const sp='/apps/web/src/saved-drafts.ts',lp='/apps/web/src/draft-limits.ts',s=await import(sp),limits=await import(lp);
  const scopes=[{...owner,workingCopyId:'inactive-copy'},{...owner,threadId:'inactive-thread'}],keys=scopes.map(scope=>s.savedDraftLibraryKey(scope));
  const request=indexedDB.open('generative-harness-journal',1),db=await new Promise<IDBDatabase>((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
  await new Promise<void>((resolve,reject)=>{const tx=db.transaction('entries','readwrite');for(const [i,scope] of scopes.entries()){const expired=s.createSavedDraft(scope,'Expires offscreen','Private old text'),recent=s.createSavedDraft(scope,'Keep recent','Recent text');expired.updatedAt=new Date(Date.now()-limits.SAVED_DRAFT_IDLE_MS+untilExpiry).toISOString();tx.objectStore('entries').put({value:{version:1,owner:scope,records:[expired,recent]},updatedAt:Date.now(),generation:crypto.randomUUID()},keys[i]);}tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});db.close();return keys;
 },{owner,untilExpiry});
}
async function durableNames(page:Page,keys:string[]){
 return page.evaluate(async keys=>{const request=indexedDB.open('generative-harness-journal',1),db=await new Promise<IDBDatabase>((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
  try{return await Promise.all(keys.map(key=>new Promise<string[]>((resolve,reject)=>{const get=db.transaction('entries').objectStore('entries').get(key);get.onsuccess=()=>resolve(get.result.value.records.map((r:{name:string})=>r.name));get.onerror=()=>reject(get.error);})));}finally{db.close();}
 },keys);
}
for(const access of ['load','list','switch'] as const)test(`global retention evicts inactive threads and copies on ${access}`,async({page})=>{
 const writes=await setup(page);await draft(page).fill('Keep active text');const keys=await seedInactiveExpiry(page,-1);
 if(access==='load')await page.reload();else if(access==='switch')await page.goto('/fixture?copy=empty-copy');else await open(page);
 await expect(draft(page)).toHaveValue('Keep active text');await expect.poll(()=>durableNames(page,keys)).toEqual([['Keep recent'],['Keep recent']]);expect(writes).toEqual([]);
});
test('empty active library schedules expiry for inactive threads and copies without reading their owner',async({page})=>{
 await page.clock.install();const writes=await setup(page);await draft(page).fill('Keep active text');const keys=await seedInactiveExpiry(page,60000);await page.reload();await expect(draft(page)).toHaveValue('Keep active text');await open(page);await expect(page.getByText('No saved drafts yet.',{exact:false})).toBeVisible();
 expect(await durableNames(page,keys)).toEqual([['Expires offscreen','Keep recent'],['Expires offscreen','Keep recent']]);await page.clock.fastForward(120000);
 await expect.poll(()=>durableNames(page,keys)).toEqual([['Keep recent'],['Keep recent']]);await expect(draft(page)).toHaveValue('Keep active text');expect(writes).toEqual([]);
});


test('another window adding an inactive library reschedules the empty active library deadline',async({page,context})=>{
 await page.clock.install();const writes=await setup(page);await open(page);await expect(page.getByText('No saved drafts yet.',{exact:false})).toBeVisible();
 const other=await context.newPage();await setup(other,'?thread=inactive-thread');
 const key=await other.evaluate(async owner=>{const sp='/apps/web/src/saved-drafts.ts',jp='/apps/web/src/journal.ts',lp='/apps/web/src/draft-limits.ts',s=await import(sp),j=await import(jp),limits=await import(lp),scope={...owner,threadId:'inactive-thread'},expired=s.createSavedDraft(scope,'Expires offscreen','Old text'),recent=s.createSavedDraft(scope,'Keep recent','Recent text');expired.updatedAt=new Date(Date.now()-limits.SAVED_DRAFT_IDLE_MS+60000).toISOString();const key=s.savedDraftLibraryKey(scope);await j.journalWrite(key,{version:1,owner:scope,records:[expired,recent]});return key;},owner);
 await page.clock.fastForward(120000);await expect.poll(()=>durableNames(page,[key])).toEqual([['Keep recent']]);await expect(page.getByText('No saved drafts yet.',{exact:false})).toBeVisible();expect(writes).toEqual([]);
});


async function seedMalformedInactive(page:Page){
 return page.evaluate(async owner=>{const sp='/apps/web/src/saved-drafts.ts',s=await import(sp),scope={...owner,threadId:'damaged-thread',workingCopyId:'damaged-copy'},key=s.savedDraftLibraryKey(scope),row={value:{version:999,owner:scope,records:[],private:'do-not-log-private-text'},updatedAt:Date.now(),generation:crypto.randomUUID()};
  const request=indexedDB.open('generative-harness-journal',1),db=await new Promise<IDBDatabase>((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});await new Promise<void>((resolve,reject)=>{const tx=db.transaction('entries','readwrite');tx.objectStore('entries').put(row,key);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});db.close();return {key,row};
 },owner);
}
async function durableRow(page:Page,key:string){
 return page.evaluate(async key=>{const request=indexedDB.open('generative-harness-journal',1),db=await new Promise<IDBDatabase>((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});try{return await new Promise<unknown>((resolve,reject)=>{const get=db.transaction('entries').objectStore('entries').get(key);get.onsuccess=()=>resolve(get.result);get.onerror=()=>reject(get.error);});}finally{db.close();}},key);
}
for(const access of ['load','save','list','switch'] as const)test(`malformed inactive library does not block valid ${access} or inactive expiry`,async({page})=>{
 const warnings:string[]=[];page.on('console',message=>{if(message.type()==='warning')warnings.push(message.text());});const writes=await setup(page);await draft(page).fill('Keep active text');const keys=await seedInactiveExpiry(page,-1),bad=await seedMalformedInactive(page);
 if(access==='load')await page.reload();else if(access==='switch')await page.goto('/fixture?copy=valid-empty-copy');else{await open(page);await expect(page.getByRole('dialog',{name:'Saved drafts',exact:true}).getByRole('alert')).toBeHidden();if(access==='save'){await page.getByRole('button',{name:'Save current prompt'}).click();await page.getByLabel('Draft name',{exact:true}).fill('Healthy new draft');await page.getByRole('button',{name:'Save draft',exact:true}).click();await expect(page.getByRole('dialog',{name:'Save prompt',exact:true})).toBeHidden();}}
 await expect.poll(()=>durableNames(page,keys)).toEqual([['Keep recent'],['Keep recent']]);await expect(draft(page)).toHaveValue('Keep active text');expect(await durableRow(page,bad.key)).toEqual(bad.row);expect(warnings.join(' ')).not.toContain('do-not-log-private-text');expect(writes).toEqual([]);
});
test('malformed inactive library does not stop the global expiry deadline',async({page})=>{
 await page.clock.install();const writes=await setup(page);await draft(page).fill('Keep active text');const keys=await seedInactiveExpiry(page,60000),bad=await seedMalformedInactive(page);await page.reload();await expect(draft(page)).toHaveValue('Keep active text');await open(page);
 expect(await durableNames(page,keys)).toEqual([['Expires offscreen','Keep recent'],['Expires offscreen','Keep recent']]);await page.clock.fastForward(120000);await expect.poll(()=>durableNames(page,keys)).toEqual([['Keep recent'],['Keep recent']]);expect(await durableRow(page,bad.key)).toEqual(bad.row);await expect(draft(page)).toHaveValue('Keep active text');expect(writes).toEqual([]);
});
