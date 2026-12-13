import {pluginSurfaceSchema,type PluginSurface} from '../plugins/contracts.ts';
interface DesktopWorkspaceEvent {seq:number;id:string;type:string;threadId:string|null;payload:unknown;occurredAt:string}
type DesktopWorkspaceTab = 'launcher' | 'files' | 'diff' | 'output' | 'usage' | 'notes' | 'artifact' | 'context' | 'terminal' | 'pull-request' | 'linked-pull-requests';
type DesktopPluginSurface=PluginSurface;
export type DesktopSurface =
  | {kind:'main'}
  | DesktopPluginSurface
  | {kind:'navigation';threadId?:string}
  | {kind:'workspace';threadId?:string;tab?:DesktopWorkspaceTab;artifactId?:string;panelId?:string}
  | {kind:'plan'|'usage'|'thread';threadId:string}
  | {kind:'artifact';threadId:string;artifactId:string}
  | {kind:'agent';threadId:string;agentId:string}
  | {kind:'browser';browserId:string}
  | {kind:'quick-ask'};
export interface DesktopBrowserFindState {open:boolean;openRequest:number;query:string;ordinal:number;matches:number;searching:boolean;error?:string}
export interface DesktopBrowserState {url:string;title:string;canGoBack:boolean;canGoForward:boolean;loading:boolean;error?:string;find?:DesktopBrowserFindState}
export interface DesktopBounds {x:number;y:number;width:number;height:number}
export interface DesktopLayoutEntry {surface:DesktopSurface;bounds:DesktopBounds;visible:boolean;alwaysOnTop:boolean;dockedBrowserId?:string;displayId?:string;placement?:{displayId:string;workArea:DesktopBounds;bounds:DesktopBounds}}
export interface DesktopLayout {version:1;windows:DesktopLayoutEntry[]}
export type DesktopWindowControl={windowId:string;type:'visibility';visible:boolean}|{windowId:string;type:'always-on-top';enabled:boolean};
export interface DesktopWindowInfo {id:string;surface:DesktopSurface;ready:boolean;minimized:boolean;visible?:boolean;alwaysOnTop?:boolean;bounds?:DesktopBounds;displayId?:string}
interface DesktopUpdateStatus {state:'unavailable'|'idle'|'checking'|'current'|'downloading'|'ready'|'deferred'|'failed'|'installing';message:string;version?:string;percent?:number}
export interface DesktopBrowserBookmark {id:string;url:string;title:string;createdAt:string;updatedAt:string}
interface DesktopBrowserBookmarks {revision:number;items:DesktopBrowserBookmark[];limit:number;notice?:string}
export interface DesktopPowerState {state:'off'|'idle'|'holding'|'unavailable';reason?:'tasks'|'schedules'|'both'}
export interface DesktopState {windows:DesktopWindowInfo[];browser?:DesktopBrowserState;dockedBrowser?:{browserId:string;state:DesktopBrowserState};browserBookmarks?:DesktopBrowserBookmarks;focusSurface?:DesktopSurface;backendError?:string;layoutError?:string;closeCancelled?:boolean;update?:DesktopUpdateStatus;nativeTitleBar?:boolean;appZoom?:{factor:number;sequence:number;origin?:string};power?:DesktopPowerState}
export interface DesktopContext extends DesktopState {windowId:string;surface:DesktopSurface}
export const DESKTOP_WORKSPACE_EVENT_BYTE_LIMIT=256*1024;
export interface DesktopWorkspaceChange {connected:boolean;sequence:number;event?:DesktopWorkspaceEvent;gap?:boolean}
export type QuickAskRegistration='off'|'ready'|'in-use'|'invalid';
export interface QuickAskConfig {enabled:boolean;shortcut:string}
export interface QuickAskContext {currentThreadId:string|null;currentThreadTitle:string|null;currentThreadSendable:boolean;currentProjectId:string|null;currentProjectName:string|null}
export interface QuickAskOpen extends QuickAskContext {target:'new'|'current'}
export type DesktopBrowserWidthPreset = 'fit' | 390 | 768;
/** Typed acknowledgement returned for `bounds` commands that opt in with
 * `widthPreset`. `effective` is 'fit' when the requested preset cannot fit the
 * validated slot; `fallback` explains why. Widths are viewport CSS pixels after
 * owner/content zoom quantization, not requested labels. */
