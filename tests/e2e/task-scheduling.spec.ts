import {test,expect,type Page} from '@playwright/test';
import {serveTaskFixture,taskFixture} from './task-interface-fixture';
import {openApp} from './app-ready';
import {taskDesignScenes} from '../../scripts/task-design-scenes';
import {MAP_DATA} from '../../scripts/review-fixtures';
import type {ScheduleData} from '../../packages/ui-catalog/exploration';
declare global { interface Window { __taskAnimationCalls: number } }

// Synthetic renderer input; no calendar, terminal, model or external effect.
const windows={title:'Review availability',timeZone:'America/New_York',slots:[
  {id:'short',start:'2026-11-03T10:00:00-05:00',end:'2026-11-03T10:30:00-05:00',label:'Opening review',availability:'available',detail:'Bring the latest document.'},
  {id:'occupied',start:'2026-11-03T10:45:00-05:00',end:'2026-11-03T11:00:00-05:00',label:'Existing meeting',availability:'unavailable'},
  {id:'long',start:'2026-11-03T11:00:00-05:00',end:'2026-11-03T12:00:00-05:00',label:'Implementation review',availability:'available'},
  {id:'alternate',start:'2026-11-04T14:00:00-05:00',end:'2026-11-04T14:45:00-05:00',label:'Alternate review',availability:'tentative',detail:'Confirm the reviewer.'},
]};
const events={title:'Payment investigation',events:[
  {id:'received',timestamp:'2026-11-03T15:00:00Z',level:'info',message:'Request accepted',stream:'checkout',correlationId:'payment-17'},
  {id:'retry',timestamp:'2026-11-03T15:00:01Z',level:'warning',message:'Retry budget nearly exhausted',stream:'checkout',detail:'Attempts: 2 of 3',correlationId:'payment-17'},
  {id:'failed',level:'error',message:'Worker exited',stream:'payments',detail:'checkout.mjs:42',correlationId:'payment-17'},
  {id:'other',timestamp:'2026-11-03T15:00:02Z',level:'info',message:'Health check passed',stream:'health',correlationId:'health-8'},
]};
async function open(page:Page,kind:'SchedulePicker'|'LogExplorer',data:unknown,values:Record<string,unknown>={},action?:Parameters<typeof serveTaskFixture>[2]){
  const snapshot=taskFixture({root:'view',elements:{view:{type:kind,props:{dataBinding:'source',stateKey:'view',actionId:'ask'}}}},{source:data},values);
  snapshot.settings.theme='dark';
  const host=await serveTaskFixture(page,snapshot,action);await page.goto('/');return host;
}

test('availability tracks expose all supplied days and proportionate intervals without a duplicate selection card',async({page})=>{
  await page.setViewportSize({width:1920,height:1080});
  await open(page,'SchedulePicker',windows);
  await expect(page.locator('.schedule-day')).toHaveCount(2);
  const alternate=page.getByRole('option',{name:'Alternate review',exact:true});
  await expect(alternate).toBeVisible();
  const short=page.getByRole('option',{name:'Opening review',exact:true}),long=page.getByRole('option',{name:'Implementation review',exact:true});
  const shortBar=short.locator('.schedule-interval-band'),longBar=long.locator('.schedule-interval-band'),alternateBar=alternate.locator('.schedule-interval-band');
  await expect(shortBar).toBeVisible();
  const shortWidth=(await shortBar.boundingBox())!.width;
  expect((await longBar.boundingBox())!.width/shortWidth).toBeCloseTo(2,1);
  expect((await alternateBar.boundingBox())!.width/shortWidth).toBeCloseTo(1.5,1);
  await short.click();await expect(page.locator('.schedule-selection')).toHaveCount(0);
  await expect(short).toHaveCount(1);
  await expect(page.locator('.schedule-proposal')).not.toContainText('Opening review');
  await expect(short).toContainText('30 min');await expect(long).toContainText('1 hr');
  await expect(page.getByText('America/New_York',{exact:true})).toBeVisible();
});

test('selection, keyboard navigation and exact proposal survive reload and source changes',async({page})=>{
  const host=await open(page,'SchedulePicker',windows);
  const first=page.getByRole('option',{name:'Opening review',exact:true});await first.click();await first.press('ArrowDown');
  const long=page.getByRole('option',{name:'Implementation review',exact:true});await expect(long).toBeFocused();await expect(long).toHaveAttribute('aria-selected','true');
  await long.press('ArrowDown');const alternate=page.getByRole('option',{name:'Alternate review',exact:true});await expect(alternate).toBeFocused();
  await expect.poll(()=>host.snapshot.userStates[0].values.view).toMatchObject({selectedId:'alternate',visibleDate:'2026-11-04'});
  await page.reload();await expect(alternate).toHaveAttribute('aria-selected','true');
  await page.getByRole('button',{name:'Propose this time',exact:true}).click();
  await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);
  expect(host.commands.find(command=>command.type==='action.submit')!.payload.payload).toEqual({slotId:'alternate',start:windows.slots[3].start,end:windows.slots[3].end,timeZone:'America/New_York'});
  host.setInput('source',{...windows,slots:windows.slots.filter(slot=>slot.id!=='alternate')});await host.publish();
  await expect(page.getByRole('button',{name:'Propose this time',exact:true})).toBeDisabled();
  await expect(page.getByText('The selected window is no longer supplied. Choose another.',{exact:true})).toBeVisible();
  await expect(page.getByRole('option',{name:'Existing meeting',exact:true})).toBeDisabled();
});

