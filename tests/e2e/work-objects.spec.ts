import {test,expect,type Page} from '@playwright/test';
import {AxeBuilder} from '@axe-core/playwright';
import {writeFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {taskFixture,serveTaskFixture,type TaskSpec} from './task-interface-fixture';

async function choose(page:Page,name:string,label:string){await page.getByRole('combobox',{name,exact:true}).click();await page.getByRole('option',{name:label,exact:true}).click();}

const suppliedBoard={revision:'board-7',title:'Release preparation',lanes:[{id:'ready',label:'Ready'},{id:'review',label:'In review'},{id:'done',label:'Prepared'}],cards:[{id:'retry',laneId:'ready',title:'Keep retries ordered',detail:'Review queue ordering before the release.',tag:'Runtime',owner:'Mira'},{id:'grant',laneId:'ready',title:'Bound document grants',tag:'Security',owner:'Jules'},{id:'notes',laneId:'review',title:'Prepare migration notes',tag:'Docs',owner:'Sam'}]};
const suppliedGraph={revision:'architecture-2',title:'Document processing path',layers:[{id:'experience',label:'Experience'},{id:'boundary',label:'Boundary'},{id:'storage',label:'Storage'}],nodes:[{id:'preview',layerId:'experience',label:'Document preview',kind:'client',detail:'Shows the granted document.',facts:[{label:'Input',value:'Granted resource ID'}]},{id:'parser',layerId:'boundary',label:'Bounded parser',kind:'service',detail:'Parses only the supplied resource.'},{id:'queue',layerId:'boundary',label:'Draft queue',kind:'queue'},{id:'files',layerId:'storage',label:'Resource store',kind:'store',detail:'Retains the supplied source bytes.'}],edges:[{from:'preview',to:'parser',label:'Preview request'},{from:'parser',to:'files',label:'Resource read'},{from:'queue',to:'files',label:'Draft storage'}]};
const retryName='Runtime Keep retries ordered Mira',retryMovedName=retryName+' Moved (not sent)',notesName='Docs Prepare migration notes Sam',parserName='service Bounded parser',queueName='queue Draft queue',previewName='client Document preview';
const suppliedTrace={revision:'trace-4',title:'Import request',spans:[{id:'request',name:'Import request',service:'gateway',status:'ok',startMs:0,durationMs:240},{id:'grant',parentId:'request',name:'Validate grant',service:'gateway',status:'ok',startMs:12,durationMs:32},{id:'parse',parentId:'request',name:'Parse document',service:'worker',status:'error',startMs:48,durationMs:170,detail:'The supplied record reports a page limit failure.'},{id:'fetch',parentId:'parse',name:'Read source bytes',service:'storage',status:'ok',startMs:58,durationMs:65},{id:'unknown',parentId:'request',name:'Legacy adapter',service:'adapter',status:'unknown'}]};
async function fixture(page:Page,kind:'WorkflowBoard'|'ArchitectureCanvas'|'TraceWaterfall',data:unknown,values:Record<string,unknown>={},action?:Parameters<typeof serveTaskFixture>[2]){
 const snapshot=taskFixture({root:'view',elements:{view:{type:kind,props:{dataBinding:'data',stateKey:'view',actionId:'ask'}}}} as TaskSpec,{data},values);
 return {snapshot,host:await serveTaskFixture(page,snapshot,action)};
}

test('workflow lane headers remain fully below the scroll viewport edge',async({page})=>{
 await page.setViewportSize({width:1280,height:800});
 await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');
 const viewport=page.locator('.workflow-lanes-scroll');
 await expect(viewport).toHaveCSS('padding-top','8px');
 const lane=page.getByRole('region',{name:'Ready, 2 cards, no cards moved locally',exact:true});
 const header=await lane.locator('header').boundingBox(),container=await viewport.boundingBox();
 expect(header).not.toBeNull();expect(container).not.toBeNull();
 expect(header!.y).toBeGreaterThan(container!.y+8);
});

test('shared board move keyboard commits the exact proposal and a source change disables an open choice',async({page})=>{
 const {host}=await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');
 const footer=page.locator('.workflow-board .work-object-footer');
 await expect(footer).toContainText('Sends your local moves to the agent as a proposal.');
 await expect(footer.getByRole('button',{name:'No moves to send',exact:true})).toBeDisabled();
 await expect(page.locator('.workflow-board header').first()).toContainText('3 cards · no unsent changes');
 await expect(page.locator('.work-object-legend').first()).toHaveText('Lane dots show moved cards — empty = none · half-filled = some · filled = all');
 await page.getByRole('button',{name:retryName,exact:true}).click();
 const move=page.getByRole('combobox',{name:'Change lane',exact:true});await move.focus();await move.press('ArrowDown');
 await expect(page.getByRole('listbox',{name:'Change lane',exact:true})).toBeVisible();
 await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await expect(page.getByRole('button',{name:retryMovedName,exact:true})).toBeFocused();
 await expect(page.getByRole('region',{name:'In review, 2 cards, some cards moved locally',exact:true})).toContainText('Keep retries ordered');
 await expect(page.locator('.workflow-board header').first()).toContainText('3 cards · 1 unsent move');
 await expect(footer.getByRole('button',{name:'Send 1 card',exact:true})).toBeEnabled();
 await page.getByRole('button',{name:/^Send \d+ card/,exact:true}).click();
 await expect.poll(()=>host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({sourceRevision:'board-7',moves:[{cardId:'retry',fromLaneId:'ready',toLaneId:'review'}]});
 await move.click();host.setInput('data',{...suppliedBoard,revision:'board-8'});await host.publish();
 await expect(move).toBeDisabled();await expect(page.getByRole('listbox')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'No moves to send',exact:true})).toBeDisabled();
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(1);
});

test('lane dots classify moved cards as none, some or all per lane',async({page})=>{
 await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');
 const mark=(lane:string)=>page.getByRole('region',{name:lane}).locator('.workflow-lane-mark');
 await expect(mark('Ready')).toHaveClass(/mark-0/);await expect(mark('In review')).toHaveClass(/mark-0/);await expect(mark('Prepared')).toHaveClass(/mark-0/);
 await page.getByRole('button',{name:retryName,exact:true}).click();
 await page.getByRole('combobox',{name:'Change lane',exact:true}).focus();await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
 await expect(page.getByRole('region',{name:'In review, 2 cards, some cards moved locally',exact:true})).toContainText('Keep retries ordered');
 await expect(mark('Ready')).toHaveClass(/mark-0/);
 await expect(mark('In review')).toHaveClass(/mark-1/);
 await page.getByRole('button',{name:notesName,exact:true}).click();
 await page.getByRole('combobox',{name:'Change lane',exact:true}).focus();await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
 await expect(page.getByRole('region',{name:'Prepared, 1 card, all cards moved locally',exact:true})).toContainText('Prepare migration notes');
 await expect(mark('In review')).toHaveClass(/mark-2/);
 await expect(mark('Prepared')).toHaveClass(/mark-2/);
});