export interface DesktopBrowserBoundsResult {
  kind:'bounds';
  requested:DesktopBrowserWidthPreset;
  effective:DesktopBrowserWidthPreset;
  /** Applied native rectangle in owner CSS coordinates (gutter decoration only). */
  bounds:DesktopBounds;
  actualWidth:number;
  availableWidth:number;
  availability:{390:boolean;768:boolean};
  hidden:boolean;
  fallback?:'insufficient-space';
}
export type DesktopBrowserCommand = {type:'open'}|{type:'close'}|{type:'navigate';url:string}|{type:'back'|'forward'|'reload'|'stop'}|{type:'bounds';bounds:{x:number;y:number;width:number;height:number};widthPreset?:DesktopBrowserWidthPreset}|{type:'find-open'}|{type:'find-query';query:string}|{type:'find-next'}|{type:'find-prev'}|{type:'find-close'}|{type:'bookmark-add';keepQuery?:boolean}|{type:'bookmark-update';id:string;title?:string;keepQuery?:boolean}|{type:'bookmark-remove';id:string}|{type:'bookmark-restore';bookmark:DesktopBrowserBookmark}|{type:'bookmark-open';id:string}|{type:'bookmark-notice-dismiss'}|{type:'overlay';open:boolean};
export const DESKTOP_BROWSER_FIND_QUERY_LIMIT=1024;
type DesktopProjectPathAction = 'reveal'|'open';
export interface DesktopProjectPathRequest {projectId:string;threadId?:string;path:string;action:DesktopProjectPathAction}
export interface DesktopProjectPathResult {action:DesktopProjectPathAction}
export interface DesktopMemoryExportResult {status:'saved'|'cancelled';admitted:true;filename:string;bytes:number;sha256:string}
export interface DesktopSettingsExportResult {status:'saved'|'cancelled';admitted:true;filename:string;bytes:number;sha256:string}
type ExplorerIntegrationState='enabled'|'disabled'|'partial'|'unknown';
export interface ExplorerIntegrationStatus {state:ExplorerIntegrationState;enabled:boolean;marker:0|1|null}
export type DesktopThreadExportResult = DesktopMemoryExportResult;
interface DesktopThreadExportRequest {threadId:string;filename:string;content:string}
export interface DesktopLoginItemState {available:boolean;openAtLogin:boolean;enabledByWindows:boolean;startHidden:boolean}
export interface DesktopLoginItemChange {openAtLogin:boolean;startHidden:boolean}
export interface DesktopSpellcheckState {enabled:boolean;language:string|null}
export interface DesktopSpellcheckLanguages {platformManaged:boolean;available:string[]}

export const PERSONAL_INSTRUCTIONS_CHANNEL = 'harness-desktop:personal-instructions';

