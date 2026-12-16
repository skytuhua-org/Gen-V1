import {test,expect,type Locator,type Page} from '@playwright/test';
import {writeFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {taskDesignScenes} from '../../scripts/task-design-scenes';
import type {TraceData,WorkflowData} from '../../packages/ui-catalog/work-objects';
import {taskFixture,serveTaskFixture,type TaskSpec} from './task-interface-fixture';

async function choose(page:Page,name:string,label:string){await page.getByRole('combobox',{name,exact:true}).click();await page.getByRole('option',{name:label,exact:true}).click();}

const suppliedBoard={revision:'board-7',title:'Release preparation',lanes:[{id:'ready',label:'Ready'},{id:'review',label:'In review'},{id:'done',label:'Prepared'}],cards:[{id:'retry',laneId:'ready',title:'Keep retries ordered',detail:'Review queue ordering before the release.',tag:'Runtime',owner:'Mira'},{id:'grant',laneId:'ready',title:'Bound document grants',tag:'Security',owner:'Jules'},{id:'notes',laneId:'review',title:'Prepare migration notes',tag:'Docs',owner:'Sam'}]};
const suppliedGraph={revision:'architecture-2',title:'Document processing path',layers:[{id:'experience',label:'Experience'},{id:'boundary',label:'Boundary'},{id:'storage',label:'Storage'}],nodes:[{id:'preview',layerId:'experience',label:'Document preview',kind:'client',detail:'Shows the granted document.',facts:[{label:'Input',value:'Granted resource ID'}]},{id:'parser',layerId:'boundary',label:'Bounded parser',kind:'service',detail:'Parses only the supplied resource.'},{id:'queue',layerId:'boundary',label:'Draft queue',kind:'queue'},{id:'files',layerId:'storage',label:'Resource store',kind:'store',detail:'Retains the supplied source bytes.'}],edges:[{from:'preview',to:'parser',label:'Preview request'},{from:'parser',to:'files',label:'Resource read'},{from:'queue',to:'files',label:'Draft storage'}]};
const suppliedTrace={revision:'trace-4',title:'Import request',spans:[{id:'request',name:'Import request',service:'gateway',status:'ok',startMs:0,durationMs:240},{id:'grant',parentId:'request',name:'Validate grant',service:'gateway',status:'ok',startMs:12,durationMs:32},{id:'parse',parentId:'request',name:'Parse document',service:'worker',status:'error',startMs:48,durationMs:170,detail:'The supplied record reports a page limit failure.'},{id:'fetch',parentId:'parse',name:'Read source bytes',service:'storage',status:'ok',startMs:58,durationMs:65},{id:'unknown',parentId:'request',name:'Legacy adapter',service:'adapter',status:'unknown'}]};
async function fixture(page:Page,kind:'WorkflowBoard'|'ArchitectureCanvas'|'TraceWaterfall',data:unknown,values:Record<string,unknown>={},action?:Parameters<typeof serveTaskFixture>[2]){
 const snapshot=taskFixture({root:'view',elements:{view:{type:kind,props:{dataBinding:'data',stateKey:'view',actionId:'ask'}}}} as TaskSpec,{data},values);
 return {snapshot,host:await serveTaskFixture(page,snapshot,action)};
}

test('shared board move keyboard commits the exact proposal and a source change disables an open choice',async({page})=>{
 const {host}=await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');
 await expect.poll(()=>page.locator('.workflow-board .work-object-footer').textContent()).toBe('Drag cards or use Alt + Left / Right Send move proposal');
 await page.getByRole('button',{name:'Keep retries ordered',exact:true}).click();
 const move=page.getByRole('combobox',{name:'Move selected card',exact:true});await move.focus();await move.press('ArrowDown');
 await expect(page.getByRole('listbox',{name:'Move selected card',exact:true})).toBeVisible();
 await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await expect(page.getByRole('button',{name:'Keep retries ordered',exact:true})).toBeFocused();
 await expect(page.getByRole('region',{name:'In review',exact:true})).toContainText('Keep retries ordered');
 await page.getByRole('button',{name:'Send move proposal',exact:true}).click();
 await expect.poll(()=>host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({sourceRevision:'board-7',moves:[{cardId:'retry',fromLaneId:'ready',toLaneId:'review'}]});
 await move.click();host.setInput('data',{...suppliedBoard,revision:'board-8'});await host.publish();
 await expect(move).toBeDisabled();await expect(page.getByRole('listbox')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Send move proposal',exact:true})).toBeDisabled();
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(1);
});

test('shared trace choices retain numeric zoom and stale selection authority',async({page})=>{
 const {snapshot,host}=await fixture(page,'TraceWaterfall',suppliedTrace);snapshot.artifacts[0].placement='expanded';await page.goto('/');
 await page.getByRole('treeitem',{name:'Parse document',exact:true}).click();
 const zoom=page.getByRole('combobox',{name:'Timeline zoom',exact:true});await zoom.focus();await zoom.press('ArrowDown');
 await expect(page.getByRole('listbox',{name:'Timeline zoom',exact:true})).toBeVisible();
 await page.keyboard.press('End');await page.keyboard.press('Enter');await expect(zoom).toBeFocused();
 await expect.poll(()=>host.snapshot.userStates[0].values.view).toMatchObject({zoom:4,selectedId:'parse',sourceRevision:'trace-4'});
 host.setInput('data',{...suppliedTrace,revision:'trace-5'});await host.publish();
 const status=page.getByRole('combobox',{name:'Span status',exact:true});await status.click();await page.getByRole('option',{name:'Error',exact:true}).click();
 await expect(page.getByRole('treeitem')).toHaveCount(2);
 await expect(page.getByRole('button',{name:'Ask about span',exact:true})).toBeDisabled();
 await expect.poll(()=>host.snapshot.userStates[0].values.view).toMatchObject({zoom:4,status:'error',selectedId:'parse',sourceRevision:'trace-4'});
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
});
test('board keyboard moves are immediate, durable and submit only an explicit proposal',async({page})=>{
 const {host}=await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');const card=page.getByRole('button',{name:'Keep retries ordered',exact:true});await card.click();await card.press('Alt+ArrowRight');await expect(page.getByRole('region',{name:'In review',exact:true})).toContainText('Keep retries ordered');
 await expect.poll(()=>(host.snapshot.userStates[0].values.view as { placements?: { cardId?: string; laneId?: unknown }[]; previous?: { sourceRevision?: unknown }; collapsedIds?: unknown; sourceRevision?: unknown })?.placements?.find((row)=>row.cardId==='retry')?.laneId).toBe('review');await page.reload();await expect(page.getByRole('region',{name:'In review',exact:true})).toContainText('Keep retries ordered');await page.getByRole('button',{name:'Send move proposal',exact:true}).click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);
 expect(host.commands.find(command=>command.type==='action.submit')!.payload.payload).toEqual({sourceRevision:'board-7',moves:[{cardId:'retry',fromLaneId:'ready',toLaneId:'review'}]});expect(host.commands.some(command=>command.type.startsWith('operation.'))).toBe(false);await expect(page.getByText('1 local move',{exact:true})).toBeVisible();
});
test('board pointer drop moves a card and changed or removed source cards cannot submit',async({page})=>{
 const {host}=await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');await page.locator('[data-work-card="grant"]').dragTo(page.getByRole('region',{name:'Prepared',exact:true}));await expect(page.getByRole('region',{name:'Prepared',exact:true})).toContainText('Bound document grants');
 host.setInput('data',{...suppliedBoard,revision:'board-8',cards:suppliedBoard.cards.filter(card=>card.id!=='grant')});await host.publish();await expect(page.getByRole('button',{name:'Send move proposal',exact:true})).toBeDisabled();await expect(page.getByText('The source changed. Reset the local draft before proposing moves.',{exact:true})).toBeVisible();expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
});
test('board reset keeps the original source draft recoverable when that revision returns',async({page})=>{
 const {host}=await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');await page.getByRole('button',{name:'Keep retries ordered',exact:true}).click();await choose(page,'Move selected card','In review');
 host.setInput('data',{...suppliedBoard,revision:'board-8'});await host.publish();await page.getByRole('button',{name:'Reset to source',exact:true}).click();await expect.poll(()=>(host.snapshot.userStates[0].values.view as { placements?: { cardId?: string; laneId?: unknown }[]; previous?: { sourceRevision?: unknown }; collapsedIds?: unknown; sourceRevision?: unknown })?.previous?.sourceRevision).toBe('board-7');
 host.setInput('data',suppliedBoard);await host.publish();await expect(page.getByRole('region',{name:'In review',exact:true})).toContainText('Keep retries ordered');await expect(page.getByRole('button',{name:'Send move proposal',exact:true})).toBeEnabled();await page.getByRole('button',{name:'Send move proposal',exact:true}).click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);expect((host.commands.find(command=>command.type==='action.submit')!.payload.payload as { sourceRevision?: unknown }).sourceRevision).toBe('board-7');
});
test('architecture keeps node selection and neighbor context attached to the supplied graph',async({page})=>{
 const {host}=await fixture(page,'ArchitectureCanvas',suppliedGraph);await page.goto('/');await page.getByRole('button',{name:'Bounded parser',exact:true}).click();await expect(page.locator('.architecture-detail')).toContainText('Parses only the supplied resource.');await page.getByRole('button',{name:'Focus neighbors',exact:true}).click();await expect(page.locator('[data-architecture-node="queue"]')).toHaveAttribute('data-dimmed','true');await page.reload();await expect(page.getByRole('button',{name:'Bounded parser',exact:true})).toHaveAttribute('aria-pressed','true');await expect(page.getByRole('button',{name:'Focus neighbors',exact:true})).toHaveAttribute('aria-pressed','true');await page.getByRole('button',{name:'Ask about node',exact:true}).click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);expect(host.commands.find(command=>command.type==='action.submit')!.payload.payload).toEqual({sourceRevision:'architecture-2',nodeId:'parser'});
 host.setInput('data',{...suppliedGraph,revision:'architecture-new'});await host.publish();await page.getByRole('button',{name:'Focus neighbors',exact:true}).click();await expect(page.getByRole('button',{name:'Ask about node',exact:true})).toBeDisabled();await page.getByRole('button',{name:'Bounded parser',exact:true}).click();await expect(page.getByRole('button',{name:'Ask about node',exact:true})).toBeEnabled();
 host.setInput('data',{...suppliedGraph,revision:'architecture-3',nodes:suppliedGraph.nodes.filter(node=>node.id!=='parser'),edges:suppliedGraph.edges.filter(edge=>edge.from!=='parser'&&edge.to!=='parser')});await host.publish();await expect(page.getByRole('button',{name:'Ask about node',exact:true})).toBeDisabled();await expect(page.locator('.architecture-detail')).toHaveCount(0);
});
test('compact architecture fits two connected layers at phone width and retains node selection on reflow',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const spec:TaskSpec={root:'view',elements:{view:{type:'ArchitectureCanvas',props:{dataBinding:'data',stateKey:'view',presentation:'compact'}}}};
 await serveTaskFixture(page,taskFixture(spec,{data:suppliedGraph}));
 await page.goto('/');
 const canvas=page.locator('.architecture-stage');
 const parser=canvas.getByRole('button',{name:'Bounded parser',exact:true});
 await expect(parser).toBeVisible();
 const geometry=()=>canvas.evaluate((stage,edges)=>{
  const nodes=new Map([...stage.querySelectorAll('button[data-architecture-node]')].map(node=>[node.getAttribute('data-architecture-node'),node.getBoundingClientRect()]));
  const stageBox=stage.getBoundingClientRect(),paths=[...stage.querySelectorAll<SVGPathElement>('.architecture-edge')];
  const inBounds=(point:DOMPoint,rect:DOMRect,margin:number)=>point.x>=rect.left+margin&&point.x<=rect.right-margin&&point.y>=rect.top+margin&&point.y<=rect.bottom-margin;
  return {
   columns:new Set([...nodes.values()].map(node=>Math.round(node.x))).size,
   contained:[...nodes.values()].every(node=>node.left>=stageBox.left&&node.right<=stageBox.right),
   connections:paths.length===edges.length&&paths.every((path,index)=>{
    const edge=edges[index],length=path.getTotalLength(),transform=path.getScreenCTM();
    if(!transform||!length)return false;
    const point=(fraction:number)=>path.getPointAtLength(length*fraction).matrixTransform(transform);
    return inBounds(point(0),nodes.get(edge.from)!,-1)&&inBounds(point(1),nodes.get(edge.to)!,-1)&&[.2,.4,.6,.8].every(fraction=>
     [...nodes].every(([id,rect])=>id===edge.from||id===edge.to||!inBounds(point(fraction),rect,1)));
   }),
  };
 },suppliedGraph.edges);
 await expect.poll(geometry).toEqual({columns:2,contained:true,connections:true});
 expect((await canvas.boundingBox())!.height).toBeLessThan(380);
 await parser.click();
 await expect(page.locator('.architecture-detail')).toContainText('Parses only the supplied resource.');
 await expect(page.getByRole('button',{name:/Resource store Resource read/})).toBeVisible();
 await parser.focus();
 await page.setViewportSize({width:360,height:844});
 await expect.poll(async()=>(await geometry()).columns).toBe(1);
 await expect(parser).toBeFocused();
 await expect(parser).toHaveAttribute('aria-pressed','true');
 await page.setViewportSize({width:390,height:844});
 await expect.poll(geometry).toEqual({columns:2,contained:true,connections:true});
 await expect(parser).toBeFocused();
 await expect(parser).toHaveAttribute('aria-pressed','true');
});
test('trace preserves real hierarchy, filters, zoom and honest unavailable timing through reload',async({page})=>{
 const {snapshot,host}=await fixture(page,'TraceWaterfall',suppliedTrace);snapshot.artifacts[0].placement='expanded';await page.goto('/');const unknown=page.getByRole('treeitem',{name:'Legacy adapter',exact:true});await unknown.click();await expect(page.locator('.trace-detail')).toContainText('Timing unavailable');await expect(unknown.locator('.trace-bar')).toHaveCount(0);await choose(page,'Timeline zoom','2x zoom');await page.getByRole('searchbox',{name:'Filter spans',exact:true}).fill('Legacy');await expect(page.getByRole('treeitem')).toHaveCount(2);await page.reload();await expect(page.getByRole('searchbox',{name:'Filter spans',exact:true})).toHaveValue('Legacy');await expect(page.getByRole('combobox',{name:'Timeline zoom',exact:true})).toHaveText('2x zoom');await expect(unknown).toHaveAttribute('aria-selected','true');await page.getByRole('button',{name:'Ask about span',exact:true}).click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);expect(host.commands.find(command=>command.type==='action.submit')!.payload.payload).toEqual({sourceRevision:'trace-4',spanId:'unknown'});
});
test('trace tree keyboard and collapse keep supplied spans discoverable',async({page})=>{
 await fixture(page,'TraceWaterfall',suppliedTrace);await page.goto('/');const root=page.getByRole('treeitem',{name:'Import request',exact:true});await root.focus();await root.press('ArrowDown');await expect(page.getByRole('treeitem',{name:'Validate grant',exact:true})).toBeFocused();await page.getByRole('button',{name:'Collapse Parse document',exact:true}).click();await expect(page.getByRole('treeitem',{name:'Read source bytes',exact:true})).toHaveCount(0);await page.getByRole('searchbox',{name:'Filter spans',exact:true}).fill('source');await expect(page.getByRole('treeitem',{name:'Read source bytes',exact:true})).toBeVisible();await expect(page.getByRole('treeitem',{name:'Parse document',exact:true})).toBeVisible();
});

