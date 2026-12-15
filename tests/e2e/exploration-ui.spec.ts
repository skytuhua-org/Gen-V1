import {test,expect,type Page} from '@playwright/test';
import {taskFixture,serveTaskFixture,type TaskSpec} from './task-interface-fixture';
import { sha256Hex } from '../../packages/core/hash.ts';

import {taskDesignScenes} from '../../scripts/task-design-scenes';
import type {LogData} from '../../packages/ui-catalog/exploration';

type AnnotatorView = { annotations: { text?: string; x?: number; y?: number }[]; previous?: { annotations: { text?: string }[] } };
export const suppliedSlots={title:'Review windows',timeZone:'America/New_York',slots:[{id:'a',start:'2026-11-03T10:00:00-05:00',end:'2026-11-03T10:30:00-05:00',label:'Design review',availability:'available',detail:'Review the supplied screens together.'},{id:'b',start:'2026-11-03T11:00:00-05:00',end:'2026-11-03T11:30:00-05:00',label:'Already occupied',availability:'unavailable'},{id:'c',start:'2026-11-04T14:00:00-05:00',end:'2026-11-04T14:45:00-05:00',label:'Alternate review',availability:'tentative'}],source:'Synthetic supplied windows; no calendar is connected.'};
export const suppliedLogs={title:'Checkout investigation',events:[{id:'one',timestamp:'2026-11-03T15:00:00Z',level:'info',message:'Request accepted',stream:'checkout',correlationId:'request-17'},{id:'two',timestamp:'2026-11-03T15:00:01Z',level:'warning',message:'Retry budget is nearly exhausted',stream:'checkout',detail:'Attempts: 2 of 3',correlationId:'request-17'},{id:'three',level:'error',message:'The payment worker exited',stream:'payments',detail:'Supplied trace\n  checkout.mjs:42\n  request-17',correlationId:'request-17'}],source:'Synthetic local log records; no terminal is started.'};
const image='<svg xmlns="http://www.w3.org/2000/svg" width="720" height="420"><rect width="720" height="420" fill="#e8eaf0"/><rect x="40" y="40" width="640" height="340" rx="14" fill="#fff"/><rect x="75" y="80" width="210" height="20" rx="4" fill="#26334b"/><rect x="75" y="122" width="390" height="8" rx="4" fill="#a5aebb"/><rect x="75" y="146" width="310" height="8" rx="4" fill="#a5aebb"/><rect x="75" y="215" width="210" height="100" rx="8" fill="#d8e3ff"/><rect x="310" y="215" width="330" height="100" rx="8" fill="#eff1f5"/></svg>';

