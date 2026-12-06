import type {BrowserWindow,Rectangle} from 'electron';
import {DESKTOP_CHANNELS as channels,type QuickAskConfig,type QuickAskContext,type QuickAskOpen,type QuickAskRegistration} from '../../packages/desktop-contract/index.ts';

export function quickAskContextValid(value:unknown):value is QuickAskContext {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const c=value as Record<string,unknown>;
 return Object.keys(c).length===5&&typeof c.currentThreadSendable==='boolean'
  &&[c.currentThreadId,c.currentThreadTitle,c.currentProjectId,c.currentProjectName].every(field=>field===null||typeof field==='string'&&field.length<=200);
}
export function quickAskConfigValid(value:unknown):value is QuickAskConfig {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const c=value as Record<string,unknown>;
 return Object.keys(c).length===2&&typeof c.enabled==='boolean'&&typeof c.shortcut==='string'&&c.shortcut.length>=1&&c.shortcut.length<=80;
}
const QUICK_ASK_MODIFIERS:Record<string,string>={ctrl:'CommandOrControl',alt:'Alt',shift:'Shift',meta:'Super'};
const QUICK_ASK_KEYS:Record<string,string>={space:'Space',comma:',',period:'.',slash:'/',arrowup:'Up',arrowdown:'Down',arrowleft:'Left',arrowright:'Right','+':'Plus',minus:'-',equal:'='};
/** Maps a canonical preference chord (e.g. 'Alt+Space', 'Ctrl+Shift+K') to an Electron accelerator, or null when R04 forbids it. */
export function toElectronAccelerator(chord:string):string|null {
 const binding=chord.toLowerCase().trim(),plus=binding==='+'||binding.endsWith('++');
 const parts=(plus?binding.slice(0,-1):binding).split('+').map(part=>part.trim()).filter(Boolean);
 const modifiers=parts.slice(0,-1),key=plus?'+':parts.at(-1)??'';
 if(!key||modifiers.some(modifier=>!(modifier in QUICK_ASK_MODIFIERS)))return null;
 let keyName=QUICK_ASK_KEYS[key];
 if(!keyName){if(/^[a-z]$/.test(key)||/^\d$/.test(key)||/^f([1-9]|1\d|2[0-4])$/.test(key))keyName=key.toUpperCase();else return null;}
 const isFunction=/^F(\d+)$/.test(keyName);
 if(!isFunction&&!modifiers.some(modifier=>modifier==='ctrl'||modifier==='alt'||modifier==='meta'))return null;
 return [...modifiers.map(modifier=>QUICK_ASK_MODIFIERS[modifier]),keyName].join('+');
}
const QUICK_ASK_HEIGHT={min:72,max:280} as const;
export function clampQuickAskHeight(value:unknown):number {
 if(!Number.isSafeInteger(value)||(value as number)<QUICK_ASK_HEIGHT.min||(value as number)>QUICK_ASK_HEIGHT.max)throw Error('Invalid quick-ask height.');
 return value as number;
}
/** 'current' only when the main window is focused and its thread can take the message. */
export function quickAskOpenTarget(context:QuickAskContext,focused:boolean):QuickAskOpen['target'] {
 return focused&&context.currentThreadSendable&&context.currentThreadId?'current':'new';
}