test('trace evidence connects supplied events only by exact correlation',async({page})=>{
 await page.emulateMedia({reducedMotion:'no-preference'});
 await page.addInitScript(()=>{
  const animate=Element.prototype.animate;
  Element.prototype.animate=function(keyframes,options){
   if(this.classList.contains('trace-evidence'))document.documentElement.dataset.traceEvidenceDuration=String(typeof options==='number'?options:options?.duration);
   return animate.call(this,keyframes,options);
  };
 });
 const spec={root:'trace',elements:{trace:{type:'TraceWaterfall',props:{dataBinding:'trace',stateKey:'trace',eventsBinding:'events'}}}};
 const trace={...suppliedTrace,spans:suppliedTrace.spans.map(span=>span.id==='parse'?{...span,correlationId:'import-12'}:span)};
 const events={events:[
  {id:'parser-limit',message:'Parser reached page limit',level:'error',correlationId:'import-12',timestamp:'2026-10-30T16:42:02Z',detail:'Page 51 is outside the supplied limit.'},
  {id:'other',message:'Checkout assertion failed',level:'error',correlationId:'checkout-17',timestamp:'2026-10-30T16:42:02Z'},
 ]};
 const host=await serveTaskFixture(page,taskFixture(spec,{trace,events}));await page.goto('/');
 const evidence=page.getByRole('region',{name:'Selected span evidence',exact:true});
 await page.getByRole('treeitem',{name:'Parse document',exact:true}).click();
 await expect(page.locator('html')).toHaveAttribute('data-trace-evidence-duration','160');
 await expect(evidence).toContainText('170 ms');
 await evidence.getByText('Parser reached page limit',{exact:true}).click();
 await expect(evidence).toContainText('Page 51 is outside');
 await expect(evidence).toContainText('import-12');
 await expect(evidence.getByText('Checkout assertion failed',{exact:true})).not.toBeVisible();
 await page.emulateMedia({reducedMotion:'reduce'});
 const span=page.getByRole('treeitem',{name:'Legacy adapter',exact:true});
 await span.click();
 await expect(evidence).toContainText('Timing unavailable');
 await expect(evidence).toContainText('No log link was supplied for this step.');
 const reduced=Number(await page.locator('html').getAttribute('data-trace-evidence-duration'));
 expect(reduced).toBeGreaterThan(0);
 expect(reduced).toBeLessThanOrEqual(80);
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
});

