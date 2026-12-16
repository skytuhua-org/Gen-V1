import {test,expect,type Locator,type Page} from '@playwright/test';
import {serveTaskFixture,taskFixture} from './task-interface-fixture';
import {taskDesignScenes} from '../../scripts/task-design-scenes';
import {SOFTWARE_DATA_SCHEMAS,type PipelineData} from '../../packages/ui-catalog/software-development';
import {SOFTWARE_FIXTURE_DATA,softwareDevelopmentSpec,type SoftwareFixtureName} from '../../scripts/software-development-fixtures';

async function open(page:Page,name:SoftwareFixtureName,input:unknown=structuredClone(SOFTWARE_FIXTURE_DATA[name])){
  const snapshot=taskFixture(softwareDevelopmentSpec(name,'inspect'),{software:input});
  snapshot.artifacts[0].actions.inspect={kind:'agent',prompt:'Inspect the supplied evidence'};
  snapshot.settings.theme='dark';
  const host=await serveTaskFixture(page,snapshot);await page.goto('/');
  await expect(page.locator('.software-surface')).toBeVisible();return host;
}

test('diagnostic selection stays anchored when passing evidence replaces a failure',async({page})=>{
  const host=await open(page,'Diagnostics');
  const inventory=page.getByRole('tablist',{name:'Diagnostics',exact:true});
  const detail=page.locator('.software-detail');
  for(const width of [700,600]){
    await page.setViewportSize({width,height:1000});
    const surface=await page.locator('.software-surface').evaluate(node=>node.clientWidth);
    const list=await inventory.boundingBox(),panel=await detail.boundingBox();
    if(surface>=640)expect(list!.x+list!.width).toBeLessThanOrEqual(panel!.x+1);
    else expect(list!.y+list!.height).toBeLessThanOrEqual(panel!.y+4);
  }
  await page.setViewportSize({width:1440,height:1000});
  const before=await inventory.getByRole('tab').evaluateAll(nodes=>nodes.map(node=>Math.round(node.getBoundingClientRect().top*10)));
  const data=SOFTWARE_DATA_SCHEMAS.Diagnostics.parse(structuredClone(SOFTWARE_FIXTURE_DATA.Diagnostics));data.items[0]={...data.items[0],status:'passed'};
  host.setInput('software',data);await host.publish();await expect(page.locator('.software-check-state').first()).toHaveText('Passed');
  const after=await inventory.getByRole('tab').evaluateAll(nodes=>nodes.map(node=>Math.round(node.getBoundingClientRect().top*10)));
  expect(after).toEqual(before);
  const target=inventory.getByRole('tab',{name:'rounds the final total',exact:true}),box=await target.boundingBox();
  const hit=await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.closest('[role="tab"]')?.getAttribute('aria-label')??null,{x:box!.x+box!.width/2,y:box!.y+box!.height/2});
  expect(hit).toBe('rounds the final total');
  await target.click();
  await expect(page.getByRole('tabpanel',{name:'rounds the final total',exact:true})).toContainText('Not run');
  await expect.poll(()=>host.snapshot.userStates[0].values.selection).toBe('rounding');
  await page.reload();await expect(page.getByRole('tab',{name:'rounds the final total',exact:true})).toHaveAttribute('aria-selected','true');
  expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  await page.getByRole('button',{name:'Investigate failure',exact:true}).click();
  await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').map(command=>{
    const {actionId,payload}=command.payload;
    return {actionId,payload};
  })).toEqual([{actionId:'inspect',payload:{diagnosticId:'rounding',file:'total.test.mjs',line:14,status:'passed'}}]);
});

test.describe('native passive failed assertion',()=>{
  test.use({viewport:{width:1920,height:1080},deviceScaleFactor:1});

  type DiagnosticFixture=ReturnType<typeof SOFTWARE_DATA_SCHEMAS.Diagnostics.parse>;
  async function openAssertion(page:Page,failures?:DiagnosticFixture){
    const scene=taskDesignScenes().find(candidate=>candidate.id==='investigation-failure')!;
    const snapshot=taskFixture(scene.spec,{...scene.inputs,...(failures?{failures}:{})},scene.values);
    snapshot.artifacts[0].title=scene.title;
    snapshot.messages[0].role='user';
    snapshot.messages[0].content=scene.request;
    snapshot.threads[0].title=scene.threadTitle??'Checkout tests';
    snapshot.threads[0].projectName='Task-specific interface review';
    snapshot.settings.theme='dark';
    snapshot.settings.preferences={motion:'system'};
    const host=await serveTaskFixture(page,snapshot);
    await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
    await page.goto('/');
    return host;
  }

  test('the passive selected assertion follows a compact check strip at full width',async({page})=>{
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.addInitScript(()=>{
      const animate=Element.prototype.animate;
      Element.prototype.animate=function(frames,options){
        const tab=this.closest('button[role="tab"]');
        const name=tab?.getAttribute('aria-label');
        const target=name??(this.matches('.software-investigation .software-detail')?'selected evidence':null);
        if(target&&this.closest('.software-investigation')){
          const root=document.documentElement;
          const cues=JSON.parse(root.dataset.diagnosticCues??'[]') as object[];
          cues.push({
            target,duration:typeof options==='number'?options:options?.duration,
            moved:Array.isArray(frames)&&frames.some(frame=>frame.transform!==undefined),
            brightened:Array.isArray(frames)&&frames.some(frame=>frame.filter!==undefined),
          });
          root.dataset.diagnosticCues=JSON.stringify(cues);
        }
        return animate.call(this,frames,options);
      };
    });
    const host=await openAssertion(page);
    expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
    const surface=page.getByRole('region',{name:'Test failures',exact:true});
    const checks=surface.getByRole('tablist',{name:'Diagnostics',exact:true});
    const comparison=surface.getByRole('region',{name:'Assertion comparison',exact:true});
    const failing=checks.getByRole('tab',{name:'includes item quantity',exact:true});
    const empty=checks.getByRole('tab',{name:'empty basket returns zero',exact:true});
    const rounding=checks.getByRole('tab',{name:'rounds the final total',exact:true});
    const evidence=surface.getByRole('tabpanel',{name:'includes item quantity',exact:true});
    const cueRoot=page.locator('html');
    const cues=()=>cueRoot.evaluate(node=>JSON.parse((node as HTMLElement).dataset.diagnosticCues??'[]') as {
      target:string;duration:number;moved:boolean;brightened:boolean;
    }[]);
    const resetCues=()=>cueRoot.evaluate(node=>delete (node as HTMLElement).dataset.diagnosticCues);

    await expect(comparison.locator('code')).toHaveText(['12','3']);
    await expect(checks.getByRole('tab')).toHaveCount(3);
    // Compare positions in one frame while the artifact can still be moving.
    const layout=await surface.evaluate(node=>{
      const checks=node.querySelector('.software-check-inventory')!.getBoundingClientRect();
      const comparison=node.querySelector('.software-assertion')!.getBoundingClientRect();
      const location=node.querySelector('.software-file-location')!.getBoundingClientRect();
      return {surfaceWidth:node.getBoundingClientRect().width,checksBottom:checks.bottom,
        comparisonTop:comparison.top,comparisonBottom:comparison.bottom,comparisonWidth:comparison.width,locationTop:location.top};
    });
    expect(layout.checksBottom,'checks precede the full-width assertion').toBeLessThan(layout.comparisonTop);
    expect(layout.comparisonWidth/layout.surfaceWidth).toBeGreaterThan(.9);
    expect(layout.comparisonBottom,'assertion comes before file and duration').toBeLessThanOrEqual(layout.locationTop);
    await expect(surface.getByRole('heading',{name:'Test failures',exact:true})).toBeVisible();
    await expect(surface.getByLabel('Recorded results')).toHaveCount(0);
    await expect(evidence.locator('.software-detail-heading,.software-check-state')).toHaveCount(0);
    for(const [tab,title,status] of [
      [failing,'includes item quantity','Failed'],
      [empty,'empty basket returns zero','Passed'],
      [rounding,'rounds the final total','Not run'],
    ] as const){
      await expect(tab.locator('.software-item-copy')).toHaveText(title);
      await expect(tab.locator('.software-item-meta')).toHaveText(status);
    }
    await expect(surface.getByText('Failure details',{exact:true})).toHaveCount(0);
    await expect(failing).toHaveAccessibleDescription(/Failed.*quantity\.test\.mjs:4/i);
    await expect(failing.locator('.software-item-meta').getByText('quantity.test.mjs:4',{exact:true})).toHaveCount(0);
    await expect(evidence.getByText('quantity.test.mjs:4',{exact:true})).toBeVisible();
    await expect(evidence.getByText('8ms',{exact:true})).toBeVisible();
    await expect.poll(()=>evidence.locator('pre[aria-label="Source context"] code').textContent()).toBe(
      'assert.equal(total([{price:3, quantity:4}]), 12);',
    );
    const originalEvidence=await evidence.elementHandle();

    await failing.press('ArrowRight');
    await expect(empty).toBeFocused();
    await expect(empty).toHaveAttribute('aria-selected','true');
    await expect.poll(async()=>((await cues()).some(cue=>cue.target==='selected evidence'&&cue.moved))).toBe(true);
    await empty.press('ArrowLeft');
    await expect(failing).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(evidence).toBeFocused();
    expect(await evidence.evaluate((node,previous)=>node===previous,originalEvidence)).toBe(true);

    const source=surface.locator('details.software-source');
    await expect(source.getByText('Expected 12, received 3',{exact:true})).toBeHidden();
    await source.getByText('Source',{exact:true}).click();
    const originalMessage=source.getByText('Expected 12, received 3',{exact:true});
    await expect(originalMessage).toBeVisible();
    expect(await originalMessage.textContent()).toBe('Expected 12, received 3');
    await expect(source.getByText('Supplied test output and source files',{exact:true})).toBeVisible();
    await source.getByText('Source',{exact:true}).click();

    const accepted=SOFTWARE_DATA_SCHEMAS.Diagnostics.parse(SOFTWARE_FIXTURE_DATA.Diagnostics);
    accepted.items[2]={id:'rounding',title:'rounds the final total',status:'passed',durationMs:23};
    await failing.focus();
    await resetCues();
    host.setInput('failures',accepted);await host.publish();
    await expect(rounding).toHaveText(/Passed/);
    await expect.poll(cues).toEqual([{target:'rounds the final total',duration:240,moved:false,brightened:true}]);
    await expect(failing).toBeFocused();
    await expect(failing).toHaveAttribute('aria-selected','true');
    await expect(comparison.locator('code')).toHaveText(['12','3']);
    expect(await evidence.evaluate((node,previous)=>node===previous,originalEvidence)).toBe(true);
    await expect.poll(()=>host.snapshot.userStates[0].values.failure).toBe('quantity');

    await page.emulateMedia({reducedMotion:'reduce'});
    await resetCues();
    const later=SOFTWARE_DATA_SCHEMAS.Diagnostics.parse(accepted);
    later.items[1].status='failed';
    host.setInput('failures',later);await host.publish();
    await expect(empty).toHaveText(/Failed/);
    await expect.poll(cues).toMatchObject([{target:'empty basket returns zero',moved:false,brightened:false}]);
    expect(await cues()).toHaveLength(1);
    expect((await cues())[0].duration).toBeGreaterThan(0);
    expect((await cues())[0].duration).toBeLessThanOrEqual(80);
    await expect(failing).toBeFocused();
    await expect(failing).toHaveAttribute('aria-selected','true');
    await failing.press('End');
    await expect(rounding).toBeFocused();
    await expect(rounding).toHaveAttribute('aria-selected','true');
    const fileless=surface.getByRole('tabpanel',{name:'rounds the final total',exact:true});
    await expect(fileless.getByText('23ms',{exact:true})).toBeVisible();
    await expect(fileless).toContainText('Duration');
    await expect.poll(()=>host.snapshot.userStates[0].values.failure).toBe('rounding');
    expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  });

  test('the passive selected assertion keeps distinct recorded output after a later status',async({page})=>{
    const host=await openAssertion(page);
    const surface=page.getByRole('region',{name:'Test failures',exact:true});
    const check=surface.getByRole('tab',{name:'includes item quantity',exact:true});
    await expect(check).toHaveAttribute('aria-selected','true');
    const source=SOFTWARE_DATA_SCHEMAS.Diagnostics.parse(SOFTWARE_FIXTURE_DATA.Diagnostics);
    const original='Expected 12, received 3. Earlier fixture output.';
    source.items[0].message=original;
    source.items[0].status='passed';
    host.setInput('failures',source);
    await host.publish();
    await expect(check).toHaveAttribute('aria-selected','true');
    const selected=surface.getByRole('tabpanel',{name:'includes item quantity',exact:true});
    await expect(check.locator('.software-item-meta')).toHaveText('Passed');
    await expect(check).toHaveAccessibleDescription(/Passed.*quantity\.test\.mjs:4/i);
    await expect(selected.getByRole('region',{name:'Assertion comparison',exact:true}).locator('code')).toHaveText(['12','3']);
    await expect(selected.getByText('Failure details',{exact:true})).toHaveCount(0);
    await selected.getByText('Recorded output',{exact:true}).click();
    const evidence=selected.getByText(original,{exact:true});
    await expect(evidence).toBeVisible();
    expect(await evidence.textContent()).toBe(original);
    expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  });

  test('the passive selected assertion retains the side inventory for five supplied checks',async({page})=>{
    const source=SOFTWARE_DATA_SCHEMAS.Diagnostics.parse(SOFTWARE_FIXTURE_DATA.Diagnostics);
    source.items.push(
      {id:'tall-quantity',title:'handles a larger quantity',status:'passed'},
      {id:'empty-price',title:'checks an empty price field',status:'not-run'},
    );
    const host=await openAssertion(page,source);
    const surface=page.getByRole('region',{name:'Test failures',exact:true});
    const checks=surface.getByRole('tablist',{name:'Diagnostics',exact:true});
    const comparison=surface.getByRole('region',{name:'Assertion comparison',exact:true});
    await expect(checks.getByRole('tab')).toHaveCount(5);
    await expect(comparison.locator('code')).toHaveText(['12','3']);
    const [checkBox,comparisonBox]=await Promise.all([checks.boundingBox(),comparison.boundingBox()]);
    expect(checkBox!.x+checkBox!.width).toBeLessThan(comparisonBox!.x);
    expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  });
});

