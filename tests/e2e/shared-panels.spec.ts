import {test,expect,type Page,type Route,type Locator} from '@playwright/test';
const fixtureRoot=encodeURI('/@fs/'+process.cwd().replaceAll('\\','/'));
async function openSurface(page:Page,panel:Locator,label:string){await panel.getByRole('button',{name:'Add surface',exact:true}).click();await page.getByRole('menuitemcheckbox',{name:label,exact:true}).last().click();}

test.beforeEach(async({page})=>{
 await page.route('**/api/**',route=>route.fulfill({status:404,json:{error:{message:'Unconfigured fixture request'}}}));
 await page.route('**/shared-panels-check*',route=>route.fulfill({contentType:'text/html',body:`<html><body><div id="root"></div><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('${fixtureRoot}/tests/e2e/shared-panels-fixture.tsx');</script></body></html>`}));
 await page.goto('/shared-panels-check');await expect(page.getByRole('complementary',{name:'Workspace panel'})).toBeVisible();
});
test('default launcher opens the real tool tabs and keeps browser and device boundaries',async({page})=>{
 const panel=page.getByRole('complementary',{name:'Workspace panel'}),launcher=panel.getByRole('region',{name:'Workspace launcher'});
 await expect(launcher.getByRole('button',{name:'Browser',exact:true})).toHaveCount(0);await expect(launcher.getByRole('button',{name:'Device',exact:true})).toBeDisabled();
 await expect(launcher.getByRole('button',{name:'Memory',exact:true})).toBeEnabled();await expect(launcher.getByRole('button',{name:'Plan',exact:true})).toBeEnabled();
 for(const label of ['Terminal','Pull request','Linked pull requests']){
  await panel.getByRole('tab',{name:'Artifact',exact:true}).click();await launcher.getByRole('button',{name:label,exact:true}).click();
  const tabpanel=panel.getByRole('tabpanel');
  await expect(panel.getByRole('tab',{name:label,exact:true})).toHaveAttribute('aria-selected','true');
  if(label==='Terminal')await expect(tabpanel).toContainText('Terminal needs a project folder to work in');
  else{
   await expect(tabpanel).toContainText('Sign in to GitHub');await expect(tabpanel).toContainText("This thread can't connect a folder once it has started.");
   if(label==='Linked pull requests'){
    await expect(tabpanel.getByText('Connect GitHub',{exact:true})).toBeVisible();
    await expect(tabpanel).toContainText("Sign in to see this project's pull requests.");
   }
  }
 }
 await openSurface(page,panel,'Executor output');await expect(panel.getByRole('tabpanel')).toContainText('No executor output yet');await expect(panel.getByRole('tabpanel')).not.toContainText('PTY input are unavailable');
});
test('Memory and Executor output use the same names in the narrow panel launcher, menu and tabs',async({page})=>{
 await page.evaluate(()=>localStorage.setItem('harness:shell-layout:v1',JSON.stringify({rightPanelWidth:320,activeTab:'artifact',openTabs:['artifact','files','terminal','diff']})));
 await page.reload();
 const panel=page.getByRole('complementary',{name:'Workspace panel',exact:true});
 const launcher=panel.getByRole('region',{name:'Workspace launcher',exact:true});
 await page.addStyleTag({url:'/src/shell.css?direct'});
 await panel.evaluate(node=>(node as HTMLElement).style.setProperty('--right-panel-width','320px'));
 await expect.poll(async()=>Math.round((await panel.boundingBox())!.width)).toBe(320);
 await expect(launcher.getByRole('button',{name:'Executor output',exact:true})).toBeVisible();
 await launcher.getByRole('button',{name:'Memory',exact:true}).click();
 await expect(panel.getByRole('tab',{name:'Memory',exact:true})).toHaveAttribute('aria-selected','true');
 await expect(panel.getByRole('tabpanel')).toContainText('Write down something the agent should remember in this thread.');
 await openSurface(page,panel,'Executor output');
 const executor=panel.getByRole('tab',{name:'Executor output',exact:true});
 await expect(executor).toHaveAttribute('aria-selected','true');
 await expect(executor).toBeInViewport({ratio:0.99});
 await expect(panel.getByRole('tabpanel')).toContainText('No executor output yet');
});

test('canvas launch requests go to the owning canvas callback',async({page})=>{
 const canvas=page.getByRole('region',{name:'Canvas launcher'});
 for(const name of ['Terminal','Files','Diff','Pull request','Linked pull requests','Executor output','Usage','Memory','Plan'])await canvas.getByRole('button',{name,exact:true}).click();
 expect(await page.evaluate(()=>(window as any).__opened)).toEqual(['terminal','files','diff','pull-request','linked-pull-requests','output','usage','notes','plan']);
 await expect(page.getByRole('tab',{name:'Artifact',exact:true})).toHaveAttribute('aria-selected','true');
});
test('a rejected canvas launch surfaces the launcher error without opening a surface',async({page})=>{
 const canvas=page.getByRole('region',{name:'Canvas launcher'});
 await page.evaluate(()=>{(window as any).__reject=true});await canvas.getByRole('button',{name:'Memory',exact:true}).click();
 await expect(canvas.getByRole('status')).toContainText('Fixture opener refused');
 expect(await page.evaluate(()=>(window as any).__opened??null)).toBeNull();
 await page.evaluate(()=>{(window as any).__reject=false});
 await canvas.getByRole('button',{name:'Memory',exact:true}).focus();await page.keyboard.press('Enter');
 expect(await page.evaluate(()=>(window as any).__opened)).toEqual(['notes']);
});
test('browser layout handoff saves every duplicate editor and refuses a failed save',async({page})=>{
 await page.getByRole('textbox',{name:'first editor'}).fill('unsaved first');await page.getByRole('textbox',{name:'second editor'}).fill('unsaved second');
 await page.evaluate(()=>(window as any).__refuseSave=true);await page.getByRole('button',{name:'Prepare layout change'}).click();await expect(page.getByRole('alert')).toHaveText('Save refused');await expect(page.getByRole('textbox',{name:'first editor'})).toHaveValue('unsaved first');
 await page.evaluate(()=>(window as any).__refuseSave=false);await page.getByRole('button',{name:'Prepare layout change'}).click();await expect(page.getByRole('textbox',{name:'first editor'})).toHaveCount(0);
 expect(await page.evaluate(()=>(window as any).__saved)).toEqual(['second:unsaved second','first:unsaved first','second:unsaved second']);
});
test('saved terminal and pull request tabs restore through the shared panel',async({page})=>{
 for(const [kind,label] of [['terminal','Terminal'],['pull-request','Pull request'],['linked-pull-requests','Linked pull requests']]){
  await page.evaluate(tab=>localStorage.setItem('harness:shell-layout:v1',JSON.stringify({activeTab:tab})),kind);await page.reload();await expect(page.getByRole('tab',{name:label,exact:true})).toHaveAttribute('aria-selected','true');
 }
});
test('directory navigation rejects a file response from the previous selection',async({page})=>{
 await page.route('**/api/bootstrap',route=>route.fulfill({json:{csrfToken:'fixture'}}));
 await page.route('**/api/projects/project-one/files?*',route=>route.fulfill({json:{bindingId:'binding-fixture',entries:new URL(route.request().url()).searchParams.has('path')?[]:[{name:'late.txt',path:'late.txt',kind:'file'},{name:'next',path:'next',kind:'directory'}]}}));
 let pending:import('@playwright/test').Route|undefined;await page.route('**/api/projects/project-one/file?*',route=>{pending=route;});
 await page.goto('/shared-panels-check?project=1');const panel=page.getByRole('complementary',{name:'Workspace panel'});await openSurface(page,panel,'Files');
 const files=page.getByRole('navigation',{name:'Project files'});await files.getByRole('button',{name:'late.txt file',exact:true}).click();await expect.poll(()=>Boolean(pending)).toBe(true);await files.getByRole('button',{name:'next folder',exact:true}).click();
 await pending!.fulfill({json:{bindingId:'binding-fixture',text:'Content from the previous directory',binary:false,sha256:'a'.repeat(64)}});
 await expect(panel.locator('.live-files .panel-toolbar')).toContainText('next');await expect(panel.getByRole('region',{name:'File content'})).not.toContainText('Content from the previous directory');
});