test.describe('saved latency log separation at 1920 × 1080',()=>{
 test.use({viewport:{width:1920,height:1080},deviceScaleFactor:1});
 function savedLatencyFixture() {
  const scene=taskDesignScenes().find(candidate=>candidate.id==='investigation-latency')!;
  const snapshot=taskFixture(scene.spec,scene.inputs,scene.values);
  snapshot.artifacts[0].actions.investigateEvent={kind:'agent'};
  return snapshot;
 }
 const parseSpan=(page:Page)=>page.getByRole('treeitem',{name:'Parse document',exact:true});
 const spanEvidence=(page:Page)=>page.getByRole('region',{name:'Selected span evidence',exact:true});
 const sourceTrigger=(page:Page)=>page.getByRole('button',{name:'Supplied logs',exact:true});

 test('removes the copied source records from a span without a log link',async({page})=>{
  const host=await serveTaskFixture(page,savedLatencyFixture());
  await page.goto('/');
  const span=parseSpan(page),evidence=spanEvidence(page);
  await span.click();
  await expect(span).toBeFocused();
  await expect(span).toHaveAttribute('aria-selected','true');
  await expect(evidence).toContainText('170 ms');
  await expect(evidence).toContainText('48 ms');
  await expect(evidence).toContainText('No log link supplied.');
  await expect(evidence.getByText('Other supplied events (4)',{exact:true})).toHaveCount(0,{timeout:2000});

  const trigger=sourceTrigger(page);
  await expect(trigger).toHaveCount(1);
  await expect(trigger).toHaveAttribute('aria-expanded','false');
  await trigger.focus();
  await trigger.press('Enter');
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded','true');
  const logList=page.getByRole('listbox',{name:'Log events',exact:true});
  await expect(logList.getByRole('option')).toHaveCount(4);
  const failure=logList.getByRole('option',{name:'error: Quantity assertion failed',exact:true});
  await failure.click();
  await expect(failure).toHaveAttribute('aria-selected','true');
  const event=page.getByRole('region',{name:'Checkout investigation',exact:true});
  await event.getByText('Event details',{exact:true}).click();
  await expect(event.getByText('Expected total 24; received 12.',{exact:false})).toBeVisible();
  await expect(span).toHaveAttribute('aria-selected','true');
  await expect(evidence.getByText('Quantity assertion failed',{exact:true})).toHaveCount(0);
  await expect.poll(()=>host.snapshot.userStates[0].values).toMatchObject({
   selectedSpan:{selectedId:'parse',sourceRevision:'review-trace-1'}, otherLogsOpen:true, event:{selectedId:'failure'},
  });
  expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);

  await page.reload();
  await expect(trigger).toHaveAttribute('aria-expanded','true');
  await expect(span).toHaveAttribute('aria-selected','true');
  await expect(failure).toHaveAttribute('aria-selected','true');
  await event.getByRole('button',{name:'Investigate event',exact:true}).click();
  await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').map(command=>{
   const {actionId,payload}=command.payload;
   return {actionId,payload};
  })).toEqual([{actionId:'investigateEvent',payload:{eventId:'failure',correlationId:'checkout-17'}}]);
 });


 function desktopLatencyFixture() {
  const scene=taskDesignScenes().find(candidate=>candidate.id==='investigation-latency')!;
  const snapshot=savedLatencyFixture();
  snapshot.messages[0].content=scene.request;
  snapshot.messages[0].role='user';
  snapshot.artifacts[0].title=scene.title;
  snapshot.threads[0].title=scene.threadTitle??'Task review';
  snapshot.threads[0].projectName='Task-specific interface review';
  snapshot.settings.theme='dark';
  return snapshot;
 }
 const desktopLatencyArtifact=(page:Page)=>page.getByRole('region',{name:'Investigate document latency',exact:true});
 const logPanel=(page:Page)=>page.getByRole('region',{name:'Supplied logs',exact:true});
 const logExplorer=(page:Page)=>desktopLatencyArtifact(page).getByRole('region',{name:'Checkout investigation',exact:true});

 async function desktopLatencyGeometry(page:Page) {
  return desktopLatencyArtifact(page).evaluate(card=>{
   const viewport=card.closest('.conversation-scroll,.scoped-conversation-transcript')!;
   const scroll=viewport.getBoundingClientRect(),header=card.querySelector('.artifact-header')!.getBoundingClientRect();
   const composer=document.querySelector('.composer-dock')?.getBoundingClientRect();
   const marks=[
    ['trend','.everyday-stat-evidence .everyday-trend'],
    ['ruler','.trace-ruler'],
    ['selected span','.trace-span[aria-selected=true]'],
    ['selected timing','.trace-detail'],
   ].map(([label,selector])=>{
    const bounds=card.querySelector(selector)!.getBoundingClientRect();
    return {label,top:bounds.top,bottom:bounds.bottom};
   });
   return {
    cardRight:card.getBoundingClientRect().right,scrollTop:viewport.scrollTop,
    top:Math.max(scroll.top,header.bottom),bottom:Math.min(scroll.bottom,composer?.top??Infinity),
    right:scroll.right,marks,
   };
  });
 }

 test('keeps the desktop latency evidence visible while inspecting the original log record',async({page})=>{
  const host=await serveTaskFixture(page,desktopLatencyFixture());
  await page.goto('/');
  const artifact=desktopLatencyArtifact(page),trend=artifact.getByRole('img',{name:'Response time trend',exact:true});
  const span=parseSpan(page),trigger=sourceTrigger(page),panel=logPanel(page),explorer=logExplorer(page);
  const rows=explorer.getByRole('listbox',{name:'Log events',exact:true}).getByRole('option');
  const search=explorer.getByRole('searchbox',{name:'Search logs',exact:true});
  const failure=explorer.getByRole('option',{name:'error: Quantity assertion failed',exact:true});
  const eventDetails=explorer.getByText('Event details',{exact:true});
  const sourceText=explorer.getByText('Expected total 24; received 12.',{exact:false});
  const investigate=explorer.getByRole('button',{name:'Investigate event',exact:true});
  await artifact.getByRole('tab',{name:'Response time',exact:true}).click();
  await span.click();
  await expect(trend).toBeInViewport({ratio:1});
  await expect(artifact.getByRole('heading',{name:'Response time trend',exact:true})).toHaveCount(1);
  await expect(artifact.getByRole('heading',{name:'Import request trace',exact:true})).toHaveCount(1);
  await expect(artifact.getByText('Last 7 days',{exact:true})).toHaveCount(1);
  await expect(artifact.getByText('Cost unavailable',{exact:true})).toHaveCount(0);
  await expect(artifact.getByRole('tab',{name:'Cost',exact:true})).toBeVisible();
  const measure=artifact.getByRole('region',{name:'Selected statistic',exact:true});
  await expect(measure.getByText('Response time',{exact:true})).toHaveCount(0);
  const initial=await desktopLatencyGeometry(page);
  const checkEvidence=async(step:string)=>{
   await expect(trend,`response-time plot after ${step}`).toBeInViewport({ratio:1});
   const current=await desktopLatencyGeometry(page);
   expect(Math.abs(current.scrollTop-initial.scrollTop),`outer scroll after ${step}`).toBeLessThanOrEqual(2);
   for(const [index,mark] of current.marks.entries()){
    expect(mark.top,`${mark.label} clears the sticky title after ${step}`).toBeGreaterThanOrEqual(current.top-1);
    expect(mark.bottom,`${mark.label} clears the composer after ${step}`).toBeLessThanOrEqual(current.bottom+1);
    expect(Math.abs(mark.top-initial.marks[index].top),`${mark.label} remains in place after ${step}`).toBeLessThanOrEqual(2);
   }
  };

  await trigger.focus();
  await trigger.press('Enter');
  await expect(trigger).toBeFocused();
  await expect(panel).toBeVisible();
  await expect(panel).not.toHaveAttribute('aria-modal','true');
  await expect(panel.getByRole('heading',{name:'Checkout investigation',exact:true})).toHaveCount(1);
  await expect(panel.getByText('Supplied logs',{exact:true})).toHaveCount(0);
  await expect(artifact.locator('.log-explorer')).toHaveCount(1);
  await expect(rows).toHaveCount(4);
  const panelBounds=(await panel.boundingBox())!;
  expect(panelBounds.x).toBeGreaterThan(initial.cardRight);
  expect(panelBounds.x+panelBounds.width).toBeLessThanOrEqual(initial.right+1);
  expect(panelBounds.y+panelBounds.height).toBeLessThanOrEqual(initial.bottom+1);
  await checkEvidence('opening logs');

  await failure.click();
  await expect(failure).toBeFocused();
  await expect(failure).toHaveAttribute('aria-selected','true');
  await eventDetails.click();
  await expect(sourceText).toBeVisible();
  await checkEvidence('opening the selected event details');
  for(const target of [sourceText,investigate]){
   await expect.poll(()=>target.evaluate(node=>{
    const {x,y,width,height}=node.getBoundingClientRect();
    return [y+2,y+height/2,y+height-2].every(point=>node.contains(document.elementFromPoint(x+width/2,point)));
   }),{message:`hit target ${await target.textContent()}`}).toBe(true);
  }
  await expect(span).toHaveAttribute('aria-selected','true');
  await expect(spanEvidence(page)).toContainText('170 ms');
  await expect(spanEvidence(page)).toContainText('No log link supplied.');
  await expect(spanEvidence(page).getByRole('heading',{name:'Related log events',exact:true})).toHaveCount(0);
  expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);

  await eventDetails.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded','false');
  await expect(panel).toBeHidden();
  await trigger.press('Enter');
  await panel.getByRole('button',{name:'Close supplied logs',exact:true}).click();
  await expect(trigger).toBeFocused();
  await expect(panel).toBeHidden();
  await trigger.press('Enter');
  await page.keyboard.press('Tab');
  expect(await panel.evaluate(element=>element.contains(document.activeElement))).toBe(true);
  if(!await search.evaluate(node=>document.activeElement===node))await page.keyboard.press('Tab');
  await expect(search).toBeFocused();
  await page.keyboard.type('quantity');
  await expect(rows).toHaveCount(1);
  await expect(failure).toHaveAttribute('aria-selected','true');
  await checkEvidence('typing a filter');
  await expect(search).toBeFocused();
  await expect.poll(()=>host.snapshot.userStates[0].values).toMatchObject({
   metric:'latency',selectedSpan:{selectedId:'parse',sourceRevision:'review-trace-1'},
   otherLogsOpen:true,event:{selectedId:'failure',query:'quantity'},
  });
  await page.reload();
  await expect(trigger).toHaveAttribute('aria-expanded','true');
  await expect(span).toHaveAttribute('aria-selected','true');
  await expect(search).toHaveValue('quantity');
  await expect(failure).toHaveAttribute('aria-selected','true');
  await checkEvidence('restoring the source');
  expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  await investigate.click();
  await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').map(command=>{
   const {actionId,payload}=command.payload;
   return {actionId,payload};
  })).toEqual([{actionId:'investigateEvent',payload:{eventId:'failure',correlationId:'checkout-17'}}]);
  await checkEvidence('submitting the existing investigation action');
 });

 test('scrolls long latency logs locally while the selected span stays in view',async({page})=>{
  const host=await serveTaskFixture(page,desktopLatencyFixture());
  host.setInput('logs',{
   title:'Checkout investigation',
   events:Array.from({length:40},(_,index)=>({
    id:`event-${index+1}`,level:'info',message:`Supplied log record ${index+1}`,
    ...(index===39?{detail:'Long event evidence remains attached to this record.'}:{}),
   })),
  });
  await page.goto('/');
  await parseSpan(page).click();
  const initial=await desktopLatencyGeometry(page),trigger=sourceTrigger(page);
  await trigger.press('Enter');
  const panel=logPanel(page),list=logExplorer(page).getByRole('listbox',{name:'Log events',exact:true});
  await expect(panel.locator('.disclosure-branch-region')).toHaveAttribute('data-motion-phase','open');
  await expect(list.getByRole('option')).toHaveCount(40);
  await list.getByRole('option',{name:'info: Supplied log record 1',exact:true}).press('End');
  const tail=list.getByRole('option',{name:'info: Supplied log record 40',exact:true});
  await expect(tail).toBeFocused();
  await expect(tail).toHaveAttribute('aria-selected','true');
  await expect.poll(()=>panel.evaluate(node=>node.scrollTop)).toBeGreaterThan(0);
  await expect(tail).toBeInViewport({ratio:.99});
  expect(await tail.evaluate(node=>{
   const {x,y,width,height}=node.getBoundingClientRect();
   return node.contains(document.elementFromPoint(x+width/2,y+height/2));
  })).toBe(true);
  const view=await desktopLatencyGeometry(page);
  expect(Math.abs(view.scrollTop-initial.scrollTop)).toBeLessThanOrEqual(2);
  await expect(desktopLatencyArtifact(page).getByRole('img',{name:'Response time trend',exact:true})).toBeInViewport({ratio:1});
  await expect(spanEvidence(page)).toContainText('170 ms');
  expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
 });


 test('cues only the log panel and respects reduced and off motion',async({page})=>{
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.addInitScript(()=>{
   const animate=Element.prototype.animate;
   Element.prototype.animate=function(keyframes,options){
    if(this.classList.contains('latency-log-panel')){
     document.documentElement.dataset.r14PanelMotion=JSON.stringify({
      frames:keyframes,duration:typeof options==='number'?options:options?.duration,
     });
    }
    return animate.call(this,keyframes,options);
   };
  });
  await serveTaskFixture(page,desktopLatencyFixture());
  await page.goto('/');
  await parseSpan(page).click();
  const trigger=sourceTrigger(page),panel=logPanel(page),root=page.locator('html');
  const initial=await desktopLatencyGeometry(page);
  const open=async()=>{
   await root.evaluate(node=>delete (node as HTMLElement).dataset.r14PanelMotion);
   await trigger.press('Enter');
   await expect(panel).toBeVisible();
   await expect(panel.locator('.disclosure-branch-region')).toHaveAttribute('data-motion-phase','open');
   await expect(trigger).toBeFocused();
   const current=await desktopLatencyGeometry(page);
   expect(Math.abs(current.scrollTop-initial.scrollTop)).toBeLessThanOrEqual(2);
   expect(current.marks).toEqual(initial.marks);
  };
  const cue=async()=>{
   await expect(root).toHaveAttribute('data-r14-panel-motion',/\{/);
   const result=JSON.parse((await root.getAttribute('data-r14-panel-motion'))!) as {duration:number;frames:Keyframe[]};
   expect(result.frames.length).toBeGreaterThan(1);
   expect(result.frames[0].opacity).toBeLessThan(1);
   expect(result.frames.at(-1)?.opacity).toBe(1);
   expect(result.frames.every(frame=>frame.transform===undefined)).toBe(true);
   return result.duration;
  };

  await open();
  expect(await cue()).toBe(140);
  await trigger.press('Escape');
  await expect(panel).toBeHidden();

  await page.emulateMedia({reducedMotion:'reduce'});
  await open();
  const reduced=await cue();
  expect(reduced).toBeGreaterThan(0);
  expect(reduced).toBeLessThanOrEqual(80);
  await trigger.press('Escape');
  await expect(panel).toBeHidden();

  await page.emulateMedia({reducedMotion:'no-preference'});
  await root.evaluate(node=>{(node as HTMLElement).dataset.motion='off';});
  await open();
  await expect(root).not.toHaveAttribute('data-r14-panel-motion',/\{/);
 });

 test('keeps only exact log matches beside the span and all records in the source list',async({page})=>{
  const host=await serveTaskFixture(page,savedLatencyFixture());
  const timestamp='2026-10-30T16:42:02Z';
  host.setInput('trace',{
   ...suppliedTrace,
   spans:suppliedTrace.spans.map(span=>span.id==='parse'?{...span,correlationId:'import-12'}:
    span.id==='grant'?{...span,correlationId:'grant-6'}:span),
  });
  const logs={events:[
   {id:'match',message:'Parser reached page limit',level:'error',correlationId:'import-12',timestamp},
   {id:'prefix',message:'Another import failed',level:'error',correlationId:'import-12-extra',timestamp},
   {id:'case',message:'Different case failed',level:'error',correlationId:'IMPORT-12',timestamp},
   {id:'absent',message:'Unlinked event failed',level:'error',timestamp},
  ]};
  host.setInput('logs',logs);
  await page.goto('/');
  const span=parseSpan(page),evidence=spanEvidence(page);
  await span.click();
  await expect(evidence.getByText('Parser reached page limit',{exact:true})).toBeVisible();
  await expect(evidence.getByRole('heading',{name:'Linked logs',exact:true})).toHaveCount(1);
  await expect(evidence.getByText('Another import failed',{exact:true})).toHaveCount(0);
  await expect(evidence.getByText('Different case failed',{exact:true})).toHaveCount(0);
  await expect(evidence.getByText('Unlinked event failed',{exact:true})).toHaveCount(0);

  await sourceTrigger(page).click();
  const list=page.getByRole('listbox',{name:'Log events',exact:true});
  await expect(list.getByRole('option')).toHaveCount(4);
  for(const message of ['Parser reached page limit','Another import failed','Different case failed','Unlinked event failed']){
   await expect(list.getByRole('option',{name:`error: ${message}`,exact:true})).toBeVisible();
  }

  const unmatched=page.getByRole('treeitem',{name:'Validate grant',exact:true});
  await unmatched.click();
  await expect(evidence).toContainText('No logs match this ID.');
  await expect(evidence.getByText('Parser reached page limit',{exact:true})).toHaveCount(0);
  await expect.poll(()=>host.snapshot.userStates[0].values.selectedSpan).toMatchObject({sourceRevision:'trace-4',selectedId:'grant'});
  host.setInput('logs',{events:'invalid source'});
  await host.publish();
  await expect(evidence).toContainText('Log source unavailable.');
  await expect(page.getByText('Logs are unavailable from the connected source.',{exact:true})).toBeVisible();
  await expect(unmatched).toHaveAttribute('aria-selected','true');
  expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
 });

 for(const arrangement of ['absent','different source','active disclosure'] as const){
  test(`retains the trace log list for the ${arrangement} arrangement`,async({page})=>{
   const snapshot=savedLatencyFixture(),spec=snapshot.artifacts[0].spec!;
   if(arrangement==='absent'){
    spec.elements.latency.children=['trend','spans'];
    delete spec.elements.additionalLogs;
    delete spec.elements.logs;
   }else if(arrangement==='different source'){
    spec.elements.spans.props.eventsBinding='traceLogs';
    const source=snapshot.data.find(entry=>entry.id==='input-logs')!;
    snapshot.data.push({...source,id:'input-traceLogs'});
    snapshot.artifacts[0].bindings.traceLogs={mode:'live',id:'input-traceLogs'};
   }else{
    spec.elements.additionalLogs.props.onOpenActionId='ask';
   }
   const host=await serveTaskFixture(page,snapshot);
   await page.goto('/');
   await parseSpan(page).click();
   const evidence=spanEvidence(page);
   const other=evidence.getByText('Other supplied events (4)',{exact:true});
   await expect(other).toBeVisible();
   await other.click();
   await expect(evidence.getByText('Quantity assertion failed',{exact:true})).toBeVisible();
   await expect(sourceTrigger(page)).toHaveCount(0);
   if(arrangement!=='absent')await expect(page.getByRole('button',{name:'Other logs',exact:true})).toBeVisible();
   expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
  });
 }

 test('opens the source in place with the existing motion and keyboard focus',async({page})=>{
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.addInitScript(()=>{
   const animate=Element.prototype.animate;
   Element.prototype.animate=function(keyframes,options){
    if(this.classList.contains('trace-evidence'))document.documentElement.dataset.traceEvidenceDuration=String(typeof options==='number'?options:options?.duration);
    return animate.call(this,keyframes,options);
   };
   document.addEventListener('keydown',event=>{
    const button=event.target instanceof HTMLElement?event.target.closest('button'):null;
    if(event.key!=='Enter'||button?.textContent?.trim()!=='Supplied logs'||button.getAttribute('aria-expanded')!=='false')return;
    const branch=button.closest('.disclosure-node')?.querySelector('.disclosure-branch-region');
    if(!branch)return;
    const root=document.documentElement;
    delete root.dataset.testLogDisclosureHeights;
    const heights=[branch.getBoundingClientRect().height],deadline=performance.now()+3000;
    const sample=()=>{
     heights.push(branch.getBoundingClientRect().height);
     if(branch.getAttribute('data-motion-phase')==='open'||performance.now()>deadline){
      root.dataset.testLogDisclosureHeights=JSON.stringify(heights);
     }else requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
   },{capture:true});
  });
  await serveTaskFixture(page,desktopLatencyFixture());
  await page.goto('/');
  // Constrain the conversation pane while keeping the native desktop viewport.
  await page.addStyleTag({content:'.conversation-frame { width: min(1120px, 100%); align-self: end; }'});
  const root=page.locator('html'),span=parseSpan(page),trigger=sourceTrigger(page);
  await span.click();
  await expect(root).toHaveAttribute('data-trace-evidence-duration','160');
  const layout=await desktopLatencyGeometry(page);
  expect(layout.right-layout.cardRight).toBeLessThan(250);
  await trigger.focus();
  await trigger.press('Enter');
  await expect(root).toHaveAttribute('data-test-log-disclosure-heights',/\[/);
  await expect(trigger).toBeFocused();
  const full=JSON.parse((await root.getAttribute('data-test-log-disclosure-heights'))!) as number[];
  const finalHeight=full.at(-1)!;
  expect(full[0]).toBe(0);
  expect(finalHeight).toBeGreaterThan(0);
  expect(full.some(height=>height>0&&height<finalHeight)).toBe(true);
  const fallback=(await logExplorer(page).boundingBox())!;
  expect(fallback.x+fallback.width).toBeLessThanOrEqual(layout.cardRight+1);

  await page.emulateMedia({reducedMotion:'reduce'});
  await trigger.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded','false');
  await page.getByRole('treeitem',{name:'Validate grant',exact:true}).click();
  const reduced=Number(await root.getAttribute('data-trace-evidence-duration'));
  expect(reduced).toBeGreaterThan(0);
  expect(reduced).toBeLessThanOrEqual(80);
  await trigger.focus();
  await trigger.press('Enter');
  await expect(root).toHaveAttribute('data-test-log-disclosure-heights',/\[/);
  const reducedHeights=JSON.parse((await root.getAttribute('data-test-log-disclosure-heights'))!) as number[];
  expect(reducedHeights).toHaveLength(2);
  expect(reducedHeights[0]).toBe(0);
  expect(reducedHeights[1]).toBeCloseTo(finalHeight,0);
  await expect(trigger).toBeFocused();
 });
});

test('a linked board leaves short lanes compact and keeps move controls with the selected card',async({page})=>{
 const spec={root:'board',elements:{board:{type:'WorkflowBoard',props:{dataBinding:'board',stateKey:'board',actionId:'ask',related:{
  inspectorStateKey:'inspector',architecture:{dataBinding:'architecture',stateKey:'architectureView',tabLabel:'Architecture'},
 }}}}};
 const board={...suppliedBoard,cards:suppliedBoard.cards.map(card=>card.id==='grant'?{...card,evidence:{architecture:{revision:'architecture-2',nodeId:'parser'}}}:card)};
 const host=await serveTaskFixture(page,taskFixture(spec,{board,architecture:suppliedGraph}));
 await page.goto('/');
 const empty=page.getByRole('region',{name:'Prepared',exact:true});
 await expect(empty).toBeVisible();
 expect((await empty.boundingBox())!.height).toBeLessThan(115);
 await page.getByRole('button',{name:'Bound document grants',exact:true}).click();
 const selected=page.locator('.workflow-selected');
 await expect(selected.getByRole('button',{name:'Inspect architecture: Bounded parser',exact:true})).toBeVisible();
 await expect(selected.getByRole('combobox',{name:'Move selected card',exact:true})).toBeVisible();
 await choose(page,'Move selected card','In review');
 const chooser=page.getByRole('region',{name:'Proposed lane changes',exact:true});
 await expect(chooser).toContainText('Ready → In review');
 await chooser.getByRole('button',{name:'Send move proposal',exact:true}).click();
 await expect.poll(()=>host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({sourceRevision:'board-7',moves:[{cardId:'grant',fromLaneId:'ready',toLaneId:'review'}]});
 await page.setViewportSize({width:390,height:844});
 await expect(selected.getByRole('combobox',{name:'Move selected card',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('desktop linked workflow keeps its proposed move and selected trace in view together', async ({page})=>{
 await page.setViewportSize({width:1920,height:1080});
 const scene=taskDesignScenes().find(scene=>scene.id==='work-objects')!;
 const snapshot=taskFixture(scene.spec,scene.inputs,{trace:{query:'Parse',status:'error',collapsedIds:['request'],zoom:2}});
 snapshot.artifacts[0].actions.proposeMove={kind:'agent'};
 snapshot.artifacts[0].actions.inspectSpan={kind:'agent'};
 const host=await serveTaskFixture(page,snapshot);
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 await page.goto('/');
 expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
 const grant=page.getByRole('button',{name:'Bound document grants',exact:true});
 await grant.press('Enter');
 await page.getByRole('button',{name:'Inspect architecture: Bounded parser',exact:true}).press('Enter');
 await expect(page.getByRole('button',{name:'Bounded parser',exact:true})).toHaveAttribute('aria-pressed','true');
 await grant.press('Alt+ArrowRight');
 await expect(grant).toBeFocused();
 await expect(page.getByRole('region',{name:'In review',exact:true})).toContainText('Bound document grants');
 const proposal=page.getByRole('region',{name:'Proposed lane changes',exact:true});
 await expect(proposal).toContainText('Ready → In review');
 const follow=page.getByRole('button',{name:'Inspect trace: Validate grant',exact:true});
 await follow.press('Enter');
 await expect(follow).toBeFocused();
 const trace=page.getByRole('tabpanel',{name:'Trace',exact:true});
 const span=trace.getByRole('treeitem',{name:'Validate grant',exact:true});
 await expect(span).toHaveAttribute('aria-selected','true');
 await expect(span).toHaveAttribute('tabindex','0');
 await expect(trace.getByRole('treeitem',{name:'Import request',exact:true})).toHaveAttribute('aria-expanded','true');
 await expect(trace.getByRole('searchbox',{name:'Filter spans',exact:true})).toHaveValue('');
 await expect(trace.locator('.trace-detail')).toContainText('32 ms');
 await expect(trace.locator('.trace-detail')).toContainText('12 ms');
 await page.waitForTimeout(300);
 const boardTop=await page.locator('.workflow-lanes').evaluate(node=>node.getBoundingClientRect().top);
 const titleBottom=await page.locator('.artifact-header').evaluate(node=>node.getBoundingClientRect().bottom);
 expect(boardTop).toBeGreaterThanOrEqual(titleBottom);
 await expect(proposal).toBeInViewport({ratio:1});
 await expect(span).toBeInViewport({ratio:1});
 await expect(trace.locator('.trace-detail')).toBeInViewport({ratio:1});
 const timeline=(await trace.locator('.trace-scroll').boundingBox())!;
 const detail=(await trace.locator('.trace-detail').boundingBox())!;
 expect(detail.x).toBeGreaterThan(timeline.x+timeline.width);
 await expect.poll(()=>host.snapshot.userStates[0].values.trace).toMatchObject({selectedId:'grant',sourceRevision:'review-trace-1',zoom:2});
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
 await proposal.getByRole('button',{name:'Send move proposal',exact:true}).click();
 await expect.poll(()=>host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({sourceRevision:'review-board-1',moves:[{cardId:'grant',fromLaneId:'ready',toLaneId:'review'}]});
});

type WorkflowMotion='full'|'reduced'|'off';
type WorkflowCue={duration:number;frames:Keyframe[];insideAction:boolean};
const actionPalette={
 ready:['--accent-ink','--accent-solid'],
 sending:['--accent-fg','--accent-bg'],
 sent:['--success-fg','--success-bg'],
} as const;

async function expectActionPalette(action:Locator,labelSelector:string,phase:keyof typeof actionPalette){
 const [foregroundToken,backgroundToken]=actionPalette[phase];
 const phaseExpect=expect.configure({soft:true});
 await phaseExpect.poll(()=>action.evaluate((node,options)=>{
  const activeLabel=node.querySelector(options.labelSelector)!;
  const probe=document.createElement('span');
  probe.style.position='absolute';
  probe.style.color=`var(${options.foregroundToken})`;
  probe.style.backgroundColor=`var(${options.backgroundToken})`;
  node.parentElement!.append(probe);
  const expected=getComputedStyle(probe);
  const foreground=getComputedStyle(activeLabel).color,background=getComputedStyle(node).backgroundColor;
  const result={foreground,background,expectedForeground:expected.color,expectedBackground:expected.backgroundColor};
  probe.remove();
  return {...result,foregroundMatches:result.foreground===result.expectedForeground,backgroundMatches:result.background===result.expectedBackground};
 },{labelSelector,foregroundToken,backgroundToken}),{message:`The ${phase} action uses its semantic colors`,timeout:1500})
  .toMatchObject({foregroundMatches:true,backgroundMatches:true});
}

async function savedWorkflowFixture(page:Page,motion:WorkflowMotion,action?:Parameters<typeof serveTaskFixture>[2]){
 const scene=taskDesignScenes().find(item=>item.id==='work-objects')!;
 const snapshot=taskFixture(structuredClone(scene.spec),structuredClone(scene.inputs),structuredClone(scene.values??{}));
 snapshot.artifacts[0].title=scene.title;
 for(const actionId of ['proposeMove','inspectNode','inspectSpan'])snapshot.artifacts[0].actions[actionId]={kind:'agent'};
 snapshot.messages[0].role='user';
 snapshot.messages[0].content=scene.request;
 snapshot.threads[0].title=scene.threadTitle??scene.title;
 snapshot.threads[0].projectName='Task-specific interface review';
 snapshot.settings.theme='dark';
 if(motion==='off')snapshot.settings.preferences={motion:'off'};
 await page.setViewportSize({width:1920,height:1080});
 await page.emulateMedia({reducedMotion:motion==='reduced'?'reduce':'no-preference'});
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 return {scene,snapshot,host:await serveTaskFixture(page,snapshot,action)};
}

async function watchTraceWidths(layout:Locator){
 return layout.evaluateHandle(node=>{
  const scroll=node.querySelector<HTMLElement>('.trace-scroll')!;
  const ruler=node.querySelector('.trace-ruler>div')!;
  const failedTrack=node.querySelector('[data-trace-span="parse"] .trace-track')!;
  const failedBar=failedTrack.querySelector('.trace-bar')!;
  const read=()=>{
   const plot=ruler.getBoundingClientRect(),bar=failedBar.getBoundingClientRect(),box=scroll.getBoundingClientRect();
   const offsets=[...node.querySelectorAll('.trace-track')].flatMap(track=>{
    const row=track.getBoundingClientRect();
    return [Math.abs(row.left-plot.left),Math.abs(row.width-plot.width)];
   });
   return {width:box.width,gap:node.getBoundingClientRect().width-box.width,
    error:Math.max(...offsets,Math.abs(box.right-scroll.clientLeft-plot.right),
     Math.abs(bar.left-plot.left-plot.width*48/240),Math.abs(bar.width-plot.width*170/240))};
  };
  let frame=0,samples:ReturnType<typeof read>[]=[];
  const observed=new Map<string,number>();
  const sample=()=>{
   samples.push(read());
   for(const animation of node.getAnimations())if(animation instanceof CSSTransition){
    observed.set(animation.transitionProperty,Number(animation.effect?.getTiming().duration));
   }
   frame=requestAnimationFrame(sample);
  };
  return {read,start(){samples=[];observed.clear();sample();},finish(){
   cancelAnimationFrame(frame);samples.push(read());return {samples,transitions:[...observed]};
  }};
 });
}

for(const motion of ['full','reduced','off'] as const)test(`desktop saved workflow trace uses the available width until span evidence (${motion})`,async({page})=>{
 const {host,scene}=await savedWorkflowFixture(page,motion);
 await page.goto('/');
 expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
 const tab=page.getByRole('tab',{name:'Trace',exact:true});
 await tab.press('Enter');
 await expect(tab).toBeFocused();
 const trace=page.getByRole('tabpanel',{name:'Trace',exact:true}).locator('.trace-waterfall');
 const layout=trace.locator('.trace-evidence-layout'),waterfall=layout.locator('.trace-scroll');
 const tree=trace.getByRole('tree',{name:'Supplied spans',exact:true});
 const evidence=trace.getByRole('region',{name:'Selected span evidence',exact:true});
 const hint=trace.locator('.work-object-heading').getByText('Select a span',{exact:true});
 const rows=tree.getByRole('treeitem'),row=(name:string)=>tree.getByRole('treeitem',{name,exact:true});
 const root=row('Import request'),grant=row('Validate grant'),legacy=row('Legacy adapter');
 const ruler=trace.locator('.trace-ruler>div>span');
 const ticks=['0 ms','60 ms','120 ms','180 ms','240 ms'];
 await expect(root).toHaveAttribute('tabindex','0');
 await expect(tree.getByRole('treeitem',{selected:true})).toHaveCount(0);
 await expect(rows).toHaveCount(5);
 await expect(ruler).toHaveText(ticks);
 await expect(legacy).toContainText('Timing unavailable');
 await expect(legacy.locator('.trace-bar')).toHaveCount(0);
 await expect(evidence).toHaveCount(0);
 await expect(trace.locator('.trace-evidence')).toHaveCount(0);
 await expect(hint).toBeVisible();
 const watcher=await watchTraceWidths(layout);
 const geometry=()=>watcher.evaluate(recording=>recording.read());
 const width=async()=>(await geometry()).width;
 await expect.poll(async()=>(await geometry()).error).toBeLessThan(1);
 expect((await geometry()).gap,'Only inspected source evidence should reserve width beside the waterfall').toBeLessThan(1);
 const fullWidth=await width();
 const waterfallNode=await waterfall.elementHandle(),treeNode=await tree.elementHandle(),rootNode=await root.elementHandle(),grantNode=await grant.elementHandle();

 const finishMotion=async(start:number,end:number)=>{
  const {samples,transitions}=await watcher.evaluate(recording=>recording.finish());
  const low=Math.min(start,end),high=Math.max(start,end);
  const intermediate=samples.filter(sample=>sample.width>low+1&&sample.width<high-1);
  expect(samples[0].width).toBeCloseTo(start,0);
  expect(samples.at(-1)!.width).toBeCloseTo(end,0);
  expect(Math.max(...samples.map(sample=>sample.error)),'The ruler, rows and source bar remain aligned at every measured width').toBeLessThan(1);
  if(motion==='full'){
   expect(transitions.map(([property])=>property).sort()).toEqual(['column-gap','grid-template-columns']);
   expect(transitions.map(([,duration])=>duration)).toEqual([160,160]);
   expect(intermediate.length).toBeGreaterThan(0);
  }else{
   expect(transitions).toEqual([]);
   expect(intermediate).toEqual([]);
  }
 };

 await watcher.evaluate(recording=>recording.start());
 await root.press('ArrowDown');
 await expect(grant).toBeFocused();
 await expect(grant).toHaveAttribute('aria-selected','true');
 await expect(grant).toHaveAttribute('tabindex','0');
 await expect(evidence).toBeVisible();
 await expect(evidence.getByRole('heading',{name:'Validate grant',exact:true})).toBeVisible();
 await expect(evidence).toContainText('12 ms');
 await expect(evidence).toContainText('32 ms');
 await expect(evidence.getByRole('button',{name:'Ask about span',exact:true})).toBeEnabled();
 await expect(hint).toHaveCount(0);
 await expect(rows).toHaveCount(5);
 await expect(ruler).toHaveText(ticks);
 await expect.poll(width).toBeCloseTo(531,0);
 const splitWidth=await width();
 await finishMotion(fullWidth,splitWidth);
 const after=await waterfall.boundingBox(),aside=await evidence.boundingBox();
 expect(aside!.x).toBeGreaterThan(after!.x+after!.width);
 await expect(grant).toBeFocused();
 expect(await grant.evaluate((current,original)=>current===original,grantNode)).toBe(true);
 await expect.poll(()=>host.snapshot.userStates[0].values.trace).toMatchObject({selectedId:'grant',sourceRevision:'review-trace-1'});

 await root.focus();
 await watcher.evaluate(recording=>recording.start());
 const supply=scene.inputs.trace as TraceData;
 host.setInput('trace',{...supply,revision:'review-trace-2',spans:supply.spans.filter(span=>span.id!=='grant')});
 await host.publish();
 await expect(grant).toHaveCount(0);
 await expect(evidence).toHaveCount(0);
 await expect(trace.locator('.trace-evidence')).toHaveCount(0);
 await expect(hint).toBeVisible();
 await expect(root).toBeFocused();
 await expect(root).toHaveAttribute('tabindex','0');
 await expect(tree.getByRole('treeitem',{selected:true})).toHaveCount(0);
 await expect(rows).toHaveCount(4);
 await expect(legacy).toContainText('Timing unavailable');
 await expect(ruler).toHaveText(ticks);
 await expect.poll(width).toBeCloseTo(fullWidth,0);
 await finishMotion(splitWidth,fullWidth);
 expect((await geometry()).gap).toBeLessThan(1);
 expect(await waterfall.evaluate((current,original)=>current===original,waterfallNode)).toBe(true);
 expect(await tree.evaluate((current,original)=>current===original,treeNode)).toBe(true);
 expect(await root.evaluate((current,original)=>current===original,rootNode)).toBe(true);
 await expect(root).toBeFocused();
 await expect(trace.getByRole('button',{name:'Ask about span',exact:true})).toHaveCount(0);
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
 await watcher.dispose();
});

const savedMovePayload={sourceRevision:'review-board-1',moves:[{cardId:'retry',fromLaneId:'ready',toLaneId:'review'}]};
const savedMoveDescription=/Keep retries ordered.*Ready to In review/i;

for(const motion of ['full','reduced','off'] as const)test(`desktop saved workflow anchors its exact move proposal (${motion})`,async({page})=>{
 let release!:()=>void;
 const hold=new Promise<void>(resolve=>{release=resolve;});
 const {host,snapshot}=await savedWorkflowFixture(page,motion,async()=>{await hold;return {accepted:true};});
 if(motion!=='full')snapshot.settings.theme='light';
 if(motion==='off')snapshot.settings.preferences={...snapshot.settings.preferences,customAccent:'#66CC99'};
 const submissions=()=>host.commands.filter(command=>command.type==='action.submit');
 await page.addInitScript(()=>{
  const cues:WorkflowCue[]=[];
  Object.assign(window,{workflowCues:cues});
  const animate=Element.prototype.animate;
  Element.prototype.animate=function(frames,options){
   const animation=animate.call(this,frames,options);
   if(this.closest('.workflow-board')&&this.textContent?.trim()==='Proposal sent'&&Array.isArray(frames)){
    cues.push({duration:Number(animation.effect?.getTiming().duration),frames,insideAction:Boolean(this.closest('button'))});
   }
   return animation;
  };
 });
 const cues=()=>page.evaluate(()=>(window as unknown as {workflowCues:WorkflowCue[]}).workflowCues);
 try{
  await page.goto('/');
  expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
  const theme=page.locator('html');
  await expect(theme).toHaveAttribute('data-theme',motion==='full'?'dark':'light');
  if(motion==='off')await expect.poll(()=>theme.evaluate(root=>root.style.getPropertyValue('--project-accent'))).toBe('#66CC99');
  const board=page.locator('.workflow-board');
  const button=(name:string)=>board.getByRole('button',{name,exact:true});
  const retry=button('Keep retries ordered');
  await expect(retry).toBeVisible();
  expect.soft(await board.getAttribute('data-inline-proposal')).toBe('true');
  expect.soft(await button('Send move proposal').count(),'There is no proposal action before a move').toBe(0);
  expect.soft(await board.getByText('Move a card to preview a change.',{exact:true}).count()).toBe(0);
  await retry.press('Enter');
  await expect(board.getByRole('combobox',{name:'Move selected card',exact:true})).toBeVisible();
  const ready=button('Send move proposal');
  expect.soft(await ready.count(),'An unchanged selected card has only its Move control').toBe(0);
  expect(submissions()).toHaveLength(0);
  await expect(board.locator('.error-text')).toHaveCount(0);
  await retry.press('Alt+ArrowRight');
  await expect(retry).toBeFocused();
  await expect(board.getByRole('region',{name:'In review',exact:true}).getByRole('button',{name:'Keep retries ordered',exact:true})).toBeVisible();
  const proposal=board.getByRole('region',{name:'Proposed lane changes',exact:true});
  const route=proposal.getByText('Ready → In review',{exact:true});
  await expect(route).toHaveCount(1);
  expect.soft(await proposal.getAttribute('class')).toContain('workflow-inline-proposal');
  expect.soft(await proposal.getByRole('combobox',{name:'Move selected card',exact:true}).count(),'The destination control is part of the proposed change').toBe(1);
  expect.soft(await board.getByText('Keep retries ordered',{exact:true}).count(),'Card title appears on the card and once in its selected details').toBe(2);
  const titleBox=await proposal.getByText('Keep retries ordered',{exact:true}).boundingBox(),routeBox=await route.boundingBox();
  expect.soft(Math.abs(titleBox!.y-routeBox!.y),'The move is read next to its selected card title').toBeLessThan(10);
  const original=await ready.elementHandle();
  const rect=() => original!.evaluate(node=>{
   const box=node.getBoundingClientRect(),boardBox=node.closest('.workflow-board')!.getBoundingClientRect();
   return [box.x-boardBox.x,box.y-boardBox.y,box.width,box.height].map(value=>Math.round(value*4)/4);
  });
  const status=board.getByRole('status');
  const live=await status.count()?await status.elementHandle():null;
  expect.soft(Boolean(live),'A live status is already mounted when the user submits').toBe(true);
  await expect(ready).toBeEnabled();
  await expectActionPalette(ready,'[data-active]','ready');
  await ready.focus();
  const readyBox=await rect();
  await page.keyboard.press('Enter');
  const pending=button('Sending…');
  await expect(pending).toBeDisabled();
  expect.soft(await pending.getAttribute('aria-disabled')).toBe('true');
  expect.soft(await original!.evaluate(node=>node===document.activeElement),'Submitting retains keyboard focus').toBe(true);
  expect.soft(await rect()).toEqual(readyBox);
  await expect.poll(()=>submissions().map(command=>command.payload.payload)).toEqual([savedMovePayload]);
  await expectActionPalette(pending,'[data-active]','sending');
  if(motion==='off'){
   snapshot.settings.theme='dark';
   await host.publish();
   await expect(theme).toHaveAttribute('data-theme','dark');
   await expectActionPalette(pending,'[data-active]','sending');
   await expect(pending).toBeFocused();
   expect(await rect()).toEqual(readyBox);
  }
  await page.keyboard.press('Enter');
  expect(submissions()).toHaveLength(1);
  release();
  const finished=board.getByRole('button',{name:/^(?:Send move proposal|Proposal sent)$/});
  await expect(finished).toBeVisible();
  expect.soft(await finished.textContent()).toMatch(/Proposal sent/);
  expect.soft(await button('Proposal sent').count()).toBe(1);
  expect.soft(await original!.evaluate(node=>node===document.activeElement)).toBe(true);
  expect.soft(await rect()).toEqual(readyBox);
  if(await button('Proposal sent').count()){
   const accepted=button('Proposal sent');
   await expect(accepted).toBeDisabled();
   await expectActionPalette(accepted,'[data-active]','sent');
   await expect(status).toHaveText('Proposal sent');
   expect(await live!.evaluate(node=>node.matches('[role=status].sr-only')||Boolean(node.closest('.sr-only')))).toBe(true);
   if(motion!=='full'){
    const nextTheme=motion==='off'?'light':'dark';
    snapshot.settings.theme=nextTheme;
    await host.publish();
    await expect(theme).toHaveAttribute('data-theme',nextTheme);
    await accepted.evaluate(async node=>{
     void getComputedStyle(node).color;
     const transitions=node.getAnimations().filter(animation=>animation instanceof CSSTransition);
     await Promise.allSettled(transitions.map(transition=>transition.finished));
    });
    await expectActionPalette(accepted,'[data-active]','sent');
    await expect(accepted).toBeFocused();
    expect(await rect()).toEqual(readyBox);
   }
   await page.keyboard.press('Enter');
   await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname==='/api/snapshot'),host.publish()]);
   await expect(button('Proposal sent')).toBeFocused();
  }else await finished.press('Enter');
  await page.waitForTimeout(250);
  const receiptCues=await cues();
  expect.soft(receiptCues,'Acceptance cue belongs to the stable action').toEqual(motion==='off'?[]:[{duration:motion==='full'?160:80,frames:[{opacity:expect.any(Number)},{opacity:1}],insideAction:true}]);
  if(receiptCues.length)expect(receiptCues[0].frames[0].opacity).toBeLessThan(1);
  expect.soft(submissions().map(command=>command.payload.payload),'An accepted draft cannot be sent twice').toEqual([savedMovePayload]);
  expect(host.commands.some(command=>command.type.startsWith('operation.'))).toBe(false);
 }finally{release();}
});

for(const change of ['source','draft'] as const)test(`desktop saved workflow rejects an acknowledged ${change} round trip while pending`,async({page})=>{
 let release!:()=>void;
 const hold=new Promise<void>(resolve=>{release=resolve;});
 let requests=0;
 const {host,scene}=await savedWorkflowFixture(page,'off',async()=>{if(++requests===1)await hold;return {accepted:true};});
 const actions=()=>host.commands.filter(command=>command.type==='action.submit');
 const board=page.locator('.workflow-board');
 const proposal=board.getByRole('region',{name:'Proposed lane changes',exact:true});
 const ready=board.getByRole('button',{name:'Send move proposal',exact:true});
 const pending=board.getByRole('button',{name:'Sending…',exact:true});
 const accepted=board.getByRole('button',{name:'Proposal sent',exact:true});
 const retry=board.getByRole('button',{name:'Keep retries ordered',exact:true});
 const reviewLane=board.getByRole('region',{name:'In review',exact:true});
 const source=scene.inputs.board as WorkflowData;
 try{
  await page.goto('/');
  await retry.press('Alt+ArrowRight');
  await expect(reviewLane.getByRole('button',{name:'Keep retries ordered',exact:true})).toBeVisible();
  await ready.press('Enter');
  await expect(pending).toBeDisabled();
  await expect.poll(()=>actions().map(command=>command.payload.payload)).toEqual([savedMovePayload]);
  if(change==='source'){
   host.setInput('board',{...source,revision:'review-board-2'});
   await host.publish();
   await expect(board.getByText('The source changed. Reset the local draft before proposing moves.',{exact:true})).toBeVisible();
   await expect(board.getByRole('button',{name:'Reset to source',exact:true})).toBeVisible();
   await expect(proposal.getByText('Ready → In review',{exact:true})).toBeVisible();
   host.setInput('board',source);
   await host.publish();
   await expect(board.getByRole('button',{name:'Reset to source',exact:true})).toHaveCount(0);
  }else{
   await retry.press('Alt+ArrowRight');
   await expect(board.getByRole('region',{name:'Prepared',exact:true}).getByRole('button',{name:'Keep retries ordered',exact:true})).toBeVisible();
   await expect(pending).toBeDisabled();
   await expect(proposal.getByText('Ready → In review',{exact:true})).toBeVisible();
   await expect(proposal.getByText('Ready → Prepared',{exact:true})).toHaveCount(0);
   await retry.press('Alt+ArrowLeft');
  }
  await expect(reviewLane.getByRole('button',{name:'Keep retries ordered',exact:true})).toBeVisible();
  await expect(proposal.getByText('Ready → In review',{exact:true})).toHaveCount(1);
  await expect(pending).toHaveAccessibleDescription(savedMoveDescription);
  expect(actions()).toHaveLength(1);
  release();
  await expect(pending).toHaveCount(0);
  await expect(accepted).toHaveCount(0);
  await expect(ready).toBeEnabled();
  await ready.press('Enter');
  await expect(accepted).toBeDisabled();
  await expect(accepted).toBeFocused();
  expect(actions().map(command=>({payload:command.payload.payload,revision:(command.payload.dataRevisions as Record<string,number>)['input-board']})))
   .toEqual([{payload:savedMovePayload,revision:1},{payload:savedMovePayload,revision:change==='source'?3:1}]);
 }finally{release();}
});

const savedMultiMoveDescription=/Keep retries ordered.*Ready to In review.*Bound document grants.*Ready to Prepared/i;

test('desktop saved workflow puts Send beside staged moves for an unrelated selected card',async({page})=>{
 let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 const {host,snapshot}=await savedWorkflowFixture(page,'full',async()=>{
  await held;
  return {accepted:true};
 });
 const payload={sourceRevision:savedMovePayload.sourceRevision,moves:[
  ...savedMovePayload.moves,{cardId:'grant',fromLaneId:'ready',toLaneId:'prepared'},
 ]};
 snapshot.userStates[0].values.board={sourceRevision:payload.sourceRevision,selectedId:'notes',placements:[
  {cardId:'retry',laneId:'review'},{cardId:'grant',laneId:'prepared'},{cardId:'notes',laneId:'review'},
 ]};
 await page.addInitScript(()=>{
  const cues:WorkflowCue[]=[];
  Object.assign(window,{multiMoveCues:cues});
  const animate=Element.prototype.animate;
  Element.prototype.animate=function(frames,options){
   const animation=animate.call(this,frames,options);
   if(this.closest('.workflow-proposal-action')&&this.textContent?.trim()==='Proposal sent'&&Array.isArray(frames)){
    cues.push({duration:Number(animation.effect?.getTiming().duration),frames,insideAction:true});
   }
   return animation;
  };
 });
 const readCues=()=>page.evaluate(()=>(window as unknown as {multiMoveCues:WorkflowCue[]}).multiMoveCues);
 const actions=()=>host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({
  actionId:payload.actionId,proposal:payload.payload,revision:(payload.dataRevisions as Record<string,number>)['input-board'],
 }));
 try{
  await page.goto('/');
  expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
  const board=page.getByRole('region',{name:'Release preparation',exact:true});
  const proposal=board.getByRole('region',{name:'Proposed lane changes',exact:true});
  const button=(name:string)=>proposal.getByRole('button',{name,exact:true});
  const send=button('Send move proposal');
  const move=proposal.getByRole('combobox',{name:'Move selected card',exact:true});
  const notes=board.getByRole('button',{name:'Prepare migration notes',exact:true});
  const grant=board.getByRole('button',{name:'Bound document grants',exact:true});
  const firstProof=proposal.getByText('Ready → In review',{exact:true});
  const secondProof=proposal.getByText('Ready → Prepared',{exact:true});
  const status=proposal.getByRole('status');
  await expect(send).toBeEnabled();
  await expect(notes).toHaveAttribute('aria-pressed','true');
  await expect(firstProof).toBeVisible();
  await expect(secondProof).toBeVisible();
  await page.evaluate(()=>document.fonts.ready);
  const staged=proposal.getByRole('group',{name:'Staged moves',exact:true});
  await expect(staged.getByRole('button',{name:'Send move proposal',exact:true})).toBeVisible();
  await expect(staged.getByRole('combobox',{name:'Move selected card',exact:true})).toHaveCount(0);
  await expect(staged.getByRole('list',{name:'Lane changes',exact:true}).getByRole('listitem')).toHaveCount(2);
  const original=await send.elementHandle();
  const live=await status.elementHandle();
  const sameAction=async(action:Locator)=>{
   expect(await action.evaluate((node,previous)=>node===previous,original)).toBe(true);
   await expect(action).toHaveAccessibleDescription(savedMultiMoveDescription);
  };
  const actionBox=()=>original!.evaluate(node=>{
   const box=node.getBoundingClientRect(),section=node.closest('section')!.getBoundingClientRect();
   return [box.x-section.x,box.y-section.y,box.width,box.height];
  });

  const proofs=[await firstProof.elementHandle(),await secondProof.elementHandle()] as const;
  expect.soft(await send.evaluate((node,rows)=>rows.every(row=>Boolean(row!.compareDocumentPosition(node)&Node.DOCUMENT_POSITION_FOLLOWING)),proofs)).toBe(true);
  expect(await firstProof.evaluate((row,next)=>Boolean(row.compareDocumentPosition(next!)&Node.DOCUMENT_POSITION_FOLLOWING),proofs[1])).toBe(true);
  const centerY=async(locator:Locator)=>{const box=(await locator.boundingBox())!;return box.y+box.height/2;};
  expect.soft(Math.abs(await centerY(proposal.getByText('Prepare migration notes',{exact:true}))-await centerY(move))).toBeLessThan(15);
  expect.soft(Math.abs(await centerY(firstProof)-await centerY(send))).toBeLessThan(15);
  expect.soft(Math.abs(await centerY(move)-await centerY(send))).toBeGreaterThan(24);
  await sameAction(send);

  await grant.press('Enter');
  await expect(grant).toBeFocused();
  await expect(grant).toHaveAttribute('aria-pressed','true');
  await expect(staged).toHaveCount(0);
  await expect(proposal.getByText('Bound document grants',{exact:true})).toHaveCount(1);
  await expect(secondProof).toHaveCount(1);
  await expect(firstProof).toBeVisible();
  await expect(proposal.getByRole('button',{name:'Inspect trace: Validate grant',exact:true})).toBeVisible();
  expect(Math.abs(await centerY(proposal.getByText('Bound document grants',{exact:true}))-await centerY(secondProof))).toBeLessThan(10);
  await sameAction(send);
  await notes.press('Enter');
  await expect(notes).toBeFocused();
  await expect(notes).toHaveAttribute('aria-pressed','true');
  await sameAction(send);
  expect(await readCues()).toEqual([]);

  const readyBox=await actionBox();
  await send.press('Enter');
  const pending=button('Sending…');
  await expect(pending).toBeFocused();
  await expect(pending).toBeDisabled();
  await sameAction(pending);
  expect(await actionBox()).toEqual(readyBox);
  const expected=[{actionId:'proposeMove',proposal:payload,revision:1}];
  await expect.poll(actions).toEqual(expected);
  await pending.press('Enter');
  expect(actions()).toEqual(expected);

  await grant.press('Enter');
  await sameAction(pending);
  await expect(grant).toBeFocused();
  await notes.press('Enter');
  await expect(notes).toBeFocused();
  await sameAction(pending);
  expect(await actionBox()).toEqual(readyBox);
  await pending.focus();

  release();
  const accepted=button('Proposal sent');
  await expect(accepted).toBeFocused();
  await expect(accepted).toBeDisabled();
  await sameAction(accepted);
  expect(await actionBox()).toEqual(readyBox);
  await expect(status).toHaveText('Proposal sent');
  expect(await status.evaluate((node,previous)=>node===previous,live)).toBe(true);
  const receipt=[{duration:160,frames:[{opacity:.45},{opacity:1}],insideAction:true}];
  expect(await readCues()).toEqual(receipt);

  await accepted.press('Enter');
  await grant.press('Enter');
  await expect(grant).toBeFocused();
  await sameAction(accepted);
  await expect(firstProof).toBeVisible();
  await expect(secondProof).toBeVisible();
  expect(await readCues()).toEqual(receipt);
  expect(actions()).toEqual(expected);
 }finally{release();}
});

test('desktop saved workflow keeps unselected moves and retries the exact proposal through linked inspection',async({page})=>{
 let release!:()=>void;
 const hold=new Promise<void>(resolve=>{release=resolve;});
 let requests=0;
 const {host,snapshot,scene}=await savedWorkflowFixture(page,'off',async()=>{
  if(++requests===1)throw Error('The move proposal could not be sent.');
  await hold;
  return {accepted:true};
 });
 const payload={sourceRevision:savedMovePayload.sourceRevision,moves:[...savedMovePayload.moves,{cardId:'grant',fromLaneId:'ready',toLaneId:'prepared'}]};
 snapshot.userStates[0].values.board={sourceRevision:payload.sourceRevision,selectedId:null,placements:[{cardId:'retry',laneId:'review'},{cardId:'grant',laneId:'prepared'},{cardId:'notes',laneId:'review'}]};
 const source='The supplied board does not update release tickets.';
 snapshot.data.find(row=>row.id==='input-board')!.value={...scene.inputs.board as WorkflowData,source};
 const board=page.locator('.workflow-board');
 const proposal=board.getByRole('region',{name:'Proposed lane changes',exact:true});
 const ready=proposal.getByRole('button',{name:'Send move proposal',exact:true});
 const accepted=proposal.getByRole('button',{name:'Proposal sent',exact:true});
 const actions=()=>host.commands.filter(command=>command.type==='action.submit');
 try{
  await page.goto('/');
  await expect(proposal.getByRole('combobox',{name:'Move selected card',exact:true})).toHaveCount(0);
  await expect(proposal.getByText('Keep retries ordered',{exact:true})).toBeVisible();
  await expect(proposal.getByText('Bound document grants',{exact:true})).toBeVisible();
  await expect(proposal.getByText('Ready → In review',{exact:true})).toHaveCount(1);
  await expect(proposal.getByText('Ready → Prepared',{exact:true})).toHaveCount(1);
  await expect(ready).toHaveAccessibleDescription(savedMultiMoveDescription);
  await ready.press('Enter');
  await expect(board.getByText('The move proposal could not be sent.',{exact:true})).toBeVisible();
  await expect(ready).toBeFocused();
  await expect(ready).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(proposal.getByRole('button',{name:'Sending…',exact:true})).toBeDisabled();
  await expect.poll(()=>actions().map(command=>command.payload.payload)).toEqual([payload,payload]);
  await board.getByRole('button',{name:'Bound document grants',exact:true}).press('Enter');
  await expect(proposal.getByRole('combobox',{name:'Move selected card',exact:true})).toBeVisible();
  await expect(proposal.getByText('Bound document grants',{exact:true})).toHaveCount(1);
  await expect(proposal.getByText('Ready → Prepared',{exact:true})).toHaveCount(1);
  await expect(proposal.getByText('Keep retries ordered',{exact:true})).toBeVisible();
  await board.getByRole('button',{name:'Inspect architecture: Bounded parser',exact:true}).press('Enter');
  await expect(page.getByRole('button',{name:'Bounded parser',exact:true})).toHaveAttribute('aria-pressed','true');
  const follow=board.getByRole('button',{name:'Inspect trace: Validate grant',exact:true});
  await follow.press('Enter');
  await expect(follow).toBeFocused();
  release();
  await expect(accepted).toBeDisabled();
  await expect(accepted).toHaveAccessibleDescription(savedMultiMoveDescription);
  await expect(follow).toBeFocused();
  await expect(page.getByRole('treeitem',{name:'Validate grant',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(page.locator('.trace-detail')).toContainText('32 ms');
  await expect(proposal.getByText('Ready → In review',{exact:true})).toHaveCount(1);
  await board.getByText('Source',{exact:true}).press('Enter');
  await expect(board.getByText(source,{exact:true})).toBeVisible();
  expect(actions()).toHaveLength(2);
 }finally{release();}
});

for(const fallback of ['mismatched trace','native operation','passive'] as const)test(`desktop saved workflow preserves ${fallback} board controls`,async({page})=>{
 const {host,snapshot}=await savedWorkflowFixture(page,'off');
 const artifact=snapshot.artifacts[0];
 if(fallback==='native operation')artifact.actions.proposeMove={kind:'operation',operationId:'synthetic-move-operation'};
 if(fallback==='mismatched trace')artifact.spec!.elements.trace.props.stateKey='independentTrace';
 if(fallback==='passive')delete artifact.spec!.elements.board.props.actionId;
 await page.goto('/');
 const board=page.locator('.workflow-board');
 const ready=board.getByRole('button',{name:'Send move proposal',exact:true});
 await expect(board).toBeVisible();
 expect(await board.getAttribute('data-inline-proposal')).toBeNull();
 if(fallback==='passive')await expect(ready).toHaveCount(0);
 else await expect(ready).toBeDisabled();
 await board.getByRole('button',{name:'Keep retries ordered',exact:true}).press('Alt+ArrowRight');
 const proposal=board.getByRole('region',{name:'Proposed lane changes',exact:true});
 await expect(proposal.getByText('Ready → In review',{exact:true})).toBeVisible();
 await expect(proposal.locator('.workflow-move-proposal')).toBeVisible();
 await expect(proposal.getByRole('combobox',{name:'Move selected card',exact:true})).toHaveCount(0);
 if(fallback!=='passive')await expect(ready).toBeEnabled();
 await page.getByRole('tab',{name:'Trace',exact:true}).press('Enter');
 const trace=page.getByRole('tabpanel',{name:'Trace',exact:true}).locator('.trace-waterfall');
 await expect(trace).toBeVisible();
 expect(await trace.getAttribute('data-workflow-linked')).toBe(fallback==='mismatched trace'?null:'true');
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
});

const workflowInspectors=[
 {tab:'Architecture',binding:'architecture',surface:'.architecture-canvas',evidence:'.architecture-detail-copy',
  subject:'Bounded parser',role:'button',other:'Document preview',selected:'aria-pressed',follow:'Inspect architecture: Bounded parser',
  action:'inspectNode',label:'Ask about node',filler:'Select a node to inspect its connections.',
  payload:{sourceRevision:'review-architecture-1',nodeId:'parser'}},
 {tab:'Trace',binding:'trace',surface:'.trace-waterfall',evidence:'.trace-evidence',
  subject:'Validate grant',role:'treeitem',other:'Parse document',selected:'aria-selected',follow:'Inspect trace: Validate grant',
  action:'inspectSpan',label:'Ask about span',filler:'Times come from the supplied trace.',
  payload:{sourceRevision:'review-trace-1',spanId:'grant'}},
] as const;
type WorkflowInspector=(typeof workflowInspectors)[number];

function workflowInspector(page:Page,inspector:WorkflowInspector){
 const tab=page.getByRole('tab',{name:inspector.tab,exact:true});
 const surface=page.getByRole('tabpanel',{name:inspector.tab,exact:true}).locator(inspector.surface);
 const evidence=surface.locator(inspector.evidence);
 const button=(name:string)=>surface.getByRole('button',{name,exact:true});
 const item=(name:string)=>surface.getByRole(inspector.role,{name,exact:true});
 const follow=page.getByRole('button',{name:inspector.follow,exact:true});
 const select=async()=>{
  await page.getByRole('button',{name:'Bound document grants',exact:true}).press('Enter');
  await follow.press('Enter');
  await expect(follow).toBeFocused();
  await expect(item(inspector.subject)).toHaveAttribute(inspector.selected,'true');
  await expect(evidence.getByRole('heading',{name:inspector.subject,exact:true})).toBeVisible();
 };
 return {tab,surface,evidence,button,item,follow,select};
}

for(const inspector of workflowInspectors)for(const motion of ['full','reduced','off'] as const){
 test(`desktop linked ${inspector.tab} anchors the exact evidence question (${motion})`,async({page})=>{
  let release!:()=>void;
  const hold=new Promise<void>(resolve=>{release=resolve;});
  const {host,snapshot}=await savedWorkflowFixture(page,motion,async()=>{await hold;return {accepted:true};});
  if(motion==='reduced')snapshot.settings.theme='light';
  const submissions=()=>host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({action:payload.actionId,payload:payload.payload}));
  const expected=[{action:inspector.action,payload:inspector.payload}];
  await page.addInitScript(()=>{
   const cues:WorkflowCue[]=[];
   Object.assign(window,{inspectorCues:cues});
   const animate=Element.prototype.animate;
   Element.prototype.animate=function(frames,options){
    const animation=animate.call(this,frames,options);
    if(this.closest('.architecture-canvas,.trace-waterfall')&&this.textContent?.trim()==='Request sent'&&Array.isArray(frames)){
     cues.push({duration:Number(animation.effect?.getTiming().duration),frames,insideAction:Boolean(this.closest('button'))});
    }
    return animation;
   };
  });
  try{
   await page.goto('/');
   expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
   const {tab,surface,evidence,button,select}=workflowInspector(page,inspector);
   await tab.press('Enter');
   const ready=button(inspector.label);
   await expect(surface).toBeVisible();
   expect.soft(await ready.count(),'There is no ask before evidence selection').toBe(0);
   expect.soft(await surface.getByText(inspector.filler,{exact:true}).count()).toBe(0);
   await select();
   expect.soft(await surface.getAttribute('data-inline-question')).toBe('true');
   expect.soft(await evidence.getByRole('button',{name:inspector.label,exact:true}).count(),'Ask is attached to the selected evidence').toBe(1);
   expect.soft(await surface.getByText(inspector.filler,{exact:true}).count()).toBe(0);
   const suppliedDetail=evidence.getByText(inspector.tab==='Architecture'?'Parses only the supplied resource.':'Relative start',{exact:true});
   expect.soft((await ready.boundingBox())!.y,'Ask stays ahead of the supplied detail').toBeLessThan((await suppliedDetail.boundingBox())!.y);
   expect(submissions()).toHaveLength(0);
   const original=await ready.elementHandle();
   const rect=()=>original!.evaluate((node,evidenceSelector)=>{
    const box=node.getBoundingClientRect(),reference=(node.closest(evidenceSelector)??node.closest('.work-object'))!.getBoundingClientRect();
    return [box.x-reference.x,box.y-reference.y,box.width,box.height].map(value=>Math.round(value*4)/4);
   },inspector.evidence);
   const status=surface.getByRole('status');
   const live=await status.count()?await status.elementHandle():null;
   expect.soft(Boolean(live),'The confirmation status is mounted before submitting').toBe(true);
   await ready.focus();
   const readyBox=await rect();
   await page.keyboard.press('Enter');
   const pending=button('Sending…');
   await expect(pending).toBeDisabled();
   expect.soft(await pending.getAttribute('aria-disabled')).toBe('true');
   expect.soft(await original!.evaluate(node=>node===document.activeElement),'Posting retains keyboard focus').toBe(true);
   expect.soft(await rect()).toEqual(readyBox);
   await expect.poll(submissions).toEqual(expected);
   if(motion==='reduced')await expectActionPalette(pending,'[data-current]','sending');
   await page.keyboard.press('Enter');
   expect(submissions()).toEqual(expected);
   release();
   const finished=surface.getByRole('button',{name:new RegExp('^(?:'+inspector.label+'|Request sent)$')});
   await expect(finished).toBeVisible();
   const accepted=button('Request sent');
   expect.soft(await accepted.count()).toBe(1);
   expect.soft(await original!.evaluate(node=>node===document.activeElement),'Acknowledging retains the same focused node').toBe(true);
   expect.soft(await rect()).toEqual(readyBox);
   if(await accepted.count()){
    await expect(accepted).toBeDisabled();
    if(motion==='reduced')await expectActionPalette(accepted,'[data-current]','sent');
    await expect(status).toHaveText('Request sent');
    expect(await live!.evaluate(node=>node.matches('[role=status].sr-only')||Boolean(node.closest('.sr-only')))).toBe(true);
    await page.keyboard.press('Enter');
    await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname==='/api/snapshot'),host.publish()]);
    await expect(accepted).toBeFocused();
   }else await ready.press('Enter');
   await page.waitForTimeout(250);
   const cues=await page.evaluate(()=>(window as unknown as {inspectorCues:WorkflowCue[]}).inspectorCues);
   expect.soft(cues,'One cue on the visible action label').toEqual(motion==='off'?[]:[{duration:motion==='full'?160:80,frames:[{opacity:expect.any(Number)},{opacity:1}],insideAction:true}]);
   if(cues.length)expect(cues[0].frames[0].opacity).toBeLessThan(1);
   expect.soft(submissions(),'An acknowledged request cannot be sent twice').toEqual(expected);
  }finally{release();}
 });
}

for(const inspector of workflowInspectors)for(const transition of ['source','selection'] as const){
 test(`desktop linked ${inspector.tab} ignores a ${transition} round trip and retries a rejected question`,async({page})=>{
  let release!:()=>void;
  const hold=new Promise<void>(resolve=>{release=resolve;});
  const rejection='The evidence question could not be sent.';
  let requests=0;
  const {host,scene}=await savedWorkflowFixture(page,'off',async()=>{
   requests++;
   if(requests===1)await hold;
   else if(requests===2)throw Error(rejection);
   return {accepted:true};
  });
  const commands=()=>host.commands.filter(command=>command.type==='action.submit');
  const {surface,button,item,follow,select}=workflowInspector(page,inspector);
  const ready=button(inspector.label),pending=button('Sending…'),accepted=button('Request sent');
  try{
   await page.goto('/');
   await select();
   await ready.press('Enter');
   await expect(pending).toBeDisabled();
   await expect.poll(()=>commands().map(command=>command.payload.payload)).toEqual([inspector.payload]);
   if(transition==='source'){
    const source=scene.inputs[inspector.binding] as {revision:string};
    host.setInput(inspector.binding,{...source,revision:source.revision+'-replacement'});
    await host.publish();
    const stale=surface.getByText(inspector.tab==='Architecture'?'Select a node again after the source changed.':'Select a span again after the source changed.',{exact:true});
    await expect(stale).toBeVisible();
    await expect(follow).toHaveCount(0);
    const neutral=inspector.tab==='Architecture'?button('Highlight connected nodes'):surface.getByRole('searchbox',{name:'Filter spans',exact:true});
    if(inspector.tab==='Architecture')await neutral.press('Enter');
    else await neutral.fill('Validate');
    await expect(stale).toBeVisible();
    await expect(pending).toHaveCount(0);
    expect(commands()).toHaveLength(1);
    host.setInput(inspector.binding,source);
    await host.publish();
    await expect(follow).toHaveCount(1);
    await expect(stale).toHaveCount(0);
   }else{
    await item(inspector.other).press('Enter');
    await expect(item(inspector.other)).toHaveAttribute(inspector.selected,'true');
    await expect(pending).toHaveCount(0);
    await expect(ready).toBeDisabled();
    await ready.press('Enter');
    expect(commands()).toHaveLength(1);
    await item(inspector.subject).press('Enter');
   }
   await expect(item(inspector.subject)).toHaveAttribute(inspector.selected,'true');
   await expect(pending).toHaveCount(0);
   await expect(ready).toBeDisabled();
   release();
   await expect(ready).toBeEnabled();
   await expect(accepted).toHaveCount(0);
   await ready.press('Enter');
   await expect(surface.getByText(rejection,{exact:true})).toBeVisible();
   await expect(ready).toBeFocused();
   await expect(ready).toBeEnabled();
   await page.keyboard.press('Enter');
   await expect(accepted).toBeFocused();
   await expect(accepted).toBeDisabled();
   await expect(surface.getByText(rejection,{exact:true})).toHaveCount(0);
   const inspectedRevision=transition==='source'?3:1;
   expect(commands().map(({payload})=>({action:payload.actionId,question:payload.payload,revision:(payload.dataRevisions as Record<string,number>)[`input-${inspector.binding}`]})))
    .toEqual([1,inspectedRevision,inspectedRevision].map(revision=>({action:inspector.action,question:inspector.payload,revision})));
  }finally{release();}
 });
}

for(const inspector of workflowInspectors)test(`desktop linked ${inspector.tab} keeps an exact question during neutral inspection changes`,async({page})=>{
 let release!:()=>void;
 const hold=new Promise<void>(resolve=>{release=resolve;});
 const {host,snapshot,scene}=await savedWorkflowFixture(page,'off',async()=>{await hold;return {accepted:true};});
 const sourceText='Authored evidence for the supplied workflow inspector.';
 snapshot.data.find(row=>row.id===`input-${inspector.binding}`)!.value={...scene.inputs[inspector.binding] as object,source:sourceText};
 const {surface,evidence,button,item,select}=workflowInspector(page,inspector);
 const pending=button('Sending…'),accepted=button('Request sent');
 try{
  await page.goto('/');
  await select();
  await button(inspector.label).press('Enter');
  await expect(pending).toBeDisabled();
  const neutral=inspector.tab==='Architecture'?button('Highlight connected nodes'):surface.getByRole('searchbox',{name:'Filter spans',exact:true});
  if(inspector.tab==='Architecture'){
   await neutral.press('Enter');
   await expect(neutral).toHaveAttribute('aria-pressed','true');
   await expect(surface.locator('[data-architecture-node="queue"]')).toHaveAttribute('data-dimmed','true');
  }else{
   await button('Collapse Import request').press('Enter');
   await expect(item(inspector.subject)).toHaveCount(0);
   await neutral.fill('Parse');
   await choose(page,'Span status','Error');
   await expect(item(inspector.other)).toBeVisible();
   await expect(item(inspector.subject)).toHaveCount(0);
   await expect(evidence.locator('.trace-detail')).toContainText('12 ms');
   await expect(evidence.locator('.trace-detail')).toContainText('32 ms');
  }
  await neutral.focus();
  await expect(evidence.getByRole('heading',{name:inspector.subject,exact:true})).toBeVisible();
  await expect(pending).toBeDisabled();
  release();
  await expect(accepted).toBeDisabled();
  await expect(neutral).toBeFocused();
  await surface.getByText('Source',{exact:true}).press('Enter');
  await expect(surface.getByText(sourceText,{exact:true})).toBeVisible();
  await expect(accepted).toBeDisabled();
  expect(host.commands.filter(command=>command.type==='action.submit').map(command=>command.payload.payload)).toEqual([inspector.payload]);
 }finally{release();}
});

for(const inspector of workflowInspectors)for(const fallback of ['mismatched state','native action','passive'] as const){
 test(`desktop linked ${inspector.tab} preserves ${fallback} inspector behavior`,async({page})=>{
  const {host,snapshot,scene}=await savedWorkflowFixture(page,'off');
  const artifact=snapshot.artifacts[0],node=artifact.spec!.elements[inspector.binding];
  if(fallback==='mismatched state')node.props.stateKey='independentInspector';
  if(fallback==='native action')artifact.actions[inspector.action]={kind:'operation',operationId:'synthetic-inspector-operation'};
  if(fallback==='passive')delete node.props.actionId;
  const sourceText='Authored evidence for the supplied workflow inspector.';
  snapshot.data.find(row=>row.id===`input-${inspector.binding}`)!.value={...scene.inputs[inspector.binding] as object,source:sourceText};
  await page.goto('/');
  const {tab,surface,evidence,button,item}=workflowInspector(page,inspector);
  await tab.press('Enter');
  await expect(surface).toBeVisible();
  expect(await surface.getAttribute('data-inline-question')).toBeNull();
  const ready=button(inspector.label);
  if(fallback==='passive')await expect(ready).toHaveCount(0);
  else{
   await expect(ready).toBeDisabled();
   await expect(surface.getByText(inspector.filler,{exact:true})).toBeVisible();
  }
  await item(inspector.subject).press('Enter');
  await expect(item(inspector.subject)).toHaveAttribute(inspector.selected,'true');
  await expect(surface.getByRole('heading',{name:inspector.subject,exact:true})).toBeVisible();
  if(fallback!=='passive'){
   await expect(ready).toBeEnabled();
   if(await evidence.count())await expect(evidence.getByRole('button',{name:inspector.label,exact:true})).toHaveCount(0);
  }
  await surface.getByText('Source',{exact:true}).press('Enter');
  await expect(surface.getByText(sourceText,{exact:true})).toBeVisible();
  const board=page.locator('.workflow-board');
  expect(await board.getAttribute('data-inline-proposal')).toBe(fallback==='mismatched state'&&inspector.tab==='Trace'?null:'true');
  expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
 });
}

const navigationTrace={revision:'navigation-1',spans:[{id:'parent',name:'Parent',status:'ok'},{id:'branch',parentId:'parent',name:'Branch',status:'ok'},{id:'leaf',parentId:'branch',name:'Leaf',status:'error'},{id:'other',name:'Other root',status:'unknown'}]};
async function traceState(page:Page,names:string[],entry:string,expanded:Record<string,boolean>,focused=entry){
 const tree=page.getByRole('tree',{name:'Supplied spans',exact:true});
 await expect(tree.getByRole('treeitem')).toHaveCount(names.length);
 expect(await tree.getByRole('treeitem').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label')))).toEqual(names);
 for(const name of names)await expect(tree.getByRole('treeitem',{name,exact:true})).toBeVisible();
 const current=tree.getByRole('treeitem',{name:entry,exact:true});await expect(current).toHaveAttribute('tabindex','0');
 expect(await tree.locator('*').evaluateAll(nodes=>nodes.filter(node=>node instanceof HTMLElement&&node.tabIndex>=0&&!node.matches(':disabled')).map(node=>node.getAttribute('aria-label')))).toEqual([entry]);
 for(const [name,value] of Object.entries(expanded))await expect(tree.getByRole('treeitem',{name,exact:true})).toHaveAttribute('aria-expanded',String(value));
 if(focused)await expect(tree.getByRole('treeitem',{name:focused,exact:true})).toBeFocused();
}

test('trace horizontal arrows traverse visible parents and children',async({page})=>{
 await fixture(page,'TraceWaterfall',navigationTrace);await page.goto('/');
 const item=(name:string)=>page.getByRole('treeitem',{name,exact:true}),all=['Parent','Branch','Leaf','Other root'];
 await item('Leaf').click();await item('Leaf').press('ArrowLeft');await expect.soft(item('Branch')).toBeFocused();
 await item('Parent').click();await item('Parent').press('ArrowRight');await expect(item('Branch')).toBeFocused();await expect(item('Branch')).toHaveAttribute('aria-selected','true');await traceState(page,all,'Branch',{Parent:true,Branch:true});
 await item('Leaf').click();await item('Leaf').press('ArrowLeft');await traceState(page,all,'Branch',{Parent:true,Branch:true});await expect(item('Branch')).toHaveAttribute('aria-selected','true');
 await item('Branch').press('ArrowLeft');await traceState(page,['Parent','Branch','Other root'],'Branch',{Parent:true,Branch:false});
 await item('Branch').press('ArrowLeft');await traceState(page,['Parent','Branch','Other root'],'Parent',{Parent:true,Branch:false});
 await item('Branch').click();await item('Branch').press('ArrowRight');await traceState(page,all,'Branch',{Parent:true,Branch:true});
 await item('Branch').press('ArrowRight');await traceState(page,all,'Leaf',{Parent:true,Branch:true});await expect(item('Leaf')).toHaveAttribute('aria-selected','true');
 await item('Leaf').press('ArrowRight');await traceState(page,all,'Leaf',{Parent:true,Branch:true});
 await item('Other root').click();await item('Other root').press('ArrowLeft');await traceState(page,all,'Other root',{Parent:true,Branch:true});
});

test('trace has one sequential tree entry and keeps pointer collapse',async({page})=>{
 await fixture(page,'TraceWaterfall',navigationTrace);await page.goto('/');const item=(name:string)=>page.getByRole('treeitem',{name,exact:true}),status=page.getByRole('combobox',{name:'Span status',exact:true});
 await traceState(page,['Parent','Branch','Leaf','Other root'],'Parent',{Parent:true,Branch:true},'');
 await status.focus();await page.keyboard.press('Tab');await expect(item('Parent')).toBeFocused();await page.keyboard.press('Shift+Tab');await expect(status).toBeFocused();await page.keyboard.press('Tab');await item('Parent').press('ArrowDown');await traceState(page,['Parent','Branch','Leaf','Other root'],'Branch',{Parent:true,Branch:true});
 await item('Branch').press('End');await traceState(page,['Parent','Branch','Leaf','Other root'],'Other root',{Parent:true,Branch:true});await item('Other root').press('Home');await traceState(page,['Parent','Branch','Leaf','Other root'],'Parent',{Parent:true,Branch:true});
 await item('Parent').press('ArrowDown');await item('Branch').press('ArrowDown');await traceState(page,['Parent','Branch','Leaf','Other root'],'Leaf',{Parent:true,Branch:true});
 await page.getByRole('button',{name:'Collapse Branch',exact:true}).click();await traceState(page,['Parent','Branch','Other root'],'Parent',{Parent:true,Branch:false});await expect(page.getByRole('button',{name:'Expand Branch',exact:true})).toBeVisible();
 await item('Parent').press('End');await item('Other root').press('ArrowUp');await traceState(page,['Parent','Branch','Other root'],'Branch',{Parent:true,Branch:false});await item('Branch').press('ArrowDown');await traceState(page,['Parent','Branch','Other root'],'Other root',{Parent:true,Branch:false});
 await page.getByRole('button',{name:'Expand Branch',exact:true}).click();await traceState(page,['Parent','Branch','Leaf','Other root'],'Other root',{Parent:true,Branch:true},'');
 await status.focus();await page.keyboard.press('Tab');await expect(item('Other root')).toBeFocused();await page.keyboard.press('Shift+Tab');await expect(status).toBeFocused();
});

test('trace filtered descendants and stale source retain truthful state',async({page})=>{
 const {host}=await fixture(page,'TraceWaterfall',navigationTrace,{view:{selectedId:'branch',collapsedIds:['branch'],query:'',status:'all',zoom:1,sourceRevision:'navigation-1'}});await page.goto('/');
 const item=(name:string)=>page.getByRole('treeitem',{name,exact:true}),filter=page.getByRole('searchbox',{name:'Filter spans',exact:true}),status=page.getByRole('combobox',{name:'Span status',exact:true}),ask=page.getByRole('button',{name:'Ask about span',exact:true});
 await filter.fill('Leaf');await expect(item('Branch')).toHaveAttribute('aria-expanded','true');await traceState(page,['Parent','Branch','Leaf'],'Branch',{Parent:true,Branch:true},'');
 await item('Branch').focus();await item('Branch').press('ArrowRight');await traceState(page,['Parent','Branch','Leaf'],'Leaf',{Parent:true,Branch:true});await item('Leaf').press('ArrowLeft');await traceState(page,['Parent','Branch','Leaf'],'Branch',{Parent:true,Branch:true});
 await item('Branch').press('ArrowLeft');await traceState(page,['Parent','Branch','Leaf'],'Parent',{Parent:true,Branch:true});await item('Parent').press('ArrowLeft');await traceState(page,['Parent','Branch','Leaf'],'Parent',{Parent:true,Branch:true});
 await expect.poll(()=>(host.snapshot.userStates[0].values.view as { placements?: { cardId?: string; laneId?: unknown }[]; previous?: { sourceRevision?: unknown }; collapsedIds?: unknown; sourceRevision?: unknown }).collapsedIds).toEqual(['branch']);await filter.fill('');await traceState(page,['Parent','Branch','Other root'],'Parent',{Parent:true,Branch:false},'');
 await choose(page,'Span status','Error');await traceState(page,['Parent','Branch','Leaf'],'Parent',{Parent:true,Branch:true},'');await item('Branch').click();await item('Branch').press('ArrowRight');await traceState(page,['Parent','Branch','Leaf'],'Leaf',{Parent:true,Branch:true});await item('Leaf').press('ArrowLeft');await item('Branch').press('ArrowLeft');await traceState(page,['Parent','Branch','Leaf'],'Parent',{Parent:true,Branch:true});
 await choose(page,'Span status','All statuses');await traceState(page,['Parent','Branch','Other root'],'Parent',{Parent:true,Branch:false},'');
 host.setInput('data',{...navigationTrace,revision:'navigation-2'});await host.publish();await expect(ask).toBeDisabled();await filter.fill('Leaf');await choose(page,'Span status','Error');await page.getByRole('button',{name:'Collapse Branch',exact:true}).click();await expect(ask).toBeDisabled();await expect.poll(()=>(host.snapshot.userStates[0].values.view as { placements?: { cardId?: string; laneId?: unknown }[]; previous?: { sourceRevision?: unknown }; collapsedIds?: unknown; sourceRevision?: unknown }).sourceRevision).toBe('navigation-1');expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
 // Restore the latent collapse while filters still force its descendants visible.
 await page.getByRole('button',{name:'Collapse Branch',exact:true}).click();await expect.poll(()=>(host.snapshot.userStates[0].values.view as { placements?: { cardId?: string; laneId?: unknown }[]; previous?: { sourceRevision?: unknown }; collapsedIds?: unknown; sourceRevision?: unknown }).collapsedIds).toEqual(['branch']);await page.reload();await expect(filter).toHaveValue('Leaf');await expect(status).toHaveText('Error');await traceState(page,['Parent','Branch','Leaf'],'Parent',{Parent:true,Branch:true},'');await expect(ask).toBeDisabled();
 await item('Parent').focus();await item('Parent').press('ArrowRight');await traceState(page,['Parent','Branch','Leaf'],'Branch',{Parent:true,Branch:true});await expect(ask).toBeEnabled();await ask.click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);expect(host.commands.find(command=>command.type==='action.submit')!.payload.payload).toEqual({sourceRevision:'navigation-2',spanId:'branch'});
 await filter.fill('no matching span');await expect(page.getByRole('treeitem')).toHaveCount(0);expect(await page.getByRole('tree').locator('*').evaluateAll(nodes=>nodes.filter(node=>node instanceof HTMLElement&&node.tabIndex>=0&&!node.matches(':disabled')).length)).toBe(0);await expect(page.getByText('No supplied spans match these filters.',{exact:true})).toBeVisible();await filter.focus();await page.keyboard.press('Tab');await expect(status).toBeFocused();await page.keyboard.press('Shift+Tab');await expect(filter).toBeFocused();
 await filter.fill('');await choose(page,'Span status','All statuses');await traceState(page,['Parent','Branch','Other root'],'Branch',{Parent:true,Branch:false},'');
});

test('trace source revisions cannot be refreshed by editing a local filter',async({page})=>{
 const {host}=await fixture(page,'TraceWaterfall',suppliedTrace);await page.goto('/');await page.getByRole('treeitem',{name:'Parse document',exact:true}).click();host.setInput('data',{...suppliedTrace,revision:'trace-5'});await host.publish();await page.getByRole('searchbox',{name:'Filter spans',exact:true}).fill('Parse');await expect(page.getByRole('button',{name:'Ask about span',exact:true})).toBeDisabled();await page.getByRole('treeitem',{name:'Parse document',exact:true}).click();await expect(page.getByRole('button',{name:'Ask about span',exact:true})).toBeEnabled();
});
test('trace ruler and span tracks share an exact time origin at desktop and narrow widths',async({page})=>{
 await fixture(page,'TraceWaterfall',suppliedTrace);await page.goto('/');for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await expect.poll(()=>page.locator('.trace-waterfall').evaluate(node=>{const ruler=node.querySelector('.trace-ruler>div')!.getBoundingClientRect(),track=node.querySelector('.trace-track')!.getBoundingClientRect();return Math.abs(ruler.left-track.left)<1&&Math.abs(ruler.width-track.width)<1;})).toBe(true);}
});
test('fractional trace timing uses the same scale as its ruler',async({page})=>{
 await fixture(page,'TraceWaterfall',{revision:'fractional',spans:[{id:'one',name:'Fast span',status:'ok',startMs:0,durationMs:.5}]});await page.goto('/');const row=page.getByRole('treeitem',{name:'Fast span',exact:true});await expect(row).toBeVisible();expect(await row.evaluate(node=>{const track=node.querySelector('.trace-track')!.getBoundingClientRect(),bar=node.querySelector('.trace-bar')!.getBoundingClientRect();return bar.width/track.width;})).toBeCloseTo(1,2);
});
test('filtered and collapsed trace views always retain a keyboard entry',async({page})=>{
 await fixture(page,'TraceWaterfall',suppliedTrace);await page.goto('/');await page.getByRole('treeitem',{name:'Parse document',exact:true}).click();await page.getByRole('searchbox',{name:'Filter spans',exact:true}).fill('Legacy');await expect(page.getByRole('treeitem',{name:'Import request',exact:true})).toHaveAttribute('tabindex','0');
 await page.getByRole('searchbox',{name:'Filter spans',exact:true}).fill('');await page.getByRole('treeitem',{name:'Read source bytes',exact:true}).click();await page.getByRole('button',{name:'Collapse Parse document',exact:true}).click();await expect(page.getByRole('treeitem',{name:'Import request',exact:true})).toHaveAttribute('tabindex','0');
});
test('invalid replacement data shows an honest unavailable state without external reads',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));const {host}=await fixture(page,'ArchitectureCanvas',suppliedGraph);await page.goto('/');await page.getByRole('button',{name:'Document preview',exact:true}).click();host.setInput('data',{...suppliedGraph,edges:[{from:'preview',to:'absent'}]});await host.publish();await expect(page.getByText('Architecture data is unavailable from the connected source.',{exact:true})).toBeVisible();await expect(page.locator('.architecture-canvas svg')).toHaveCount(0);expect(errors).toEqual([]);
});
test('pending proposal actions do not block local board movement or duplicate submission',async({page})=>{
 let release!:()=>void;const pending=new Promise<void>(resolve=>{release=resolve;});const {host}=await fixture(page,'WorkflowBoard',suppliedBoard,{},async()=>{await pending;return {};});try{await page.goto('/');await page.getByRole('button',{name:'Keep retries ordered',exact:true}).click();await choose(page,'Move selected card','In review');await page.getByRole('button',{name:'Send move proposal',exact:true}).click();await expect(page.getByRole('button',{name:'Sending\u2026',exact:true})).toBeDisabled();await choose(page,'Move selected card','Prepared');await expect(page.getByRole('region',{name:'Prepared',exact:true})).toContainText('Keep retries ordered');expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(1);}finally{release();}
});
test('batched theme and narrow captures preserve distinct geometry and reduced motion',async({page},info)=>{
 const directory=resolve('.harness-work-objects-evidence');await mkdir(directory,{recursive:true});const captures:string[]=[];
 for(const [kind,data,selection] of [['WorkflowBoard',suppliedBoard,'Keep retries ordered'],['ArchitectureCanvas',suppliedGraph,'Bounded parser'],['TraceWaterfall',suppliedTrace,'Parse document']] as const){
  const {host}=await fixture(page,kind,data);for(const [theme,width] of [['light',1440],['dark',1440],['light',390]] as const){host.snapshot.settings.theme=theme;await page.emulateMedia({reducedMotion:'reduce',colorScheme:theme});await page.setViewportSize({width,height:1000});await page.goto('/');await page.getByRole(kind==='TraceWaterfall'?'treeitem':'button',{name:selection,exact:true}).click();const object=page.locator('.work-object');await expect(object).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);await expect.poll(()=>object.evaluate(node=>node.getAnimations({subtree:true}).filter(animation=>animation.playState==='running').length)).toBe(0);const file=`${kind}-${theme}-${width}.png`;await object.screenshot({path:resolve(directory,file),animations:'disabled'});captures.push(file);}
  await page.unrouteAll({behavior:'wait'});
 }
 await writeFile(resolve(directory,'manifest.json'),JSON.stringify({provenance:'Authored synthetic local source data through the actual artifact renderer; no model, authentication or live service calls.',captures,project:info.project.name},null,2));
});


