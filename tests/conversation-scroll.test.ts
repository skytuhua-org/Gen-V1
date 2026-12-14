import {afterEach,describe,expect,it,vi} from 'vitest';
import {createConversationScroll,createHistoryAnchor,observeConversationExtent,type ReadingScrollOptions} from '../apps/web/src/conversation-scroll';

function fixture(scrollOptions?:ReadingScrollOptions){
 let now=0,nextFrame=0;
 const frames=new Map<number,FrameRequestCallback>();
 const root={dataset:{} as Record<string,string>};
 const page=Object.assign(new EventTarget(),{visibilityState:'visible',documentElement:root});
 const mutations=new Set<()=>void>();
 vi.stubGlobal('MutationObserver',class{constructor(private callback:()=>void){}observe(){mutations.add(this.callback);}disconnect(){mutations.delete(this.callback);}});
 const preference=Object.assign(new EventTarget(),{matches:false});
 const content={} as Element;
 const selection={isCollapsed:true,anchorNode:null as Element|null,focusNode:null as Element|null};
 const element=Object.assign(new EventTarget(),{scrollTop:0,scrollHeight:1000,clientHeight:400,clientWidth:600,children:[content],hidden:false,isConnected:true,parentElement:null,hasAttribute:()=>false,getAttribute:()=>null,getBoundingClientRect:()=>({top:0,bottom:400,left:0,right:600,width:600,height:400}),getClientRects:()=>[{}],ownerDocument:{getSelection:()=>selection},contains:(node:Node)=>node===content});
 let resized:ResizeObserverCallback=()=>{};
 vi.stubGlobal('document',page);
 vi.stubGlobal('performance',{now:()=>now});
 vi.stubGlobal('matchMedia',()=>preference);
 vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{frames.set(++nextFrame,callback);return nextFrame;});
 vi.stubGlobal('cancelAnimationFrame',(id:number)=>frames.delete(id));
 vi.stubGlobal('ResizeObserver',class{constructor(callback:ResizeObserverCallback){resized=callback;}observe(){}unobserve(){}disconnect(){}});
 const scroll=createConversationScroll(element as unknown as HTMLElement,scrollOptions);
 const tick=(count=1)=>{for(let i=0;i<count;i++){now+=16;const callbacks=[...frames.values()];frames.clear();callbacks.forEach(callback=>callback(now));}};
 const intent=(type:string,properties:Record<string,unknown>={})=>element.dispatchEvent(Object.assign(new Event(type),properties));
 return {element,scroll,tick,frames,page,preference,intent,mutations,selection,content,motion:(value:string)=>{root.dataset.motion=value;for(const notify of mutations)notify();},resize:()=>resized([],{} as ResizeObserver)};
}
afterEach(()=>vi.unstubAllGlobals());

it('selecting transcript text interrupts tail motion, while an empty or unrelated selection does not',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});f.element.scrollHeight=1600;f.resize();f.tick(2);
 f.page.dispatchEvent(new Event('selectionchange'));expect(f.frames.size).toBeGreaterThan(0);
 f.selection.isCollapsed=false;f.selection.anchorNode={} as Element;f.selection.focusNode={} as Element;f.page.dispatchEvent(new Event('selectionchange'));expect(f.frames.size).toBeGreaterThan(0);
 f.selection.anchorNode=f.content;f.page.dispatchEvent(new Event('selectionchange'));const top=f.element.scrollTop;expect(f.frames.size).toBe(0);
 f.element.scrollHeight=2200;f.resize();f.scroll.update('one',{top:600,tail:true});f.tick(60);expect(f.element.scrollTop).toBe(top);
 f.selection.isCollapsed=true;f.page.dispatchEvent(new Event('selectionchange'));f.resize();f.tick(60);expect(f.element.scrollTop).toBe(top);
 f.scroll.dispose();
});