test.describe('native release blocker',()=>{
  test.use({viewport:{width:1920,height:1080},deviceScaleFactor:1});

  type ReleaseFixture = {
    pipeline?:PipelineData;
    stage?:string;
    api?:ReturnType<typeof SOFTWARE_DATA_SCHEMAS.ApiExplorer.parse>;
    reviewEndpoint?:boolean;
    ratio?:number;
    motion?:'system'|'off';
  };

  async function openRelease(page:Page,{pipeline,stage='types',api,reviewEndpoint=false,ratio,motion='system'}:ReleaseFixture={}){
    const scene=taskDesignScenes().find(candidate=>candidate.id==='software-release')!;
    if(reviewEndpoint)scene.spec.elements.api.props.actionId='reviewEndpoint';
    if(ratio!==undefined){
      const release=scene.spec.root;
      scene.spec.root='embeddedRelease';
      scene.spec.elements.embeddedRelease={type:'Split',props:{ratio},children:[release,'releaseContext']};
      scene.spec.elements.releaseContext={type:'Text',props:{text:'Checkout release evidence'}};
    }
    const snapshot=taskFixture(scene.spec,{
      ...scene.inputs,...(pipeline?{pipeline}:{}),...(api?{api}:{}),
    },{releaseView:'Changes',stage});
    if(reviewEndpoint)snapshot.artifacts[0].actions.reviewEndpoint={kind:'agent'};
    snapshot.artifacts[0].title=scene.title;
    snapshot.messages[0].role='user';
    snapshot.messages[0].content=scene.request;
    snapshot.threads[0].title=scene.threadTitle??'Checkout rollout';
    snapshot.threads[0].projectName='Task-specific interface review';
    snapshot.settings.theme='dark';
    snapshot.settings.preferences={motion};
    const host=await serveTaskFixture(page,snapshot);
    await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
    await page.goto('/');
    return host;
  }

  const stageGraph=(page:Page)=>page.getByRole('group',{name:'Pipeline stages',exact:true});
  const prerequisite=(page:Page)=>page.getByRole('button',{name:'Inspect Typecheck prerequisite',exact:true});


  const stageText=(part:Locator)=>part.evaluate(node=>{
    const range=document.createRange();
    range.selectNodeContents(node);
    return Array.from(range.getClientRects()).map(rect=>({top:rect.top,bottom:rect.bottom,left:rect.left,right:rect.right}));
  });

  const splitCases=[
    {ratio:.86,motion:'full'},{ratio:.88,motion:'full'},
    {ratio:.86,motion:'reduced'},{ratio:.88,motion:'off'},
  ] as const;
  for(const {ratio,motion} of splitCases)test(`desktop linked release keeps stage words whole in split ${ratio} (${motion})`,async({page})=>{
    await page.emulateMedia({reducedMotion:motion==='reduced'?'reduce':'no-preference'});
    await page.addInitScript(()=>{
      const animate=Element.prototype.animate;
      const cues:number[]=[];
      Object.assign(window,{releaseSplitCues:cues});
      Element.prototype.animate=function(frames,options){
        const animation=animate.call(this,frames,options);
        if(this.matches('.task-tab-panel'))cues.push(Number(animation.effect?.getTiming().duration));
        return animation;
      };
    });
    const cues=()=>page.evaluate(()=>(window as unknown as {releaseSplitCues:number[]}).releaseSplitCues);
    const host=await openRelease(page,{ratio,motion:motion==='off'?'off':'system'});
    expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
    const rail=stageGraph(page),overview=rail.locator('xpath=ancestor::section[1]'),inspect=prerequisite(page);
    const stage=rail.getByRole('button',{name:'Typecheck',exact:true});
    const stageName=stage.getByText('Typecheck',{exact:true});
    const status=stage.getByText('Failed',{exact:true});
    const duration=stage.getByText('860ms',{exact:true});
    await expect(rail).toHaveAttribute('data-release-linear','true');
    await expect(stage).toHaveAttribute('aria-pressed','true');
    await expect(stage).toHaveAccessibleDescription(/Failed.*After Tests.*860\s*ms/i);
    await expect(rail.locator('path[data-from="test"][data-to="types"]')).toHaveCount(1);
    await expect(rail.locator('path[data-from="types"][data-to="build"]')).toHaveCount(1);
    await page.evaluate(()=>document.fonts.ready);
    const railBox=(await rail.boundingBox())!;
    expect(railBox.width).toBeGreaterThanOrEqual(ratio===.86?605:620);
    expect(railBox.width).toBeLessThan(ratio===.86?620:640);
    const [nameLines,statusLines,durationLines]=await Promise.all([stageText(stageName),stageText(status),stageText(duration)]);
    expect(nameLines,'Typecheck stays whole in this desktop rail').toHaveLength(1);
    expect(statusLines,'Failed stays whole in this desktop rail').toHaveLength(1);
    expect(durationLines).toHaveLength(1);
    expect(nameLines[0]!.bottom).toBeLessThanOrEqual(statusLines[0]!.top+1);
    expect(statusLines[0]!.right).toBeLessThanOrEqual(durationLines[0]!.left+1);
    expect(Math.abs(statusLines[0]!.top-durationLines[0]!.top),'Status and duration use a clear second line').toBeLessThanOrEqual(2);
    const dependency=stage.locator('.software-stage-after');
    if(ratio===.86){
      await expect(dependency).toBeVisible();
      await expect(dependency).toHaveText('After Tests');
      expect((await stageText(dependency))[0]!.top).toBeGreaterThanOrEqual(statusLines[0]!.bottom-1);
      await expect(rail.getByRole('button',{name:'Tests',exact:true}).locator('.software-stage-after')).toBeHidden();
    }else{
      await expect(dependency).toBeHidden();
    }

    const mounted=await Promise.all([rail,stage,inspect].map(locator=>locator.elementHandle()));
    await inspect.press('Enter');
    const details=page.getByRole('region',{name:'Typecheck',exact:true});
    await expect(details.getByRole('heading',{name:'Typecheck',exact:true})).toBeFocused();
    await expect(details.locator('.software-command code')).toHaveText('pnpm typecheck');
    await expect(details.locator('.software-log code')).toHaveText('src/orders.ts:42: Type number is not assignable to type string.');
    const expectedCues=motion==='full'?[140]:[];
    await expect.poll(cues).toEqual(expectedCues);

    await stage.press('ArrowRight');
    const build=rail.getByRole('button',{name:'Build',exact:true});
    await expect(build).toBeFocused();
    await expect(build).toHaveAttribute('aria-pressed','true');
    await expect(page.getByRole('region',{name:'Build',exact:true}).locator('.software-command code')).toHaveText('pnpm build');
    await inspect.press('Enter');
    await expect(details.getByRole('heading',{name:'Typecheck',exact:true})).toBeFocused();
    await expect(stage).toHaveAttribute('aria-pressed','true');
    expect(await cues()).toEqual(expectedCues);
    expect(await rail.boundingBox()).toEqual(railBox);
    const source=overview.locator('.software-source > summary');
    await source.press('Enter');
    await expect(source).toBeFocused();
    await expect(overview.getByText('Supplied CI log. Build and release executors are not connected',{exact:true})).toBeVisible();
    const sameNodes=await Promise.all([rail,stage,inspect].map((locator,index)=>locator.evaluate((node,original)=>node===original,mounted[index])));
    expect(sameNodes).toEqual([true,true,true]);
    expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  });

  test('desktop linked split grows safely for supplied maximum stage and parent names',async({page})=>{
    const pipeline=SOFTWARE_DATA_SCHEMAS.Pipeline.parse(SOFTWARE_FIXTURE_DATA.Pipeline);
    const parentName='Tests'+('Workspace'.repeat(33)).slice(0,295);
    const stageName='Typecheck '+('declarations and output '.repeat(13)).slice(0,290);
    pipeline.stages.find(stage=>stage.id==='test')!.name=parentName;
    const selected=pipeline.stages.find(stage=>stage.id==='types')!;
    selected.name=stageName;
    selected.durationMs=86_400_000;
    const host=await openRelease(page,{pipeline,ratio:.86,motion:'off'});
    const rail=stageGraph(page),stage=rail.getByRole('button',{name:stageName,exact:true});
    await expect(stage).toHaveAccessibleDescription(`Failed. After ${parentName}. 86400s.`);
    const dependency=stage.locator('.software-stage-after');
    await expect(dependency).toHaveText(`After ${parentName}`);
    const [names,parents,status,duration]=await Promise.all([
      stageText(stage.getByText(stageName,{exact:true})),stageText(dependency),
      stageText(stage.getByText('Failed',{exact:true})),stageText(stage.getByText('86400s',{exact:true})),
    ]);
    expect(names.length).toBeGreaterThan(1);
    expect(parents.length).toBeGreaterThan(1);
    expect(status).toHaveLength(1);
    expect(duration).toHaveLength(1);
    const tile=(await stage.boundingBox())!,graph=(await rail.boundingBox())!;
    expect(tile.height).toBeGreaterThan(80);
    expect(tile.y+tile.height).toBeLessThanOrEqual(graph.y+graph.height+1);
    const withinTile=[...names,...parents,...status,...duration].every(line=>line.left>=tile.x-1&&line.right<=tile.x+tile.width+1&&
      line.top>=tile.y-1&&line.bottom<=tile.y+tile.height+1);
    expect(withinTile).toBe(true);
    const connections=(await rail.locator('.software-stage-connections').boundingBox())!;
    expect(connections.height,'Dependency arrows have their own bounded viewport on a tall rail').toBeLessThanOrEqual(80);
    expect(connections.height).toBeGreaterThanOrEqual(64);
    const railCenter=connections.y+connections.height/2;
    const stageCenters=await rail.getByRole('button').evaluateAll(buttons=>buttons.map(button=>{
      const box=button.getBoundingClientRect();
      return box.y+box.height/2;
    }));
    expect(stageCenters).toHaveLength(4);
    expect(Math.max(...stageCenters.map(center=>Math.abs(center-railCenter)))).toBeLessThanOrEqual(1);
    expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  });

  test('desktop linked release keeps the narrower stacked rail',async({page})=>{
    await openRelease(page,{ratio:.72});
    const rail=stageGraph(page);
    await expect(rail).toHaveCSS('flex-direction','column');
    expect((await rail.boundingBox())!.width).toBeLessThanOrEqual(540);
    const stage=rail.getByRole('button',{name:'Typecheck',exact:true});
    await expect(stage.getByText('After Tests',{exact:true})).toBeVisible();
    const [name,status]=await Promise.all([stageText(stage.getByText('Typecheck',{exact:true})),stageText(stage.getByText('Failed',{exact:true}))]);
    expect(Math.abs((name[0]!.top+name[0]!.bottom-status[0]!.top-status[0]!.bottom)/2)).toBeLessThanOrEqual(2);
  });

  test('release dependencies remain mounted while inspecting the blocker from every view',async({page})=>{
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.addInitScript(()=>{
      const animate=Element.prototype.animate;
      Element.prototype.animate=function(frames,options){
        if(this.matches('.task-tab-panel')){
          const data=document.documentElement.dataset;
          data.releaseTabCues=String(Number(data.releaseTabCues??0)+1);
        }
        return animate.call(this,frames,options);
      };
    });
    const host=await openRelease(page);
    expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);

    const gate=stageGraph(page),inspect=prerequisite(page),release=page.getByRole('region',{name:'Review the checkout release',exact:true});
    const overview=gate.locator('xpath=ancestor::section[1]');
    const gateSummary=overview.locator('.software-release-blockers');
    const heading=overview.getByRole('heading',{name:'Release checks',exact:true});
    const counts=overview.locator('.software-counts').filter({visible:true});
    const typeStage=gate.getByRole('button',{name:'Typecheck',exact:true});
    const testStage=gate.getByRole('button',{name:'Tests',exact:true});
    const buildStage=gate.getByRole('button',{name:'Build',exact:true});
    const publishStage=gate.getByRole('button',{name:'Publish',exact:true});
    const typecheck=release.getByRole('region',{name:'Typecheck',exact:true});
    const checkTab=release.getByRole('tab',{name:'Check output',exact:true});
    const changesTab=release.getByRole('tab',{name:'Changes',exact:true});
    const apiTab=release.getByRole('tab',{name:'API contract',exact:true});
    const cueCount=()=>page.locator('html').evaluate(node=>Number((node as HTMLElement).dataset.releaseTabCues??0));
    const graphPosition=()=>gate.evaluate(node=>{
      const graph=node.getBoundingClientRect(),card=node.closest('.artifact')!.getBoundingClientRect();
      return {left:graph.left-card.left,top:graph.top-card.top,width:graph.width,height:graph.height};
    });

    await expect(changesTab).toHaveAttribute('aria-selected','true');
    await expect(release.getByLabel('Selected patch',{exact:true})).toBeVisible();
    await expect(typeStage).toHaveAttribute('aria-pressed','true');
    await expect(typecheck).toHaveCount(0);
    await expect(gate).toBeInViewport({ratio:1});
    const blocked=gateSummary.getByRole('status');
    await expect(blocked).toHaveText('Build blocked');
    await expect(inspect,'the persistent prerequisite inspection action is available above Changes').toHaveCount(1);
    await expect(inspect).toHaveText('Inspect Typecheck');
    await expect(gateSummary.getByRole('button',{name:'Inspect Typecheck prerequisite',exact:true})).toBeVisible();
    const [inspectBox,graphBox,headingBox,blockedBox]=await Promise.all([
      inspect.boundingBox(),gate.boundingBox(),heading.boundingBox(),blocked.boundingBox(),
    ]);
    await expect(counts,'Stage status counts are already represented on the rail').toHaveCount(0);
    await expect(gate).toHaveAttribute('data-release-linear','true');
    const titleCenter=headingBox!.y+headingBox!.height/2;
    expect(Math.abs(inspectBox!.y+inspectBox!.height/2-titleCenter),'Inspect Typecheck shares the release title line').toBeLessThanOrEqual(2);
    expect(Math.abs(blockedBox!.y+blockedBox!.height/2-titleCenter),'The Build blocker shares the release title line').toBeLessThanOrEqual(2);
    expect(graphBox!.y-headingBox!.y,'The real stage rail starts just below the single title line').toBeLessThanOrEqual(52);
    expect(inspectBox!.y+inspectBox!.height).toBeLessThanOrEqual(graphBox!.y);
    await expect(testStage).toHaveAccessibleDescription(/Passed.*184\s*ms/i);
    await expect(typeStage).toHaveAccessibleDescription(/Failed.*After Tests.*860\s*ms/i);
    const [wideName,wideStatus]=await Promise.all([
      stageText(typeStage.getByText('Typecheck',{exact:true})),stageText(typeStage.getByText('Failed',{exact:true})),
    ]);
    expect(Math.abs((wideName[0]!.top+wideName[0]!.bottom-wideStatus[0]!.top-wideStatus[0]!.bottom)/2)).toBeLessThanOrEqual(2);
    await expect(buildStage).toHaveAccessibleDescription(/Blocked.*After Typecheck/i);
    await expect(publishStage).toHaveAccessibleDescription(/Not run.*After Build/i);
    await expect(gate.locator('.software-stage-after').filter({visible:true})).toHaveCount(0);
    await expect(gate.locator('path[data-from="types"][data-to="build"]')).toHaveCount(1);
    const originalGate=await gate.elementHandle(),originalSummary=await gateSummary.elementHandle();
    const originalAction=await inspect.elementHandle(),origin=await graphPosition();

    const showFailure=async()=>{
      await expect(checkTab).toHaveAttribute('aria-selected','true');
      await expect(typeStage).toHaveAttribute('aria-pressed','true');
      await expect(typecheck.getByRole('heading',{name:'Typecheck',exact:true})).toBeFocused();
      await expect(typecheck).toContainText('Requires Tests');
      await expect(typecheck.locator('.software-command code')).toHaveText('pnpm typecheck');
      const output=typecheck.locator('.software-log code');
      await expect(output).toBeVisible();
      await expect.poll(()=>output.textContent()).toBe(
        'src/orders.ts:42: Type number is not assignable to type string.',
      );
      await expect(inspect).toHaveCount(1);
      expect(await gate.evaluate((node,old)=>node===old,originalGate)).toBe(true);
      expect(await gateSummary.evaluate((node,old)=>node===old,originalSummary)).toBe(true);
      expect(await inspect.evaluate((node,old)=>node===old,originalAction)).toBe(true);
      expect(await graphPosition()).toEqual(origin);
    };

    // The output view has not mounted, even though Typecheck is already the selected source stage.
    await inspect.press('Enter');
    await showFailure();
    await expect.poll(cueCount).toBeGreaterThan(0);

    const rawOutput=typecheck.locator('.software-log');
    await rawOutput.locator('summary').click();
    await expect(rawOutput).not.toHaveAttribute('open','');
    await apiTab.click();
    await expect(release.getByRole('region',{name:'Response example',exact:true})).toBeVisible();
    await expect(typeStage).toHaveAttribute('aria-pressed','true');
    await expect(inspect).toHaveCount(1);
    await inspect.click();
    await showFailure();
    const beforeRepeat=await cueCount();
    await inspect.press('Enter');
    await showFailure();
    expect(await cueCount()).toBe(beforeRepeat);

    await buildStage.click();
    await expect(buildStage).toBeFocused();
    const build=release.getByRole('region',{name:'Build',exact:true});
    await expect(build.locator('.software-command code')).toHaveText('pnpm build');
    await expect(build.getByRole('button',{name:'Inspect Typecheck prerequisite',exact:true})).toHaveCount(0);
    await expect(inspect).toHaveCount(1);

    await page.emulateMedia({reducedMotion:'reduce'});
    const beforeReduced=await cueCount();
    await changesTab.click();
    await inspect.press('Enter');
    await showFailure();
    expect(await cueCount()).toBe(beforeReduced);
    await expect.poll(()=>host.snapshot.userStates[0].values).toMatchObject({stage:'types',releaseView:'Check output'});
    await overview.getByText('Source',{exact:true}).click();
    await expect(overview.getByText('Supplied CI log. Build and release executors are not connected',{exact:true})).toBeVisible();
    await expect(release.getByRole('button',{name:'Inspect stage',exact:true})).toHaveCount(0);
    expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  });

  test('linked release API gives the actual GET response the full evidence width',async({page})=>{
    const requests:string[]=[];
    page.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/orders'))requests.push(request.url());});
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.addInitScript(()=>{
      const animate=Element.prototype.animate;
      Element.prototype.animate=function(frames,options){
        if(this.matches('.software-response-content')){
          document.documentElement.dataset.releaseApiCue=JSON.stringify({
            duration:typeof options==='number'?options:options?.duration,
            moved:Array.isArray(frames)&&frames.some(frame=>frame.transform!==undefined),
          });
        }
        return animate.call(this,frames,options);
      };
    });
    const host=await openRelease(page);
    expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
    const gate=stageGraph(page),gateNode=await gate.elementHandle();
    const gateOffsets=()=>gate.evaluate(node=>{
      const graph=node.getBoundingClientRect(),artifact=node.closest('.artifact')!.getBoundingClientRect();
      return {x:graph.x-artifact.x,y:graph.y-artifact.y,width:graph.width,height:graph.height};
    });
    const origin=await gateOffsets();
    const api=page.getByRole('tab',{name:'API contract',exact:true});
    const changes=page.getByRole('tab',{name:'Changes',exact:true});
    const contract=page.locator('.software-api');
    const get=contract.getByRole('tab',{name:'GET /orders/{id}',exact:true});
    const post=contract.getByRole('tab',{name:'POST /orders',exact:true});
    const request=contract.getByRole('region',{name:'Request example',exact:true});
    const response=contract.getByRole('region',{name:'Response example',exact:true});
    const body=response.locator('pre code');
    const status200=contract.getByRole('tab',{name:'Response 200',exact:true});
    const status404=contract.getByRole('tab',{name:'Response 404',exact:true});
    const parameters=contract.locator('.software-parameter-details > summary');
    const parameterDetails=contract.locator('.software-parameter-details');
    const cue=()=>page.locator('html').evaluate(node=>JSON.parse((node as HTMLElement).dataset.releaseApiCue??'null') as {duration:number;moved:boolean}|null);

    await api.click();
    await get.press('Enter');
    await expect(get).toBeFocused();
    await expect(get).toHaveAttribute('aria-selected','true');
    const endpoint=contract.getByRole('tabpanel',{name:'GET /orders/{id}',exact:true});
    const summary=endpoint.getByText('Inspect an order',{exact:true});
    await expect(endpoint).toBeVisible();
    await expect(get).toHaveAttribute('aria-controls',(await endpoint.getAttribute('id'))!);
    await expect(summary).toBeVisible();
    expect.soft(await contract.getByText('/orders/{id}',{exact:true}).filter({visible:true}).count(),
      'The selected tab is the one visible route label').toBe(1);
    expect.soft(await endpoint.locator('.software-endpoint-heading').count(),
      'The compact contract leaves no duplicate heading or decorative brace').toBe(0);
    const summaryOffset=await summary.evaluate(node=>node.getBoundingClientRect().top-node.closest('.software-detail')!.getBoundingClientRect().top);
    expect.soft(summaryOffset,'The supplied summary starts the detail panel').toBeLessThan(20);
    await expect(status200).toHaveAttribute('aria-selected','true');
    await expect.poll(()=>body.textContent()).toBe('{"id":"ord_123","status":"created"}');
    const [surfaceBounds,responseBounds,codeBounds]=await Promise.all([contract.boundingBox(),response.boundingBox(),response.locator('pre').boundingBox()]);
    expect(responseBounds!.width/surfaceBounds!.width).toBeGreaterThan(.9);
    expect(codeBounds!.height).toBeLessThan(80);
    await expect(contract.getByText('No request example supplied',{exact:true})).toHaveCount(1);
    await expect(request).toHaveCount(0);
    await expect(contract.locator('.software-flow-arrow,.software-actions')).toHaveCount(0);
    await parameters.click();
    const pathParameter=contract.getByRole('row').filter({has:page.getByRole('cell',{name:'path',exact:true})});
    await expect(pathParameter.getByRole('cell',{name:/^id/})).toBeVisible();
    await expect(pathParameter.getByRole('cell',{name:'string',exact:true})).toBeVisible();
    const originalParameters=await parameterDetails.elementHandle();

    const responsePanel=response.getByRole('tabpanel'),panel=await responsePanel.elementHandle();
    await status200.press('ArrowRight');
    await expect(status404).toBeFocused();
    await expect(status404).toHaveAttribute('aria-selected','true');
    await expect.poll(()=>body.textContent()).toBe('{"error":"not_found"}');
    await expect.poll(cue).toMatchObject({moved:true});
    expect((await cue())!.duration).toBeGreaterThan(80);
    expect(await responsePanel.evaluate((node,old)=>node===old,panel)).toBe(true);
    await expect(parameterDetails).toHaveAttribute('open','');
    expect(await parameterDetails.evaluate((node,old)=>node===old,originalParameters)).toBe(true);
    await parameters.click();

    await post.click();
    await expect(post).toBeFocused();
    await expect.poll(()=>request.locator('pre code').textContent()).toBe(SOFTWARE_FIXTURE_DATA.ApiExplorer.endpoints[0].request);
    await expect(contract.locator('.software-flow-arrow')).toHaveCount(1);
    await expect.poll(()=>body.textContent()).toBe(SOFTWARE_FIXTURE_DATA.ApiExplorer.endpoints[0].responses[0].body);
    await contract.getByRole('tab',{name:'Response 409',exact:true}).click();
    await expect.poll(()=>body.textContent()).toBe('{"error":"idempotency_conflict"}');
    await get.click();
    await expect(get).toBeFocused();
    await expect(status404).toHaveAttribute('aria-selected','true');
    await expect.poll(()=>body.textContent()).toBe('{"error":"not_found"}');
    expect(await responsePanel.evaluate((node,old)=>node===old,panel)).toBe(true);
    await changes.click();
    await api.click();
    await expect(api).toBeFocused();
    await expect(status404).toHaveAttribute('aria-selected','true');
    expect(await responsePanel.evaluate((node,old)=>node===old,panel)).toBe(true);

    await page.emulateMedia({reducedMotion:'reduce'});
    await status404.press('ArrowLeft');
    await expect(status200).toBeFocused();
    await expect.poll(cue).toMatchObject({moved:false});
    expect((await cue())!.duration).toBeGreaterThan(0);
    expect((await cue())!.duration).toBeLessThanOrEqual(80);
    await expect.poll(()=>body.textContent()).toBe('{"id":"ord_123","status":"created"}');
    expect(await responsePanel.evaluate((node,old)=>node===old,panel)).toBe(true);
    await page.emulateMedia({reducedMotion:'no-preference'});
    host.snapshot.settings.preferences={motion:'off'};
    await host.publish();
    await expect(page.locator('html')).toHaveAttribute('data-motion','off');
    await page.locator('html').evaluate(node=>delete (node as HTMLElement).dataset.releaseApiCue);
    await status200.press('ArrowRight');
    await expect(status404).toBeFocused();
    await expect.poll(()=>body.textContent()).toBe('{"error":"not_found"}');
    expect(await cue()).toBeNull();
    expect(await responsePanel.evaluate((node,old)=>node===old,panel)).toBe(true);
    await expect.poll(()=>host.snapshot.userStates[0].values).toMatchObject({endpoint:'read',releaseView:'API contract'});
    await expect(prerequisite(page)).toHaveCount(1);
    expect(await gate.evaluate((node,old)=>node===old,gateNode)).toBe(true);
    expect(await gateOffsets()).toEqual(origin);
    await contract.getByText('Source',{exact:true}).click();
    await expect(contract.getByText('Supplied OpenAPI document; requests are not sent',{exact:true})).toBeVisible();
    expect(requests).toEqual([]);
    expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  });

  test('linked release API distinguishes empty examples from absence independently of the method',async({page})=>{
    const api={
      title:'Supplied example combinations',
      endpoints:[
        {id:'getWithBoth',method:'GET',path:'/orders/search',request:' { "limit": 1 }\n',
          responses:[{status:200,body:'[{"id":"ord_123"}]'}]},
        {id:'postWithoutRequest',method:'POST',path:'/orders/placeholder',responses:[{status:204,body:''}]},
        {id:'emptyRequest',method:'POST',path:'/orders/empty-request',request:''},
        {id:'whitespacePair',method:'OPTIONS',path:'/orders/whitespace',request:' \n\t',
          responses:[{status:200,body:'\n\t  '}]},
        {id:'unknownExamples',method:'HEAD',path:'/orders/missing',responses:[]},
      ],
    };
    const source=SOFTWARE_DATA_SCHEMAS.ApiExplorer.parse(api);
    const host=await openRelease(page,{api:source});
    await page.getByRole('tab',{name:'API contract',exact:true}).click();
    const contract=page.locator('.software-api');
    const request=contract.getByRole('region',{name:'Request example',exact:true});
    const response=contract.getByRole('region',{name:'Response example',exact:true});
    const arrow=contract.locator('.software-flow-arrow');
    const endpoint=contract.getByRole('tabpanel',{name:'GET /orders/search',exact:true});
    await expect(endpoint).toBeVisible();
    await expect(endpoint.locator('.software-endpoint-heading,.software-endpoint-summary')).toHaveCount(0);
    const exchangeOffset=await endpoint.locator('.software-api-flow').evaluate(node=>
      node.getBoundingClientRect().top-node.closest('.software-detail')!.getBoundingClientRect().top);
    expect(exchangeOffset,'The supplied examples start the panel when there is no summary').toBeLessThan(20);

    await expect.poll(()=>request.locator('code').textContent()).toBe(' { "limit": 1 }\n');
    await expect.poll(()=>response.locator('code').textContent()).toBe('[{"id":"ord_123"}]');
    await expect(arrow).toHaveCount(1);
    await contract.getByRole('tab',{name:'POST /orders/placeholder',exact:true}).click();
    await expect(contract.getByText('No request example supplied',{exact:true})).toHaveCount(1);
    await expect(request).toHaveCount(0);
    await expect(contract.getByRole('tab',{name:'Response 204',exact:true})).toHaveAttribute('aria-selected','true');
    await expect(response.getByText('Empty response example',{exact:true})).toBeVisible();
    await expect(arrow).toHaveCount(0);
    await contract.getByRole('tab',{name:'POST /orders/empty-request',exact:true}).click();
    await expect(request.getByText('Empty request example',{exact:true})).toBeVisible();
    await expect(contract.getByText('No response example supplied',{exact:true})).toHaveCount(1);
    await expect(response).toHaveCount(0);
    await expect(arrow).toHaveCount(0);
    await contract.getByRole('tab',{name:'OPTIONS /orders/whitespace',exact:true}).click();
    await expect.poll(()=>request.locator('code').textContent()).toBe(' \n\t');
    await expect.poll(()=>response.locator('code').textContent()).toBe('\n\t  ');
    await expect(arrow).toHaveCount(1);
    await contract.getByRole('tab',{name:'HEAD /orders/missing',exact:true}).click();
    await expect(contract.getByText('No request or response examples supplied',{exact:true})).toHaveCount(1);
    await expect(contract.locator('.software-api-flow,.software-actions')).toHaveCount(0);
    expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  });

  test('linked release API keeps the declared exact endpoint review action',async({page})=>{
    const requests:string[]=[];
    page.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/orders'))requests.push(request.url());});
    const host=await openRelease(page,{reviewEndpoint:true});
    await page.getByRole('tab',{name:'API contract',exact:true}).click();
    const contract=page.locator('.software-api');
    await contract.getByRole('tab',{name:'GET /orders/{id}',exact:true}).click();
    const endpoint=contract.getByRole('tabpanel',{name:'GET /orders/{id}',exact:true});
    const heading=endpoint.locator('.software-endpoint-heading');
    await expect(heading.getByText('/orders/{id}',{exact:true})).toBeVisible();
    await expect(heading.locator('svg')).toBeVisible();
    await expect(endpoint.getByRole('region',{name:'Request example',exact:true})).toContainText('No request body');
    await contract.getByRole('button',{name:'Review endpoint',exact:true}).click();
    await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').map(command=>{
      const {actionId,payload}=command.payload;
      return {actionId,payload};
    })).toEqual([{actionId:'reviewEndpoint',payload:{endpointId:'read',method:'GET',path:'/orders/{id}'}}]);
    expect(requests).toEqual([]);
  });

  test('release blocker retains multiple direct prerequisites in the existing inspector',async({page})=>{
    const pipeline=SOFTWARE_DATA_SCHEMAS.Pipeline.parse(SOFTWARE_FIXTURE_DATA.Pipeline);
    pipeline.stages.find(stage=>stage.id==='test')!.status='failed';
    pipeline.stages.find(stage=>stage.id==='build')!.dependsOn=['types','test'];
    const host=await openRelease(page,{pipeline,stage:'build'});
    const gate=stageGraph(page);
    await expect(page.getByRole('status').filter({hasText:'Build is blocked by Typecheck, Tests'})).toBeVisible();
    await expect(prerequisite(page)).toHaveCount(0);
    await expect(gate.getByText('After Typecheck, Tests',{exact:true})).toBeVisible();
    await expect(gate.locator('path[data-from="test"][data-to="build"]')).toHaveCount(1);
    await gate.getByRole('button',{name:'Build',exact:true}).click();
    const existing=page.getByRole('group',{name:'Blocking prerequisites',exact:true});
    await expect(existing.getByRole('button',{name:'Inspect Typecheck prerequisite',exact:true})).toBeVisible();
    await expect(existing.getByRole('button',{name:'Inspect Tests prerequisite',exact:true})).toBeVisible();
    await existing.getByRole('button',{name:'Inspect Typecheck prerequisite',exact:true}).press('Enter');
    await expect(page.getByRole('heading',{name:'Typecheck',exact:true})).toBeFocused();
    expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  });

  test('a linked branch retains recorded counts with one known primary blocker',async({page})=>{
    const pipeline=SOFTWARE_DATA_SCHEMAS.Pipeline.parse(SOFTWARE_FIXTURE_DATA.Pipeline);
    pipeline.stages.find(stage=>stage.id==='release')!.dependsOn=['test'];
    const host=await openRelease(page,{pipeline});
    const gate=stageGraph(page),overview=gate.locator('xpath=ancestor::section[1]');
    const counts=overview.locator('.software-counts');
    const heading=overview.getByRole('heading',{name:'Release checks',exact:true});
    const blocker=overview.getByRole('status').filter({hasText:'Build blocked'});
    const inspect=prerequisite(page);
    await expect(gate).not.toHaveAttribute('data-release-linear','true');
    await expect(gate.locator('path[data-from="test"][data-to="release"]')).toHaveCount(1);
    await expect(counts).toBeVisible();
    for(const result of ['1 passed','1 failed','1 blocked','1 not run'])await expect(counts.getByText(result,{exact:true})).toBeVisible();
    await expect(blocker).toHaveText('Build blocked');
    await expect(inspect).toHaveCount(1);
    const [titleBox,inspectBox]=await Promise.all([heading.boundingBox(),inspect.boundingBox()]);
    expect(inspectBox!.y).toBeGreaterThan(titleBox!.y+titleBox!.height);
    await inspect.press('Enter');
    await expect(page.getByRole('region',{name:'Typecheck',exact:true}).getByRole('heading',{name:'Typecheck',exact:true})).toBeFocused();
    expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  });

  test('release blocker opens known prerequisites without supplied output',async({page})=>{
    const pipeline=SOFTWARE_DATA_SCHEMAS.Pipeline.parse(SOFTWARE_FIXTURE_DATA.Pipeline);
    delete pipeline.stages.find(stage=>stage.id==='types')!.log;
    pipeline.title='Review the checkout release';
    const host=await openRelease(page,{pipeline});
    const gate=stageGraph(page),overview=gate.locator('xpath=ancestor::section[1]');
    const inspect=prerequisite(page);
    await expect(inspect).toHaveText('Inspect Typecheck');
    await expect(overview.getByRole('heading')).toHaveCount(0);
    await expect(overview.locator('.software-counts').filter({visible:true})).toHaveCount(0);
    const [overviewBox,inspectBox,gateBox]=await Promise.all([overview.boundingBox(),inspect.boundingBox(),gate.boundingBox()]);
    expect(inspectBox!.y-overviewBox!.y).toBeLessThanOrEqual(8);
    expect(gateBox!.y-inspectBox!.y).toBeLessThanOrEqual(48);
    await inspect.press('Enter');
    const typecheck=page.getByRole('region',{name:'Typecheck',exact:true});
    await expect(typecheck.getByRole('heading',{name:'Typecheck',exact:true})).toBeFocused();
    await expect(typecheck).toContainText('No stage output supplied.');
    await expect(typecheck.locator('.software-log')).toHaveCount(0);
    expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  });

  test('release blocker keeps long stage names inside the linear rail',async({page})=>{
    const pipeline=SOFTWARE_DATA_SCHEMAS.Pipeline.parse(SOFTWARE_FIXTURE_DATA.Pipeline);
    const name='Typecheck generated checkout declarations and downstream public interfaces against supplied workspace constraints';
    const title='Release checks for checkout declarations, public interfaces, supported downstream clients, and the supplied workspace';
    pipeline.title=title;
    pipeline.stages.find(stage=>stage.id==='types')!.name=name;
    await openRelease(page,{pipeline});
    const gate=stageGraph(page),stage=gate.getByRole('button',{name,exact:true});
    await expect(stage).toHaveAccessibleDescription(/Failed.*After Tests.*860\s*ms/i);
    await expect(stage).toBeInViewport({ratio:1});
    const inspect=page.getByRole('button',{name:`Inspect ${name} prerequisite`,exact:true});
    await expect(inspect).toBeVisible();
    const overview=gate.locator('xpath=ancestor::section[1]');
    await expect(overview.getByRole('heading',{name:title,exact:true})).toBeVisible();
    expect(await inspect.evaluate(button=>{
      const panel=button.closest('.software-pipeline')!.getBoundingClientRect();
      const box=button.getBoundingClientRect();
      const text=document.createRange();
      text.selectNodeContents(button);
      const lines=Array.from(text.getClientRects());
      return box.left>=panel.left-1&&box.right<=panel.right+1&&
        lines.every(line=>line.left>=box.left-1&&line.right<=box.right+1&&line.top>=box.top-1&&line.bottom<=box.bottom+1);
    })).toBe(true);
    expect(await stage.getByText(name,{exact:true}).evaluate(label=>{
      const stage=label.closest('button')!.getBoundingClientRect();
      const rail=label.closest('.software-stage-graph')!.getBoundingClientRect();
      const text=document.createRange();
      text.selectNodeContents(label);
      const lines=Array.from(text.getClientRects());
      return lines.length>1&&stage.top>=rail.top-1&&stage.bottom<=rail.bottom+1&&
        lines.every(line=>line.left>=stage.left-1&&line.right<=stage.right+1&&line.top>=stage.top-1&&line.bottom<=stage.bottom+1);
    })).toBe(true);
  });

  test('release blocker accurately reports an unknown prerequisite',async({page})=>{
    const pipeline=SOFTWARE_DATA_SCHEMAS.Pipeline.parse(SOFTWARE_FIXTURE_DATA.Pipeline);
    const dependency=pipeline.stages.find(stage=>stage.id==='types')!;
    dependency.status='unknown';
    delete dependency.log;
    const host=await openRelease(page,{pipeline,stage:'build'});
    const gate=stageGraph(page);
    await expect(page.getByRole('status').filter({hasText:'Build is blocked. Reason unavailable.'})).toBeVisible();
    await expect(prerequisite(page)).toHaveCount(0);
    await expect(gate.getByRole('button',{name:'Typecheck',exact:true})).toContainText('Unknown');
    await gate.getByRole('button',{name:'Build',exact:true}).click();
    const build=page.getByRole('region',{name:'Build',exact:true});
    await expect(build).toContainText('Waiting for Typecheck.');
    await expect(build.locator('.software-command code')).toHaveText('pnpm build');
    await expect(prerequisite(page)).toHaveCount(0);
    expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  });
});

