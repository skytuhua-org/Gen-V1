import {app,BrowserWindow,WebContentsView,globalShortcut,ipcMain,session,screen,dialog,Menu,Tray,nativeImage,powerMonitor,powerSaveBlocker,shell,type IpcMainInvokeEvent,type Session} from 'electron';
import {spawn,type ChildProcess} from 'node:child_process';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFile,writeFile,mkdir,rename,stat,lstat,unlink} from 'node:fs/promises';
import {mkdirSync,existsSync,writeSync} from 'node:fs';
import {createRequire} from 'node:module';
import {GITHUB_DEVICE_URL,githubDeviceAllowed} from './github-device-policy.ts';
import {createDesktopUpdater,type DesktopUpdater,type DesktopUpdateDriver,type UpdateStatus} from './updater.ts';
import {checkInstalledCompatibility} from '../../packages/plugins/installation.ts';
import {bindBrowserNavigationFence,createControlBridge,loadWindowsWindowBridge,type BridgeBrowser} from './control-bridge.ts';
import {resolve,join,dirname} from 'node:path';
import {resolveDataDir,resolvePluginDir} from '../../packages/host-environment/index.ts';
import {fileURLToPath} from 'node:url';
import {DESKTOP_CHANNELS as channels,desktopId,desktopSurfaceKey,parseDesktopSurface,parseDesktopLayout,parseDesktopProjectPathRequest,parseDesktopLoginItemChange,parseDesktopWindowControl,parseDesktopSettingsExportRequest,type DesktopLayout,type DesktopLayoutEntry,type DesktopSurface,type DesktopWindowInfo,type DesktopContext,type DesktopState,type DesktopBrowserState,type DesktopPowerState,type DesktopSpellcheckState,type QuickAskConfig,type DesktopBrowserBookmark} from '../../packages/desktop-contract/index.ts';

import {createLoginItem,LOGIN_ITEM_ARG} from './login-item.ts';
import {runProjectPath} from './project-path.ts';
import {allowRemoteBrowserUrl,clampDesktopBounds,pluginDesktopChannelAllowed,externalLinkUrl,pluginDesktopRequiresGrant,nativeTitlebarOptions,nativeTitlebarTheme,needsEditorHandoff,desktopSurfaceAllowed,isTrustedDesktopSender,parseBrowserCommand,remoteBrowserUrl,surfaceSize,trustedDesktopUrl,trustedDesktopSubframe,type DesktopBounds} from './window-policy.ts';
import {buildSpellcheckMenuTemplate,parseSpellcheckState,resolveAppliedSpellcheckLanguages,spellcheckLanguagesInfo} from './spellcheck.ts';
import {createBrowserProxy,type BrowserProxy} from './browser-proxy.ts';
import {createBackendRestartSupervisor,createBackendStderrTail,createStartupOutputCapture,finishBackendStartup,nodeSidecarArguments,startupErrorDiagnostic,terminateBackendProcess,waitForBackendReady,writeStartupDiagnostic,type StartupDiagnostic,type StartupObservation} from './backend-policy.ts';
import {releaseOwnedBrowsers,detachOwnedBrowser} from './browser-lifecycle.ts';
import {addBookmark,BOOKMARK_LIMIT,BOOKMARK_STORE_MAX_BYTES,normalizeBookmarkUrl,parseBookmarkStore,removeBookmark,restoreBookmark,serializeBookmarkStore,updateBookmark} from './browser-bookmarks.ts';
import {ensureMainDockedBrowser} from './docked-browser.ts';
import {nativeBrowserBounds,nativeBrowserPreviewBounds} from './browser-bounds.ts';
import {createBrowserFind,type BrowserFindController} from './browser-find.ts';
import {nextZoom,parseSavedZoom,zoomCommandFor,type ZoomCommand} from './app-zoom.ts';
import {launchDesktopSignIn,parseDesktopSignInTarget,teardownOrphanedSignIn} from './auth-launcher.ts';
import {captureDesktopPlacement,createNormalBounds,parseDesktopPlacement,placeOnDesktopDisplay,restoreDesktopPlacement,retainDesktopPlacement,type DesktopDisplay,type DesktopPlacement} from './display-layout.ts';
import {isConnectionProviderId,type ConnectionProviderId} from '../../packages/contracts/connections.ts';
import {PERSONAL_INSTRUCTIONS_CHANNEL} from '../../packages/desktop-contract/index.ts';
import {createAccountLoginFlows} from './account-login.ts';
import {workspaceEvents} from './workspace-events.ts';
import {createPowerKeeper} from './power-keeper.ts';
import {applyNativeLayout,requestNativeClose,type NativeCloseOwner} from './layout-transaction.ts';
import {createPersistenceQueue,reconcileSavedWindows} from './persistence.ts';
import {createTerminalOutputSaver} from './terminal-output-save.ts';
import {createMemoryExportDownloads} from './memory-export.ts';
import {createSettingsExportDownloads} from './settings-export.ts';
import {createPatchSaveDownloads} from './patch-save.ts';
import {createThreadExportDownloads} from './thread-export.ts';
import {parseOpenProjectArgs} from './open-project-args.ts';
import {createOpenProjectDelivery} from './open-project-delivery.ts';
import {createExplorerIntegration} from './explorer-integration.ts';
import {createAttentionPopups,attentionPopupHtml,type AttentionPopupAction,type AttentionPopupWindow} from './attention-popups.ts';
import {createQuickAskHost,quickAskConfigValid,quickAskContextValid,clampQuickAskHeight,type QuickAskWindow} from './quick-ask.ts';
import {readBoundFile} from '../../packages/core/file-access.ts';
import {attentionDeliverySchema} from '../../packages/contracts/attention.ts';
const trayMark16='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAABmUlEQVR4nKRSz0sCURD+3u6akmRdRAgUuiXUKahrlw5C0Sm69yd0SkQRMqVLPy7RLSI6CUGIdO5Q0CEIL0UgHYoK8pBEWbnta976Vnd1LaIPhjc7876Zb+atgn9C+ykZn+HD4swV2FW3O6w9kJjlYcaxBgNTlO03gxxV8otcwdLKIbt1LZCe5Fo9gEUip+jT36XhK1kyU8AGUblzBD8ibeQvskvpR8lUshqpOLPIAorZfY736Ar2beRd3UAwU2CjwoRPUrOagQka4bRjBLEstdXtpe5DeDXPqk71nNk7W9CkjAFb7MROFkv16PDIIs1L1V48rOdZzSxgAM9qq4DPIdHAMY031N7ZX8MCHTvmDrxjuKbjTeaiYif4BYqCO6melpimPsCezIX0d2ylYzyAxuTbpHyT3FJLFi6IeNNwJeIxHlQ1lMntkyG3ZxSoaEJlgVWaCgRyR+yJVpSyqRSEEWnNFdE7JC2yQ4GFxDQfZwx5ciOOBEeZyPPLRXZuD3cUgLkTrnyWEFI/MGjO4sV99gCPbv+Ba4G/4BsAAP//kHXAcgAAAAZJREFUAwCek3yWjk772wAAAABJRU5ErkJggg==';
const trayMark32='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAC/ElEQVR4nOxXS0hVURRd574rKQ3sQwZSg2gifSBNfA2sIAcN1KcEr1kTIYsahIMgPw9uPLWgSRRBRZATR0HlLx2FRT8zHFTD7KeUEUKBqdXz7tYVBO9757zu85OTFlzOuefus/c6+5y997kWVhgWVhgrTsBGhnAcsWZeIMzuFlch3xuzBJ/YvAsVY8BxlJuJPhVUMFYlO8XFSXYP8dlgEPvK57aycCXeoV4hAP5KoLFCSrlPZ0ShHBlACXroivMt3epRWrl0H2OVsp2G+yDYhIVhxFY44HSqNyYB4yFsjEixCB4vwriHzQnqiJXLbmRCoC4qOXThdfonF4uEAJMJCz9M37VRsHoaN9kUwqx1gHv3gHs8ZFnedqMILvaRcDhJ7ombhci5O2rcpCrlDNRXybaQi5fshjTyE7RWF+9WN3TKmirkKDVeYjebbbu9CjXOLfULaZBCoKlSrrI5liLJ1diCI06Peos0qK+UArp1T7xLtSEAfARqayUr7zNG2N2okT3e3KWuYYnhOwN5YygzGP/2PYE2LAN8UcBMt8sg13+5V/3EMsDnAaWwRiul0A8DYhEpZLJaj6AGBe/nJyY7ydC0F7gpEI4b4AouMDLKEBAJMLkBpXPvvi1gHRvTTeIKTVuzEPiSkp1kSEuAK1wyAtxmHwGfB1jfn9LdvzXzShoiklE1NIH1ZdRIoLVTfREL9zXzLMtFu5dksEjQm1NGArMCwEX9TOQyNw/Optt5yMpGdcLFOu/h6k5xaAImCKITOXCS7KWCpbiPTA/CrGiA1B9y8pDrgk5DEYNnf0ox8hvqYHquTh7XVsMsoIbhMshuPvTawiQR9iKWh0obuUmEh0MWTuhVGdBQLjtYavvZDZxkDBhnXQ0331XDuo/GG1Frj3otM/BuMs+wcDwPCYpMxtMS8NByT32ws7m3gjhfM6kFk5zjcO7es93qYzrBwNfypmrZihmcZvcwn7UGsdlruZ1As9OrRoPoDUxgDtGohAqmUIJ//WOyXPj/c/oHAAD//863s6QAAAAGSURBVAMAQjrrdqpvZbAAAAAASUVORK5CYII=';
const DESKTOP_STATE_MAX_BYTES=128*1024;
const persistence=createPersistenceQueue();

