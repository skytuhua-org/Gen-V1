import {pluginSurfaceSchema,type PluginSurface} from './plugin-identity.ts';

type DesktopWorkspaceTab = 'launcher' | 'files' | 'diff' | 'output' | 'usage' | 'notes' | 'artifact' | 'context' | 'terminal' | 'pull-request' | 'linked-pull-requests';
type DesktopPluginSurface = PluginSurface;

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

export interface DesktopWorkspaceEvent {seq:number;id:string;type:string;threadId:string|null;payload:unknown;occurredAt:string}
export interface DesktopBounds {x:number;y:number;width:number;height:number}
export interface DesktopLayoutEntry {surface:DesktopSurface;bounds:DesktopBounds;visible:boolean;alwaysOnTop:boolean;dockedBrowserId?:string;displayId?:string;placement?:{displayId:string;workArea:DesktopBounds;bounds:DesktopBounds}}
export interface DesktopLayout {version:1;windows:DesktopLayoutEntry[]}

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
