import {test,expect,type Page} from '@playwright/test';
import {serveTaskFixture,taskFixture} from './task-interface-fixture';
import {SOFTWARE_FIXTURE_DATA,softwareDevelopmentSpec,type SoftwareFixtureName} from '../../scripts/software-development-fixtures';
import {SOFTWARE_DATA_SCHEMAS} from '../../packages/ui-catalog/software-development';

async function open(page:Page,name:SoftwareFixtureName,actionId?:string){
  const snapshot=taskFixture(softwareDevelopmentSpec(name,actionId),{software:structuredClone(SOFTWARE_FIXTURE_DATA[name])});
  if(actionId)snapshot.artifacts[0].actions[actionId]={kind:'agent',prompt:'Inspect the selected source evidence'};
  const host=await serveTaskFixture(page,snapshot);await page.goto('/');
  await expect(page.locator('.software-surface')).toBeVisible();return host;
}

async function trackSoftwareMotion(page:Page){
  await page.addInitScript(()=>{
    const original=Element.prototype.animate;
    Object.assign(window,{softwareMotion:[] as {target:string;frames:Keyframe[]}[]});
    Element.prototype.animate=function(frames,options){
      const target=this.getAttribute('class')??'';
      if(target.includes('software-'))(window as unknown as {softwareMotion:unknown[]}).softwareMotion.push({target,frames});
      return original.call(this,frames,options);
    };
  });
}

test('accepted check results receive finite feedback without replaying on snapshot or theme updates',async({page})=>{
  await trackSoftwareMotion(page);const host=await open(page,'Diagnostics');
  const state=page.locator('.software-check-state');const identity=await state.elementHandle();
  const calls=()=>page.evaluate(()=>(window as unknown as {softwareMotion:{target:string}[]}).softwareMotion.filter(row=>row.target.includes('software-check-state')).length);
  expect(await calls()).toBe(0);
  const data=SOFTWARE_DATA_SCHEMAS.Diagnostics.parse(structuredClone(SOFTWARE_FIXTURE_DATA.Diagnostics));data.items[0]={...data.items[0],status:'passed',actual:'12'};
  host.setInput('software',data);await host.publish();
  await expect(state).toHaveText('Passed');await expect.poll(calls).toBe(1);
  expect(await state.evaluate((node,previous)=>node===previous,identity)).toBe(true);
  await expect(page.locator('.software-assertion>div:last-child code')).toHaveText('12');
  host.setInput('software',structuredClone(data));host.snapshot.settings.theme='dark';await host.publish();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');expect(await calls()).toBe(1);
  await expect.poll(()=>state.evaluate(node=>node.getAnimations().filter(animation=>animation.playState==='running').length)).toBe(0);
  await page.reload();await expect(state).toHaveText('Passed');expect(await calls()).toBe(0);
});
test('diagnostic selection and source-updated results survive reload without remounting the inspector',async({page})=>{
  const host=await open(page,'Diagnostics','inspect');
  await expect(page.getByRole('tabpanel',{name:'includes item quantity',exact:true})).toContainText('Expected 12, received 3');
  const inspector=await page.locator('.software-inspector').elementHandle();
  await page.getByRole('tab',{name:'empty basket returns zero',exact:true}).click();
  await expect.poll(()=>host.snapshot.userStates[0].values.selection).toBe('empty');
  const data=SOFTWARE_DATA_SCHEMAS.Diagnostics.parse(structuredClone(SOFTWARE_FIXTURE_DATA.Diagnostics));data.items[1]={...data.items[1],message:'Verified with the updated source',status:'passed'};
  host.setInput('software',data);await host.publish();
  await expect(page.getByRole('tabpanel',{name:'empty basket returns zero',exact:true})).toContainText('Verified with the updated source');
  expect(await page.locator('.software-inspector').evaluate((node,previous)=>node===previous,inspector)).toBe(true);
  await page.reload();await expect(page.getByRole('tab',{name:'empty basket returns zero',exact:true})).toHaveAttribute('aria-selected','true');
  await page.getByRole('button',{name:'Investigate failure',exact:true}).click();
  await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);
  const action=host.commands.find(command=>command.type==='action.submit')!;
  expect(action.payload.payload).toMatchObject({diagnosticId:'empty',file:'total.test.mjs',status:'passed'});
});
test('pipeline phase comes only from accepted evidence while output and prerequisites remain inspectable',async({page})=>{
  const host=await open(page,'Pipeline');await page.getByRole('tab',{name:'Build',exact:true}).click();
  const detail=page.getByRole('tabpanel',{name:'Build',exact:true});await expect(detail).toContainText('Blocked');await expect(detail).toContainText('Requires Typecheck');
  await expect(detail.getByRole('button',{name:'Inspect stage',exact:true})).toBeDisabled();
  const data=SOFTWARE_DATA_SCHEMAS.Pipeline.parse(structuredClone(SOFTWARE_FIXTURE_DATA.Pipeline));data.stages[2]={...data.stages[2],status:'running',log:'Building the server bundle'};
  host.setInput('software',data);await host.publish();await expect(detail).toContainText('Running');
  await detail.getByText('Stage output',{exact:true}).click();await expect(detail).toContainText('Building the server bundle');
  expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  await page.reload();await expect(page.getByRole('tab',{name:'Build',exact:true})).toHaveAttribute('aria-selected','true');
});
for(const name of ['Diagnostics','ChangeSet','ApiExplorer','Pipeline'] as const)test(`${name} supports narrow keyboard exploration and reduced motion`,async({page})=>{
  await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});await open(page,name);
  const tabs=page.locator('.software-list [role=tab]');await tabs.first().focus();await page.keyboard.press('ArrowDown');
  await expect(tabs.nth(1)).toBeFocused();await expect(tabs.nth(1)).toHaveAttribute('aria-selected','true');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
  const moving=await page.locator('.software-detail').evaluate(node=>node.getAnimations().some(animation=>animation.effect instanceof KeyframeEffect&&animation.effect.getKeyframes().some(frame=>frame.transform!==undefined)));
  expect(moving).toBe(false);
});
test('invalid and oversized source records fail closed without executable markup',async({page})=>{
  const host=await open(page,'Diagnostics');
  host.setInput('software',{items:[{id:'x',title:'<img src=x onerror=alert(1)>',status:'failed'},{id:'x',title:'duplicate',status:'passed'}]});await host.publish();
  await expect(page.getByText('Diagnostic data is unavailable.',{exact:false})).toBeVisible();
  expect(await page.locator('.artifact img').count()).toBe(0);
  host.setInput('software',{items:new Array(101)});await host.publish();
  await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEnabled();
});
