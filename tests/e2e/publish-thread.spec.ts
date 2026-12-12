// Test-only spec: publish review sheet opened from the composer "Create PR"
// chip (workspace.publishV1). Route mocks reuse the task-interface fixture;
// no live git or GitHub is involved.
import {expect,test} from '@playwright/test';
import {taskFixture,serveTaskFixture} from './task-interface-fixture';

const spec={root:'text',elements:{text:{type:'Text',props:{text:'Publish review'}}}};
const head='a'.repeat(40),revision='c'.repeat(64);
const draft={
 version:1,projectId:'project',threadId:'task-thread',
 branch:'gen/publish-review',head,revision,
 base:'main',
 files:[
  {path:'src/alpha.ts',added:12,removed:3,untracked:false},
  {path:'docs/beta.md',added:null,removed:null,untracked:true},
 ],
 commitMessage:'Publish managed workspace changes',
 title:'Publish managed workspace changes',
 body:'Publish the reviewed managed workspace changes.',
};
const operation={
 id:'op-1',owner:{projectId:'project',threadId:'task-thread'},createdAt:'2026-12-06T00:00:00Z',
 request:{id:'op-1',threadId:'task-thread',head,revision,selectedPaths:['src/alpha.ts','docs/beta.md'],commitMessage:draft.commitMessage,title:draft.title,body:draft.body,base:'main'},
 steps:{commit:{state:'confirmed'},push:{state:'confirmed'},pr:{state:'confirmed'},link:{state:'confirmed'}},
 result:{url:'https://github.com/fixture/project/pull/9',number:9,head,repo:'fixture/project'},
};
const models=async(page:import('@playwright/test').Page)=>page.route('**/api/models*',route=>route.fulfill({json:{models:[{id:'test/model',name:'Fixture',provider:'test'}]}}));
const projectContext=async(page:import('@playwright/test').Page)=>page.route('**/api/projects/project/context*',route=>route.fulfill({json:{project:{id:'project',name:'Fixture project',authority:{kind:'local'},createdAt:'2026-11-04T00:00:00Z'},threadId:'task-thread',machineName:'Fixture',editor:{available:false,label:'Editor'},branch:null,head:null,changes:{added:2,removed:1,files:1},lineage:[],scripts:[],capabilities:{git:true,terminal:false,pullRequests:true}}}));
// Routes registered by the caller after this point must win over the fixture
// catch-all, so prepare() never navigates: register publish routes, then open().
const prepare=async(page:import('@playwright/test').Page)=>{
 const snapshot=taskFixture(spec);
 snapshot.threads[0].projectId='project';
 const host=await serveTaskFixture(page,snapshot);
 await models(page);
 await projectContext(page);
 return host;
};
const open=async(page:import('@playwright/test').Page)=>{
 await page.goto('/');
 await expect(page.getByRole('button',{name:'Create PR',exact:true})).toBeVisible({timeout:15000});
};

test('the chip opens the review sheet when publishing is available',async({page})=>{
 await prepare(page);
 await page.route('**/api/projects/project/publish/draft*',route=>route.fulfill({json:draft}));
 await open(page);
 await page.getByRole('button',{name:'Create PR',exact:true}).click();
 const sheet=page.getByRole('dialog',{name:'Review and publish',exact:true});
 await expect(sheet).toBeVisible();
 // Design-spec conformance (1235-publish-design r1): subtitle, count, Cancel, focus.
 await expect(sheet).toContainText('gen/publish-review → main');
 await expect(sheet).toContainText('Files to publish');
 await expect(sheet).toContainText('2 selected');
 await expect(sheet.getByRole('button',{name:'Cancel',exact:true})).toBeVisible();
 await expect(sheet.getByRole('textbox',{name:'Commit message',exact:true})).toBeFocused();
 await expect(sheet.getByRole('textbox',{name:'Title',exact:true})).toHaveValue('Publish managed workspace changes');
 await expect(sheet.getByRole('textbox',{name:'Base branch',exact:true})).toHaveValue('main');
 await expect(sheet.getByRole('checkbox',{name:'Include src/alpha.ts',exact:true})).toBeChecked();
 await expect(sheet.getByRole('checkbox',{name:'Include docs/beta.md',exact:true})).toBeChecked();
 await expect(sheet).toContainText('untracked');
 await expect(sheet.getByRole('button',{name:'Commit, push and open draft PR',exact:true})).toBeVisible();
 // The composer draft is untouched: the review replaced prompt insertion.
 await expect(page.getByRole('textbox',{name:'Message',exact:true})).toHaveValue('');
});