export interface QuickAskWindow {window:BrowserWindow;webContents:BrowserWindow['webContents']}
export interface QuickAskHostDeps {
 createWindow:(signal:AbortSignal)=>Promise<QuickAskWindow>;
 register:(accelerator:string,action:()=>void)=>boolean;
 unregister:(accelerator:string)=>void;
 readCache:()=>Promise<QuickAskConfig|null>;
 writeCache:(config:QuickAskConfig)=>Promise<void>;
 /** Work area of the display under the cursor, for top-center placement. */
 cursorArea:()=>Rectangle;
 /** Push a channel payload to the quick-ask renderer (its own webContents). */
 sendToWindow:(channel:string,value:unknown)=>void;
 /** Push a channel payload to each live main-window renderer. */
 sendToMain:(channel:string,value:unknown)=>void;
 /** True when a main window currently holds OS focus. */
 mainFocused:()=>boolean;
 /** Show+focus a main window and select the thread that accepted the quick-ask message. */
 focusMainAndSelect:(threadId:string)=>Promise<void>;
}
export function createQuickAskHost(deps:QuickAskHostDeps) {
 let opening:{controller:AbortController;promise:Promise<void>}|undefined;
 let view:QuickAskWindow|undefined,accelerator='',context:QuickAskContext={currentThreadId:null,currentThreadTitle:null,currentThreadSendable:false,currentProjectId:null,currentProjectName:null},registration:QuickAskRegistration='off';
 let writeChain=Promise.resolve();
 const writeCache=(config:QuickAskConfig)=>{writeChain=writeChain.then(()=>deps.writeCache(config)).catch(()=>{});};
 const setRegistration=(next:QuickAskRegistration)=>{if(registration===next)return;registration=next;deps.sendToMain(channels.quickAskRegistration,next);};
 const alive=()=>Boolean(view&&!view.window.isDestroyed());
 const hide=()=>{if(!alive())return;view!.window.hide();};
 const cancelOpening=()=>{
  const pending=opening;
  opening=undefined;
  pending?.controller.abort();
 };
 const applyConfig=(config:QuickAskConfig)=>{
  writeCache(config);
  if(accelerator){deps.unregister(accelerator);accelerator='';}
  if(!config.enabled){cancelOpening();setRegistration('off');hide();return registration;}
  const resolved=toElectronAccelerator(config.shortcut);
  if(!resolved){cancelOpening();setRegistration('invalid');hide();return registration;}
  accelerator=resolved;
  let registered=false;
  try{registered=deps.register(accelerator,()=>{void trigger().catch(()=>console.warn('Quick ask could not open. Try the shortcut again.'));});}catch{registered=false;}
  if(!registered)accelerator='';
  setRegistration(registered?'ready':'in-use');
  return registration;
 };
 const show=(created:QuickAskWindow)=>{
  const area=deps.cursorArea(),width=Math.min(640,Math.max(72,area.width-32)),height=QUICK_ASK_HEIGHT.min;
  created.window.setBounds({x:Math.round(area.x+(area.width-width)/2),y:Math.round(area.y+area.height*.22),width,height});
  created.window.show();created.window.focus();
  deps.sendToWindow(channels.quickAskOpen,{...context,target:quickAskOpenTarget(context,deps.mainFocused())} satisfies QuickAskOpen);
 };
 const trigger=async()=>{
  if(alive()){if(view!.window.isVisible())hide();else show(view!);return;}
  if(opening)return opening.promise;
  const controller=new AbortController();
  const promise=deps.createWindow(controller.signal).then(created=>{
   if(controller.signal.aborted){if(!created.window.isDestroyed())created.window.destroy();return;}
   view=created;
   show(created);
  },error=>{if(!controller.signal.aborted)throw error;}).finally(()=>{
   if(opening?.controller===controller)opening=undefined;
  });
  opening={controller,promise};
  return promise;
 };
 const stop=()=>{cancelOpening();if(accelerator){deps.unregister(accelerator);accelerator='';}if(alive())view!.window.destroy();view=undefined;};
 return {
  start:async()=>{const cached=await deps.readCache().catch(()=>null);if(quickAskConfigValid(cached))applyConfig(cached);},
  applyConfig,
  setContext:(next:QuickAskContext)=>{context=next;},
  trigger,
  hide,
  resize:(height:number)=>{if(!alive())return;const bounds=view!.window.getBounds();view!.window.setBounds({...bounds,height:clampQuickAskHeight(height)});},
  sent:async(result:{threadId:string;target:'new'|'current'})=>{hide();await deps.focusMainAndSelect(result.threadId);},
  visible:()=>alive()&&view!.window.isVisible(),
  registration:()=>registration,
  stop,
  destroy:stop,
 };
}