test('narrow log severity text has a clear gap before each message',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await explorationFixture(page,'LogExplorer',{events:[{id:'warning',level:'warning',message:'Cached price was unavailable'},{id:'unknown',level:'unknown',message:'Imported diagnostic note'}]});await page.goto('/');
 const rows=page.locator('.log-event');await expect(rows).toHaveCount(2);
 const gaps=await rows.evaluateAll(nodes=>nodes.map(node=>{const label=node.querySelector('.log-event-level')!,message=node.querySelector('.log-event-message')!;const range=document.createRange();range.selectNodeContents(label);return message.getBoundingClientRect().left-range.getBoundingClientRect().right;}));
 expect(gaps.every(gap=>gap>=8)).toBe(true);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
export async function explorationFixture(page:Page,kind:'ImageAnnotator'|'SchedulePicker'|'LogExplorer',data:unknown={},values:Record<string,unknown>={},action?:Parameters<typeof serveTaskFixture>[2]){
 const props=kind==='ImageAnnotator'?{resourceId:'image-one',alt:'Supplied screen for review',stateKey:'view',actionId:'feedback'}:{dataBinding:'data',stateKey:'view',actionId:'ask'};
 const snapshot=taskFixture({root:'view',elements:{view:{type:kind,props}}} as TaskSpec,kind==='ImageAnnotator'?{}:{data},values);
 snapshot.resources.push({id:'image-one',threadId:'task-thread',kind:'attachment',path:'C:/fixture/screen.svg',label:'Review screen',writable:false,createdAt:'2026-11-03T15:00:00Z'});
 const host=await serveTaskFixture(page,snapshot,action);
 await page.route('**/api/resources/image-one/content',route=>route.fulfill({contentType:'image/svg+xml',body:image}));
 return {snapshot,host};
}
test('image feedback supports immediate pins, keyboard movement and durable edits without modifying the source',async({page})=>{
 const {host}=await explorationFixture(page,'ImageAnnotator');await page.goto('/');const add=page.getByRole('button',{name:'Add pin',exact:true});await expect(add).toBeEnabled();await add.click();
 const pin=page.getByRole('button',{name:'Pin 1',exact:true});await expect(pin).toBeFocused();await pin.press('ArrowRight');await pin.press('Shift+ArrowDown');await page.getByRole('textbox',{name:'Pin feedback',exact:true}).fill('Make the selected action clearer.');
 await expect.poll(()=>{const view=host.snapshot.userStates[0].values.view as AnnotatorView | undefined;return view?.annotations[0]?.text;}).toBe('Make the selected action clearer.');
 const saved=(host.snapshot.userStates[0].values.view as AnnotatorView).annotations[0];expect(saved.x).toBeCloseTo(.51);expect(saved.y).toBeCloseTo(.55);
 await page.reload();await expect(page.getByRole('textbox',{name:'Pin feedback',exact:true})).toHaveValue('Make the selected action clearer.');await page.getByRole('button',{name:/Send feedback/,exact:true}).click();
 await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);const payload=host.commands.find(command=>command.type==='action.submit')!.payload.payload as { resourceId?: string; annotations: { text?: string }[] };expect(payload.resourceId).toBe('image-one');expect(payload.annotations[0].text).toBe('Make the selected action clearer.');expect(host.commands.some(command=>command.type.startsWith('operation.'))).toBe(false);
 await page.getByRole('button',{name:'Delete selected pin',exact:true}).click();await expect(pin).toHaveCount(0);
});
test('image surface adds centered pins with Enter and Space without nesting buttons',async({page})=>{
 const {host}=await explorationFixture(page,'ImageAnnotator');await page.goto('/');const imageButton=page.getByRole('button',{name:'Add pin to image',exact:true});await expect(imageButton).toBeEnabled();
 await imageButton.focus();await imageButton.press('Enter');await expect(page.getByRole('button',{name:'Pin 1',exact:true})).toBeFocused();
 await imageButton.focus();await imageButton.press('Space');await expect(page.getByRole('button',{name:'Pin 2',exact:true})).toBeFocused();
 await expect.poll(()=>(host.snapshot.userStates[0].values.view as any)?.annotations.length).toBe(2);const pins=(host.snapshot.userStates[0].values.view as any).annotations;expect(pins.every((pin:any)=>pin.x===.5&&pin.y===.5)).toBe(true);await expect(page.locator('.annotation-image button button')).toHaveCount(0);
});
test('image surface cannot add pins while its source is unavailable',async({page})=>{
 await explorationFixture(page,'ImageAnnotator');await page.route('**/api/resources/image-one/content',route=>route.fulfill({status:404}));await page.goto('/');await expect(page.getByRole('button',{name:'Add pin to image',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Pin 1',exact:true})).toHaveCount(0);
});
test('image source revocation clears its pixels and replacement cannot inherit old feedback',async({page})=>{
 const sourceIdentity=sha256Hex(JSON.stringify(['image-one','C:/fixture/screen.svg',null,null]));
 const {host,snapshot}=await explorationFixture(page,'ImageAnnotator',{}, {view:{resourceId:'image-one',sourceIdentity,selectedId:'old',annotations:[{id:'old',x:.3,y:.3,text:'Old source feedback'}]}});await page.goto('/');await expect(page.getByRole('textbox',{name:'Pin feedback',exact:true})).toHaveValue('Old source feedback');
 snapshot.resources=[];await host.publish();await expect(page.getByRole('img',{name:'Supplied screen for review',exact:true})).toHaveCount(0);await expect(page.getByRole('status').filter({hasText:'not available to this thread'})).toBeVisible();
 snapshot.resources=[{id:'image-two',threadId:'task-thread',kind:'attachment',path:'C:/fixture/other.svg',label:'Other screen',writable:false,createdAt:'2026-11-03T15:00:00Z'}];snapshot.artifacts[0].spec!.elements.view.props.resourceId='image-two';snapshot.artifacts[0].revision++;await page.route('**/api/resources/image-two/content',route=>route.fulfill({contentType:'image/svg+xml',body:image}));await host.publish();await expect(page.getByRole('button',{name:'Add pin',exact:true})).toBeEnabled();await expect(page.getByRole('button',{name:'Pin 1',exact:true})).toHaveCount(0);
});
test('schedule selection uses supplied timezone and retains exact windows across reload without booking',async({page})=>{
 const {host}=await explorationFixture(page,'SchedulePicker',suppliedSlots);await page.goto('/');await expect(page.getByRole('button',{name:'Send this time',exact:true})).toBeDisabled();await expect(page.getByRole('option',{name:'Already occupied',exact:true})).toBeDisabled();
 await page.getByRole('option',{name:'Design review',exact:true}).click();await expect(page.getByRole('option',{name:'Design review',exact:true})).toContainText('10:00');await page.reload();await expect(page.getByRole('option',{name:'Design review',exact:true})).toHaveAttribute('aria-selected','true');await page.getByRole('button',{name:'Send this time',exact:true}).click();
 await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);expect(host.commands.find(command=>command.type==='action.submit')!.payload.payload).toEqual({slotId:'a',start:'2026-11-03T10:00:00-05:00',end:'2026-11-03T10:30:00-05:00',timeZone:'America/New_York'});
});
test('a selected schedule slot becoming unavailable or disappearing cannot be submitted',async({page})=>{
 const {host}=await explorationFixture(page,'SchedulePicker',suppliedSlots);await page.goto('/');await page.getByRole('option',{name:'Design review',exact:true}).click();host.setInput('data',{...suppliedSlots,slots:suppliedSlots.slots.map(slot=>({...slot,availability:'unavailable'}))});await host.publish();await expect(page.getByRole('button',{name:'Send this time',exact:true})).toBeDisabled();await expect(page.locator('.schedule-change-notice')).toContainText('no longer available');
 host.setInput('data',{...suppliedSlots,slots:[]});await host.publish();await expect(page.getByRole('button',{name:'Send this time',exact:true})).toBeDisabled();expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
});
test('log filters, exact event details and selection survive source appends and reload',async({page})=>{
 const {host}=await explorationFixture(page,'LogExplorer',suppliedLogs);await page.goto('/');await page.getByRole('option',{name:'error: The payment worker exited',exact:true}).click();await expect(page.locator('.log-selection')).toContainText('Unavailable');await page.getByText('Event details',{exact:true}).click();await expect(page.locator('.log-selection pre')).toContainText('checkout.mjs:42');
 await page.getByRole('searchbox',{name:'Search logs',exact:true}).fill('payment');await expect(page.getByRole('listbox',{name:'Log events',exact:true}).getByRole('option')).toHaveCount(1);await page.reload();await expect(page.getByRole('searchbox',{name:'Search logs',exact:true})).toHaveValue('payment');await expect(page.getByRole('option',{name:'error: The payment worker exited',exact:true})).toHaveAttribute('aria-selected','true');
 host.setInput('data',{...suppliedLogs,events:[...suppliedLogs.events,{id:'four',level:'info',message:'Payment retry queued',stream:'payments'}]});await host.publish();await expect(page.getByRole('listbox',{name:'Log events',exact:true}).getByRole('option')).toHaveCount(2);await expect(page.getByRole('option',{name:'error: The payment worker exited',exact:true})).toHaveAttribute('aria-selected','true');await page.getByRole('button',{name:'Investigate event',exact:true}).click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);expect(host.commands.find(command=>command.type==='action.submit')!.payload.payload).toEqual({eventId:'three',correlationId:'request-17'});
});
function authoredIncidentSnapshot(){
 const scene=taskDesignScenes().find(item=>item.id==='log-incident')!;
 const snapshot=taskFixture(scene.spec,scene.inputs,scene.values);
 snapshot.artifacts[0].title=scene.title;
 snapshot.artifacts[0].actions.investigateEvent={kind:'agent'};
 snapshot.messages[0].role='user';
 snapshot.messages[0].content=scene.request;
 snapshot.threads[0].title=scene.threadTitle??scene.title;
 snapshot.threads[0].projectName='Task-specific interface review';
 snapshot.settings.theme='dark';
 return snapshot;
}

async function openDesktopIncident(page:Page){
 await page.setViewportSize({width:1920,height:1080});
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 await page.goto('/');
 const incident=page.getByRole('region',{name:'Checkout investigation',exact:true});
 await expect(incident).toBeVisible();
 expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
 return incident;
}

async function trackCompactIncidentCues(page:Page){
 await page.addInitScript(()=>{
  const animate=Element.prototype.animate,cues:{target:string;duration:number}[]=[];
  Object.assign(window,{compactIncidentCues:cues});
  Element.prototype.animate=function(frames,options){
   const animation=animate.call(this,frames,options);
   if(this.closest('.log-incident-evidence,.log-action'))cues.push({
    target:this.closest('.log-incident-evidence')?'evidence':'action',duration:Number(animation.effect?.getTiming().duration),
   });
   return animation;
  };
 });
 return ()=>page.evaluate(()=>(window as unknown as {compactIncidentCues:unknown[]}).compactIncidentCues);
}

for(const policy of ['full','reduced','off'] as const)test(`desktop compact checkout incident follows filters before an event is chosen (${policy})`,async({page})=>{
 await page.emulateMedia({reducedMotion:policy==='reduced'?'reduce':'no-preference'});
 const cues=await trackCompactIncidentCues(page);
 const snapshot=authoredIncidentSnapshot();
 if(policy==='off')snapshot.settings.preferences={motion:'off'};
 const host=await serveTaskFixture(page,snapshot);
 const incident=await openDesktopIncident(page);
 const timeline=incident.getByRole('listbox',{name:'Log events',exact:true});
 const evidence=incident.getByRole('region',{name:'Selected event evidence',exact:true});
 const action=incident.locator('.log-incident-action');
 const content=incident.locator('.log-content');
 const inspector=incident.locator('.log-incident-inspector');
 const source=incident.locator('.exploration-source > summary');
 const search=incident.getByRole('searchbox',{name:'Search logs',exact:true});
 const selected=timeline.getByRole('option',{selected:true});
 const related=incident.getByRole('button',{name:'Correlated events',exact:true});
 const heading=(name:string)=>evidence.getByRole('heading',{name,exact:true});
 const journal=()=>host.snapshot.userStates[0].values.incidentLog;
 const noMatch='no matching checkout event';
 const [actionNode,searchNode,timelineNode,sourceNode]=await Promise.all([
  action.elementHandle(),search.elementHandle(),timeline.elementHandle(),source.elementHandle(),
 ]);
 await expect(heading('Checkout request accepted')).toBeVisible();
 const readyTimeline=(await timeline.boundingBox())!;
 await expect(selected).toHaveAccessibleName('info: Checkout request accepted');
 await search.fill('quantity');
 await expect(search).toBeFocused();
 await expect(timeline.getByRole('option')).toHaveCount(1);
 await expect(selected).toHaveAccessibleName('error: Quantity assertion failed');
 await expect(selected).toHaveAttribute('tabindex','0');
 await expect(heading('Quantity assertion failed')).toBeVisible();
 await expect(evidence).toContainText('Expected total 24; received 12.');
 await expect(action).toHaveAccessibleDescription('Quantity assertion failed');
 await expect(related).toHaveAccessibleDescription('2 outside filters');
 await expect.poll(journal).toEqual({query:'quantity'});

 await search.fill('cached price');
 await expect(selected).toHaveAccessibleName('warning: Cached price was unavailable');
 await expect(heading('Cached price was unavailable')).toBeVisible();
 await expect.poll(journal).toEqual({query:'cached price'});
 await search.fill(noMatch);
 await expect(search).toBeFocused();
 await expect(timeline.getByRole('option')).toHaveCount(0);
 const empty=incident.getByText('No events match these filters.',{exact:true});
 await expect(empty).toHaveCount(1);
 await expect(evidence).toHaveCount(0);
 await expect(evidence.getByText('Select a supplied event to inspect its evidence.',{exact:true})).toHaveCount(0);
 await expect(related).toHaveCount(0);
 await expect(action).toBeDisabled();
 await expect(action).toHaveAccessibleDescription('No events match these filters.');
 const [contentBox,emptyBox,inspectorBox,sourceBox,actionBox]=await Promise.all([
  content.boundingBox(),empty.boundingBox(),inspector.boundingBox(),source.boundingBox(),action.boundingBox(),
 ]);
 const center=(box:{y:number;height:number})=>box.y+box.height/2;
 expect(emptyBox!.width/contentBox!.width,'The no-match message has most of the content width').toBeGreaterThanOrEqual(.6);
 expect(inspectorBox!.width-actionBox!.width,'Only the actual disabled button occupies the inspector track').toBeLessThanOrEqual(2);
 expect(Math.abs(center(sourceBox!)-center(actionBox!)),'Source and disabled action share the empty row').toBeLessThanOrEqual(2);
 expect(Math.abs(center(emptyBox!)-center(actionBox!))).toBeLessThanOrEqual(2);
 expect(contentBox!.height,'No-match controls and explanation fit on one row').toBeLessThanOrEqual(60);
 expect(sourceBox!.x+sourceBox!.width).toBeLessThanOrEqual(actionBox!.x);
 expect(await inspector.evaluate(node=>getComputedStyle(node).borderInlineStartWidth)).toBe('0px');
 expect(await action.evaluate((node,prior)=>node===prior,actionNode)).toBe(true);
 await expect.poll(journal).toEqual({query:noMatch});
 expect(await action.evaluate(node=>(node as HTMLButtonElement).disabled)).toBe(false);
 await source.press('Enter');
 await expect(source).toBeFocused();
 const sourceText=incident.getByText('Supplied illustrative diagnostic records; no terminal or service is connected.',{exact:true});
 await expect(sourceText).toBeVisible();
 expect(await sourceText.evaluate(node=>{
  const bounds=node.closest('.log-content')!.getBoundingClientRect();
  const text=document.createRange();
  text.selectNodeContents(node);
  return Array.from(text.getClientRects()).every(rect=>rect.left>=bounds.left-1&&rect.right<=bounds.right+1);
 })).toBe(true);
 await page.keyboard.press('Tab');
 await expect(action).toBeFocused();
 const unexpected=page.waitForRequest(request=>request.method()==='POST'&&new URL(request.url()).pathname==='/api/commands'&&
  request.postDataJSON().type==='action.submit',{timeout:750}).catch(()=>null);
 await page.keyboard.press('Enter');
 await page.keyboard.press('Space');
 expect(await unexpected).toBeNull();
 await expect(action).toBeFocused();
 expect(await cues()).toEqual([]);
 await source.press('Enter');
 await expect(source).toBeFocused();
 await expect(sourceText).toBeHidden();

 await search.clear();
 await expect(search).toBeFocused();
 const first=timeline.getByRole('option',{name:'info: Checkout request accepted',exact:true});
 await expect(first).toHaveAttribute('aria-selected','true');
 await expect(heading('Checkout request accepted')).toBeVisible();
 await expect(action).toBeEnabled();
 await expect(action).toHaveAccessibleDescription('Checkout request accepted');
 expect((await timeline.boundingBox())!.width).toBe(readyTimeline.width);
 for(const [target,node] of [[search,searchNode],[timeline,timelineNode],[source,sourceNode],[action,actionNode]] as const){
  expect(await target.evaluate((current,prior)=>current===prior,node)).toBe(true);
 }
 await first.press('End');
 const unknown=timeline.getByRole('option',{name:'unknown: Imported diagnostic note',exact:true});
 await expect(unknown).toBeFocused();
 await expect(unknown).toHaveAttribute('aria-selected','true');
 await expect(heading('Imported diagnostic note')).toBeVisible();
 const expectedCues=policy==='full'?[{target:'evidence',duration:160}]:[];
 await expect.poll(cues).toEqual(expectedCues);
 await search.fill(noMatch);
 await expect(timeline.getByRole('option')).toHaveCount(0);
 await expect(heading('Imported diagnostic note')).toBeVisible();
 await expect(evidence.getByText('Selected event is outside the current filters.',{exact:true})).toBeVisible();
 await expect(action).toBeEnabled();
 expect((await timeline.boundingBox())!.width).toBe(readyTimeline.width);
 expect(await action.evaluate((current,prior)=>current===prior,actionNode)).toBe(true);
 await expect.poll(journal).toMatchObject({query:noMatch,selectedId:'unknown'});
 await search.fill('quantity');
 const input=host.snapshot.data.find(row=>row.id==='input-logs')!.value as LogData;
 host.setInput('logs',{...input,events:input.events.filter(event=>event.id!=='unknown')});
 await host.publish();
 await expect(evidence.getByText('The selected event is no longer supplied.',{exact:true})).toBeVisible();
 await expect(timeline.getByRole('option',{name:'error: Quantity assertion failed',exact:true})).toHaveAttribute('aria-selected','false');
 await expect(action).toBeDisabled();
 expect(await cues()).toEqual(expectedCues);
 expect(host.commands.filter(command=>command.type==='action.submit')).toEqual([]);
});

test('desktop compact checkout incident reserves no source slot when no source was supplied',async({page})=>{
 const snapshot=authoredIncidentSnapshot();
 const input=snapshot.data.find(row=>row.id==='input-logs')!;
 const logs=structuredClone(input.value) as LogData;
 delete logs.source;
 input.value=logs;
 const host=await serveTaskFixture(page,snapshot);
 const incident=await openDesktopIncident(page);
 await incident.getByRole('searchbox',{name:'Search logs',exact:true}).fill('no checkout match');
 const empty=incident.getByText('No events match these filters.',{exact:true});
 const action=incident.getByRole('button',{name:'Investigate event',exact:true});
 await expect(empty).toBeVisible();
 await expect(action).toBeDisabled();
 await expect(action).toHaveAccessibleDescription('No events match these filters.');
 await expect(incident.locator('.exploration-source')).toHaveCount(0);
 const [emptyBox,actionBox,contentBox]=await Promise.all([empty.boundingBox(),action.boundingBox(),incident.locator('.log-content').boundingBox()]);
 expect(actionBox!.x-emptyBox!.x-emptyBox!.width).toBeLessThanOrEqual(24);
 expect(emptyBox!.width+actionBox!.width).toBeGreaterThanOrEqual(contentBox!.width-24);
 expect(contentBox!.height).toBeLessThanOrEqual(60);

 const longSource=Array.from({length:100},(_,index)=>`Supplied diagnostic source line ${index+1}.`).join('\n');
 host.setInput('logs',{...logs,source:longSource});
 await host.publish();
 const summary=incident.locator('.exploration-source > summary');
 const sourceText=incident.locator('.exploration-source > p');
 await summary.press('Enter');
 await expect(summary).toBeFocused();
 await expect(sourceText).toHaveText(longSource);
 const dimensions=await sourceText.evaluate(node=>({visible:node.clientHeight,scroll:node.scrollHeight}));
 expect(dimensions.visible,'Long supplied text stays in a bounded source body').toBeLessThanOrEqual(240);
 expect(dimensions.scroll).toBeGreaterThan(dimensions.visible);
 await expect(summary).toBeInViewport({ratio:1});
 await expect(action).toBeInViewport({ratio:1});
 await page.keyboard.press('Tab');
 await expect(sourceText).toBeFocused();
 await page.keyboard.press('PageDown');
 await expect.poll(()=>sourceText.evaluate(node=>node.scrollTop)).toBeGreaterThan(0);
 await page.keyboard.press('Tab');
 await expect(action).toBeFocused();
 await expect(action).toBeInViewport({ratio:1});
 expect(host.commands.filter(command=>command.type==='action.submit')).toEqual([]);
});

test('desktop compact checkout incident pins the matched event when investigation starts',async({page})=>{
 const snapshot=authoredIncidentSnapshot();
 snapshot.settings.preferences={motion:'off'};
 const cues=await trackCompactIncidentCues(page);
 let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 const host=await serveTaskFixture(page,snapshot,async()=>{await held;return {accepted:true};});
 try{
  const incident=await openDesktopIncident(page);
  const search=incident.getByRole('searchbox',{name:'Search logs',exact:true});
  const evidence=incident.getByRole('region',{name:'Selected event evidence',exact:true});
  const failure=evidence.getByRole('heading',{name:'Quantity assertion failed',exact:true});
  const action=incident.locator('.log-incident-action');
  const actionNode=await action.elementHandle();
  const submissions=()=>host.commands.filter(command=>command.type==='action.submit');
  const journal=()=>host.snapshot.userStates[0].values.incidentLog;
  await expect(page.locator('html')).toHaveAttribute('data-motion','off');
  await search.fill('quantity');
  await expect(failure).toBeVisible();
  await expect.poll(journal).toEqual({query:'quantity'});
  await action.press('Enter');
  await expect(action).toHaveAccessibleName('Sending…');
  await expect(action).toBeDisabled();
  await expect(action).toBeFocused();
  await expect.poll(submissions).toHaveLength(1);
  expect(submissions()[0].payload).toMatchObject({
   actionId:'investigateEvent',payload:{eventId:'failure',correlationId:'checkout-17'},
   dataRevisions:{'input-logs':1},submittedState:{incidentLog:{query:'quantity',selectedId:'failure'}},
  });
  await search.fill('Checkout request accepted');
  await expect(incident.getByRole('option',{name:'info: Checkout request accepted',exact:true})).toHaveAttribute('aria-selected','false');
  await expect(failure).toBeVisible();
  await expect(action).toHaveAccessibleName('Sending…');
  await expect(action).toHaveAccessibleDescription('Quantity assertion failed');
  await expect(search).toHaveValue('Checkout request accepted');
  expect(journal()).toMatchObject({selectedId:'failure'});
  await action.press('Enter');
  await search.focus();
  release();
  await expect(action).toHaveAccessibleName('Investigation requested');
  await expect(action).toBeDisabled();
  await expect(action).toHaveAccessibleDescription('Quantity assertion failed');
  await expect(failure).toBeVisible();
  await expect(search).toBeFocused();
  await expect(incident.getByRole('status')).toHaveText('Investigation requested');
  await expect.poll(journal).toMatchObject({selectedId:'failure',query:'Checkout request accepted'});
  expect(await action.evaluate((node,prior)=>node===prior,actionNode)).toBe(true);
  expect(await cues()).toEqual([]);
  expect(submissions()).toHaveLength(1);
 }finally{release();}
});

type IncidentMotion={partial:string[];evidence:number[];receipts:{inAction:boolean;duration:number;frames:Keyframe[]}[]};

for(const reducedMotion of ['no-preference','reduce'] as const)test(`desktop saved checkout incident keeps its evidence and investigation together (${reducedMotion})`,async({page})=>{
 const snapshot=authoredIncidentSnapshot();
 let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 const host=await serveTaskFixture(page,snapshot,async()=>{await held;return {accepted:true};});
 await page.emulateMedia({reducedMotion});
 await page.addInitScript(()=>{
  const samples:IncidentMotion={partial:[],evidence:[],receipts:[]};
  Object.assign(window,{incidentMotion:samples});
  new MutationObserver(records=>{
   for(const {target} of records){
    if(!(target instanceof HTMLElement)||!target.matches('.log-incident-related-region'))continue;
    const phase=target.dataset.motionPhase;
    if((phase!=='opening'&&phase!=='closing')||samples.partial.includes(phase))continue;
    const height=target.getBoundingClientRect().height;
    const contentHeight=target.firstElementChild?.getBoundingClientRect().height??0;
    if(height>1&&height<contentHeight-1)samples.partial.push(phase);
   }
  }).observe(document,{subtree:true,attributes:true,attributeFilter:['data-motion-phase','style']});
  const animate=Element.prototype.animate;
  Element.prototype.animate=function(frames,options){
   const animation=animate.call(this,frames,options);
   const duration=Number(animation.effect?.getTiming().duration);
   if(this.closest('.log-incident-evidence'))samples.evidence.push(duration);
   if(Array.isArray(frames)&&this.closest('.log-action')&&this.textContent?.trim()==='Investigation requested'){
    samples.receipts.push({inAction:Boolean(this.closest('button')),duration,frames});
   }
   return animation;
  };
 });
 try{
  const incident=await openDesktopIncident(page);
  const timeline=incident.getByRole('listbox',{name:'Log events',exact:true});
  const evidence=incident.getByRole('region',{name:'Selected event evidence',exact:true});
  const related=incident.getByRole('region',{name:'Correlated events',exact:true});
  const toggle=incident.getByRole('button',{name:'Correlated events',exact:true});
  const region=incident.locator('.log-incident-related-region');
  const source=incident.getByText('Source',{exact:true});
  const action=incident.locator('.log-action button');
  const status=incident.getByRole('status');
  expect.soft(await incident.getByText('4 events',{exact:true}).count(),'Show one total for the unfiltered list').toBe(1);
  expect.soft(await toggle.count(),'Exact correlations stay in one local disclosure').toBe(1);
  expect.soft(await related.count(),'The duplicate list is collapsed on opening').toBe(0);
  const hasToggle=await toggle.count()>0;
  if(hasToggle){
   await expect(toggle).toHaveAttribute('aria-expanded','false');
   expect(await toggle.getAttribute('aria-controls')).toBe(await region.getAttribute('id'));
   await expect(region).toHaveAttribute('data-motion-phase','closed');
   expect((await region.boundingBox())?.height).toBe(0);
  }

  const first=timeline.getByRole('option',{name:'info: Checkout request accepted',exact:true});
  const unknown=timeline.getByRole('option',{name:'unknown: Imported diagnostic note',exact:true});
  const failure=timeline.getByRole('option',{name:'error: Quantity assertion failed',exact:true});
  await first.press('End');
  await expect(unknown).toBeFocused();
  await expect(evidence.getByText('Unavailable',{exact:true})).toHaveCount(3);
  await expect(evidence.getByText('The source did not include a timestamp or severity.',{exact:true})).toBeVisible();
  await unknown.press('ArrowUp');
  await expect(failure).toBeFocused();
  await expect(failure).toHaveAttribute('aria-selected','true');
  await expect(evidence).toContainText('checkout-17');
  await expect(evidence.getByText('Expected total 24; received 12. The supplied test contains two items at 12 each.',{exact:true})).toBeVisible();
  await expect(evidence.locator('time')).toHaveAttribute('datetime','2026-10-30T16:42:02Z');
  const detailBox=await evidence.locator('pre').boundingBox();
  const factsBox=await evidence.locator('dl').boundingBox();
  expect.soft(detailBox!.y+detailBox!.height,'Read the raw failure before the metadata').toBeLessThanOrEqual(factsBox!.y);
  if(hasToggle){
   expect((await toggle.innerText()).trim()).toMatch(/\b2\b/);
   const sourceScope=incident.locator('.log-incident-related-bar');
   await expect(sourceScope.getByText('Source',{exact:true})).toBeVisible();
   await expect(sourceScope.getByRole('button',{name:'Correlated events',exact:true})).toBeVisible();
   const toggleBox=(await toggle.boundingBox())!,sourceBox=(await source.boundingBox())!;
   expect(Math.abs(toggleBox.y+toggleBox.height/2-sourceBox.y-sourceBox.height/2)).toBeLessThanOrEqual(2);
   expect(toggleBox.x+toggleBox.width).toBeLessThanOrEqual(sourceBox.x);
   await toggle.press('Enter');
   await expect(toggle).toBeFocused();
   await expect(toggle).toHaveAttribute('aria-expanded','true');
   await expect(region).toHaveAttribute('data-motion-phase','open');
  }
  expect(await related.locator('li strong').allTextContents()).toEqual(['Checkout request accepted','Cached price was unavailable']);
  await expect(related.locator('time').first()).toHaveAttribute('datetime','2026-10-30T16:42:00Z');
  const search=incident.getByRole('searchbox',{name:'Search logs',exact:true});
  await search.fill('assertion');
  await expect(timeline.getByRole('option')).toHaveCount(1);
  await expect(related).toContainText('Checkout request accepted');
  await expect(related).not.toContainText('Imported diagnostic note');
  await search.clear();
  if(hasToggle){
   await toggle.press('Enter');
   await expect(region).toHaveAttribute('data-motion-phase','closed');
   await expect(related).toBeHidden();
   await expect(toggle).toBeFocused();
  }
  await source.press('Enter');
  await expect(incident.getByText('Supplied illustrative diagnostic records; no terminal or service is connected.',{exact:true})).toBeVisible();
  await source.press('Enter');

  const ready=await action.boundingBox();
  const original=await action.elementHandle();
  const live=await status.count()?await status.elementHandle():null;
  await action.press('Enter');
  await expect(action).toHaveAccessibleName('Sending…');
  expect.soft(await action.boundingBox(),'The pending phase keeps its native action rectangle').toEqual(ready);
  expect.soft(await action.evaluate(node=>node===document.activeElement),'The pending phase keeps keyboard focus').toBe(true);
  await page.keyboard.press('Enter');
  release();
  await expect(incident.getByText('Investigation requested',{exact:true}).first()).toBeVisible();
  expect.soft(await incident.getByRole('button',{name:'Investigation requested',exact:true}).count(),'Acceptance is shown on the original control').toBe(1);
  expect.soft(await action.evaluate((node,prior)=>node===prior&&node===document.activeElement,original),'Acceptance preserves the mounted focused action').toBe(true);
  expect(await action.boundingBox()).toEqual(ready);
  await expect(action).toBeDisabled();
  expect.soft(Boolean(live),'One clipped status persists from before submission').toBe(true);
  if(live){
   await expect(status).toHaveCount(1);
   await expect(status).toHaveText('Investigation requested');
   expect(await status.evaluate((node,prior)=>node===prior&&node.classList.contains('sr-only'),live)).toBe(true);
  }
  await page.keyboard.press('Enter');
  const refresh=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/snapshot');
  await host.publish();
  await refresh;
  expect(host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}))).toEqual([
   {actionId:'investigateEvent',payload:{eventId:'failure',correlationId:'checkout-17'}},
  ]);
  const samples=await page.evaluate(()=>(window as unknown as {incidentMotion:IncidentMotion}).incidentMotion);
  expect.soft(samples.partial).toEqual(reducedMotion==='reduce'?[]:['opening','closing']);
  expect(samples.evidence).toEqual(reducedMotion==='reduce'?[]:[160,160]);
  expect.soft(samples.receipts).toEqual([{inAction:true,duration:reducedMotion==='reduce'?80:160,frames:[{opacity:.52},{opacity:1}]}]);
 }finally{release();}
});

