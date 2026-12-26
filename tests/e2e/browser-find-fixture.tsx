import {createRoot} from 'react-dom/client';
import {DesktopProvider} from '../../apps/web/src/desktop-context';
import {DesktopBrowserDock} from '../../apps/web/src/DesktopBrowser';
import type {DesktopBridge,DesktopBrowserCommand,DesktopContext,DesktopState} from '../../packages/desktop-contract';

declare global {interface Window {findCalls:DesktopBrowserCommand[];pushFindState:(state:DesktopState)=>void}}
window.findCalls=[];
let emit:(state:DesktopState)=>void=()=>{};
window.pushFindState=state=>emit(state);
const stateBase={url:'https://reading.example/page',title:'Synthetic reading page',canGoBack:true,canGoForward:false,loading:false};
const bridge={
 browser:async(command:DesktopBrowserCommand)=>{
  window.findCalls.push(command);
  if(command.type==='find-open')emit({windows:[],dockedBrowser:{browserId:'owned-browser',state:{...stateBase,find:{open:true,openRequest:1,query:'',ordinal:0,matches:0,searching:false}}}});
 },
 onState:(listener:(state:DesktopState)=>void)=>{emit=listener;return()=>{emit=()=>{};};},
 onCloseRequested:()=>()=>{},
} as unknown as DesktopBridge;
const context={windowId:'main-window',surface:{kind:'main'},windows:[],dockedBrowser:{browserId:'owned-browser',state:stateBase}} as DesktopContext;
createRoot(document.getElementById('root')!).render(<DesktopProvider bridge={bridge} context={context}><DesktopBrowserDock/></DesktopProvider>);
