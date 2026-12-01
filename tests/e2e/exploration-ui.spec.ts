import {test,expect,type Page} from '@playwright/test';
import {taskFixture,serveTaskFixture,type TaskSpec} from './task-interface-fixture';
import {createHash} from 'node:crypto';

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
 await page.reload();await expect(page.getByRole('textbox',{name:'Pin feedback',exact:true})).toHaveValue('Make the selected action clearer.');await page.getByRole('button',{name:'Send feedback',exact:true}).click();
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
 const sourceIdentity=createHash('sha256').update(JSON.stringify(['image-one','C:/fixture/screen.svg',null,null])).digest('hex');
 const {host,snapshot}=await explorationFixture(page,'ImageAnnotator',{}, {view:{resourceId:'image-one',sourceIdentity,selectedId:'old',annotations:[{id:'old',x:.3,y:.3,text:'Old source feedback'}]}});await page.goto('/');await expect(page.getByRole('textbox',{name:'Pin feedback',exact:true})).toHaveValue('Old source feedback');
 snapshot.resources=[];await host.publish();await expect(page.getByRole('img',{name:'Supplied screen for review',exact:true})).toHaveCount(0);await expect(page.getByRole('status').filter({hasText:'not available to this thread'})).toBeVisible();
 snapshot.resources=[{id:'image-two',threadId:'task-thread',kind:'attachment',path:'C:/fixture/other.svg',label:'Other screen',writable:false,createdAt:'2026-11-03T15:00:00Z'}];snapshot.artifacts[0].spec!.elements.view.props.resourceId='image-two';snapshot.artifacts[0].revision++;await page.route('**/api/resources/image-two/content',route=>route.fulfill({contentType:'image/svg+xml',body:image}));await host.publish();await expect(page.getByRole('button',{name:'Add pin',exact:true})).toBeEnabled();await expect(page.getByRole('button',{name:'Pin 1',exact:true})).toHaveCount(0);
});
test('schedule selection uses supplied timezone and retains exact windows across reload without booking',async({page})=>{
 const {host}=await explorationFixture(page,'SchedulePicker',suppliedSlots);await page.goto('/');await expect(page.getByRole('button',{name:'Propose this time',exact:true})).toBeDisabled();await expect(page.getByRole('option',{name:'Already occupied',exact:true})).toBeDisabled();
 await page.getByRole('option',{name:'Design review',exact:true}).click();await expect(page.getByRole('option',{name:'Design review',exact:true})).toContainText('10:00');await page.reload();await expect(page.getByRole('option',{name:'Design review',exact:true})).toHaveAttribute('aria-selected','true');await page.getByRole('button',{name:'Propose this time',exact:true}).click();
 await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);expect(host.commands.find(command=>command.type==='action.submit')!.payload.payload).toEqual({slotId:'a',start:'2026-11-03T10:00:00-05:00',end:'2026-11-03T10:30:00-05:00',timeZone:'America/New_York'});
});
test('a selected schedule slot becoming unavailable or disappearing cannot be submitted',async({page})=>{
 const {host}=await explorationFixture(page,'SchedulePicker',suppliedSlots);await page.goto('/');await page.getByRole('option',{name:'Design review',exact:true}).click();host.setInput('data',{...suppliedSlots,slots:suppliedSlots.slots.map(slot=>({...slot,availability:'unavailable'}))});await host.publish();await expect(page.getByRole('button',{name:'Propose this time',exact:true})).toBeDisabled();await expect(page.locator('.schedule-change-notice')).toContainText('no longer available');
 host.setInput('data',{...suppliedSlots,slots:[]});await host.publish();await expect(page.getByRole('button',{name:'Propose this time',exact:true})).toBeDisabled();expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
});
test('log filters, exact event details and selection survive source appends and reload',async({page})=>{
 const {host}=await explorationFixture(page,'LogExplorer',suppliedLogs);await page.goto('/');await page.getByRole('option',{name:'error: The payment worker exited',exact:true}).click();await expect(page.locator('.log-selection')).toContainText('Unavailable');await page.getByText('Event details',{exact:true}).click();await expect(page.locator('.log-selection pre')).toContainText('checkout.mjs:42');
 await page.getByRole('searchbox',{name:'Search logs',exact:true}).fill('payment');await expect(page.getByRole('listbox',{name:'Log events',exact:true}).getByRole('option')).toHaveCount(1);await page.reload();await expect(page.getByRole('searchbox',{name:'Search logs',exact:true})).toHaveValue('payment');await expect(page.getByRole('option',{name:'error: The payment worker exited',exact:true})).toHaveAttribute('aria-selected','true');
 host.setInput('data',{...suppliedLogs,events:[...suppliedLogs.events,{id:'four',level:'info',message:'Payment retry queued',stream:'payments'}]});await host.publish();await expect(page.getByRole('listbox',{name:'Log events',exact:true}).getByRole('option')).toHaveCount(2);await expect(page.getByRole('option',{name:'error: The payment worker exited',exact:true})).toHaveAttribute('aria-selected','true');await page.getByRole('button',{name:'Investigate event',exact:true}).click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);expect(host.commands.find(command=>command.type==='action.submit')!.payload.payload).toEqual({eventId:'three',correlationId:'request-17'});
});
function incidentFixture(events:unknown[]){
 return taskFixture({root:'incident',elements:{incident:{type:'LogExplorer',props:{dataBinding:'logs',stateKey:'view',actionId:'ask',presentation:'incident'}}}},{logs:{...suppliedLogs,events}});
}
test('desktop incident groups correlated events and investigation at their sources',async({page})=>{
 const host=await serveTaskFixture(page,incidentFixture(suppliedLogs.events));
 await page.goto('/');
 const log=page.getByRole('listbox',{name:'Log events',exact:true});
 const event=log.getByRole('option',{name:'error: The payment worker exited',exact:true});
 const evidence=page.getByRole('region',{name:'Selected event evidence',exact:true});
 const related=page.getByRole('region',{name:'Correlated events',exact:true});
 const send=page.getByRole('button',{name:'Investigate event',exact:true});
 await event.click();
 await expect(evidence).toContainText('checkout.mjs:42');
 await expect(related).toContainText('Request accepted');
 const [logBox,relatedBox,evidenceBox,actionBox]=await Promise.all([log.boundingBox(),related.boundingBox(),evidence.boundingBox(),send.boundingBox()]);
 expect(relatedBox!.x).toBe(logBox!.x);
 expect(relatedBox!.width).toBe(logBox!.width);
 expect(relatedBox!.y-logBox!.y-logBox!.height).toBeLessThanOrEqual(12);
 expect(actionBox!.x).toBeGreaterThan(evidenceBox!.x);
 expect(actionBox!.y-evidenceBox!.y-evidenceBox!.height).toBeLessThanOrEqual(12);
 await expect(page.getByText('Selected for investigation',{exact:true})).toBeHidden();
 await send.click();
 await expect(page.getByText('Investigation requested',{exact:true})).toBeVisible();
 expect(host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({eventId:'three',correlationId:'request-17'});
});
test('incident filters retain selected evidence and only group exact source correlations',async({page})=>{
 const events=[...suppliedLogs.events,{id:'similar',timestamp:'2026-11-03T15:00:01Z',level:'warning',message:'Unrelated checkout timeout',stream:'checkout',correlationId:'request-170'}];
 const host=await serveTaskFixture(page,incidentFixture(events));
 await page.goto('/');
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
 await page.setViewportSize({width:390,height:844});
 await page.emulateMedia({reducedMotion:'reduce'});
 await expect(evidence).toBeVisible();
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
  await page.goto('/');
  const send=page.getByRole('button',{name:'Investigate event',exact:true});
  const evidence=page.getByRole('region',{name:'Selected event evidence',exact:true});
  await page.getByRole('option',{name:'info: Request accepted',exact:true}).click();
  await send.click();
  await expect(page.getByRole('button',{name:'Sending…',exact:true})).toBeDisabled();
  await page.getByRole('option',{name:'unknown: Imported text without metadata',exact:true}).click();
  await expect(evidence).toContainText('Imported text without metadata');
  await expect(evidence.getByText('Unavailable',{exact:true})).toHaveCount(3);
  await expect(page.getByRole('region',{name:'Correlated events',exact:true})).not.toContainText('Retry budget');
  release();
  await expect(send).toBeEnabled();
  await expect(page.getByText('Original request failed',{exact:true})).toHaveCount(0);
  await send.click();
  await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').map(command=>command.payload.payload)).toEqual([{eventId:'one',correlationId:'request-17'},{eventId:'unknown'}]);
  await expect(page.getByText('Investigation requested',{exact:true})).toBeVisible();
  host.setInput('logs',{...suppliedLogs,events:suppliedLogs.events});await host.publish();
  await expect(send).toBeDisabled();
  await expect(evidence).not.toContainText('Imported text without metadata');
  await expect(page.getByText('Investigation requested',{exact:true})).toHaveCount(0);
 }finally{release();}
});
test('explicitly expanded logs follow locally until manual scrolling and retain keyboard selection',async({page})=>{
 const events=Array.from({length:70},(_,index)=>({id:'event_'+index,level:'info',message:'Observed local event '+index,timestamp:'2026-11-03T15:00:00Z'}));const fixture=await explorationFixture(page,'LogExplorer',{events});fixture.snapshot.artifacts[0].placement='expanded';await page.goto('/');await page.getByRole('button',{name:'Follow latest',exact:true}).click();const list=page.getByRole('listbox',{name:'Log events',exact:true});await expect.poll(()=>list.evaluate(node=>node.scrollTop>100)).toBe(true);await list.hover();await page.mouse.wheel(0,-200);await expect(page.getByRole('button',{name:'Follow latest',exact:true})).toHaveAttribute('aria-pressed','false');const first=page.getByRole('option',{name:'info: Observed local event 0',exact:true});await first.focus();await first.press('ArrowDown');await expect(page.getByRole('option',{name:'info: Observed local event 1',exact:true})).toBeFocused();
});
test('pending actions suppress duplicate submissions while local edits remain usable',async({page})=>{
 let release!:()=>void;const pending=new Promise<void>(accept=>{release=accept;});const {host}=await explorationFixture(page,'SchedulePicker',suppliedSlots,{},async()=>{await pending;return {};});try{await page.goto('/');await page.getByRole('option',{name:'Design review',exact:true}).click();await page.getByRole('button',{name:'Propose this time',exact:true}).click();await expect(page.getByRole('button',{name:'Sending…',exact:true})).toBeDisabled();await page.getByRole('option',{name:'Alternate review',exact:true}).click();expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(1);}finally{release();}
});
test('narrow reduced-motion interfaces keep controls in reach and do not overflow the page',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});await explorationFixture(page,'SchedulePicker',suppliedSlots);await page.goto('/');await page.getByRole('option',{name:'Design review',exact:true}).click();await expect(page.getByRole('button',{name:'Propose this time',exact:true})).toBeEnabled();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);await expect(page.getByRole('option',{name:'Design review',exact:true})).toHaveAttribute('aria-selected','true');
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
 await expect(page.getByRole('button',{name:'Add pin',exact:true})).toBeEnabled();await expect(page.getByRole('button',{name:'Pin 1',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Send feedback',exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'Add pin',exact:true}).click();await page.getByRole('textbox',{name:'Pin feedback',exact:true}).fill('Feedback for the replacement.');
 await expect.poll(()=>(host.snapshot.userStates[0].values.view as AnnotatorView | undefined)?.previous?.annotations[0]?.text).toBe('Move the original heading.');
 snapshot.resources[0]=original;await host.publish();await expect(page.getByRole('textbox',{name:'Pin feedback',exact:true})).toHaveValue('Move the original heading.');
 await page.getByRole('button',{name:'Send feedback',exact:true}).click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);
 expect((host.commands.find(command=>command.type==='action.submit')!.payload.payload as { resourceId?: string; annotations: { text?: string }[] }).annotations[0].text).toBe('Move the original heading.');
});
test('invalid replacement data reports unavailable instead of inventing slots or crashing',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));const {host}=await explorationFixture(page,'SchedulePicker',suppliedSlots);await page.goto('/');await page.getByRole('option',{name:'Design review',exact:true}).click();host.setInput('data',{...suppliedSlots,timeZone:'Invented/Nowhere'});await host.publish();await expect(page.getByText('Time slots are unavailable from the connected source.',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Propose this time',exact:true})).toHaveCount(0);expect(errors).toEqual([]);
});