test('shared trace choices retain numeric zoom and stale selection authority',async({page})=>{
 const {snapshot,host}=await fixture(page,'TraceWaterfall',suppliedTrace);snapshot.artifacts[0].placement='expanded';await page.goto('/');
 await page.getByRole('treeitem',{name:'Parse document'}).click();
 const zoom=page.getByRole('combobox',{name:'Timeline zoom',exact:true});await zoom.focus();await zoom.press('ArrowDown');
 await expect(page.getByRole('listbox',{name:'Timeline zoom',exact:true})).toBeVisible();
 await page.keyboard.press('End');await page.keyboard.press('Enter');await expect(zoom).toBeFocused();
 await expect.poll(()=>host.snapshot.userStates[0].values.view).toMatchObject({zoom:4,selectedId:'parse',sourceRevision:'trace-4'});
 host.setInput('data',{...suppliedTrace,revision:'trace-5'});await host.publish();
 const status=page.getByRole('combobox',{name:'Span status',exact:true});await status.click();await page.getByRole('option',{name:'Error',exact:true}).click();
 await expect(page.getByRole('treeitem')).toHaveCount(2);
 await expect(page.getByRole('button',{name:'Ask about this step',exact:true})).toBeDisabled();
 await expect.poll(()=>host.snapshot.userStates[0].values.view).toMatchObject({zoom:4,status:'error',selectedId:'parse',sourceRevision:'trace-4'});
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
});
test('board keyboard moves are immediate, durable and submit only an explicit proposal',async({page})=>{
 const {host}=await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');const card=page.getByRole('button',{name:retryName,exact:true});await card.click();await card.press('Alt+ArrowRight');await expect(page.getByRole('region',{name:'In review, 2 cards, some cards moved locally',exact:true})).toContainText('Keep retries ordered');
 await expect.poll(()=>(host.snapshot.userStates[0].values.view as { placements?: { cardId?: string; laneId?: unknown }[]; previous?: { sourceRevision?: unknown }; collapsedIds?: unknown; sourceRevision?: unknown })?.placements?.find((row)=>row.cardId==='retry')?.laneId).toBe('review');await page.reload();await expect(page.getByRole('region',{name:'In review, 2 cards, some cards moved locally',exact:true})).toContainText('Keep retries ordered');await page.getByRole('button',{name:/^Send \d+ card/,exact:true}).click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);
 expect(host.commands.find(command=>command.type==='action.submit')!.payload.payload).toEqual({sourceRevision:'board-7',moves:[{cardId:'retry',fromLaneId:'ready',toLaneId:'review'}]});expect(host.commands.some(command=>command.type.startsWith('operation.'))).toBe(false);await expect(page.getByText('1 move sent, waiting for source',{exact:true}).first()).toBeVisible();
});
test('board pointer drop moves a card and changed or removed source cards cannot submit',async({page})=>{
 const {host}=await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');await page.locator('[data-work-card="grant"]').dragTo(page.getByRole('region',{name:'Prepared, 0 cards, no cards moved locally',exact:true}));await expect(page.getByRole('region',{name:'Prepared, 1 card, all cards moved locally',exact:true})).toContainText('Bound document grants');
 host.setInput('data',{...suppliedBoard,revision:'board-8',cards:suppliedBoard.cards.filter(card=>card.id!=='grant')});await host.publish();await expect(page.getByRole('button',{name:'No moves to send',exact:true})).toBeDisabled();await expect(page.getByText('The source moved on. Your local move is out of date. Reset to the source or re-do the move.',{exact:true})).toBeVisible();expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
});
test('board reset keeps the original source draft recoverable when that revision returns',async({page})=>{
 const {host}=await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');await page.getByRole('button',{name:retryName,exact:true}).click();await choose(page,'Change lane','In review');
 host.setInput('data',{...suppliedBoard,revision:'board-8'});await host.publish();await page.getByRole('button',{name:'Reset to source',exact:true}).click();await expect.poll(()=>(host.snapshot.userStates[0].values.view as { placements?: { cardId?: string; laneId?: unknown }[]; previous?: { sourceRevision?: unknown }; collapsedIds?: unknown; sourceRevision?: unknown })?.previous?.sourceRevision).toBe('board-7');
 host.setInput('data',suppliedBoard);await host.publish();await expect(page.getByRole('region',{name:'In review, 2 cards, some cards moved locally',exact:true})).toContainText('Keep retries ordered');await expect(page.getByRole('button',{name:/^Send \d+ card/,exact:true})).toBeEnabled();await page.getByRole('button',{name:/^Send \d+ card/,exact:true}).click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);expect((host.commands.find(command=>command.type==='action.submit')!.payload.payload as { sourceRevision?: unknown }).sourceRevision).toBe('board-7');
});
test('architecture keeps node selection and neighbor context attached to the supplied graph',async({page})=>{
 const {host}=await fixture(page,'ArchitectureCanvas',suppliedGraph);await page.goto('/');await page.getByRole('button',{name:parserName,exact:true}).click();await expect(page.locator('.architecture-detail')).toContainText('Parses only the supplied resource.');await page.getByRole('button',{name:'Focus neighbors',exact:true}).click();await expect(page.locator('[data-architecture-node="queue"]')).toHaveAttribute('data-dimmed','true');await page.reload();await expect(page.getByRole('button',{name:parserName,exact:true})).toHaveAttribute('aria-pressed','true');await expect(page.getByRole('button',{name:'Focus neighbors',exact:true})).toHaveAttribute('aria-pressed','true');await page.getByRole('button',{name:'Ask about this node',exact:true}).click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);expect(host.commands.find(command=>command.type==='action.submit')!.payload.payload).toEqual({sourceRevision:'architecture-2',nodeId:'parser'});
 host.setInput('data',{...suppliedGraph,revision:'architecture-new'});await host.publish();await page.getByRole('button',{name:'Focus neighbors',exact:true}).click();await expect(page.getByRole('button',{name:'Ask about this node',exact:true})).toBeDisabled();await page.getByRole('button',{name:parserName,exact:true}).click();await expect(page.getByRole('button',{name:'Ask about this node',exact:true})).toBeEnabled();
 host.setInput('data',{...suppliedGraph,revision:'architecture-3',nodes:suppliedGraph.nodes.filter(node=>node.id!=='parser'),edges:suppliedGraph.edges.filter(edge=>edge.from!=='parser'&&edge.to!=='parser')});await host.publish();await expect(page.getByRole('button',{name:'Ask about this node',exact:true})).toBeDisabled();await expect(page.locator('.architecture-detail')).toHaveCount(0);
});
test('trace preserves real hierarchy, filters, zoom and honest unavailable timing through reload',async({page})=>{
 const {snapshot,host}=await fixture(page,'TraceWaterfall',suppliedTrace);snapshot.artifacts[0].placement='expanded';await page.goto('/');const unknown=page.getByRole('treeitem',{name:'Legacy adapter'});await unknown.click();await expect(page.locator('.trace-detail')).toContainText('No timing in this record');await expect(unknown.locator('.trace-bar')).toHaveCount(0);await choose(page,'Timeline zoom','2x zoom');await page.getByRole('searchbox',{name:'Filter spans',exact:true}).fill('Legacy');await expect(page.getByRole('treeitem')).toHaveCount(2);await page.reload();await expect(page.getByRole('searchbox',{name:'Filter spans',exact:true})).toHaveValue('Legacy');await expect(page.getByRole('combobox',{name:'Timeline zoom',exact:true})).toHaveText('2x zoom');await expect(unknown).toHaveAttribute('aria-selected','true');await page.getByRole('button',{name:'Ask about this step',exact:true}).click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);expect(host.commands.find(command=>command.type==='action.submit')!.payload.payload).toEqual({sourceRevision:'trace-4',spanId:'unknown'});
});
test('trace tree keyboard and collapse keep supplied spans discoverable',async({page})=>{
 await fixture(page,'TraceWaterfall',suppliedTrace);await page.goto('/');const root=page.getByRole('treeitem',{name:'Import request'});await root.focus();await root.press('ArrowDown');await expect(page.getByRole('treeitem',{name:'Validate grant'})).toBeFocused();await page.getByRole('button',{name:'Collapse Parse document',exact:true}).click();await expect(page.getByRole('treeitem',{name:'Read source bytes'})).toHaveCount(0);await page.getByRole('searchbox',{name:'Filter spans',exact:true}).fill('source');await expect(page.getByRole('treeitem',{name:'Read source bytes'})).toBeVisible();await expect(page.getByRole('treeitem',{name:'Parse document'})).toBeVisible();
});

