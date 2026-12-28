import {DOCK_STRIP_HEIGHT,type DesktopBounds,type DesktopDockEvent} from '../../packages/desktop-contract/index.ts';

export interface DockingWindow {isDestroyed():boolean;isVisible():boolean;isMinimized():boolean;getContentBounds():DesktopBounds;moveTop():void;setOpacity(value:number):void}
export interface ThreadDockingOptions {
 main():DockingWindow|undefined;
 cursor():{x:number;y:number};
 zoom():number;
 send(event:DesktopDockEvent):void;
}

/** Drag a chat window by its title bar onto the top of the main window to put it back, like a browser tab.
 * Only the user's own move counts. The main window's page knows its layout, so it decides what a drop means. */
export function createThreadDocking<T extends DockingWindow>({main,cursor,zoom,send}:ThreadDockingOptions){
 let dragged:T|undefined,inside=false,over=false;
 const settle=()=>{if(dragged&&!dragged.isDestroyed()&&over)dragged.setOpacity(1);over=false;};
 /** The cursor in the main window's page pixels, while it is on that window. */
 const point=()=>{
  const target=main();if(!target||target.isDestroyed()||!target.isVisible()||target.isMinimized())return;
  const {x,y,width,height}=target.getContentBounds(),at=cursor(),left=at.x-x,top=at.y-y;
  return left>=0&&top>=0&&left<width&&top<height?{x:Math.round(left/zoom()),y:Math.round(top/zoom())}:undefined;
 };
 const leave=()=>{if(inside)send({type:'leave'});inside=false;settle();};
 return {
  start(window:T){if(dragged!==window){leave();dragged=window;}},
  move(window:T){
   if(dragged!==window)return;
   const at=point();if(!at){leave();return;}
   const reached=at.y<=DOCK_STRIP_HEIGHT;
   if(reached&&!over){
    // The place to drop is shown before the button is released, even if another app covered the main window.
    main()?.moveTop();window.moveTop();window.setOpacity(.6);
   }else if(!reached)settle();
   over=reached;inside=true;send({type:'drag',...at});
  },
  end(window:T,threadId:string){
   if(dragged!==window)return;
   const at=over?point():undefined;leave();dragged=undefined;
   if(at)send({type:'drop',threadId,...at});
  },
  forget(window:T){if(dragged===window){leave();dragged=undefined;}},
 };
}