test('desktop checkout incident ignores old success after revised evidence is restored and retries a rejected request',async({page})=>{
 const snapshot=authoredIncidentSnapshot();
 let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 let attempts=0;
 const host=await serveTaskFixture(page,snapshot,async()=>{
  attempts+=1;
  if(attempts===1)await held;
  if(attempts===2)throw new Error('The investigation host rejected this request.');
  return {accepted:true};
 });
 try{
  const incident=await openDesktopIncident(page);
  const action=incident.locator('.log-action button');
  const evidence=incident.getByRole('region',{name:'Selected event evidence',exact:true});
  await incident.getByRole('option',{name:'error: Quantity assertion failed',exact:true}).click();
  await action.press('Enter');
  await expect(action).toHaveAccessibleName('Sending…');
  await expect.poll(()=>attempts).toBe(1);
  const original=snapshot.data.find(row=>row.id==='input-logs')!.value as LogData;
  host.setInput('logs',{...original,events:original.events.map(event=>event.id==='failure'?{...event,detail:'New supplied assertion details.'}:event)});
  await host.publish();
  await expect(evidence.getByText('New supplied assertion details.',{exact:true})).toBeVisible();
  const response=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/commands'&&res.request().postDataJSON().type==='action.submit');
  release();
  await response;
  await expect(action).toHaveAccessibleName('Investigate event');
  host.setInput('logs',original);
  await host.publish();
  await expect(evidence.getByText(/^Expected total 24; received 12/)).toBeVisible();
  await expect(action).toHaveAccessibleName('Investigate event');
  await expect(action).toBeEnabled();
  await expect(action).toBeFocused();
  await action.press('Enter');
  await expect(incident.getByText('The investigation host rejected this request.',{exact:true})).toBeVisible();
  await expect(action).toBeFocused();
  await expect(action).toBeEnabled();
  await action.press('Enter');
  await expect(action).toHaveAccessibleName('Investigation requested');
  await expect(action).toBeFocused();
  await expect(action).toBeDisabled();
  await expect(incident.getByText('The investigation host rejected this request.',{exact:true})).toHaveCount(0);
  expect(host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload,revision:(payload.dataRevisions as Record<string,number>)['input-logs']}))).toEqual([
   {actionId:'investigateEvent',payload:{eventId:'failure',correlationId:'checkout-17'},revision:1},
   {actionId:'investigateEvent',payload:{eventId:'failure',correlationId:'checkout-17'},revision:3},
   {actionId:'investigateEvent',payload:{eventId:'failure',correlationId:'checkout-17'},revision:3},
  ]);
 }finally{release();}
});

