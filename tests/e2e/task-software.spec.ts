import {test,expect,type Page} from '@playwright/test';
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

test('the selected assertion stays beside the check inventory as supplied results arrive',async({page})=>{
  const host=await open(page,'Diagnostics');
  const comparison=page.getByRole('region',{name:'Assertion comparison',exact:true});
  const checks=page.getByRole('tablist',{name:'Diagnostics',exact:true});
  const assertionBox=await comparison.boundingBox(),checksBox=await checks.boundingBox();
  expect(checksBox!.x+checksBox!.width).toBeLessThan(assertionBox!.x);
  await expect(page.locator('.software-investigation')).toContainText('assert.equal');
  const failingTab=page.getByRole('tab',{name:'includes item quantity',exact:true});
  await failingTab.focus();
  const changed=structuredClone(SOFTWARE_FIXTURE_DATA.Diagnostics);
  changed.items[2].status='passed';
  host.setInput('software',changed);await host.publish();
  await expect(failingTab).toBeFocused();
  await expect(failingTab).toHaveAttribute('aria-selected','true');
  await expect(comparison).toContainText('3');
  await expect(page.getByRole('tab',{name:'rounds the final total',exact:true})).toContainText('Passed');
  await page.getByRole('tab',{name:'rounds the final total',exact:true}).click();
  await expect(page.getByRole('tabpanel',{name:'rounds the final total',exact:true})).toContainText('Passed');
  await expect.poll(()=>host.snapshot.userStates[0].values.selection).toBe('rounding');
  await page.reload();await expect(page.getByRole('tab',{name:'rounds the final total',exact:true})).toHaveAttribute('aria-selected','true');
  expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
});

test.describe('native release blocker',()=>{
  test.use({viewport:{width:1920,height:1080},deviceScaleFactor:1});

  type ReleaseFixture = {
    pipeline?:PipelineData;
    stage?:string;
    api?:ReturnType<typeof SOFTWARE_DATA_SCHEMAS.ApiExplorer.parse>;
    reviewEndpoint?:boolean;
  };

  async function openRelease(page:Page,{pipeline,stage='types',api,reviewEndpoint=false}:ReleaseFixture={}){
    const scene=taskDesignScenes().find(candidate=>candidate.id==='software-release')!;
    if(reviewEndpoint)scene.spec.elements.api.props.actionId='reviewEndpoint';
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
    snapshot.settings.preferences={motion:'system'};
    const host=await serveTaskFixture(page,snapshot);
    await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
    await page.goto('/');
    return host;
  }

  const stageGraph=(page:Page)=>page.getByRole('group',{name:'Pipeline stages',exact:true});
  const prerequisite=(page:Page)=>page.getByRole('button',{name:'Inspect Typecheck prerequisite',exact:true});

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
    const typeStage=gate.getByRole('button',{name:'Typecheck',exact:true});
    const testStage=gate.getByRole('button',{name:'Tests',exact:true});
    const buildStage=gate.getByRole('button',{name:'Build',exact:true});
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
    await expect(gateSummary).toContainText('Build blocked');
    await expect(inspect,'the persistent prerequisite inspection action is available above Changes').toHaveCount(1);
    await expect(inspect).toHaveText('Inspect Typecheck');
    await expect(gateSummary.getByRole('button',{name:'Inspect Typecheck prerequisite',exact:true})).toBeVisible();
    const [inspectBox,graphBox]=await Promise.all([inspect.boundingBox(),gate.boundingBox()]);
    expect(inspectBox!.y+inspectBox!.height).toBeLessThanOrEqual(graphBox!.y);
    await expect(testStage).toHaveAccessibleDescription(/Passed.*184\s*ms/i);
    await expect(typeStage).toHaveAccessibleDescription(/Failed.*After Tests.*860\s*ms/i);
    await expect(buildStage).toHaveAccessibleDescription(/Blocked.*After Typecheck/i);
    await expect(gate.locator('.software-stage-after').filter({visible:true})).toHaveCount(0);
    await expect(gate.locator('path[data-from="types"][data-to="build"]')).toHaveCount(1);
    const originalGate=await gate.elementHandle(),originalSummary=await gateSummary.elementHandle(),origin=await graphPosition();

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
    await get.click();
    await expect(get).toBeFocused();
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
    await expect(contract.getByRole('region',{name:'Request example',exact:true})).toContainText('No request body');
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

  test('release blocker opens known prerequisites without supplied output',async({page})=>{
    const pipeline=SOFTWARE_DATA_SCHEMAS.Pipeline.parse(SOFTWARE_FIXTURE_DATA.Pipeline);
    delete pipeline.stages.find(stage=>stage.id==='types')!.log;
    const host=await openRelease(page,{pipeline});
    const inspect=prerequisite(page);
    await expect(inspect).toHaveText('Inspect Typecheck');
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
    pipeline.stages.find(stage=>stage.id==='types')!.name=name;
    await openRelease(page,{pipeline});
    const gate=stageGraph(page),stage=gate.getByRole('button',{name,exact:true});
    await expect(stage).toHaveAccessibleDescription(/Failed.*After Tests.*860\s*ms/i);
    await expect(stage).toBeInViewport({ratio:1});
    await expect(page.getByRole('button',{name:`Inspect ${name} prerequisite`,exact:true})).toBeVisible();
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
  await expect(page.getByRole('region',{name:'Request example',exact:true})).toContainText('No request body');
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
