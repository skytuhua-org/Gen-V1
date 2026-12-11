import {afterEach,expect,it,vi} from 'vitest';

const hooks=vi.hoisted(()=>({
 position:0,
 slots:[] as unknown[],
 effects:[] as (()=>void)[],
 layouts:[] as (()=>void)[],
}));

const sameDeps=(left:unknown[]|undefined,right:unknown[]|undefined)=>Boolean(left&&right&&left.length===right.length&&left.every((value,index)=>Object.is(value,right[index])));

vi.mock('react',()=>{
 function effect(queue:(()=>void)[],run:()=>void|(()=>void),deps?:unknown[]){
  const index=hooks.position++;
  const previous=hooks.slots[index] as {deps?:unknown[];cleanup?:()=>void}|undefined;
  if(deps!==undefined&&sameDeps(previous?.deps,deps))return;
  queue.push(()=>{previous?.cleanup?.();const cleanup=run();hooks.slots[index]={deps,cleanup};});
 }
 return {
  useState:(initial:unknown)=>{
   const index=hooks.position++;
   if(!(index in hooks.slots))hooks.slots[index]=typeof initial==='function'?initial():initial;
   return [hooks.slots[index],(next:unknown)=>{hooks.slots[index]=typeof next==='function'?(next as (value:unknown)=>unknown)(hooks.slots[index]):next;}];
  },
  useRef:(initial:unknown)=>{
   const index=hooks.position++;
   return hooks.slots[index]??={current:initial};
  },
  useCallback:(fn:unknown,deps:unknown[]=[])=>{
   const index=hooks.position++;
   const previous=hooks.slots[index] as {deps:unknown[];value:unknown}|undefined;
   if(previous&&sameDeps(previous.deps,deps))return previous.value;
   hooks.slots[index]={deps,value:fn};
   return fn;
  },
  useEffect:(run:()=>void|(()=>void),deps?:unknown[])=>effect(hooks.effects,run,deps),
  useLayoutEffect:(run:()=>void|(()=>void),deps?:unknown[])=>effect(hooks.layouts,run,deps),
 };
});
vi.mock('../apps/web/src/conversation-scroll',()=>({observeConversationExtent:()=>()=>{}}));

import {usePromptNavigation,type PromptNavigationOptions} from '../apps/web/src/usePromptNavigation';

function eventTarget(){
 const listeners=new Map<string,(event:unknown)=>void>();
 return {
  listeners,
  addEventListener(name:string,listener:(event:unknown)=>void){listeners.set(name,listener);},
  removeEventListener(name:string){listeners.delete(name);},
 };
}

function promptRow(id:string,top:number){
 const content={
  attributes:new Map<string,string>(),
  setAttribute(name:string,value:string){this.attributes.set(name,value);},
  removeAttribute(name:string){this.attributes.delete(name);},
 };
 const row={
  ...eventTarget(),
  dataset:{messageId:id},
  isConnected:true,
  focus:vi.fn(),
  rectTop:top,
  closest:()=>null,
  getClientRects(){return this.isConnected?[{}]:[];},
  getBoundingClientRect(){return {top:this.rectTop,left:0,width:500,height:40,right:500,bottom:this.rectTop+40,x:0,y:this.rectTop};},
  querySelector(selector:string){return selector==='.message-content'?content:null;},
  content,
 };
 return row;
}

function dom(tops:number[]){
 const rows=tops.map((top,index)=>promptRow(`p${index+1}`,top));
 const wrapper={
  ...eventTarget(),
  querySelectorAll(selector:string){return selector==='[data-prompt-row]'?rows:[];},
 };
 const scroller={
  ...eventTarget(),
  scrollTop:0,
  scrollHeight:1000,
  clientHeight:300,
  clientTop:0,
  children:[],
  ownerDocument:{activeElement:null},
  focus:vi.fn(),
  getBoundingClientRect:()=>({top:0,left:0,width:500,height:300,right:500,bottom:300,x:0,y:0}),
 };
 const descendants=new Set<object>();
 const frame={
  ...eventTarget(),
  contains:(target:object)=>target===frame||descendants.has(target),
  querySelector:()=>null,
  descendants,
 };
 return {rows,wrapper,scroller,frame};
}