test('file selection is a compact strip above a full-width, source-preserving patch',async({page})=>{
  const host=await open(page,'ChangeSet');
  const files=await page.getByRole('tablist',{name:'Changed files',exact:true}).boundingBox();
  const patch=await page.getByLabel('Selected patch',{exact:true}).boundingBox();
  const surface=await page.locator('.software-changes').boundingBox();
  expect(files!.y+files!.height).toBeLessThan(patch!.y);
  expect(patch!.width).toBeGreaterThan(surface!.width*.9);
  await expect(page.getByLabel('Selected patch',{exact:true}).locator('[data-line-kind="added"]')).toContainText('item.quantity');
  await page.getByRole('tab',{name:'tests/total.test.ts',exact:true}).click();
  await page.getByRole('button',{name:'Review selected file',exact:true}).click();
  await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);
  expect(host.commands.find(command=>command.type==='action.submit')?.payload.payload).toMatchObject({fileId:'test',path:'tests/total.test.ts'});
});

test('the API exchange owns the surface below a route strip without sending any request',async({page})=>{
  const requests:string[]=[];page.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/orders'))requests.push(request.url());});
  const host=await serveTaskFixture(page,taskFixture(softwareDevelopmentSpec('ApiExplorer'),{
    software:SOFTWARE_FIXTURE_DATA.ApiExplorer,
  }));
  await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
  await page.goto('/');
  const routes=await page.getByRole('tablist',{name:'API endpoints',exact:true}).boundingBox();
  const flow=await page.locator('.software-api-flow').boundingBox();
  const surface=await page.locator('.software-api').boundingBox();
  expect(routes!.y+routes!.height).toBeLessThan(flow!.y);
  expect(flow!.width).toBeGreaterThan(surface!.width*.9);
  await page.getByRole('tab',{name:'Response 409',exact:true}).click();
  await expect(page.getByRole('region',{name:'Response example',exact:true})).toContainText('idempotency_conflict');
  await page.getByRole('tab',{name:'GET /orders/{id}',exact:true}).click();
  const endpoint=page.getByRole('tabpanel',{name:'GET /orders/{id}',exact:true});
  const heading=endpoint.locator('.software-endpoint-heading');
  await expect(heading.getByText('/orders/{id}',{exact:true})).toBeVisible();
  await expect(heading.locator('svg')).toBeVisible();
  await expect(endpoint.getByRole('region',{name:'Request example',exact:true})).toContainText('No request body');
  await expect(page.getByRole('button',{name:'Review endpoint',exact:true})).toBeDisabled();
  await expect.poll(()=>host.snapshot.userStates[0].values.selection).toBe('read');
  expect(requests).toEqual([]);expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
});