async function pullRequestFixture(page:Page,options:{gitWrite?:boolean;missingWrite?:boolean;kind?:string;dirty?:boolean;loseAcknowledgment?:boolean;gitAccessDenied?:boolean;files?:Record<string,unknown>[];runActive?:boolean;malformedList?:boolean;review?:boolean;rightPanel?:boolean;stash?:boolean;conflictPop?:boolean}={}){
 const state={head:'a'.repeat(40),revision:'c'.repeat(64),gitWrite:options.gitWrite??true,remoteHead:'a'.repeat(40)},actions:Record<string,any>[]=[],lists:string[]=[];
 let pendingCreate:Route|undefined,pendingReview:Route|undefined,holdCreate=false,holdReview=false;
 const receipts=new Map<string,{command:Record<string,any>;receipt:unknown}>();
 const stashOid='e'.repeat(40),stashEntry={oid:stashOid,index:0,message:'save work',branch:'gen/review',createdAt:new Date().toISOString(),files:[{path:'source.ts',status:'M',untracked:false}],filesTruncated:false},stashList=()=>({entries:options.stash?[stashEntry]:[],total:options.stash?1:0,stashRevision:'f'.repeat(64),gitWrite:state.gitWrite});
 const stashResult=(command:Record<string,any>)=>({operationId:command.id,operation:command.type,state:'confirmed',status:{head:state.head,revision:state.revision,branch:'gen/review',gitWrite:state.gitWrite,files:[],diff:'',stagedDiff:'',truncated:false},result:command.type==='stash-push'?{created:stashEntry}:command.type==='stash-drop'?{dropped:true}:options.conflictPop?{restored:'conflicts',conflicts:['source.ts'],dropped:false}:{restored:'clean',conflicts:[],dropped:command.type==='stash-pop'}});
 const receiptFor=(command:Record<string,any>)=>({commandId:command.id,seq:1,result:command.type==='create-pr'?{url:'https://github.com/fixture/project/pull/14',repo:'fixture/project',head:command.payload.head,revision:command.payload.revision}:command.type==='review-pr'?{operationId:command.id,operation:'review-pr',state:'confirmed'}:command.type.startsWith('stash-')?stashResult(command):{url:'https://github.com/fixture/project/pull/14'}});
 await page.route('**/api/bootstrap',route=>route.fulfill({json:{csrfToken:'fixture'}}));
 await page.route('**/api/projects/project-one/git?*',route=>options.gitAccessDenied?route.fulfill({status:400,json:{error:{code:'CAPABILITY_DENIED',message:'File access check failed — the folder could not be opened safely for this action'}}}):route.fulfill({json:{head:state.head,revision:state.revision,branch:'gen/review',mode:'managed',...(options.missingWrite?{}:{gitWrite:state.gitWrite}),files:options.dirty?(options.files??[{path:'source.ts',index:' ',worktree:'M',staged:false,untracked:false,binary:false,added:1,removed:0}]):[],diff:'',stagedDiff:'',truncated:false,...(options.review?{review:{version:1,owner:'owner-fixture'}}:{})}}));
 await page.route('**/api/projects/project-one/pull-requests?*',route=>{lists.push(route.request().url());const items=[12,13].map(number=>({number,title:'PR '+number,url:'https://github.com/fixture/project/pull/'+number,state:'OPEN'}));return route.fulfill({json:options.malformedList?{repo:'fixture/project',items:[{...items[0],foreignEvidence:true}]}:{repo:'fixture/project',items}});});
 await page.route('**/api/projects/project-one/pull-requests/*?*',route=>{const number=Number(new URL(route.request().url()).pathname.split('/').at(-1));return route.fulfill({json:{item:{number,title:'PR '+number,headRefOid:state.remoteHead,state:'OPEN',files:[],statusCheckRollup:[]},head:state.head,revision:state.revision,canReview:true}});});
 await page.route('**/api/projects/project-one/git/stashes*',route=>route.fulfill({json:stashList()}));
 await page.route('**/api/projects/project-one/actions',async route=>{const command=route.request().postDataJSON();actions.push(command);if(command.type==='create-pr'&&holdCreate){pendingCreate=route;return;}if(command.type==='review-pr'&&holdReview){pendingReview=route;return;}if(options.loseAcknowledgment){if(!receipts.has(command.id)){receipts.set(command.id,{command,receipt:receiptFor(command)});if(receipts.size===1)return route.fulfill({status:200,contentType:'application/json',body:'{"commandId":'});}const stored=receipts.get(command.id)!;expect(command).toEqual(stored.command);return route.fulfill({json:stored.receipt});}await route.fulfill({json:receiptFor(command)});});
 await page.goto('/shared-panels-check?project=1'+(options.rightPanel?'':'&pr-panels='+(options.kind??'pull-request'))+(options.runActive?'&run-active=1':''));
 const panel=options.rightPanel?page.getByRole('complementary',{name:'Workspace panel',exact:true}):page.getByRole('region',{name:'first PR panel',exact:true});
 if(options.rightPanel)await openSurface(page,panel,options.kind==='diff'?'Diff':'Pull request');
 if(options.kind==='diff'&&!options.gitAccessDenied)await expect(panel.getByRole('button',{name:options.dirty===true?'Stage':'Refresh',exact:true}).first()).toBeVisible();else if(options.kind!=='diff'&&!options.malformedList)await expect(panel.getByRole('button',{name:'#12 PR 12',exact:true})).toBeVisible();
 return{panel,state,actions,lists,get effects(){return receipts.size;},holdCreate:()=>{holdCreate=true;},holdReview:()=>{holdReview=true;},releaseCreate:async()=>{await expect.poll(()=>Boolean(pendingCreate)).toBe(true);await pendingCreate!.fulfill({json:receiptFor(pendingCreate!.request().postDataJSON())});},releaseReview:async()=>{await expect.poll(()=>Boolean(pendingReview)).toBe(true);await pendingReview!.fulfill({json:receiptFor(pendingReview!.request().postDataJSON())});}};
}


