import {afterEach,expect,it,vi} from 'vitest';
import type {ThreadNavigationRow} from '../packages/contracts/shell-read-models';

const hooks=vi.hoisted(()=>({
 position:0,
 slots:[] as unknown[],
 effects:[] as (()=>void)[],
 layouts:[] as (()=>void)[],
 motion:'full',
 animateTask:vi.fn(),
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
  useRef:(initial:unknown)=>{
   const index=hooks.position++;
   return hooks.slots[index]??={current:initial};
  },
  useEffect:(run:()=>void|(()=>void),deps?:unknown[])=>effect(hooks.effects,run,deps),
  useLayoutEffect:(run:()=>void|(()=>void),deps?:unknown[])=>effect(hooks.layouts,run,deps),
 };
});
vi.mock('../apps/web/src/motion-policy',()=>({
 readMotionPolicy:()=>hooks.motion,
 observeMotionPolicy:()=>()=>{},
}));
vi.mock('../apps/web/src/task-motion',()=>({animateTask:hooks.animateTask}));

import {useThreadMove} from '../apps/web/src/sidebar-thread-move';

function animation(){
 const listeners=new Map<string,(event?:unknown)=>void>();
 return {
  cancel:vi.fn(()=>listeners.get('cancel')?.()),
  addEventListener(name:string,listener:(event?:unknown)=>void){listeners.set(name,listener);},
  removeEventListener(name:string){listeners.delete(name);},
  finish(){listeners.get('finish')?.();},
 } as unknown as Animation;
}

function row(id:string,y:number){
 return {
  dataset:{threadId:id} as DOMStringMap,
  isConnected:true,
  closest:()=>null,
  getClientRects:()=>[{height:20}],
  getBoundingClientRect:()=>({left:0,top:y,width:160,height:20,right:160,bottom:y+20,x:0,y}),
 } as unknown as HTMLElement;
}

function layout(positions:Record<string,number>){
 const rows=Object.entries(positions).map(([id,y])=>row(id,y));
 const list={
  scrollTop:0,
  querySelectorAll:()=>rows,
  getBoundingClientRect:()=>({left:0,top:0,width:180,height:500,right:180,bottom:500,x:0,y:0}),
 };
 const sidebar={current:{querySelector:(selector:string)=>selector==='.thread-list'?list:null} as unknown as HTMLElement};
 return {rows,list,sidebar};
}
const matching=(...ids:string[])=>ids.map((id,order)=>({id,presentation:{order}}) as ThreadNavigationRow);

function render(sidebar:ReturnType<typeof layout>['sidebar'],rows:ThreadNavigationRow[],enabled=true,scope='scope'){
 hooks.position=0;
 const result=useThreadMove(sidebar,rows,enabled,scope);
 for(const queue of [hooks.layouts,hooks.effects])for(const run of queue.splice(0))run();
 return result;
}

afterEach(()=>{
 hooks.slots.length=0;hooks.effects.length=0;hooks.layouts.length=0;hooks.motion='full';hooks.animateTask.mockReset();
 vi.unstubAllGlobals();
});

function installGeometry(){
 vi.stubGlobal('innerWidth',500);
 vi.stubGlobal('innerHeight',500);
 vi.stubGlobal('getComputedStyle',()=>({transform:'none'}));
 vi.stubGlobal('DOMMatrixReadOnly',class{m41=0;m42=0;});
}