interface BrowserRecord {id:string;view:WebContentsView;state:DesktopBrowserState;owner?:WindowRecord;generation:number;navigationGeneration:number;networkReady:Promise<void>;find:BrowserFindController;lastCssBounds?:{x:number;y:number;width:number;height:number}}
interface WindowRecord extends NativeCloseOwner {zoomPassthrough?:boolean;id:string;surface:DesktopSurface;window:BrowserWindow;url:string;ready:boolean;settled:boolean;visible:boolean;launchHidden?:boolean;trayRestorePending?:boolean;browserOverlay?:boolean;normalBounds:ReturnType<typeof createNormalBounds>;placement?:DesktopPlacement;appliedBounds?:DesktopBounds;monitorRescued?:boolean;recoveries?:number;resolveReady:(value:DesktopWindowInfo)=>void;rejectReady:(error:Error)=>void;readyPromise:Promise<DesktopWindowInfo>;readyTimer:ReturnType<typeof setTimeout>;browser?:BrowserRecord;dockedBrowser?:BrowserRecord}
interface SavedWindow {surface:DesktopSurface;bounds:DesktopBounds;placement?:DesktopPlacement;open:boolean;visible?:boolean;alwaysOnTop?:boolean;dockedBrowserId?:string}
const windows=new Map<string,WindowRecord>(),browsers=new Map<string,BrowserRecord>();
const testData=process.env.HARNESS_DESKTOP_TEST_DATA_DIR;
const startupStarted=Date.now();let startupSettled=false;
function startupDiagnostic(stage:StartupDiagnostic['stage'],error:StartupDiagnostic['error']=null,output?:StartupDiagnostic['output']){
 try{if(!testData||startupSettled)return;
 writeStartupDiagnostic(line=>{writeSync(2,line);},{stage,elapsedMs:Math.max(0,Date.now()-startupStarted),error,...(output?{output}:{})});}catch{/* The startup diagnostic sink itself may be unavailable this early. */}
}
const observeStartup=(value:StartupObservation)=>startupDiagnostic(value.stage,value.error);
app.setName('Gen V1');
const profileRoot=testData?resolve(testData,'desktop-profile'):join(app.getPath('appData'),'GenerativeHarnessDesktop');mkdirSync(profileRoot,{recursive:true});mkdirSync(join(profileRoot,'session'),{recursive:true});app.setPath('userData',profileRoot);app.setPath('sessionData',join(profileRoot,'session'));
app.commandLine.appendSwitch('disable-quic');app.commandLine.appendSwitch('disable-features','WebTransport,DirectSockets');
const stateFile=join(app.getPath('userData'),'desktop-windows.json');
// #3702: a blocked sign-in survives shutdown as durable hold metadata so the
// next launch re-publishes the guard instead of forgetting unconfirmed native
// teardown. The record carries no credentials, content or private paths.
const signInHoldFile=join(app.getPath('userData'),'signin-hold.json');
async function writeSignInHold(flow:{id:string;providerId:string;state:string;accountId?:string|null}):Promise<void>{
 await mkdir(dirname(signInHoldFile),{recursive:true});
 await writeFile(signInHoldFile,JSON.stringify({version:1,flowId:flow.id,providerId:flow.providerId,accountId:flow.accountId??null,state:flow.state,recordedAt:new Date().toISOString()}),{encoding:'utf8',mode:0o600});
}
async function clearSignInHold():Promise<void>{try{await unlink(signInHoldFile);}catch{/* An absent hold record needs no clearing. */}}
async function restoreSignInHold():Promise<void>{
 let raw:unknown;
 try{raw=JSON.parse((await readFile(signInHoldFile,'utf8')));}catch{return;}
 const hold=raw as {version?:unknown;flowId?:unknown;providerId?:unknown;accountId?:unknown;state?:unknown}|null;
 if(!hold||hold.version!==1||!desktopId(hold.flowId)||!isConnectionProviderId(hold.providerId)||hold.state!=='blocked')return;
 // The account target is part of the guard: a hold recorded for an
 // account-scoped sign-in must be restored against the same account, never
 // the legacy/null target, or cancellation stops guarding the account whose
 // native teardown is unconfirmed.
 // Version-1 writes always include the accountId key explicitly. Its absence
 // is malformed evidence, not a legacy target: fail closed rather than
 // retargeting an account-scoped guard onto the legacy/null flow.
 if(!Object.hasOwn(hold,'accountId'))return;
 if(hold.accountId!==null&&hold.accountId!==undefined&&typeof hold.accountId!=='string')return;
 if(typeof hold.accountId==='string'&&(hold.accountId.length===0||hold.accountId.length>256))return;
 try{
  signInFlows.adoptHeld({id:hold.flowId,providerId:hold.providerId,accountId:typeof hold.accountId==='string'?hold.accountId:null,state:'blocked',startedAt:new Date().toISOString(),updatedAt:new Date().toISOString(),message:'Native shutdown was not confirmed before the last shutdown.'});
 }catch{/* An active flow already owns sign-in custody. */}
}
const bookmarkFile=join(app.getPath('userData'),'browser-bookmarks.json');
let bookmarks:DesktopBrowserBookmark[]=[],bookmarkRevision=0,bookmarkNotice:string|undefined;
let saved:SavedWindow[]=[],saveTimer:ReturnType<typeof setTimeout>|undefined,backend:ChildProcess|undefined,backendOrigin='',backendError:string|undefined,launchToken='',quitting=false,quitPending=false;
let updater:DesktopUpdater|undefined,osSessionEnding=false,restartForUpdate=false;
let updateStatus:UpdateStatus={state:'unavailable',message:'Install Gen to receive automatic updates.'};
let appZoom=1,zoomSequence=0;
let startup:BrowserWindow|undefined,startupTimer:ReturnType<typeof setTimeout>|undefined;
let proxyPromise:Promise<BrowserProxy>|undefined;
let handoffQueue:Promise<unknown>=Promise.resolve();
let workspaceRelay:ReturnType<typeof workspaceEvents>|undefined;
const openProjectDelivery=createOpenProjectDelivery(()=>backendOrigin!==''&&backend!==undefined&&backend.exitCode===null&&backend.signalCode===null);
function mainWindowRecord():WindowRecord|undefined{return [...windows.values()].find(record=>record.surface.kind==='main'&&!record.window.isDestroyed());}
function deliverOpenProject(){
 if(quitting||quitPending)return;
 const main=mainWindowRecord();if(!main)return;
 const envelope=openProjectDelivery.deliver();if(!envelope)return;
 if(main.ready){if(!main.visible||main.window.isMinimized()){main.visible=true;if(main.window.isMinimized())main.window.restore();main.window.show();remember(main);broadcast();}main.window.focus();}
 try{main.window.webContents.send(channels.openProject,envelope);}catch{/* A closing renderer resets readiness via its 'closed' hook. */}
}
function queueOpenProjectArgv(argv:readonly string[]){
 const request=parseOpenProjectArgs(argv);
 if(request.kind==='none')return;
 if(request.kind==='invalid'){process.stderr.write('Open in Gen V1 request rejected: '+request.reason.slice(0,200)+'\n');return;}
 openProjectDelivery.enqueue(request.path);deliverOpenProject();
}
let attentionPopups:ReturnType<typeof createAttentionPopups>|undefined,attentionNative:BrowserWindow|undefined,attentionUrl='',attentionAction:((action:AttentionPopupAction)=>void|Promise<void>)|undefined;
const invalidHostLayoutMessage='The saved host workspace layout is invalid. The local backup is retained.';
let tray:Tray|undefined,hostLayout:DesktopLayout|undefined,layoutError:string|undefined,restoringLayout=true,layoutWriteError:string|undefined,hostLayoutInvalid=false,layoutRestoreFailed=false;
let startHiddenAtLogin=false,hiddenLaunch=false;
let powerKeeper:ReturnType<typeof createPowerKeeper>|undefined,powerState:DesktopPowerState={state:'off'};
function trayTooltip(){return 'Gen V1 — '+(powerState.state==='holding'?'keeping the PC awake':'tasks keep running when windows are hidden');}
const loginItem=createLoginItem({isPackaged:app.isPackaged,platform:process.platform,execPath:process.execPath,getLoginItemSettings:options=>app.getLoginItemSettings(options),setLoginItemSettings:settings=>app.setLoginItemSettings(settings),openExternal:url=>shell.openExternal(url)},{available:process.platform==='win32'&&app.isPackaged&&!testData,readHidden:()=>startHiddenAtLogin,writeHidden:value=>{startHiddenAtLogin=value;persist();}});
function handoff<T>(action:()=>Promise<T>):Promise<T>{const next=handoffQueue.catch(()=>{}).then(action);handoffQueue=next;return next;}
const root=resolve(process.env.HARNESS_DESKTOP_HOST_ROOT??(app.isPackaged?join(process.resourcesPath,'host'):join(dirname(fileURLToPath(import.meta.url)),'../..')));
const nodePath=resolve(process.env.HARNESS_DESKTOP_NODE_PATH??join(process.resourcesPath,'node','node.exe'));
const backendDataDir=resolve(testData?join(testData,'host'):resolveDataDir(process.env,app.getPath('home')));
const signInFlows=createAccountLoginFlows((provider,accountId,signal)=>launchDesktopSignIn({nodePath,hostRoot:root,dataDir:backendDataDir,provider,...(accountId?{accountId}:{}),signal}),{teardownOrphaned:(provider,accountId)=>teardownOrphanedSignIn({dataDir:backendDataDir,provider,accountId})});
async function beginSignIn(provider:ConnectionProviderId='openai',accountId?:string){
 if(quitting||quitPending)throw Error('The application is closing.');
 return signInFlows.start(provider,accountId??null);
}
const preload=join(dirname(fileURLToPath(import.meta.url)),'preload.cjs');
const backendPort=Number(process.env.HARNESS_DESKTOP_PORT??4317),widgetPort=Number(process.env.HARNESS_DESKTOP_WIDGET_PORT??4318);
function workAreas(){return screen.getAllDisplays().map(display=>display.workArea);}
function displays():DesktopDisplay[]{const primary=screen.getPrimaryDisplay(),all=screen.getAllDisplays();return (all.length?all:[primary]).map(display=>({id:String(display.id),workArea:display.workArea,label:display.label,scaleFactor:display.scaleFactor,primary:display.id===primary.id}));}
function info(record:WindowRecord):DesktopWindowInfo{return {id:record.id,surface:record.surface,ready:record.ready,minimized:record.window.isMinimized(),visible:record.visible,alwaysOnTop:record.window.isAlwaysOnTop(),bounds:record.window.getNormalBounds(),displayId:record.placement?.displayId};}
function persistedVisible(record:WindowRecord){return record.launchHidden?saved.find(entry=>desktopSurfaceKey(entry.surface)===desktopSurfaceKey(record.surface))?.visible!==false:record.visible;}
function captureLayout():DesktopLayout{return {version:1,windows:[...windows.values()].filter(record=>!record.window.isDestroyed()&&record.surface.kind!=='quick-ask').map(record=>({surface:record.surface,bounds:record.normalBounds.read(),visible:persistedVisible(record),alwaysOnTop:record.window.isAlwaysOnTop(),...(record.dockedBrowser?{dockedBrowserId:record.dockedBrowser.id}:{}),...(record.placement?{displayId:record.placement.displayId,placement:record.placement}:{})}))};}
function snapshot(record:WindowRecord):DesktopState{return {windows:[...windows.values()].filter(entry=>entry.surface.kind!=='quick-ask').map(info),...(record.browser?{browser:record.browser.state}:{}),...(record.dockedBrowser?{dockedBrowser:{browserId:record.dockedBrowser.id,state:record.dockedBrowser.state}}:{}),...(record.surface.kind==='main'||record.surface.kind==='browser'?{browserBookmarks:{revision:bookmarkRevision,items:bookmarks,limit:BOOKMARK_LIMIT,...(bookmarkNotice?{notice:bookmarkNotice}:{})}}:{}),...(backendError?{backendError}:{}),...(layoutError?{layoutError}:{}),update:updateStatus,nativeTitleBar:process.platform==='win32',appZoom:{factor:appZoom,sequence:zoomSequence},power:powerState};}
function broadcast(focusSurface?:DesktopSurface,zoomOrigin?:string){
 for(const record of windows.values()){
  if(record.window.isDestroyed())continue;
  const state={...snapshot(record),...(zoomOrigin?{appZoom:{factor:appZoom,sequence:zoomSequence,origin:zoomOrigin}}:{}),...(record.surface.kind==='main'&&focusSurface?{focusSurface}:{})};
  try{record.window.webContents.send(channels.state,state);}
  catch{/* Renderer disposal must not interrupt other live windows' updates. */}
 }
}
function cancelClose(record:WindowRecord){if(!record.window.isDestroyed())record.window.webContents.send(channels.state,{...snapshot(record),closeCancelled:true});}
function context(record:WindowRecord):DesktopContext{return {...snapshot(record),windowId:record.id,surface:record.surface};}
function authorize(event:IpcMainInvokeEvent):WindowRecord {
 const record=[...windows.values()].find(entry=>entry.window.webContents.id===event.sender.id);
 if(!record||record.window.isDestroyed()||!isTrustedDesktopSender({id:record.window.webContents.id,url:record.url},{id:event.sender.id,url:event.senderFrame?.url??'',mainFrame:event.senderFrame===event.sender.mainFrame})||event.sender.getURL()!==record.url)throw Error('Desktop request denied');
 return record;
}
function persist(){
 if(quitPending||quitting)return;
 clearTimeout(saveTimer);saveTimer=setTimeout(()=>{void persistence.enqueue(async()=>{await mkdir(dirname(stateFile),{recursive:true});await writeFile(stateFile,JSON.stringify({version:1,startHiddenAtLogin,appZoom,windows:saved.slice(-24)}),{encoding:'utf8',mode:0o600});if(!restoringLayout&&!hostLayoutInvalid&&!layoutRestoreFailed&&(!layoutError||layoutError===layoutWriteError)){await backendRequest('harness.layout.save',{layout:captureLayout()});const resolved=layoutWriteError;if(resolved){layoutWriteError=undefined;if(layoutError===resolved)layoutError=undefined;broadcast();}}}).catch(error=>{layoutError=layoutWriteError='Workspace layout could not be saved: '+String(error instanceof Error?error.message:error).slice(0,300);broadcast();});},180);
}
function remember(record:WindowRecord,open=true){if(record.window.isDestroyed()||record.surface.kind==='quick-ask')return;
 const normal=!record.window.isMaximized()&&!record.window.isMinimized()&&!record.window.isFullScreen();
 // Windows/macOS provide manual intent events. Other platforms retain their
 // normal-state geometry fallback; passive Windows frame reports never persist.
 record.normalBounds.observe(record.window.getNormalBounds(),{manual:process.platform!=='win32'&&process.platform!=='darwin',normal});
 const key=desktopSurfaceKey(record.surface),bounds=record.normalBounds.read(),all=displays();
 // Windows can move a native window before Electron emits display-removed.
 // Preserve its destination until our rescue has established a new baseline.
 const awaitingRescue=record.placement&&!all.some(display=>display.id===record.placement!.displayId)&&!record.monitorRescued;
 if(!awaitingRescue)record.placement=retainDesktopPlacement(bounds,record.placement,record.appliedBounds,all);
 if(record.placement&&all.some(display=>display.id===record.placement!.displayId))record.monitorRescued=false;
 const value={surface:record.surface,bounds,placement:record.placement,open,visible:persistedVisible(record),alwaysOnTop:record.window.isAlwaysOnTop(),...(record.dockedBrowser?{dockedBrowserId:record.dockedBrowser.id}:{})};saved=[...saved.filter(entry=>desktopSurfaceKey(entry.surface)!==key),value];if(saved.length>24){const live=new Set([...windows.values()].map(item=>desktopSurfaceKey(item.surface)));saved=[...saved.filter(entry=>live.has(desktopSurfaceKey(entry.surface))),...saved.filter(entry=>!live.has(desktopSurfaceKey(entry.surface)))].slice(0,24);}persist();}
