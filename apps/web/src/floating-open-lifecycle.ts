import {useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {floatingInvokerOrigin} from './floating-layout';
import {animateTask,reducedMotion} from './task-motion';

/** Open/close lifecycle shared by floating windows. Closing restores focus to
 *  the invoker, cancels any entrance animation, and keeps the window rendered
 *  until its exit animation finishes; opening captures the invoker, runs the
 *  enter animation from the invoker origin, and moves focus inside. The effect
 *  deps stay `[open]`, so the mutable callbacks are read through a latest ref. */
export function useFloatingOpenLifecycle({open,shell,opener,entrance,focusOnOpen,focusTarget,beforeClose,afterOpen}:{
  open:boolean;
  shell:RefObject<HTMLElement|null>;
  opener:RefObject<HTMLElement|null>;
  entrance?:RefObject<Animation|undefined>;
  focusOnOpen:boolean;
  focusTarget:()=>HTMLElement|null|undefined;
  beforeClose?:()=>void;
  afterOpen?:()=>void;
}):boolean {
  const previousOpen=useRef<boolean|undefined>(undefined);
  const [rendered,setRendered]=useState(open);
  const latest=useRef({focusOnOpen,focusTarget,beforeClose,afterOpen});
  latest.current={focusOnOpen,focusTarget,beforeClose,afterOpen};
  useLayoutEffect(()=>{
    const wasOpen=previousOpen.current;previousOpen.current=open;
    if(!open){
      if(entrance)entrance.current?.cancel();
      latest.current.beforeClose?.();
      if(wasOpen&&shell.current?.contains(document.activeElement)&&opener.current?.isConnected)opener.current.focus({preventScroll:true});
      const origin=floatingInvokerOrigin(shell.current,opener.current);
      const animation=wasOpen&&!reducedMotion()&&shell.current?.closest('.app-shell')?.getAttribute('data-panel-animations')!=='false'?animateTask(shell.current,[{opacity:1,transform:'scale(1)',transformOrigin:origin},{opacity:0,transform:'scale(.97)',transformOrigin:origin}],140,{duration:'--ui-motion-popup-exit',easing:'--ui-ease-move'}):undefined;
      if(!animation){setRendered(false);return;}
      let active=true;void animation.finished.then(()=>{if(active)setRendered(false);}).catch(()=>{});
      return()=>{active=false;animation.cancel();};
    }
    setRendered(true);
    latest.current.afterOpen?.();
    if(wasOpen)return;
    if(wasOpen===false)opener.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const origin=floatingInvokerOrigin(shell.current,opener.current);
    const animation=shell.current?.closest('.app-shell')?.getAttribute('data-panel-animations')==='false'?undefined:animateTask(shell.current,[{opacity:0,transform:'scale(.95)',transformOrigin:origin},{opacity:1,transform:'scale(1)',transformOrigin:origin}],180,{duration:'--ui-motion-popup-enter',easing:'--ui-ease-enter'});
    if(entrance)entrance.current=animation;
    if(wasOpen===false&&latest.current.focusOnOpen)latest.current.focusTarget()?.focus({preventScroll:true});
    return()=>animation?.cancel();
  },[open]);
  return rendered;
}