it('animates an explicit pointer move plan from the captured positions',()=>{
 installGeometry();
 const {rows,list,sidebar}=layout({a:0,b:20,c:40});
 hooks.animateTask.mockImplementation(()=>animation());
 const initial=matching('a','b','c');
 const first=render(sidebar,initial,true,'scope');
 first.prepare('c',0,true);
 rows[0].getBoundingClientRect=()=>({left:0,top:20,width:160,height:20,right:160,bottom:40,x:0,y:20}) as DOMRect;
 rows[1].getBoundingClientRect=()=>({left:0,top:40,width:160,height:20,right:160,bottom:60,x:0,y:40}) as DOMRect;
 rows[2].getBoundingClientRect=()=>({left:0,top:0,width:160,height:20,right:160,bottom:20,x:0,y:0}) as DOMRect;
 list.querySelectorAll=()=>[rows[2],rows[0],rows[1]];
 render(sidebar,matching('c','a','b'),true,'scope');
 expect(hooks.animateTask).toHaveBeenCalledTimes(3);
 const movedNode=rows[2] as HTMLElement&{dataset:DOMStringMap};
 expect(movedNode.dataset.threadMoving).toBe('true');
 const transforms=hooks.animateTask.mock.calls.map(call=>(call[1] as {transform:string}[])[0].transform).sort();
 expect(transforms).toEqual(['translate(0px, -20px)','translate(0px, -20px)','translate(0px, 40px)']);
});

it('does not arm or animate an explicit move when reduced motion is active',()=>{
 installGeometry();
 hooks.motion='reduced';
 const {rows,sidebar}=layout({a:0,b:20});
 const first=render(sidebar,matching('a','b'),true,'scope');
 first.prepare('b',0,true);
 rows[0].getBoundingClientRect=()=>({left:0,top:20,width:160,height:20,right:160,bottom:40,x:0,y:20}) as DOMRect;
 rows[1].getBoundingClientRect=()=>({left:0,top:0,width:160,height:20,right:160,bottom:20,x:0,y:0}) as DOMRect;
 render(sidebar,matching('b','a'),true,'scope');
 expect(hooks.animateTask).not.toHaveBeenCalled();
});

it('invalidates an armed move when the sidebar scope changes before commit',()=>{
 installGeometry();
 const {rows,sidebar}=layout({a:0,b:20});
 const first=render(sidebar,matching('a','b'),true,'scope-a');
 first.prepare('b',0,true);
 rows[0].getBoundingClientRect=()=>({left:0,top:20,width:160,height:20,right:160,bottom:40,x:0,y:20}) as DOMRect;
 rows[1].getBoundingClientRect=()=>({left:0,top:0,width:160,height:20,right:160,bottom:20,x:0,y:0}) as DOMRect;
 render(sidebar,matching('b','a'),true,'scope-b');
 expect(hooks.animateTask).not.toHaveBeenCalled();
});

it('does not infer motion when the list scrolled before commit',()=>{
 installGeometry();
 const {rows,list,sidebar}=layout({a:0,b:20});
 const first=render(sidebar,matching('a','b'),true,'scope');
 first.prepare('b',0,true);
 list.scrollTop=24;
 rows[0].getBoundingClientRect=()=>({left:0,top:20,width:160,height:20,right:160,bottom:40,x:0,y:20}) as DOMRect;
 rows[1].getBoundingClientRect=()=>({left:0,top:0,width:160,height:20,right:160,bottom:20,x:0,y:0}) as DOMRect;
 render(sidebar,matching('b','a'),true,'scope');
 expect(hooks.animateTask).not.toHaveBeenCalled();
});

it('invalidates an armed move when the committed order is not the requested order',()=>{
 installGeometry();
 const {rows,sidebar}=layout({a:0,b:20});
 const first=render(sidebar,matching('a','b'),true,'scope');
 first.prepare('b',0,true);
 rows[0].getBoundingClientRect=()=>({left:0,top:20,width:160,height:20,right:160,bottom:40,x:0,y:20}) as DOMRect;
 rows[1].getBoundingClientRect=()=>({left:0,top:0,width:160,height:20,right:160,bottom:20,x:0,y:0}) as DOMRect;
 render(sidebar,matching('b','a').map(item=>item.id==='b'?{...item,presentation:{order:1}} as ThreadNavigationRow:item),true,'scope');
 expect(hooks.animateTask).not.toHaveBeenCalled();
});