function writeBookmarks(change:()=>DesktopBrowserBookmark[]):Promise<void>{
 return persistence.enqueue(async()=>{
  const next=change(),body=serializeBookmarkStore(next);
  if(Buffer.byteLength(body,'utf8')>BOOKMARK_STORE_MAX_BYTES)throw Error('The bookmark storage limit is reached. Remove a saved page first.');
  try{await mkdir(dirname(bookmarkFile),{recursive:true});const tmp=bookmarkFile+'.tmp';await writeFile(tmp,body,{encoding:'utf8',mode:0o600});await rename(tmp,bookmarkFile);}
  catch{bookmarkNotice='Bookmarks could not be saved to this device.';broadcast();throw Error(bookmarkNotice);}
  bookmarks=next;bookmarkRevision++;broadcast();
 });
}
async function loadBookmarks(){
 if(!existsSync(bookmarkFile))return;
 try{
  if((await stat(bookmarkFile)).size>BOOKMARK_STORE_MAX_BYTES)throw Error('oversize');
  const text=await readFile(bookmarkFile,'utf8');if(Buffer.byteLength(text,'utf8')>BOOKMARK_STORE_MAX_BYTES)throw Error('oversize');
  const parsed=parseBookmarkStore(text);
  if('invalid' in parsed)throw Error('invalid');
  bookmarks=parsed.items;
  if(parsed.dropped)bookmarkNotice=(parsed.dropped===1?'1 saved bookmark':String(parsed.dropped)+' saved bookmarks')+' could not be read and were removed.';
 }catch{
  try{await rename(bookmarkFile,bookmarkFile.replace(/\.json$/,'.invalid-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json'));}catch{}
  bookmarkNotice='Saved bookmarks could not be read. The old file was kept as a backup.';
 }
}
async function loadSaved(){try{const bytes=(await readBoundFile(stateFile,DESKTOP_STATE_MAX_BYTES)).toString('utf8');const raw=JSON.parse(bytes);if(raw.version!==1||!Array.isArray(raw.windows)||raw.windows.length>24)return;startHiddenAtLogin=raw.startHiddenAtLogin===true;appZoom=parseSavedZoom(raw.appZoom);for(const entry of raw.windows){try{const surface=parseDesktopSurface(entry.surface);if(!desktopSurfaceAllowed(surface))continue;if(entry.bounds&&typeof entry.bounds==='object')saved.push({surface,bounds:clampDesktopBounds(entry.bounds,workAreas(),surfaceSize(surface)),placement:parseDesktopPlacement(entry.placement),open:entry.open===true,visible:entry.visible!==false,alwaysOnTop:entry.alwaysOnTop===true,...(surface.kind==='main'&&desktopId(entry.dockedBrowserId)?{dockedBrowserId:entry.dockedBrowserId}:{})});}catch{/* A malformed window entry is skipped. */}}}catch{/* A missing or corrupt state file just yields no saved layout. */}}
function applyPlacement(record:WindowRecord,bounds:DesktopBounds,preferred=record.placement){if(record.window.isDestroyed())return;record.placement=preferred;record.appliedBounds=bounds;record.normalBounds.apply(bounds);record.window.setBounds(bounds);remember(record);}
function resetWindowPosition(record:WindowRecord){const all=displays(),current=captureDesktopPlacement(record.window.getBounds(),all),target=all.find(display=>display.id===current.displayId)!;const bounds=placeOnDesktopDisplay(surfaceSize(record.surface),target);applyPlacement(record,bounds,captureDesktopPlacement(bounds,all));}
function focusedRecord(){const focused=BrowserWindow.getFocusedWindow();return [...windows.values()].find(record=>record.window===focused);}
function moveWindowToDisplay(record:WindowRecord,id:string){const all=displays(),target=all.find(display=>display.id===id);if(!target)return;const bounds=placeOnDesktopDisplay(record.normalBounds.read(),target);applyPlacement(record,bounds,captureDesktopPlacement(bounds,all));}
function moveToAdjacentDisplay(offset:number){const record=focusedRecord(),all=displays();if(!record||all.length<2)return;const current=captureDesktopPlacement(record.window.getBounds(),all),index=all.findIndex(display=>display.id===current.displayId);moveWindowToDisplay(record,all[(index+offset+all.length)%all.length].id);}
function setAppZoom(factor:number,origin?:WindowRecord){
 zoomSequence++;
 if(factor!==appZoom){
  appZoom=factor;
  for(const record of windows.values()){
   if(record.window.isDestroyed())continue;
   record.window.webContents.setZoomFactor(factor);
   const docked=record.dockedBrowser;
   if(docked?.lastCssBounds)try{docked.view.setBounds(nativeBrowserBounds(docked.lastCssBounds,record.window.getContentSize(),factor));}catch{try{docked.view.setBounds({x:0,y:0,width:0,height:0});}catch{}}
   if(record.browser&&!record.browser.view.webContents.isDestroyed())try{if(record.browserOverlay)record.browser.view.setBounds({x:0,y:0,width:0,height:0});else if(record.browser.lastCssBounds)record.browser.view.setBounds(nativeBrowserBounds(record.browser.lastCssBounds,record.window.getContentSize(),factor));else{const [width,height]=record.window.getContentSize(),chrome=Math.round(96*factor);record.browser.view.setBounds({x:0,y:chrome,width,height:Math.max(0,height-chrome)});}}catch{}
  }
 }
 persist();broadcast(undefined,origin?.id);
}
function zoom(command:ZoomCommand,origin?:WindowRecord){setAppZoom(command==='reset'?1:nextZoom(appZoom,command),origin);}
function watchZoomKeys(contents:Electron.WebContents,origin:()=>WindowRecord|undefined){
 contents.on('before-input-event',(event,input)=>{const command=zoomCommandFor({type:input.type,key:input.key,code:input.code,ctrlKey:input.control,metaKey:input.meta,altKey:input.alt,shiftKey:input.shift});if(command&&!origin()?.zoomPassthrough){event.preventDefault();zoom(command,origin());}});
}
function installApplicationMenu(){const all=displays();Menu.setApplicationMenu(Menu.buildFromTemplate([{label:'File',submenu:[{label:'Restore chat',click:()=>{void mainWindow();}},{type:'separator'},{label:'Quit Gen V1',accelerator:'Control+Shift+Q',click:()=>app.quit()}]},{label:'View',submenu:[{label:'Zoom In',accelerator:'CmdOrCtrl+=',registerAccelerator:false,click:()=>zoom('in',focusedRecord())},{label:'Zoom Out',accelerator:'CmdOrCtrl+-',registerAccelerator:false,click:()=>zoom('out',focusedRecord())},{label:'Actual Size',accelerator:'CmdOrCtrl+0',registerAccelerator:false,click:()=>zoom('reset',focusedRecord())}]},{label:'Window',submenu:[{role:'minimize'},{role:'zoom'},{label:'Move to Display',submenu:all.map((display,index)=>({label:(display.label||'Display '+(index+1))+(display.primary?' (Primary)':''),click:()=>{const record=focusedRecord();if(record)moveWindowToDisplay(record,display.id);}}))},{label:'Move to Next Display',accelerator:'Control+Alt+Right',enabled:all.length>1,click:()=>moveToAdjacentDisplay(1)},{label:'Move to Previous Display',accelerator:'Control+Alt+Left',enabled:all.length>1,click:()=>moveToAdjacentDisplay(-1)},{label:'Reset window position',click:()=>{const record=focusedRecord();if(record)resetWindowPosition(record);}}]}]));}
function displayTitle(surface:DesktopSurface){return surface.kind==='plugin'?'Plug-in view':({main:'Gen V1',plan:'Task plan',usage:'Live usage',thread:'Chat',artifact:'Task artifact',agent:'Subagent',navigation:'Projects and threads',workspace:'Workspace',browser:'Browser','quick-ask':'Quick ask'})[surface.kind];}
function browserState(record:BrowserRecord){const contents=record.view.webContents;if(contents.isDestroyed())return;record.state={...record.state,url:(contents.getURL()||'about:blank').slice(0,4096),title:(contents.getTitle()||'Browser').slice(0,500),canGoBack:contents.navigationHistory.canGoBack(),canGoForward:contents.navigationHistory.canGoForward(),loading:contents.isLoading()};broadcast();}
const configuredBrowserSessions=new WeakMap<Session,Promise<void>>();
function secureBrowserSession(value:Session){
 const existing=configuredBrowserSessions.get(value);if(existing)return existing;
 value.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));value.setPermissionCheckHandler(()=>false);value.on('will-download',event=>event.preventDefault());
 value.webRequest.onBeforeRequest((details,callback)=>{
  if(details.url==='about:blank'||details.url.startsWith('data:')||details.url.startsWith('blob:')){callback({cancel:false});return;}
  void allowRemoteBrowserUrl(details.url).then(allow=>callback({cancel:!allow}),()=>callback({cancel:true}));
 });
 const ready=(async()=>{const proxy=await (proxyPromise??=createBrowserProxy());await value.setProxy({mode:'fixed_servers',proxyRules:'http=127.0.0.1:'+proxy.port+';https=127.0.0.1:'+proxy.port,proxyBypassRules:'<-loopback>'});await value.closeAllConnections();})();configuredBrowserSessions.set(value,ready);return ready;
}
const memoryExports=createMemoryExportDownloads();
const terminalOutputSave=createTerminalOutputSaver();
const settingsExports=createSettingsExportDownloads(memoryExports);
const threadExports=createThreadExportDownloads();
const patchSaves=createPatchSaveDownloads();
function secureSessionDownloads(value:Session){memoryExports.guard(value);threadExports.guard(value);patchSaves.guard(value);}
function browserRecord(id:string):BrowserRecord {
 const existing=browsers.get(id);if(existing)return existing;
 if(browsers.size>=12)throw Error('Close a browser before opening another');
 const browserSession=session.fromPartition('persist:harness-browser'),networkReady=secureBrowserSession(browserSession);
 const view=new WebContentsView({webPreferences:{session:browserSession,sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,allowRunningInsecureContent:false,spellcheck:false}});
 view.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
 const record:BrowserRecord={id,view,state:{url:'about:blank',title:'Browser',canGoBack:false,canGoForward:false,loading:false},generation:0,navigationGeneration:0,networkReady,find:undefined as unknown as BrowserFindController};void networkReady.catch(error=>{record.state.error='The isolated browser connection could not start: '+String(error instanceof Error?error.message:error).slice(0,200);broadcast();});browsers.set(id,record);
 record.find=createBrowserFind(view.webContents,()=>!view.webContents.isDestroyed()&&browsers.get(id)===record,next=>{record.state.find=next;broadcast();});
 view.webContents.on('found-in-page',(_event,result)=>record.find.found(result.requestId,{matches:result.matches,activeMatchOrdinal:result.activeMatchOrdinal,finalUpdate:result.finalUpdate}));
 view.webContents.on('before-input-event',(event,input)=>{if(input.type==='keyDown'&&input.key.toLowerCase()==='f'&&(input.control||input.meta)&&!input.alt&&!input.isComposing){event.preventDefault();record.find.open();const owner=record.owner?.window;if(owner&&!owner.isDestroyed())owner.webContents.focus();}});
 view.webContents.setWindowOpenHandler(()=>({action:'deny'}));view.webContents.on('will-attach-webview',event=>event.preventDefault());watchZoomKeys(view.webContents,()=>record.owner);
 view.webContents.on('will-navigate',(event,url)=>{try{remoteBrowserUrl(url);}catch{event.preventDefault();record.state.error='Local, private-network and non-HTTP pages are blocked.';broadcast();}});
 view.webContents.on('will-redirect',(event,url)=>{try{remoteBrowserUrl(url);}catch{event.preventDefault();}});
 bindBrowserNavigationFence(view.webContents,()=>{record.navigationGeneration++;});
 view.webContents.on('did-navigate',()=>{record.find.reset();browserState(record);});view.webContents.on('did-navigate-in-page',()=>{record.find.reset();browserState(record);});view.webContents.on('did-start-loading',()=>browserState(record));view.webContents.on('did-stop-loading',()=>browserState(record));view.webContents.on('page-title-updated',()=>browserState(record));
 view.webContents.on('did-fail-load',(_event,code,description,_url,isMainFrame)=>{if(isMainFrame&&code!==-3){record.state.error=description.slice(0,300);browserState(record);}});
 view.webContents.on('render-process-gone',()=>{record.find.reset();record.state.error='The browser page stopped. Reload it to continue.';record.state.loading=false;broadcast();});
 void view.webContents.loadURL('about:blank');return record;
}
function moveBrowser(browser:BrowserRecord,owner:WindowRecord,docked:boolean){
 const previous=browser.owner;
 browser.find.reset();
 if(previous&&!previous.window.isDestroyed())detachOwnedBrowser(previous,browser,value=>previous.window.contentView.removeChildView(value.view));
 browser.owner=owner;if(docked)owner.dockedBrowser=browser;else owner.browser=browser;
 owner.window.contentView.addChildView(browser.view);const [width,height]=owner.window.getContentSize(),zoomFactor=owner.window.webContents.getZoomFactor(),chrome=Math.round(96*zoomFactor);browser.view.setBounds(docked?{x:Math.max(0,width-520),y:100,width:Math.min(520,width),height:Math.max(0,height-100)}:{x:0,y:chrome,width,height:Math.max(0,height-chrome)});broadcast();
}
function loseBrowserOwner(record:WindowRecord){
 const failures=releaseOwnedBrowsers(record,browsers,browser=>{
  browser.generation++;
  browser.find.reset();
  try{if(!record.window.isDestroyed())record.window.contentView.removeChildView(browser.view);}
  finally{if(!browser.view.webContents.isDestroyed())browser.view.webContents.close({waitForBeforeUnload:false});}
 });
 if(failures)console.warn('Native browser cleanup could not complete for',failures,'view(s).');
}
async function openSurface(raw:unknown,sourceBounds?:DesktopBounds,fromTray=false):Promise<DesktopWindowInfo>{
 if(quitting||quitPending)throw Error('The application is closing.');
 const surface=parseDesktopSurface(raw);if(!desktopSurfaceAllowed(surface))throw Error('This surface belongs to a different workspace authority.');
 if(surface.kind==='plugin'&&(await backendRequest('harness.plugin.validate',{surface})).allowed!==true)throw Error('The plug-in host did not authorize this window.');
 const key=desktopSurfaceKey(surface),existing=[...windows.values()].find(record=>desktopSurfaceKey(record.surface)===key);
 if(existing){delete existing.launchHidden;existing.visible=true;if(existing.window.isMinimized())existing.window.restore();existing.window.show();existing.window.focus();remember(existing);broadcast();return existing.readyPromise;}
 if(windows.size>=24)throw Error('Close a window before opening another');
 if(surface.kind==='browser'&&!browsers.has(surface.browserId)&&browsers.size>=12)throw Error('Close a browser before opening another');
 const size=surfaceSize(surface),previous=saved.find(entry=>desktopSurfaceKey(entry.surface)===key),all=displays(),placement=previous?.placement??(previous?captureDesktopPlacement(previous.bounds,all):undefined),bounds=restoreDesktopPlacement(placement,all,size,sourceBounds),id=randomUUID(),url=trustedUrl(id);
 const native=new BrowserWindow({...bounds,...nativeTitlebarOptions(process.platform),minWidth:Math.min(320,bounds.width),minHeight:Math.min(160,bounds.height),show:false,alwaysOnTop:previous?.alwaysOnTop===true,title:displayTitle(surface),backgroundColor:'#0f0f0f',autoHideMenuBar:true,icon:join(dirname(fileURLToPath(import.meta.url)),'icon.png'),webPreferences:{preload,partition:'persist:harness',sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,allowRunningInsecureContent:false,spellcheck:true}});
 native.on('query-session-end',()=>{osSessionEnding=true;});native.on('session-end',()=>{osSessionEnding=true;});
 native.webContents.once('did-finish-load',()=>{if(!native.isDestroyed())native.webContents.setZoomFactor(appZoom);});watchZoomKeys(native.webContents,()=>record);native.webContents.on('zoom-changed',(_event,direction)=>zoom(direction,record));
 let resolveReady!:(value:DesktopWindowInfo)=>void,rejectReady!:(error:Error)=>void;
 const readyPromise=new Promise<DesktopWindowInfo>((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});void readyPromise.catch(()=>{});
 const record:WindowRecord={id,surface,window:native,url,ready:false,settled:false,visible:fromTray||previous?.visible!==false&&!(hiddenLaunch&&restoringLayout),trayRestorePending:fromTray,launchHidden:hiddenLaunch&&restoringLayout||undefined,normalBounds:createNormalBounds(bounds),placement:placement??captureDesktopPlacement(bounds,all),appliedBounds:bounds,monitorRescued:!!placement&&!all.some(display=>display.id===placement.displayId),resolveReady,rejectReady,readyPromise,readyTimer:setTimeout(()=>{if(record.ready)return;if(surface.kind==='main')startupDiagnostic('main-deadline');record.settled=true;record.rejectReady(Error('The detached window did not become ready. Your original view remains available.'));loseBrowserOwner(record);native.destroy();},20000)};
 windows.set(id,record);broadcast();
 native.webContents.setWindowOpenHandler(()=>({action:'deny'}));native.webContents.on('will-attach-webview',event=>event.preventDefault());
 let restoringLaunchDocument=false;
 const restoreLaunchDocument=(next:string)=>{
  if(restoringLaunchDocument||next!==record.url||next===url||quitting||native.isDestroyed())return;
  restoringLaunchDocument=true;
  // A new document needs the original launch fragment. Use the URL owned
  // by this window and keep fragment navigation within the current document.
  setImmediate(()=>{
   // Starting another navigation inside Electron's commit handler can
   // interfere with the previous navigation completing.
   if(quitting||native.isDestroyed()||record.url!==next||native.webContents.getURL()!==next){restoringLaunchDocument=false;return;}
   record.url=url;
   void native.loadURL(url).catch(error=>{
    restoringLaunchDocument=false;
    if(native.isDestroyed())return;
    if(record.url===url&&native.webContents.getURL()===next)record.url=next;
    if(surface.kind==='main')startupDiagnostic('main-load-failed',startupErrorDiagnostic(error));
   });
  });
 };
 native.webContents.on('will-navigate',(event,next)=>{
  // A reload of the current anchored document remains on the exact owned URL.
  if(next!==url&&next!==record.url)event.preventDefault();
 });
 native.webContents.on('will-redirect',(event,next)=>{if(next!==url)event.preventDefault();});
 native.webContents.on('did-start-navigation',(_event,_next,inPlace,mainFrame)=>{if(surface.kind==='main'&&mainFrame&&!inPlace)openProjectDelivery.rendererNotReady();});
 native.webContents.on('did-navigate-in-page',(_event,next,isMainFrame)=>{
  if(!isMainFrame||next.split('#',1)[0]!==url.split('#',1)[0])return;
  record.url=next;
  if(restoringLaunchDocument&&next===url){
   restoringLaunchDocument=false;
   // Chromium can restore the fragment without creating a new document.
   // Reload only after the canonical fragment has committed.
   setImmediate(()=>{if(!quitting&&!native.isDestroyed()&&native.webContents.getURL()===url)native.webContents.reload();});
  }
 });
 native.webContents.on('did-navigate',(_event,next)=>{
  if(next===url){restoringLaunchDocument=false;record.url=url;}
  else restoreLaunchDocument(next);
 });
 native.webContents.on('will-frame-navigate',event=>{if(!event.isMainFrame&&!trustedDesktopSubframe(event.url,backendOrigin,`http://localhost:${widgetPort}`))event.preventDefault();});
 native.webContents.on('context-menu',(_event,params)=>{const template=buildSpellcheckMenuTemplate(params,appliedSpellcheck.enabled,native.webContents,native.webContents.session);if(template)Menu.buildFromTemplate(template).popup({window:native});});
 native.webContents.session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));native.webContents.session.setPermissionCheckHandler(()=>false);secureSessionDownloads(native.webContents.session);
 if(surface.kind==='main'){const reset=()=>openProjectDelivery.rendererNotReady();native.webContents.on('did-navigate',reset);native.webContents.on('render-process-gone',reset);native.on('closed',reset);}
 native.on('close',event=>{if(!quitting){event.preventDefault();void requestClose(record).then(allow=>{if(allow)destroyWindow(record);else cancelClose(record);}).catch(()=>cancelClose(record));}});
 native.on('closed',()=>{clearTimeout(record.readyTimer);if(surface.kind==='main')openProjectDelivery.rendererNotReady();if(!record.settled){record.settled=true;record.rejectReady(Error('The detached window closed before it was ready'));}windows.delete(id);if(record.closeRequest){clearTimeout(record.closeRequest.timer);record.closeRequest.resolve(false);}if(!quitting&&!quitPending&&!windows.size)attentionPopups?.stop();broadcast();});
 const resized=()=>{remember(record);if(record.browser&&record.browserOverlay)try{record.browser.view.setBounds({x:0,y:0,width:0,height:0});}catch{}};
 const manuallyPlaced=(_event:unknown,next:DesktopBounds)=>{
  if(!record.ready||native.isMaximized()||native.isMinimized()||native.isFullScreen())return;
  record.normalBounds.observe(next,{manual:true,normal:true});record.placement=captureDesktopPlacement(record.normalBounds.read(),displays());record.appliedBounds=record.normalBounds.read();record.monitorRescued=false;remember(record);
 };
 native.on('will-move',manuallyPlaced);native.on('will-resize',manuallyPlaced);
 native.on('move',resized);native.on('resize',resized);native.on('minimize',()=>broadcast());native.on('restore',()=>broadcast());
 native.webContents.on('render-process-gone',()=>{
  if(surface.kind==='main'){startupDiagnostic('main-renderer-gone');openProjectDelivery.rendererNotReady();}
  if(record.closeRequest){clearTimeout(record.closeRequest.timer);record.closeRequest.resolve(false);record.closeRequest=undefined;}
  const wasReady=record.ready;record.ready=false;clearTimeout(record.readyTimer);
  if(quitting||!wasReady||(record.recoveries??0)>=2){record.settled=true;record.rejectReady(Error('The detached view failed to load'));loseBrowserOwner(record);native.destroy();return;}
  record.recoveries=(record.recoveries??0)+1;record.settled=false;
  record.readyPromise=new Promise((accept,reject)=>{record.resolveReady=accept;record.rejectReady=reject;});void record.readyPromise.catch(()=>{});
  record.readyTimer=setTimeout(()=>{if(record.ready||native.isDestroyed())return;record.settled=true;record.rejectReady(Error('The detached view could not recover. Your saved draft is retained.'));destroyWindow(record);},20000);
  broadcast();
  setTimeout(()=>{if(native.isDestroyed()||quitting)return;void (async()=>{if(surface.kind==='plugin'&&(await backendRequest('harness.plugin.validate',{surface})).allowed!==true)throw Error('The plug-in host did not authorize this window.');if(!native.isDestroyed()&&!quitting)await native.loadURL(url);})().catch(error=>{if(native.isDestroyed())return;record.settled=true;record.rejectReady(error);destroyWindow(record);});},150);
 });
 native.webContents.once('did-fail-load',(_event,code,description)=>{if(code!==-3&&!record.ready){if(surface.kind==='main')startupDiagnostic('main-load-failed');record.settled=true;record.rejectReady(Error(description));loseBrowserOwner(record);native.destroy();}});
 await native.loadURL(url).then(()=>{if(surface.kind==='main')startupDiagnostic('main-document-loaded');}).catch(error=>{if(surface.kind==='main')startupDiagnostic('main-load-failed',startupErrorDiagnostic(error));if(!record.settled){record.settled=true;record.rejectReady(error);}if(!native.isDestroyed())native.destroy();});
 return readyPromise;
}
function trustedUrl(id:string){return trustedDesktopUrl(backendOrigin,id,launchToken||undefined);}
let quickAsk:ReturnType<typeof createQuickAskHost>|undefined;
/** The quick-ask window registers a WindowRecord so the standard bridge (context/ready/state)
 * authorizes it, but it is filtered out of snapshot/captureLayout/remember so it never lands in the layout. */