test('trace rows expose complete accessible names in a valid tree',async({page})=>{
 await fixture(page,'TraceWaterfall',suppliedTrace);await page.goto('/');
 const tree=page.getByRole('tree',{name:'Steps in this trace',exact:true});
 for(const name of ['Import request gateway 240 ms status ok','Validate grant gateway 32 ms status ok','Parse document worker 170 ms status error','Read source bytes storage 65 ms status ok','Legacy adapter adapter No timing in this record status unknown'])await expect(tree.getByRole('treeitem',{name,exact:true})).toBeVisible();
 const structure=await tree.evaluate(node=>({directRoles:[...node.children].map(child=>child.getAttribute('role')),labelledButtons:[...node.querySelectorAll('[role="treeitem"]')].filter(row=>row.hasAttribute('aria-label')).length}));
 expect(structure.directRoles).toEqual(['treeitem','treeitem','treeitem','treeitem','treeitem']);expect(structure.labelledButtons).toBe(0);
 for(const width of [1600,800]){await page.setViewportSize({width,height:900});const axe=await new AxeBuilder({page}).include('.trace-waterfall').analyze();expect(axe.violations.filter(violation=>['critical','serious'].includes(violation.impact??''))).toEqual([]);}
});

test('trace rows omit absent service from accessible naming',async({page})=>{
 await fixture(page,'TraceWaterfall',{revision:'no-service',spans:[{id:'plain',name:'Plain step',status:'ok'}]});await page.goto('/');
 const row=page.getByRole('treeitem',{name:'Plain step No timing in this record status ok',exact:true});await expect(row).toBeVisible();const labelledBy=(await row.getAttribute('aria-labelledby'))!.split(/\s+/);expect(labelledBy).toHaveLength(3);const prefix=labelledBy[0]!.match(/^(.*)-plain-name$/)![1];expect(prefix).toBeTruthy();expect(labelledBy).toEqual([`${prefix}-plain-name`,`${prefix}-plain-timing`,`${prefix}-plain-status`]);for(const token of labelledBy)expect(await row.evaluate((node,id)=>Boolean(node.ownerDocument.getElementById(id)),token)).toBe(true);
});

const navigationTrace={revision:'navigation-1',spans:[{id:'parent',name:'Parent',status:'ok'},{id:'branch',parentId:'parent',name:'Branch',status:'ok'},{id:'leaf',parentId:'branch',name:'Leaf',status:'error'},{id:'other',name:'Other root',status:'unknown'}]};
async function traceState(page:Page,names:string[],entry:string,expanded:Record<string,boolean>,focused=entry){
 const tree=page.getByRole('tree',{name:'Steps in this trace',exact:true});
 await expect(tree.getByRole('treeitem')).toHaveCount(names.length);
 expect(await tree.getByRole('treeitem').evaluateAll(nodes=>nodes.map(node=>document.getElementById(node.getAttribute('aria-labelledby')!.split(/\s+/)[0])?.textContent))).toEqual(names);
 for(const name of names)await expect(tree.getByRole('treeitem',{name})).toBeVisible();
 const current=tree.getByRole('treeitem',{name:entry});await expect(current).toHaveAttribute('tabindex','0');
 expect(await tree.locator('*').evaluateAll(nodes=>nodes.filter(node=>node instanceof HTMLElement&&node.tabIndex>=0&&!node.matches(':disabled')).map(node=>document.getElementById(node.getAttribute('aria-labelledby')!.split(/\s+/)[0])?.textContent))).toEqual([entry]);
 for(const [name,value] of Object.entries(expanded))await expect(tree.getByRole('treeitem',{name})).toHaveAttribute('aria-expanded',String(value));
 if(focused)await expect(tree.getByRole('treeitem',{name:focused})).toBeFocused();
}

test('trace horizontal arrows traverse visible parents and children',async({page})=>{
 await fixture(page,'TraceWaterfall',navigationTrace);await page.goto('/');
 const item=(name:string)=>page.getByRole('treeitem',{name}),all=['Parent','Branch','Leaf','Other root'];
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
 await fixture(page,'TraceWaterfall',navigationTrace);await page.goto('/');const item=(name:string)=>page.getByRole('treeitem',{name}),status=page.getByRole('combobox',{name:'Span status',exact:true});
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
 const item=(name:string)=>page.getByRole('treeitem',{name}),filter=page.getByRole('searchbox',{name:'Filter spans',exact:true}),status=page.getByRole('combobox',{name:'Span status',exact:true}),ask=page.getByRole('button',{name:'Ask about this step',exact:true});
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
 await filter.fill('no matching span');await expect(page.getByRole('treeitem')).toHaveCount(0);expect(await page.getByRole('tree').locator('*').evaluateAll(nodes=>nodes.filter(node=>node instanceof HTMLElement&&node.tabIndex>=0&&!node.matches(':disabled')).length)).toBe(0);await expect(page.getByText('No steps match these filters.',{exact:true})).toBeVisible();await filter.focus();await page.keyboard.press('Tab');await expect(status).toBeFocused();await page.keyboard.press('Shift+Tab');await expect(filter).toBeFocused();
 await filter.fill('');await choose(page,'Span status','All statuses');await traceState(page,['Parent','Branch','Other root'],'Branch',{Parent:true,Branch:false},'');
});