test('architecture and trace selections have subtle finite perimeter accents without white edges',async({page})=>{
 await fixture(page,'ArchitectureCanvas',suppliedGraph);await page.goto('/');const queue=page.locator('[data-architecture-node="queue"]');expect(await queue.evaluate(node=>getComputedStyle(node).borderLeftWidth)).toBe('1px');
 await queue.click();await expect(queue.locator('.work-selection-halo')).toBeAttached();await expect(queue.locator('.work-selection-halo')).toHaveCount(0);
 await page.reload();await expect(queue).toHaveAttribute('aria-pressed','true');await expect(queue.locator('.work-selection-halo')).toHaveCount(0);
 await fixture(page,'TraceWaterfall',suppliedTrace);await page.goto('/');const span=page.getByRole('treeitem',{name:'Parse document',exact:true});expect(await span.locator('.trace-bar').evaluate(node=>getComputedStyle(node).borderLeftColor)).not.toBe(await span.evaluate(node=>getComputedStyle(node).color));
 await page.emulateMedia({reducedMotion:'reduce'});await span.click();await expect(span.locator('.work-selection-halo')).toHaveCount(0);await expect(span).toHaveAttribute('aria-selected','true');
});

for(const policy of ['off','reduced'] as const){
 test(`app ${policy} settles active board motion and preserves keyboard focus`,async({page})=>{
  await page.emulateMedia({reducedMotion:'no-preference'});await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');const card=page.getByRole('button',{name:'Keep retries ordered',exact:true});await card.focus();await card.press('Alt+ArrowRight');
  const result=await page.locator('[data-work-card="retry"]').evaluate(async(node,policy)=>{const before=(node as HTMLElement).style.transform;document.documentElement.dataset.motion=policy;await Promise.resolve();return {before,after:(node as HTMLElement).style.transform};},policy);
  expect(result.before).not.toBe('');expect(result.after).toBe('');await expect(card).toBeFocused();await page.evaluate(()=>document.documentElement.dataset.motion='system');expect(await page.locator('[data-work-card="retry"]').evaluate(node=>(node as HTMLElement).style.transform)).toBe('');
 });
 test(`app ${policy} settles selection halo without replay`,async({page})=>{
  await page.emulateMedia({reducedMotion:'no-preference'});await fixture(page,'ArchitectureCanvas',suppliedGraph);await page.goto('/');const node=page.getByRole('button',{name:'Bounded parser',exact:true});await node.click();
  await expect(page.locator('.work-selection-halo')).toHaveCount(1);
  expect(await page.evaluate(async policy=>{document.documentElement.dataset.motion=policy;await Promise.resolve();return document.querySelectorAll('.work-selection-halo').length;},policy)).toBe(0);
  await node.press('ArrowDown');await expect(page.getByRole('button',{name:'Draft queue',exact:true})).toBeFocused();expect(await page.locator('.work-selection-halo').count()).toBe(0);
  await page.evaluate(()=>document.documentElement.dataset.motion='system');expect(await page.locator('.work-selection-halo').count()).toBe(0);
 });
}