test('the chip inserts the prompt when publishing is disabled',async({page})=>{
 await prepare(page);
 await page.route('**/api/projects/project/publish/draft*',route=>route.fulfill({status:403,json:{error:{code:'CAPABILITY_DENIED',message:'Workspace publishing is disabled.'}}}));
 await open(page);
 const composer=page.getByRole('textbox',{name:'Message',exact:true});
 await composer.fill('Keep my context');
 await page.getByRole('button',{name:'Create PR',exact:true}).click();
 await expect(composer).toHaveValue('Create a pull request for the current changes.\n\nKeep my context');
 await expect(page.getByRole('dialog',{name:'Review and publish',exact:true})).toHaveCount(0);
});

test('excluding a file updates the review list',async({page})=>{
 await prepare(page);
 await page.route('**/api/projects/project/publish/draft*',route=>route.fulfill({json:draft}));
 await open(page);
 await page.getByRole('button',{name:'Create PR',exact:true}).click();
 const sheet=page.getByRole('dialog',{name:'Review and publish',exact:true});
 await sheet.getByRole('checkbox',{name:'Include docs/beta.md',exact:true}).click();
 await expect(sheet.getByRole('checkbox',{name:'Include docs/beta.md',exact:true})).not.toBeChecked();
 await expect(sheet).toContainText('1 file excluded');
 await sheet.getByRole('checkbox',{name:'Include docs/beta.md',exact:true}).click();
 await expect(sheet).not.toContainText('excluded');
});

test('a sign-in requirement renders GitHubSignIn inline',async({page})=>{
 await prepare(page);
 await page.route('**/api/projects/project/publish/draft*',route=>route.fulfill({status:403,json:{error:{code:'GITHUB_AUTH_REQUIRED',message:'GitHub authentication is required.'}}}));
 await open(page);
 await page.getByRole('button',{name:'Create PR',exact:true}).click();
 const sheet=page.getByRole('dialog',{name:'Review and publish',exact:true});
 await expect(sheet).toBeVisible();
 await expect(sheet).toContainText('Sign in to GitHub');
 await expect(page.getByRole('textbox',{name:'Message',exact:true})).toHaveValue('');
});

test('keyboard-only approval posts the reviewed operation',async({page})=>{
 await prepare(page);
 await page.route('**/api/projects/project/publish/draft*',route=>route.fulfill({json:draft}));
 const posts:unknown[]=[];
 await page.route('**/api/projects/project/publish',async route=>{
  if(route.request().method()==='POST'){posts.push(route.request().postDataJSON());return route.fulfill({json:operation});}
  return route.fulfill({json:operation});
 });
 await open(page);
 await page.getByRole('button',{name:'Create PR',exact:true}).click();
 const sheet=page.getByRole('dialog',{name:'Review and publish',exact:true});
 await expect(sheet).toBeVisible();
 const title=sheet.getByRole('textbox',{name:'Title',exact:true});
 await title.focus();
 await page.keyboard.press('Control+a');
 await title.pressSequentially('Reviewed publish');
 const approval=sheet.getByRole('button',{name:'Commit, push and open draft PR',exact:true});
 await approval.focus();
 await expect(approval).toBeFocused();
 await page.keyboard.press('Enter');
 // The step list replaces the form before the server round-trip resolves, so
 // no approve control remains to double-fire.
 await expect(sheet.getByRole('status',{name:'Publish progress',exact:true})).toBeVisible();
 await expect(sheet.getByRole('button',{name:'Commit, push and open draft PR',exact:true})).toHaveCount(0);
 await expect(sheet).toContainText('Commit changes');
 await expect(sheet).toContainText('Push and open draft PR');
 await expect(sheet).toContainText('Link pull request to thread');
 await expect.poll(()=>posts.length).toBe(1);
 const sent=posts[0] as {threadId:string;head:string;revision:string;selectedPaths:string[];title:string;base:string};
 expect(sent.threadId).toBe('task-thread');
 expect(sent.head).toBe(head);
 expect(sent.revision).toBe(revision);
 expect(sent.selectedPaths).toEqual(['src/alpha.ts','docs/beta.md']);
 expect(sent.title).toBe('Reviewed publish');
 expect(sent.base).toBe('main');
 await expect(sheet).toContainText('#9',{timeout:15000});
});

