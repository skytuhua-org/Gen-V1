import {test,expect,type Page} from '@playwright/test';
import type {HostCommand,Snapshot} from '../../packages/contracts';
import type {SkillDetail,SkillProposal,SkillSummary} from '../../packages/contracts/skills';
import {serveTaskFixture,taskFixture} from './task-interface-fixture';

const now='2026-11-01T12:00:00.000Z';
const summary=(revision=1):SkillSummary=>({name:'verify-release',description:'Verify a release using its actual receipts.',category:'development',revision,state:'active',enabled:true,protected:false,origin:'agent',managed:true,author:'agent',createdAt:now,updatedAt:now,lastUsedAt:now,useCount:2,patchCount:0});
const detail=(revision=1):SkillDetail=>({skill:summary(revision),content:revision===1?'Read the receipt. Run the focused checks.':'Read the receipt. Run the focused checks before packaging.',files:['references/checks.md'],versions:[{revision:1,at:now,actor:{kind:'agent'},action:'create'},...(revision>1?[{revision,at:now,actor:{kind:'agent' as const},action:'patch'}]:[])],nextVersionOffset:null});
type SkillSnapshot=Snapshot&{skills:SkillSummary[];skillProposals:SkillProposal[]};
async function fixture(page:Page,options:{empty?:boolean;stale?:boolean;proposal?:boolean;sourceHistory?:boolean;commandDelayMs?:number}={}){
 const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Synthetic skill management fixture.'}}}}) as SkillSnapshot;
 snapshot.skills=options.empty?[]:[summary()];snapshot.skillProposals=options.proposal?[{id:'proposal-1',createdAt:now,status:'pending',actor:{kind:'agent',threadId:'task-thread'},targets:['verify-release'],operations:[{action:'patch',name:'verify-release',baseRevision:1,oldText:'focused checks',newText:'focused checks before packaging'}]}]:[];snapshot.learning={supported:true,status:'idle',lastReview:null};
 const host=await serveTaskFixture(page,snapshot);let saved=detail(options.sourceHistory?2:1),stale=options.stale??false,reads=0;
 await page.route('**/api/integrations',route=>route.request().method()==='GET'?route.fulfill({json:{integrations:[]}}):route.fallback());
 if(options.sourceHistory){saved.versions=saved.versions.map(row=>({...row,sourceAvailability:'retained'}));snapshot.skills=[saved.skill];}
 const historyControl:{error?:{code:string;message:string};beforeView?:()=>Promise<void>;beforeRestore?:()=>Promise<void>}={};
 await page.route('**/api/skills/**',async route=>{const url=new URL(route.request().url());reads++;if(decodeURIComponent(url.pathname.split('/').pop()??'')!=='verify-release')return route.fulfill({status:404,json:{error:{code:'NOT_FOUND',message:'Skill not found.'}}});if(url.searchParams.get('path'))return route.fulfill({json:{...saved,content:'Use the receipt hash as the source of truth.'}});if(url.searchParams.get('revision')==='1'){await historyControl.beforeView?.();if(historyControl.error)return route.fulfill({status:400,json:{error:historyControl.error}});return route.fulfill({json:{...detail(),versions:saved.versions}});}return route.fulfill({json:saved});});
 await page.route('**/api/skill-proposals/proposal-1',route=>route.fulfill({json:snapshot.skillProposals[0]}));
 await page.route('**/api/commands',async route=>{
  if(options.commandDelayMs)await new Promise(resolve=>setTimeout(resolve,options.commandDelayMs));
  const command=route.request().postDataJSON() as HostCommand;host.commands.push(command);const p=command.payload;
  if(command.type==='settings.update'){snapshot.settings={...snapshot.settings,preferences:{...snapshot.settings.preferences,...p.preferences as object}};}
  if(command.type==='skill.flags'){saved={...saved,skill:{...saved.skill,...p,revision:saved.skill.revision+1}} as SkillDetail;snapshot.skills=[saved.skill];}
  if(command.type==='skill.manage'){
   const operation=(p.operations as {action:string;baseRevision:number;content?:string;description?:string;revision?:number}[])[0];
   if(operation.action==='rollback'){await historyControl.beforeRestore?.();if(historyControl.error)return route.fulfill({status:400,json:{error:historyControl.error}});}
   if(stale&&operation.action==='patch'){stale=false;saved=detail(2);snapshot.skills=[saved.skill];return route.fulfill({status:409,json:{error:{code:'STALE_SKILL',message:'This skill changed. Your draft is retained.'}}});}
   if(operation.baseRevision!==saved.skill.revision)return route.fulfill({status:409,json:{error:{code:'STALE_SKILL',message:'This skill changed. Review the saved version.'}}});
   saved={...saved,skill:{...saved.skill,revision:saved.skill.revision+1,...(operation.description?{description:operation.description}:{}),...(operation.action==='delete'?{state:'archived' as const}:operation.action==='restore'?{state:'active' as const}:{} )},...(operation.content?{content:operation.content}:{}),...(operation.action==='rollback'?{content:detail().content}:{})};snapshot.skills=[saved.skill];
  }
  if(command.type==='skill.decide'){snapshot.skillProposals=[];if(p.approve){saved=detail(2);snapshot.skills=[saved.skill];}}
  snapshot.seq++;await route.fulfill({json:{commandId:command.id,eventSeq:snapshot.seq,result:{status:'applied',changes:[saved.skill]}}});
 });
 const open=async()=>{await page.goto('/');const controls=page.getByRole('button',{name:'App controls',exact:true});await expect(controls).toBeAttached();const navigation=page.getByRole('button',{name:'Open navigation',exact:true});if(await navigation.isVisible())await navigation.click();await controls.click();await page.getByRole('menuitem',{name:'Settings',exact:true}).click();await expect(page.getByRole('searchbox',{name:'Search all settings',exact:true})).toBeVisible();const section=page.getByRole('combobox',{name:'Settings section',exact:true});if(await section.isVisible()){await section.click();await page.getByRole('option',{name:'Skills & Integrations',exact:true}).click();}else await page.getByRole('tab',{name:'Skills & Integrations',exact:true}).click();};
 return{snapshot,host,open,historyControl,get saved(){return saved;},get reads(){return reads;}};
}