it('lets the left scroll control hold history through streaming and resume following only after release',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});
 f.scroll.beginManualScroll();expect(f.scroll.scrollTo(120)).toEqual({top:120,tail:false});
 expect(f.scroll.remember()).toEqual({top:120,tail:false});
 f.element.scrollHeight=1600;f.scroll.update('one',{top:120,tail:false});f.resize();f.tick(10);
 expect(f.element.scrollTop).toBe(120);expect(f.frames.size).toBe(0);
 f.scroll.scrollTo(1200);f.resize();f.tick(10);expect(f.frames.size).toBe(0);
 f.scroll.endManualScroll();f.element.scrollHeight=1800;f.resize();f.tick(60);
 expect(f.element.scrollTop).toBe(1400);f.scroll.dispose();
});

for(const owner of ['manual','native'])it(`ignores a foreign pointer release during ${owner} scrolling`,()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});
 if(owner==='manual')f.scroll.beginManualScroll();else f.intent('pointerdown',{button:1,pointerId:1});
 f.scroll.scrollTo(600);
 f.page.dispatchEvent(Object.assign(new Event('pointerup'),{pointerId:77}));
 f.element.scrollHeight=1400;f.resize();f.tick(60);
 expect(f.element.scrollTop).toBe(600);expect(f.frames.size).toBe(0);f.scroll.dispose();
});
it('resumes following after the native scroll owner releases',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});f.intent('pointerdown',{button:1,pointerId:1});
 f.scroll.scrollTo(600);f.page.dispatchEvent(Object.assign(new Event('pointerup'),{pointerId:1}));
 f.element.scrollHeight=1400;f.resize();f.tick(60);expect(f.element.scrollTop).toBe(1000);f.scroll.dispose();
});

it('clamps explicit scrollbar positions and ignores invalid or disposed writes',()=>{
 const f=fixture();f.scroll.update('one',{top:150,tail:false});
 expect(f.scroll.scrollTo(-20)).toEqual({top:0,tail:false});
 expect(f.scroll.scrollTo(900)).toEqual({top:600,tail:true});
 f.scroll.scrollTo(Number.NaN);expect(f.element.scrollTop).toBe(600);
 f.scroll.dispose();f.scroll.scrollTo(0);expect(f.element.scrollTop).toBe(600);
});

it('restores history immediately, then moves toward new content without detaching the tail',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});expect(f.element.scrollTop).toBe(600);expect(f.frames.size).toBe(0);
 f.element.scrollHeight=1300;f.scroll.update('one',{top:600,tail:true});expect(f.element.scrollTop).toBe(600);f.tick(4);
 expect(f.element.scrollTop).toBeGreaterThan(600);expect(f.element.scrollTop).toBeLessThan(900);expect(f.scroll.remember()).toBeNull();
 f.tick(60);expect(f.element.scrollTop).toBe(900);expect(f.frames.size).toBe(0);expect(f.scroll.remember()).toBeNull();
 f.scroll.dispose();
});

it('does not schedule motion for unchanged snapshots or replay an old thread entrance',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});
 for(let i=0;i<12;i++)f.scroll.update('one',{top:600,tail:true});expect(f.frames.size).toBe(0);
 f.scroll.update('two',{top:120,tail:false});expect(f.element.scrollTop).toBe(120);expect(f.frames.size).toBe(0);
 f.scroll.update('one',{top:600,tail:true});expect(f.element.scrollTop).toBe(600);expect(f.frames.size).toBe(0);f.scroll.dispose();
});

it('wheel intent cancels immediately and a concurrent snapshot cannot pull the reader back down',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});f.element.scrollHeight=1600;f.scroll.update('one',{top:600,tail:true});f.tick(5);
 f.intent('wheel',{deltaY:-150});const held=f.element.scrollTop;expect(f.frames.size).toBe(0);
 f.scroll.update('one',{top:600,tail:true});f.tick(10);expect(f.element.scrollTop).toBe(held);
 f.element.scrollTop=210;expect(f.scroll.remember()).toEqual({top:210,tail:false});
 f.element.scrollHeight=2000;f.resize();f.scroll.update('one',{top:210,tail:false});expect(f.element.scrollTop).toBe(210);expect(f.frames.size).toBe(0);f.scroll.dispose();
});

it('also yields to native scrolling that did not originate from its own frame',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});f.element.scrollHeight=1400;f.scroll.update('one',{top:600,tail:true});f.tick(3);
 f.element.scrollTop=140;expect(f.scroll.remember()).toEqual({top:140,tail:false});expect(f.frames.size).toBe(0);f.scroll.dispose();
});

