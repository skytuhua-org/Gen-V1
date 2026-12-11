const preamble=`
import React,{useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
import {ShellSidebar} from './apps/web/src/ShellSidebar';
import {DesktopProvider} from './apps/web/src/desktop-context';
import {WorkspaceProvider} from './apps/web/src/workspace-context';
import {DEFAULT_PREFERENCES} from './packages/contracts/preferences';
const context={windowId:'main',surface:{kind:'main'},windows:[],update:{state:'idle',message:'Up to date'}};
const bridge={onState:()=>()=>{},onCloseRequested:()=>()=>{},update:async()=>context.update};
`;

/**
 * Builds the esbuild fixture source shared by the ShellSidebar browser tests:
 * the uniform imports, desktop/workspace provider shell and render call, with
 * the per-test declarations (threads, spies), extra Fixture state, and the
 * ShellSidebar prop wiring supplied by each test.
 */
export const sidebarFixtureSource=(declarations:string,fixtureState:string,sidebarProps:string,shellAttrs:string='',shellPrefix:string='')=>`${preamble}
${declarations}
function Fixture(){
 const elementRef=useRef(null),searchRef=useRef(null),[collapsed,setCollapsed]=useState(false);
 ${fixtureState}
 const provider={activeArtifactId:null,requestOpenArtifact:()=>{},closeArtifact:()=>{},rightPanelOpen:false,activeTab:'artifact',setActiveTab:()=>{}};
 return <DesktopProvider bridge={bridge} context={context}><WorkspaceProvider value={provider}><div className="app-shell" data-theme="dark"${shellAttrs}>${shellPrefix}<ShellSidebar elementRef={elementRef} searchRef={searchRef} mobile={false} open ${sidebarProps}/></div></WorkspaceProvider></DesktopProvider>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
`;
