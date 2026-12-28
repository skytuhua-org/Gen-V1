import {test,expect,type Page} from '@playwright/test';

type ScrollFixture={
 controller:ReturnType<typeof import('../../apps/web/src/conversation-scroll')['createConversationScroll']>;
 element:HTMLElement;content:HTMLElement;positions:{top:number;tail:boolean}[];promptNavigationSamples?:number[];promptNavigationLanded?:boolean;
};
declare global{interface Window{conversationFixture:ScrollFixture;}}
async function mount(page:Page){
 await page.route('**/scroll-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html><style>body{margin:20px;background:#000;color:#eee}#chat{height:360px;width:640px;overflow:auto;overflow-anchor:none}#content{height:800px;background:linear-gradient(#191919,#303030)}input{display:block}p{margin:0;padding:12px}</style><div id="chat" tabindex="0"><div id="content"><input aria-label="Inline note"><p>Earlier conversation</p></div></div></html>'}));
 await page.goto('/scroll-fixture');
 await page.evaluate(async()=>{
  const path='/src/conversation-scroll.ts',module=await import(path);
  const element=document.getElementById('chat')!,content=document.getElementById('content')!,positions:{top:number;tail:boolean}[]=[];
  const controller=module.createConversationScroll(element) as ScrollFixture['controller'];
  element.addEventListener('scroll',()=>{const saved=controller.remember();if(saved)positions.push(saved);});
  window.conversationFixture={controller,element,content,positions};controller.update('one',{top:0,tail:true});
 });
 await expect.poll(()=>page.evaluate(()=>window.conversationFixture.element.scrollTop)).toBe(440);
}

test('native tail frames move continuously and never record a false manual-reading position',async({page})=>{
 await mount(page);
 const samples=await page.evaluate(async()=>{
  const f=window.conversationFixture,values:number[]=[f.element.scrollTop];f.content.style.height='1500px';
  const started=performance.now();await new Promise<void>(resolve=>{const sample=()=>{values.push(f.element.scrollTop);if(performance.now()-started<950)requestAnimationFrame(sample);else resolve();};requestAnimationFrame(sample);});return values;
 });
 expect(samples.some(top=>top>440&&top<1140)).toBe(true);
 expect(Math.max(...samples.slice(1).map((top,index)=>Math.abs(top-samples[index])))).toBeLessThan(180);
 expect(samples.at(-1)).toBeCloseTo(1140,0);
 expect(await page.evaluate(()=>window.conversationFixture.positions)).toEqual([]);
});

test('real wheel input interrupts following and later content leaves the reader in place',async({page})=>{
 await mount(page);await page.evaluate(()=>{window.conversationFixture.content.style.height='1700px';});
 await expect.poll(()=>page.evaluate(()=>window.conversationFixture.element.scrollTop)).toBeGreaterThan(500);
 await page.mouse.move(300,200);await page.mouse.wheel(0,-320);
 await expect.poll(()=>page.evaluate(()=>window.conversationFixture.positions.at(-1)?.tail)).toBe(false);
 let previous=-1,reading=0;
 await expect.poll(async()=>{const top=await page.evaluate(()=>window.conversationFixture.element.scrollTop);const stable=top===previous;previous=top;if(stable)reading=top;return stable;},{timeout:3000,intervals:[50,100,150,300]}).toBe(true);
 await page.evaluate(()=>{const f=window.conversationFixture;f.content.style.height='2200px';f.controller.update('one',{top:440,tail:true});});
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 expect(await page.evaluate(()=>window.conversationFixture.element.scrollTop)).toBeCloseTo(reading,0);
});

test('restoration and prepended history keep their anchor without a cross-thread journey',async({page})=>{
 await mount(page);
 const positions=await page.evaluate(()=>{
  const f=window.conversationFixture;f.controller.update('two',{top:130,tail:false});const restored=f.element.scrollTop;
  f.content.style.height='1200px';f.controller.update('two',{top:130,tail:false},{height:800,top:130});const anchored=f.element.scrollTop;
  f.controller.update('one',{top:440,tail:true});const switched=f.element.scrollTop;return {restored,anchored,switched};
 });
 expect(positions).toEqual({restored:130,anchored:530,switched:840});
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 expect(await page.evaluate(()=>window.conversationFixture.element.scrollTop)).toBe(840);
});