test('halo replacement and unmount cancel previously owned animation work',async({page})=>{
 await page.emulateMedia({reducedMotion:'no-preference'});const {host}=await fixture(page,'ArchitectureCanvas',suppliedGraph);await page.goto('/');const node=page.getByRole('button',{name:'Bounded parser',exact:true});await node.click();
 const tone=await page.locator('.work-selection-halo').evaluate(node=>{const animation=node.getAnimations()[0];animation.pause();animation.currentTime=Number(animation.effect!.getTiming().duration)*.35;Object.assign(window,{previousHalo:animation});const probe=document.createElement('span');probe.style.color='var(--ui-focus-ring,#808080)';document.body.append(probe);const neutral=getComputedStyle(probe).color;probe.remove();const style=getComputedStyle(node);return{neutral,color:style.borderColor,shadow:style.boxShadow};});
 expect(tone.color).toBe(tone.neutral);expect(tone.shadow).toBe('none');
 await node.evaluate(node=>(node as HTMLElement).click());
 expect(await page.evaluate(()=>(window as unknown as {previousHalo:Animation}).previousHalo.playState)).toBe('idle');
 await page.locator('.work-selection-halo').evaluate(node=>{const animation=node.getAnimations()[0];animation.pause();Object.assign(window,{lastHalo:animation});});
 host.snapshot.artifacts=[];await host.publish();await expect(page.locator('.architecture-canvas')).toHaveCount(0);
 expect(await page.evaluate(()=>(window as unknown as {lastHalo:Animation}).lastHalo.playState)).toBe('idle');
});