it('does not detach the tail when a duplicate native scroll event arrives after content grows',()=>{
 const f=fixture();f.scroll.update('one',{top:160,tail:false});f.element.scrollTop=600;expect(f.scroll.remember()).toEqual({top:600,tail:true});
 f.element.scrollHeight=1931;f.scroll.update('one',{top:600,tail:true});expect(f.scroll.remember()).toBeNull();f.tick(60);expect(f.element.scrollTop).toBe(1531);f.scroll.dispose();
});

it('keeps an earlier-message anchor immediate and never animates across thread changes',()=>{
 const f=fixture();f.scroll.update('one',{top:160,tail:false});f.element.scrollHeight=1800;
 f.scroll.update('one',{top:160,tail:false},{height:1000,top:160});expect(f.element.scrollTop).toBe(960);expect(f.frames.size).toBe(0);
 f.scroll.update('two',{top:0,tail:true});f.element.scrollHeight=2200;f.scroll.update('two',{top:1400,tail:true});f.tick(2);expect(f.frames.size).toBe(1);
 f.scroll.update('one',{top:960,tail:false});expect(f.element.scrollTop).toBe(960);expect(f.frames.size).toBe(0);f.scroll.dispose();
});

it('follows delayed body growth only while the reader still follows the tail',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});f.element.scrollHeight=1450;f.resize();f.tick(60);expect(f.element.scrollTop).toBe(1050);
 f.intent('wheel',{deltaY:-120});f.element.scrollTop=200;f.scroll.remember();f.element.scrollHeight=1800;f.resize();f.tick(10);expect(f.element.scrollTop).toBe(200);expect(f.frames.size).toBe(0);f.scroll.dispose();
});

it('Jump to latest explicitly resumes following without changing a saved manual position first',()=>{
 const f=fixture();f.scroll.update('one',{top:180,tail:false});expect(f.scroll.jump()).toEqual({top:600,tail:true});expect(f.element.scrollTop).toBe(180);
 f.tick(60);expect(f.element.scrollTop).toBe(600);f.element.scrollHeight=1300;f.resize();f.tick(60);expect(f.element.scrollTop).toBe(900);f.scroll.dispose();
});

it('keeps the tail through composer or workspace height changes without moving a history reader',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});f.element.clientHeight=250;f.resize();f.tick(60);expect(f.element.scrollTop).toBe(750);
 f.intent('wheel',{deltaY:-150});f.element.scrollTop=140;f.scroll.remember();f.element.clientHeight=350;f.resize();f.tick(60);expect(f.element.scrollTop).toBe(140);f.scroll.dispose();
});

it('settles immediately for reduced motion or hidden documents and releases all frame work',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});f.preference.matches=true;
 f.element.scrollHeight=1400;f.scroll.update('one',{top:600,tail:true});expect(f.element.scrollTop).toBe(1000);expect(f.frames.size).toBe(0);
 f.preference.matches=false;f.element.scrollHeight=1800;f.scroll.update('one',{top:1000,tail:true});f.tick(2);expect(f.frames.size).toBe(1);
 f.page.visibilityState='hidden';f.page.dispatchEvent(new Event('visibilitychange'));expect(f.element.scrollTop).toBe(1400);expect(f.frames.size).toBe(0);
 f.page.visibilityState='visible';f.element.scrollHeight=2200;f.scroll.update('one',{top:1400,tail:true});expect(f.frames.size).toBe(1);f.scroll.dispose();expect(f.frames.size).toBe(0);f.tick(2);expect(f.element.scrollTop).toBe(1400);
});