export interface DesktopBridge {
  exportProjectMemory?(serializedExport:string):Promise<DesktopMemoryExportResult>;
  saveTerminalOutput?(payload:{text:string;filename:string}):Promise<{status:'saved'|'cancelled';bytes?:number}>;
  exportSettings?(serialized:string,filename:string):Promise<DesktopSettingsExportResult>;
  projectPath?(request:DesktopProjectPathRequest):Promise<DesktopProjectPathResult>;
  exportThreadMarkdown?(payload:DesktopThreadExportRequest):Promise<DesktopThreadExportResult>;
  savePatch?(request:DesktopPatchSaveRequest):Promise<DesktopPatchSaveResult>;
  onAttentionOpen?(listener:(threadId:string)=>void):()=>void;
  openAttention?(eventId:string):Promise<void>;
  setSpellcheck?(state:DesktopSpellcheckState):Promise<void>;
  spellcheckLanguages?():Promise<DesktopSpellcheckLanguages>;
  setTheme?(theme:'light'|'dark'):Promise<void>;
  update?(action:'check'|'restart'):Promise<DesktopUpdateStatus>;
  getContext():Promise<DesktopContext>;
  ready():Promise<DesktopContext>;
  detach(surface:DesktopSurface):Promise<DesktopWindowInfo>;
  reattach():Promise<void>;
  minimize():Promise<void>;
  openGitHubDevice?():Promise<void>;
  signIn(provider?:string,accountId?:string):Promise<void | import('../contracts/authentication.ts').AccountLoginFlow>;
  signInStatus?(flowId:string):Promise<import('../contracts/authentication.ts').AccountLoginFlow|null>;
  activeSignIn?():Promise<import('../contracts/authentication.ts').AccountLoginFlow|null>;
  cancelSignIn?(flowId:string):Promise<import('../contracts/authentication.ts').AccountLoginFlow>;
  resetBounds():Promise<void>;
  focus(windowId:string):Promise<void>;
  list():Promise<DesktopWindowInfo[]>;
  control?(command:DesktopWindowControl):Promise<void>;
  captureLayout?():Promise<DesktopLayout>;
  applyLayout?(layout:DesktopLayout):Promise<void>;
  loginItem?():Promise<DesktopLoginItemState>;
  setLoginItem?(change:DesktopLoginItemChange):Promise<DesktopLoginItemState>;
  openStartupApps?():Promise<void>;
  browser(command:DesktopBrowserCommand):Promise<void | DesktopBrowserBoundsResult>;
  openExternal?(url:string):Promise<void>;
  personalInstructions?(action:'open'|'reveal'):Promise<void>;
  zoom(command:'in'|'out'|'reset'):Promise<void>;
  setZoomKeyPassthrough(active:boolean):Promise<void>;
  onState(listener:(state:DesktopState)=>void):()=>void;
  onCloseRequested(handler:()=>Promise<boolean>):()=>void;
  onWorkspaceChanged?(listener:(change:DesktopWorkspaceChange)=>void):()=>void;
  setQuickAskConfig?(config:QuickAskConfig):Promise<QuickAskRegistration>;
  setQuickAskContext?(context:QuickAskContext):Promise<void>;
  onQuickAskRegistration?(listener:(state:QuickAskRegistration)=>void):()=>void;
  quickAskHide?():Promise<void>;
  quickAskResize?(height:number):Promise<void>;
  quickAskSent?(result:{threadId:string;target:'new'|'current'}):Promise<void>;
  onQuickAskOpen?(listener:(value:QuickAskOpen)=>void):()=>void;
  onOpenProjectRequest?(listener:(path:string)=>void|Promise<void>):()=>void;
  explorerIntegration?:{get():Promise<ExplorerIntegrationStatus>;set(enabled:boolean):Promise<ExplorerIntegrationStatus>};
}