test('pending proposals keep the clicked action mounted and preserve the submitted interval',async({page})=>{
  let release!:()=>void;const pending=new Promise<void>(done=>{release=done;});
  const host=await open(page,'SchedulePicker',windows,{},async()=>{await pending;return {};});
  try{
    await page.getByRole('option',{name:'Opening review',exact:true}).click();const submit=page.getByRole('button',{name:'Propose this time',exact:true}),original=await submit.elementHandle();await submit.click();
    await expect(page.getByRole('button',{name:'Sending…',exact:true})).toBeDisabled();await page.getByRole('option',{name:'Alternate review',exact:true}).click();
    expect(await page.getByRole('button',{name:'Sending…',exact:true}).evaluate((node,old)=>node===old,original)).toBe(true);
    expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(1);
    expect(host.commands.find(command=>command.type==='action.submit')!.payload.payload).toMatchObject({slotId:'short'});
  }finally{release();}
});

test('narrow neutral tracks remain readable and leave scrolling to chat',async({page})=>{
  await page.setViewportSize({width:390,height:844});await page.emulateMedia({reducedMotion:'reduce'});
  const many={...windows,slots:Array.from({length:22},(_,index)=>({...windows.slots[0],id:`slot-${index}`,label:`Review ${index+1}`,start:new Date(Date.UTC(2026,10,3,15,index*10)).toISOString(),end:new Date(Date.UTC(2026,10,3,15,index*10+5)).toISOString()}))};
  await open(page,'SchedulePicker',many);const choice=page.getByRole('option',{name:'Review 1',exact:true});await choice.click();
  const selected=await choice.evaluate(node=>{const style=getComputedStyle(node);return {color:style.backgroundColor,overflow:getComputedStyle(node.closest('.schedule-slots')!).overflowY};});
  const rgb=selected.color.match(/\d+/g)!.map(Number);expect(Math.max(...rgb.slice(0,3))-Math.min(...rgb.slice(0,3))).toBeLessThanOrEqual(3);
  expect(['scroll','auto']).not.toContain(selected.overflow);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1)).toBe(false);
  const chat=page.locator('.conversation-scroll');await choice.hover();const before=await chat.evaluate(node=>node.scrollTop);await page.mouse.wheel(0,350);await expect.poll(()=>chat.evaluate(node=>node.scrollTop)).toBeGreaterThan(before+30);
});

test('log context expands beside its event with related evidence and no repeated message',async({page})=>{
  const host=await open(page,'LogExplorer',events);
  const failure=page.getByRole('option',{name:'error: Worker exited',exact:true});await failure.click();
  const entry=page.locator('.log-entry').filter({has:failure});await expect(entry.locator('.log-selection')).toBeVisible();
  await expect(entry).toContainText('3 related events');await expect(entry.locator('.log-selection')).toContainText('Unavailable');
  await expect(page.getByText('Worker exited',{exact:true})).toHaveCount(1);
  await entry.getByText('Event details',{exact:true}).click();await expect(entry.locator('pre')).toContainText('checkout.mjs:42');
  await page.getByRole('searchbox',{name:'Search logs',exact:true}).fill('Worker');await expect(page.getByRole('listbox',{name:'Log events',exact:true}).getByRole('option')).toHaveCount(1);
  await expect.poll(()=>host.snapshot.userStates[0].values.view).toMatchObject({selectedId:'failed',query:'Worker'});
  await page.reload();await expect(failure).toHaveAttribute('aria-selected','true');await expect(page.getByRole('searchbox',{name:'Search logs',exact:true})).toHaveValue('Worker');
  await page.getByRole('button',{name:'Investigate event',exact:true}).click();await expect.poll(()=>host.commands.filter(command=>command.type==='action.submit').length).toBe(1);
  expect(host.commands.find(command=>command.type==='action.submit')!.payload.payload).toEqual({eventId:'failed',correlationId:'payment-17'});
});

test('same-source snapshots do not replay interval entrances or replace the selected control',async({page})=>{
  const host=await open(page,'SchedulePicker',windows);const option=page.getByRole('option',{name:'Opening review',exact:true});await option.click();const initial=await option.elementHandle();
  await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.playState==='running').map(a=>a.finished.catch(()=>{}))));await page.evaluate(()=>{window.__taskAnimationCalls=0;const animate=Element.prototype.animate;Element.prototype.animate=function(...args){window.__taskAnimationCalls++;return animate.apply(this,args);};});
  for(let index=0;index<3;index++){host.setInput('source',structuredClone(windows));await host.publish();}
  expect(await option.evaluate((node,old)=>node===old,initial)).toBe(true);
  expect(await page.evaluate(()=>window.__taskAnimationCalls)).toBe(0);
});

test('an overnight interval identifies its ending day and retains its actual elapsed duration',async({page})=>{
  await open(page,'SchedulePicker',{...windows,slots:[{id:'overnight',start:'2026-11-03T23:30:00-05:00',end:'2026-11-04T00:30:00-05:00',label:'Late handoff',availability:'available'}]});
  const slot=page.getByRole('option',{name:'Late handoff',exact:true});await expect(slot).toContainText('Nov 4');await expect(slot).toContainText('1 hr');
  await page.setViewportSize({width:390,height:844});
  expect(await slot.locator('.schedule-slot-time').evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);
});


test('schedule navigation leaves a composing arrow key to the input method', async ({page}) => {
 await open(page,'SchedulePicker',windows);
 const first=page.getByRole('option',{name:'Opening review',exact:true});
 await first.click();
 await first.dispatchEvent('keydown',{key:'ArrowDown',isComposing:true,bubbles:true});
 await expect(first).toBeFocused();
 await expect(first).toHaveAttribute('aria-selected','true');
 await first.press('ArrowDown');
 await expect(first).toHaveAttribute('aria-selected','false');
});