test('trace source revisions cannot be refreshed by editing a local filter',async({page})=>{
 const {host}=await fixture(page,'TraceWaterfall',suppliedTrace);await page.goto('/');await page.getByRole('treeitem',{name:'Parse document'}).click();host.setInput('data',{...suppliedTrace,revision:'trace-5'});await host.publish();await page.getByRole('searchbox',{name:'Filter spans',exact:true}).fill('Parse');await expect(page.getByRole('button',{name:'Ask about this step',exact:true})).toBeDisabled();await page.getByRole('treeitem',{name:'Parse document'}).click();await expect(page.getByRole('button',{name:'Ask about this step',exact:true})).toBeEnabled();
});
test('trace ruler and span tracks share an exact time origin at desktop and narrow widths',async({page})=>{
 await fixture(page,'TraceWaterfall',suppliedTrace);await page.goto('/');for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await expect.poll(()=>page.locator('.trace-waterfall').evaluate(node=>{const ruler=node.querySelector('.trace-ruler>div')!.getBoundingClientRect(),track=node.querySelector('.trace-track')!.getBoundingClientRect();return Math.abs(ruler.left-track.left)<1&&Math.abs(ruler.width-track.width)<1;})).toBe(true);}
});
test('fractional trace timing uses the same scale as its ruler',async({page})=>{
 await fixture(page,'TraceWaterfall',{revision:'fractional',spans:[{id:'one',name:'Fast span',status:'ok',startMs:0,durationMs:.5}]});await page.goto('/');const row=page.getByRole('treeitem',{name:'Fast span'});await expect(row).toBeVisible();expect(await row.evaluate(node=>{const track=node.querySelector('.trace-track')!.getBoundingClientRect(),bar=node.querySelector('.trace-bar')!.getBoundingClientRect();return bar.width/track.width;})).toBeCloseTo(1,2);
});
test('trace timing summary treats start-only spans as a partial lower bound',async({page})=>{
 await fixture(page,'TraceWaterfall',{revision:'partial',spans:[{id:'done',name:'Complete step',status:'ok',startMs:0,durationMs:50},{id:'started',name:'Started step',status:'unknown',startMs:180}]});await page.goto('/');
 await expect(page.locator('.trace-stat-total')).toHaveText('180 ms+');await expect(page.getByRole('treeitem',{name:'Started step'})).toContainText('No timing in this record');
});

test('partial trace timing floors rounded totals to remain a lower bound',async({page})=>{
 await fixture(page,'TraceWaterfall',{revision:'partial-floor',spans:[{id:'done',name:'Complete step',status:'ok',startMs:0,durationMs:50},{id:'started',name:'Started step',status:'unknown',startMs:179.999}]});await page.goto('/');
 await expect(page.locator('.trace-stat-total')).toHaveText('179.99 ms+');
});

test('trace service labels truncate before hiding step names',async({page})=>{
 await fixture(page,'TraceWaterfall',{revision:'labels',spans:[{id:'long-service',name:'Parse document',service:'very-long-service-name-'.repeat(6),status:'ok',startMs:0,durationMs:10}]});await page.goto('/');
 const metrics=await page.getByRole('treeitem',{name:'Parse document'}).locator('.trace-span-label').evaluate(label=>{const name=label.querySelector('strong')!.getBoundingClientRect(),service=label.querySelector('small')!,serviceRect=service.getBoundingClientRect(),box=label.getBoundingClientRect();return {nameWidth:name.width,serviceWidth:serviceRect.width,serviceScroll:service.scrollWidth,boxWidth:box.width};});
 expect(metrics.nameWidth).toBeGreaterThanOrEqual(47);expect(metrics.serviceWidth).toBeLessThan(metrics.serviceScroll);expect(metrics.nameWidth+metrics.serviceWidth).toBeLessThan(metrics.boxWidth);
});

test('trace duration labels do not cover short edge bars',async({page})=>{
 await fixture(page,'TraceWaterfall',{revision:'edge',spans:[{id:'base',name:'Base step',status:'ok',startMs:0,durationMs:100},{id:'edge',name:'Edge step',status:'ok',startMs:99,durationMs:1}]});await page.goto('/');
 const overlap=await page.getByRole('treeitem',{name:'Edge step'}).evaluate(row=>{const bar=row.querySelector('.trace-bar')!.getBoundingClientRect(),duration=row.querySelector('.trace-duration')!.getBoundingClientRect();return Math.min(bar.right,duration.right)-Math.max(bar.left,duration.left)>0&&Math.min(bar.bottom,duration.bottom)-Math.max(bar.top,duration.top)>0;});
 expect(overlap).toBe(false);
});