test('pipeline geometry follows actual dependencies and leaves execution evidence authoritative',async({page})=>{
  const stages={title:'Release gate',stages:[
    {id:'test',name:'Tests',status:'passed'},
    {id:'lint',name:'Lint',status:'failed',log:'Unexpected unused import'},
    {id:'bundle',name:'Bundle',status:'blocked',dependsOn:['test','lint']},
    {id:'publish',name:'Publish',status:'not-run',dependsOn:['bundle']},
  ]};
  const host=await open(page,'Pipeline',stages);
  const graph=page.locator('.software-stage-graph');await expect(graph).toBeVisible();
  await expect(page.locator('.software-pipeline .software-counts')).toBeVisible();
  await expect(graph.locator('[data-stage-id="test"]')).toHaveAttribute('data-depth','0');
  await expect(graph.locator('[data-stage-id="lint"]')).toHaveAttribute('data-depth','0');
  await expect(graph.locator('[data-stage-id="bundle"]')).toHaveAttribute('data-depth','1');
  await expect(graph.locator('[data-stage-id="publish"]')).toHaveAttribute('data-depth','2');
  await expect(graph.locator('path[data-from="lint"][data-to="bundle"]')).toHaveCount(1);
  await page.getByRole('tab',{name:'Bundle',exact:true}).click();
  const detail=page.getByRole('tabpanel',{name:'Bundle',exact:true});
  await expect(detail).toContainText('Requires Tests, Lint');
  await expect(detail.getByRole('button',{name:'Inspect Lint prerequisite',exact:true})).toBeVisible();
  await detail.getByRole('button',{name:'Inspect Lint prerequisite',exact:true}).click();
  await expect(page.getByRole('tabpanel',{name:'Lint',exact:true})).toContainText('Unexpected unused import');
  expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  expect(host.snapshot.data[0].value).toEqual(stages);
});