for(const layout of ['five supplied events','native operation','no action'] as const)test(`desktop incident keeps its open evidence with ${layout}`,async({page})=>{
 const snapshot=authoredIncidentSnapshot();
 const artifact=snapshot.artifacts[0];
 if(layout==='five supplied events'){
  const source=snapshot.data.find(row=>row.id==='input-logs')!;
  const logs=source.value as LogData;
  source.value={...logs,events:[...logs.events,{id:'more',level:'info',message:'Unrelated exact-case record',correlationId:'CHECKOUT-17'}]};
 }else if(layout==='native operation'){
  artifact.actions.investigateEvent={kind:'operation',operationId:'synthetic-investigation'};
 }else{
  delete artifact.spec!.elements.incident.props.actionId;
  delete artifact.actions.investigateEvent;
 }
 const host=await serveTaskFixture(page,snapshot);
 const incident=await openDesktopIncident(page);
 const search=incident.getByRole('searchbox',{name:'Search logs',exact:true});
 const evidence=incident.getByRole('region',{name:'Selected event evidence',exact:true});
 const failure=incident.getByRole('option',{name:'error: Quantity assertion failed',exact:true});
 await search.fill('quantity');
 await expect(failure).toHaveAttribute('aria-selected','false');
 await expect(evidence.getByRole('heading',{name:'Checkout request accepted',exact:true})).toBeVisible();
 await search.clear();
 await failure.click();
 await expect(incident.getByRole('button',{name:'Correlated events',exact:true})).toHaveCount(0);
 const related=incident.getByRole('region',{name:'Correlated events',exact:true});
 await expect(related).toBeVisible();
 expect(await related.locator('li strong').allTextContents()).toEqual(['Checkout request accepted','Cached price was unavailable']);
 await expect(evidence).toContainText('Expected total 24; received 12.');
 const send=incident.getByRole('button',{name:'Investigate event',exact:true});
 if(layout==='five supplied events'){
  await send.press('Enter');
  await expect(incident.getByRole('button',{name:'Investigation requested',exact:true})).toBeFocused();
  expect(host.commands.filter(command=>command.type==='action.submit').map(command=>command.payload.payload)).toEqual([{eventId:'failure',correlationId:'checkout-17'}]);
 }else if(layout==='native operation'){
  await expect(send).toBeVisible();
  await expect(incident.locator('.log-incident-action')).toHaveCount(0);
 }else{
  await expect(send).toHaveCount(0);
 }
});