test('filtered and collapsed trace views always retain a keyboard entry',async({page})=>{
 await fixture(page,'TraceWaterfall',suppliedTrace);await page.goto('/');await page.getByRole('treeitem',{name:'Parse document'}).click();await page.getByRole('searchbox',{name:'Filter spans',exact:true}).fill('Legacy');await expect(page.getByRole('treeitem',{name:'Import request'})).toHaveAttribute('tabindex','0');
 await page.getByRole('searchbox',{name:'Filter spans',exact:true}).fill('');await page.getByRole('treeitem',{name:'Read source bytes'}).click();await page.getByRole('button',{name:'Collapse Parse document',exact:true}).click();await expect(page.getByRole('treeitem',{name:'Import request'})).toHaveAttribute('tabindex','0');
});
test('invalid replacement data shows an honest unavailable state without external reads',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));const {host}=await fixture(page,'ArchitectureCanvas',suppliedGraph);await page.goto('/');await page.getByRole('button',{name:previewName,exact:true}).click();host.setInput('data',{...suppliedGraph,edges:[{from:'preview',to:'absent'}]});await host.publish();await expect(page.getByText('Architecture data is unavailable from the connected source.',{exact:true})).toBeVisible();await expect(page.locator('.architecture-canvas svg')).toHaveCount(0);expect(errors).toEqual([]);
});
test('pending proposal actions do not block local board movement or duplicate submission',async({page})=>{
 let release!:()=>void;const pending=new Promise<void>(resolve=>{release=resolve;});const {host}=await fixture(page,'WorkflowBoard',suppliedBoard,{},async()=>{await pending;return {};});try{await page.goto('/');await page.getByRole('button',{name:retryName,exact:true}).click();await choose(page,'Change lane','In review');await page.getByRole('button',{name:/^Send \d+ card/,exact:true}).click();await expect(page.getByRole('button',{name:'Sending\u2026',exact:true})).toBeDisabled();await choose(page,'Change lane','Prepared');await expect(page.getByRole('region',{name:'Prepared, 1 card, all cards moved locally',exact:true})).toContainText('Keep retries ordered');expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(1);}finally{release();}
});
test('batched theme and narrow captures preserve distinct geometry and reduced motion',async({page},info)=>{
 // This case captures three surfaces in three theme and viewport combinations.
 test.setTimeout(90_000);
 const directory=resolve('.harness-work-objects-evidence');await mkdir(directory,{recursive:true});const captures:string[]=[];
 for(const [kind,data,selection] of [['WorkflowBoard',suppliedBoard,retryName],['ArchitectureCanvas',suppliedGraph,parserName],['TraceWaterfall',suppliedTrace,'Parse document']] as const){
  const {host}=await fixture(page,kind,data);for(const [theme,width] of [['light',1440],['dark',1440],['light',390]] as const){host.snapshot.settings.theme=theme;await page.emulateMedia({reducedMotion:'reduce',colorScheme:theme});await page.setViewportSize({width,height:1000});await page.goto('/');await page.getByRole(kind==='TraceWaterfall'?'treeitem':'button',{name:selection}).click();const object=page.locator('.work-object');await expect(object).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);await expect.poll(()=>object.evaluate(node=>node.getAnimations({subtree:true}).filter(animation=>animation.playState==='running').length)).toBe(0);const file=`${kind}-${theme}-${width}.png`;await object.screenshot({path:resolve(directory,file),animations:'disabled'});captures.push(file);}
  await page.unrouteAll({behavior:'wait'});
 }
 await writeFile(resolve(directory,'manifest.json'),JSON.stringify({provenance:'Authored synthetic local source data through the actual artifact renderer; no model, authentication or live service calls.',captures,project:info.project.name},null,2));
});


test('architecture pointer reselection refreshes source authority without replaying decoration',async({page})=>{
 const {host}=await fixture(page,'ArchitectureCanvas',suppliedGraph);await page.goto('/');const node=page.getByRole('button',{name:parserName,exact:true}),ask=page.getByRole('button',{name:'Ask about this node',exact:true});
 await node.click();await expect(page.locator('.work-selection-halo')).toHaveCount(1);await expect(page.locator('.work-selection-halo')).toHaveCount(0);
 host.setInput('data',{...suppliedGraph,revision:'architecture-3'});await host.publish();await expect(ask).toBeDisabled();
 await node.click();await expect(ask).toBeEnabled();expect(await page.locator('.work-selection-halo').count()).toBe(0);
 await expect.poll(()=>host.snapshot.userStates[0].values.view).toMatchObject({selectedId:'parser',sourceRevision:'architecture-3'});
});

test('trace pointer reselection refreshes source authority without replaying decoration',async({page})=>{
 const {host}=await fixture(page,'TraceWaterfall',suppliedTrace);await page.goto('/');const span=page.getByRole('treeitem',{name:'Parse document'}),ask=page.getByRole('button',{name:'Ask about this step',exact:true});
 await span.click();await expect(page.locator('.work-selection-halo')).toHaveCount(1);await expect(page.locator('.work-selection-halo')).toHaveCount(0);
 host.setInput('data',{...suppliedTrace,revision:'trace-5'});await host.publish();await expect(ask).toBeDisabled();
 await span.click();await expect(ask).toBeEnabled();expect(await page.locator('.work-selection-halo').count()).toBe(0);
 await expect.poll(()=>host.snapshot.userStates[0].values.view).toMatchObject({selectedId:'parse',sourceRevision:'trace-5'});
});

test('architecture and trace selections have subtle finite perimeter accents without white edges',async({page})=>{
 await fixture(page,'ArchitectureCanvas',suppliedGraph);await page.goto('/');const queue=page.locator('[data-architecture-node="queue"]');expect(await queue.evaluate(node=>getComputedStyle(node).borderLeftWidth)).toBe('1px');
 await queue.click();await expect(queue.locator('.work-selection-halo')).toBeAttached();await expect(queue.locator('.work-selection-halo')).toHaveCount(0);
 await page.reload();await expect(queue).toHaveAttribute('aria-pressed','true');await expect(queue.locator('.work-selection-halo')).toHaveCount(0);
 await fixture(page,'TraceWaterfall',suppliedTrace);await page.goto('/');const span=page.getByRole('treeitem',{name:'Parse document'});expect(await span.locator('.trace-bar').evaluate(node=>getComputedStyle(node).boxShadow)).not.toBe('none');
 await page.emulateMedia({reducedMotion:'reduce'});await span.click();await expect(span.locator('.work-selection-halo')).toHaveCount(0);await expect(span).toHaveAttribute('aria-selected','true');
});

for(const policy of ['off','reduced'] as const){
 test(`app ${policy} settles active board motion and preserves keyboard focus`,async({page})=>{
  await page.emulateMedia({reducedMotion:'no-preference'});await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');const card=page.locator('[data-card-select="retry"]');
  await page.locator('[data-work-card="retry"]').dragTo(page.getByRole('region',{name:'In review, 1 card, no cards moved locally',exact:true}));
  const result=await page.locator('[data-work-card="retry"]').evaluate(async(node,policy)=>{const before=node.getAnimations().length;document.documentElement.dataset.motion=policy;await Promise.resolve();return {before,after:node.getAnimations().length};},policy);
  expect(result.before).toBeGreaterThan(0);expect(result.after).toBe(0);await expect(card).toBeFocused();await page.evaluate(()=>document.documentElement.dataset.motion='system');expect(await page.locator('[data-work-card="retry"]').evaluate(node=>node.getAnimations().length)).toBe(0);
 });
 test(`app ${policy} settles selection halo without replay`,async({page})=>{
  await page.emulateMedia({reducedMotion:'no-preference'});await fixture(page,'ArchitectureCanvas',suppliedGraph);await page.goto('/');const node=page.getByRole('button',{name:parserName,exact:true});await node.click();
  await expect(page.locator('.work-selection-halo')).toHaveCount(1);
  expect(await page.evaluate(async policy=>{document.documentElement.dataset.motion=policy;await Promise.resolve();return document.querySelectorAll('.work-selection-halo').length;},policy)).toBe(0);
  await node.press('ArrowDown');await expect(page.getByRole('button',{name:queueName,exact:true})).toBeFocused();expect(await page.locator('.work-selection-halo').count()).toBe(0);
  await page.evaluate(()=>document.documentElement.dataset.motion='system');expect(await page.locator('.work-selection-halo').count()).toBe(0);
 });
}

