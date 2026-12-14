import {useLayoutEffect,useRef,type RefObject} from 'react';
import {animateTask} from './task-motion';
import {readMotionPolicy,observeMotionPolicy} from './motion-policy';

/** Loose record read: anything that is not a plain object collapses to empty. */
export const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};

/** Exact duration, repository enter curve; animateTask owns policy/speed handling. */
export const accent=(element:Element|null|undefined,frames:Keyframe[],ms:number)=>animateTask(element??null,frames,ms,{duration:'--ui-motion-none',easing:'--ui-ease-enter'});

/** One first-publication ornament per surface. Runs only while the owning artifact
 * is in its host "entering" phase under full effective motion, cancels on first
 * pointer input, policy downgrade, source swap or unmount. */
export function useEntryOrnament(ref:RefObject<HTMLElement|null>,enabled:boolean,decorate:(root:HTMLElement)=>Animation[]){
 const done=useRef(false),decorateRef=useRef(decorate);decorateRef.current=decorate;
 useLayoutEffect(()=>{
  if(!enabled||done.current)return;
  let animations:Animation[]=[],stopObserving=()=>{};
  const frame=requestAnimationFrame(()=>{
   const element=ref.current;
   if(!element||done.current)return;
   const artifact=element.closest('.artifact');
   if(artifact?.getAttribute('data-entry-phase')!=='entering'||readMotionPolicy()!=='full')return;
   done.current=true;
   animations=decorateRef.current(element);
   const stop=()=>animations.forEach(item=>item.cancel());
   const stopAll=()=>{artifact.removeEventListener('pointerdown',stop);artifact.removeEventListener('focusin',stop);stopObserving();};
   stopObserving=observeMotionPolicy(policy=>{if(policy!=='full')stop();});
   artifact.addEventListener('pointerdown',stop,{once:true});
   artifact.addEventListener('focusin',stop,{once:true});
   Promise.allSettled(animations.map(item=>item.finished)).then(stopAll);
  });
  return()=>{cancelAnimationFrame(frame);stopObserving();animations.forEach(item=>item.cancel());};
 },[enabled,ref]);
}