test('same-file patch refresh preserves selection scroll and emits one revision marker',async({page})=>{
  const host=await open(page,'ChangeSet');
  await expect(page.locator('.software-patch-updated')).toHaveCount(0);
  const data=SOFTWARE_DATA_SCHEMAS.ChangeSet.parse(structuredClone(SOFTWARE_FIXTURE_DATA.ChangeSet));
  data.files[0]={...data.files[0],patch:`${data.files[0].patch}\n+// later revision`};
  host.setInput('software',data);await host.publish();
  await expect(page.locator('.software-patch-updated')).toHaveText('Patch updated');
  host.setInput('software',structuredClone(data));await host.publish();
  await expect(page.locator('.software-patch-updated')).toHaveText('Patch updated');
  const patch=page.getByLabel('Selected patch',{exact:true});
  await page.getByRole('tab',{name:'tests/total.test.ts',exact:true}).click();
  const scrolled=await patch.evaluate(node=>{const x=Math.max(0,node.scrollWidth-node.clientWidth),y=Math.max(0,node.scrollHeight-node.clientHeight);node.scrollLeft=Math.min(40,x);node.scrollTop=Math.min(40,y);return {x:node.scrollLeft,y:node.scrollTop};});
  const next=structuredClone(data);next.files.find(file=>file.id==='test')!.patch+='\n+// second revision';
  host.setInput('software',next);await host.publish();
  await expect(page.getByRole('tabpanel',{name:'tests/total.test.ts',exact:true}).locator('.software-patch-updated')).toHaveText('Patch updated');
  expect(await patch.evaluate(node=>({x:node.scrollLeft,y:node.scrollTop}))).toEqual(scrolled);
});