function render(options:PromptNavigationOptions){
 hooks.position=0;
 const result=usePromptNavigation(options);
 for(const queue of [hooks.layouts,hooks.effects])for(const run of queue.splice(0))run();
 return result;
}
function optionsFor(env:ReturnType<typeof dom>,controller:unknown,active=true):PromptNavigationOptions{
 return {
  owner:'thread-1',active,
  frame:{current:env.frame as unknown as HTMLElement},
  scroller:{current:env.scroller as unknown as HTMLElement},
  wrapper:{current:env.wrapper as unknown as HTMLElement},
  controller:{current:controller as never},
 };
}
function controller(){
 const calls:number[]=[];
 return {calls,navigateTo:vi.fn((top:number,landed?:()=>void)=>{calls.push(top);landed?.();return {cancel:vi.fn()};})};
}

afterEach(()=>{hooks.slots.length=0;hooks.effects.length=0;hooks.layouts.length=0;vi.useRealTimers();vi.unstubAllGlobals();});

it('navigates forward through prompt rows by cursor identity and focuses each target',()=>{
 vi.useFakeTimers();
 const env=dom([0,300,600]),control=controller(),options=optionsFor(env,control);
 render(options);
 const initial=render(options);
 expect(initial).toMatchObject({visible:true,previous:true,next:true});
 expect(initial.navigate(1)).toBe(true);
 expect(control.calls).toEqual([284]);
 expect(env.rows[1].focus).toHaveBeenCalledWith({preventScroll:true});
 expect(env.rows[1].content.attributes.get('data-prompt-target')).toBe('');
 expect(render(options).navigate(1)).toBe(true);
 expect(control.calls).toEqual([284,584]);
 expect(env.rows[2].focus).toHaveBeenCalledWith({preventScroll:true});
 expect(render(options)).toMatchObject({visible:true,previous:true,next:false});
});

it('returns false for inactive or disconnected prompt targets',()=>{
 const env=dom([0,300]),control=controller();
 expect(render(optionsFor(env,control,false)).navigate(1)).toBe(false);
 expect(control.calls).toEqual([]);
 env.rows[1].isConnected=false;
 const active=optionsFor(env,control,true);
 render(active);
 expect(render(active).navigate(1)).toBe(false);
 expect(control.calls).toEqual([]);
 expect(env.rows[1].focus).not.toHaveBeenCalled();
});

it('leaves Alt+Arrow keys untouched when the event target is editable',()=>{
 const env=dom([0,300]),control=controller(),options=optionsFor(env,control);
 render(options);
 const editable={isContentEditable:true,closest:()=>null};
 env.frame.descendants.add(editable);
 const preventDefault=vi.fn(),stopPropagation=vi.fn();
 env.frame.listeners.get('keydown')!({key:'ArrowDown',altKey:true,ctrlKey:false,metaKey:false,shiftKey:false,target:editable,preventDefault,stopPropagation});
 expect(preventDefault).not.toHaveBeenCalled();
 expect(stopPropagation).not.toHaveBeenCalled();
 expect(control.calls).toEqual([]);
});

it('cancels pending navigation and clears the transient cursor highlight',()=>{
 vi.useFakeTimers();
 const env=dom([0,300]),control=controller(),options=optionsFor(env,control);
 render(options);
 const api=render(options);
 expect(api.navigate(1)).toBe(true);
 api.cancel();
 vi.advanceTimersByTime(1000);
 expect(env.rows[1].content.attributes.has('data-prompt-target')).toBe(false);
 expect(render(options)).toMatchObject({visible:true,next:true});
});