test('a visit proposal follows the map selection and retains only its acknowledged itinerary', async ({page}) => {
 const places = {points:[{id:'studio',label:'Studio',x:30,y:35},{id:'cafe',label:'Café',x:70,y:60}]};
 const snapshot = taskFixture({root:'visit',elements:{
   visit:{type:'Split',props:{ratio:.55},children:['map','schedule']},
   map:{type:'MapView',props:{dataBinding:'places',stateKey:'place'}},
   schedule:{type:'SchedulePicker',props:{dataBinding:'windows',stateKey:'time',actionId:'ask',actionLabel:'Propose visit',visit:{placesBinding:'places',placeStateKey:'place'}}},
 }},{places,windows:{...windows,slots:windows.slots.map(slot=>slot.id==='short'?{...slot,placeIds:['cafe']}:slot)}});
 const host = await serveTaskFixture(page,snapshot);
 await openApp(page);
 await page.getByRole('button',{name:'Select Café'}).click();
 await page.getByRole('option',{name:'Opening review',exact:true}).click();
 const itinerary = page.locator('.schedule-proposal-selection');
 await expect(itinerary).toContainText('Café');
 await expect(itinerary).toContainText('30 min');
 await page.getByRole('button',{name:'Propose visit',exact:true}).click();
 const receipt=page.locator('.schedule-proposal').getByRole('status').filter({hasText:'Visit proposed'});
 await expect(receipt).toHaveText('Visit proposed');
 expect(host.commands.find(command=>command.type==='action.submit')?.payload.payload).toEqual({
   pointId:'cafe',slotId:'short',start:windows.slots[0].start,end:windows.slots[0].end,timeZone:'America/New_York',
 });
 await page.getByRole('button',{name:'Select Studio'}).click();
 await expect(itinerary).toContainText('Studio');
 await expect(receipt).toHaveCount(0);
 await expect(page.getByRole('option',{name:'Opening review',exact:true})).toHaveCount(0);
 await expect(page.getByRole('option',{name:'Implementation review',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Propose visit',exact:true})).toBeDisabled();
 expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(1);
});

type OfferMotion='full'|'reduced'|'off';
type OfferCue={target:'slot'|'action'|'detached';duration:number;frames:Keyframe[]};

async function offeredFixture(page:Page,motion:OfferMotion,action?:Parameters<typeof serveTaskFixture>[2]){
 const scene=taskDesignScenes().find(item=>item.id==='time-offered')!;
 const snapshot=taskFixture(scene.spec,scene.inputs,scene.values);
 snapshot.artifacts[0].title=scene.title;
 snapshot.artifacts[0].actions.propose={kind:'agent'};
 snapshot.messages[0].content=scene.request;
 snapshot.messages[0].role='user';
 snapshot.threads[0].title=scene.threadTitle??scene.title;
 snapshot.threads[0].projectName='Task-specific interface review';
 snapshot.settings.theme='dark';
 if(motion==='off')snapshot.settings.preferences={motion:'off'};
 const host=await serveTaskFixture(page,snapshot,action);
 await page.setViewportSize({width:1920,height:1080});
 await page.emulateMedia({reducedMotion:motion==='reduced'?'reduce':'no-preference'});
 await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
 return {host,scene};
}

for(const motion of ['full','reduced','off'] as const)test(`desktop saved offered window anchors its exact proposal (${motion})`,async({page})=>{
 let release!:()=>void;
 const hold=new Promise<void>(resolve=>{release=resolve;});
 const {host,scene}=await offeredFixture(page,motion,async()=>{await hold;return {accepted:true};});
 await page.addInitScript(()=>{
  const cues:OfferCue[]=[];
  Object.assign(window,{offerCues:cues});
  const animate=Element.prototype.animate;
  Element.prototype.animate=function(frames,options){
   const animation=animate.call(this,frames,options);
   if(!this.closest('.schedule-picker')||!Array.isArray(frames))return animation;
   const target=this.matches('.schedule-interval-band')?'slot':this.textContent?.trim()==='Time proposed'?(this.closest('button')?'action':'detached'):undefined;
   if(target)cues.push({target,duration:Number(animation.effect?.getTiming().duration),frames});
   return animation;
  };
 });
 const cues=()=>page.evaluate(()=>(window as unknown as {offerCues:OfferCue[]}).offerCues);
 try{
  await openApp(page);
  expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
  const schedule=page.locator('.schedule-picker');
  const first=schedule.getByRole('option',{name:'Design review',exact:true});
  const blocked=schedule.getByRole('option',{name:'Team review',exact:true});
  const working=schedule.getByRole('option',{name:'Working session',exact:true});
  const tentative=schedule.getByRole('option',{name:'Afternoon review',exact:true});
  const proposal=schedule.locator('.schedule-proposal');
  const summary=proposal.locator('.schedule-proposal-selection');
  const send=proposal.getByRole('button',{name:'Propose time',exact:true});
  const status=proposal.getByRole('status');
  await expect(send).toBeDisabled();
  expect.soft(await schedule.getAttribute('data-offer-proposal')).toBe('true');
  expect.soft(await summary.getByText('Select a time above',{exact:true}).count(),'The primary interval controls supply the idle guidance').toBe(0);
  await expect(blocked).toBeDisabled();
  await expect(blocked).toHaveAccessibleDescription(/Unavailable/i);
  await expect(tentative).toHaveAccessibleDescription(/Tentative/i);
  await expect(working).toHaveAccessibleDescription(/11:30 AM – 1:00 PM.*1 hr 30 min.*Available/i);
  expect.soft(await blocked.locator('.schedule-slot-label').getByText('Unavailable',{exact:true}).count()).toBe(1);
  expect.soft(await tentative.locator('.schedule-slot-label').getByText('Tentative',{exact:true}).count()).toBe(1);
  expect.soft(await working.getByText('Available',{exact:true}).evaluateAll(nodes=>nodes.filter(node=>!node.closest('.sr-only')&&node.getBoundingClientRect().width>1).length)).toBe(0);
  expect.soft(await working.evaluate(option=>option.getBoundingClientRect().right-option.querySelector('.schedule-interval-ruler')!.getBoundingClientRect().right),'The ruler uses the released availability column').toBeLessThanOrEqual(20);
  const shortWidth=(await first.locator('.schedule-interval-band').boundingBox())!.width;
  expect((await working.locator('.schedule-interval-band').boundingBox())!.width/shortWidth).toBeCloseTo(3,1);
  await first.press('ArrowDown');
  await expect(working).toBeFocused();
  await expect(working).toHaveAttribute('aria-selected','true');
  await expect(working).toHaveAccessibleDescription(/1 hr 30 min.*Available/i);
  await expect.poll(()=>host.snapshot.userStates[0].values.chosenTime).toMatchObject({selectedId:'long',visibleDate:'2026-11-03'});
  const duration=motion==='reduced'?80:160;
  await expect.poll(cues).toEqual(motion==='off'?[]:[{target:'slot',duration,frames:[{opacity:.56},{opacity:1}]}]);
  await page.reload();
  await expect(working).toHaveAttribute('aria-selected','true');
  await page.evaluate(()=>document.fonts.ready);
  expect(await cues()).toEqual([]);
  const exactTime='Tue, Nov 3 · 11:30 AM – 1:00 PM · 1 hr 30 min';
  await expect(summary).toHaveText(exactTime);
  const original=await send.elementHandle(),ready=await send.boundingBox();
  const live=await status.count()?await status.elementHandle():null;
  expect.soft(Boolean(live),'One clipped status is mounted before acknowledgment').toBe(true);
  await send.press('Enter');
  const pending=proposal.getByRole('button',{name:'Sending…',exact:true});
  await expect(pending).toBeDisabled();
  expect.soft(await pending.getAttribute('aria-disabled')).toBe('true');
  expect.soft(await pending.evaluate((node,prior)=>node===prior&&node===document.activeElement,original),'The submitted action keeps its mounted node and focus').toBe(true);
  expect.soft(await pending.boundingBox(),'The proposal has one rectangle through native sending').toEqual(ready);
  await expect(summary).toHaveText(exactTime);
  await page.keyboard.press('Enter');
  release();
  const visibleReceipt=()=>proposal.getByText('Time proposed',{exact:true}).filter({visible:true})
   .evaluateAll(nodes=>nodes.filter(node=>getComputedStyle(node).clip==='auto'&&node.getBoundingClientRect().width>1).length);
  await expect.poll(visibleReceipt).toBe(1);
  const accepted=proposal.getByRole('button',{name:'Time proposed',exact:true});
  expect.soft(await accepted.count(),'The visible acknowledgment belongs to the primary action').toBe(1);
  if(await accepted.count()){
   await expect(accepted).toBeFocused();
   await expect(accepted).toBeDisabled();
   expect(await accepted.boundingBox()).toEqual(ready);
   expect(await accepted.evaluate((node,prior)=>node===prior,original)).toBe(true);
  }
  expect.soft(await summary.innerText()).toBe(exactTime);
  if(live){
   await expect(status).toHaveText('Time proposed');
   expect(await status.evaluate((node,prior)=>node===prior&&node.classList.contains('sr-only'),live)).toBe(true);
  }
  await page.keyboard.press('Enter');
  const same=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/snapshot');
  host.setInput('windows',structuredClone(scene.inputs.windows));
  await host.publish();
  await same;
  expect(await visibleReceipt()).toBe(1);
  expect(host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload}))).toEqual([
   {actionId:'propose',payload:{slotId:'long',start:'2026-11-03T11:30:00-08:00',end:'2026-11-03T13:00:00-08:00',timeZone:'America/Los_Angeles'}},
  ]);
  expect.soft(await cues()).toEqual(motion==='off'?[]:[{target:'action',duration,frames:[{opacity:.45},{opacity:1}]}]);
 }finally{release();}
});