// T07: in-thread pull request card in the composer dock.
const detailsPayload=(rollup:unknown[])=>({item:{number:9,title:'Reviewed publish',isDraft:true,state:'OPEN',headRefOid:head,files:[],statusCheckRollup:rollup},head,revision,canReview:false});
const pass={name:'Linux tests',status:'COMPLETED',conclusion:'SUCCESS'},fail={name:'Windows tests',status:'COMPLETED',conclusion:'FAILURE',detailsUrl:'https://example.test/run/1'};

test('the card shows the published pull request with its check summary after reload',async({page})=>{
 await prepare(page);
 await page.route(/\/api\/projects\/project\/publish\?threadId=/,route=>route.fulfill({json:operation}));
 await page.route('**/api/projects/project/pull-requests/9?*',route=>route.fulfill({json:detailsPayload([pass,fail,{context:'codeql',state:'SUCCESS',targetUrl:'https://example.test/codeql'}])}));
 await open(page);
 const card=page.getByRole('region',{name:'Published pull request',exact:true});
 await expect(card).toBeVisible({timeout:15000});
 await expect(card).toContainText('#9');
 await expect(card).toContainText('Reviewed publish');
 await expect(card).toContainText('Draft');
 await expect(card.getByRole('link',{name:'View on GitHub',exact:true})).toHaveAttribute('href','https://github.com/fixture/project/pull/9');
 await expect(card).toContainText('1 failed');
 await expect(card).toContainText('2 passed');
 await expect(card).not.toContainText('running');
 await expect(card.getByRole('button',{name:'Refresh checks',exact:true})).toBeVisible();
 // Reload: the card returns because the operation record is server-side.
 await page.reload();
 await expect(page.getByRole('region',{name:'Published pull request',exact:true})).toBeVisible({timeout:15000});
});

test('refresh checks reloads the rollup on demand',async({page})=>{
 await prepare(page);
 await page.route(/\/api\/projects\/project\/publish\?threadId=/,route=>route.fulfill({json:operation}));
 let fetches=0;const urls:string[]=[];
 await page.route('**/api/projects/project/pull-requests/9?*',route=>{fetches+=1;urls.push(route.request().url());return route.fulfill({json:detailsPayload(fetches>1?[pass,pass]:[pass,fail])});});
 await open(page);
 const card=page.getByRole('region',{name:'Published pull request',exact:true});
 await expect(card).toContainText('1 failed',{timeout:15000});
 expect(urls.every(url=>!url.includes('refresh=1'))).toBe(true);
 const before=fetches;
 await card.getByRole('button',{name:'Refresh checks',exact:true}).click();
 await expect.poll(()=>fetches).toBeGreaterThan(before);
 await expect(card).toContainText('2 passed');
 // A manual click bypasses the server observation cache; ordinary loads and
 // polling keep the cached path so backoff still protects the provider.
 expect(urls[urls.length-1]).toContain('refresh=1');
});

test('polling never fires while hidden and stops after thirty minutes',async({page})=>{
 await prepare(page);
 await page.clock.install();
 const liveOperation={...operation,createdAt:new Date().toISOString()};
 await page.route(/\/api\/projects\/project\/publish\?threadId=/,route=>route.fulfill({json:liveOperation}));
 let fetches=0;
 await page.route('**/api/projects/project/pull-requests/9?*',route=>{fetches+=1;return route.fulfill({json:detailsPayload([pass])});});
 await open(page);
 await expect(page.getByRole('region',{name:'Published pull request',exact:true})).toBeVisible({timeout:15000});
 const initial=fetches;
 // Hidden window: no polling requests even after several intervals.
 await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});});
 await page.clock.runFor(5*60*1000);
 expect(fetches).toBe(initial);
 // Visible again inside the thirty-minute window: polling resumes.
 await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});});
 await page.clock.runFor(60*1000);
 expect(fetches).toBeGreaterThan(initial);
 const resumed=fetches;
 // Inside the window polling continues; once the window closes it stops entirely.
 await page.clock.runFor(25*60*1000);
 const settled=fetches;
 expect(settled).toBeGreaterThan(resumed);
 await page.clock.runFor(10*60*1000);
 expect(fetches).toBe(settled);
});

