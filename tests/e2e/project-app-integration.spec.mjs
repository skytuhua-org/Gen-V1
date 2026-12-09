import {test,expect} from '@playwright/test';
import {taskFixture,serveTaskFixture,serveTaskSplitLayout} from './task-interface-fixture.ts';
const p={id:'project-a',name:'Alpha',authority:{kind:'local'},rootPath:'C:/Synthetic/Alpha',createdAt:'2026-01-01T00:00:00.000Z'};
const expectSelectedThread=async(page,title)=>{
  await expect(page.getByRole('button',{name:`Move or detach ${title}`,exact:true})).toBeVisible();
};
async function host(page,empty=false){
  const s=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Synthetic project flow'}}}});
  s.artifacts=[];s.data=[];s.messages=[];s.userStates=[];
  s.threads[0].projectId=p.id;s.threads[0].projectName=p.name;
  if(empty){s.threads=[];s.activeThreadId=null;}
  const h=await serveTaskFixture(page,s);
  await serveTaskSplitLayout(page);
  const workspace={state:{version:1,revision:1,activeCanvasId:'main',canvases:[{id:'main',version:1,name:'Workspace',preset:'workspace',viewport:{x:0,y:0,zoom:1},panels:[],filter:'all',projectIds:[]}],disabledKinds:[],integrations:{},profiles:[]},projects:[p,{...p,id:'project-b',name:'Beta',rootPath:'C:/Synthetic/Beta'}]};
  await page.route('**/api/workspace',r=>r.fulfill({json:workspace}));
  await page.route('**/api/workspace/commands',r=>{const c=r.request().postDataJSON();h.commands.push(c);if(c.type==='workspace.project.connect'){const connected={id:'project-'+String(c.payload.name).toLowerCase().replace(/[^a-z0-9]+/g,'-'),name:c.payload.name,authority:{kind:'local'},rootPath:c.payload.path,createdAt:p.createdAt};workspace.projects=[...workspace.projects,connected];workspace.state={...workspace.state,revision:workspace.state.revision+1};return r.fulfill({json:{commandId:c.id,eventSeq:s.seq,result:{...workspace,connectedProjectId:connected.id}}});}return r.fulfill({json:{commandId:c.id,eventSeq:s.seq,result:workspace}});});
  await page.route('**/api/commands',async r=>{const c=r.request().postDataJSON();h.commands.push(c);let result={};
    if(c.type==='thread.create'){const project=workspace.projects.find(item=>item.id===c.payload.projectId);result={id:'created-'+h.commands.length,title:'New thread',status:'ready',epoch:0,runId:null,modelId:null,sessionPath:null,createdAt:p.createdAt,updatedAt:p.createdAt,...(project?{projectId:project.id,projectName:project.name}:{})};s.threads.push(result);s.activeThreadId=result.id;}
    if(c.type==='settings.update')s.settings.preferences={...s.settings.preferences,...c.payload.preferences};
    s.seq++;return r.fulfill({json:{commandId:c.id,seq:s.seq,result}});
  });
  await page.goto('/');await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeVisible({timeout:15000});return h;
}
test('actual App New thread and shortcut open selection before create, cancel preserves source draft',async({page})=>{
 const h=await host(page);const draft=page.getByRole('textbox',{name:'Message',exact:true});await draft.fill('Keep existing source draft');
 await page.getByRole('button',{name:'New thread',exact:true}).click();await expect(page.getByRole('dialog',{name:'Select project'})).toBeVisible();
 expect(h.commands.filter(c=>c.type==='thread.create')).toHaveLength(0);await page.keyboard.press('Escape');await expect(draft).toHaveValue('Keep existing source draft');
 await page.keyboard.press('Control+Shift+O');await expect(page.getByRole('dialog',{name:'Select project'})).toBeVisible();await page.keyboard.press('Escape');
 expect(h.commands.filter(c=>c.type==='thread.create')).toHaveLength(0);
});
test('actual App creates with canonical selected project and retains the source conversation',async({page})=>{
 const h=await host(page);await page.getByRole('textbox',{name:'Message',exact:true}).fill('Original source');
 await page.getByRole('button',{name:'New thread',exact:true}).click();await page.getByRole('option',{name:'Alpha',exact:true}).click();
 await expect.poll(()=>h.commands.find(c=>c.type==='thread.create')?.payload).toEqual({projectId:'project-a'});
 expect(h.snapshot.threads[0].sessionPath).toBe('fixture');expect(h.snapshot.threads[0].projectId).toBe('project-a');
 await expect(page.getByRole('dialog',{name:'Select project'})).toHaveCount(0);
});
test('actual App empty composer project cancellation and Add project never create orphan threads',async({page})=>{
 const h=await host(page,true);const draft=page.getByRole('textbox',{name:'Message',exact:true});await draft.fill('Unowned draft stays safe');
 await page.getByRole('button',{name:'Select project',exact:true}).click();await expect(page.getByRole('dialog',{name:'Select project'})).toBeVisible();
 await page.keyboard.press('Escape');expect(h.commands.filter(c=>c.type==='thread.create')).toHaveLength(0);await expect(draft).toHaveValue('Unowned draft stays safe');
 await page.getByRole('button',{name:'New thread',exact:true}).click();await page.getByRole('button',{name:'Add project',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'Connect project',exact:true})).toBeVisible();expect(h.commands.filter(c=>c.type==='thread.create')).toHaveLength(0);
 await page.getByRole('button',{name:'Cancel',exact:true}).click();await expect(page.getByRole('dialog',{name:'Select project'})).toBeVisible();
});
test('actual App chosen project migrates a new-composer draft only after confirmation',async({page})=>{
 const h=await host(page,true);await page.getByRole('textbox',{name:'Message',exact:true}).fill('Transfer after confirmation');
 await page.getByRole('button',{name:'Select project',exact:true}).click();await page.getByRole('option',{name:'Alpha',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'Select project'})).toHaveCount(0);await expect(page.getByRole('textbox',{name:'Message',exact:true})).toHaveValue('Transfer after confirmation');
 expect(h.commands.filter(c=>c.type==='thread.create')).toHaveLength(1);
});