test('reduced motion and disposal do not leave delayed scroll work',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});await mount(page);
 await page.evaluate(()=>{window.conversationFixture.content.style.height='1400px';});
 await expect.poll(()=>page.evaluate(()=>window.conversationFixture.element.scrollTop)).toBe(1040);
 await page.emulateMedia({reducedMotion:'no-preference'});
 await page.evaluate(()=>{const f=window.conversationFixture;f.content.style.height='2000px';f.controller.update('one',{top:1040,tail:true});});
 await expect.poll(()=>page.evaluate(()=>window.conversationFixture.element.scrollTop)).toBeGreaterThan(1040);
 const held=await page.evaluate(()=>{const f=window.conversationFixture;f.controller.dispose();return f.element.scrollTop;});
 await page.evaluate(()=>{window.conversationFixture.content.style.height='2400px';});
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 expect(await page.evaluate(()=>window.conversationFixture.element.scrollTop)).toBeCloseTo(held,0);
});

for(const policy of ['off','reduced'] as const)test(`app ${policy} settles following and preserves a detached reader`,async({page})=>{
 await page.emulateMedia({reducedMotion:'no-preference'});await mount(page);
 const position=await page.evaluate(async policy=>{const f=window.conversationFixture;f.content.style.height='1900px';f.controller.update('one',{top:440,tail:true});const before=f.element.scrollTop;document.documentElement.dataset.motion=policy;await Promise.resolve();const after=f.element.scrollTop;f.controller.beginManualScroll();f.controller.scrollTo(120);document.documentElement.dataset.motion='system';await Promise.resolve();document.documentElement.dataset.motion=policy;await Promise.resolve();return {before,after,detached:f.element.scrollTop};},policy);
 expect(position).toEqual({before:440,after:1540,detached:120});
 await page.evaluate(()=>{window.conversationFixture.controller.dispose();document.documentElement.dataset.motion='system';window.conversationFixture.content.style.height='2500px';});
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 expect(await page.evaluate(()=>window.conversationFixture.element.scrollTop)).toBe(120);
});

test('prompt navigation animates once through intermediate frames and lands without tail attachment',async({page})=>{
 await page.emulateMedia({reducedMotion:'no-preference'});
 await mount(page);
 await page.evaluate(()=>{
  const f=window.conversationFixture,samples:number[]=[];f.controller.scrollTo(440);f.promptNavigationSamples=samples;f.promptNavigationLanded=false;
  f.controller.navigateTo(100,()=>{f.promptNavigationLanded=true;});
  const started=performance.now();
  const sample=()=>{samples.push(f.element.scrollTop);if(performance.now()-started<550)requestAnimationFrame(sample);};
  requestAnimationFrame(sample);
 });
 await expect.poll(()=>page.evaluate(()=>window.conversationFixture.promptNavigationLanded),{timeout:10000}).toBe(true);
 const samples=await page.evaluate(()=>window.conversationFixture.promptNavigationSamples??[]);
 expect(samples.some(top=>top<440&&top>100)).toBe(true);
 expect(await page.evaluate(()=>window.conversationFixture.element.scrollTop)).toBe(100);
 expect(await page.evaluate(()=>window.conversationFixture.controller.position().tail)).toBe(false);
});

test('prompt navigation retargets latest intent and wheel input cancels the move',async({page})=>{
 await page.emulateMedia({reducedMotion:'no-preference'});
 await mount(page);
 await page.evaluate(()=>{window.conversationFixture.controller.scrollTo(440);});
 await page.evaluate(()=>{const f=window.conversationFixture;f.controller.navigateTo(100,()=>{});f.controller.navigateTo(300,()=>{});});
 await expect.poll(()=>page.evaluate(()=>window.conversationFixture.element.scrollTop),{timeout:3000}).toBe(300);
 await page.evaluate(()=>{const f=window.conversationFixture;f.controller.scrollTo(440);f.controller.navigateTo(0);});
 await page.mouse.move(300,200);await page.mouse.wheel(0,150);
 await page.evaluate(()=>new Promise<void>(resolve=>setTimeout(resolve,400)));
 expect(await page.evaluate(()=>window.conversationFixture.element.scrollTop)).toBeGreaterThan(0);
});


