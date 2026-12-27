import {test,expect} from '@playwright/test';
import {openApp,reloadApp,warmApp} from './app-ready';
test.beforeAll(async({browser,baseURL})=>{await warmApp(browser,baseURL);});
import {serveTaskFixture,taskFixture} from './task-interface-fixture';

const fixture=()=>{const snapshot=taskFixture({root:'text',elements:{text:{type:'Text',props:{text:'Review the current changes.'}}}});snapshot.settings.theme='dark';return snapshot;};

for(const policy of ['system','reduced','off'] as const)test(`sidebar keyboard collapse skips travel under ${policy}`,async({page})=>{
 const snapshot=fixture();snapshot.settings.preferences={...snapshot.settings.preferences,motion:policy};
 await serveTaskFixture(page,snapshot);await openApp(page);await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled();
 await expect(page.locator('html')).toHaveAttribute('data-motion',policy);
 await page.evaluate(()=>{
  const animate=Element.prototype.animate,records:Keyframe[][]=[];Object.assign(window,{sidebarMotionRecords:records});
  Element.prototype.animate=function(frames,options){if(this.closest('.sidebar-collapse-overlay'))records.push(frames as Keyframe[]);return animate.call(this,frames,options);};
 });
 const collapse=page.getByRole('button',{name:'Collapse sidebar',exact:true}),open=page.getByRole('button',{name:'Expand sidebar',exact:true});
 await collapse.focus();await collapse.press('Enter');await expect(open).toBeVisible();
 expect(await page.evaluate(()=>(window as unknown as {sidebarMotionRecords:Keyframe[][]}).sidebarMotionRecords.length)).toBe(0);
 await open.click();await expect(collapse).toBeVisible();
 const count=await page.evaluate(()=>(window as unknown as {sidebarMotionRecords:Keyframe[][]}).sidebarMotionRecords.length);expect(count).toBe(policy==='system'?1:0);
 await collapse.focus();await collapse.press('Enter');await expect(page.locator('.sidebar-collapse-overlay')).toHaveCount(0);
});

test('the empty composer is compact, grows for multiline work and keeps its draft',async({page})=>{
 await serveTaskFixture(page,fixture());await openApp(page);const input=page.getByRole('textbox',{name:'Message',exact:true}),composer=page.locator('form.composer');await expect(input).toBeEnabled();
 expect((await composer.boundingBox())!.height).toBeLessThanOrEqual(96);expect((await input.boundingBox())!.height).toBeLessThanOrEqual(32);
 await input.fill('One\nTwo\nThree\nFour\nFive\nSix');expect((await composer.boundingBox())!.height).toBeGreaterThan(150);await reloadApp(page);await expect(input).toHaveValue('One\nTwo\nThree\nFour\nFive\nSix');
 for(const name of ['Add to message','Context usage: not reported','Send message'])await expect(page.getByRole('button',{name,exact:true})).toBeVisible();await expect(page.getByRole('combobox',{name:'Model',exact:true})).toBeVisible();
});
test('desktop navigation becomes inert immediately on collapse and restores on reopen',async({page})=>{
 await serveTaskFixture(page,fixture());await openApp(page);const sidebar=page.getByRole('complementary',{name:'Thread navigation',exact:true});await expect(sidebar).toBeVisible();await page.getByRole('button',{name:'Collapse sidebar',exact:true}).click();
 const collapsed=page.locator('.app-shell > aside.sidebar');await expect(collapsed).toHaveAttribute('inert','');await expect(collapsed).toBeHidden();
 await page.getByRole('button',{name:'Expand sidebar',exact:true}).click();await expect(sidebar).toBeVisible();await expect(sidebar).not.toHaveAttribute('inert','');
});
test('settings opens with bounded motion and reduced motion removes travel',async({page})=>{
 await serveTaskFixture(page,fixture());await openApp(page);
 const dialog=page.locator('dialog.settings-dialog');
 await page.getByRole('button',{name:'Settings',exact:true}).click();await expect(dialog).toBeVisible();await expect(dialog).toHaveAccessibleName('Settings');
 // The declared entrance, not a sampled one: a live animation list empties the moment
 // the entrance finishes, which a loaded runner reaches before this assertion runs.
 const entrance=await dialog.evaluate(node=>{const style=getComputedStyle(node);return {duration:Math.max(...style.transitionDuration.split(',').map(value=>Number.parseFloat(value)||0)),properties:style.transitionProperty.split(',').map(value=>value.trim())};});
 expect(entrance.properties).toEqual(expect.arrayContaining(['opacity','transform']));expect(entrance.duration).toBeGreaterThan(0);expect(entrance.duration).toBeLessThan(.4);
 await page.getByRole('button',{name:'Close dialog',exact:true}).click();await page.emulateMedia({reducedMotion:'reduce'});
 await page.getByRole('button',{name:'Settings',exact:true}).click();await expect(dialog).toBeVisible();
 // Known limit: the app-wide `:root[data-motion]` clamp also yields `transform: none`
 // here, so this half passes even with the dialog's own reduce block removed. It
 // still pins the user-visible outcome; it does not isolate which rule provides it.
 expect(await dialog.evaluate(node=>getComputedStyle(node).transform)).toBe('none');
});
test('navigation shows actual recency without repeating idle status but retains accessible task state',async({page})=>{
 const snapshot=fixture();snapshot.threads[0].updatedAt=new Date(Date.now()-10*60*1000).toISOString();await serveTaskFixture(page,snapshot);await openApp(page);const row=page.locator('.sidebar-thread-row').first();await expect(row.locator('time')).toBeVisible();await expect(row.locator('time')).toHaveAttribute('dateTime',snapshot.threads[0].updatedAt);await expect(row.getByRole('button',{name:'Source-bound task fixture Ready',exact:true})).toBeVisible();expect(await row.locator('.thread-item-state').evaluate(node=>getComputedStyle(node).position)).toBe('absolute');
});