test('halo replacement and unmount cancel previously owned animation work',async({page})=>{
 await page.emulateMedia({reducedMotion:'no-preference'});const {host}=await fixture(page,'ArchitectureCanvas',suppliedGraph);await page.goto('/');const node=page.getByRole('button',{name:parserName,exact:true});await node.click();
 const tone=await page.locator('.work-selection-halo').evaluate(node=>{const animation=node.getAnimations()[0];animation.pause();animation.currentTime=Number(animation.effect!.getTiming().duration)*.35;Object.assign(window,{previousHalo:animation});const probe=document.createElement('span');probe.style.color='var(--ui-focus-ring,#808080)';document.body.append(probe);const neutral=getComputedStyle(probe).color;probe.remove();const style=getComputedStyle(node);return{neutral,color:style.borderColor,shadow:style.boxShadow};});
 expect(tone.color).toBe(tone.neutral);expect(tone.shadow).toBe('none');
 await page.getByRole('button',{name:queueName,exact:true}).click();
 expect(await page.evaluate(()=>(window as unknown as {previousHalo:Animation}).previousHalo.playState)).toBe('idle');
 await page.locator('.work-selection-halo').evaluate(node=>{const animation=node.getAnimations()[0];animation.pause();Object.assign(window,{lastHalo:animation});});
 host.snapshot.artifacts=[];await host.publish();await expect(page.locator('.architecture-canvas')).toHaveCount(0);
 expect(await page.evaluate(()=>(window as unknown as {lastHalo:Animation}).lastHalo.playState)).toBe('idle');
});
test('architecture keyboard selection stays quiet while pointer selection plays the halo',async({page})=>{
 await fixture(page,'ArchitectureCanvas',suppliedGraph);await page.goto('/');
 const parser=page.getByRole('button',{name:parserName,exact:true});
 await parser.click();expect(await parser.evaluate(el=>el.getAnimations().length)).toBeGreaterThan(0);
 await parser.press('ArrowDown');const queue=page.getByRole('button',{name:queueName,exact:true});
 await expect(queue).toHaveAttribute('aria-pressed','true');await expect(queue).toBeFocused();
 expect(await queue.evaluate(el=>el.getAnimations().filter(animation=>!(animation instanceof CSSTransition)).length)).toBe(0);
});
test('trace zero-duration spans are exact start markers and the caption counts supplied spans',async({page})=>{
 const data={revision:'trace-z',spans:[{id:'a',name:'Parent',startMs:0,durationMs:100,status:'ok'},{id:'b',parentId:'a',name:'Marker',startMs:50,durationMs:0,status:'ok'},{id:'c',name:'Tail',startMs:100,durationMs:60,status:'ok'}]};
 await fixture(page,'TraceWaterfall',data);await page.goto('/');
 await expect(page.getByText('3 steps in this trace',{exact:true})).toBeVisible();
 const zero=page.locator('.trace-bar-zero');await expect(zero).toHaveCount(1);
 const geometry=await zero.evaluate(el=>{const rect=el.getBoundingClientRect(),track=el.parentElement!.getBoundingClientRect();return {width:rect.width,start:(rect.left-track.left)/track.width};});
 expect(geometry.width).toBeCloseTo(2,0);expect(geometry.start).toBeCloseTo(50/160,3);
});

test('filtered-out trace selection hides detail, disables the action, and restores on clear',async({page})=>{
 await fixture(page,'TraceWaterfall',suppliedTrace);await page.goto('/');
 await page.getByRole('treeitem',{name:'Parse document worker 170 ms status error',exact:true}).click();
 await expect(page.locator('.trace-detail')).toBeVisible();
 const action=page.getByRole('button',{name:'Ask about this step',exact:true});
 await expect(action).toBeEnabled();
 await page.getByRole('searchbox',{name:'Filter spans',exact:true}).fill('zzzz-no-match');
 await expect(page.locator('.trace-detail')).toHaveCount(0);
 await expect(page.getByRole('status').filter({hasText:'The selected step is hidden by the current filters. Clear the filters to inspect it.'})).toBeVisible();
 await expect(action).toBeDisabled();
 await expect(page.locator('.trace-waterfall .work-object-footer')).toContainText('Selected step hidden by filters.');
 await page.getByRole('searchbox',{name:'Filter spans',exact:true}).fill('');
 await expect(page.locator('.trace-detail')).toBeVisible();
 await expect(action).toBeEnabled();
});

test('filter and clear transitions of the trace detail region are instant, never animated',async({page})=>{
 await fixture(page,'TraceWaterfall',suppliedTrace);await page.goto('/');
 await page.getByRole('treeitem',{name:'Parse document worker 170 ms status error',exact:true}).click();
 await expect(page.locator('.trace-detail')).toBeVisible();
 const shell=page.locator('.trace-waterfall .task-motion-region');
 // settle into the fully open state before measuring
 await expect.poll(()=>shell.evaluate(el=>({phase:el.getAttribute('data-motion-phase'),height:el.getBoundingClientRect().height}))).toMatchObject({phase:'open'});
 const openHeight=(await shell.evaluate(el=>el.getBoundingClientRect().height));
 expect(openHeight).toBeGreaterThan(20);
 await page.getByRole('searchbox',{name:'Filter spans',exact:true}).fill('zzzz-no-match');
 const duringClose=await shell.evaluate(el=>({phase:el.getAttribute('data-motion-phase'),height:el.getBoundingClientRect().height}));
 expect(duringClose.phase).toBe('closed');
 expect(duringClose.height).toBe(0);
 await page.waitForTimeout(60);
 const afterClose=await shell.evaluate(el=>({phase:el.getAttribute('data-motion-phase'),height:el.getBoundingClientRect().height}));
 expect(afterClose.phase).toBe('closed');
 expect(afterClose.height).toBe(0);
 await page.getByRole('searchbox',{name:'Filter spans',exact:true}).fill('');
 const duringOpen=await shell.evaluate(el=>({phase:el.getAttribute('data-motion-phase'),height:el.getBoundingClientRect().height}));
 expect(duringOpen.phase).toBe('open');
 expect(duringOpen.height).toBeCloseTo(openHeight,0);
 await page.waitForTimeout(60);
 const afterOpen=await shell.evaluate(el=>({phase:el.getAttribute('data-motion-phase'),height:el.getBoundingClientRect().height}));
 expect(afterOpen.phase).toBe('open');
 expect(afterOpen.height).toBeCloseTo(openHeight,0);
});