test('malformed pull-request list responses fail closed before rendering host links',async({page})=>{
 const host=await pullRequestFixture(page,{malformedList:true});
 await expect(host.panel.locator('.error-text[role="status"]')).toContainText('The project response is invalid.');
 await expect(host.panel.getByRole('button',{name:/#12/})).toHaveCount(0);
 await expect(host.panel.locator('a[href*="fixture/project/pull"]')).toHaveCount(0);
});

for(const operation of ['create','review'] as const)test(`an interrupted ${operation} acknowledgment cannot repeat its accepted effect`,async({page})=>{
 const host=await pullRequestFixture(page,{loseAcknowledgment:true}),{panel}=host;
 if(operation==='create'){await panel.getByRole('button',{name:'New draft PR',exact:true}).click();await panel.getByRole('textbox',{name:'Title',exact:true}).fill('One accepted draft');}
 else{await panel.getByRole('button',{name:'#12 PR 12',exact:true}).click();await panel.getByRole('textbox',{name:'Review comment',exact:true}).fill('One accepted review');}
 const submit=panel.getByRole('button',{name:operation==='create'?'Create draft PR':'Comment',exact:true});await submit.click();await expect(panel.locator('.error-text')).toContainText(/JSON|Unexpected/);expect(host.effects).toBe(1);
 await expect(submit).toBeDisabled();await page.getByRole('button',{name:'Hide PR bodies',exact:true}).click();await page.getByRole('button',{name:'Show PR bodies',exact:true}).click();await panel.getByRole('button',{name:'Retry original PR action',exact:true}).click();await expect.poll(()=>host.actions.length).toBe(2);expect(host.effects).toBe(1);expect(host.actions[1]).toEqual(host.actions[0]);await expect(panel.getByRole('button',{name:'Retry original PR action',exact:true})).toHaveCount(0);
 if(operation==='create')await expect(panel.getByRole('textbox',{name:'Title',exact:true})).toHaveCount(0);else await expect(panel.getByRole('textbox',{name:'Review comment',exact:true})).toHaveValue('');
});

for(const operation of ['create','review'] as const)test(`recovering a ${operation} acknowledgment preserves a newer unsent draft`,async({page})=>{
 const host=await pullRequestFixture(page,{loseAcknowledgment:true}),{panel}=host;
 if(operation==='create'){await panel.getByRole('button',{name:'New draft PR',exact:true}).click();await panel.getByRole('textbox',{name:'Title',exact:true}).fill('Original draft');}
 else{await panel.getByRole('button',{name:'#12 PR 12',exact:true}).click();await panel.getByRole('textbox',{name:'Review comment',exact:true}).fill('Original review');}
 const label=operation==='create'?'Create draft PR':'Comment',field=panel.getByRole('textbox',{name:operation==='create'?'Title':'Review comment',exact:true});
 await panel.getByRole('button',{name:label,exact:true}).click();await expect(panel.locator('.error-text')).toContainText(/JSON|Unexpected/);await field.fill('Newer unsent text');
 await panel.getByRole('button',{name:'Retry original PR action',exact:true}).click();await expect(panel.getByRole('button',{name:'Retry original PR action',exact:true})).toHaveCount(0);await expect(field).toHaveValue('Newer unsent text');expect(host.effects).toBe(1);expect(host.actions[1]).toEqual(host.actions[0]);
 await panel.getByRole('button',{name:label,exact:true}).click();await expect.poll(()=>host.effects).toBe(2);expect(host.actions[2]!.id).not.toBe(host.actions[0]!.id);
});
for(const mismatch of ['command','repository'] as const)test(`an unrelated ${mismatch} receipt cannot confirm a pending PR request`,async({page})=>{
 const host=await pullRequestFixture(page,{loseAcknowledgment:true}),{panel}=host;await panel.getByRole('button',{name:'New draft PR',exact:true}).click();await panel.getByRole('textbox',{name:'Title',exact:true}).fill('Keep the original draft');await panel.getByRole('button',{name:'Create draft PR',exact:true}).click();await expect(panel.locator('.error-text')).toContainText(/JSON|Unexpected/);
 await page.route('**/api/projects/project-one/actions',route=>{const command=route.request().postDataJSON(),repo=mismatch==='repository'?'other/repository':'fixture/project';host.actions.push(command);return route.fulfill({json:{commandId:mismatch==='command'?'other-command':command.id,result:{url:`https://github.com/${repo}/pull/14`,repo,head:command.payload.head,revision:command.payload.revision}}});});
 await panel.getByRole('button',{name:'Retry original PR action',exact:true}).click();await expect(panel.locator('.error-text')).toContainText(/not acknowledged|did not match/);await expect(panel.getByRole('button',{name:'Retry original PR action',exact:true})).toBeEnabled();await expect(panel.getByRole('textbox',{name:'Title',exact:true})).toHaveValue('Keep the original draft');expect(host.effects).toBe(1);expect(host.actions[1]).toEqual(host.actions[0]);
});
test('a pending request from another thread disables recovery without sending it',async({page})=>{
 const host=await pullRequestFixture(page,{loseAcknowledgment:true}),{panel}=host;await panel.getByRole('button',{name:'#12 PR 12',exact:true}).click();await panel.getByRole('textbox',{name:'Review comment',exact:true}).fill('Original owner only');await panel.getByRole('button',{name:'Comment',exact:true}).click();await expect(panel.locator('.error-text')).toContainText(/JSON|Unexpected/);
 await page.evaluate(async id=>{const path='/src/journal.ts',journal=await import(path),entry=(await journal.journalEntries()).find((row:any)=>row.record.value?.pending?.command.id===id);if(!entry)throw Error('Pending fixture request missing');await journal.journalWrite(entry.key,{...entry.record.value,pending:{...entry.record.value.pending,command:{...entry.record.value.pending.command,threadId:'other-thread'}}});},host.actions[0]!.id);
 await expect(panel.getByText(/saved pull request draft could not be read in this workspace/)).toBeVisible();await expect(panel.getByRole('button',{name:'Retry original PR action',exact:true})).toBeDisabled();expect(host.actions).toHaveLength(1);expect(host.effects).toBe(1);
});
for(const matching of [true,false])test(`only an exact not-applied response releases the original intent: ${matching}`,async({page})=>{
 const host=await pullRequestFixture(page),{panel}=host;await page.route('**/api/projects/project-one/actions',route=>{const command=route.request().postDataJSON();host.actions.push(command);return route.fulfill({status:409,json:{error:{code:'REVISION_CHANGED',message:'Fixture action was not applied',details:{state:'not-applied',operationId:matching?command.id:'another-command'}}}});});
 await panel.getByRole('button',{name:'#12 PR 12',exact:true}).click();await panel.getByRole('textbox',{name:'Review comment',exact:true}).fill('Unsent after rejection');await panel.getByRole('button',{name:'Comment',exact:true}).click();await expect(panel.locator('.error-text')).toContainText('Fixture action was not applied');await expect(panel.getByRole('button',{name:'Retry original PR action',exact:true})).toHaveCount(matching?0:1);await expect(panel.getByRole('textbox',{name:'Review comment',exact:true})).toHaveValue('Unsent after rejection');expect(host.actions).toHaveLength(1);expect(host.effects).toBe(0);
});

test('PR forms and exact review drafts survive remount and reload independently per panel',async({page})=>{
 const{panel}=await pullRequestFixture(page);await panel.getByRole('button',{name:'New draft PR',exact:true}).click();
 await panel.getByRole('textbox',{name:'Title',exact:true}).fill('Unsent PR title');await panel.getByRole('textbox',{name:'Description',exact:true}).fill('Unsent PR description');await panel.getByRole('textbox',{name:'Base branch',exact:true}).fill('release');await panel.getByRole('checkbox',{name:'Push this reviewed branch to GitHub'}).check();
 await panel.getByRole('button',{name:'#12 PR 12',exact:true}).click();await panel.getByRole('textbox',{name:'Review comment',exact:true}).fill('Review twelve stays');
 await panel.getByRole('button',{name:'#13 PR 13',exact:true}).click();await panel.getByRole('textbox',{name:'Review comment',exact:true}).fill('Review thirteen stays');await panel.getByRole('button',{name:'#12 PR 12',exact:true}).click();await expect(panel.getByRole('textbox',{name:'Review comment',exact:true})).toHaveValue('Review twelve stays');
 const second=page.getByRole('region',{name:'second PR panel',exact:true});await second.getByRole('button',{name:'New draft PR',exact:true}).click();await second.getByRole('textbox',{name:'Title',exact:true}).fill('Independent second title');
 await page.getByRole('button',{name:'Hide PR bodies'}).click();await page.getByRole('button',{name:'Show PR bodies'}).click();
 await expect(panel.getByRole('textbox',{name:'Title',exact:true})).toHaveValue('Unsent PR title');await expect(panel.getByRole('textbox',{name:'Review comment',exact:true})).toHaveValue('Review twelve stays');await expect(second.getByRole('textbox',{name:'Title',exact:true})).toHaveValue('Independent second title');
 await page.reload();await expect(panel.getByRole('textbox',{name:'Title',exact:true})).toHaveValue('Unsent PR title');await expect(panel.getByRole('textbox',{name:'Description',exact:true})).toHaveValue('Unsent PR description');await expect(panel.getByRole('textbox',{name:'Base branch',exact:true})).toHaveValue('release');await expect(panel.getByRole('checkbox',{name:'Push this reviewed branch to GitHub'})).toBeChecked();await expect(panel.getByRole('textbox',{name:'Review comment',exact:true})).toHaveValue('Review twelve stays');
});

test('linked PR surface reads its saved-link query and labels cached status truthfully',async({page})=>{
 const{panel,lists}=await pullRequestFixture(page,{kind:'linked'});expect(lists.length).toBeGreaterThan(0);expect(lists.every(url=>new URL(url).searchParams.get('linked')==='1')).toBe(true);await expect(panel).toContainText('Saved link');
 await panel.getByRole('button',{name:'#12 PR 12',exact:true}).click();await expect(panel.locator('.pr-review-head small')).toHaveAttribute('title',/^Latest commit /);
});

for(const mode of ['false','missing'] as const)test('PR mutations require explicit writable capability: '+mode,async({page})=>{
 const{panel,actions}=await pullRequestFixture(page,{gitWrite:false,missingWrite:mode==='missing'});await expect(panel.getByRole('button',{name:'New draft PR',exact:true})).toBeDisabled();await panel.getByRole('button',{name:'#12 PR 12',exact:true}).click();await expect(panel.getByRole('button',{name:'Approve',exact:true})).toBeDisabled();
 await expect(panel.getByRole('button',{name:'Sign in to GitHub',exact:true})).toBeEnabled();await expect(panel.getByRole('button',{name:'Refresh',exact:true})).toBeEnabled();expect(actions.filter(action=>['create-pr','review-pr'].includes(action.type))).toHaveLength(0);
});

test('late PR acknowledgments preserve newer create and review edits',async({page})=>{
 const host=await pullRequestFixture(page),{panel}=host;await panel.getByRole('button',{name:'New draft PR',exact:true}).click();await panel.getByRole('textbox',{name:'Title',exact:true}).fill('Submitted title');host.holdCreate();await panel.getByRole('button',{name:'Create draft PR',exact:true}).click();await expect.poll(()=>host.actions.some(action=>action.type==='create-pr')).toBe(true);await page.getByRole('button',{name:'Prepare PR handoff'}).click();await expect(page.getByRole('alert')).toContainText('Wait for the pull request action');await expect(page.getByText('PR handoff ready',{exact:true})).toHaveCount(0);await panel.getByRole('textbox',{name:'Title',exact:true}).fill('Newer unsent title');await host.releaseCreate();await expect(panel.getByRole('button',{name:'New draft PR',exact:true})).toBeEnabled();await expect(panel.getByRole('textbox',{name:'Title',exact:true})).toHaveValue('Newer unsent title');
 await panel.getByRole('button',{name:'#12 PR 12',exact:true}).click();await panel.getByRole('textbox',{name:'Review comment',exact:true}).fill('Submitted comment');host.holdReview();await panel.getByRole('button',{name:'Comment',exact:true}).click();await expect.poll(()=>host.actions.some(action=>action.type==='review-pr')).toBe(true);await panel.getByRole('textbox',{name:'Review comment',exact:true}).fill('Newer unsent comment');await host.releaseReview();await expect(panel.getByRole('button',{name:'Comment',exact:true})).toBeEnabled();await expect(panel.getByRole('textbox',{name:'Review comment',exact:true})).toHaveValue('Newer unsent comment');await page.getByRole('button',{name:'Prepare PR handoff'}).click();await expect(page.getByText('PR handoff ready',{exact:true})).toBeVisible();
});

test('saved PR drafts retain their original revision and refuse stale submission',async({page})=>{
 const{panel,state,actions}=await pullRequestFixture(page);await panel.getByRole('button',{name:'New draft PR',exact:true}).click();await panel.getByRole('textbox',{name:'Title',exact:true}).fill('Keep my old draft');await panel.getByRole('button',{name:'#12 PR 12',exact:true}).click();await panel.getByRole('textbox',{name:'Review comment',exact:true}).fill('Comment on old revision');
 state.head='b'.repeat(40);state.remoteHead=state.head;state.revision='d'.repeat(64);await page.getByRole('button',{name:'Hide PR bodies'}).click();await page.getByRole('button',{name:'Show PR bodies'}).click();
 await expect(panel.getByRole('textbox',{name:'Title',exact:true})).toHaveValue('Keep my old draft');await expect(panel.getByRole('textbox',{name:'Review comment',exact:true})).toHaveValue('Comment on old revision');await expect(panel.getByRole('button',{name:'Create draft PR',exact:true})).toBeDisabled();await expect(panel.getByRole('button',{name:'Approve',exact:true})).toBeDisabled();expect(actions).toHaveLength(0);
});

test('a failed PR journal save blocks the existing layout handoff',async({page})=>{
 const{panel}=await pullRequestFixture(page);await panel.getByRole('button',{name:'New draft PR',exact:true}).click();
 await page.evaluate(()=>{const original=IDBDatabase.prototype.transaction;IDBDatabase.prototype.transaction=function(...args:Parameters<IDBDatabase['transaction']>){if(args[1]==='readwrite')throw Error('Synthetic journal write refused');return original.apply(this,args);};});
 await panel.getByRole('textbox',{name:'Title',exact:true}).fill('Keep this unsaved title');await page.getByRole('button',{name:'Prepare PR handoff'}).click();await expect(page.getByRole('alert').filter({hasText:'Synthetic journal write refused'}).first()).toBeVisible();await expect(page.getByText('PR handoff ready',{exact:true})).toHaveCount(0);await expect(panel.getByRole('textbox',{name:'Title',exact:true})).toHaveValue('Keep this unsaved title');
});

test('PR handoff refuses an action started while the draft flush is pending',async({page})=>{
 const host=await pullRequestFixture(page),{panel}=host;
 await panel.getByRole('button',{name:'#12 PR 12',exact:true}).click();
 await page.evaluate(async()=>{const path='/src/journal.ts',journal=await import(path);await journal.journalFlush();});
 await page.evaluate(()=>{
  const w=window as any,original=IDBDatabase.prototype.transaction,setComplete=Object.getOwnPropertyDescriptor(IDBTransaction.prototype,'oncomplete')!.set!;
  w.__heldJournalCompletions=[];
  w.__restoreJournalTransactions=()=>{IDBDatabase.prototype.transaction=original;};
  IDBDatabase.prototype.transaction=function(...args:Parameters<IDBDatabase['transaction']>){const transaction=original.apply(this,args);if(args[1]==='readwrite')Object.defineProperty(transaction,'oncomplete',{set(callback){setComplete.call(transaction,(event:Event)=>w.__heldJournalCompletions.push(()=>callback.call(transaction,event)));}});return transaction;};
 });
 await panel.getByRole('textbox',{name:'Review comment',exact:true}).fill('Keep this review during handoff');
 await expect.poll(()=>page.evaluate(()=>(window as any).__heldJournalCompletions.length)).toBeGreaterThan(0);
 await page.getByRole('button',{name:'Prepare PR handoff'}).click();host.holdReview();
 await panel.getByRole('button',{name:'Comment',exact:true}).click();
 await expect(panel.getByRole('button',{name:'Comment',exact:true})).toBeDisabled();expect(host.actions).toHaveLength(0);
 try{
  await page.evaluate(()=>(window as any).__restoreJournalTransactions());
  await expect.poll(async()=>{await page.evaluate(()=>{for(const complete of (window as any).__heldJournalCompletions.splice(0))complete();});return host.actions.some(action=>action.type==='review-pr');}).toBe(true);
  await expect(page.getByRole('alert')).toContainText('Wait for the pull request action');
  await expect(page.getByText('PR handoff ready',{exact:true})).toHaveCount(0);
 }finally{await page.evaluate(()=>(window as any).__restoreJournalTransactions());await host.releaseReview();}
});

test('Diff file-access failure explains the folder recovery path without disabling Refresh',async({page})=>{
 const{panel}=await pullRequestFixture(page,{kind:'diff',gitAccessDenied:true});
 await expect(panel.locator('.error-text[role="status"]')).toContainText('File access check failed');
 await expect(panel.locator('.file-access-guidance')).toContainText("This folder can't be opened safely here. Connect a different folder for this project and try again.");
 await expect(panel.getByRole('button',{name:'Refresh',exact:true})).toBeEnabled();
 await expect(panel.getByLabel('Show staged changes',{exact:true})).toBeEnabled();
 await expect(panel.locator('.review-revision')).toHaveCount(0);
 await panel.getByRole('button',{name:'Refresh',exact:true}).click();await expect(panel.locator('.file-access-guidance')).toHaveCount(1);
 await page.setViewportSize({width:320,height:800});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('Diff actions reject false and missing write capability while writable worktrees still stage',async({page})=>{
 for(const missingWrite of [false,true]){const{panel,actions}=await pullRequestFixture(page,{kind:'diff',dirty:true,gitWrite:false,missingWrite});await expect(panel.getByRole('button',{name:'Stage',exact:true})).toBeDisabled();if(!missingWrite)await expect(panel.getByRole('button',{name:'Stage',exact:true})).toHaveAttribute('title','Git writes are disabled for this project');expect(actions).toHaveLength(0);}
 const{panel,actions}=await pullRequestFixture(page,{kind:'diff',dirty:true,gitWrite:true});
 await expect(panel.locator('.live-change-status')).toHaveText('Modified');await expect(panel.locator('.live-change-count')).toHaveText('+1 −0');await expect(panel.locator('.review-revision')).toContainText('1 changed file');await expect(panel.locator('.live-change-list')).not.toContainText('?');
 await expect(panel.getByRole('button',{name:'Stage',exact:true})).toBeEnabled();await panel.getByRole('button',{name:'Stage',exact:true}).click();await expect.poll(()=>actions.filter(action=>action.type==='stage').length).toBe(1);expect(actions[0].payload).toMatchObject({paths:['source.ts'],expectedHead:'a'.repeat(40),revision:'c'.repeat(64)});
});

test('the All list follows staged and unstaged comparison membership',async({page})=>{
 const fp=(tag:string)=>'v1:'+tag.padEnd(64,'0');
 const files=[
  {path:'worktree-only.ts',index:' ',worktree:'M',staged:false,untracked:false,binary:false,added:1,removed:0,review:{unstaged:{fingerprint:fp('u')}}},
  {path:'index-only.ts',index:'M',worktree:' ',staged:true,untracked:false,binary:false,added:1,removed:0,review:{staged:{fingerprint:fp('s')}}},
  {path:'both.ts',index:'M',worktree:'M',staged:true,untracked:false,binary:false,added:2,removed:0,review:{staged:{fingerprint:fp('bs')},unstaged:{fingerprint:fp('bu')}}},
  {path:'new.txt',index:'?',worktree:'?',staged:false,untracked:true,binary:false,added:1,removed:0},
 ];
 const{panel}=await pullRequestFixture(page,{kind:'diff',dirty:true,files,review:true});
 await expect(panel.locator('.viewed-progress')).toHaveText('0 of 2 viewed');
 await expect(panel.locator('.live-change-list')).toContainText('worktree-only.ts');
 await expect(panel.locator('.live-change-list')).toContainText('both.ts');
 await expect(panel.locator('.live-change-list')).toContainText('new.txt');
 await expect(panel.locator('.live-change-list')).not.toContainText('index-only.ts');
 await panel.getByLabel('Show staged changes',{exact:true}).check();
 await expect(panel.locator('.viewed-progress')).toHaveText('0 of 2 viewed');
 await expect(panel.locator('.live-change-list')).toContainText('index-only.ts');
 await expect(panel.locator('.live-change-list')).toContainText('both.ts');
 await expect(panel.locator('.live-change-list')).not.toContainText('worktree-only.ts');
 await expect(panel.locator('.live-change-list')).not.toContainText('new.txt');
});

test('tracked rows stay visible when review metadata is unavailable',async({page})=>{
 const{panel}=await pullRequestFixture(page,{kind:'diff',dirty:true});
 await expect(panel.locator('.live-change-list')).toContainText('source.ts');
 await expect(panel.getByRole('button',{name:'Stage',exact:true}).first()).toBeVisible();
 await expect(panel.getByRole('button',{name:'Discard changes to source.ts',exact:true})).toBeVisible();
});

test('a tracked row without per-file review metadata stays visible but cannot be marked',async({page})=>{
 const fp=(tag:string)=>'v1:'+tag.padEnd(64,'0');
 const files=[
  {path:'tracked.txt',index:' ',worktree:'M',staged:false,untracked:false,binary:false,added:1,removed:0,review:{unstaged:{fingerprint:fp('a')}}},
  {path:'missing-identity.txt',index:' ',worktree:'M',staged:false,untracked:false,binary:false,added:1,removed:0},
 ];
 const{panel}=await pullRequestFixture(page,{kind:'diff',dirty:true,files,review:true});
 const row=panel.locator('.live-change-list li',{hasText:'missing-identity.txt'});
 await expect(row).toBeVisible();
 await expect(row.getByRole('button',{name:'Stage',exact:true})).toBeVisible();
 await expect(row.getByRole('button',{name:'Discard changes to missing-identity.txt',exact:true})).toBeVisible();
 await expect(row.getByRole('checkbox',{name:'Mark missing-identity.txt as viewed',exact:true})).toBeDisabled();
 await expect(row).toContainText('Review identity is unavailable.');
});

test('the right workspace panel pressed Unviewed filter uses the active treatment',async({page})=>{
 const fp=(tag:string)=>'v1:'+tag.padEnd(64,'0');
 const files=[{path:'tracked.txt',index:' ',worktree:'M',staged:false,untracked:false,binary:false,added:1,removed:0,review:{unstaged:{fingerprint:fp('a')}}}];
 const{panel}=await pullRequestFixture(page,{kind:'diff',dirty:true,files,review:true,rightPanel:true});
 const filter=panel.getByRole('button',{name:'Unviewed',exact:true});
 await expect(filter).toBeEnabled();
 await expect(filter).toHaveAttribute('aria-pressed','false');
 await filter.click();
 await expect(filter).toHaveAttribute('aria-pressed','true');
 const pressed=await filter.evaluate(element=>{const style=getComputedStyle(element);return {backgroundColor:style.backgroundColor,color:style.color,borderColor:style.borderColor,minHeight:style.minHeight};});
 const expected=await page.evaluate(()=>{
  const probe=document.createElement('div');probe.style.backgroundColor='var(--selection-bg)';probe.style.color='var(--text)';probe.style.borderColor='var(--accent-fg)';document.body.append(probe);
  const style=getComputedStyle(probe),value={backgroundColor:style.backgroundColor,color:style.color,borderColor:style.borderColor};probe.remove();return value;
 });
 expect(pressed.backgroundColor).toBe(expected.backgroundColor);
 expect(pressed.color).toBe(expected.color);
 expect(pressed.borderColor).toBe(expected.borderColor);
 expect(pressed.minHeight).toBe('28px');
});

test('viewed marks propagate across open panels without erasing another panel’s mark',async({page})=>{
 const fp=(tag:string)=>'v1:'+tag.padEnd(64,'0');
 const files=[
  {path:'a.txt',index:' ',worktree:'M',staged:false,untracked:false,binary:false,added:1,removed:0,review:{unstaged:{fingerprint:fp('a')}}},
  {path:'b.txt',index:' ',worktree:'M',staged:false,untracked:false,binary:false,added:1,removed:0,review:{unstaged:{fingerprint:fp('b')}}},
 ];
 const{panel:first}=await pullRequestFixture(page,{kind:'diff',dirty:true,files,review:true});
 const second=page.getByRole('region',{name:'second PR panel',exact:true});
 await expect(first.locator('.viewed-progress')).toHaveText('0 of 2 viewed');
 await expect(second.locator('.viewed-progress')).toHaveText('0 of 2 viewed');
 await first.getByRole('checkbox',{name:'Mark a.txt as viewed',exact:true}).click();
 await expect(first.locator('.viewed-progress')).toHaveText('1 of 2 viewed');
 await expect(second.locator('.viewed-progress')).toHaveText('1 of 2 viewed');
 await second.getByRole('checkbox',{name:'Mark b.txt as viewed',exact:true}).click();
 await expect(second.locator('.viewed-progress')).toHaveText('2 of 2 viewed');
 await expect(first.locator('.viewed-progress')).toHaveText('2 of 2 viewed');
 await second.getByRole('checkbox',{name:'Mark a.txt as unviewed',exact:true}).click();
 await expect(second.locator('.viewed-progress')).toHaveText('1 of 2 viewed');
 await expect(first.locator('.viewed-progress')).toHaveText('1 of 2 viewed');
 await expect(first.getByRole('checkbox',{name:'Mark b.txt as unviewed',exact:true})).toBeChecked();
});

test('reopened rows fade only for a new reopening in the mounted panel',async({page})=>{
 const fp=(tag:string)=>'v1:'+tag.padEnd(64,'0');
 const files=[{path:'a.txt',index:' ',worktree:'M',staged:false,untracked:false,binary:false,added:1,removed:0,review:{unstaged:{fingerprint:fp('a')}}}];
 const{panel,state}=await pullRequestFixture(page,{kind:'diff',dirty:true,files,review:true});
 const row=panel.locator('.live-change-list li',{hasText:'a.txt'});
 await panel.getByRole('checkbox',{name:'Mark a.txt as viewed',exact:true}).click();
 await expect(panel.locator('.viewed-progress')).toHaveText('1 of 1 viewed');
 files[0]!.review!.unstaged!.fingerprint=fp('b');
 state.revision='d'.repeat(64);
 await panel.locator('button[title="Refresh the changed-file list"]').click();
 await expect(row).toContainText('Changed since viewed');
 await expect(row).toHaveClass(/viewed-reopened/);
 expect(await row.evaluate(node=>getComputedStyle(node).animationName)).toBe('viewed-reopen-in');
 state.revision='e'.repeat(64);
 await panel.locator('button[title="Refresh the changed-file list"]').click();
 await expect(row).not.toHaveClass(/viewed-reopened/);
 await page.reload();
 await expect(panel.getByRole('button',{name:'Stage',exact:true}).first()).toBeVisible();
 await expect(row).toContainText('Changed since viewed');
 await expect(row).not.toHaveClass(/viewed-reopened/);
});

test('reduced motion suppresses even a newly reopened row fade',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});
 const fp=(tag:string)=>'v1:'+tag.padEnd(64,'0');
 const files=[{path:'a.txt',index:' ',worktree:'M',staged:false,untracked:false,binary:false,added:1,removed:0,review:{unstaged:{fingerprint:fp('a')}}}];
 const{panel,state}=await pullRequestFixture(page,{kind:'diff',dirty:true,files,review:true});
 const row=panel.locator('.live-change-list li',{hasText:'a.txt'});
 await panel.getByRole('checkbox',{name:'Mark a.txt as viewed',exact:true}).click();
 await expect(panel.locator('.viewed-progress')).toHaveText('1 of 1 viewed');
 files[0]!.review!.unstaged!.fingerprint=fp('b');
 state.revision='d'.repeat(64);
 await panel.locator('button[title="Refresh the changed-file list"]').click();
 await expect(row).toContainText('Changed since viewed');
 await expect(row).toHaveClass(/viewed-reopened/);
 expect(await row.evaluate(node=>getComputedStyle(node).animationName)).toBe('none');
});

test('a stale panel cannot reopen or erase a mark written from a refreshed panel',async({page})=>{
 const fp=(tag:string)=>'v1:'+tag.padEnd(64,'0');
 const files=[{path:'a.txt',index:' ',worktree:'M',staged:false,untracked:false,binary:false,added:1,removed:0,review:{unstaged:{fingerprint:fp('a')}}}];
 const{panel:first,state}=await pullRequestFixture(page,{kind:'diff',dirty:true,files,review:true});
 const second=page.getByRole('region',{name:'second PR panel',exact:true});
 await expect(first.locator('.viewed-progress')).toHaveText('0 of 1 viewed');
 await expect(second.locator('.viewed-progress')).toHaveText('0 of 1 viewed');
 files[0]!.review!.unstaged!.fingerprint=fp('b');
 state.revision='d'.repeat(64);
 await second.locator('button[title="Refresh the changed-file list"]').click();
 await expect(second.locator('.review-revision')).toHaveAttribute('title',state.revision);
 await second.getByRole('checkbox',{name:'Mark a.txt as viewed',exact:true}).click();
 await expect(second.locator('.viewed-progress')).toHaveText('1 of 1 viewed');
 await expect(first.locator('.viewed-progress')).toHaveText('0 of 1 viewed');
 await expect(first.locator('.live-change-list')).toContainText('Changed since viewed');
 await expect(second.locator('.viewed-progress')).toHaveText('1 of 1 viewed');
});

test('an older panel’s mark is invalidated durably and does not reappear after revert',async({page})=>{
 const fp=(tag:string)=>'v1:'+tag.padEnd(64,'0');
 const files=[{path:'a.txt',index:' ',worktree:'M',staged:false,untracked:false,binary:false,added:1,removed:0,review:{unstaged:{fingerprint:fp('a')}}}];
 const{panel:first,state}=await pullRequestFixture(page,{kind:'diff',dirty:true,files,review:true});
 const second=page.getByRole('region',{name:'second PR panel',exact:true});
 await expect(first.locator('.viewed-progress')).toHaveText('0 of 1 viewed');
 await expect(second.locator('.viewed-progress')).toHaveText('0 of 1 viewed');
 files[0]!.review!.unstaged!.fingerprint=fp('b');
 state.revision='d'.repeat(64);
 await second.locator('button[title="Refresh the changed-file list"]').click();
 await expect(second.locator('.review-revision')).toHaveAttribute('title',state.revision);
 await first.getByRole('checkbox',{name:'Mark a.txt as viewed',exact:true}).click();
 await expect(first.locator('.viewed-progress')).toHaveText('0 of 1 viewed');
 await expect(second.locator('.viewed-progress')).toHaveText('0 of 1 viewed');
 await expect(second.locator('.live-change-list')).toContainText('Changed since viewed');
 files[0]!.review!.unstaged!.fingerprint=fp('a');
 state.revision='e'.repeat(64);
 await second.locator('button[title="Refresh the changed-file list"]').click();
 await expect(second.locator('.review-revision')).toHaveAttribute('title',state.revision);
 await expect(second.locator('.viewed-progress')).toHaveText('0 of 1 viewed');
 await expect(second.locator('.live-change-list')).toContainText('Changed since viewed');
});

test('a stale-panel mark cannot revive after the newer edit is reverted',async({page})=>{
 const fp=(tag:string)=>'v1:'+tag.padEnd(64,'0');
 const files=[{path:'a.txt',index:' ',worktree:'M',staged:false,untracked:false,binary:false,added:1,removed:0,review:{unstaged:{fingerprint:fp('a')}}}];
 const{panel:first,state}=await pullRequestFixture(page,{kind:'diff',dirty:true,files,review:true});
 const second=page.getByRole('region',{name:'second PR panel',exact:true});
 await expect(first.locator('.viewed-progress')).toHaveText('0 of 1 viewed');
 files[0]!.review!.unstaged!.fingerprint=fp('b');
 state.revision='d'.repeat(64);
 await second.locator('button[title="Refresh the changed-file list"]').click();
 await expect(second.locator('.review-revision')).toHaveAttribute('title',state.revision);
 await first.getByRole('checkbox',{name:'Mark a.txt as viewed',exact:true}).click();
 await expect(second.locator('.viewed-progress')).toHaveText('0 of 1 viewed');
 await expect(second.locator('.live-change-list')).toContainText('Changed since viewed');
 files[0]!.review!.unstaged!.fingerprint=fp('a');
 state.revision='e'.repeat(64);
 await second.locator('button[title="Refresh the changed-file list"]').click();
 await expect(second.locator('.review-revision')).toHaveAttribute('title',state.revision);
 await expect(second.locator('.viewed-progress')).toHaveText('0 of 1 viewed');
 await expect(second.locator('.live-change-list')).toContainText('Changed since viewed');
});

test('a failed refresh does not gain causal authority over a newer viewed mark',async({page})=>{
 const fp=(tag:string)=>'v1:'+tag.padEnd(64,'0');
 const files=[{path:'a.txt',index:' ',worktree:'M',staged:false,untracked:false,binary:false,added:1,removed:0,review:{unstaged:{fingerprint:fp('a')}}}];
 const{panel:first,state}=await pullRequestFixture(page,{kind:'diff',dirty:true,files,review:true});
 const second=page.getByRole('region',{name:'second PR panel',exact:true});
 await expect(first.locator('.viewed-progress')).toHaveText('0 of 1 viewed');
 await expect(second.locator('.viewed-progress')).toHaveText('0 of 1 viewed');
 let failNext=false;
 await page.route('**/api/projects/project-one/git?*',route=>{
  if(failNext){failNext=false;return route.fulfill({status:500,json:{error:{message:'Synthetic refresh failure'}}});}
  return route.fulfill({json:{head:state.head,revision:state.revision,branch:'gen/review',mode:'managed',gitWrite:state.gitWrite,files,diff:'',stagedDiff:'',truncated:false,review:{version:1,owner:'owner-fixture'}}});
 });
 failNext=true;
 await first.locator('button[title="Refresh the changed-file list"]').click();
 await expect(first.locator('.error-text[role="status"]').filter({hasText:'Synthetic refresh failure'})).toBeVisible();
 files.push({path:'b.txt',index:' ',worktree:'M',staged:false,untracked:false,binary:false,added:1,removed:0,review:{unstaged:{fingerprint:fp('b')}}});
 state.revision='d'.repeat(64);
 await second.locator('button[title="Refresh the changed-file list"]').click();
 await expect(second.locator('.review-revision')).toHaveAttribute('title',state.revision);
 await expect(second.locator('.viewed-progress')).toHaveText('0 of 2 viewed');
 await second.getByRole('checkbox',{name:'Mark b.txt as viewed',exact:true}).click();
 await expect(second.locator('.viewed-progress')).toHaveText('1 of 2 viewed');
 await page.waitForTimeout(100);
 state.revision='e'.repeat(64);
 await first.locator('button[title="Refresh the changed-file list"]').click();
 await expect(first.locator('.review-revision')).toHaveAttribute('title',state.revision);
 await expect(first.locator('.viewed-progress')).toHaveText('1 of 2 viewed');
});

test('the Stash section lists entries and posts armed apply, pop, and confirmed drop actions',async({page})=>{
 const{panel,actions}=await pullRequestFixture(page,{kind:'diff',dirty:true,stash:true});
 const stashes=panel.getByRole('region',{name:'Stashes'});await expect(stashes.getByRole('button',{name:'save work',exact:true})).toBeVisible();
 await stashes.getByRole('button',{name:'Apply',exact:true}).click();await stashes.getByRole('button',{name:'Apply?',exact:true}).click();
 await expect.poll(()=>actions.filter(action=>action.type==='stash-apply').length).toBe(1);
 expect(actions[0].payload).toMatchObject({oid:'e'.repeat(40),stashRevision:'f'.repeat(64),revision:'c'.repeat(64),expectedHead:'a'.repeat(40)});
 await stashes.getByRole('button',{name:'Pop',exact:true}).click();await stashes.getByRole('button',{name:'Pop?',exact:true}).click();
 await expect.poll(()=>actions.filter(action=>action.type==='stash-pop').length).toBe(1);
 await stashes.getByRole('button',{name:'Drop',exact:true}).click();expect(actions.filter(action=>action.type==='stash-drop')).toHaveLength(0);
 const dialog=page.getByRole('dialog');await expect(dialog).toContainText('save work');await expect(dialog).toContainText('made on gen/review');await expect(dialog).toContainText('cannot be undone');
 await page.getByRole('dialog').getByRole('button',{name:'Drop',exact:true}).click();await expect.poll(()=>actions.filter(action=>action.type==='stash-drop').length).toBe(1);
});
test('a conflicted pop keeps the stash callout dismissible with the conflicted file actions',async({page})=>{
 const{panel}=await pullRequestFixture(page,{kind:'diff',dirty:true,stash:true,conflictPop:true});
 const stashes=panel.getByRole('region',{name:'Stashes'});
 await stashes.getByRole('button',{name:'Pop',exact:true}).click();await stashes.getByRole('button',{name:'Pop?',exact:true}).click();
 const alert=panel.getByRole('alert');await expect(alert).toContainText('Restored with conflicts');await expect(alert).toContainText('still in your stashes');
 await alert.getByRole('button',{name:'Dismiss',exact:true}).click();await expect(panel.getByRole('alert')).toHaveCount(0);
});

test('the Stash trigger submits a named push through the popover and requires a dirty writable worktree',async({page})=>{
 const{panel,actions}=await pullRequestFixture(page,{kind:'diff',dirty:true});
 await expect(panel.getByRole('region',{name:'Stashes'})).toHaveCount(0);
 await panel.getByRole('button',{name:'Stash…',exact:true}).click();await expect(page.getByRole('textbox',{name:'Name',exact:true})).toHaveValue('WIP on gen/review');
 await page.getByRole('textbox',{name:'Name',exact:true}).fill('wip half-done');
 await page.getByRole('button',{name:'Stash changes',exact:true}).click();
 await expect.poll(()=>actions.filter(action=>action.type==='stash-push').length).toBe(1);
 expect(actions[0].payload).toMatchObject({message:'wip half-done',revision:'c'.repeat(64),expectedHead:'a'.repeat(40)});
 const clean=await pullRequestFixture(page,{kind:'diff'});await expect(clean.panel.getByRole('button',{name:'Stash…',exact:true})).toBeDisabled();
 const readOnly=await pullRequestFixture(page,{kind:'diff',dirty:true,gitWrite:false});await expect(readOnly.panel.getByRole('button',{name:'Stash…',exact:true})).toBeDisabled();
});

test('PR submission rechecks the worktree before creating or reviewing',async({page})=>{
 const{panel,state,actions}=await pullRequestFixture(page);await panel.getByRole('button',{name:'New draft PR',exact:true}).click();await panel.getByRole('textbox',{name:'Title',exact:true}).fill('Stale before submit');state.revision='d'.repeat(64);await panel.getByRole('button',{name:'Create draft PR',exact:true}).click();await expect(panel.locator('.error-text[role="status"]')).toContainText('changed');expect(actions).toHaveLength(0);
 state.revision='c'.repeat(64);await panel.getByRole('button',{name:'#12 PR 12',exact:true}).click();await panel.getByRole('textbox',{name:'Review comment',exact:true}).fill('Stale review');state.gitWrite=false;await panel.getByRole('button',{name:'Approve',exact:true}).click();await expect(panel.locator('.error-text[role="status"]')).toContainText('writable');expect(actions).toHaveLength(0);await expect(panel.getByRole('textbox',{name:'Review comment',exact:true})).toHaveValue('Stale review');
});

test('failed PR recovery never overwrites the saved draft and can retry safely',async({page})=>{
 await page.evaluate(()=>new Promise<void>((accept,reject)=>{const opening=indexedDB.open('generative-harness-journal',1);opening.onupgradeneeded=()=>opening.result.createObjectStore('entries');opening.onerror=()=>reject(opening.error);opening.onsuccess=()=>{const db=opening.result,transaction=db.transaction('entries','readwrite'),key='pr-panel:'+JSON.stringify(['local','project-one','task-thread','pull-request','pr-first']);transaction.objectStore('entries').put({generation:'saved-before-failure',updatedAt:Date.now(),value:{version:1,draft:true,title:'Saved before read failure',body:'Saved description',baseBranch:'main',push:false,link:'',basis:{head:'a'.repeat(40),revision:'c'.repeat(64),branch:'gen/review',files:0},selected:null,comments:{}}},key);transaction.oncomplete=()=>{db.close();accept();};transaction.onerror=()=>reject(transaction.error);};}));
 await page.addInitScript(()=>{const w=window as any;w.__failPRRead=true;const original=IDBDatabase.prototype.transaction;IDBDatabase.prototype.transaction=function(...args:Parameters<IDBDatabase['transaction']>){if(w.__failPRRead&&(args[1]===undefined||args[1]==='readonly'))throw Error('Synthetic draft read unavailable');return original.apply(this,args);};});
 const{panel}=await pullRequestFixture(page);await expect(panel.getByRole('button',{name:'New draft PR',exact:true})).toBeDisabled();await expect(panel.locator('.error-text[role="status"]')).toContainText('draft read unavailable');await page.evaluate(()=>(window as any).__failPRRead=false);await panel.getByRole('button',{name:'Retry draft recovery',exact:true}).click();await expect(panel.getByRole('textbox',{name:'Title',exact:true})).toHaveValue('Saved before read failure');
});

async function profileAuthFixture(page:Page){
 const actions:{action:string;payload:Record<string,unknown>}[]=[];let heldStart:Route|undefined,heldPoll:Route|undefined,holdStart=false,holdPoll=false,starts=0;
 await page.route('**/api/bootstrap',route=>route.fulfill({json:{csrfToken:'fixture'}}));
 const flow=(n:number)=>({id:`aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12,'0')}`,userCode:n===1?'ABCD-EFGH':'NEXT-CODE',url:'https://github.com/login/device',expiresAt:Date.now()+60000,interval:1000});
 await page.route('**/api/github/auth/*',async route=>{const action=new URL(route.request().url()).pathname.split('/').at(-1)!;actions.push({action,payload:route.request().postDataJSON()});if(action==='start'){starts++;if(holdStart){heldStart=route;return;}await route.fulfill({json:flow(starts)});}else if(action==='poll'){if(holdPoll){heldPoll=route;return;}await route.fulfill({json:{status:'pending'}});}else await route.fulfill({json:{status:'cancelled'}});});
 await page.goto('/shared-panels-check');const panel=page.getByRole('complementary',{name:'Workspace panel'});await panel.getByRole('tab',{name:'Artifact',exact:true}).click();await panel.getByRole('button',{name:'Pull request',exact:true}).click();
 return{panel,actions,flow,holdStart:()=>{holdStart=true;},holdPoll:()=>{holdPoll=true;},releaseStart:async()=>{await expect.poll(()=>!!heldStart).toBe(true);await heldStart!.fulfill({json:flow(1)});},releasePoll:async()=>{await expect.poll(()=>!!heldPoll).toBe(true);await heldPoll!.fulfill({json:{status:'authenticated',login:'stale-user'}});}};
}
test('profile sign-in works without a project and leaves the Terminal project gate intact',async({page,context})=>{
 await context.grantPermissions(['clipboard-read','clipboard-write']);const{panel,actions}=await profileAuthFixture(page);await expect(panel.getByRole('button',{name:'Sign in to GitHub',exact:true})).toBeEnabled();await panel.getByRole('button',{name:'Sign in to GitHub',exact:true}).click();
 await expect(panel.getByText('ABCD-EFGH',{exact:true})).toBeVisible();await expect(panel.getByRole('link',{name:'https://github.com/login/device',exact:true})).toHaveAttribute('href','https://github.com/login/device');await expect(panel).toContainText('Waiting for GitHub');await expect(panel).toContainText('Expires');
 await panel.getByRole('button',{name:'Copy code',exact:true}).click();expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe('ABCD-EFGH');await expect(panel.getByRole('status')).toContainText('Copied');await panel.getByRole('button',{name:'Cancel sign-in',exact:true}).click();await expect.poll(()=>actions.some(item=>item.action==='cancel')).toBe(true);await expect(panel).toContainText('Sign-in cancelled');
 await openSurface(page,panel,'Terminal');await expect(panel).toContainText('Terminal needs a project folder to work in');
});
test('opens the GitHub device page through the desktop bridge with no request payload',async({page,context})=>{
 const calls:unknown[][]=[];
 await page.exposeFunction('recordDeviceOpen',(...args:unknown[])=>{calls.push(args);});
 await page.addInitScript(()=>{
  const desktop=window as unknown as {harnessDesktop:{openGitHubDevice:(...args:unknown[])=>Promise<void>};recordDeviceOpen:(...args:unknown[])=>Promise<void>};
  desktop.harnessDesktop={openGitHubDevice:(...args)=>desktop.recordDeviceOpen(...args)};
 });
 // Even on the pinned baseline, keep the ordinary device link click offline.
 await context.route('https://github.com/login/device',route=>route.fulfill({body:'Synthetic device page'}));
 const {panel}=await profileAuthFixture(page);
 await panel.getByRole('button',{name:'Sign in to GitHub',exact:true}).click();
 const link=panel.getByRole('link',{name:'https://github.com/login/device',exact:true});
 await expect(link).toHaveAttribute('referrerpolicy','no-referrer');
 await link.focus();
 await page.keyboard.press('Enter');
 await expect.poll(()=>calls).toEqual([[]]);
 expect(context.pages()).toHaveLength(1);
});
test('cancelled profile sign-in ignores an authenticated stale poll response',async({page})=>{
 const host=await profileAuthFixture(page);host.holdPoll();await host.panel.getByRole('button',{name:'Sign in to GitHub',exact:true}).click();await expect.poll(()=>host.actions.some(item=>item.action==='poll')).toBe(true);await host.panel.getByRole('button',{name:'Cancel sign-in',exact:true}).click();await host.releasePoll();await expect(host.panel).toContainText('Sign-in cancelled');await expect(host.panel).not.toContainText('stale-user');
});
test('cancel during start cancels the returned host flow without polling it',async({page})=>{
 const host=await profileAuthFixture(page);host.holdStart();await host.panel.getByRole('button',{name:'Sign in to GitHub',exact:true}).click();await host.panel.getByRole('button',{name:'Cancel sign-in',exact:true}).click();await host.releaseStart();await expect.poll(()=>host.actions.some(item=>item.action==='cancel')).toBe(true);expect(host.actions.filter(item=>item.action==='poll')).toEqual([]);await expect(host.panel.getByText('ABCD-EFGH',{exact:true})).toHaveCount(0);
});
test('profile sign-in expires locally and cancels the host flow',async({page})=>{
 const host=await profileAuthFixture(page);await page.clock.install();await host.panel.getByRole('button',{name:'Sign in to GitHub',exact:true}).click();await expect(host.panel.getByText('ABCD-EFGH',{exact:true})).toBeVisible();await page.clock.fastForward(61000);await expect(host.panel).toContainText('Sign-in expired');await expect.poll(()=>host.actions.some(item=>item.action==='cancel')).toBe(true);
});
test('profile sign-in reports start and cancellation failures with a retry',async({page})=>{
 const host=await profileAuthFixture(page);await page.route('**/api/github/auth/start',route=>route.fulfill({status:400,json:{error:{message:'GitHub unavailable'}}}));await host.panel.getByRole('button',{name:'Sign in to GitHub',exact:true}).click();await expect(host.panel.locator('.error-text[role="status"]')).toContainText('GitHub unavailable');await page.unroute('**/api/github/auth/start');await host.panel.getByRole('button',{name:'Sign in to GitHub',exact:true}).click();await expect(host.panel.getByText('ABCD-EFGH',{exact:true})).toBeVisible();
 await page.route('**/api/github/auth/cancel',route=>route.fulfill({status:500,json:{error:{message:'Cancel not confirmed'}}}));await host.panel.getByRole('button',{name:'Cancel sign-in',exact:true}).click();await expect(host.panel.locator('.error-text[role="status"]')).toContainText('Cancel not confirmed');await page.unroute('**/api/github/auth/cancel');await host.panel.getByRole('button',{name:'Retry cancellation',exact:true}).click();await expect(host.panel).toContainText('Sign-in cancelled');
});

test('profile sign-in expires while a poll is still in flight and ignores its late success',async({page})=>{
 const host=await profileAuthFixture(page);await page.clock.install();host.holdPoll();await host.panel.getByRole('button',{name:'Sign in to GitHub',exact:true}).click();await expect(host.panel.getByText('ABCD-EFGH',{exact:true})).toBeVisible();await page.clock.fastForward(1100);await expect.poll(()=>host.actions.some(item=>item.action==='poll')).toBe(true);await page.clock.fastForward(61000);await expect(host.panel).toContainText('Sign-in expired');await host.releasePoll();await expect(host.panel).not.toContainText('stale-user');await expect.poll(()=>host.actions.some(item=>item.action==='cancel')).toBe(true);
});

test('replacement profile sign-in ignores the old poll without clearing the new code',async({page})=>{
 const host=await profileAuthFixture(page);host.holdPoll();await host.panel.getByRole('button',{name:'Sign in to GitHub',exact:true}).click();await expect.poll(()=>host.actions.some(item=>item.action==='poll')).toBe(true);await host.panel.getByRole('button',{name:'Start new sign-in',exact:true}).click();await expect(host.panel.getByText('NEXT-CODE',{exact:true})).toBeVisible();await host.releasePoll();await expect(host.panel.getByText('NEXT-CODE',{exact:true})).toBeVisible();await expect(host.panel).not.toContainText('stale-user');
});
test('a stale cancelled start response cannot replace or clear a newer sign-in',async({page})=>{
 const host=await profileAuthFixture(page);host.holdStart();await host.panel.getByRole('button',{name:'Sign in to GitHub',exact:true}).click();await host.panel.getByRole('button',{name:'Cancel sign-in',exact:true}).click();
 await page.route('**/api/github/auth/start',route=>route.fulfill({json:host.flow(2)}));await host.panel.getByRole('button',{name:'Sign in to GitHub',exact:true}).click();await expect(host.panel.getByText('NEXT-CODE',{exact:true})).toBeVisible();await host.releaseStart();await expect.poll(()=>host.actions.some(item=>item.action==='cancel'&&item.payload.flowId===host.flow(1).id)).toBe(true);await expect(host.panel.getByText('NEXT-CODE',{exact:true})).toBeVisible();await expect(host.panel).toContainText('Waiting for GitHub');
});
test('a disconnected project can still sign in through the profile route',async({page})=>{
 const host=await profileAuthFixture(page);await page.route('**/api/projects/project-one/**',route=>route.fulfill({status:400,json:{error:{code:'PROJECT_NOT_CONNECTED',message:'Project folder unavailable'}}}));await page.goto('/shared-panels-check?project=1');await openSurface(page,host.panel,'Pull request');await expect(host.panel.locator('.connect-folder-notice[role="note"]')).toHaveText("This thread can't connect a folder once it has started.");await expect(host.panel.locator('.error-text[role="status"]')).toHaveCount(0);await host.panel.getByRole('button',{name:'Sign in to GitHub',exact:true}).click();await expect(host.panel.getByText('ABCD-EFGH',{exact:true})).toBeVisible();expect(host.actions.find(item=>item.action==='start')?.payload).toEqual({});
});
test('every project view of a side chat uses the working copy of its parent',async({page})=>{
 const panel=page.getByRole('complementary',{name:'Workspace panel'}),owners={project:new Set<string|null>(),terminal:new Set<string>()};
 await page.route('**/api/projects/project-one/**',route=>{const request=route.request();if(request.method()==='GET')owners.project.add(new URL(request.url()).searchParams.get('threadId'));return route.fulfill({status:400,json:{error:{code:'PROJECT_NOT_CONNECTED',message:'Synthetic.'}}});});
 await page.route('**/api/terminals**',route=>{owners.terminal.add(route.request().postDataJSON().threadId);return route.fulfill({status:400,json:{error:{code:'PROJECT_NOT_CONNECTED',message:'Synthetic.'}}});});
 await page.goto('/shared-panels-check?project=1&side=1');
 for(const label of ['Terminal','Files','Diff','Pull request']){await openSurface(page,panel,label);await expect(panel.locator('.connect-folder-notice').first()).toBeVisible();}
 expect([...owners.project]).toEqual(['parent-thread']);expect([...owners.terminal]).toEqual(['parent-thread']);
});
test('a started thread shows an inert connect-folder note instead of the dead-end CTA on gated surfaces',async({page})=>{
 const host=await profileAuthFixture(page);
 await page.route('**/api/projects/project-one/**',route=>route.fulfill({status:400,json:{error:{code:'PROJECT_NOT_CONNECTED',message:'Connect this project to a local folder.'}}}));
 await page.route('**/api/terminals**',route=>route.fulfill({status:400,json:{error:{code:'PROJECT_NOT_CONNECTED',message:'Connect this project to a local folder.'}}}));
 await page.evaluate(()=>localStorage.setItem('harness:shell-layout:v1',JSON.stringify({rightPanelWidth:320,activeTab:'artifact',openTabs:['artifact']})));
 await page.goto('/shared-panels-check?project=1');
 for(const label of ['Terminal','Files','Diff','Pull request']){
  await openSurface(page,host.panel,label);
  await expect(host.panel.locator('.connect-folder-notice[role="note"]')).toHaveText("This thread can't connect a folder once it has started.");
  await expect(host.panel.getByRole('button',{name:'Choose a project folder',exact:true})).toHaveCount(0);
  await expect(host.panel.locator('.error-text')).toHaveCount(0);
 }
 await openSurface(page,host.panel,'Files');await expect(host.panel.getByRole('combobox',{name:'Granted resource'})).toBeVisible();
 await openSurface(page,host.panel,'Diff');
 await expect(host.panel.locator('.connect-folder-notice[role="note"]')).toHaveText("This thread can't connect a folder once it has started.");
 await host.panel.getByRole('tab',{name:'Git history',exact:true}).click();
 await expect(host.panel.locator('.connect-folder-notice[role="note"]:visible')).toHaveText("This thread can't connect a folder once it has started.");
 const notice=host.panel.locator('.connect-folder-notice[role="note"]:visible');
 expect(await notice.evaluate(element=>{const style=getComputedStyle(element);return{padding:style.padding,gap:style.gap,fontSize:style.fontSize,cursor:style.cursor};})).toEqual({padding:'6px 10px',gap:'8px',fontSize:'12px',cursor:'default'});
 await notice.hover();await expect.poll(()=>notice.evaluate(element=>getComputedStyle(element).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
 expect(await notice.evaluate(element=>element.tabIndex)).toBe(-1);
 expect(await notice.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
 expect(await page.getByRole('status',{name:'Connect requests'}).count()).toBe(0);
});
test('an unstarted thread keeps the working connect-folder action',async({page})=>{
 const host=await profileAuthFixture(page);
 await page.route('**/api/projects/project-one/**',route=>route.fulfill({status:400,json:{error:{code:'PROJECT_NOT_CONNECTED',message:'Connect this project to a local folder.'}}}));
 await page.goto('/shared-panels-check?project=1&unstarted=1');
 await openSurface(page,host.panel,'Diff');
 const notice=host.panel.getByRole('button',{name:'Choose a project folder',exact:true});
 await expect(notice).toBeVisible();
 await notice.focus();await page.keyboard.press('Enter');await expect(page.getByRole('status',{name:'Connect requests'})).toContainText('1');
 await notice.click();await expect(page.getByRole('status',{name:'Connect requests'})).toContainText('2');
});
test('invalid profile sign-in responses show one actionable error and never expose an arbitrary opener',async({page})=>{
 const host=await profileAuthFixture(page);await page.route('**/api/github/auth/start',route=>route.fulfill({json:{...host.flow(1),url:'https://evil.example/device'}}));await host.panel.getByRole('button',{name:'Sign in to GitHub',exact:true}).click();await expect(host.panel.locator('.error-text[role="status"]')).toHaveText('GitHub returned an invalid sign-in response. Start a new sign-in.');await expect(host.panel.locator('a[href="https://evil.example/device"]')).toHaveCount(0);
});

test('profile sign-in wraps within narrow tools in both themes and keeps keyboard actions reachable',async({page})=>{
 const host=await profileAuthFixture(page);await host.panel.getByRole('button',{name:'Sign in to GitHub',exact:true}).focus();await page.keyboard.press('Enter');await expect(host.panel.getByText('ABCD-EFGH',{exact:true})).toBeVisible();const leaf=host.panel.getByRole('region',{name:'GitHub sign-in',exact:true});
 for(const theme of ['light','dark'])for(const width of [240,400]){
  await page.evaluate(({theme,width})=>{document.documentElement.dataset.theme=theme;(document.querySelector('.github-sign-in') as HTMLElement).style.width=width+'px';},{theme,width});
  expect(await leaf.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);const bounds=await leaf.boundingBox();expect(bounds).not.toBeNull();
  for(const control of await leaf.locator('button,a').all()){const rect=await control.boundingBox();expect(rect!.x).toBeGreaterThanOrEqual(bounds!.x+12);expect(rect!.x+rect!.width).toBeLessThanOrEqual(bounds!.x+bounds!.width-12);}
  if(process.env.AUTH_EVIDENCE_DIR)await leaf.screenshot({path:process.env.AUTH_EVIDENCE_DIR+`/sign-in-${theme}-${width}.png`});
 }
});

for(const outcome of ['success','failure'] as const)test(`retained profile sign-in reactivates after cancellation ${outcome}`,async({page})=>{
 await profileAuthFixture(page);await page.goto('/shared-panels-check?auth-retained=1');
 const cancellations:Route[]=[];await page.route('**/api/github/auth/cancel',route=>{cancellations.push(route);});
 const leaf=page.getByRole('region',{name:'GitHub sign-in',exact:true});
 await leaf.getByRole('button',{name:'Sign in to GitHub',exact:true}).click();await expect(leaf.getByText('ABCD-EFGH',{exact:true})).toBeVisible();
 await leaf.getByRole('button',{name:'Cancel sign-in',exact:true}).click();await expect.poll(()=>cancellations.length).toBe(1);
 await page.getByRole('button',{name:'Toggle sign-in active'}).click();await expect.poll(()=>cancellations.length).toBe(2);
 for(const route of cancellations)await route.fulfill(outcome==='success'?{json:{status:'cancelled'}}:{status:503,json:{error:{code:'UNAVAILABLE',message:'Cancellation unavailable'}}});
 await page.getByRole('button',{name:'Toggle sign-in active'}).click();
 if(outcome==='failure'){
  await expect(leaf.getByRole('button',{name:'Retry cancellation',exact:true})).toBeEnabled();
  await expect(leaf.getByRole('button',{name:'Sign in to GitHub',exact:true})).toBeDisabled();
  await page.route('**/api/github/auth/cancel',route=>route.fulfill({json:{status:'cancelled'}}));
  await leaf.getByRole('button',{name:'Retry cancellation',exact:true}).click();
 }
 await expect(leaf.getByRole('button',{name:'Sign in to GitHub',exact:true})).toBeEnabled();
 await expect(leaf).not.toContainText('Cancelling sign-in');
});

test('profile cancellation reports sign-in completion when the host commit already won',async({page})=>{
 const host=await profileAuthFixture(page);host.holdPoll();await host.panel.getByRole('button',{name:'Sign in to GitHub',exact:true}).click();await expect.poll(()=>host.actions.some(item=>item.action==='poll')).toBe(true);await page.route('**/api/github/auth/cancel',route=>route.fulfill({json:{status:'authenticated',login:'completed-user'}}));await host.panel.getByRole('button',{name:'Cancel sign-in',exact:true}).click();await expect(host.panel).toContainText('Sign-in completed as completed-user before cancellation.');await host.releasePoll();await expect(host.panel).not.toContainText('stale-user');await expect(host.panel).not.toContainText('Sign-in cancelled');
});

test('Add surface distinguishes open tabs from the Usage dialog action', async ({page}) => {
 const panel=page.getByRole('complementary',{name:'Workspace panel',exact:true});
 await panel.getByRole('button',{name:'Add surface',exact:true}).click();
 const menu=page.getByRole('menu');
 await expect(menu.getByRole('menuitemcheckbox')).toHaveCount(9);
 await expect(menu.getByRole('menuitem',{name:'Usage (dialog)',exact:true})).toHaveAttribute('title','Opens the Usage dialog');
 const device=menu.getByRole('menuitem',{name:'Device',exact:true});
 await expect(device).toHaveAttribute('aria-disabled','true');
 await expect(device).toHaveAttribute('title','Phone and device automation is not connected.');
 await expect(device).toContainText('Phone and device automation is not connected.');
 const terminal=menu.getByRole('menuitemcheckbox',{name:'Terminal',exact:true});
 await expect(terminal).toHaveAttribute('aria-checked','false');
 await terminal.click();
 const opened=panel.getByRole('tab',{name:'Terminal',exact:true});
 await expect(opened).toHaveAttribute('aria-selected','true');
 await expect(opened).toBeFocused();
 await expect(opened).toHaveAttribute('title','Terminal');
 await expect(opened).toHaveAttribute('aria-description','Terminal tab. Press Delete to close');
 await expect(panel.getByRole('button',{name:'Close Terminal tab',exact:true})).toHaveAttribute('title','Close Terminal tab');
 await panel.getByRole('tab',{name:'Artifact',exact:true}).click();
 await panel.getByRole('button',{name:'Add surface',exact:true}).click();
 await expect(menu.locator('[role="menuitemcheckbox"][title="Already open. Switches to its tab"]')).toHaveCount(0);
 const openTerminal=menu.locator('[role="menuitemcheckbox"][title="Switch to this view"]').filter({hasText:'Terminal'});
 await expect(openTerminal).toHaveAttribute('aria-checked','false');
 await expect(menu.locator('[role="menuitemcheckbox"]').filter({hasText:'Terminal'})).toHaveCount(1);
 await openTerminal.focus();
 await openTerminal.press('Enter');
 const tab=panel.getByRole('tab',{name:'Terminal',exact:true});
 await expect(tab).toHaveCount(1);
 await expect(tab).toHaveAttribute('aria-selected','true');
 await expect(tab).toBeFocused();
 await page.keyboard.press('Delete');
 await expect(tab).toHaveCount(0);
 await expect(panel.getByRole('tab',{name:'Artifact',exact:true})).toBeFocused();
});

test('workspace view overflow exposes scroll controls, wheel conversion and enumerated open views',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.evaluate(()=>localStorage.setItem('harness:shell-layout:v1',JSON.stringify({rightPanelWidth:320,activeTab:'artifact',openTabs:['artifact','terminal','plan','diff','files','pull-request','linked-pull-requests','notes','output']})));
 await page.reload();
 const panel=page.getByRole('complementary',{name:'Workspace panel',exact:true});
 await page.addStyleTag({url:'/src/shell.css?direct'});
 await panel.evaluate(node=>(node as HTMLElement).style.setProperty('--right-panel-width','320px'));
 await expect.poll(async()=>Math.round((await panel.boundingBox())!.width)).toBe(320);
 const strip=panel.getByRole('tablist',{name:'Workspace views',exact:true});
 await expect(strip).toBeVisible();
 const back=panel.getByRole('button',{name:'Scroll workspace views backward',exact:true});
 const forward=panel.getByRole('button',{name:'Scroll workspace views forward',exact:true});
 await expect(back).toHaveCount(0);
 await expect(forward).toBeVisible();
 await expect(forward).toHaveAttribute('tabindex','-1');
 const initial=await strip.evaluate(element=>element.scrollLeft);
 await forward.click();
 await expect.poll(()=>strip.evaluate(element=>element.scrollLeft)).toBeGreaterThan(initial);
 await expect(back).toBeVisible();
 expect(await forward.evaluate(element=>getComputedStyle(element).transitionProperty)).toBe('none');
 const scrolled=await strip.evaluate(element=>element.scrollLeft);
 await back.click();
 await expect.poll(()=>strip.evaluate(element=>element.scrollLeft)).toBeLessThan(scrolled);
 await forward.click();
 await expect.poll(()=>strip.evaluate(element=>element.scrollLeft)).toBeGreaterThan(0);
 const box=await strip.boundingBox();
 if(!box)throw new Error('workspace tab strip has no box');
 const wheeled=await strip.evaluate(element=>element.scrollLeft);
 await strip.hover();
 await page.mouse.wheel(0,120);
 await expect.poll(()=>strip.evaluate(element=>element.scrollLeft)).toBeGreaterThan(wheeled);
 await panel.getByRole('button',{name:'Add surface',exact:true}).click();
 const menu=page.getByRole('menu');
 const openHeading=menu.getByRole('menuitem',{name:'Open views',exact:true});
 await expect(openHeading).toHaveAttribute('aria-disabled','true');
 await expect(openHeading).toHaveCSS('font-size','11px');
 const names=await menu.getByRole('menuitemcheckbox').allTextContents();
 expect(names.slice(0,9)).toEqual(['Artifact','Terminal','Plan','Diff','Files','Pull request','Linked pull requests','Memory','Executor output']);
 await expect(menu.locator('[role="menuitemcheckbox"][title="Current view"]')).toHaveCount(1);
 await expect(menu.getByRole('menuitem',{name:'All surfaces open',exact:true})).toHaveAttribute('aria-disabled','true');
 expect(names.filter(name=>name==='Files')).toHaveLength(1);
 await menu.locator('[role="menuitemcheckbox"][title="Switch to this view"]').filter({hasText:'Files'}).click();
 await expect(panel.getByRole('tab',{name:'Files',exact:true})).toHaveAttribute('aria-selected','true');
});

test('the selected Workspace tab owns the only rendered tabpanel', async ({page}) => {
  const panel = page.getByRole('complementary', {name: 'Workspace panel', exact: true});
  await openSurface(page, panel, 'Terminal');
  await openSurface(page, panel, 'Files');
  for (const [label, id] of [['Artifact','artifact'], ['Terminal','terminal'], ['Files','files']]) {
    const tab = panel.getByRole('tab', {name: label, exact: true});
    await tab.click();
    await expect(panel.getByRole('tablist').locator('[role=tab][aria-controls]')).toHaveCount(1);
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(tab).toHaveAttribute('aria-controls', 'workspace-view-' + id);
    await expect(panel.getByRole('tabpanel')).toHaveAttribute('id', 'workspace-view-' + id);
    await expect(panel.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'workspace-tab-' + id);
  }
});

test('a tracked-file discard asks once and posts the exact path',async({page})=>{
 const{panel,actions}=await pullRequestFixture(page,{kind:'diff',dirty:true});
 const row=panel.locator('.live-change-list li',{hasText:'source.ts'});
 const discard=row.getByRole('button',{name:'Discard changes to source.ts'});
 await expect(discard).toBeEnabled();await discard.click();
 const dialog=page.getByRole('dialog',{name:'Discard changes'});
 await expect(dialog).toBeVisible();
 await expect(dialog).toContainText("Restore this file to the last commit (aaaaaaa). Your edits to it can't be undone.");
 await expect(dialog.getByRole('button',{name:'Cancel',exact:true})).toBeFocused();
 await dialog.getByRole('button',{name:'Discard changes',exact:true}).click();
 await expect.poll(()=>actions.filter(action=>action.type==='discard').length).toBe(1);
 expect(actions.at(-1)!.payload).toMatchObject({paths:['source.ts'],expectedHead:'a'.repeat(40),revision:'c'.repeat(64)});
});
test('a failed discard keeps the dialog open with the server message',async({page})=>{
 const{panel,actions}=await pullRequestFixture(page,{kind:'diff',dirty:true});
 await page.route('**/api/projects/project-one/actions',async route=>{actions.push(route.request().postDataJSON());await route.fulfill({status:409,json:{state:'uncertain',error:{code:'ACTION_UNCERTAIN',message:'The outcome is uncertain. Inspect the original action before retrying.'}}});});
 const row=panel.locator('.live-change-list li',{hasText:'source.ts'});
 await row.getByRole('button',{name:'Discard changes to source.ts'}).click();
 const dialog=page.getByRole('dialog',{name:'Discard changes'});
 await dialog.getByRole('button',{name:'Discard changes',exact:true}).click();
 await expect(dialog.getByRole('alert')).toContainText('uncertain');
 await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'Discard changes'})).toHaveCount(0);
});
test('a new file discard offers the Recycle Bin copy',async({page})=>{
 const{panel,actions}=await pullRequestFixture(page,{kind:'diff',dirty:true,files:[{path:'notes.txt',index:'?',worktree:'?',staged:false,untracked:true,binary:false,added:0,removed:0}]});
 const row=panel.locator('.live-change-list li',{hasText:'notes.txt'});
 await row.getByRole('button',{name:'Discard changes to notes.txt'}).click();
 const dialog=page.getByRole('dialog',{name:'Discard changes'});
 await expect(dialog).toContainText('Move this new file to the Recycle Bin.');
 await dialog.getByRole('button',{name:'Move to Recycle Bin',exact:true}).click();
 await expect.poll(()=>actions.filter(action=>action.type==='discard').length).toBe(1);
 expect(actions.at(-1)!.payload.paths).toEqual(['notes.txt']);
});
test('a rename discard explains the restore plus bin',async({page})=>{
 const{panel}=await pullRequestFixture(page,{kind:'diff',dirty:true,files:[{path:'renamed.ts',oldPath:'one.ts',index:' ',worktree:'R',staged:false,untracked:false,binary:false,added:0,removed:0}]});
 const row=panel.locator('.live-change-list li',{hasText:'renamed.ts'});
 await row.getByRole('button',{name:'Discard changes to renamed.ts'}).click();
 const dialog=page.getByRole('dialog',{name:'Discard changes'});
 await expect(dialog).toContainText('Undo the rename: restore one.ts and move renamed.ts to the Recycle Bin.');
});
test('an active run disables discard with the stop-first hint',async({page})=>{
 const{panel,actions}=await pullRequestFixture(page,{kind:'diff',dirty:true,runActive:true});
 const discard=panel.getByRole('button',{name:'Discard changes to source.ts'});
 await expect(discard).toBeDisabled();
 await expect(discard).toHaveAttribute('title','Stop the run to discard files.');
 expect(actions).toHaveLength(0);
});
test('the checkpoint-enabled dialog promises a saved checkpoint first',async({page})=>{
 await page.route('**/api/projects/project-one/checkpoints/capability?*',route=>route.fulfill({json:{available:true,restore:false,owner:{projectId:'project-one',threadId:'task-thread',workingCopyId:'copy',binding:'b'.repeat(64)}}}));
 const{panel}=await pullRequestFixture(page,{kind:'diff',dirty:true});
 const row=panel.locator('.live-change-list li',{hasText:'source.ts'});
 await row.getByRole('button',{name:'Discard changes to source.ts'}).click();
 const dialog=page.getByRole('dialog',{name:'Discard changes'});
 await expect(dialog).toContainText('checkpoint of the current file is saved first');
});