for(const transition of ['source','selection'] as const)test(`desktop offered window rejects an old acknowledgment after ${transition} moves away and returns`,async({page})=>{
 let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 let attempts=0;
 const {host,scene}=await offeredFixture(page,'full',async()=>{
  attempts+=1;
  if(attempts===1)await held;
  if(transition==='source'&&attempts===2)throw new Error('The review proposal could not be submitted.');
  return {accepted:true};
 });
 const source='Supplied review windows from the local planning fixture.';
 const input={...(scene.inputs.windows as ScheduleData),...(transition==='source'?{source}:{})};
 if(transition==='source')host.snapshot.data.find(row=>row.id==='input-windows')!.value=input;
 try{
  await openApp(page);
  const schedule=page.locator('.schedule-picker');
  const proposal=schedule.locator('.schedule-proposal');
  const summary=proposal.locator('.schedule-proposal-selection');
  const pending=proposal.getByRole('button',{name:'Sending…',exact:true});
  const ready=proposal.getByRole('button',{name:'Propose time',exact:true});
  const accepted=proposal.getByRole('button',{name:'Time proposed',exact:true});
  const afternoon=schedule.getByRole('option',{name:'Afternoon review',exact:true});
  const another=schedule.getByRole('option',{name:'Working session',exact:true});
  const exactInitial='Wed, Nov 4 · 2:00 PM – 2:45 PM · 45 min';
  await afternoon.click();
  if(transition==='source'){
   await schedule.getByText('Source',{exact:true}).press('Enter');
   await expect(schedule.getByText(source,{exact:true})).toBeVisible();
   await schedule.getByText('Source',{exact:true}).press('Enter');
  }
  await expect(afternoon).toHaveAttribute('aria-selected','true');
  await expect(schedule.getByText('Confirm with the reviewer.',{exact:true})).toBeVisible();
  await expect(summary).toHaveText(exactInitial);
  const originalAction=await ready.elementHandle();
  await ready.press('Enter');
  await expect(pending).toBeDisabled();
  await expect.poll(()=>attempts).toBe(1);
  if(transition==='source'){
   host.setInput('windows',{...input,slots:input.slots.map(slot=>slot.id==='next'?{...slot,availability:'unavailable'}:slot)});
   await host.publish();
   await expect(afternoon).toBeDisabled();
   await expect(schedule.getByText('This window is no longer available. Choose another.',{exact:true})).toBeVisible();
   await expect(summary).toHaveText(exactInitial);
   host.setInput('windows',{...input,slots:input.slots.filter(slot=>slot.id!=='next')});
   await host.publish();
   await expect(afternoon).toHaveCount(0);
   await expect(schedule.getByText('The selected window is no longer supplied. Choose another.',{exact:true})).toBeVisible();
  }else{
   await another.click();
   await expect(another).toHaveAttribute('aria-selected','true');
   await expect(summary).toHaveText(exactInitial);
   await afternoon.click();
   await expect(afternoon).toHaveAttribute('aria-selected','true');
  }
  await expect(summary).toHaveText(exactInitial);
  expect(await pending.evaluate((node,prior)=>node===prior,originalAction)).toBe(true);
  const response=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/commands'&&res.request().postDataJSON().type==='action.submit');
  release();
  await response;
  await expect(ready).toBeVisible();
  if(transition==='source'){
   await expect(ready).toBeDisabled();
   host.setInput('windows',input);
   await host.publish();
   await expect(afternoon).toHaveAttribute('aria-selected','true');
  }
  await expect(ready).toBeEnabled();
  await expect(accepted).toHaveCount(0);
  await expect(proposal.getByText('Time proposed',{exact:true}).filter({visible:true})).toHaveCount(0);
  if(transition==='source'){
   host.setInput('windows',{...input,slots:input.slots.map(slot=>slot.id==='next'?{...slot,start:'2026-11-04T14:15:00-08:00'}:slot)});
   await host.publish();
   await expect(summary).toHaveText('Wed, Nov 4 · 2:15 PM – 2:45 PM · 30 min');
   await ready.press('Enter');
   await expect(schedule.getByText('The review proposal could not be submitted.',{exact:true})).toBeVisible();
   await expect(ready).toBeEnabled();
   await expect(ready).toBeFocused();
  }
  await ready.press('Enter');
  await expect(accepted).toBeFocused();
  await expect(accepted).toBeDisabled();
  await expect(schedule.getByText('The review proposal could not be submitted.',{exact:true})).toHaveCount(0);
  const slot={slotId:'next',start:'2026-11-04T14:00:00-08:00',end:'2026-11-04T14:45:00-08:00',timeZone:'America/Los_Angeles'};
  const first={actionId:'propose',payload:slot,dataRevisions:{'input-windows':1}};
  const retimed={actionId:'propose',payload:{...slot,start:'2026-11-04T14:15:00-08:00'},dataRevisions:{'input-windows':5}};
  expect(host.commands.filter(command=>command.type==='action.submit').map(({payload})=>({actionId:payload.actionId,payload:payload.payload,dataRevisions:payload.dataRevisions})))
   .toEqual(transition==='source'?[first,retimed,retimed]:[first,first]);
 }finally{release();}
});