test('trace selection hidden by non-empty filter results keeps footer precedence truthful',async({page})=>{
 await fixture(page,'TraceWaterfall',suppliedTrace);await page.goto('/');
 const footer=page.locator('.trace-waterfall .work-object-footer');
 await expect(footer).toContainText('Select a step to inspect its timing.');
 await page.getByRole('treeitem',{name:'Parse document worker 170 ms status error',exact:true}).click();
 await expect(footer).toContainText('Times come from the trace record.');
 await page.getByRole('searchbox',{name:'Filter spans',exact:true}).fill('legacy');
 await expect(page.locator('.trace-filtered-selection')).toBeVisible();
 await expect(page.getByRole('button',{name:'Ask about this step',exact:true})).toBeDisabled();
 await expect(footer).toContainText('Selected step hidden by filters.');
 await expect(footer).not.toContainText('Times come from the trace record.');
});

test('lane movement announces exact live status for keyboard, selector and drag (issue #4146 R1-R5)',async({page})=>{
 await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');
 const status=page.locator('.workflow-board [role="status"][aria-live="polite"]');
 await expect(status).toHaveText('');
 // Alt+ArrowRight commits one move with exact R3 singular text.
 const card=page.locator('[data-card-select="retry"]');await card.click();await card.press('Alt+ArrowRight');
 await expect(status).toHaveText('Keep retries ordered moved to In review. 1 unsent move.');
 await expect(card).toBeFocused();
 // Moving the same card onward keeps plural copy.
 await card.press('Alt+ArrowRight');
 await expect(status).toHaveText('Keep retries ordered moved to Prepared. 1 unsent move.');
 // Moving it back to its source lane produces the exact R4 text.
 await card.press('Alt+ArrowLeft');await card.press('Alt+ArrowLeft');
 await expect(status).toHaveText('Keep retries ordered moved back to Ready. No unsent moves.');
 // Selector movement announces with the destination lane label.
 await card.click();
 const lane=page.locator('.workflow-move-select select, .workflow-move-select [role="combobox"]').first();
 await lane.click();await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
 await expect(status).toHaveText('Keep retries ordered moved to In review. 1 unsent move.');
 // Moving a second card produces plural unsent copy.
 const grant=page.locator('[data-card-select="grant"]');await grant.click();await grant.press('Alt+ArrowRight');
 await expect(status).toHaveText('Bound document grants moved to In review. 2 unsent moves.');
 // Reload restoration and source refresh never announce.
 await page.reload();
 await expect(status).toHaveText('');
});

test('dropping a card into its current lane does not announce another move (issue #4146 review)',async({page})=>{
 await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');
 const status=page.locator('.workflow-board [role="status"][aria-live="polite"]'),card=page.locator('[data-work-card="retry"]'),lanes=page.locator('.workflow-lane');
 await card.dragTo(lanes.nth(1));
 await expect(status).toHaveText('Keep retries ordered moved to In review. 1 unsent move.');
 await status.evaluate(node=>{
  (window as unknown as {__workflowLiveMutations?:number}).__workflowLiveMutations=0;
  new MutationObserver(mutations=>{(window as unknown as {__workflowLiveMutations?:number}).__workflowLiveMutations=(window as unknown as {__workflowLiveMutations?:number}).__workflowLiveMutations!+mutations.length;}).observe(node,{childList:true,characterData:true,subtree:true});
 });
 await card.dragTo(lanes.nth(1));
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 expect(await page.evaluate(()=>(window as unknown as {__workflowLiveMutations?:number}).__workflowLiveMutations??0)).toBe(0);
 await expect(status).toHaveText('Keep retries ordered moved to In review. 1 unsent move.');
 await card.dragTo(lanes.nth(2));
 await expect(status).toHaveText('Keep retries ordered moved to Prepared. 1 unsent move.');
 expect(await page.evaluate(()=>(window as unknown as {__workflowLiveMutations?:number}).__workflowLiveMutations??0)).toBeGreaterThan(0);
});

test('repeat identical submissions mutate the live region again (issue #4146 review)',async({page})=>{
 const {host}=await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');
 const card=page.locator('[data-card-select="retry"]'),status=page.locator('.workflow-board [role="status"][aria-live="polite"]');
 await card.click();await card.press('Alt+ArrowRight');await page.getByRole('button',{name:'Send 1 card',exact:true}).click();
 await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);
 await expect(status).toHaveText('Proposal sent: 1 move. Waiting for the source to update.');
 await status.evaluate(node=>{
  (window as unknown as {__workflowLiveMutations?:number}).__workflowLiveMutations=0;
  new MutationObserver(mutations=>{(window as unknown as {__workflowLiveMutations?:number}).__workflowLiveMutations=(window as unknown as {__workflowLiveMutations?:number}).__workflowLiveMutations!+mutations.length;}).observe(node,{childList:true,characterData:true,subtree:true});
 });
 await page.getByRole('button',{name:'Send 1 card again',exact:true}).click();
 await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(2);
 await expect.poll(()=>page.evaluate(()=>(window as unknown as {__workflowLiveMutations?:number}).__workflowLiveMutations??0)).toBeGreaterThan(0);
 await expect(status).toHaveText('Proposal sent: 1 move. Waiting for the source to update.');
});

test('successful submission renders exact sent-waiting copy and repeat is explicit (issue #4146 R7-R12)',async({page})=>{
 const {host}=await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');
 const card=page.locator('[data-card-select="retry"]');await card.click();await card.press('Alt+ArrowRight');
 const status=page.locator('.workflow-board [role="status"][aria-live="polite"]');
 await expect(page.locator('.workflow-board header').first()).toContainText('3 cards · 1 unsent move');
 await page.getByRole('button',{name:'Send 1 card',exact:true}).click();
 await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);
 await expect(status).toHaveText('Proposal sent: 1 move. Waiting for the source to update.');
 await expect(page.locator('.workflow-board header').first()).toContainText('3 cards · 1 move sent, waiting for source');
 await expect(page.locator('.workflow-board .work-object-footer')).toContainText('1 move sent, waiting for source');
 await expect(card).toContainText('Move sent');
 await expect(card).not.toContainText('Moved (not sent)');
 const again=page.getByRole('button',{name:'Send 1 card again',exact:true});
 await expect(again).toBeEnabled();
 // Editing the draft after submission returns to exact unsent copy.
 await card.press('Alt+ArrowRight');
 await expect(status).toHaveText('Keep retries ordered moved to Prepared. 1 unsent move.');
 await expect(page.locator('.workflow-board header').first()).toContainText('3 cards · 1 unsent move');
 await expect(card).toContainText('Moved (not sent)');
 await expect(page.getByRole('button',{name:'Send 1 card',exact:true})).toBeEnabled();
 // Moving back reproduces the exact submitted proposal: comparison and announcement both return to sent-waiting (R8).
 await card.press('Alt+ArrowLeft');
 await expect(status).toHaveText('Keep retries ordered moved to In review. 1 move already sent, waiting for the source to update.');
 await expect(page.locator('.workflow-board header').first()).toContainText('3 cards · 1 move sent, waiting for source');
 const repeat=page.getByRole('button',{name:'Send 1 card again',exact:true});
 await expect(repeat).toBeEnabled();
 await repeat.click();
 await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(2);
 // Sent-waiting persists across reload.
 await page.reload();
 await expect(page.locator('.workflow-board header').first()).toContainText('3 cards · 1 move sent, waiting for source');
 await expect(status).toHaveText('');
 // Reset to source clears the submitted record without announcing.
 const lanes=page.getByRole('button',{name:'Reset to source',exact:true});
 host.setInput('data',{...suppliedBoard,revision:'board-8'});await host.publish();
 await expect(lanes).toBeVisible();await lanes.click();
 await expect(status).toHaveText('');
 await card.click();await card.press('Alt+ArrowRight');
 await expect(page.locator('.workflow-board header').first()).toContainText('3 cards · 1 unsent move');
});