async function createQuickAskWindow(signal:AbortSignal):Promise<QuickAskWindow>{
 const id=randomUUID(),url=trustedUrl(id);
 const native=new BrowserWindow({width:640,height:72,show:false,frame:false,resizable:false,movable:true,minimizable:false,maximizable:false,fullscreenable:false,alwaysOnTop:true,skipTaskbar:true,title:'Quick ask',backgroundColor:'#0f0f0f',autoHideMenuBar:true,webPreferences:{preload,partition:'persist:harness',sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,allowRunningInsecureContent:false,spellcheck:false}});
 native.setAlwaysOnTop(true,'floating');
 let resolveReady!:(value:DesktopWindowInfo)=>void,rejectReady!:(error:Error)=>void;const readyPromise=new Promise<DesktopWindowInfo>((accept,reject)=>{resolveReady=accept;rejectReady=reject;});void readyPromise.catch(()=>{});
 const record:WindowRecord={id,surface:{kind:'quick-ask'},window:native,url,ready:false,settled:false,visible:false,normalBounds:createNormalBounds({x:0,y:0,width:640,height:72}),resolveReady,rejectReady,readyPromise,readyTimer:setTimeout(()=>{if(!record.ready){record.settled=true;record.rejectReady(Error('The quick-ask window did not become ready.'));}},20000)};
 windows.set(id,record);
 native.webContents.setWindowOpenHandler(()=>({action:'deny'}));native.webContents.on('will-attach-webview',event=>event.preventDefault());native.webContents.once('did-finish-load',()=>{if(!native.isDestroyed())native.webContents.setZoomFactor(appZoom);});watchZoomKeys(native.webContents,()=>record);
 native.webContents.on('will-navigate',(event,next)=>{if(next!==url)event.preventDefault();});native.webContents.on('will-redirect',(event,next)=>{if(next!==url)event.preventDefault();});
 native.webContents.session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));native.webContents.session.setPermissionCheckHandler(()=>false);
 native.on('close',event=>{if(record.ready&&!quitting){event.preventDefault();native.hide();}});
 native.on('closed',()=>{clearTimeout(record.readyTimer);windows.delete(id);if(!record.settled){record.settled=true;record.rejectReady(Error('The quick-ask window closed before it was ready.'));}});
 native.on('blur',()=>{if(!native.isDestroyed()&&!quitting)quickAsk?.hide();});
 const abort=()=>{if(!native.isDestroyed())native.destroy();};
 signal.addEventListener('abort',abort,{once:true});
 try{
  signal.throwIfAborted();
  void native.loadURL(url).catch(()=>{if(!record.settled){record.settled=true;record.rejectReady(Error('The quick-ask window failed to load.'));}});
  await readyPromise;
  return {window:native,webContents:native.webContents};
 }catch(error){abort();throw error;}finally{signal.removeEventListener('abort',abort);}
}
const quickAskCacheFile=()=>join(app.getPath('userData'),'quick-ask.json');
async function readQuickAskCache():Promise<QuickAskConfig|null>{
 try{const value=JSON.parse((await readBoundFile(quickAskCacheFile(),64*1024)).toString('utf8')) as unknown;return quickAskConfigValid(value)?value:null;}catch{return null;}
}
async function writeQuickAskCache(config:QuickAskConfig):Promise<void>{
 await mkdir(dirname(quickAskCacheFile()),{recursive:true});await writeFile(quickAskCacheFile(),JSON.stringify(config),{encoding:'utf8',mode:0o600});
}
function quickAskHost(){if(!quickAsk)quickAsk=createQuickAskHost({createWindow:createQuickAskWindow,register:(accelerator,action)=>globalShortcut.register(accelerator,action),unregister:accelerator=>globalShortcut.unregister(accelerator),readCache:readQuickAskCache,writeCache:writeQuickAskCache,cursorArea:()=>screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,sendToWindow:(channel,value)=>{const record=[...windows.values()].find(entry=>entry.surface.kind==='quick-ask'&&!entry.window.isDestroyed());if(record)record.window.webContents.send(channel,value);},sendToMain:(channel,value)=>{for(const record of windows.values())if(record.surface.kind==='main'&&!record.window.isDestroyed())record.window.webContents.send(channel,value);},mainFocused:()=>{const focused=BrowserWindow.getFocusedWindow();return [...windows.values()].some(entry=>entry.surface.kind==='main'&&entry.window===focused);},focusMainAndSelect:async threadId=>{const record=[...windows.values()].find(entry=>entry.surface.kind==='main'&&!entry.window.isDestroyed());if(record){if(record.window.isMinimized())record.window.restore();record.window.show();record.window.focus();record.window.webContents.send(channels.attentionSelected,{threadId});}}});return quickAsk;}
function requestClose(record:WindowRecord):Promise<boolean>{
 if(record.window.isDestroyed())return Promise.resolve(true);
 return requestNativeClose(record,id=>record.window.webContents.send(channels.closeRequest,id));
}
function destroyWindow(record:WindowRecord){if(record.window.isDestroyed())return;remember(record,quitting);loseBrowserOwner(record);record.window.destroy();}
async function mainWindow(){const existing=[...windows.values()].find(record=>record.surface.kind==='main');if(existing){delete existing.launchHidden;existing.visible=true;if(existing.window.isMinimized())existing.window.restore();existing.window.show();existing.window.focus();remember(existing);broadcast();await existing.readyPromise;return existing;}const result=await openSurface({kind:'main'});return windows.get(result.id)!;}
function backendRequest(type:'harness.stopAll'|'harness.layout.save'|'harness.plugin.validate'|'harness.update.readiness'|'harness.update.prepare'|'harness.attention.read'|'harness.attention.open'|'harness.attention.dismiss'|'harness.project.path'|'harness.power.read',extra:Record<string,unknown>={}):Promise<Record<string,unknown>>{
 const child=backend,token=launchToken,requestId=randomUUID(),reply=type==='harness.stopAll'?'harness.stoppedAll':type==='harness.layout.save'?'harness.layout.saved':type==='harness.plugin.validate'?'harness.plugin.validated':type+'.result';
 if(!child?.connected||child.exitCode!==null||child.signalCode)return Promise.reject(Error('The local backend is unavailable. Restore the workspace and retry.'));
 return new Promise((resolve,reject)=>{const finish=(error?:Error,value?:Record<string,unknown>)=>{clearTimeout(timer);child.removeListener('message',receive);child.removeListener('exit',exited);child.removeListener('disconnect',exited);if(error)reject(error);else resolve(value!);};const receive=(raw:unknown)=>{if(!raw||typeof raw!=='object'||Array.isArray(raw))return;const value=raw as Record<string,unknown>;if(value.type===reply&&value.token===token&&value.requestId===requestId){if(value.error)finish(Error(String(value.error).slice(0,500)));else finish(undefined,value);}};const exited=()=>finish(Error('The local backend disconnected before acknowledging the action.'));const timer=setTimeout(()=>finish(Error('The local backend did not acknowledge the action. Restore the workspace and retry.')),15000);child.on('message',receive);child.once('exit',exited);child.once('disconnect',exited);try{child.send({type,token,requestId,...extra},error=>{if(error)finish(error);});}catch(error){finish(error instanceof Error?error:Error(String(error)));}});
}
function showTrayWorkspaceWindow(record:WindowRecord){
 // Showing an active workspace window dismisses an open Quick Ask through its native blur handler.
 if(quickAsk?.visible())record.window.showInactive();
 else{if(record.window.isMinimized())record.window.restore();record.window.show();}
}
async function restoreWorkspaceFromTray(){
 const main=mainWindowRecord();
 for(const record of windows.values()){
  if(record.surface.kind==='quick-ask'||record.window.isDestroyed())continue;
  delete record.launchHidden;record.visible=true;
  if(record.ready)showTrayWorkspaceWindow(record);
  else record.trayRestorePending=true;
  remember(record);
 }
 if(main)await main.readyPromise;
 else await openSurface({kind:'main'},undefined,true);
 if(!quickAsk?.visible())mainWindowRecord()?.window.focus();
 broadcast();
}
function installTray(){
 const icon=nativeImage.createFromDataURL(trayMark16);icon.addRepresentation({scaleFactor:2,dataURL:trayMark32});
 tray=new Tray(icon);tray.setToolTip(trayTooltip());
 const report=(cause:unknown)=>{layoutError=String(cause instanceof Error?cause.message:cause).slice(0,500);broadcast();if(!testData)void dialog.showMessageBox({type:'error',title:'Gen V1',message:layoutError,buttons:['Close']});};
 tray.on('double-click',()=>void mainWindow().catch(report));tray.setContextMenu(Menu.buildFromTemplate([{label:'Restore Workspace',click:()=>{void restoreWorkspaceFromTray().catch(report);}},{label:'Stop running tasks',enabled:true,click:()=>{void backendRequest('harness.stopAll').then(value=>{if(Array.isArray(value.errors)&&value.errors.length)throw Error(value.errors.map(String).join('\n'));}).catch(report);}},{type:'separator'},{label:'Quit Gen V1',click:()=>app.quit()}]));
}
async function applyLayout(raw:DesktopLayout){
 const next=parseDesktopLayout(raw);if(next.windows.some(entry=>!desktopSurfaceAllowed(entry.surface)))throw Error('A profile cannot transfer another workspace authority.');const before=structuredClone(saved),wasRestoring=restoringLayout;restoringLayout=true;
 const find=(entry:DesktopLayoutEntry)=>[...windows.values()].find(record=>desktopSurfaceKey(record.surface)===desktopSurfaceKey(entry.surface));
 try{await applyNativeLayout(next,{current:()=>captureLayout().windows,prepare:async entry=>{const record=find(entry);if(record&&!await requestClose(record))throw Error('Save the window edits before applying this profile. Your current layout is unchanged.');},open:async entry=>{const record=find(entry);if(record&&!record.window.isDestroyed())return;await openSurface(entry.surface,entry.bounds);},apply:async entry=>{const record=find(entry);if(!record)throw Error('A profile window is no longer available.');const placement=entry.placement??captureDesktopPlacement(entry.bounds,displays());applyPlacement(record,restoreDesktopPlacement(placement,displays(),surfaceSize(entry.surface)),placement);record.window.setAlwaysOnTop(entry.alwaysOnTop);if(record.dockedBrowser&&record.dockedBrowser.id!==entry.dockedBrowserId)detachOwnedBrowser(record,record.dockedBrowser,value=>record.window.contentView.removeChildView(value.view));if(entry.surface.kind==='browser')moveBrowser(browserRecord(entry.surface.browserId),record,false);if(entry.dockedBrowserId)moveBrowser(browserRecord(entry.dockedBrowserId),record,true);delete record.launchHidden;record.visible=entry.visible;if(entry.visible){if(record.window.isMinimized())record.window.restore();record.window.show();}else record.window.hide();remember(record);},close:async entry=>{const record=find(entry);if(record)destroyWindow(record);},resume:()=>{for(const record of windows.values())cancelClose(record);}});for(const browser of browsers.values())if(!browser.owner){browser.generation++;browsers.delete(browser.id);if(!browser.view.webContents.isDestroyed())browser.view.webContents.close({waitForBeforeUnload:false});}hostLayoutInvalid=false;layoutRestoreFailed=false;layoutError=layoutWriteError;}catch(error){const live=new Set([...windows.values()].filter(record=>!record.window.isDestroyed()).map(record=>desktopSurfaceKey(record.surface)));saved=before.map(entry=>entry.open&&!live.has(desktopSurfaceKey(entry.surface))?{...entry,open:false}:entry);for(const record of windows.values())if(!record.window.isDestroyed())remember(record);throw error;}finally{restoringLayout=wasRestoring;persist();broadcast();}
}
async function openAttention(eventId:string){
 if(quitting||quitPending||!/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,999}$/.test(eventId))throw Error('This inbox item is unavailable.');
 const result=await backendRequest('harness.attention.open',{eventId});
 if(!desktopId(result.threadId))throw Error('The owning conversation is unavailable.');
 const main=await mainWindow();if(quitting||quitPending||main.window.isDestroyed())throw Error('The workspace is closing.');
 if(main.window.isMinimized())main.window.restore();main.window.show();main.window.focus();main.window.webContents.send(channels.attentionSelected,{threadId:result.threadId});
}
async function createAttentionWindow():Promise<AttentionPopupWindow>{
 const native=new BrowserWindow({width:364,height:132,show:false,frame:false,resizable:false,movable:false,minimizable:false,maximizable:false,fullscreenable:false,focusable:false,alwaysOnTop:true,skipTaskbar:true,transparent:true,hasShadow:true,title:'Gen V1 notification',webPreferences:{preload,partition:'gen-attention',sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,allowRunningInsecureContent:false,spellcheck:false,autoplayPolicy:'no-user-gesture-required',additionalArguments:['--gen-attention-popup']}});
 attentionNative=native;attentionUrl='data:text/html;charset=utf-8,'+encodeURIComponent(attentionPopupHtml(randomBytes(16).toString('hex')));native.setAlwaysOnTop(true,'floating');
 native.webContents.setWindowOpenHandler(()=>({action:'deny'}));native.webContents.on('will-attach-webview',event=>event.preventDefault());native.webContents.on('will-navigate',event=>event.preventDefault());native.webContents.on('will-redirect',event=>event.preventDefault());native.webContents.session.setPermissionRequestHandler((_content,_permission,callback)=>callback(false));native.webContents.session.setPermissionCheckHandler(()=>false);
 native.on('closed',()=>{if(attentionNative===native){attentionNative=undefined;attentionAction=undefined;attentionUrl='';}});
 try{await native.loadURL(attentionUrl);}catch(error){if(!native.isDestroyed())native.destroy();throw error;}
 return{render:value=>{if(!native.isDestroyed())native.webContents.send(channels.attentionPopupCards,value);},showInactive:()=>{if(!native.isDestroyed())native.showInactive();},hide:()=>{if(!native.isDestroyed())native.hide();},destroy:()=>{if(!native.isDestroyed())native.destroy();},setBounds:bounds=>{if(!native.isDestroyed())native.setBounds(bounds,false);},onAction:callback=>{if(attentionNative===native)attentionAction=callback;}};
}
function startAttention(){
 attentionPopups=createAttentionPopups({read:async()=>attentionDeliverySchema.parse((await backendRequest('harness.attention.read')).delivery),open:openAttention,dismiss:async eventId=>{await backendRequest('harness.attention.dismiss',{eventId});},createWindow:createAttentionWindow,workArea:()=>{const main=[...windows.values()].find(record=>record.surface.kind==='main'&&!record.window.isDestroyed());return(main?screen.getDisplayMatching(main.window.getBounds()):screen.getPrimaryDisplay()).workArea;},focused:()=>[...windows.values()].some(record=>record.surface.kind==='main'&&!record.window.isDestroyed()&&record.window.isFocused())});attentionPopups.start();
}
let appliedSpellcheck:DesktopSpellcheckState={enabled:false,language:null};
function registerIpc(){
 const handle=(channel:string,action:(record:WindowRecord,value:unknown)=>unknown)=>ipcMain.handle(channel,async(event,value)=>{const record=authorize(event);if(record.surface.kind==='plugin'&&pluginDesktopRequiresGrant(channel)&&(await backendRequest('harness.plugin.validate',{surface:record.surface})).allowed!==true)throw Error('The plug-in window authority is unavailable.');if(record.surface.kind==='plugin'&&!pluginDesktopChannelAllowed(channel))throw Error('This action is unavailable in a plug-in window.');return action(record,value);});
 ipcMain.handle(channels.attentionPopupAction,async(event,value:unknown)=>{const native=attentionNative;if(!native||native.isDestroyed()||event.sender.id!==native.webContents.id||event.senderFrame!==event.sender.mainFrame||event.senderFrame.url!==attentionUrl||event.sender.getURL()!==attentionUrl)throw Error('Notification action denied.');if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==2)throw Error('Invalid notification action.');const action=value as Record<string,unknown>;if(!['open','dismiss','pause','resume'].includes(String(action.type))||typeof action.eventId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,999}$/.test(action.eventId))throw Error('Invalid notification action.');await attentionAction?.(action as unknown as AttentionPopupAction);});
 handle(channels.attentionOpen,async(record,value)=>{if(record.surface.kind!=='main'||typeof value!=='string')throw Error('Notification action denied.');await openAttention(value);});
 handle(channels.context,record=>context(record));
 handle(channels.settingsExport,(record,value)=>{if(record.surface.kind!=='main')throw Error('Settings export denied.');const request=parseDesktopSettingsExportRequest(value);return settingsExports.export({contents:record.window.webContents,surface:record.surface,documentUrl:record.url,isCurrent:()=>!quitting&&!quitPending&&windows.get(record.id)===record&&!record.window.isDestroyed()&&record.ready},request.serialized,request.filename);});
 handle(channels.quickAskConfig,(record,value)=>{if(record.surface.kind!=='main'||!quickAskConfigValid(value))throw Error('Invalid quick-ask config.');return quickAskHost().applyConfig(value);});
 handle(channels.quickAskContext,(record,value)=>{if(record.surface.kind!=='main'||!quickAskContextValid(value))throw Error('Invalid quick-ask context.');quickAskHost().setContext(value);});
 handle(channels.quickAskHide,record=>{if(record.surface.kind!=='quick-ask')throw Error('This action is unavailable outside the quick-ask window.');quickAskHost().hide();});
 handle(channels.quickAskResize,(record,value)=>{if(record.surface.kind!=='quick-ask')throw Error('This action is unavailable outside the quick-ask window.');quickAskHost().resize(clampQuickAskHeight(value));});
 handle(channels.quickAskSent,(record,value)=>{if(record.surface.kind!=='quick-ask')throw Error('This action is unavailable outside the quick-ask window.');if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==2||!desktopId((value as Record<string,unknown>).threadId)||!['new','current'].includes(String((value as Record<string,unknown>).target)))throw Error('Invalid quick-ask result.');quickAskHost().sent(value as {threadId:string;target:'new'|'current'});});
 handle(PERSONAL_INSTRUCTIONS_CHANNEL,async(_record,value)=>{
   const file=join(backendDataDir,'personal-instructions','AGENTS.md');
   if(value==='reveal'){shell.showItemInFolder(file);return;}
   if(value==='open'){try{await import('node:fs/promises').then(fs=>fs.mkdir(dirname(file),{recursive:true,mode:0o700})).then(()=>import('node:fs/promises').then(fs=>fs.writeFile(file,'',{flag:'a',mode:0o600})));}catch{return;}
     const failure=await shell.openPath(file);if(failure)throw Error(failure);return;}
   throw Error('Unknown personal instructions action.');});
 handle(channels.projectPath,async(record,value)=>{
  if(record.surface.kind!=='main'&&record.surface.kind!=='workspace'&&record.surface.kind!=='thread')throw Error('This action is unavailable in this window.');
  const request=parseDesktopProjectPathRequest(value);
  return runProjectPath({request,shell,resolve:async current=>{
   const result=await backendRequest('harness.project.path',{projectId:current.projectId,threadId:current.threadId??null,path:current.path,action:current.action});
   if(typeof result.path!=='string'||(result.kind!=='file'&&result.kind!=='directory')||typeof result.openable!=='boolean')throw Error('The project path is unavailable.');
   return{path:result.path,kind:result.kind,openable:result.openable};
  }});
 });
 handle(channels.memoryExport,(record,value)=>memoryExports.export({contents:record.window.webContents,surface:record.surface,documentUrl:record.url,isCurrent:()=>!quitting&&!quitPending&&windows.get(record.id)===record&&!record.window.isDestroyed()&&record.ready},value));
 handle(channels.terminalOutputSave,(record,value)=>terminalOutputSave({window:record.window,kind:record.surface.kind,isCurrent:()=>!quitting&&!quitPending&&windows.get(record.id)===record&&!record.window.isDestroyed()&&record.ready},value));
 handle(channels.threadExport,(record,value)=>threadExports.export({contents:record.window.webContents,surface:record.surface,documentUrl:record.url,isCurrent:()=>!quitting&&!quitPending&&windows.get(record.id)===record&&!record.window.isDestroyed()&&record.ready},value));
 handle(channels.patchSave,(record,value)=>patchSaves.save({contents:record.window.webContents,surface:record.surface,documentUrl:record.url,isCurrent:()=>!quitting&&!quitPending&&windows.get(record.id)===record&&!record.window.isDestroyed()&&record.ready},value as import('../../packages/desktop-contract/index.ts').DesktopPatchSaveRequest));
 handle(channels.theme,(record,value)=>{const theme=nativeTitlebarTheme(value);if(process.platform==='win32')record.window.setTitleBarOverlay(theme);});
 handle(channels.spellcheck,(record,value)=>{if(record.surface.kind==='plugin')throw Error('This action is unavailable in a plug-in window.');const state=parseSpellcheckState(value),spellSession=record.window.webContents.session;spellSession.setSpellCheckerEnabled(state.enabled);const languages=resolveAppliedSpellcheckLanguages(state.language,app.getPreferredSystemLanguages(),spellSession.availableSpellCheckerLanguages,process.platform);if(state.enabled&&languages)spellSession.setSpellCheckerLanguages(languages);appliedSpellcheck=state;});
 handle(channels.spellcheckLanguages,record=>spellcheckLanguagesInfo(process.platform,record.window.webContents.session));
 handle(channels.update,async(_record,value)=>{if(value!=='check'&&value!=='restart')throw Error('Invalid update action.');if(value==='check')return updater?await updater.check():updateStatus;if(updateStatus.state!=='ready'&&updateStatus.state!=='deferred')return updateStatus;if(osSessionEnding||signInFlows.isBusy()||(await backendRequest('harness.update.readiness')).idle!==true){updateStatus={state:'deferred',message:'Finish the current work before restarting to update.'};broadcast();return updateStatus;}restartForUpdate=true;app.quit();return updateStatus;});
 handle(channels.ready,record=>{if(!record.ready){try{if(record.surface.kind==='browser')moveBrowser(browserRecord(record.surface.browserId),record,false);record.ready=true;record.settled=true;clearTimeout(record.readyTimer);if(record.visible){if(record.trayRestorePending)showTrayWorkspaceWindow(record);else record.window.show();}delete record.trayRestorePending;record.resolveReady(info(record));remember(record);broadcast();}catch(error){record.settled=true;clearTimeout(record.readyTimer);record.rejectReady(error instanceof Error?error:Error(String(error)));loseBrowserOwner(record);record.window.destroy();throw error;}}return context(record);});
 handle(channels.list,caller=>[...windows.values()].filter(record=>caller.surface.kind!=='plugin'||record.surface.kind==='plugin'&&record.surface.pluginId===caller.surface.pluginId&&record.surface.scopeId===caller.surface.scopeId).map(info));
 handle(channels.openProjectReady,record=>{if(record.surface.kind!=='main')throw Error('Open-project requests are limited to the main workspace.');openProjectDelivery.rendererReady();deliverOpenProject();});
 handle(channels.openProjectNotReady,record=>{if(record.surface.kind!=='main')throw Error('Open-project requests are limited to the main workspace.');openProjectDelivery.rendererNotReady();});
 handle(channels.openProjectAck,(record,value)=>{
  if(record.surface.kind!=='main')throw Error('Open-project requests are limited to the main workspace.');
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==1)return;
  const requestId=(value as Record<string,unknown>).requestId;
  if(typeof requestId!=='string'||requestId.length>100)return;
  if(openProjectDelivery.acknowledge(requestId)==='acked')deliverOpenProject();
 });
 const explorerIntegration=createExplorerIntegration();
 handle(channels.explorerIntegrationGet,record=>{if(record.surface.kind!=='main')throw Error('Explorer integration is available only in the main window.');return explorerIntegration.get();});
 handle(channels.explorerIntegrationSet,(record,value)=>{if(record.surface.kind!=='main'||typeof value!=='boolean')throw Error('Invalid Explorer integration request.');return explorerIntegration.set(value);});
 handle(channels.captureLayout,()=>captureLayout());
 handle(channels.applyLayout,(_record,value)=>handoff(()=>applyLayout(parseDesktopLayout(value))));
 handle(channels.control,(_caller,value)=>{const command=parseDesktopWindowControl(value),record=windows.get(command.windowId);if(!record)throw Error('Window is no longer open');if(_caller.surface.kind==='plugin'&&desktopSurfaceKey(_caller.surface)!==desktopSurfaceKey(record.surface))throw Error('This window belongs to another workspace.');if(command.type==='always-on-top')record.window.setAlwaysOnTop(command.enabled);else{if(!command.visible&&!tray)throw Error('The tray must be available before hiding a window.');delete record.launchHidden;record.visible=command.visible;if(command.visible){if(record.window.isMinimized())record.window.restore();record.window.show();}else record.window.hide();}remember(record);broadcast();});
 handle(channels.detach,(_caller,value)=>handoff(async()=>{
  const surface=parseDesktopSurface(value);
  if(surface.kind==='main')throw Error('The main workspace cannot be detached.');
  if(_caller.surface.kind==='plugin'&&desktopSurfaceKey(_caller.surface)!==desktopSurfaceKey(surface))throw Error('This surface belongs to a different workspace authority.');
  if([...windows.values()].some(record=>!record.window.isDestroyed()&&desktopSurfaceKey(record.surface)===desktopSurfaceKey(surface)))return openSurface(surface);
  const guarded:WindowRecord[]=[];
  try{for(const source of windows.values())if(source.ready&&needsEditorHandoff(surface,source.surface)){guarded.push(source);if(!await requestClose(source))throw Error('Save the matching task edits before detaching');}
  return await openSurface(surface,_caller.window.getBounds());}finally{for(const source of guarded)cancelClose(source);}
 }));
 handle(channels.reattach,record=>handoff(async()=>{
  if(record.surface.kind==='main')return;
  if(record.surface.kind==='plugin'&&(await backendRequest('harness.plugin.validate',{surface:record.surface})).allowed!==true)throw Error('The plug-in host did not authorize this window.');
  const main=await mainWindow();
  if(record.browser&&main.dockedBrowser&&main.dockedBrowser!==record.browser)throw Error('The main workspace already owns another browser. Both views remain open; return after that browser is no longer docked.');
  try{if(!await requestClose(record))throw Error('Save the window edits before attaching it');if(main.window.isDestroyed())throw Error('The main window closed before attachment. Your detached view is still available.');if(record.browser)moveBrowser(record.browser,main,true);const surface=record.surface;destroyWindow(record);broadcast(surface);}catch(error){cancelClose(record);throw error;}
 }));
 handle(channels.minimize,record=>record.window.minimize());
 handle(channels.openGitHubDevice,(record,value)=>{
  if(value!==undefined||!record.ready||quitting||quitPending||!githubDeviceAllowed(record.surface))throw Error('GitHub device action denied.');
  return shell.openExternal(GITHUB_DEVICE_URL,{activate:true});
 });
 handle(channels.loginItem,record=>{if(record.surface.kind!=='main')throw Error('This action is unavailable outside the workspace.');return loginItem.read();});
 handle(channels.setLoginItem,(record,value)=>{if(record.surface.kind!=='main')throw Error('This action is unavailable outside the workspace.');return loginItem.set(parseDesktopLoginItemChange(value));});
 handle(channels.openStartupApps,record=>{if(record.surface.kind!=='main')throw Error('This action is unavailable outside the workspace.');return loginItem.openStartupApps();});
 handle(channels.signIn,(_record,value)=>{const target=parseDesktopSignInTarget(value);return beginSignIn(target.provider,target.accountId);});
 handle(channels.signInStatus,(_record,value)=>{if(!desktopId(value))throw Error('Invalid sign-in flow.');return signInFlows.status(value);});
 handle(channels.activeSignIn,()=>signInFlows.current());
 handle(channels.cancelSignIn,async(_record,value)=>{if(!desktopId(value))throw Error('Invalid sign-in flow.');const cancelled=await signInFlows.cancel(value);await clearSignInHold();return cancelled;});
 handle(channels.reset,record=>resetWindowPosition(record));
 handle(channels.zoom,(record,value)=>{if(value!=='in'&&value!=='out'&&value!=='reset')throw Error('Invalid zoom command');zoom(value,record);});
 handle(channels.zoomKeys,(record,value)=>{record.zoomPassthrough=value===true;});
 handle(channels.focus,async(_record,value)=>{
  if(!desktopId(value))throw Error('Invalid window identity');const target=windows.get(value);if(!target)throw Error('Window is no longer open');
  if(_record.surface.kind==='plugin'&&desktopSurfaceKey(_record.surface)!==desktopSurfaceKey(target.surface))throw Error('This window belongs to another workspace.');
  if(target.surface.kind==='plugin'&&(await backendRequest('harness.plugin.validate',{surface:target.surface})).allowed!==true)throw Error('The plug-in window authority is unavailable.');
  if(windows.get(value)!==target||target.window.isDestroyed())throw Error('Window is no longer open');
  target.visible=true;delete target.launchHidden;if(target.window.isMinimized())target.window.restore();target.window.show();target.window.focus();remember(target);broadcast();
 });
 handle(channels.closeAnswer,(record,value)=>{if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid close acknowledgment');const answer=value as Record<string,unknown>,request=record.closeRequest;if(Object.keys(answer).length!==2||typeof answer.allow!=='boolean'||!request||answer.requestId!==request.id)throw Error('Stale close acknowledgment');clearTimeout(request.timer);request.resolve(answer.allow);});
 handle(channels.openExternal,(_record,value)=>shell.openExternal(externalLinkUrl(value).href,{activate:true}));
 handle(channels.browser,async(record,raw)=>{
  const command=parseBrowserCommand(raw);
  if(command.type==='bookmark-notice-dismiss'){if(bookmarkNotice){bookmarkNotice=undefined;broadcast();}return;}
  if(command.type==='overlay'){
   record.browserOverlay=command.open;const attached=record.browser;
   if(attached&&!attached.view.webContents.isDestroyed()){const [width,height]=record.window.getContentSize(),chrome=Math.round(96*record.window.webContents.getZoomFactor());attached.view.setBounds(command.open?{x:0,y:0,width:0,height:0}:{x:0,y:chrome,width,height:Math.max(0,height-chrome)});}
   broadcast();return;
  }
  if(command.type==='bookmark-add'){
   const browser=record.browser??record.dockedBrowser;if(!browser)throw Error('No browser is attached to this window');
   const url=normalizeBookmarkUrl(browser.view.webContents.isDestroyed()?'':browser.view.webContents.getURL()||browser.state.url,command.keepQuery===true);
   if(!url||url==='about:blank')throw Error('Only open pages can be bookmarked.');
   const input={url,title:(browser.state.title||'Untitled').trim()||'Untitled',now:new Date().toISOString(),id:randomUUID()};
   return writeBookmarks(()=>{
    const next=addBookmark(bookmarks,input);
    if(typeof next==='string')throw Error(next==='limit'?'The bookmark limit is reached. Remove a saved page first.':next==='duplicate'?'This page is already bookmarked.':'This page cannot be bookmarked.');
    return next;
   });
  }
  if(command.type==='bookmark-update'||command.type==='bookmark-remove'||command.type==='bookmark-restore'){
   const browser=record.browser??record.dockedBrowser,page=browser&&!browser.view.webContents.isDestroyed()?browser.view.webContents.getURL()||browser.state.url:undefined;
   return writeBookmarks(()=>{
    const change={now:new Date().toISOString()} as {title?:string;url?:string;now:string};
    if(command.type==='bookmark-update'&&command.title!==undefined)change.title=command.title;
    if(command.type==='bookmark-update'&&command.keepQuery!==undefined&&page){const current=bookmarks.find(item=>item.id===command.id);if(current&&(current.url===normalizeBookmarkUrl(page,false)||current.url===normalizeBookmarkUrl(page,true))){const next=normalizeBookmarkUrl(page,command.keepQuery);if(next&&next!==current.url)change.url=next;}}
    const next=command.type==='bookmark-update'?updateBookmark(bookmarks,command.id,change):command.type==='bookmark-remove'?removeBookmark(bookmarks,command.id):restoreBookmark(bookmarks,command.bookmark);
    if(typeof next==='string')throw Error(next==='limit'?'The bookmark limit is reached. Remove a saved page first.':next==='duplicate'?'Another bookmark already opens this page.':next==='missing'?'The bookmark is no longer saved.':'This bookmark cannot be stored.');
    return next;
   });
  }
  if(command.type==='open')return handoff(async()=>{
   if(quitting||quitPending||record.window.isDestroyed()||windows.get(record.id)!==record)throw Error('The workspace is closing.');
   const browser=ensureMainDockedBrowser(record,()=>browserRecord(randomUUID()),browser=>{moveBrowser(browser,record,true);browser.view.setBounds({x:0,y:0,width:0,height:0});},browser=>{
    try{record.window.contentView.removeChildView(browser.view);}catch{/* The view may already be detached during teardown. */}
    if(!browser.view.webContents.isDestroyed())browser.view.webContents.close({waitForBeforeUnload:false});
    if(browsers.get(browser.id)===browser)browsers.delete(browser.id);
   });
   browser.view.webContents.focus();remember(record);broadcast();
  });
  if(command.type==='close')return handoff(async()=>{
   if(quitting||quitPending||record.window.isDestroyed()||windows.get(record.id)!==record)throw Error('The workspace is closing.');
   const browser=record.dockedBrowser;if(!browser)throw Error('Only the docked browser can be closed from the workspace.');
   detachOwnedBrowser(record,browser,value=>{try{record.window.contentView.removeChildView(value.view);}catch{/* The view may already be detached during teardown. */}});
   browser.generation++;browser.find.reset();if(browsers.get(browser.id)===browser)browsers.delete(browser.id);
   if(!browser.view.webContents.isDestroyed())browser.view.webContents.close({waitForBeforeUnload:false});
   remember(record);broadcast();
  });
  const browser=record.browser??record.dockedBrowser;if(!browser)throw Error('No browser is attached to this window');const contents=browser.view.webContents;
  if(command.type==='bounds'){if(record.dockedBrowser!==browser&&record.browser!==browser)throw Error('Only the owning window can set browser content bounds');if(command.widthPreset===undefined){browser.lastCssBounds=command.bounds;browser.view.setBounds(nativeBrowserBounds(command.bounds,record.window.getContentSize(),record.window.webContents.getZoomFactor()));return;}const ownerZoom=record.window.webContents.getZoomFactor(),preview=nativeBrowserPreviewBounds(command.bounds,record.window.getContentSize(),ownerZoom,contents.getZoomFactor(),command.widthPreset);browser.view.setBounds({x:preview.x,y:preview.y,width:preview.width,height:preview.height});return {kind:'bounds' as const,requested:command.widthPreset,effective:preview.effective,bounds:{x:preview.x/ownerZoom,y:preview.y/ownerZoom,width:preview.width/ownerZoom,height:preview.height/ownerZoom},actualWidth:preview.actualWidth,availableWidth:preview.availableWidth,availability:preview.availability,hidden:preview.hidden,...(preview.fallback?{fallback:preview.fallback}:{})};}
  if(command.type==='find-open'){browser.find.open();return;}
  if(command.type==='find-query'){browser.find.query(command.query);return;}
  if(command.type==='find-next'){browser.find.next();return;}
  if(command.type==='find-prev'){browser.find.previous();return;}
  if(command.type==='find-close'){browser.find.close();if(!contents.isDestroyed())contents.focus();return;}
  await browser.networkReady;const generation=++browser.generation;
  if(command.type==='navigate'||command.type==='bookmark-open'){
   const url=command.type==='navigate'?command.url:bookmarks.find(item=>item.id===command.id)?.url;
   if(!url)throw Error('The bookmark is no longer saved.');
   if(!await allowRemoteBrowserUrl(url))throw Error('Only public HTTP and HTTPS pages are allowed. Local and private-network requests are blocked.');if(generation!==browser.generation)return;browser.state.error=undefined;await contents.loadURL(remoteBrowserUrl(url).href).catch(error=>{if(generation===browser.generation){browser.state.error=error instanceof Error?error.message:'The page could not be loaded';browserState(browser);}});
  }
  else if(command.type==='back'&&contents.navigationHistory.canGoBack())contents.navigationHistory.goBack();
  else if(command.type==='forward'&&contents.navigationHistory.canGoForward())contents.navigationHistory.goForward();
  else if(command.type==='reload'){browser.state.error=undefined;contents.reload();}
  else if(command.type==='stop')contents.stop();
 });
 app.on('will-quit',()=>{quickAsk?.destroy();globalShortcut.unregisterAll();});
}
const backendRestarts=createBackendRestartSupervisor({
 launch:startBackend,
 report:message=>{backendError=message;broadcast();},
 isShuttingDown:()=>quitting,
});
function scheduleBackendRestart(child:ChildProcess){
 if(quitting||backend!==child)return;
 powerKeeper?.release();
 backendRestarts.childStopped();
}
async function startBackend():Promise<void>{
 // An accepted quit owns backend shutdown even if a restart timer was already queued.
 if(quitting)return;
 if(!launchToken)launchToken=randomBytes(32).toString('hex');const token=launchToken;
 const env:NodeJS.ProcessEnv={...process.env,HARNESS_DATA_DIR:backendDataDir,HARNESS_PORT:String(backendPort),HARNESS_WIDGET_PORT:String(widgetPort),HARNESS_DESKTOP_LAUNCH_TOKEN:token,HARNESS_DEV:'0'};delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;
 env.HARNESS_PACKAGED=app.isPackaged?'1':'0';env.HARNESS_BUNDLED_GIT=join(root,'.harness-tool-bundles/git/cmd/git.exe');
 const pathKey=Object.keys(env).find(key=>key.toLowerCase()==='path')??'PATH';env[pathKey]=dirname(env.HARNESS_BUNDLED_GIT)+';'+(env[pathKey]??'');
 startupDiagnostic('backend-starting');
 const child=spawn(nodePath,nodeSidecarArguments(root),{cwd:root,env,stdio:['ignore','pipe','pipe','ipc'],windowsHide:true,serialization:'json'});backend=child;
 let output:ReturnType<typeof createStartupOutputCapture>|undefined;
 if(testData&&!startupSettled)try{output=createStartupOutputCapture(Date.now,value=>{if(value.stage==='backend-error')startupDiagnostic('backend-stream-error',value.error);});}catch{/* Test-data output capture is optional; spawn proceeds without it. */}
 const stderr=createBackendStderrTail();child.stderr?.on('data',(bytes:Buffer)=>{stderr.write(bytes);output?.write('stderr',bytes);});child.stderr?.once('end',stderr.end);child.stdout?.on('data',(bytes:Buffer)=>output?.write('stdout',bytes));
 try{
 const value=await waitForBackendReady(child,token,backendPort,stderr.read,observeStartup);
 if(quitting||backend!==child){
  if(backend===child)backend=undefined;
  try{await terminateBackendProcess(child,token);}catch{/* Startup cleanup is best effort; the retry remains bounded. */}
  return;
 }
 const oldRelay=workspaceRelay;workspaceRelay=undefined;
 await finishBackendStartup(child,oldRelay?.close(),stderr.read,()=>{
  if(quitting||backend!==child)return;
  backendOrigin=value.origin as string;
  if(value.nativeLayout!==undefined)try{hostLayout=parseDesktopLayout(value.nativeLayout);hostLayoutInvalid=false;if(layoutError===invalidHostLayoutMessage)layoutError=undefined;}catch{hostLayoutInvalid=true;layoutError=invalidHostLayoutMessage;}
  workspaceRelay=workspaceEvents(backendOrigin,change=>{powerKeeper?.schedule();for(const record of windows.values())if(!record.window.isDestroyed())record.window.webContents.send(channels.workspaceChanged,change);},token);
  powerKeeper?.schedule();
  child.once('exit',()=>scheduleBackendRestart(child));
  child.once('disconnect',()=>{if(backend===child)powerKeeper?.release();});
  void attachControlBridge(child,token).catch(error=>{
   console.warn('Control driver registration failed:',String(error instanceof Error?error.message:error).slice(0,300));
  });
  backendError=undefined;broadcast();deliverOpenProject();
 },observation=>{if(!quitting)observeStartup(observation);});
 }catch(error){
  if(backend===child)backend=undefined;
  try{await terminateBackendProcess(child,token);}catch{/* Startup cleanup is best effort; preserve the original startup failure. */}
  if(child.pid&&(child.exitCode===null&&!child.signalCode)){
   const failure=error instanceof Error?error:Error(String(error));
   (failure as Error&{retryable?:boolean}).retryable=false;
   throw failure;
  }
  throw error;
 }finally{try{if(output)startupDiagnostic('backend-output',null,output.read().streams);}catch{/* Emitting captured output is best effort. */}}
}

// M16 C3/C4: the approved first-party bridge registers with the backend over
// the launch-token channel each time a backend comes up. A failed registration
// leaves the control surface unavailable — never a fallback driver (D01/D02).
async function attachControlBridge(child:ChildProcess,token:string){
 if(!app.isPackaged||root!==join(process.resourcesPath,'host'))return;
 const adapterModulePath=join(process.resourcesPath,'app.asar');
 if(app.getAppPath()!==adapterModulePath)return;
 const trustPath=join(root,'control-driver-trust.json');
 const trustFile=await lstat(trustPath);
 if(!trustFile.isFile()||trustFile.size>1024)throw Error('Invalid packaged control driver trust resource.');
 const trust=JSON.parse((await readBoundFile(trustPath,1024)).toString('utf8')) as {version?:unknown;artifactSha256?:unknown;adapterModuleSha256?:unknown}|null;
 if(trust?.version!==1||typeof trust.artifactSha256!=='string'||!/^[a-f0-9]{64}$/.test(trust.artifactSha256)||
    typeof trust.adapterModuleSha256!=='string'||!/^[a-f0-9]{64}$/.test(trust.adapterModuleSha256)||Object.keys(trust).length!==3){
  throw Error('Invalid packaged control driver trust resource.');
 }
 const originalFs=createRequire(import.meta.url)('original-fs') as typeof import('original-fs');
 if(!(await originalFs.promises.lstat(adapterModulePath)).isFile())throw Error('Invalid packaged app archive.');
 const archiveDigest=createHash('sha256');for await(const chunk of originalFs.createReadStream(adapterModulePath))archiveDigest.update(chunk as Buffer);const adapterModuleSha256=archiveDigest.digest('hex');
 if(adapterModuleSha256!==trust.adapterModuleSha256)throw Error('The packaged app archive differs from the build digest.');
 if(backend!==child||!child.connected)return;
 const nativePath=join(root,'packages/core/windows-control-bridge.node');
 const native=loadWindowsWindowBridge(nativePath,trust.artifactSha256);
 if(!native)throw Error('The packaged control addon did not verify and load.');
 const bridgeBrowser=(record:BrowserRecord):BridgeBrowser=>{
  const contents=record.view.webContents;
  return {
   id:record.id,
   get generation(){return record.generation+record.navigationGeneration;},
   contents:{
    id:contents.id,
    isDestroyed:()=>contents.isDestroyed(),
    isFocused:()=>contents.isFocused(),
    isLoadingMainFrame:()=>contents.isLoadingMainFrame(),
    getURL:()=>contents.getURL(),
    capturePage:async()=>{const image=await contents.capturePage();return {toPNG:()=>image.toPNG(),getSize:()=>image.getSize()};},
    sendInputEvent:event=>contents.sendInputEvent(event as unknown as Parameters<typeof contents.sendInputEvent>[0]),
    loadURL:url=>contents.loadURL(url),
   },
   geometry(){
    if(!record.owner||record.owner.window.isDestroyed())return null;
    const bounds=record.view.getBounds();
    if(!bounds.width||!bounds.height)return null;
    return {...bounds,dpiScale:screen.getDisplayMatching(record.owner.window.getBounds()).scaleFactor};
   },
   focused(){
    if(!record.owner||record.owner.window.isDestroyed())return false;
    return record.owner.window.isFocused()&&!record.owner.window.isMinimized()&&record.owner.window.isVisible()&&contents.isFocused();
   },
   title:()=>record.state.title||null,
   navigated:()=>{record.generation++;},
  };
 };
 const bridge=createControlBridge({
  browsers:function*(){for(const record of browsers.values())if(record.owner)yield bridgeBrowser(record);},
  native,
  ownerWindowHandle(){
   const main=[...windows.values()].find(record=>record.surface.kind==='main'&&!record.window.isDestroyed());
   return main?main.window.getNativeWindowHandle():null;
  },
  send:value=>new Promise<void>(resolve=>{if(!child.connected){resolve();return;}child.send(value,error=>{if(error)console.warn('Control bridge IPC send failed:',String(error instanceof Error?error.message:error).slice(0,200));resolve();});}),
  token,
  artifactPath:nativePath,
  adapterModulePath,
  adapterModuleSha256,
  apiVersion:app.getVersion(),
  allowNavigateUrl:url=>allowRemoteBrowserUrl(url),
  now:()=>Date.now(),
 });
 const receive=(value:unknown)=>{
   if(!value||typeof value!=='object'||Array.isArray(value))return;
   const input=value as Record<string,unknown>;
   void bridge.handleCall(input).catch(()=>{});
 };
 const close=()=>{
   child.off('message',receive);
   child.off('disconnect',close);
   child.off('exit',close);
   void bridge.close();
 };
 child.on('message',receive);
 child.once('disconnect',close);
 child.once('exit',close);
 try { await bridge.register(); }
 catch(error) { close(); throw error; }
}
async function stopBackend():Promise<boolean>{
 powerKeeper?.release();
 let clean=true;
 try{await workspaceRelay?.close();}catch{clean=false;}workspaceRelay=undefined;
 try{await signInFlows.close();}catch{clean=false;}
 const child=backend;if(!child)return false;
 const terminated=await terminateBackendProcess(child,launchToken);
 return clean&&terminated;
}
function startUpdater(){
 if(!app.isPackaged||testData||!existsSync(join(dirname(app.getPath('exe')),'Uninstall Gen V1.exe')))return;
 try{
  const require=createRequire(join(root,'package.json'));
  const driver=(require('electron-updater') as {autoUpdater:DesktopUpdateDriver}).autoUpdater;
  const semver=require('semver') as {valid:(value:string)=>string|null;prerelease:(value:string)=>unknown[]|null;gt:(left:string,right:string)=>boolean};
  const pluginRoot=resolvePluginDir(process.env,app.getPath('home'));
  updater=createDesktopUpdater({updater:driver,installed:true,currentVersion:app.getVersion(),isStableNewerVersion:(next,current)=>Boolean(semver.valid(next)&&!semver.prerelease(next)&&semver.gt(next,current)),compatibility:async version=>({allowed:(await checkInstalledCompatibility(pluginRoot,version)).compatible}),notify:status=>{updateStatus=status;broadcast();}});
  void updater.start();
 }catch{updateStatus={state:'failed',message:'Automatic updates could not start. Gen will keep the current version.'};broadcast();}
}
async function closeApplication(){
 let activeWorkAtClose=true,savedStateFlushed=false;
 try{activeWorkAtClose=signInFlows.isBusy()||(await backendRequest('harness.update.readiness')).idle!==true;}catch{/* On probe failure keep the safe default and still confirm the close. */}
 const closeAttempts=[...windows.values()].map(record=>requestClose(record));
 if((await Promise.all(closeAttempts)).some(allow=>!allow)){for(const entry of windows.values())cancelClose(entry);restartForUpdate=false;return;}
 const signInBeforeClose=signInFlows.current();
 try{await signInFlows.close();}catch{/* Unconfirmed native teardown must not trap the application in a half-closed state. */}
 const heldSignIn=signInFlows.current();
 // Any non-terminal sign-in custody — blocked, but also an in-flight cancel
 // whose teardown never confirmed — must survive shutdown as a blocked hold.
 // Clearing the hold for a 'cancelling' recovery would delete the guard
 // exactly while native cleanup is unconfirmed.
 if(heldSignIn&&['opening','waiting','cancelling','blocked'].includes(heldSignIn.state)){
  activeWorkAtClose=true;
  try{await writeSignInHold({...heldSignIn,state:'blocked'});}catch{savedStateFlushed=false;}
 }else if(signInBeforeClose){
  await clearSignInHold();
 }
 clearTimeout(saveTimer);try{await persistence.flush();}catch{layoutError=layoutWriteError='Workspace layout could not be saved.';}
 savedStateFlushed=!layoutError;
 try{await backendRequest('harness.layout.save',{layout:captureLayout()});}catch{savedStateFlushed=false;}
 if(!activeWorkAtClose&&savedStateFlushed&&updater){try{if((await backendRequest('harness.update.prepare')).idle!==true)activeWorkAtClose=true;}catch{activeWorkAtClose=true;}}
 quitting=true;powerKeeper?.dispose();powerKeeper=undefined;powerState={state:'off'};backendRestarts.shutdown();attentionPopups?.stop();attentionPopups=undefined;quickAsk?.stop();for(const record of [...windows.values()])destroyWindow(record);clearTimeout(saveTimer);
 try{await persistence.enqueue(async()=>{await mkdir(dirname(stateFile),{recursive:true});await writeFile(stateFile,JSON.stringify({version:1,startHiddenAtLogin,appZoom,windows:saved.slice(-24)}),{encoding:'utf8',mode:0o600});});}catch{savedStateFlushed=false;}
 const backendStoppedCleanly=await stopBackend();
 for(const browser of browsers.values())if(!browser.view.webContents.isDestroyed())browser.view.webContents.close({waitForBeforeUnload:false});
 try{await proxyPromise?.then(proxy=>proxy.close());}catch{savedStateFlushed=false;}tray?.destroy();
 const installing=await updater?.installAfterClose(()=>({activeWorkAtClose,osSessionEnding,savedStateFlushed,backendStoppedCleanly}),restartForUpdate);
 updater?.dispose();if(!installing){if(restartForUpdate&&!osSessionEnding)app.relaunch();app.exit(0);}
}

if(!app.requestSingleInstanceLock()){app.exit(0);}else{
 queueOpenProjectArgv(process.argv);
 app.on('second-instance',(_event,argv)=>{queueOpenProjectArgv(argv);void mainWindow().catch(()=>{});});
 app.on('window-all-closed',()=>{if(!quitting)app.quit();});
 app.on('before-quit',event=>{if(quitting)return;event.preventDefault();if(quitPending)return;quitPending=true;void closeApplication().catch(()=>{for(const record of windows.values())cancelClose(record);}).finally(()=>{quitPending=false;if(!quitting)restartForUpdate=false;});});
 void app.whenReady().then(async()=>{
  startupDiagnostic('app-ready');
  if(!Number.isInteger(backendPort)||backendPort<1024||backendPort>65535||(!Number.isInteger(widgetPort)||widgetPort<1024||widgetPort>65535||backendPort===widgetPort))throw Error('Desktop backend ports are invalid');
  await loadSaved();await restoreSignInHold();await loadBookmarks();startupDiagnostic('layout-ready');registerIpc();
  session.fromPartition('persist:harness').setSpellCheckerEnabled(false);
  powerMonitor.on('shutdown',()=>{osSessionEnding=true;});
  powerMonitor.on('resume',()=>powerKeeper?.schedule());
  installApplicationMenu();installTray();startupDiagnostic('shell-ready');
  hiddenLaunch=process.argv.includes(LOGIN_ITEM_ARG)&&startHiddenAtLogin&&tray!==undefined;if(hiddenLaunch)startupDiagnostic('hidden-start');
  if(!hiddenLaunch)startupTimer=setTimeout(()=>{if(quitting||quitPending)return;startup=new BrowserWindow({width:420,height:190,...nativeTitlebarOptions(process.platform),resizable:false,maximizable:false,minimizable:false,title:'Opening Gen V1',autoHideMenuBar:true,backgroundColor:'#0f0f0f',icon:join(dirname(fileURLToPath(import.meta.url)),'icon.png'),webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});startup.webContents.setWindowOpenHandler(()=>({action:'deny'}));startup.webContents.on('will-navigate',event=>event.preventDefault());void startup.loadFile(join(dirname(fileURLToPath(import.meta.url)),'startup.html')).catch(()=>{});},1200);
  await startBackend();if(quitting)return;powerKeeper=createPowerKeeper({api:powerSaveBlocker,read:async()=>await backendRequest('harness.power.read') as unknown as {tasks:number;schedules:number;keepAwakeTasks:boolean;keepAwakeSchedules:boolean},onChange:state=>{powerState=state;tray?.setToolTip(trayTooltip());broadcast();}});void quickAskHost().start().catch(error=>console.warn('Quick ask startup failed:',String(error instanceof Error?error.message:error).slice(0,200)));if(hostLayout)saved=reconcileSavedWindows(saved,hostLayout.windows.map(entry=>({...entry,open:true})));const initial=structuredClone(saved.filter(entry=>entry.open&&entry.surface.kind!=='main')),savedDocked=saved.find(entry=>entry.surface.kind==='main')?.dockedBrowserId;startupDiagnostic('main-opening');const main=await mainWindow();startupDiagnostic('main-ready');clearTimeout(startupTimer);startup?.destroy();startup=undefined;if(savedDocked)moveBrowser(browserRecord(savedDocked),main,true);
  const failures:string[]=[];for(const entry of initial)try{await openSurface(entry.surface);}catch(error){failures.push(displayTitle(entry.surface)+': '+String(error instanceof Error?error.message:error));}
  restoringLayout=false;if(failures.length){layoutRestoreFailed=true;layoutError='Some saved windows could not restore. Their layout is retained: '+failures.join('; ').slice(0,800);broadcast();}else if(!layoutError)persist();
  startUpdater();startAttention();
  const displaysChanged=()=>{attentionPopups?.displayChanged();const all=displays();for(const record of windows.values()){record.monitorRescued=!!record.placement&&!all.some(display=>display.id===record.placement!.displayId);applyPlacement(record,restoreDesktopPlacement(record.placement,all,surfaceSize(record.surface)));}installApplicationMenu();};screen.on('display-removed',displaysChanged);screen.on('display-added',displaysChanged);screen.on('display-metrics-changed',displaysChanged);startupSettled=true;
 }).catch(async error=>{if(quitting)return;startupDiagnostic('startup-failed',startupErrorDiagnostic(error));startupSettled=true;clearTimeout(startupTimer);startup?.destroy();startup=undefined;const message=String(error instanceof Error?error.message:error).slice(0,1200);process.stderr.write('Gen V1 startup failed: '+message+'\n');quitting=true;await stopBackend();if(!testData)await dialog.showMessageBox({type:'error',title:'Gen V1 could not start',message,buttons:['Close']});app.exit(1);});
}