export interface DesktopPatchSaveRequest {filename:string;contentBase64:string;sha256:string;threadId?:string}
export type DesktopPatchSaveResult = DesktopMemoryExportResult;
export const DESKTOP_CHANNELS={memoryExport:'harness-desktop:memory-export',patchSave:'harness-desktop:patch-save',terminalOutputSave:'harness-desktop:terminal-output-save',settingsExport:'harness-desktop:settings-export',threadExport:'harness-desktop:thread-export',attentionOpen:'harness-desktop:attention-open',attentionSelected:'harness-desktop:attention-selected',attentionPopupCards:'harness-attention:cards',attentionPopupAction:'harness-attention:action',theme:'harness-desktop:theme',update:'harness-desktop:update',context:'harness-desktop:context',ready:'harness-desktop:ready',detach:'harness-desktop:detach',reattach:'harness-desktop:reattach',minimize:'harness-desktop:minimize',openGitHubDevice:'harness-desktop:open-github-device',signIn:'harness-desktop:sign-in',signInStatus:'harness-desktop:sign-in-status',activeSignIn:'harness-desktop:active-sign-in',cancelSignIn:'harness-desktop:cancel-sign-in',reset:'harness-desktop:reset',focus:'harness-desktop:focus',list:'harness-desktop:list',browser:'harness-desktop:browser',openExternal:'harness-desktop:open-external',zoom:'harness-desktop:zoom',zoomKeys:'harness-desktop:zoom-keys',state:'harness-desktop:state',closeRequest:'harness-desktop:close-request',closeAnswer:'harness-desktop:close-answer',workspaceChanged:'harness-desktop:workspace-changed',control:'harness-desktop:control',captureLayout:'harness-desktop:capture-layout',applyLayout:'harness-desktop:apply-layout',quickAskConfig:'harness-desktop:quick-ask-config',quickAskContext:'harness-desktop:quick-ask-context',quickAskRegistration:'harness-desktop:quick-ask-registration',quickAskHide:'harness-desktop:quick-ask-hide',quickAskResize:'harness-desktop:quick-ask-resize',quickAskSent:'harness-desktop:quick-ask-sent',quickAskOpen:'harness-desktop:quick-ask-open',openProject:'harness-desktop:open-project',openProjectReady:'harness-desktop:open-project-ready',openProjectNotReady:'harness-desktop:open-project-not-ready',openProjectAck:'harness-desktop:open-project-ack',loginItem:'harness-desktop:login-item',setLoginItem:'harness-desktop:set-login-item',openStartupApps:'harness-desktop:open-startup-apps',projectPath:'harness-desktop:project-path',explorerIntegrationGet:'harness-desktop:explorer-integration-get',explorerIntegrationSet:'harness-desktop:explorer-integration-set',spellcheck:'harness-desktop:spellcheck',spellcheckLanguages:'harness-desktop:spellcheck-languages'} as const;
const kinds=new Set(['main','navigation','workspace','plan','usage','thread','artifact','agent','browser','plugin','quick-ask']);
const tabs=new Set(['launcher','files','diff','output','usage','notes','artifact','context','terminal','pull-request','linked-pull-requests']);
export function desktopId(value:unknown):value is string{return typeof value==='string'&&value.length<=200&&/^[a-zA-Z0-9_.:-]+$/.test(value)&&!['__proto__','prototype','constructor'].includes(value);}
export function parseDesktopSurface(value:unknown):DesktopSurface {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype)throw Error('Invalid desktop surface');
  const record=value as Record<string,unknown>,kind=record.kind;
  if(typeof kind!=='string'||!kinds.has(kind))throw Error('Unknown desktop surface');
  const allowed=new Set(['kind']);
  if(['navigation','workspace','plan','usage','thread','artifact','agent'].includes(kind))allowed.add('threadId');
  if(kind==='workspace'){allowed.add('tab');allowed.add('artifactId');allowed.add('panelId');}
  if(kind==='artifact')allowed.add('artifactId');if(kind==='agent')allowed.add('agentId');if(kind==='browser')allowed.add('browserId');
  if(kind==='plugin')for(const key of ['pluginId','scopeId','surfaceId','resourceId'])allowed.add(key);
  if(Object.keys(record).some(key=>!allowed.has(key)))throw Error('Unknown desktop surface property');
  for(const key of ['threadId','artifactId','agentId','browserId','panelId'])if(Object.hasOwn(record,key)&&!desktopId(record[key]))throw Error('Invalid desktop surface identity');
  if(['plan','usage','thread','artifact','agent'].includes(kind)&&!desktopId(record.threadId))throw Error('A task identity is required');
  if(kind==='artifact'&&!desktopId(record.artifactId)||kind==='agent'&&!desktopId(record.agentId)||kind==='browser'&&!desktopId(record.browserId))throw Error('A surface identity is required');
  if(record.tab!==undefined&&(typeof record.tab!=='string'||!tabs.has(record.tab)))throw Error('Unknown workspace tab');
  if(kind==='workspace'&&record.tab==='artifact'&&(!desktopId(record.artifactId)||!desktopId(record.threadId)))throw Error('An artifact workspace needs task and artifact identities');
  if(kind==='plugin')return pluginSurfaceSchema.parse(record);
  return {...record} as DesktopSurface;
}
export function desktopSurfaceKey(surface:DesktopSurface):string {
  const parsed=parseDesktopSurface(surface);
  if(parsed.kind==='plugin')return [parsed.kind,parsed.pluginId,parsed.scopeId,parsed.surfaceId,parsed.resourceId??''].join('|');
  if(parsed.kind==='workspace'&&parsed.tab==='artifact')return desktopSurfaceKey({kind:'artifact',threadId:parsed.threadId!,artifactId:parsed.artifactId!});
  return [parsed.kind,'threadId'in parsed?parsed.threadId:'','artifactId'in parsed?parsed.artifactId:'','agentId'in parsed?parsed.agentId:'','browserId'in parsed?parsed.browserId:'','tab'in parsed?parsed.tab:'',...('panelId'in parsed?[parsed.panelId]:[])].join('|');
}