function incidentFixture(events:unknown[]){
 return taskFixture({root:'incident',elements:{incident:{type:'LogExplorer',props:{dataBinding:'logs',stateKey:'view',actionId:'ask',presentation:'incident'}}}},{logs:{...suppliedLogs,events}});
}
test('desktop incident groups correlated events and investigation at their sources',async({page})=>{
 const host=await serveTaskFixture(page,incidentFixture(suppliedLogs.events));
 const incident=await openDesktopIncident(page);
 const log=page.getByRole('listbox',{name:'Log events',exact:true});
 const event=log.getByRole('option',{name:'error: The payment worker exited',exact:true});
 const evidence=page.getByRole('region',{name:'Selected event evidence',exact:true});
 const related=page.getByRole('region',{name:'Correlated events',exact:true});
 const send=page.getByRole('button',{name:'Investigate event',exact:true});
 await event.click();
 await expect(evidence).toContainText('checkout.mjs:42');
 const toggle=incident.getByRole('button',{name:'Correlated events',exact:true});
 await toggle.press('Enter');
 await expect(incident.locator('.log-incident-related-region')).toHaveAttribute('data-motion-phase','open');
 await expect(related).toContainText('Request accepted');
 const [logBox,barBox,relatedBox,evidenceBox,actionBox]=await Promise.all([log.boundingBox(),incident.locator('.log-incident-related-bar').boundingBox(),related.boundingBox(),evidence.boundingBox(),send.boundingBox()]);
 expect(relatedBox!.x).toBe(logBox!.x);
 expect(relatedBox!.width).toBe(logBox!.width);
 expect(barBox!.y-logBox!.y-logBox!.height).toBeLessThanOrEqual(12);
 expect(relatedBox!.y).toBeGreaterThanOrEqual(barBox!.y+barBox!.height);
 expect(actionBox!.x).toBeGreaterThan(evidenceBox!.x);
 expect(actionBox!.y-evidenceBox!.y-evidenceBox!.height).toBeLessThanOrEqual(12);
 await expect(page.getByText('Selected for investigation',{exact:true})).toHaveCount(0);
 await send.click();
 await expect(incident.getByRole('button',{name:'Investigation requested',exact:true})).toBeVisible();
 expect(host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({eventId:'three',correlationId:'request-17'});
});
test('incident filters retain selected evidence and only group exact source correlations',async({page})=>{
 const events=[...suppliedLogs.events,{id:'similar',timestamp:'2026-11-03T15:00:01Z',level:'warning',message:'Unrelated checkout timeout',stream:'checkout',correlationId:'request-170'}];
 const host=await serveTaskFixture(page,incidentFixture(events));
 const incident=await openDesktopIncident(page);
 const evidence=page.getByRole('region',{name:'Selected event evidence',exact:true});
 const neighbors=page.getByRole('region',{name:'Correlated events',exact:true});
 const stream=page.getByRole('combobox',{name:'Log stream',exact:true});
 const first=page.getByRole('option',{name:'info: Request accepted',exact:true});
 await first.focus();await first.press('End');
 await expect(page.getByRole('option',{name:'warning: Unrelated checkout timeout',exact:true})).toBeFocused();
 await page.getByRole('option',{name:'error: The payment worker exited',exact:true}).click();
 await expect(evidence).toContainText('The payment worker exited');
 await expect(evidence).toContainText('checkout.mjs:42');
 await expect(evidence).toContainText('Unavailable');
 const toggle=incident.getByRole('button',{name:'Correlated events',exact:true});
 await toggle.press('Enter');
 await expect(neighbors).toContainText('Request accepted');
 await expect(neighbors).toContainText('Retry budget is nearly exhausted');
 await expect(neighbors).not.toContainText('Unrelated checkout timeout');
 const list=page.getByRole('listbox',{name:'Log events',exact:true});
 const [listBox,evidenceBox]=await Promise.all([list.boundingBox(),evidence.boundingBox()]);
 expect(listBox!.x+listBox!.width).toBeLessThan(evidenceBox!.x);
 await stream.click();await page.getByRole('option',{name:'checkout',exact:true}).click();
 await page.getByRole('searchbox',{name:'Search logs',exact:true}).fill('budget');
 await expect(list.getByRole('option')).toHaveCount(1);
 await expect(evidence).toContainText('The payment worker exited');
 await expect(neighbors).toContainText('Request accepted');
 await expect.poll(()=>host.snapshot.userStates[0].values.view).toMatchObject({selectedId:'three',stream:'checkout',query:'budget'});
 await page.reload();
 await expect(stream).toHaveText('checkout');
 await expect(page.getByRole('searchbox',{name:'Search logs',exact:true})).toHaveValue('budget');
 await expect(evidence).toContainText('The payment worker exited');
 await expect(page.getByRole('button',{name:'Investigate event',exact:true})).toBeEnabled();
 await expect(toggle).toHaveAttribute('aria-expanded','false');
 await toggle.press('Enter');
 await expect(neighbors).toContainText('Request accepted');
 await expect(neighbors).not.toContainText('Unrelated checkout timeout');
 await incident.getByText('Source',{exact:true}).press('Enter');
 await expect(incident.getByText(suppliedLogs.source,{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
test('incident actions keep their original event when selection and source change during submission',async({page})=>{
 let release!:()=>void;
 const pending=new Promise<void>(accept=>{release=accept;});
 const missing={id:'unknown',level:'unknown',message:'Imported text without metadata'};
 const events=[...suppliedLogs.events,missing];
 const host=await serveTaskFixture(page,incidentFixture(events),async command=>{
  if((command.payload.payload as {eventId:string}).eventId==='one'){await pending;throw new Error('Original request failed');}
  return {};
 });
 try{
  const incident=await openDesktopIncident(page);
  const send=page.getByRole('button',{name:'Investigate event',exact:true});
  const evidence=page.getByRole('region',{name:'Selected event evidence',exact:true});
  await page.getByRole('option',{name:'info: Request accepted',exact:true}).click();
  await send.click();
  await expect(page.getByRole('button',{name:'Sending…',exact:true})).toBeDisabled();
  await page.getByRole('option',{name:'unknown: Imported text without metadata',exact:true}).click();
  await expect(evidence).toContainText('Imported text without metadata');
  await expect(evidence.getByText('Unavailable',{exact:true})).toHaveCount(3);
  await incident.getByRole('button',{name:'Correlated events',exact:true}).press('Enter');
  await expect(page.getByRole('region',{name:'Correlated events',exact:true})).not.toContainText('Retry budget');
  release();
  await expect(send).toBeEnabled();
  await expect(page.getByText('Original request failed',{exact:true})).toHaveCount(0);
  await send.click();
  await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').map(command=>command.payload.payload)).toEqual([{eventId:'one',correlationId:'request-17'},{eventId:'unknown'}]);
  await expect(incident.getByRole('button',{name:'Investigation requested',exact:true})).toBeVisible();
  host.setInput('logs',{...suppliedLogs,events:suppliedLogs.events});await host.publish();
  await expect(send).toBeDisabled();
  await expect(evidence).not.toContainText('Imported text without metadata');
  await expect(incident.getByRole('button',{name:'Investigation requested',exact:true})).toHaveCount(0);
 }finally{release();}
});
test('explicitly expanded logs follow locally until manual scrolling and retain keyboard selection',async({page})=>{
 const events=Array.from({length:70},(_,index)=>({id:'event_'+index,level:'info',message:'Observed local event '+index,timestamp:'2026-11-03T15:00:00Z'}));const fixture=await explorationFixture(page,'LogExplorer',{events});fixture.snapshot.artifacts[0].placement='expanded';await page.goto('/');await page.getByRole('button',{name:'Follow latest',exact:true}).click();const list=page.getByRole('listbox',{name:'Log events',exact:true});await expect.poll(()=>list.evaluate(node=>node.scrollTop>100)).toBe(true);await list.hover();await page.mouse.wheel(0,-200);await expect(page.getByRole('button',{name:'Follow latest',exact:true})).toHaveAttribute('aria-pressed','false');const first=page.getByRole('option',{name:'info: Observed local event 0',exact:true});await first.focus();await first.press('ArrowDown');await expect(page.getByRole('option',{name:'info: Observed local event 1',exact:true})).toBeFocused();
});
test('pending actions suppress duplicate submissions while local edits remain usable',async({page})=>{
 let release!:()=>void;const pending=new Promise<void>(accept=>{release=accept;});const {host}=await explorationFixture(page,'SchedulePicker',suppliedSlots,{},async()=>{await pending;return {};});try{await page.goto('/');await page.getByRole('option',{name:'Design review',exact:true}).click();await page.getByRole('button',{name:'Send this time',exact:true}).click();await expect(page.getByRole('button',{name:'Sending…',exact:true})).toBeDisabled();await page.getByRole('option',{name:'Alternate review',exact:true}).click();expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(1);}finally{release();}
});
test('narrow reduced-motion interfaces keep controls in reach and do not overflow the page',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});await explorationFixture(page,'SchedulePicker',suppliedSlots);await page.goto('/');await page.getByRole('option',{name:'Design review',exact:true}).click();await expect(page.getByRole('button',{name:'Send this time',exact:true})).toBeEnabled();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);await expect(page.getByRole('option',{name:'Design review',exact:true})).toHaveAttribute('aria-selected','true');
});
test('image pointer coordinates describe the rendered image and feedback stays attached through resize',async({page})=>{
 const {host}=await explorationFixture(page,'ImageAnnotator');await page.goto('/');await expect(page.getByRole('button',{name:'Add pin',exact:true})).toBeEnabled();const stage=page.locator('.annotation-image'),source=page.getByRole('img',{name:'Supplied screen for review',exact:true}),bounds=await stage.boundingBox(),imageBounds=await source.boundingBox();expect(bounds).not.toBeNull();expect(imageBounds).not.toBeNull();expect(Math.abs(bounds!.width-imageBounds!.width)).toBeLessThan(1);expect(Math.abs(bounds!.height-imageBounds!.height)).toBeLessThan(1);await source.click({position:{x:imageBounds!.width*.25,y:imageBounds!.height*.4}});await page.getByRole('textbox',{name:'Pin feedback',exact:true}).fill('Align this heading with the content.');await expect.poll(()=>{const view=host.snapshot.userStates[0].values.view as AnnotatorView | undefined;return view?.annotations[0]?.text;}).toBe('Align this heading with the content.');const saved=(host.snapshot.userStates[0].values.view as AnnotatorView).annotations[0];expect(saved.x).toBeCloseTo(.25,1);expect(saved.y).toBeCloseTo(.4,1);await page.setViewportSize({width:390,height:844});await expect(page.getByRole('button',{name:'Pin 1',exact:true})).toBeVisible();await expect(page.getByRole('textbox',{name:'Pin feedback',exact:true})).toHaveValue('Align this heading with the content.');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});
test('cross-thread image grants cannot trigger a resource fetch',async({page})=>{
 const {snapshot}=await explorationFixture(page,'ImageAnnotator');snapshot.resources[0].threadId='some-other-thread';let reads=0;await page.route('**/api/resources/image-one/content',route=>{reads++;return route.fulfill({contentType:'image/svg+xml',body:image});});await page.goto('/');await expect(page.getByRole('status').filter({hasText:'not available to this thread'})).toBeVisible();expect(reads).toBe(0);await expect(page.getByRole('img',{name:'Supplied screen for review',exact:true})).toHaveCount(0);
});

test('renewed image identities cannot reuse old pins and retain feedback for the original source',async({page})=>{
 const {snapshot,host}=await explorationFixture(page,'ImageAnnotator');snapshot.resources[0].identity={dev:'one',ino:'first'};const original={...snapshot.resources[0]};
 await page.goto('/');await page.getByRole('button',{name:'Add pin',exact:true}).click();await page.getByRole('textbox',{name:'Pin feedback',exact:true}).fill('Move the original heading.');
 await expect.poll(()=>(host.snapshot.userStates[0].values.view as AnnotatorView | undefined)?.annotations[0]?.text).toBe('Move the original heading.');
 snapshot.resources[0]={...original,path:'C:/fixture/replacement.svg',identity:{dev:'one',ino:'second'}};await host.publish();
 await expect(page.getByRole('button',{name:'Add pin',exact:true})).toBeEnabled();await expect(page.getByRole('button',{name:'Pin 1',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:/Send feedback/,exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'Add pin',exact:true}).click();await page.getByRole('textbox',{name:'Pin feedback',exact:true}).fill('Feedback for the replacement.');
 await expect.poll(()=>(host.snapshot.userStates[0].values.view as AnnotatorView | undefined)?.previous?.annotations[0]?.text).toBe('Move the original heading.');
 snapshot.resources[0]=original;await host.publish();await expect(page.getByRole('textbox',{name:'Pin feedback',exact:true})).toHaveValue('Move the original heading.');
 await page.getByRole('button',{name:/Send feedback/,exact:true}).click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);
 expect((host.commands.find(command=>command.type==='action.submit')!.payload.payload as { resourceId?: string; annotations: { text?: string }[] }).annotations[0].text).toBe('Move the original heading.');
});
test('invalid replacement data reports unavailable instead of inventing slots or crashing',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));const {host}=await explorationFixture(page,'SchedulePicker',suppliedSlots);await page.goto('/');await page.getByRole('option',{name:'Design review',exact:true}).click();host.setInput('data',{...suppliedSlots,timeZone:'Invented/Nowhere'});await host.publish();await expect(page.getByText('Time slots are unavailable from the connected source.',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Send this time',exact:true})).toHaveCount(0);expect(errors).toEqual([]);
});
for (const width of [1440, 360]) test(`artifact image failure supports a keyboard retry at ${width}px`, async ({page}) => {
 await page.setViewportSize({width,height:844});
 await page.emulateMedia({reducedMotion:'reduce'});
 const snapshot=taskFixture({root:'view',elements:{view:{type:'Image',props:{resourceId:'image-one',alt:'Granted preview'}}}} as TaskSpec);
 snapshot.resources.push({id:'image-one',threadId:'task-thread',kind:'attachment',path:'C:/fixture/screen.svg',label:'Granted preview',writable:false,createdAt:'2026-11-03T15:00:00Z'});
 await serveTaskFixture(page,snapshot);
 const failedAttempts=width===1440?3:1;
 let reads=0;
 await page.route('**/api/resources/image-one/content*',route=>++reads<=failedAttempts
  ? route.fulfill({status:401,headers:{'Cache-Control':'max-age=60'}})
  : route.fulfill({contentType:'image/svg+xml',body:image}));
 await page.goto('/');
 const failure=page.getByRole('alert').filter({hasText:'The image is unavailable. Check its grant and retry.'});
 await expect(failure).toBeVisible();
 await expect(failure).toHaveCSS('animation-name','none');
 await expect(page.getByRole('img',{name:'Granted preview'})).toHaveCount(0);
 await test.info().attach(`Unavailable artifact image at ${width}px`,{body:await page.screenshot(),contentType:'image/png'});
 const retry=failure.getByRole('button',{name:'Retry image',exact:true});
 for (let attempt=1;attempt<=failedAttempts;attempt++) {
  await expect.poll(()=>reads).toBe(attempt);
  await retry.focus();
  await retry.press('Enter');
 }
 const preview=page.getByRole('img',{name:'Granted preview',exact:true});
 await expect.poll(()=>preview.evaluate(element=>(element as HTMLImageElement).naturalWidth)).toBe(720);
 await expect(failure).toHaveCount(0);
 expect(reads).toBe(failedAttempts+1);
});

test('a visible granted image offers retry when the resource stalls', async ({page}) => {
 const snapshot=taskFixture({root:'view',elements:{view:{type:'Image',props:{resourceId:'slow-image',alt:'Slow preview'}}}} as TaskSpec);
 snapshot.resources.push({id:'slow-image',threadId:'task-thread',kind:'attachment',path:'C:/fixture/screen.svg',label:'Slow preview',writable:false,createdAt:'2026-11-03T15:00:00Z'});
 await serveTaskFixture(page,snapshot);
 await page.clock.install();
 let release:()=>void=()=>{};
 const stalled=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/resources/slow-image/content',async route=>{
  await stalled;
  await route.fulfill({contentType:'image/svg+xml',body:image});
 });
 try {
  await page.goto('/',{waitUntil:'domcontentloaded'});
  await expect(page.getByRole('img',{name:'Slow preview',exact:true})).toBeAttached();
  await page.clock.runFor(15_500);
  const failure=page.getByRole('alert').filter({hasText:'The image is taking too long to load. Check access and retry.'});
  await expect(failure.getByRole('button',{name:'Retry image',exact:true})).toBeVisible();
 } finally {
  release();
 }
});
test('pin faces claim once, pointer accents and delete restores an honest focus target',async({page})=>{
 await explorationFixture(page,'ImageAnnotator');await page.goto('/');
 const stage=page.locator('.annotation-image');
 await stage.click({position:{x:80,y:80}});
 const one=page.getByRole('button',{name:'Pin 1',exact:true});
 expect(await one.locator('.annotation-pin-face').evaluate(el=>el.getAnimations().length)).toBeGreaterThan(0);
 await stage.click({position:{x:160,y:160}});
 await page.getByRole('button',{name:'Delete selected pin',exact:true}).click();
 await expect(page.getByRole('button',{name:'Pin 2',exact:true})).toHaveCount(0);await expect(one).toBeFocused();
 await one.click();await page.getByRole('button',{name:'Delete selected pin',exact:true}).click();
 await expect(page.getByRole('button',{name:'Add pin',exact:true})).toBeFocused();
});
test('schedule intervals keep measured geometry and pointer choice accents once',async({page})=>{
 await explorationFixture(page,'SchedulePicker',suppliedSlots);await page.goto('/');
 expect(await page.locator('.schedule-interval-ruler').first().evaluate(el=>el.getBoundingClientRect().height)).toBe(16);
 expect((await page.locator('.schedule-interval-band').first().boundingBox())!.height).toBe(16);
 const option=page.getByRole('option',{name:'Design review',exact:true});await option.click();
 expect(await option.evaluate(el=>el.getAnimations().length)).toBeGreaterThan(0);
 await expect(option.locator('.schedule-choice svg')).toBeVisible();
 await option.press('ArrowDown');const alternate=page.getByRole('option',{name:'Alternate review',exact:true});
 await expect(alternate).toHaveAttribute('aria-selected','true');await expect(alternate).toBeFocused();
 expect(await alternate.evaluate(el=>el.getAnimations().filter(animation=>!(animation instanceof CSSTransition)).length)).toBe(0);
 expect(await alternate.locator('.schedule-choice').evaluate(el=>el.getAnimations({subtree:true}).length)).toBe(0);
});
test('correlation control filters the list and filtered-out selections report status',async({page})=>{
 await explorationFixture(page,'LogExplorer',suppliedLogs);await page.goto('/');
 await page.getByRole('option',{name:'info: Request accepted',exact:true}).click();
 await page.getByRole('button',{name:'Filter by correlation request-17',exact:true}).click();
 await expect(page.getByRole('searchbox',{name:'Search logs',exact:true})).toHaveValue('request-17');
 await expect(page.getByRole('listbox',{name:'Log events',exact:true}).getByRole('option')).toHaveCount(3);
 await page.getByRole('option',{name:'warning: Retry budget is nearly exhausted',exact:true}).click();
 await page.getByRole('searchbox',{name:'Search logs',exact:true}).fill('no matching event');
 await expect(page.getByText('Selected event is hidden by the current filters.',{exact:true})).toBeVisible();
});