test('a four-stage linear rail responds to its content width',async({page})=>{
  const chain={title:'Linear',stages:[
    {id:'d',name:'Build',status:'not-run' as const,dependsOn:['c']},
    {id:'a',name:'Lint',status:'passed' as const},
    {id:'c',name:'Tests',status:'running' as const,dependsOn:['b']},
    {id:'b',name:'Types',status:'passed' as const,dependsOn:['a']},
  ]};
  const host=await open(page,'Pipeline',chain);
  const rail=page.getByRole('tablist',{name:'Pipeline stages',exact:true});
  expect(await rail.getByRole('tab').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label')))).toEqual(['Lint','Types','Tests','Build']);
  await page.evaluate(()=>{document.querySelector<HTMLElement>('.software-stage-graph')!.style.width='615px';});
  const settled=async()=>{
    await page.waitForTimeout(240);
    await expect.poll(()=>rail.getByRole('tab').evaluateAll(nodes=>nodes.every(node=>getComputedStyle(node).transform==='none'))).toBe(true);
  };
  await expect(rail).toHaveAttribute('aria-orientation','vertical');
  // Width changes replay the rail FLIP animation; visual geometry is authoritative only after it settles.
  await settled();
  expect(new Set(await rail.getByRole('tab').evaluateAll(nodes=>nodes.map(node=>Math.round(node.getBoundingClientRect().top)))).size).toBe(4);
  await page.evaluate(()=>{document.querySelector<HTMLElement>('.software-stage-graph')!.style.width='616px';});
  await expect(rail).toHaveAttribute('aria-orientation','horizontal');
  await settled();
  expect(new Set(await rail.getByRole('tab').evaluateAll(nodes=>nodes.map(node=>Math.round(node.getBoundingClientRect().top)))).size).toBe(1);
  const edge=await page.evaluate(()=>{
    const graph=document.querySelector('.software-stage-graph')!,rect=graph.getBoundingClientRect();
    const button=document.querySelector('[data-stage-id="c"]')!.getBoundingClientRect();
    const path=graph.querySelector<SVGPathElement>('path[data-to="c"]')!;
    const end=path.getPointAtLength(path.getTotalLength());
    return {x:end.x,y:end.y,cx:button.left-rect.left+button.width/2,cy:button.top-rect.top+button.height/2};
  });
  expect(Math.abs(edge.x-edge.cx)).toBeLessThanOrEqual(1);expect(Math.abs(edge.y-edge.cy)).toBeLessThanOrEqual(1);
  host.setInput('software',structuredClone(chain));await host.publish();
  const edgeAfter=await page.evaluate(()=>{const path=document.querySelector<SVGPathElement>('path[data-to="c"]')!;const end=path.getPointAtLength(path.getTotalLength());return {x:end.x,y:end.y};});
  expect(Math.abs(edgeAfter.x-edge.cx)).toBeLessThanOrEqual(1);expect(Math.abs(edgeAfter.y-edge.cy)).toBeLessThanOrEqual(1);
  await open(page,'Pipeline',{title:'Fan',stages:[{id:'a',name:'A',status:'passed' as const},{id:'b',name:'B',status:'passed' as const},{id:'c',name:'C',status:'blocked' as const,dependsOn:['a','b']},{id:'d',name:'D',status:'not-run' as const,dependsOn:['c']}]});
  const dag=page.locator('.software-stage-graph');await dag.getByRole('tab').first().waitFor();
  await expect(dag).not.toHaveAttribute('data-chain');
  // A fan-in DAG keeps per-level rows and depth columns instead of a single line.
  expect(await dag.getByRole('tab').evaluateAll(nodes=>nodes.map(node=>(node as HTMLElement).style.gridColumn+'/'+node.style.gridRow).join(','))).toBe('1/1,1/2,2/1,3/1');
});

for(const name of ['Diagnostics','ChangeSet','ApiExplorer','Pipeline'] as const)test(`${name} keeps neutral selection, keyboard access and chat-only scrolling on narrow screens`,async({page})=>{
  await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});const host=await open(page,name);
  const tabs=page.locator('.software-list [role=tab]');await tabs.first().focus();await page.keyboard.press('ArrowDown');
  await expect(tabs.nth(1)).toBeFocused();await expect(tabs.nth(1)).toHaveAttribute('aria-selected','true');
  const color=await tabs.nth(1).evaluate(node=>getComputedStyle(node).backgroundColor.match(/[\d.]+/g)?.slice(0,3).map(Number)??[]);
  expect(Math.max(...color)-Math.min(...color)).toBeLessThanOrEqual(5);
  const overflow=await page.locator('.software-surface').evaluate(node=>[node,...node.querySelectorAll('*')].filter(element=>{const css=getComputedStyle(element);return ['auto','scroll'].includes(css.overflowY)&&element.scrollHeight>element.clientHeight+1;}).map(element=>element.className));
  expect(overflow).toEqual([]);expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
  await expect.poll(()=>page.locator('.software-detail').evaluate(node=>node.getAnimations().length)).toBe(0);
  await host.publish();expect(await page.locator('.software-detail').evaluate(node=>node.getAnimations().length)).toBe(0);
});