for(const fallback of ['native operation','passive'] as const)test(`desktop offered window retains ${fallback} schedule controls`,async({page})=>{
 const {host,scene}=await offeredFixture(page,'full');
 const artifact=host.snapshot.artifacts[0];
 if(fallback==='native operation')artifact.actions.propose={kind:'operation',operationId:'synthetic-review-operation'};
 else delete artifact.spec!.elements.times.props.actionId;
 const source='Supplied review timeline with exact local window dates.';
 host.snapshot.data.find(row=>row.id==='input-windows')!.value={...(scene.inputs.windows as ScheduleData),source};
 await openApp(page);
 const schedule=page.locator('.schedule-picker');
 await expect(schedule.getByRole('listbox',{name:'Time windows',exact:true})).toBeVisible();
 expect(await schedule.getAttribute('data-offer-proposal')).toBeNull();
 await expect(schedule.getByRole('option',{name:'Working session',exact:true}).getByText('Available',{exact:true})).toBeVisible();
 await schedule.getByText('Source',{exact:true}).press('Enter');
 await expect(schedule.getByText(source,{exact:true})).toBeVisible();
 const send=schedule.getByRole('button',{name:'Propose time',exact:true});
 if(fallback==='native operation'){
  await expect(send).toBeDisabled();
  await expect(schedule.getByText('Select a time above',{exact:true})).toBeVisible();
  await schedule.getByRole('option',{name:'Working session',exact:true}).click();
  await expect(send).toBeEnabled();
 }else await expect(send).toHaveCount(0);
 expect(host.commands.filter(command=>command.type==='action.submit')).toEqual([]);
});

function savedVisit(values?: Record<string, unknown>) {
 const scene=taskDesignScenes().find(entry=>entry.id==='time-visits')!;
 const snapshot=taskFixture(scene.spec,scene.inputs,values??scene.values);
 snapshot.artifacts[0].title=scene.title;
 snapshot.artifacts[0].actions.propose={kind:'agent'};
 snapshot.messages[0].role='user';
 snapshot.messages[0].content=scene.request;
 snapshot.threads[0].title=scene.threadTitle!;
 snapshot.settings.theme='dark';
 return {scene,snapshot};
}