type ReadingFixture={
 controller:ReturnType<typeof import('../../apps/web/src/conversation-scroll')['createConversationScroll']>;
 element:HTMLElement;content:HTMLElement;positions:{top:number;tail:boolean}[];
 compensation:{owner:string;top:number;reason:string}[];
};
declare global{interface Window{readingFixture:ReadingFixture;}}

async function mountReading(page:Page){
 await page.route('**/reading-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html><style>body{margin:20px;background:#000;color:#eee}#chat{height:360px;width:640px;overflow:auto;overflow-anchor:none}#content{background:#191919}.row{height:60px;box-sizing:border-box;border-bottom:1px solid #222}p{margin:0}</style><div id="chat" tabindex="0"><div id="content"></div></div></html>'}));
 await page.goto('/reading-fixture');
 await page.evaluate(async()=>{
  const path='/src/conversation-scroll.ts',module=await import(path);
  const element=document.getElementById('chat')!,content=document.getElementById('content')!;
  for(let i=0;i<24;i++){const row=document.createElement('div');row.className='row';row.dataset.messageId='m'+i;row.textContent='message '+i;content.appendChild(row);}
  const positions:{top:number;tail:boolean}[]=[],compensation:{owner:string;top:number;reason:string}[]=[];
  const controller=module.createConversationScroll(element,{
   readingRoot:(owner: string)=>owner==='one'?content:null,
   onPositionChange:(owner: string,position:{top:number;tail:false},reason:'reading-compensation')=>{compensation.push({owner,top:position.top,reason});},
  }) as ReadingFixture['controller'];
  element.addEventListener('scroll',()=>{const saved=controller.remember();if(saved)positions.push(saved);});
  window.readingFixture={controller,element,content,positions,compensation};
  controller.update('one',{top:400,tail:false});
 });
 await expect.poll(()=>page.evaluate(()=>window.readingFixture.element.scrollTop)).toBe(400);
}

const settleFrames=(page:Page)=>page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))));

test('growth above the reading row is compensated within one pixel without user-scroll events',async({page})=>{
 await mountReading(page);
 await page.evaluate(()=>{
  const first=window.readingFixture.content.querySelector<HTMLElement>('[data-message-id="m0"]')!;
  first.style.height='180px'; // +120 growth above the viewport
 });
 await expect.poll(()=>page.evaluate(()=>window.readingFixture.element.scrollTop),{timeout:3000}).toBe(520);
 await settleFrames(page);
 const state=await page.evaluate(()=>{
  const f=window.readingFixture,row=f.content.querySelector<HTMLElement>('[data-message-id="m6"]')!;
  return {top:f.element.scrollTop,rowViewportTop:row.getBoundingClientRect().top-f.element.getBoundingClientRect().top,compensation:f.compensation,positions:f.positions};
 });
 expect(state.top).toBe(520);
 // The reading row keeps its exact pre-growth viewport offset (-40 relative).
 expect(Math.abs(state.rowViewportTop-(-40))).toBeLessThanOrEqual(1);
 expect(state.compensation).toEqual([{owner:'one',top:520,reason:'reading-compensation'}]);
 // Compensation writes are controller-owned: no false manual-reading positions.
 expect(state.positions).toEqual([]);
});

test('streaming appends below the reader never move the position',async({page})=>{
 await mountReading(page);
 await page.evaluate(()=>{
  const f=window.readingFixture;
  for(const id of ['x1','x2','x3']){const row=document.createElement('div');row.className='row';row.dataset.messageId=id;row.textContent='streamed';f.content.appendChild(row);}
 });
 await settleFrames(page);
 expect(await page.evaluate(()=>window.readingFixture.element.scrollTop)).toBe(400);
 expect(await page.evaluate(()=>window.readingFixture.compensation)).toEqual([]);
});

test('row-level equal-total-height movement is compensated through attribute observation',async({page})=>{
 await mountReading(page);
 await page.evaluate(()=>{
  const f=window.readingFixture;
  // +50 above the viewport balanced by -50 inside it: total height is unchanged,
  // so no content resize fires, but rows 1-9 all move +50 in content space.
  f.content.querySelector<HTMLElement>('[data-message-id="m0"]')!.style.height='110px';
  f.content.querySelector<HTMLElement>('[data-message-id="m9"]')!.style.height='10px';
 });
 await expect.poll(()=>page.evaluate(()=>window.readingFixture.element.scrollTop),{timeout:3000}).toBe(450);
 await settleFrames(page);
 const state=await page.evaluate(()=>{
  const f=window.readingFixture,row=f.content.querySelector<HTMLElement>('[data-message-id="m6"]')!;
  return {viewportTop:row.getBoundingClientRect().top-f.element.getBoundingClientRect().top,positions:f.positions};
 });
 expect(Math.abs(state.viewportTop-(-40))).toBeLessThanOrEqual(1);
 expect(state.positions).toEqual([]);
});