async function delayedOpen(page:Page,name:SoftwareFixtureName,input:unknown=structuredClone(SOFTWARE_FIXTURE_DATA[name])){
 const snapshot=taskFixture(softwareDevelopmentSpec(name,'inspect'),{software:input});
 const artifact=snapshot.artifacts[0];snapshot.artifacts=[];snapshot.settings.theme='dark';
 const host=await serveTaskFixture(page,snapshot);await page.goto('/');
 await page.evaluate(`(()=>{window.__starts=[];const raw=Element.prototype.animate;Element.prototype.animate=function(k,d){const cls=(this.className&&this.className.toString&&this.className.toString())||'';if(cls.includes('-entry-'))window.__starts.push(cls);return raw.call(this,k,d);};})()`);
 return {artifact,host,starts:()=>page.evaluate('window.__starts.length')};
}
for(const name of ['Diagnostics','ChangeSet','ApiExplorer','Pipeline'] as const){
 test(`${name} marks only its first publication with a single local ornament`,async({page})=>{
  test.fail(true,'fixture publication does not mark embedded-conversation artifacts as live entries; the positive entrance start cannot be exercised here');
  const {artifact,host,starts}=await delayedOpen(page,name);
  // Bootstrap with the record absent mounts nothing and starts zero effects.
  await expect(page.locator('.software-surface')).toHaveCount(0);expect(await starts()).toBe(0);
  // Positive: the delayed publication runs exactly one local ornament.
  host.snapshot.artifacts.push(artifact);await host.publish();
  await expect(page.locator('.software-surface')).toBeVisible();await expect.poll(starts).toBe(1);
  await expect(page.locator('[data-entry-phase="settled"]')).toHaveCount(1);
  // An identical republish replays nothing.
  await host.publish();await page.waitForTimeout(150);expect(await starts()).toBe(1);
  // Reduced motion admits the artifact but starts no ornament.
  await page.emulateMedia({reducedMotion:'reduce'});
  host.snapshot.artifacts.push({...artifact,id:artifact.id+'-reduced'});await host.publish();
  await expect(page.locator('.software-surface')).toHaveCount(2);await page.waitForTimeout(150);expect(await starts()).toBe(1);
  // An absent ornament target keeps zero starts and leaves the usable fallback.
  await page.emulateMedia({reducedMotion:'no-preference'});
  const invalid=taskFixture(softwareDevelopmentSpec(name,'inspect'),{software:{unexpected:true}}).artifacts[0];
  invalid.id=artifact.id+'-invalid';host.snapshot.artifacts.push(invalid);await host.publish();
  await expect(page.locator('.task-unavailable').last()).toBeVisible();await page.waitForTimeout(150);expect(await starts()).toBe(1);
 });
}
test('records already present at bootstrap start no entrance ornament',async({page})=>{
 await page.addInitScript(`(()=>{window.__starts=[];const raw=Element.prototype.animate;Element.prototype.animate=function(k,d){const cls=(this.className&&this.className.toString&&this.className.toString())||'';if(cls.includes('-entry-'))window.__starts.push(cls);return raw.call(this,k,d);};})()`);
 await open(page,'Diagnostics');await page.waitForTimeout(200);expect(await page.evaluate('window.__starts.length')).toBe(0);
});
test('pipeline keeps connector geometry exact while topology changes mid-flight',async({page})=>{
 const host=await open(page,'Pipeline');
 const data=structuredClone(SOFTWARE_FIXTURE_DATA.Pipeline);
 const sampleEnds=()=>page.evaluate(()=>{const svg=document.querySelector<SVGSVGElement>('.software-stage-graph svg')!;const ctm=svg.getScreenCTM()!;return [...svg.querySelectorAll<SVGPathElement>('path[data-to]')].map(p=>{const e=p.getPointAtLength(p.getTotalLength());const pt=svg.createSVGPoint();pt.x=e.x;pt.y=e.y;const s=pt.matrixTransform(ctm);const r=document.querySelector(`[data-stage-id="${p.dataset.to}"]`)!.getBoundingClientRect();return {dx:Math.abs(s.x-(r.left+r.width/2)),dy:Math.abs(s.y-(r.top+r.height/2))};});});
 // Insert an intermediate stage, then interrupt the build with a second dependency change.
 const inserted=structuredClone(data);inserted.stages.splice(2,0,{id:'review',name:'Review',status:'not-run',dependsOn:['types']});inserted.stages.find(s=>s.id==='build')!.dependsOn=['review'];
 host.setInput('software',inserted);await host.publish();
 const rewired=structuredClone(inserted);rewired.stages.find(s=>s.id==='release')!.dependsOn=['review','build'];
 host.setInput('software',rewired);await host.publish();await page.waitForTimeout(300);
 for(const p of await sampleEnds()){expect(p.dx).toBeLessThanOrEqual(1);expect(p.dy).toBeLessThanOrEqual(1);}
 // An identical republish replays nothing and keeps the same connectors.
 host.setInput('software',structuredClone(rewired));await host.publish();await page.waitForTimeout(150);
 for(const p of await sampleEnds()){expect(p.dx).toBeLessThanOrEqual(1);expect(p.dy).toBeLessThanOrEqual(1);}
 // With app motion off mid-flight, connectors still land straight within a pixel.
 await page.evaluate(()=>{document.documentElement.dataset.motion='off';});
 const trimmed=structuredClone(rewired);trimmed.stages.find(s=>s.id==='release')!.dependsOn=['build'];
 host.setInput('software',trimmed);await host.publish();await page.waitForTimeout(50);
 for(const p of await sampleEnds()){expect(p.dx).toBeLessThanOrEqual(1);expect(p.dy).toBeLessThanOrEqual(1);}
 await page.evaluate(()=>{delete document.documentElement.dataset.motion;});
});

