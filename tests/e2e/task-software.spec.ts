import {test,expect,type Page} from '@playwright/test';
import {serveTaskFixture,taskFixture} from './task-interface-fixture';
import {SOFTWARE_FIXTURE_DATA,softwareDevelopmentSpec,type SoftwareFixtureName} from '../../scripts/software-development-fixtures';
import {SOFTWARE_DATA_SCHEMAS} from '../../packages/ui-catalog/software-development';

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

for(const name of ['Diagnostics','Pipeline'] as const)test(`${name} keeps neutral selection, keyboard access and chat-only scrolling on narrow screens`,async({page})=>{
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