for(const policy of ['off','reduced'])it(`saved ${policy} settles owned follow immediately without replay or moving a detached reader`,()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});f.element.scrollHeight=1900;f.resize();f.tick(2);
 expect(f.frames.size).toBe(1);expect(f.element.scrollTop).toBeLessThan(1500);
 f.motion(policy);expect(f.element.scrollTop).toBe(1500);expect(f.frames.size).toBe(0);
 f.motion('system');expect(f.frames.size).toBe(0);
 f.scroll.beginManualScroll();f.scroll.scrollTo(120);f.motion(policy);expect(f.element.scrollTop).toBe(120);
 f.scroll.endManualScroll();f.scroll.jump();expect(f.element.scrollTop).toBe(1500);expect(f.frames.size).toBe(0);
 f.scroll.dispose();expect(f.mutations.size).toBe(0);f.motion('system');f.tick(3);expect(f.frames.size).toBe(0);
});
it('live System OS reduction settles its active follow',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});f.element.scrollHeight=1900;f.resize();f.tick(2);
 f.preference.matches=true;f.preference.dispatchEvent(new Event('change'));expect(f.element.scrollTop).toBe(1500);expect(f.frames.size).toBe(0);f.scroll.dispose();
});

it('does not let streaming growth pull the transcript down after Shift+Space',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});
 f.intent('keydown',{key:' ',shiftKey:true});
 f.element.scrollHeight=1600;f.resize();f.tick(60);
 expect(f.element.scrollTop).toBe(600);
 f.scroll.dispose();
});


it('does not rebind resize observations on streaming body mutations',()=>{
 const root={children:[{}]} as unknown as HTMLElement;
 const body={} as Node;
 const observe=vi.fn(),disconnect=vi.fn(),schedule=vi.fn();
 let mutations:MutationCallback=()=>{};
 vi.stubGlobal('ResizeObserver',class{observe=observe;disconnect=disconnect;});
 vi.stubGlobal('MutationObserver',class{constructor(callback:MutationCallback){mutations=callback;}observe(){}disconnect(){}});
 const stop=observeConversationExtent(root,schedule);
 const emit=(target:Node,type:MutationRecordType)=>mutations([{target,type} as MutationRecord],{} as MutationObserver);
 expect(observe).toHaveBeenCalledTimes(2);
 for(let i=0;i<500;i++)emit(body,i%2?'characterData':'childList');
 expect(observe).toHaveBeenCalledTimes(2);
 expect(disconnect).not.toHaveBeenCalled();
 expect(schedule).toHaveBeenCalledTimes(500);
 const replacement={} as Element;
 Object.assign(root,{children:[replacement]});
 emit(root,'childList');
 expect(disconnect).toHaveBeenCalledTimes(1);
 expect(observe.mock.calls.slice(-2)).toEqual([[root],[replacement]]);
 stop();
 expect(disconnect).toHaveBeenCalledTimes(2);
});

it('captures earlier-message geometry at insertion and consumes it only for the owning transcript',()=>{
 const anchor=createHistoryAnchor();
 const owner={scrollHeight:1000,scrollTop:125};
 // The request began earlier; the reader has moved and the document has grown.
 owner.scrollHeight=1270;owner.scrollTop=200;
 anchor.capture('one','one',owner);
 expect(anchor.consume('one',owner)).toEqual({height:1270,top:200});
 expect(anchor.consume('one',owner)).toBeUndefined();

 // A late response for a background thread cannot target the new owner.
 anchor.capture('two','one',owner);
 expect(anchor.consume('two',owner)).toBeUndefined();

 anchor.capture('one','one',owner);
 expect(anchor.consume('one',{...owner})).toBeUndefined();
 expect(anchor.consume('one',owner)).toBeUndefined();

 anchor.capture('one','one',owner);
 expect(anchor.consume('two',owner)).toBeUndefined();
 expect(anchor.consume('one',owner)).toBeUndefined();
});

it('lands a reading jump without reattaching to the tail',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});f.tick(60);
 expect(f.element.scrollTop).toBe(600);expect(f.scroll.position().tail).toBe(true);
 expect(f.scroll.jumpToReadingPosition(200)).toEqual({top:200,tail:false});
 f.element.scrollHeight=1600;f.resize();f.tick(20);
 expect(f.element.scrollTop).toBe(200);expect(f.frames.size).toBe(0);
 expect(f.scroll.jump()).toEqual({top:1200,tail:true});f.scroll.dispose();
});

it('ignores a reading jump after dispose',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});f.tick(60);
 f.scroll.dispose();
 expect(f.scroll.jumpToReadingPosition(50)).toEqual({top:600,tail:false});
});