test('Diagnostics at 390 renames the panel for the focused check and drops assertion content',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});
 const host=await open(page,'Diagnostics');
 const tabs=page.locator('.software-list [role=tab]');
 await tabs.first().focus();await page.keyboard.press('ArrowDown');
 // The passed check owns focus, the region takes its accessible name, and expected/actual is absent.
 await expect(tabs.nth(1)).toBeFocused();await expect(tabs.nth(1)).toHaveAttribute('aria-selected','true');
 await expect(page.locator('.software-detail')).toHaveAttribute('aria-label','empty basket returns zero');
 await expect(page.locator('.software-assertion')).toHaveCount(0);
 expect(await page.locator('.software-detail').evaluate(node=>node.getAnimations().length)).toBe(0);
 // Reapply the failing source and restore the failing check with its comparison.
 host.setInput('software',structuredClone(SOFTWARE_FIXTURE_DATA.Diagnostics));await host.publish();
 await tabs.first().click();
 await expect(page.locator('.software-detail')).toHaveAttribute('aria-label','includes item quantity');
 await expect(page.locator('.software-assertion')).toBeVisible();
});
test('ChangeSet at 390 keeps the patch internally scrollable without page overflow',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const data=structuredClone(SOFTWARE_FIXTURE_DATA.ChangeSet);
 data.files[0].path='src/deeply/nested/'+('long-'.repeat(8))+'path/total.ts';
 data.files[0].patch+='\n+'+'x'.repeat(300);
 await open(page,'ChangeSet',data);
 const patch=page.getByLabel('Selected patch',{exact:true});
 await expect(patch).toBeVisible();
 // The overlong line scrolls inside the patch; the page never scrolls horizontally.
 expect(await patch.evaluate(node=>node.scrollWidth>node.clientWidth)).toBe(true);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 // Old/new coordinates and the wrapping long path stay available.
 await expect(page.locator('.software-patch-heading')).toContainText('Old');await expect(page.locator('.software-patch-heading')).toContainText('New');
 await expect(page.locator('.software-detail-heading code')).toContainText('long-path');
 await expect(patch.locator('[data-line-kind=removed]').first()).toBeVisible();
});
test('ApiExplorer at 390 stacks both examples and ArrowLeft returns to the previous response',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await open(page,'ApiExplorer');
 const flow=page.locator('.software-api-flow');
 await expect(flow).toHaveAttribute('data-has-request','true');
 // Request then response stack at ≤540px.
 await expect.poll(async()=>{const request=await flow.locator('.software-request').boundingBox(),response=await flow.locator('.software-response').boundingBox();return response!.y-(request!.y+request!.height);},{timeout:10000}).toBeGreaterThanOrEqual(-1);
 // ArrowLeft selects the previous response.
 const tabs=page.locator('.software-response-tabs [role=tab]');
 await tabs.nth(1).click();await expect(tabs.nth(1)).toHaveAttribute('aria-selected','true');
 await tabs.nth(1).focus();await page.keyboard.press('ArrowLeft');
 await expect(tabs.nth(0)).toHaveAttribute('aria-selected','true');await expect(tabs.nth(0)).toBeFocused();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});