test('sent-waiting repeat copy wins over a custom action label (issue #4146 R10)',async({page})=>{
 const snapshot=taskFixture({root:'view',elements:{view:{type:'WorkflowBoard',props:{dataBinding:'data',stateKey:'view',actionId:'ask',actionLabel:'Send move proposal'}}}} as TaskSpec,{data:suppliedBoard});
 await serveTaskFixture(page,snapshot);await page.goto('/');
 const card=page.locator('[data-card-select="retry"]');await card.click();await card.press('Alt+ArrowRight');
 await page.getByRole('button',{name:'Send move proposal',exact:true}).click();
 await expect(page.getByRole('button',{name:'Send 1 card again',exact:true})).toBeEnabled();
 await expect(page.getByRole('button',{name:'Send move proposal',exact:true})).toHaveCount(0);
});

test('failed submission keeps unsent copy, placements and exact failure status (issue #4146 R13)',async({page})=>{
 const {host}=await fixture(page,'WorkflowBoard',suppliedBoard,{},async()=>{throw Error('fixture rejection');});
 await page.goto('/');
 const card=page.locator('[data-card-select="retry"]');await card.click();await card.press('Alt+ArrowRight');
 const status=page.locator('.workflow-board [role="status"][aria-live="polite"]');
 await page.getByRole('button',{name:'Send 1 card',exact:true}).click();
 await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);
 await expect(status).toHaveText('Proposal not sent. Review the error message.');
 await expect(page.locator('.workflow-board header').first()).toContainText('3 cards · 1 unsent move');
 await expect(card).toContainText('Moved (not sent)');
 await expect(page.getByRole('button',{name:'Send 1 card',exact:true})).toBeEnabled();
 await expect(page.getByText('fixture rejection',{exact:false})).toBeVisible();
});

test('workflow cards expose exact speech-compatible accessible names (issue #4145 R1-R4)',async({page})=>{
 await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');
 for(const name of ['Runtime Keep retries ordered Mira','Security Bound document grants Jules','Docs Prepare migration notes Sam'])await expect(page.getByRole('button',{name,exact:true})).toBeVisible();
 const initialAxe=await new AxeBuilder({page}).include('.workflow-board').analyze();
 expect(initialAxe.violations.filter(violation=>violation.id==='label-content-name-mismatch')).toEqual([]);
 // Move without sending: exact moved name with visible punctuation form.
 const card=page.getByRole('button',{name:'Runtime Keep retries ordered Mira',exact:true});await card.click();await card.press('Alt+ArrowRight');
 await expect(page.getByRole('button',{name:'Runtime Keep retries ordered Mira Moved (not sent)',exact:true})).toBeFocused();
 // Unassigned owner and missing tag fallbacks join the same chain.
 await fixture(page,'WorkflowBoard',{revision:'fallbacks',lanes:[{id:'ready',label:'Ready'}],cards:[{id:'bare',laneId:'ready',title:'Prepare migration notes'}]});await page.goto('/');
 await expect(page.getByRole('button',{name:'Work item Prepare migration notes Unassigned',exact:true})).toBeVisible();
 const axe=await new AxeBuilder({page}).include('.workflow-board').analyze();
 expect(axe.violations.filter(violation=>violation.id==='label-content-name-mismatch')).toEqual([]);
});

test('lane selector is named Change lane and described by the selected card title (issue #4145 R6)',async({page})=>{
 await fixture(page,'WorkflowBoard',suppliedBoard);await page.goto('/');
 await page.getByRole('button',{name:'Runtime Keep retries ordered Mira',exact:true}).click();
 const lane=page.getByRole('combobox',{name:'Change lane',exact:true});
 await expect(lane).toBeVisible();
 const describedBy=await lane.getAttribute('aria-describedby');
 expect(describedBy).toBeTruthy();
 expect(await page.evaluate(id=>document.getElementById(id)?.textContent,describedBy!)).toBe('Keep retries ordered');
});

test('architecture nodes expose exact kind-label speech-compatible names (issue #4145 R5)',async({page})=>{
 await fixture(page,'ArchitectureCanvas',suppliedGraph);await page.goto('/');
 for(const name of ['client Document preview','service Bounded parser','queue Draft queue','store Resource store'])await expect(page.getByRole('button',{name,exact:true})).toBeVisible();
 const axe=await new AxeBuilder({page}).include('.architecture-canvas').analyze();
 expect(axe.violations.filter(violation=>violation.id==='label-content-name-mismatch')).toEqual([]);
});

test('two identical trace artifacts produce zero duplicate ids and resolvable references (issue #4145 R8)',async({page})=>{
 const snapshot=taskFixture({root:'view',elements:{view:{type:'Stack',props:{gap:'md'},children:['first','second']},first:{type:'TraceWaterfall',props:{dataBinding:'data',stateKey:'view'}},second:{type:'TraceWaterfall',props:{dataBinding:'data',stateKey:'second'}}} } as TaskSpec,{data:suppliedTrace},{});
 await serveTaskFixture(page,snapshot);await page.goto('/');
 const result=await page.evaluate(()=>{
  const ids=[...document.querySelectorAll('[id]')].map(node=>node.id);
  const counts=new Map();for(const id of ids)counts.set(id,(counts.get(id)??0)+1);
  const duplicates=[...counts.entries()].filter(([,count])=>count>1).map(([id])=>id);
  const dangling=[];for(const row of document.querySelectorAll('[aria-labelledby]'))for(const token of (row.getAttribute('aria-labelledby')??'').split(/\s+/).filter(Boolean))if(!document.getElementById(token))dangling.push(token);
  return {duplicates,dangling,idCount:ids.length};
 });
 expect(result.idCount).toBeGreaterThan(0);
 expect(result.duplicates).toEqual([]);
 expect(result.dangling).toEqual([]);
 // Both copies keep the exact #3896 name composition.
 for(const name of ['Import request gateway 240 ms status ok','Parse document worker 170 ms status error'])await expect(page.getByRole('treeitem',{name,exact:true})).toHaveCount(2);
});