it('animates prompt navigation once and reports the landing',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});expect(f.element.scrollTop).toBe(600);
 const landed=vi.fn();f.scroll.navigateTo(200,landed);
 expect(f.element.scrollTop).toBe(600);expect(f.frames.size).toBe(1);
 f.tick(14);expect(f.element.scrollTop).toBe(200);expect(f.frames.size).toBe(0);
 expect(landed).toHaveBeenCalledTimes(1);expect(f.scroll.position().tail).toBe(false);f.scroll.dispose();
});

it('retargets prompt navigation from the live position and only the latest intent lands',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});
 const first=vi.fn(),second=vi.fn();
 f.scroll.navigateTo(100,first);f.tick(3);const midway=f.element.scrollTop;
 expect(midway).toBeGreaterThan(100);expect(midway).toBeLessThan(600);
 f.scroll.navigateTo(400,second);f.tick(14);
 expect(f.element.scrollTop).toBe(400);expect(first).not.toHaveBeenCalled();expect(second).toHaveBeenCalledTimes(1);f.scroll.dispose();
});

it('ignores stale native scroll delivery while prompt navigation is active',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});
 f.scroll.scrollTo(600);const landed=vi.fn();f.scroll.navigateTo(100,landed);
 expect(f.scroll.remember()).toBeNull();f.tick(14);
 expect(f.element.scrollTop).toBe(100);expect(landed).toHaveBeenCalledTimes(1);f.scroll.dispose();
});

it('settles prompt navigation immediately for reduced motion, hidden documents and negligible moves',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});
 const landed=vi.fn();f.preference.matches=true;f.scroll.navigateTo(300,landed);
 expect(f.element.scrollTop).toBe(300);expect(f.frames.size).toBe(0);expect(landed).toHaveBeenCalledTimes(1);
 f.preference.matches=false;f.page.visibilityState='hidden';f.scroll.navigateTo(100,landed);
 expect(f.element.scrollTop).toBe(100);expect(f.frames.size).toBe(0);expect(landed).toHaveBeenCalledTimes(2);
 f.page.visibilityState='visible';f.element.scrollTop=99.5;f.scroll.navigateTo(100,landed);
 expect(f.element.scrollTop).toBe(100);expect(landed).toHaveBeenCalledTimes(3);f.scroll.dispose();
});

it('settles an in-flight prompt move when the document hides or motion policy drops',()=>{
 const f=fixture();f.scroll.update('one',{top:0,tail:true});
 const landed=vi.fn();f.scroll.navigateTo(400,landed);f.tick(2);
 f.page.visibilityState='hidden';f.page.dispatchEvent(new Event('visibilitychange'));
 expect(f.element.scrollTop).toBe(400);expect(landed).toHaveBeenCalledTimes(1);expect(f.frames.size).toBe(0);
 f.page.visibilityState='visible';f.element.scrollTop=0;const again=vi.fn();
 f.scroll.navigateTo(400,again);f.tick(2);f.motion('off');
 expect(f.element.scrollTop).toBe(400);expect(again).toHaveBeenCalledTimes(1);expect(f.frames.size).toBe(0);f.scroll.dispose();
});