test('an uncertain step offers inspection, and continue appears only after resolution',async({page})=>{
 const interrupted={...operation,steps:{commit:{state:'uncertain'},push:{state:'not-started'},pr:{state:'not-started'},link:{state:'not-started'}},result:undefined};
 delete interrupted.result;
 const resolved={...interrupted,steps:{...interrupted.steps,commit:{state:'not-applied'}}};
 const completed={...operation};
 await prepare(page);
 await page.route(/\/api\/projects\/project\/publish\?threadId=/,route=>route.fulfill({json:interrupted}));
 let inspects=0,continues=0;
 await page.route('**/api/projects/project/publish/inspect',route=>{inspects+=1;return route.fulfill({json:resolved});});
 await page.route('**/api/projects/project/publish',route=>{
  if(route.request().method()==='POST'){continues+=1;return route.fulfill({json:completed});}
  return route.fulfill({json:interrupted});
 });
 const details=(checks:unknown[])=>detailsPayload(checks);
 await page.route('**/api/projects/project/pull-requests/9?*',route=>route.fulfill({json:details([pass,pass])}));
 await open(page);
 const card=page.getByRole('region',{name:'Interrupted publish',exact:true});
 await expect(card).toBeVisible({timeout:15000});
 await expect(card).toContainText('Publishing stopped at commit.');
 // Continue is never offered while the step is uncertain.
 await expect(card.getByRole('button',{name:/Continue from/})).toHaveCount(0);
 await card.getByRole('button',{name:'Check what happened',exact:true}).click();
 await expect.poll(()=>inspects).toBe(1);
 // After inspection resolves the predecessor, continue appears — and only then.
 const continueButton=card.getByRole('button',{name:'Continue from commit',exact:true});
 await expect(continueButton).toBeVisible();
 await continueButton.click();
 await expect.poll(()=>continues).toBe(1);
 // The completed operation replaces the recovery shell with the ordinary card.
 await expect(page.getByRole('region',{name:'Published pull request',exact:true})).toBeVisible({timeout:15000});
});

test('a confirmed pull request with an unfinished link step still offers recovery',async({page})=>{
 // The result is written before the final link write: a crash in between leaves
 // PR facts present but the operation unfinished, and recovery must not fall
 // through to the ordinary card.
 const linkInterrupted={...operation,steps:{commit:{state:'confirmed'},push:{state:'confirmed'},pr:{state:'confirmed'},link:{state:'not-started'}}};
 const completed={...operation};
 await prepare(page);
 await page.route(/\/api\/projects\/project\/publish\?threadId=/,route=>route.fulfill({json:linkInterrupted}));
 let continues=0;
 await page.route('**/api/projects/project/publish',route=>{
  if(route.request().method()==='POST'){continues+=1;return route.fulfill({json:completed});}
  return route.fulfill({json:linkInterrupted});
 });
 await open(page);
 const card=page.getByRole('region',{name:'Interrupted publish',exact:true});
 await expect(card).toBeVisible({timeout:15000});
 await expect(card).toContainText('Publishing stopped at link.');
 // The PR facts remain visible inside the recovery shell.
 await expect(card.getByRole('link',{name:/View pull request #9/})).toBeVisible();
 // No uncertain step: continue is offered directly, and completes the link.
 const continueButton=card.getByRole('button',{name:'Continue from link',exact:true});
 await expect(continueButton).toBeVisible();
 await continueButton.click();
 await expect.poll(()=>continues).toBe(1);
 await expect(page.getByRole('region',{name:'Published pull request',exact:true})).toBeVisible({timeout:15000});
});

test('a completed clean-tree publish renders the ordinary card, not recovery',async({page})=>{
 // Clean-tree publishes legitimately skip the commit step (not-applied); that
 // terminal state must not read as incomplete once the link is confirmed.
 const cleanTree={...operation,steps:{commit:{state:'not-applied'},push:{state:'confirmed'},pr:{state:'confirmed'},link:{state:'confirmed'}}};
 await prepare(page);
 await page.route(/\/api\/projects\/project\/publish\?threadId=/,route=>route.fulfill({json:cleanTree}));
 const details=(checks:unknown[])=>detailsPayload(checks);
 await page.route('**/api/projects/project/pull-requests/9?*',route=>route.fulfill({json:details([pass,pass])}));
 await open(page);
 await expect(page.getByRole('region',{name:'Published pull request',exact:true})).toBeVisible({timeout:15000});
 await expect(page.getByRole('region',{name:'Interrupted publish',exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:/Continue from/})).toHaveCount(0);
});