test('actual App started conversation keeps its owner and draft when another project creates a new chat',async({page})=>{
 const h=await host(page);
 await page.getByRole('button',{name:'Source-bound task fixture Ready',exact:true}).click();
 await expectSelectedThread(page,'Source-bound task fixture');
 await expect(page.getByRole('button',{name:'Select project',exact:true})).toContainText('Alpha');
 await page.getByRole('textbox',{name:'Message',exact:true}).fill('Keep this started draft');
 await page.getByRole('button',{name:'Select project',exact:true}).click();await page.getByRole('option',{name:'Beta',exact:true}).click();
 await expect.poll(()=>h.commands.find(c=>c.type==='thread.create')?.payload).toEqual({projectId:'project-b'});
 expect(h.snapshot.threads[0].projectId).toBe('project-a');expect(h.snapshot.threads[0].sessionPath).toBe('fixture');
 expect(h.commands.filter(c=>c.type==='workspace.project.connect')).toHaveLength(0);
 await page.getByRole('button',{name:/Source-bound task fixture/}).first().click();await expect(page.getByRole('textbox',{name:'Message',exact:true})).toHaveValue('Keep this started draft');
});
test('actual App Add project submits the existing connection command without a premature thread',async({page})=>{
 const h=await host(page,true);await page.getByRole('button',{name:'New thread',exact:true}).click();await page.getByRole('button',{name:'Add project',exact:true}).click();
 await page.getByLabel('Project name',{exact:true}).fill('Gamma');await page.getByLabel('Local folder',{exact:true}).fill('C:/Synthetic/Gamma');
 expect(h.commands.filter(c=>c.type==='thread.create')).toHaveLength(0);
 await page.getByRole('dialog',{name:'Connect project',exact:true}).getByRole('button',{name:'Connect project',exact:true}).click();
 await expect.poll(()=>h.commands.find(c=>c.type==='workspace.project.connect')?.payload).toEqual({name:'Gamma',path:'C:/Synthetic/Gamma',baseRevision:1});
 await expect.poll(()=>h.commands.filter(c=>c.type==='thread.create').length).toBe(1);
 expect(h.commands.find(c=>c.type==='thread.create')?.payload).toEqual({projectId:'project-gamma'});
 await expect(page.getByRole('dialog',{name:'Connect project',exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Select project',exact:true})).toContainText('Gamma');
});

test('actual App No project creates an unbound personal thread explicitly',async({page})=>{
 const h=await host(page);await page.getByRole('button',{name:'New thread',exact:true}).click();await page.getByRole('option',{name:'No project',exact:true}).click();
 await expect.poll(()=>h.commands.find(c=>c.type==='thread.create')?.payload).toEqual({});
 expect(h.snapshot.threads.at(-1).projectId).toBeUndefined();
});
test('actual App color save merges current profile overrides and sends validated preferences',async({page})=>{
 const h=await host(page);h.snapshot.settings.preferences={projectColors:{'["local","other"]':'#4F6EFF'}};await h.publish();
 await page.getByRole('button',{name:'Select project',exact:true}).click();
 await page.getByRole('combobox',{name:'Search projects',exact:true}).press('ArrowDown');
 await page.getByRole('button',{name:'Change color for Alpha',exact:true}).click();
 await page.getByRole('textbox',{name:'Custom color'}).fill('#123abc');await page.getByRole('button',{name:'Save color',exact:true}).click();
 await expect.poll(()=>h.commands.find(c=>c.type==='settings.update')?.payload).toEqual({preferences:{projectColors:{'["local","other"]':'#4F6EFF','["local","project-a"]':'#123abc'}}});
 expect(h.commands.filter(c=>c.type==='thread.create')).toHaveLength(0);
});


test('blocking project connection reserves the native caption at short height',async({page})=>{
 await host(page,true);await page.setViewportSize({width:800,height:260});
 await page.evaluate(()=>document.documentElement.dataset.nativeTitlebar='true');
 await page.getByRole('button',{name:'New thread',exact:true}).click();await page.getByRole('button',{name:'Add project',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Connect project',exact:true});await expect(dialog).toBeVisible();
 const samples=await dialog.evaluate(async node=>{const rows=[],end=performance.now()+260;do{const r=node.getBoundingClientRect();rows.push({top:r.top,bottom:r.bottom,left:r.left,right:r.right});await new Promise(requestAnimationFrame);}while(performance.now()<end);return rows;});
 expect(samples.every(row=>row.top>=49.5&&row.bottom<=252.5&&row.left>=7.5&&row.right<=792.5)).toBe(true);
 expect(await dialog.evaluate(node=>node.contains(document.activeElement))).toBe(true);
 await page.keyboard.press('Escape');await expect(page.getByRole('dialog',{name:'Select project'})).toBeVisible();
});

test('project tools Undo last commit confirms the reviewed subject and restores the draft',async({page})=>{
 await host(page);
 const tip='a'.repeat(40),parent='b'.repeat(40),rev='c'.repeat(64);
 await page.route('**/api/projects/project-a/context?*',route=>route.fulfill({json:{project:p,threadId:'task-thread',threadRevision:'1',machineName:'Fixture',editor:{available:false,label:'Editor'},branch:'gen/main',head:tip,revision:rev,changes:{added:1,removed:0,files:1},lineage:[],scripts:[],capabilities:{git:true,gitWrite:true,untrackedIncluded:false,terminal:false,pullRequests:true},undo:{eligible:true,head:tip,branch:'gen/main',subject:'Undoable subject'}}}));
 const actions=[];
 await page.route('**/api/projects/project-a/actions',route=>{const body=route.request().postDataJSON();actions.push(body);return route.fulfill({json:{commandId:body.id,result:{undoneHead:tip,head:parent,message:'Undoable subject\n\nRestored body.'}}});});
 await page.goto('/');
 await page.getByRole('button',{name:'Source-bound task fixture Ready',exact:true}).click();
 await expectSelectedThread(page,'Source-bound task fixture');
 await page.getByRole('button',{name:'Expand Project overview',exact:true}).click();
 const card=page.locator('.project-context-card');
 await expect(card.getByText('Project tools')).toBeVisible({timeout:15000});
 await card.getByText('Project tools').click();
 await card.getByRole('button',{name:'Commit',exact:true}).click();
 const undo=card.locator('.project-undo-button');
 await expect(undo).toBeEnabled();await undo.click();
 const dialog=page.getByRole('dialog',{name:'Undo last commit?'});
 await expect(dialog).toBeVisible();await expect(dialog).toContainText('Undoable subject');await expect(dialog).toContainText('aaaaaaaa');
 await dialog.getByRole('button',{name:'Cancel'}).click();await expect(dialog).not.toBeVisible();expect(actions).toHaveLength(0);
 await undo.click();await dialog.getByRole('button',{name:'Undo last commit'}).click();
 await expect.poll(()=>actions.map(action=>action.type)).toEqual(['undo']);
 expect(actions[0].payload).toEqual({expectedHead:tip,revision:rev});
 await expect(card.getByRole('textbox',{name:'Commit message'})).toHaveValue('Undoable subject\n\nRestored body.');
 await expect(card.getByText('Commit undone. Changes are staged.')).toBeVisible();
});
test('a stored script click keeps the captured epoch and operation ID through auth retry and never replays across thread changes', async ({ page }) => {
  const h = await host(page);
  const threadA = h.snapshot.threads[0];
  const threadB = { ...threadA, id: 'script-evidence-thread-b', title: 'Second script evidence conversation' };
  h.snapshot.threads.push(threadB);
  const scriptA = { id: 'script-a', name: 'First stored script', command: 'synthetic-display-sentinel-a' };
  const scriptB = { id: 'script-b', name: 'Second stored script', command: 'synthetic-display-sentinel-b' };
  await page.route('**/api/projects/project-a/context?*', route => {
    const threadId = new URL(route.request().url()).searchParams.get('threadId');
    return route.fulfill({ json: {
      project: p, threadId, threadRevision: '1', machineName: 'Fixture',
      editor: { available: false, label: 'Editor' }, branch: null, head: null, revision: 'c'.repeat(64),
      changes: { added: 0, removed: 0, files: 0 }, lineage: [],
      scripts: threadId === threadA.id ? [scriptA] : threadId === threadB.id ? [scriptB] : [],
      capabilities: { git: false, gitWrite: false, untrackedIncluded: false, terminal: true, pullRequests: false },
    } });
  });
  const actions = [];
  let finish;
  const held = new Promise(resolve => { finish = resolve; });
  await page.route('**/api/projects/*/actions', async route => {
    const request = route.request();
    const body = request.postDataJSON();
    actions.push({ body, path: new URL(request.url()).pathname, method: request.method(), csrf: request.headers()['x-harness-csrf'] });
    if (actions.length === 1) return route.fulfill({ status: 403, json: { error: { code: 'CSRF_REQUIRED' } } });
    await held;
    return route.fulfill({ json: { id: 'synthetic-terminal', projectId: p.id, threadId: threadA.id } });
  });

  try {
    await page.goto('/');
    const card = page.locator('.project-context-card');
    const openTools = async thread => {
      await page.getByRole('button', { name: `${thread.title} Ready`, exact: true }).click();
      await expectSelectedThread(page, thread.title);
      const overview = page.getByRole('region', { name: 'Project overview window' });
      await expect(overview).toBeVisible();
      const expand = overview.getByRole('button', { name: 'Expand Project overview', exact: true });
      if (await expand.count()) await expand.click();
      await card.getByText('Project tools', { exact: true }).click();
    };
    await openTools(threadA);
    const first = card.getByRole('button', { name: scriptA.name, exact: true });
    await expect(first).toBeEnabled();
    await expect(first).toHaveAttribute('title', scriptA.command);
    expect(actions).toHaveLength(0);
    await first.click();
    await expect.poll(() => actions.length).toBe(2);
    expect(actions[0]).toEqual({
      path: '/api/projects/project-a/actions', method: 'POST', csrf: 'fixture-csrf',
      body: { id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/), type: 'run-script', threadId: threadA.id, payload: { scriptId: scriptA.id, expectedThreadEpoch: threadA.epoch } },
    });

    expect(actions[1]).toEqual(actions[0]);

    await openTools(threadB);
    const second = card.getByRole('button', { name: scriptB.name, exact: true });
    await expect(second).toBeEnabled();
    await expect(first).toHaveCount(0);
    expect(actions).toHaveLength(2);

    const finished = page.waitForResponse(response => new URL(response.url()).pathname === '/api/projects/project-a/actions');
    finish();
    expect((await finished).status()).toBe(200);
    await expect(second).toBeEnabled();
    await openTools(threadA);
    await expect(first).toBeEnabled();
    expect(actions).toHaveLength(2);
  } finally {
    finish();
  }
});

test('shows project connection errors inside the active dialog and lets the user retry',async({page})=>{
 const h=await host(page,true);
 let attempts=0;
 await page.route('**/api/workspace/commands',async route=>{
  if(++attempts===1)return route.fulfill({status:400,json:{error:{code:'INVALID_INPUT',message:'Choose an existing project folder.'}}});
  await route.fallback();
 });
 await page.getByRole('button',{name:'New thread',exact:true}).click();
 await page.getByRole('button',{name:'Add project',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Connect project',exact:true});
 await dialog.getByRole('textbox',{name:'Project name',exact:true}).fill('Gamma');
 const folder=dialog.getByRole('textbox',{name:'Local folder',exact:true});
 await folder.fill('C:/Synthetic/Missing');
 await dialog.getByRole('button',{name:'Connect project',exact:true}).click();
 await expect(dialog.getByRole('alert')).toHaveText("Couldn't connect that folder: Choose an existing project folder.");
 await expect(folder).toHaveValue('C:/Synthetic/Missing');
 await folder.fill('C:/Synthetic/Gamma');
 await dialog.getByRole('button',{name:'Connect project',exact:true}).click();
 await expect(dialog).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Select project',exact:true})).toContainText('Gamma');
 expect(attempts).toBe(2);
 await expect.poll(()=>h.commands.filter(command=>command.type==='thread.create').length).toBe(1);
 expect(h.commands.find(command=>command.type==='thread.create')?.payload).toEqual({projectId:'project-gamma'});
});