type VisitCue={target:string;frames:Keyframe[];duration:number};
for (const motion of ['no-preference','reduce'] as const) {
 test(`desktop saved studio visit keeps the exact map and proposal anchored (${motion})`,async({page})=>{
  await page.setViewportSize({width:1920,height:1080});
  await page.emulateMedia({reducedMotion:motion});
  await page.addInitScript(()=>{
   const original=Element.prototype.animate;
   const cues:VisitCue[]=[];
   Object.assign(window,{visitCues:cues});
   Element.prototype.animate=function(frames,options){
    const animation=original.call(this,frames,options);
    const target=this.matches('.schedule-choice')?'slot':
     this.closest('.schedule-proposal button')&&this.textContent==='Visit proposed'?'receipt':undefined;
    if(target&&Array.isArray(frames))cues.push({target,frames,duration:Number(animation.effect?.getTiming().duration)});
    return animation;
   };
  });
  const {scene,snapshot}=savedVisit();
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  const host=await serveTaskFixture(page,snapshot,async()=>{await held;});
  await page.route('**/api/plugins',route=>route.fulfill({json:{plugins:[]}}));
  const map=page.getByRole('region',{name:'Places and route',exact:true});
  const schedule=page.getByRole('region',{name:'Choose a visit window',exact:true});
  const mapPlan=map.locator('.task-map-plan');
  const fern=map.getByRole('button',{name:'Select Fern & Fig',exact:true});
  const boat=map.getByRole('button',{name:'Select The Boathouse',exact:true});
  const paper=map.getByRole('button',{name:'Paper',exact:true});
  const details=map.locator('summary:not([inert] *)').filter({hasText:/^Place details$/});
  const source=map.locator('summary').filter({hasText:/^Source$/});
  const choose=map.locator('summary').filter({hasText:/^Choose place$/});
  const working=schedule.getByRole('option',{name:'Working session',exact:true});
  const alternate=schedule.getByRole('option',{name:'Afternoon review',exact:true});
  const unavailable=schedule.getByRole('option',{name:'Team review',exact:true});
  const proposal=schedule.locator('.schedule-proposal');
  const summary=proposal.locator('.schedule-proposal-selection');
  const send=proposal.getByRole('button',{name:'Propose visit',exact:true});
  const payload=[{actionId:'propose',payload:{
   slotId:'long',start:'2026-11-03T11:30:00-08:00',end:'2026-11-03T13:00:00-08:00',timeZone:'America/Los_Angeles',pointId:'fern',
  }}];
  const submits=()=>host.commands.filter(command=>command.type==='action.submit')
   .map(({payload:entry})=>({actionId:entry.actionId,payload:entry.payload}));
  const cues=()=>page.evaluate(()=>(window as unknown as {visitCues:VisitCue[]}).visitCues);
  const visibleReceipt=()=>proposal.getByText('Visit proposed',{exact:true}).filter({visible:true})
   .evaluateAll(nodes=>nodes.filter(node=>getComputedStyle(node).clip==='auto'&&node.getBoundingClientRect().width>1).length);
  const duration=motion==='reduce'?80:160;
  const slotCue={target:'slot',frames:[{opacity:.56},{opacity:1}],duration};
  const receiptCue={target:'receipt',frames:[{opacity:.45},{opacity:1}],duration};
  try {
   await openApp(page);
   expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
   await expect(boat).toHaveAttribute('aria-pressed','true');
   await expect(send).toBeDisabled();
   await page.evaluate(()=>document.fonts.ready);
   const canvas=(await mapPlan.boundingBox())!;
   expect(canvas.height).toBe(220);
   const pinBoxes=await map.locator('.task-map-point').evaluateAll(nodes=>nodes.map(node=>{
    const pin=node as HTMLButtonElement;
    const {x,y,width,height}=pin.getBoundingClientRect();
    return {label:pin.getAttribute('aria-label'),left:pin.style.left,top:pin.style.top,
     hit:document.elementFromPoint(x+width/2,y+height/2)?.closest('button')===pin};
   }));
   expect(pinBoxes).toEqual([
    {label:'Select The Boathouse',left:'64%',top:'55%',hit:true},
    {label:'Select Fern & Fig',left:'16%',top:'34%',hit:true},
    {label:'Select Lumen Coffee',left:'86%',top:'26%',hit:true},
   ]);
   await expect(map.getByText('Places along the route',{exact:true})).toBeVisible();
   await expect(map.locator('.task-map-route')).toHaveAttribute('points','160,176.8 640,286 860,135.20000000000002');
   expect.soft(await page.locator('[data-linked-visit]').count()).toBe(1);
   expect.soft(await map.getByLabel('Place carousel',{exact:true}).count()).toBe(0);
   expect.soft(await map.getByRole('button',{name:/^(Previous|Next) place$/}).count()).toBe(0);
   expect.soft(await map.locator('.task-map-dots').count()).toBe(0);
   expect.soft(await summary.getByText('Select a time above',{exact:true}).count()).toBe(0);
   expect.soft(await choose.count()).toBe(1);
   if(await choose.count()){
    const boxes=await Promise.all([choose.boundingBox(),details.boundingBox(),source.boundingBox()]);
    expect(boxes.map(box=>box!.y)).toEqual([boxes[0]!.y,boxes[0]!.y,boxes[0]!.y]);
    await choose.press('Enter');
    await expect(choose).toBeFocused();
    const chooser=choose.locator('..');
    await expect(chooser.getByRole('button',{name:'The Boathouse',exact:true})).toHaveAttribute('aria-pressed','true');
    await expect(chooser.getByRole('button',{name:'Fern & Fig',exact:true})).toBeVisible();
    await expect(chooser.getByText('Illustrative walking connections',{exact:true})).toBeVisible();
    await expect(chooser.locator('ol li')).toHaveText(['Fern & Fig','The Boathouse','Lumen Coffee']);
    await choose.press('Enter');
   }
   await fern.press('Enter');
   await expect(fern).toBeFocused();
   await expect(fern).toHaveAttribute('aria-pressed','true');
   await expect(schedule.getByRole('option',{name:'Design review',exact:true})).toHaveCount(0);
   await expect(unavailable).toBeDisabled();
   await paper.press('Enter');
   await expect(paper).toBeFocused();
   await expect(map).toHaveAttribute('data-map-theme','paper');
   expect(await mapPlan.boundingBox()).toEqual(canvas);
   await expect(fern).toHaveAttribute('aria-pressed','true');
   await details.press('Enter');
   await expect(map.getByText(/^Bakery café/)).toBeVisible();
   await expect(map.getByText('West entrance',{exact:true})).toBeVisible();
   await expect(map.getByText('Bright tables · Outlets · Good espresso',{exact:true})).toBeVisible();
   await source.press('Enter');
   await expect(map.getByText('Bundled illustrative locations and routes; not live places or routing.',{exact:true})).toBeVisible();
   expect(await mapPlan.boundingBox()).toEqual(canvas);
   await source.press('Enter');
   await details.press('Enter');

   await working.press('End');
   await expect(alternate).toBeFocused();
   await expect(alternate).toHaveAttribute('aria-selected','true');
   await alternate.press('Home');
   await expect(working).toBeFocused();
   await expect(working).toHaveAttribute('aria-selected','true');
   await expect(working).toContainText('1 hr 30 min');
   await expect.poll(cues).toEqual([slotCue,slotCue]);
   await expect.poll(()=>host.snapshot.userStates[0].values).toMatchObject({
    selectedPlace:'fern',chosenTime:{selectedId:'long',visibleDate:'2026-11-03'},
   });
   expect(submits()).toEqual([]);
   await page.reload();
   await expect(working).toHaveAttribute('aria-selected','true');
   await expect(fern).toHaveAttribute('aria-pressed','true');
   expect(await cues()).toEqual([]);
   await expect(summary).toContainText('Fern & Fig');
   await expect(summary).toContainText('Tue, Nov 3 · 11:30 AM – 1:00 PM · 1 hr 30 min');
   const itinerary=await summary.innerText();
   const before=await send.boundingBox();
   const action=await send.elementHandle();
   const status=proposal.getByRole('status');
   expect.soft(await status.count()).toBe(1);
   const originalStatus=await status.count()===1?await status.elementHandle():null;
   await send.press('Enter');
   const pending=proposal.getByRole('button',{name:'Sending…',exact:true});
   await expect(pending).toBeDisabled();
   expect.soft(await pending.getAttribute('aria-disabled')).toBe('true');
   expect.soft(await pending.evaluate(node=>node===document.activeElement)).toBe(true);
   expect.soft(await pending.boundingBox()).toEqual(before);
   expect.soft(await summary.innerText()).toBe(itinerary);
   expect(await pending.evaluate((node,original)=>node===original,action)).toBe(true);
   await expect.poll(submits).toEqual(payload);
   await page.keyboard.press('Enter');

   release();
   await expect.poll(visibleReceipt).toBe(1);
   const accepted=proposal.getByRole('button',{name:'Visit proposed',exact:true});
   expect.soft(await accepted.count()).toBe(1);
   if(await accepted.count()){
    await expect(accepted).toBeFocused();
    await expect(accepted).toBeDisabled();
    expect(await accepted.boundingBox()).toEqual(before);
    expect(await accepted.evaluate((node,original)=>node===original,action)).toBe(true);
   }
   expect.soft(await summary.innerText()).toBe(itinerary);
   if(originalStatus){
    await expect(status).toHaveText('Visit proposed');
    expect(await status.evaluate((node,original)=>node===original,originalStatus)).toBe(true);
    expect(await status.evaluate(node=>getComputedStyle(node).clip)).toBe('rect(0px, 0px, 0px, 0px)');
   }
   await expect.configure({soft:true}).poll(cues,{timeout:1200}).toEqual([receiptCue]);
   await page.keyboard.press('Enter');
   expect(submits()).toEqual(payload);
   host.setInput('windows',structuredClone(scene.inputs.windows));
   await host.publish();
   await expect.poll(visibleReceipt).toBe(1);
   expect.soft(await cues()).toEqual([receiptCue]);

   await boat.press('Enter');
   await expect(boat).toBeFocused();
   await expect(working).toHaveCount(0);
   await expect(schedule.getByText('Choose a window for the selected place.',{exact:true})).toBeVisible();
   await expect(send).toBeDisabled();
   expect(await visibleReceipt()).toBe(0);
   expect(submits()).toEqual(payload);
  } finally {release();}
 });
}