function strictRecord(value:unknown,keys:string[]):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype||Object.keys(value).some(key=>!keys.includes(key)))throw Error('Invalid desktop layout');return value as Record<string,unknown>;}
function parseBounds(value:unknown):DesktopBounds{const record=strictRecord(value,['x','y','width','height']);if(!['x','y','width','height'].every(key=>typeof record[key]==='number'&&Number.isFinite(record[key])&&Math.abs(record[key] as number)<=100000)||Number(record.width)<1||Number(record.height)<1)throw Error('Invalid desktop bounds');return {...record} as unknown as DesktopBounds;}
export function parseDesktopLayout(value:unknown):DesktopLayout {
 const record=strictRecord(value,['version','windows']);if(record.version!==1||!Array.isArray(record.windows)||record.windows.length<1||record.windows.length>24)throw Error('A workspace needs between 1 and 24 native windows');
 const keys=new Set<string>();let mains=0;
 const windows=record.windows.map(raw=>{const entry=strictRecord(raw,['surface','bounds','visible','alwaysOnTop','displayId','placement','dockedBrowserId']),surface=parseDesktopSurface(entry.surface),key=desktopSurfaceKey(surface);if(keys.has(key))throw Error('Duplicate native surface');keys.add(key);if(surface.kind==='main')mains++;if(entry.dockedBrowserId!==undefined&&(surface.kind!=='main'||!desktopId(entry.dockedBrowserId)))throw Error('Invalid docked browser custody');if(typeof entry.visible!=='boolean'||typeof entry.alwaysOnTop!=='boolean')throw Error('Invalid native window preferences');if(entry.displayId!==undefined&&(typeof entry.displayId!=='string'||entry.displayId.length<1||entry.displayId.length>80))throw Error('Invalid display identity');let placement:DesktopLayoutEntry['placement'];if(entry.placement!==undefined){const p=strictRecord(entry.placement,['displayId','workArea','bounds']);if(typeof p.displayId!=='string'||p.displayId.length<1||p.displayId.length>80)throw Error('Invalid display placement');placement={displayId:p.displayId,workArea:parseBounds(p.workArea),bounds:parseBounds(p.bounds)};}return {surface,bounds:parseBounds(entry.bounds),visible:entry.visible,alwaysOnTop:entry.alwaysOnTop,...(entry.dockedBrowserId!==undefined?{dockedBrowserId:entry.dockedBrowserId as string}:{}),...(entry.displayId!==undefined?{displayId:entry.displayId as string}:{}),...(placement?{placement}:{})};});
 if(mains!==1)throw Error('A workspace must retain its main window');const docked=windows.find(entry=>entry.surface.kind==='main')?.dockedBrowserId;if(docked&&windows.some(entry=>entry.surface.kind==='browser'&&entry.surface.browserId===docked))throw Error('Duplicate native browser custody');return {version:1,windows};
}
export interface DesktopSettingsExportRequest {serialized:string;filename:string}
export function parseDesktopSettingsExportRequest(value:unknown):DesktopSettingsExportRequest {let record:Record<string,unknown>;try{record=strictRecord(value,['serialized','filename']);}catch{throw Error('Invalid settings export');}if(typeof record.serialized!=='string'||record.serialized.length>65536)throw Error('Invalid settings export');if(typeof record.filename!=='string'||!/^gen-settings-\d{4}-\d{2}-\d{2}\.json$/.test(record.filename))throw Error('Invalid settings export');return {serialized:record.serialized,filename:record.filename};}
export function parseDesktopLoginItemChange(value:unknown):DesktopLoginItemChange {const record=strictRecord(value,['openAtLogin','startHidden']);if(typeof record.openAtLogin!=='boolean'||typeof record.startHidden!=='boolean')throw Error('Invalid sign-in setting');return {openAtLogin:record.openAtLogin,startHidden:record.startHidden};}
export function parseDesktopWindowControl(value:unknown):DesktopWindowControl {const record=strictRecord(value,['windowId','type','visible','enabled']);if(!desktopId(record.windowId))throw Error('Invalid window identity');if(record.type==='visibility'&&Object.keys(record).length===3&&typeof record.visible==='boolean')return {windowId:record.windowId,type:'visibility',visible:record.visible};if(record.type==='always-on-top'&&Object.keys(record).length===3&&typeof record.enabled==='boolean')return {windowId:record.windowId,type:'always-on-top',enabled:record.enabled};throw Error('Invalid window control');}
const DESKTOP_OPEN_BLOCKED=new Set(['exe','com','bat','cmd','ps1','psm1','psd1','vbs','vbe','js','jse','wsf','wsh','msi','msp','msix','appx','appxbundle','scr','pif','lnk','url','reg','hta','cpl','jar','application','appref-ms','msc','scf','inf','sys','dll','sh']);
/** Programs and scripts open through the real shell name's last extension; no extension is allowed. */
export function desktopOpenBlocked(name:string):boolean {const index=name.lastIndexOf('.');return index>=0&&DESKTOP_OPEN_BLOCKED.has(name.slice(index+1).toLowerCase());}
export function parseDesktopProjectPathRequest(value:unknown):DesktopProjectPathRequest {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype)throw Error('Invalid project path request');
  const record=value as Record<string,unknown>;
  if(Object.keys(record).some(key=>!['projectId','threadId','path','action'].includes(key)))throw Error('Invalid project path request');
  if(!desktopId(record.projectId))throw Error('Invalid project identity');
  if(record.threadId!==undefined&&!desktopId(record.threadId))throw Error('Invalid thread identity');
  if(typeof record.path!=='string'||record.path.length<1||record.path.length>1024)throw Error('Invalid project path');
  if(record.action!=='reveal'&&record.action!=='open')throw Error('Invalid project path action');
  return{projectId:record.projectId,...(record.threadId!==undefined?{threadId:record.threadId}:{}),path:record.path,action:record.action};
}
export function parseDesktopWorkspaceEvent(value:unknown):DesktopWorkspaceEvent|null {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype)return null;
  const record=value as Record<string,unknown>;
  if(!Object.hasOwn(record,'payload')||Object.keys(record).some(key=>!['seq','id','type','threadId','payload','occurredAt'].includes(key)))return null;
  if(!Number.isSafeInteger(record.seq)||(record.seq as number)<0)return null;
  if(typeof record.id!=='string'||record.id.length<1||record.id.length>200)return null;
  if(typeof record.type!=='string'||record.type.length<1||record.type.length>200)return null;
  if(record.threadId!==null&&(typeof record.threadId!=='string'||record.threadId.length<1||record.threadId.length>200))return null;
  if(typeof record.occurredAt!=='string'||record.occurredAt.length>64)return null;
  return {seq:record.seq as number,id:record.id,type:record.type,threadId:record.threadId,payload:record.payload,occurredAt:record.occurredAt};
}
export function parseDesktopWorkspaceChange(value:unknown):DesktopWorkspaceChange|null {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype)return null;
  const record=value as Record<string,unknown>;
  if(Object.keys(record).some(key=>!['connected','sequence','event','gap'].includes(key)))return null;
  if(typeof record.connected!=='boolean'||!Number.isSafeInteger(record.sequence)||(record.sequence as number)<0)return null;
  if(record.gap!==undefined&&typeof record.gap!=='boolean')return null;
  let event:DesktopWorkspaceEvent|undefined;
  if(record.event!==undefined){
    if(record.gap===true)return null;
    const parsed=parseDesktopWorkspaceEvent(record.event);
    if(!parsed||parsed.seq!==record.sequence)return null;
    try{const serialized=JSON.stringify(parsed);if(typeof serialized!=='string'||new TextEncoder().encode(serialized).byteLength>DESKTOP_WORKSPACE_EVENT_BYTE_LIMIT)return null;}catch{return null;}
    event=parsed;
  }
  return {connected:record.connected,sequence:record.sequence as number,...(event?{event}:{}),...(record.gap!==undefined?{gap:record.gap}:{})};
}
declare global {interface Window {harnessDesktop?:DesktopBridge}}