const unavailable={code:'SKILL_SOURCE_UNAVAILABLE',message:'The original source for this revision is no longer available.'};
// Routine skill errors use the accepted polite live-region contract.
const skillStatus=(page:Page,text:string)=>page.getByRole('region',{name:'Skill library',exact:true}).getByRole('status').filter({hasText:text});
function heldResponse(){let release!:()=>void,entered!:()=>void;const gate=new Promise<void>(done=>{release=done;}),started=new Promise<void>(done=>{entered=done;});return{release,started,wait:async()=>{entered();await gate;}};}
async function writeNewerSkillDraft(page:Page){return page.evaluate(async()=>{const path='/src/journal.ts',journal=await import(path);const key='skill-draft:verify-release';await journal.journalWrite(key,{content:'Newer recovered instructions.',description:'Keep this draft.',baseRevision:2});return journal.journalReadRecord(key);});}
async function readSkillDraft(page:Page){return page.evaluate(async()=>{const path='/src/journal.ts';return(await import(path)).journalReadRecord('skill-draft:verify-release');});}
async function inspectHistory(page:Page){await page.getByRole('button',{name:'Inspect verify-release',exact:true}).click();await page.getByText('Revision history',{exact:true}).click();}

test('source history retains metadata and disables unavailable views while current instructions stay editable',async({page})=>{
 const x=await fixture(page,{sourceHistory:true});x.saved.versions[0].sourceAvailability='unavailable';await x.open();await inspectHistory(page);
 const history=page.locator('.skill-history');await expect(history.getByText('Source unavailable',{exact:true})).toBeVisible();await expect(history.getByText('Source retained',{exact:true})).toBeVisible();
 await expect(history).toContainText(now);await expect(history).toContainText('agent');await expect(history).toContainText('create');
 await expect(page.getByRole('button',{name:'View revision 1',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'View revision 2',exact:true})).toBeEnabled();
 const input=page.getByRole('textbox',{name:'Instructions for verify-release',exact:true});await expect(input).toHaveValue(detail(2).content);await input.fill('Current instructions remain editable.');expect(x.host.commands).toHaveLength(0);expect(x.reads).toBe(1);
});
test('a retained source revision can be viewed without replacing current instructions',async({page})=>{
 const x=await fixture(page,{sourceHistory:true});await x.open();await inspectHistory(page);await page.getByRole('button',{name:'View revision 1',exact:true}).click();
 await expect(page.getByLabel('Historical skill version',{exact:true})).toContainText(detail().content);await expect(page.getByRole('textbox',{name:'Instructions for verify-release',exact:true})).toHaveValue(detail(2).content);
 await expect(page.locator('.skill-history').getByText('Source retained',{exact:true})).toHaveCount(2);expect(x.host.commands).toHaveLength(0);expect(x.reads).toBe(2);
});
test('retirement during a history read marks only that row and preserves a newer draft generation',async({page})=>{
 const x=await fixture(page,{sourceHistory:true}),held=heldResponse();x.historyControl.beforeView=held.wait;await x.open();await inspectHistory(page);
 const input=page.getByRole('textbox',{name:'Instructions for verify-release',exact:true});await input.fill('Keep the open editor draft.');await page.getByRole('button',{name:'View revision 1',exact:true}).click();await held.started;
 const newer=await writeNewerSkillDraft(page);x.historyControl.error=unavailable;held.release();
 await expect(skillStatus(page,unavailable.message)).toHaveText(unavailable.message);await expect(page.getByRole('button',{name:'View revision 1',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'View revision 2',exact:true})).toBeEnabled();
 await expect(input).toHaveValue('Keep the open editor draft.');expect(await readSkillDraft(page)).toEqual(newer);expect(x.host.commands).toHaveLength(0);expect(x.reads).toBe(2);
 await x.open();await page.getByRole('button',{name:'Inspect verify-release',exact:true}).click();await expect(input).toHaveValue('Newer recovered instructions.');
});
test('retirement after historical detail rejects restore once and preserves the newer recovery draft',async({page})=>{
 const x=await fixture(page,{sourceHistory:true}),held=heldResponse();await x.open();await inspectHistory(page);await page.getByRole('button',{name:'View revision 1',exact:true}).click();await expect(page.getByLabel('Historical skill version',{exact:true})).toBeVisible();
 x.historyControl.beforeRestore=held.wait;await page.getByRole('button',{name:'Restore this revision',exact:true}).click();await held.started;
 const newer=await writeNewerSkillDraft(page);x.historyControl.error=unavailable;held.release();
 await expect(skillStatus(page,unavailable.message)).toHaveText(unavailable.message);await expect(page.getByRole('button',{name:'Restore this revision',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'View revision 1',exact:true})).toBeDisabled();
 await expect(page.getByLabel('Historical skill version',{exact:true})).toContainText(detail().content);await expect(page.getByRole('textbox',{name:'Instructions for verify-release',exact:true})).toHaveValue(detail(2).content);
 expect(await readSkillDraft(page)).toEqual(newer);expect(x.snapshot.skills[0].revision).toBe(2);expect(x.saved.content).toBe(detail(2).content);expect(x.host.commands.filter(row=>row.type==='skill.manage')).toHaveLength(1);expect(x.reads).toBe(2);
});
test('ordinary history transport failures stay retryable and do not retire source rows',async({page})=>{
 const x=await fixture(page,{sourceHistory:true});x.historyControl.error={code:'HERMES_SOURCE_BUSY',message:'The canonical source is busy.'};await x.open();await inspectHistory(page);await page.getByRole('button',{name:'View revision 1',exact:true}).click();
 await expect(skillStatus(page,'The canonical source is busy.')).toHaveText('The canonical source is busy.');await expect(page.getByRole('button',{name:'View revision 1',exact:true})).toBeEnabled();await expect(page.getByText('Source unavailable',{exact:true})).toHaveCount(0);
 x.historyControl.error=undefined;await page.getByRole('button',{name:'View revision 1',exact:true}).click();await expect(page.getByLabel('Historical skill version',{exact:true})).toContainText(detail().content);expect(x.host.commands).toHaveLength(0);expect(x.reads).toBe(3);
});

