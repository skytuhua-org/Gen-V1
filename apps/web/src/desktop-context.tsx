import {createContext,useCallback,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import type {DesktopBridge,DesktopContext,DesktopState} from '../../../packages/desktop-contract/index';
import {prepareEditorHandoff,registerEditorHandoff} from './editor-handoff';
import {createAccountLoginMonitor} from './account-login-monitor';
import {notifyAccountAuthChanged} from './account-api';
import type {AccountLoginFlow} from '../../../packages/contracts/authentication';
import './native-chrome.css';

declare global {interface Window {harnessDesktop?:DesktopBridge}}
type DesktopValue=DesktopState&{bridge:DesktopBridge;context:DesktopContext;state:DesktopState;closing:boolean}&Pick<ReturnType<typeof createAccountLoginMonitor>,never>&{flows:Record<string,AccountLoginFlow>;signIn:ReturnType<typeof createAccountLoginMonitor>['start'];cancelSignIn:ReturnType<typeof createAccountLoginMonitor>['cancel'];recoverSignIn:()=>Promise<unknown>};
const Context=createContext<DesktopValue|null>(null);
export const useDesktop=()=>useContext(Context);
export function useDesktopCloseGuard(key:string,guard:()=>Promise<void>){const latest=useRef(guard);latest.current=guard;useEffect(()=>registerEditorHandoff(key,()=>latest.current()),[key]);}
export function useDesktopReady(ready:boolean){const desktop=useDesktop();useEffect(()=>{if(ready&&desktop)void desktop.bridge.ready().catch(()=>{});},[ready,desktop?.bridge]);}
export function DesktopProvider({bridge,context,children}:{bridge:DesktopBridge;context:DesktopContext;children:ReactNode}){
 const [flows,setFlows]=useState<Record<string,AccountLoginFlow>>({}),loginMonitor=useRef<ReturnType<typeof createAccountLoginMonitor>|null>(null);
 useEffect(()=>{setFlows({});const monitor=createAccountLoginMonitor(bridge,setFlows,notifyAccountAuthChanged);loginMonitor.current=monitor;void monitor.recover().catch(()=>{});return()=>{monitor.close();if(loginMonitor.current===monitor)loginMonitor.current=null;};},[bridge,context.windowId]);
 const signIn=useCallback((...args:Parameters<ReturnType<typeof createAccountLoginMonitor>['start']>)=>{if(!loginMonitor.current)return Promise.reject(Error('Sign-in is unavailable in this window.'));return loginMonitor.current.start(...args);},[]);
 const cancelSignIn=useCallback((id:string)=>{if(!loginMonitor.current)return Promise.reject(Error('Sign-in is unavailable in this window.'));return loginMonitor.current.cancel(id);},[]);
 const recoverSignIn=useCallback(()=>loginMonitor.current?.recover()??Promise.resolve(null),[]);
 useLayoutEffect(()=>{if(!context.nativeTitleBar)return;document.documentElement.dataset.nativeTitlebar='true';const sync=()=>{const theme=document.documentElement.dataset.theme;if(theme==='light'||theme==='dark')void bridge.setTheme?.(theme).catch(()=>{});};const observer=new MutationObserver(sync);observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});sync();return()=>{observer.disconnect();delete document.documentElement.dataset.nativeTitlebar;};},[bridge,context.nativeTitleBar]);
 const [state,setState]=useState<DesktopState>(context),[closing,setClosing]=useState(false);
 useEffect(()=>bridge.onState(value=>{if(value.closeCancelled)setClosing(false);setState(value);}),[bridge]);
 useEffect(()=>bridge.onCloseRequested(async()=>{setClosing(true);try{await prepareEditorHandoff();return true;}catch{setClosing(false);return false;}}),[bridge]);
 const value=useMemo(()=>({...state,bridge,context,state,closing,flows,signIn,cancelSignIn,recoverSignIn}),[bridge,context,state,closing,flows,signIn,cancelSignIn,recoverSignIn]);
 return <Context value={value}>{children}</Context>;
}