test('desktop linked studio visit keeps overlapping places reachable and rejects an ineligible receipt',async({page})=>{
 await page.setViewportSize({width:1920,height:1080});
 const {scene,snapshot}=savedVisit({selectedPlace:'fern',chosenTime:{selectedId:'long',visibleDate:'2026-11-03'}});
 let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 const host=await serveTaskFixture(page,snapshot,async()=>{await held;});
 const map=page.getByRole('region',{name:'Places and route',exact:true});
 const schedule=page.getByRole('region',{name:'Choose a visit window',exact:true});
 const choose=map.locator('summary').filter({hasText:/^Choose place$/});
 const chooser=choose.locator('..');
 const nearby=map.getByRole('button',{name:'Select Nearby studio',exact:true});
 const fern=map.getByRole('button',{name:'Select Fern & Fig',exact:true});
 const working=schedule.getByRole('option',{name:'Working session',exact:true});
 const send=schedule.getByRole('button',{name:'Propose visit',exact:true});
 const submissions=()=>host.commands.filter(command=>command.type==='action.submit');
 try {
  await openApp(page);
  expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
  await expect(fern).toHaveAttribute('aria-pressed','true');
  host.setInput('places',{...MAP_DATA,points:[...MAP_DATA.points,{id:'near-fern',label:'Nearby studio',x:16.8,y:34.2}]});
  await host.publish();
  await expect(nearby).toBeVisible();
  expect(await nearby.evaluate(node=>{
   const {x,y,width,height}=node.getBoundingClientRect();
   return document.elementFromPoint(x+width/2,y+height/2)?.closest('button')?.getAttribute('aria-label');
  })).toBe('Select Fern & Fig');
  await choose.press('Enter');
  await expect(choose).toBeFocused();
  const nearbyChoice=chooser.getByRole('button',{name:'Nearby studio',exact:true});
  await nearbyChoice.click();
  await expect(nearbyChoice).toBeFocused();
  await expect(nearbyChoice).toHaveAttribute('aria-pressed','true');
  await expect(nearby).toHaveAttribute('aria-pressed','true');
  await expect(working).toHaveCount(0);
  await expect(send).toBeDisabled();
  expect(submissions()).toHaveLength(0);

  host.setInput('places',MAP_DATA);await host.publish();
  await expect(nearby).toHaveCount(0);
  await expect(map.getByRole('button',{name:'Select The Boathouse',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(send).toBeDisabled();
  await expect(schedule.getByText('Choose a window for the selected place.',{exact:true})).toBeVisible();
  await fern.press('Enter');
  await expect(working).toHaveAttribute('aria-selected','true');
  await send.press('Enter');
  const pending=schedule.getByRole('button',{name:'Sending…',exact:true});
  await expect(pending).toBeFocused();
  await expect.poll(submissions).toHaveLength(1);
  const times=scene.inputs.windows as {slots:Array<{id:string;availability:string}>};
  host.setInput('windows',{...times,slots:times.slots.map(slot=>slot.id==='long'?{...slot,availability:'unavailable'}:slot)});
  await host.publish();
  await expect(schedule.getByText('This window is no longer available. Choose another.',{exact:true})).toBeVisible();
  await expect(pending).toBeDisabled();
  await expect(pending).toBeFocused();
  await expect(schedule.locator('.schedule-proposal-selection')).toContainText('Tue, Nov 3 · 11:30 AM – 1:00 PM · 1 hr 30 min');
  await Promise.all([
   page.waitForResponse(response=>response.url().endsWith('/api/commands')&&response.request().postDataJSON().type==='action.submit'),
   Promise.resolve().then(release),
  ]);
  await expect(schedule.getByRole('button',{name:'Visit proposed',exact:true})).toHaveCount(0);
  await expect(send).toBeDisabled();

  host.setInput('windows',{...times,slots:times.slots.filter(slot=>slot.id!=='long')});
  await host.publish();
  await expect(schedule.getByText('The selected window is no longer supplied. Choose another.',{exact:true})).toBeVisible();
  await expect(send).toBeDisabled();
  expect(submissions().map(({payload})=>payload.payload)).toEqual([{
   slotId:'long',start:'2026-11-03T11:30:00-08:00',end:'2026-11-03T13:00:00-08:00',timeZone:'America/Los_Angeles',pointId:'fern',
  }]);
 } finally {release();}
});

for(const mismatch of ['state key','place binding'] as const){
 test(`desktop studio visit keeps ordinary controls with a different ${mismatch}`,async({page})=>{
  await page.setViewportSize({width:1920,height:1080});
  const {scene}=savedVisit();
  const mapProps=scene.spec.elements.places.props;
  if(mismatch==='state key')mapProps.stateKey='independentPlace';
  else mapProps.dataBinding='separatePlaces';
  const snapshot=taskFixture(scene.spec,{
   ...scene.inputs,separatePlaces:{points:[{id:'other-studio',label:'Independent studio',x:42,y:55}]},
  },{selectedPlace:'fern',chosenTime:{selectedId:'long',visibleDate:'2026-11-03'}});
  snapshot.artifacts[0].actions.propose={kind:'agent'};
  const host=await serveTaskFixture(page,snapshot);
  await openApp(page);
  expect(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio])).toEqual([1920,1080,1]);
  const map=page.getByRole('region',{name:'Places and route',exact:true});
  await expect(map.getByLabel('Place carousel',{exact:true})).toBeVisible();
  await expect(map.getByRole('button',{name:'Next place',exact:true})).toBeVisible();
  await expect(map.getByText('Choose place',{exact:true})).toHaveCount(0);
  await expect(page.locator('[data-linked-visit]')).toHaveCount(0);
  const pin=mismatch==='state key'?'Select Lumen Coffee':'Select Independent studio';
  await map.getByRole('button',{name:pin,exact:true}).press('Enter');
  if(mismatch==='state key'){
   await expect(page.getByRole('option',{name:'Working session',exact:true})).toHaveAttribute('aria-selected','true');
   await expect(page.locator('.schedule-proposal-selection')).toContainText('Fern & Fig');
  }else{
   await expect(page.getByRole('option',{name:'Working session',exact:true})).toHaveCount(0);
   await expect(page.getByRole('button',{name:'Propose visit',exact:true})).toBeDisabled();
  }
  expect(host.commands.filter(command=>command.type==='action.submit')).toHaveLength(0);
 });
}