test('empty libraries and automatic review controls work with old snapshots',async({page})=>{
 const x=await fixture(page,{empty:true});delete (x.snapshot as Snapshot).skills;delete (x.snapshot as Snapshot).skillProposals;delete (x.snapshot as Snapshot).learning;await x.open();await expect(page.getByRole('heading',{name:'Skills & Integrations',exact:true})).toBeVisible();await expect(page.getByText('No saved skills yet.',{exact:true})).toBeVisible();expect(x.reads).toBe(0);
 await page.getByRole('switch',{name:'Automatic learning reviews',exact:true}).click();await expect.poll(()=>x.snapshot.settings.preferences).toMatchObject({learningEnabled:false});
 await page.getByRole('switch',{name:'Require approval for agent writes',exact:true}).click();await expect.poll(()=>x.snapshot.settings.preferences).toMatchObject({learningApproval:true});
 await page.getByRole('spinbutton',{name:'Review after model iterations',exact:true}).fill('20');await expect.poll(()=>x.snapshot.settings.preferences).toMatchObject({learningInterval:20});
 await page.getByRole('switch',{name:'Idle curation',exact:true}).click();await expect.poll(()=>x.snapshot.settings.preferences).toMatchObject({skillCurator:false});
 await expect(page.getByText('Uses the task’s selected model and subscription quota.',{exact:true})).toBeVisible();
});