describe('reading compensation',()=>{
 function readingFixture(){
  const callbacks:{owner:string;top:number;reason:string}[]=[];
  const rows:any[]=[];
  const root:any={
   isConnected:true,hidden:false,
   hasAttribute:()=>false,getAttribute:()=>null,
   getClientRects:()=>[{}],
   parentElement:null,
   contains:(node:any)=>rows.some(row=>row===node),
   querySelectorAll:(selector:string)=>selector==='[data-message-id]'?rows.filter(row=>row.isConnected):[],
  };
  const f=fixture({
   readingRoot:(owner:string)=>owner==='one'?root as HTMLElement:null,
   onPositionChange:(owner:string,position:{top:number;tail:false},reason:string)=>{callbacks.push({owner,top:position.top,reason});},
  });
  root.parentElement=f.element;
  f.element.contains=(node:any)=>node===root||rows.some(row=>row===node);
  const layout=()=>{for(const row of rows)row.rectTop=row.offset-f.element.scrollTop;};
  let top=0;
  Object.defineProperty(f.element,'scrollTop',{configurable:true,get:()=>top,set:(value:number)=>{top=value;layout();}});
  const addRows=(count:number,height=50)=>{
   const start=rows.length?rows[rows.length-1].offset+rows[rows.length-1].height:0;
   for(let i=0;i<count;i++){
    const index=rows.length;
    rows.push({
     offset:start+i*height,height,
     dataset:{messageId:'m'+index},
     isConnected:true,
     rectTop:0,
     getBoundingClientRect(){return {top:this.rectTop,bottom:this.rectTop+this.height,left:0,right:600,width:600,height:this.height};},
    });
   }
   layout();
  };
  const grow=(index:number,extra:number)=>{
   rows[index].height+=extra;
   for(let i=index+1;i<rows.length;i++)rows[i].offset+=extra;
   layout();
  };
  const fireMutations=()=>{for(const notify of f.mutations)notify();};
  addRows(20);
  return {...f,rows,root,callbacks,addRows,grow,layout,fireMutations};
 }

 it('compensates growth above the reading row exactly and immediately',()=>{
  const f=readingFixture();
  f.scroll.update('one',{top:200,tail:false});
  expect(f.element.scrollTop).toBe(200);
  expect(f.scroll.readingAnchor()?.primary.id).toBe('m4');
  f.grow(0,100);f.element.scrollHeight=1100;
  f.fireMutations();f.tick(1);
  expect(f.element.scrollTop).toBe(300);
  expect(f.callbacks).toEqual([{owner:'one',top:300,reason:'reading-compensation'}]);
  f.scroll.dispose();
 });

 it('never writes or scans rows for streamed growth below the reader',()=>{
  const f=readingFixture();
  f.scroll.update('one',{top:200,tail:false});
  const scan=vi.spyOn(f.root,'querySelectorAll');
  scan.mockClear();
  f.addRows(5);f.element.scrollHeight=1250;
  for(let i=0;i<20;i++){f.fireMutations();f.tick(1);}
  expect(f.element.scrollTop).toBe(200);
  expect(f.callbacks).toEqual([]);
  expect(scan).not.toHaveBeenCalled();
  f.scroll.dispose();
 });

 it('compensates shrink above and equal-total movement to within one pixel',()=>{
  const f=readingFixture();
  f.scroll.update('one',{top:200,tail:false});
  f.rows[0].height-=20;for(let i=1;i<f.rows.length;i++)f.rows[i].offset-=20;f.layout();f.element.scrollHeight=980;
  f.fireMutations();f.tick(1);
  expect(Math.abs(f.element.scrollTop-180)).toBeLessThanOrEqual(1);
  f.scroll.dispose();
 });

 it('falls back to the next retained row when the primary disappears',()=>{
  const f=readingFixture();
  f.scroll.update('one',{top:200,tail:false});
  const anchor=f.scroll.readingAnchor()!;
  f.grow(0,100);f.element.scrollHeight=1100;
  f.rows[4].isConnected=false;
  f.fireMutations();f.tick(1);
  expect(anchor.next?.id).toBe('m5');
  expect(f.element.scrollTop).toBe(300);
  f.scroll.dispose();
 });

 it('preserves the clamped top when no retained row survives',()=>{
  const f=readingFixture();
  f.scroll.update('one',{top:200,tail:false});
  for(const row of f.rows)row.isConnected=false;
  f.fireMutations();f.tick(1);
  expect(f.element.scrollTop).toBe(200);
  expect(f.callbacks).toEqual([]);
  f.scroll.dispose();
 });

 it('clamps compensation exactly at zero when rows above collapse away',()=>{
  const f=readingFixture();
  f.scroll.update('one',{top:200,tail:false});
  for(let i=0;i<5;i++)f.grow(i,-50); // rows 0-4 fully collapse: total shrink 250
  f.element.scrollHeight=750;
  f.fireMutations();f.tick(1);
  expect(f.element.scrollTop).toBe(0);
  f.scroll.dispose();
 });

 it('manual wheel intent invalidates pending compensation before it runs',()=>{
  const f=readingFixture();
  f.scroll.update('one',{top:200,tail:false});
  f.grow(0,100);f.element.scrollHeight=1100;
  f.fireMutations();
  f.intent('wheel',{deltaY:-80});
  f.tick(2);
  expect(f.element.scrollTop).toBe(200);
  expect(f.callbacks).toEqual([]);
  f.scroll.dispose();
 });

 it('compensation is immediate under every motion policy',()=>{
  for(const policy of ['full','system','reduced','off']){
   const f=readingFixture();
   f.scroll.update('one',{top:200,tail:false});
   f.motion(policy);
   f.grow(0,100);f.element.scrollHeight=1100;
   f.fireMutations();f.tick(1);
   expect(f.element.scrollTop).toBe(300);
   expect(f.frames.size).toBe(0);
   f.scroll.dispose();
  }
 });

 it('hidden, inert and foreign owners never compensate',()=>{
  const f=readingFixture();
  f.scroll.update('one',{top:200,tail:false});
  f.grow(0,100);f.element.scrollHeight=1100;
  f.root.hidden=true;
  f.fireMutations();f.tick(1);
  expect(f.element.scrollTop).toBe(200);
  f.root.hidden=false;f.root.hasAttribute=(name:string)=>name==='inert';
  f.fireMutations();f.tick(1);
  expect(f.element.scrollTop).toBe(200);
  f.scroll.dispose();
 });

 it('an owner outside the scrollport never captures at all',()=>{
  const f=readingFixture();
  f.element.contains=()=>false;
  f.scroll.update('one',{top:200,tail:false});
  expect(f.scroll.readingAnchor()).toBeNull();
  f.scroll.dispose();
 });

 it('tail following never compensates and jump drops the anchor',()=>{
  const f=readingFixture();
  f.scroll.update('one',{top:0,tail:true});
  expect(f.scroll.readingAnchor()).toBeNull();
  f.grow(0,100);f.element.scrollHeight=1100;
  f.fireMutations();f.resize();f.tick(60);
  expect(f.element.scrollTop).toBe(700);
  expect(f.callbacks).toEqual([]);
  f.scroll.dispose();
 });

 it('endNavigation records a detached position and recaptures; stale tokens are null',()=>{
  const f=readingFixture();
  f.scroll.update('one',{top:200,tail:false});
  const token=f.scroll.beginNavigation();
  f.scroll.navigateTo(400);
  f.tick(20);
  expect(f.element.scrollTop).toBe(400);
  expect(f.scroll.endNavigation(token)).toEqual({top:400,tail:false});
  expect(f.scroll.readingAnchor()?.owner).toBe('one');
  expect(f.scroll.endNavigation(token+1)).toBeNull();
  f.scroll.dispose();
 });

 it('user input during navigation invalidates the token',()=>{
  const f=readingFixture();
  f.scroll.update('one',{top:200,tail:false});
  const token=f.scroll.beginNavigation();
  f.scroll.navigateTo(400);
  f.intent('wheel',{deltaY:-50});
  f.tick(20);
  expect(f.scroll.endNavigation(token)).toBeNull();
  f.scroll.dispose();
 });

 it('readingAnchor returns a defensive snapshot',()=>{
  const f=readingFixture();
  f.scroll.update('one',{top:200,tail:false});
  const first=f.scroll.readingAnchor()!;
  first.primary.id='mutated';first.owner='mutated';
  const second=f.scroll.readingAnchor()!;
  expect(second.primary.id).toBe('m4');
  expect(second.owner).toBe('one');
  f.scroll.dispose();
 });

 it('owner switch to a thread without a reading root drops compensation state',()=>{
  const f=readingFixture();
  f.scroll.update('one',{top:200,tail:false});
  expect(f.scroll.readingAnchor()).not.toBeNull();
  f.scroll.update('two',{top:0,tail:false});
  expect(f.scroll.readingAnchor()).toBeNull();
  f.grow(0,100);
  f.fireMutations();f.tick(2);
  expect(f.element.scrollTop).toBe(0);
  expect(f.callbacks).toEqual([]);
  f.scroll.dispose();
 });

 it('dispose cancels every queued reading frame and observer',()=>{
  const f=readingFixture();
  f.scroll.update('one',{top:200,tail:false});
  f.grow(0,100);f.element.scrollHeight=1100;
  f.fireMutations();
  f.scroll.dispose();
  f.tick(3);
  expect(f.element.scrollTop).toBe(200);
  expect(f.mutations.size).toBe(0);
 });
});