test('completed operation receipts are compact, truthful and retain full evidence on inspection',async({page})=>{
 const snapshot=fixture(),digest='a'.repeat(64);
 snapshot.operations=[{id:'finished',threadId:'task-thread',revision:4,kind:'database.migration',description:`Apply 4 statements and resource version ${digest}`,args:{statements:['alter table projects add archived integer']},resourceIds:['database-one'],preconditions:{sourceSha256:digest},status:'succeeded',approved:true,result:{rowsChanged:12,integrity:'ok'},createdAt:new Date().toISOString()}];
 await serveTaskFixture(page,snapshot);await openApp(page);const receipt=page.getByRole('region',{name:'Operation outcome',exact:true}),summary=receipt.locator('summary').first();
 await expect(summary).toContainText('Succeeded');await expect(summary).toContainText('Apply 4 statements');await expect(receipt.locator('details').first()).not.toHaveAttribute('open','');expect((await receipt.boundingBox())!.height).toBeLessThanOrEqual(32);await expect(receipt.getByText(digest,{exact:false})).toBeHidden();
 expect(await receipt.locator('summary>svg').first().evaluate(node=>getComputedStyle(node).color)).toBe(await receipt.evaluate(node=>getComputedStyle(node).getPropertyValue('--success').trim()).then(async color=>page.evaluate(value=>{const node=document.createElement('span');node.style.color=value;document.body.append(node);const resolved=getComputedStyle(node).color;node.remove();return resolved;},color)));
 await summary.click();await receipt.getByText('Changes and preconditions',{exact:true}).click();await expect(receipt.locator('pre').first()).toContainText(digest);await receipt.getByText('Executor result',{exact:true}).click();await expect(receipt.locator('pre').last()).toContainText('rowsChanged');
});

test('failed and cancelled receipts do not claim success and prepared approval retains exact authority',async({page})=>{
 const snapshot=fixture(),base={threadId:'task-thread',revision:7,kind:'file.replace',description:'Replace the reviewed file.',args:{content:'reviewed'},resourceIds:['file-one'],preconditions:{'file-one':'expected-version'},createdAt:new Date().toISOString()};
 snapshot.operations=[{...base,id:'failed',status:'failed',approved:true,error:'The file changed. Review the current version.'},{...base,id:'cancelled',status:'cancelled',approved:true},{...base,id:'prepared',status:'prepared',approved:false}];
 const host=await serveTaskFixture(page,snapshot);await openApp(page);const failed=page.locator('[data-operation-id="failed"]'),cancelled=page.locator('[data-operation-id="cancelled"]'),approval=page.getByRole('region',{name:'Operation approval',exact:true});
 await expect(failed.locator('summary').first()).toContainText('Failed');await expect(cancelled.locator('summary').first()).toContainText('Cancelled');await failed.locator('summary').first().click();await expect(failed.getByText('The file changed. Review the current version.',{exact:true})).toBeVisible();
 await expect(approval.getByText('Replace the reviewed file.',{exact:true})).toBeVisible();await expect(approval.getByRole('button',{name:'Decline operation',exact:true})).toBeVisible();expect((await approval.boundingBox())!.height).toBeLessThanOrEqual(48);await approval.getByRole('button',{name:'Replace the reviewed file.',exact:true}).click();await approval.getByText('Changes and preconditions',{exact:true}).click();await expect(approval.locator('pre')).toContainText('expected-version');await approval.getByRole('button',{name:'Approve operation',exact:true}).click();
 await expect.poll(()=>host.commands.find(command=>command.type==='operation.approve')?.payload).toEqual({operationId:'prepared',revision:7});expect(host.commands.find(command=>command.type==='operation.approve')?.threadId).toBe('task-thread');
});

test('a question with a few fixed answers takes one click, other questions keep their form',async({page})=>{
 const snapshot=fixture(),base={threadId:'task-thread',artifactId:null,revision:1,basis:[],status:'pending' as const,createdAt:new Date().toISOString()};
 const branch={type:'string',title:'Branch',enum:['main','release/2.4']};
 snapshot.requests=[{...base,id:'one-click',title:'Which branch?',prompt:'Both exist.',responseSchema:{type:'object',properties:{branch},required:['branch']}},
  {...base,id:'form',title:'Name the release',prompt:'',responseSchema:{type:'object',properties:{branch,tag:{type:'string',title:'Tag'}},required:['branch','tag']}}];
 const host=await serveTaskFixture(page,snapshot);await openApp(page);
 const question=page.getByRole('region',{name:'Which branch?',exact:true}),form=page.getByRole('region',{name:'Name the release',exact:true});
 await expect(form.getByRole('textbox',{name:'Tag',exact:true})).toBeVisible();await expect(form.getByRole('button',{name:'Continue',exact:true})).toBeVisible();
 expect((await question.boundingBox())!.height).toBeLessThanOrEqual(60);await question.getByRole('button',{name:'release/2.4',exact:true}).click();
 await expect.poll(()=>host.commands.filter(command=>command.type==='request.respond').map(command=>command.payload)).toEqual([{requestId:'one-click',revision:1,response:{branch:'release/2.4'}}]);
});