test('review interval keeps invalid drafts and saves only settled whole numbers',async({page})=>{
 const x=await fixture(page);await x.open();
 const field=page.getByRole('spinbutton',{name:'Review after model iterations',exact:true});
 const hint=page.getByRole('alert').filter({hasText:'Enter a whole number from 0 to 100.'});
 const saved=await field.inputValue();
 // Measure the height of the field's own row rather than a distant sibling's position:
 // the overlap hint must not change the row's layout, while sibling positions are
 // polluted by unrelated settings surfaces settling asynchronously.
 const row=page.locator('.settings-row',{has:field});
 const before=(await row.boundingBox())!.height;
 await field.fill('');await field.pressSequentially('999');
 await expect(field).toHaveValue('999');
 await expect(field).toHaveAttribute('aria-invalid','true');
 await expect(field).toHaveAccessibleDescription('Enter a whole number from 0 to 100.');
 await expect(hint).toBeVisible();
 expect(Math.abs((await row.boundingBox())!.height-before)).toBeLessThanOrEqual(1);
 await field.press('Tab');await expect(field).toHaveValue('999');await expect(hint).toBeVisible();
 expect(x.host.commands.filter(command=>command.type==='settings.update')).toHaveLength(0);
 await field.focus();await field.press('Escape');
 await expect(field).toBeFocused();await expect(field).toHaveValue(saved);await expect(hint).toHaveCount(0);
 await field.fill('1.5');await expect(field).toHaveValue('1.5');await expect(hint).toBeVisible();
 await field.fill('');await expect(hint).toBeVisible();
 await field.fill('50');await expect(hint).toHaveCount(0);
 await expect.poll(()=>x.snapshot.settings.preferences).toMatchObject({learningInterval:50});
 expect(x.host.commands.filter(command=>command.type==='settings.update')).toHaveLength(1);
});
test('pending legacy migration keeps saved instructions and supporting files readable',async({page})=>{
 const x=await fixture(page);x.snapshot.skills[0].migrationError='This legacy skill needs migration before activation.';await x.open();
 await page.getByRole('button',{name:'Inspect verify-release',exact:true}).click();
 await expect(page.getByText(/Saved instructions, supporting files, history and drafts remain available to read/)).toBeVisible();
 await expect(page.getByRole('textbox',{name:'Instructions for verify-release',exact:true})).toBeDisabled();
 await expect(page.getByRole('button',{name:'Save skill',exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'View references/checks.md',exact:true}).click();
 await expect(page.getByText('Use the receipt hash as the source of truth.',{exact:true})).toBeVisible();
});
test('malformed skill detail responses fail closed instead of populating the editor',async({page})=>{
 const x=await fixture(page);
 await page.route('**/api/skills/verify-release*',route=>route.fulfill({json:{...detail(),content:null}}));
 await x.open();await page.getByRole('button',{name:'Inspect verify-release',exact:true}).click();
 await expect(skillStatus(page,'The host returned an unexpected response.')).toBeVisible();
 await expect(page.getByRole('textbox',{name:'Instructions for verify-release',exact:true})).toHaveCount(0);
});

test('inspect, edit, supporting files, flags and recoverable archive use current revisions',async({page})=>{
 const x=await fixture(page,{commandDelayMs:300});await x.open();expect(x.reads).toBe(0);await page.getByRole('button',{name:'Inspect verify-release',exact:true}).click();await expect(page.getByRole('textbox',{name:'Instructions for verify-release',exact:true})).toHaveValue(detail().content);expect(x.reads).toBe(1);
 await page.getByRole('button',{name:'View references/checks.md',exact:true}).click();await expect(page.getByText('Use the receipt hash as the source of truth.',{exact:true})).toBeVisible();
 await page.getByRole('textbox',{name:'Instructions for verify-release',exact:true}).fill('Read the exact receipt, then run its checks.');const save=page.getByRole('button',{name:'Save skill',exact:true});await save.focus();await save.click();await expect.poll(()=>x.snapshot.skills[0].revision).toBe(2);await expect.poll(()=>page.evaluate(()=>document.activeElement instanceof HTMLElement&&document.activeElement.closest('.skill-editor')!==null)).toBe(true);await expect(page.locator('.ui-toast',{hasText:'Skill saved.'})).toHaveCount(1);
 await page.getByRole('button',{name:'Disable verify-release',exact:true}).click();await expect.poll(()=>x.snapshot.skills[0].enabled).toBe(false);await expect(page.locator('.ui-toast',{hasText:'verify-release disabled.'})).toHaveCount(1);await page.getByRole('button',{name:'Protect verify-release',exact:true}).click();await expect.poll(()=>x.snapshot.skills[0].protected).toBe(true);await expect(page.locator('.ui-toast',{hasText:'verify-release protected.'})).toHaveCount(1);
 const archive=page.getByRole('button',{name:'Archive verify-release',exact:true});await archive.focus();await archive.click();
 // Simulate the modal retention landing elsewhere in settings after the initiating control drops focus.
 await archive.evaluate(element=>element.blur());await page.evaluate(()=>document.querySelector<HTMLElement>('[aria-label="Search all settings"]')?.focus());await expect.poll(()=>x.snapshot.skills[0].state).toBe('archived');await expect(page.locator('.ui-toast',{hasText:'verify-release archived.'})).toHaveCount(1);const restore=page.getByRole('button',{name:'Restore verify-release',exact:true});await expect(restore).toBeFocused();
 const archiveNotice='This skill is archived. Restore it from the skill list before editing.';await expect(skillStatus(page,archiveNotice)).toHaveText(archiveNotice);
 const archivedDescription=page.getByRole('textbox',{name:'Description for verify-release',exact:true}),archivedInstructions=page.getByRole('textbox',{name:'Instructions for verify-release',exact:true});
 await expect(archivedDescription).toHaveJSProperty('readOnly',true);await expect(archivedDescription).toHaveJSProperty('disabled',false);await expect(archivedInstructions).toHaveJSProperty('readOnly',true);await expect(archivedInstructions).toHaveJSProperty('disabled',false);await expect(page.getByRole('button',{name:'Save skill',exact:true})).toBeDisabled();
 await archivedInstructions.focus();await page.keyboard.insertText('typed into archived');await expect(archivedInstructions).toHaveValue('Read the exact receipt, then run its checks.');
 await restore.focus();await restore.click();await expect.poll(()=>x.snapshot.skills[0].state).toBe('active');await expect(archive).toBeFocused();await expect(page.locator('.ui-toast',{hasText:'verify-release restored.'})).toHaveCount(1);await expect(skillStatus(page,archiveNotice)).toHaveCount(0);await expect(archivedInstructions).toHaveJSProperty('readOnly',false);
});

test('a deliberate focus move during archive remains authoritative',async({page})=>{
 const x=await fixture(page,{commandDelayMs:500});await x.open();
 const archive=page.getByRole('button',{name:'Archive verify-release',exact:true}),search=page.getByRole('searchbox',{name:'Search all settings',exact:true});
 await archive.focus();await archive.click();await archive.evaluate(element=>element.blur());await search.click();
 await expect.poll(()=>x.snapshot.skills[0].state).toBe('archived');await expect(search).toBeFocused();
});

test('an archived recovered draft remains visible read-only and can be discarded explicitly',async({page})=>{
 const x=await fixture(page);x.snapshot.skills[0].state='archived';x.saved.skill.state='archived';await x.open();await writeNewerSkillDraft(page);
 await page.getByRole('button',{name:'Inspect verify-release',exact:true}).click();const input=page.getByRole('textbox',{name:'Instructions for verify-release',exact:true});
 await expect(input).toHaveValue('Newer recovered instructions.');await expect(input).toHaveJSProperty('readOnly',true);await expect(input).toHaveJSProperty('disabled',false);await expect(page.getByRole('button',{name:'Save skill',exact:true})).toBeDisabled();
 const recoveredNotice='A recovered draft is shown read-only. Copy or discard it before restoring this skill.';await expect(skillStatus(page,recoveredNotice)).toHaveText(recoveredNotice);
 const discard=page.getByRole('button',{name:'Discard draft',exact:true});await expect(discard).toBeEnabled();await discard.click();await expect(input).toHaveValue(detail().content);await expect(input).toHaveJSProperty('readOnly',true);await expect(discard).toHaveCount(0);await expect(skillStatus(page,recoveredNotice)).toHaveCount(0);
});
test('a conflicting skill edit survives refresh and reload until the user chooses a saved version',async({page})=>{
 const x=await fixture(page,{stale:true});await x.open();await page.getByRole('button',{name:'Inspect verify-release',exact:true}).click();const input=page.getByRole('textbox',{name:'Instructions for verify-release',exact:true});await input.fill('Keep my local review of the procedure.');await page.getByRole('button',{name:'Save skill',exact:true}).click();await expect(skillStatus(page,'Your draft is retained')).toContainText('Your draft is retained');await expect(input).toHaveValue('Keep my local review of the procedure.');
 await page.reload();await page.getByRole('button',{name:'App controls',exact:true}).click();await page.getByRole('menuitem',{name:'Settings',exact:true}).click();await page.getByRole('tab',{name:'Skills & Integrations',exact:true}).click();await page.getByRole('button',{name:'Inspect verify-release',exact:true}).click();await expect(input).toHaveValue('Keep my local review of the procedure.');
 await page.getByRole('button',{name:'Review saved version',exact:true}).click();await expect(page.getByText(detail(2).content,{exact:true})).toBeVisible();await expect(input).toHaveValue('Keep my local review of the procedure.');await page.getByRole('button',{name:'Use saved version',exact:true}).click();await expect(input).toHaveValue(detail(2).content);
});
test('pending changes show the proposed text and require an explicit approval or rejection',async({page})=>{
 const x=await fixture(page,{proposal:true});await x.open();await page.getByRole('button',{name:'Review proposed changes to verify-release',exact:true}).click();await expect(page.getByText('focused checks',{exact:true})).toBeVisible();await expect(page.getByText('focused checks before packaging',{exact:true})).toBeVisible();
 expect(x.host.commands.some(command=>command.type==='skill.decide')).toBe(false);await page.getByRole('button',{name:'Approve changes',exact:true}).click();await expect.poll(()=>x.snapshot.skillProposals).toEqual([]);expect(x.host.commands.find(command=>command.type==='skill.decide')?.payload).toEqual({proposalId:'proposal-1',approve:true});
});
test('version history restores a prior version through a new current revision',async({page})=>{
 const x=await fixture(page);await x.open();await page.getByRole('button',{name:'Inspect verify-release',exact:true}).click();await page.getByText('Revision history',{exact:true}).click();await page.getByRole('button',{name:'View revision 1',exact:true}).click();await expect(page.getByLabel('Historical skill version',{exact:true}).getByText(detail().content,{exact:true})).toBeVisible();const rollback=page.getByRole('button',{name:'Restore this revision',exact:true});await rollback.focus();await rollback.click();await expect.poll(()=>x.snapshot.skills[0].revision).toBe(2);await expect.poll(()=>page.evaluate(()=>document.activeElement instanceof HTMLElement&&document.activeElement.closest('.skill-editor')!==null)).toBe(true);expect(x.host.commands.find(command=>command.type==='skill.manage')?.payload).toEqual({operations:[{action:'rollback',name:'verify-release',baseRevision:1,revision:1}]});
});
test('a proposal can create a skill and its supporting file before the skill exists',async({page})=>{
 const x=await fixture(page,{empty:true,proposal:true});x.snapshot.skillProposals[0]={...x.snapshot.skillProposals[0],targets:['new-workflow'],operations:[{action:'create',name:'new-workflow',baseRevision:0,description:'A reusable workflow.',content:'Follow the verified procedure.'},{action:'write_file',name:'new-workflow',baseRevision:1,path:'references/checks.md',content:'Check the completed receipt.'}]};await x.open();await page.getByRole('button',{name:'Review proposed changes to new-workflow',exact:true}).click();await expect(page.getByText('Follow the verified procedure.',{exact:true})).toBeVisible();await expect(page.getByText('Check the completed receipt.',{exact:true})).toBeVisible();expect(x.reads).toBe(0);await page.getByRole('button',{name:'Approve changes',exact:true}).click();await expect.poll(()=>x.snapshot.skillProposals).toEqual([]);
});
test('rejecting a proposed change preserves the active skill',async({page})=>{
 const x=await fixture(page,{proposal:true});await x.open();await page.getByRole('button',{name:'Review proposed changes to verify-release',exact:true}).click();await page.getByRole('button',{name:'Reject changes',exact:true}).click();await expect.poll(()=>x.snapshot.skillProposals).toEqual([]);expect(x.snapshot.skills[0].revision).toBe(1);expect(x.host.commands.find(command=>command.type==='skill.decide')?.payload).toEqual({proposalId:'proposal-1',approve:false});
});
test('unconfirmed learning cleanup stays visibly blocked and allows an explicit stop retry',async({page})=>{
 const x=await fixture(page,{empty:true});x.snapshot.learning={supported:true,status:'blocked',lastReview:{sourceThreadId:'task-thread',sourceRunId:'review-1',modelId:'fixture-model',accountId:null,status:'failed',startedAt:now,toolCalls:0,inputBytes:0,appliedChanges:0,cleanupConfirmed:false,error:'Learning review could not stop. Runtime cleanup is unconfirmed.'}};
 await x.open();await expect(skillStatus(page,'Runtime cleanup is unconfirmed.')).toContainText('Runtime cleanup is unconfirmed.');await expect(page.getByText('Learning review is blocked.',{exact:true})).toBeVisible();await page.getByRole('button',{name:'Stop learning review',exact:true}).click();await expect.poll(()=>x.host.commands.some(command=>command.type==='learning.cancel')).toBe(true);
});
test('skill controls and editors fit desktop and narrow light and dark views',async({page},info)=>{
 const x=await fixture(page);for(const width of [1440,390])for(const theme of ['dark','light'] as const){
  await page.setViewportSize({width,height:1000});await page.emulateMedia({reducedMotion:'reduce'});x.snapshot.settings.theme=theme;await x.open();
  const glassSurface=page.locator('.settings-dialog .settings-layout');
  await expect.poll(()=>glassSurface.evaluate(node=>getComputedStyle(node).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  await expect.poll(()=>glassSurface.evaluate(node=>getComputedStyle(node).backdropFilter)).toContain('blur(');
  const selectedSection=width<700?page.getByRole('combobox',{name:'Settings section',exact:true}):page.getByRole('tab',{name:'Skills & Integrations',exact:true});await expect(selectedSection).toHaveText('Skills & Integrations');await expect.poll(async()=>{const selected=await selectedSection.boundingBox(),nav=await page.locator(width<700?'.settings-section-select':'.settings-navigation').boundingBox();return Boolean(selected&&nav&&selected.x>=nav.x-1&&selected.x+selected.width<=nav.x+nav.width+1);}).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:info.outputPath(`skills-${width}-${theme}-controls.png`)});
  await page.getByRole('button',{name:'Inspect verify-release',exact:true}).click();const editor=page.getByRole('textbox',{name:'Instructions for verify-release',exact:true});await expect(editor).toHaveValue(detail().content);await editor.scrollIntoViewIfNeeded();const box=await editor.boundingBox();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(width);if(width===390)expect(box!.width).toBeGreaterThanOrEqual(250);await page.screenshot({path:info.outputPath(`skills-${width}-${theme}-editor.png`)});
 }
});