test('width reflow keeps the reading row within one pixel',async({page})=>{
 await mountReading(page);
 const before=await page.evaluate(()=>{
  const f=window.readingFixture,row=f.content.querySelector<HTMLElement>('[data-message-id="m6"]')!;
  return row.getBoundingClientRect().top-f.element.getBoundingClientRect().top;
 });
 await page.evaluate(()=>{
  const f=window.readingFixture;
  f.element.style.width='320px'; // reflow: rows rewrap within a narrower measure
  for(const row of f.content.querySelectorAll<HTMLElement>('.row')){
   row.style.height='auto';
   row.textContent=('reflowed content that wraps across several lines in a narrow transcript measure '+row.dataset.messageId+' ').repeat(4);
  }
 });
 await settleFrames(page);
 await settleFrames(page);
 const after=await page.evaluate(()=>{
  const f=window.readingFixture,row=f.content.querySelector<HTMLElement>('[data-message-id="m6"]')!;
  return {viewportTop:row.getBoundingClientRect().top-f.element.getBoundingClientRect().top,compensated:f.compensation.length};
 });
 expect(Math.abs(after.viewportTop-before)).toBeLessThanOrEqual(1);
});

test('inert reading root suspends compensation without any controller write',async({page})=>{
 await mountReading(page);
 await page.evaluate(()=>{
  const f=window.readingFixture;
  // inert preserves layout geometry, so only the controller's visibility gate
  // can explain a missing compensation - unlike hidden, which collapses the
  // document natively.
  (f.content as HTMLElement).inert=true;
  const first=f.content.querySelector<HTMLElement>('[data-message-id="m0"]')!;
  first.style.height='180px';
 });
 await settleFrames(page);
 expect(await page.evaluate(()=>window.readingFixture.element.scrollTop)).toBe(400);
 expect(await page.evaluate(()=>window.readingFixture.compensation)).toEqual([]);
});

test('endNavigation records the detached landing and stale tokens are rejected live',async({page})=>{
 await page.emulateMedia({reducedMotion:'no-preference'});
 await mountReading(page);
 const result=await page.evaluate(async()=>{
  const f=window.readingFixture;
  const token=f.controller.beginNavigation();
  f.controller.navigateTo(700);
  await new Promise<void>(resolve=>{const check=()=>{if(f.element.scrollTop===700)resolve();else requestAnimationFrame(check);};check();});
  const ended=f.controller.endNavigation(token);
  const stale=f.controller.endNavigation(token+1);
  return {ended,stale,anchor:f.controller.readingAnchor()?.owner??null};
 });
 expect(result.ended).toEqual({top:700,tail:false});
 expect(result.stale).toBeNull();
 expect(result.anchor).toBe('one');
});
test('a long prompt opened at the tail stays in place, and closing it follows the chat again',async({page})=>{
 await mount(page);
 const result=await page.evaluate(async()=>{
  const f=window.conversationFixture,wait=()=>new Promise(resolve=>setTimeout(resolve,900)),height=(value:string)=>{f.content.style.height=value;};
  await wait();const toggle=document.createElement('button');toggle.className='up-disclosure-toggle';toggle.setAttribute('aria-expanded','false');f.content.append(toggle);
  const before=f.element.scrollTop,closed=f.content.style.height||getComputedStyle(f.content).height;
  toggle.click();height('3000px');toggle.setAttribute('aria-expanded','true');await wait();const opened=f.element.scrollTop;
  toggle.click();height(closed);toggle.setAttribute('aria-expanded','false');await wait();const again=f.element.scrollTop;
  height('3200px');await wait();return{before,opened,again,gap:f.element.scrollHeight-f.element.clientHeight-f.element.scrollTop};
 });
 expect(result.opened).toBe(result.before);expect(result.again).toBe(result.before);expect(result.gap).toBeLessThan(2);
});
