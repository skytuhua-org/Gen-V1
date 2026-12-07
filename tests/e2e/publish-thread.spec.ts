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
 const sheet=page.getByRole('dialog',{name:'Publish review',exact:true});
 await expect(sheet).toBeVisible();
 await expect(sheet.getByRole('textbox',{name:'Pull request title',exact:true})).toHaveValue('Publish managed workspace changes');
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
 await expect(page.getByRole('dialog',{name:'Publish review',exact:true})).toHaveCount(0);
});

test('excluding a file updates the review list',async({page})=>{
 await prepare(page);
 await page.route('**/api/projects/project/publish/draft*',route=>route.fulfill({json:draft}));
 await open(page);
 await page.getByRole('button',{name:'Create PR',exact:true}).click();
 const sheet=page.getByRole('dialog',{name:'Publish review',exact:true});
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
 const sheet=page.getByRole('dialog',{name:'Publish review',exact:true});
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
 const sheet=page.getByRole('dialog',{name:'Publish review',exact:true});
 await expect(sheet).toBeVisible();
 const title=sheet.getByRole('textbox',{name:'Pull request title',exact:true});
 await title.focus();
 await page.keyboard.press('Control+a');
 await title.pressSequentially('Reviewed publish');
 const approval=sheet.getByRole('button',{name:'Commit, push and open draft PR',exact:true});
 await approval.focus();
 await expect(approval).toBeFocused();
 await page.keyboard.press('Enter');
 await expect.poll(()=>posts.length).toBe(1);
 const sent=posts[0] as {threadId:string;head:string;revision:string;selectedPaths:string[];title:string;base:string};
 expect(sent.threadId).toBe('task-thread');
 expect(sent.head).toBe(head);
 expect(sent.revision).toBe(revision);
 expect(sent.selectedPaths).toEqual(['src/alpha.ts','docs/beta.md']);
 expect(sent.title).toBe('Reviewed publish');
 expect(sent.base).toBe('main');
 await expect(sheet.getByRole('status',{name:'Publish progress',exact:true})).toContainText('confirmed',{timeout:15000});
 await expect(sheet).toContainText('#9',{timeout:15000});
});
