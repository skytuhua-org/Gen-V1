import {isIP} from 'node:net';
import {lookup} from 'node:dns/promises';
import {DESKTOP_CHANNELS,DESKTOP_BROWSER_FIND_QUERY_LIMIT,desktopSurfaceKey,parseDesktopSurface,type DesktopSurface,type DesktopBrowserCommand,type DesktopBrowserWidthPreset,type DesktopBrowserBookmark} from '../../packages/desktop-contract/index.ts';
import {pluginFrameSource} from '../../packages/plugins/frame-protocol.ts';
import {pluginSurfaceSchema} from '../../packages/plugins/contracts.ts';
export type { DesktopBounds } from '../../packages/desktop-contract/index.ts';
import type { DesktopBounds } from '../../packages/desktop-contract/index.ts';
export function clampDesktopBounds(value:Partial<DesktopBounds>|undefined,areas:DesktopBounds[],size={width:1000,height:740}):DesktopBounds {
 const displays=areas.filter(area=>[area.x,area.y,area.width,area.height].every(Number.isFinite)&&area.width>0&&area.height>0);
 const fallback=displays[0]??{x:0,y:0,width:1280,height:800};
 const preferred=value&&Number.isFinite(value.x)&&Number.isFinite(value.y)?displays.map(area=>({area,overlap:Math.max(0,Math.min(value.x!+(Number.isFinite(value.width)?Math.max(1,value.width!):size.width),area.x+area.width)-Math.max(value.x!,area.x))*Math.max(0,Math.min(value.y!+(Number.isFinite(value.height)?Math.max(1,value.height!):size.height),area.y+area.height)-Math.max(value.y!,area.y))})).sort((a,b)=>b.overlap-a.overlap).find(item=>item.overlap>0)?.area:undefined;
 const area=preferred??fallback,width=Math.min(area.width,Math.max(Math.min(320,area.width),Number.isFinite(value?.width)?value!.width!:size.width)),height=Math.min(area.height,Math.max(Math.min(160,area.height),Number.isFinite(value?.height)?value!.height!:size.height));
 const x=preferred?Math.max(area.x,Math.min(value!.x!,area.x+area.width-width)):area.x+Math.round((area.width-width)/2),y=preferred?Math.max(area.y,Math.min(value!.y!,area.y+area.height-height)):area.y+Math.round((area.height-height)/2);
 return {x:Math.round(x),y:Math.round(y),width:Math.round(width),height:Math.round(height)};
}
export function trustedDesktopUrl(origin:string,id:string,launchToken?:string):string {const url=new URL('/?desktopWindow='+encodeURIComponent(id),origin);if(launchToken)url.hash='launch='+encodeURIComponent(launchToken);return url.href;}
/** Only canonical plug-in frame URLs and the existing separate widget shell
 * can enter native subframes. The host route checks installed declarations;
 * main-frame/sender checks remain independent. */
export function trustedDesktopSubframe(raw:string,origin:string,widgetOrigin:string):boolean {
 try{
  const url=new URL(raw);if(url.username||url.password)return false;
  if(url.origin===widgetOrigin)return /^\/widget\/[^/]+\/[1-9]\d*$/.test(url.pathname);
  if(url.origin!==new URL(origin).origin)return false;
  const match=/^\/plugins\/([^/]+)\/frame$/.exec(url.pathname),session=url.searchParams.get('session'),theme=url.searchParams.get('theme');
  if(!match||!session||(theme!=='light'&&theme!=='dark'))return false;
  const surface=url.searchParams.has('scopeId')||url.searchParams.has('surfaceId')||url.searchParams.has('resourceId')?pluginSurfaceSchema.parse({kind:'plugin',pluginId:match[1],scopeId:url.searchParams.get('scopeId'),surfaceId:url.searchParams.get('surfaceId'),...(url.searchParams.has('resourceId')?{resourceId:url.searchParams.get('resourceId')}:{})}):undefined;
  const workspace=url.searchParams.has('workspace')||url.searchParams.has('view')?{id:url.searchParams.get('workspace')??'',title:'Workspace',entryView:url.searchParams.get('view')??''}:undefined;
  return raw===new URL(pluginFrameSource(match[1],session,theme,surface,workspace),origin).href;
 }catch{return false;}
}
const pluginChannels=new Set<string>([DESKTOP_CHANNELS.theme,DESKTOP_CHANNELS.context,DESKTOP_CHANNELS.ready,DESKTOP_CHANNELS.list,DESKTOP_CHANNELS.control,DESKTOP_CHANNELS.minimize,DESKTOP_CHANNELS.reset,DESKTOP_CHANNELS.focus,DESKTOP_CHANNELS.closeAnswer,DESKTOP_CHANNELS.detach,DESKTOP_CHANNELS.reattach,DESKTOP_CHANNELS.zoom]);
export function pluginDesktopChannelAllowed(channel:string){return pluginChannels.has(channel);}
export function pluginDesktopRequiresGrant(channel:string){return channel!==DESKTOP_CHANNELS.closeAnswer;}
export function nativeTitlebarTheme(value:unknown){if(value!=='light'&&value!=='dark')throw Error('Invalid window theme.');return {color:value==='light'?'#ffffff':'#0f0f0f',symbolColor:value==='light'?'#1f1f1f':'#eeeeee',height:42};}
export function nativeTitlebarOptions(platform:string){return platform==='win32'?{titleBarStyle:'hidden' as const,titleBarOverlay:nativeTitlebarTheme('dark')}:{ };}
export function desktopSurfaceAllowed(surface:DesktopSurface):boolean {parseDesktopSurface(surface);return true;}
/** Validates a detached-view request's surface identity before the window factory
 * admits it. The existing-window list is deliberately unused: the factory decides
 * create-vs-focus by surface key, so this policy only rejects malformed identities.
 * The parameter stays for the stable policy signature exercised by the tests. */
export function requireExistingDetachedSurface(surface:DesktopSurface,_existing:DesktopSurface[]):void {
 parseDesktopSurface(surface);
}
export function isTrustedDesktopSender(expected:{id:number;url:string},sender:{id:number;url:string;mainFrame:boolean}):boolean{return sender.mainFrame&&sender.id===expected.id&&sender.url===expected.url;}
export function parseBrowserCommand(raw:unknown):DesktopBrowserCommand {
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.getPrototypeOf(raw)!==Object.prototype)throw Error('Invalid browser command');
 const value=raw as Record<string,unknown>;
 if(value.type==='open'&&Object.keys(value).length===1)return {type:'open'};
 if(value.type==='navigate'&&Object.keys(value).length===2&&typeof value.url==='string'&&value.url.length<=4096)return {type:'navigate',url:value.url};
 if(value.type==='bounds'&&[2,3].includes(Object.keys(value).length)&&value.bounds&&typeof value.bounds==='object'&&!Array.isArray(value.bounds)){const bounds=value.bounds as Record<string,unknown>;const preset=value.widthPreset;if(Object.keys(bounds).length===4&&['x','y','width','height'].every(key=>typeof bounds[key]==='number'&&Number.isFinite(bounds[key])&&Math.abs(bounds[key] as number)<=20000)&&(preset===undefined||preset==='fit'||preset===390||preset===768))return {type:'bounds',bounds:bounds as unknown as DesktopBounds,...(preset!==undefined?{widthPreset:preset as DesktopBrowserWidthPreset}:{})};}
 if(value.type==='find-query'&&Object.keys(value).length===2&&typeof value.query==='string'&&value.query.length<=DESKTOP_BROWSER_FIND_QUERY_LIMIT)return {type:'find-query',query:value.query};
 if(['back','forward','reload','stop','close','find-open','find-next','find-prev','find-close'].includes(String(value.type))&&Object.keys(value).length===1)return {type:value.type as 'back'|'forward'|'reload'|'stop'|'close'|'find-open'|'find-next'|'find-prev'|'find-close'};
 const keys=Object.keys(value),uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value.id)),title=value.title===undefined||typeof value.title==='string'&&value.title.trim().length>=1&&value.title.trim().length<=120,query=value.keepQuery===undefined||typeof value.keepQuery==='boolean';
 if(value.type==='bookmark-add'&&keys.every(key=>['type','keepQuery'].includes(key))&&query)return value.keepQuery===undefined?{type:'bookmark-add'}:{type:'bookmark-add',keepQuery:value.keepQuery as boolean};
 if(value.type==='bookmark-update'&&keys.every(key=>['type','id','title','keepQuery'].includes(key))&&uuid&&title&&query){const command:DesktopBrowserCommand={type:'bookmark-update',id:value.id as string};if(value.title!==undefined)command.title=(value.title as string).trim();if(value.keepQuery!==undefined)command.keepQuery=value.keepQuery as boolean;return command;}
 if((value.type==='bookmark-remove'||value.type==='bookmark-open')&&keys.length===2&&uuid)return {type:value.type,id:value.id as string};
 if(value.type==='bookmark-restore'&&keys.length===2&&value.bookmark&&typeof value.bookmark==='object'&&!Array.isArray(value.bookmark)){const bookmark=value.bookmark as Record<string,unknown>;if(Object.keys(bookmark).length===5&&/^[0-9a-f-]{36}$/i.test(String(bookmark.id))&&typeof bookmark.url==='string'&&typeof bookmark.title==='string'&&bookmark.title.trim().length>=1&&bookmark.title.trim().length<=120&&typeof bookmark.createdAt==='string'&&!Number.isNaN(Date.parse(bookmark.createdAt))&&typeof bookmark.updatedAt==='string'&&!Number.isNaN(Date.parse(bookmark.updatedAt)))try{remoteBrowserUrl(bookmark.url);return {type:'bookmark-restore',bookmark:bookmark as unknown as DesktopBrowserBookmark};}catch{}}
 if(value.type==='bookmark-notice-dismiss'&&keys.length===1)return {type:'bookmark-notice-dismiss'};
 if(value.type==='overlay'&&keys.length===2&&typeof value.open==='boolean')return {type:'overlay',open:value.open};
 throw Error('Invalid browser command');
}
export function publicAddress(address:string):boolean {
 const value=address.toLowerCase().replace(/^\[|\]$/g,'');
 if(isIP(value)===4){const parts=value.split('.').map(Number);return !(parts[0]===0||parts[0]===10||parts[0]===127||parts[0]>=224||parts[0]===169&&parts[1]===254||parts[0]===172&&parts[1]>=16&&parts[1]<=31||parts[0]===192&&(parts[1]===168||parts[1]===0&&(parts[2]===0||parts[2]===2)||parts[1]===88&&parts[2]===99)||parts[0]===100&&parts[1]>=64&&parts[1]<=127||parts[0]===198&&(parts[1]===18||parts[1]===19||parts[1]===51&&parts[2]===100)||parts[0]===203&&parts[1]===0&&parts[2]===113);}
 if(isIP(value)===6){if(value.startsWith('::ffff:'))return publicAddress(value.slice(7));const blocks=value.split(':');return /^[23]/.test(value)&&!value.startsWith('2002:')&&!value.startsWith('3fff:')&&!(blocks[0]==='2001'&&[0,2,0x10,0x20,0xdb8].includes(parseInt(blocks[1],16)));}
 return false;
}
export function externalLinkUrl(raw:unknown):URL {
 if(typeof raw!=='string'||raw.length===0||raw.length>2048||/[\u0000-\u0020\s]/.test(raw))throw Error('Invalid external link');
 let url:URL;try{url=new URL(raw);}catch{throw Error('Invalid external link');}
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||!url.hostname)throw Error('Only HTTP or HTTPS links can be opened');
 return url;
}
export function remoteBrowserUrl(raw:string):URL {
 if(raw.length>4096||/[\u0000-\u0020\\]/.test(raw))throw Error('Enter a public HTTP or HTTPS address');
 let url:URL;try{url=new URL(raw);}catch{throw Error('Enter a complete HTTP or HTTPS address');}
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||!url.hostname||url.hostname.endsWith('.')||url.hostname.toLowerCase()==='localhost'||url.hostname.toLowerCase().endsWith('.localhost')||url.hostname.toLowerCase().endsWith('.local')||!url.hostname.includes('.')&&!isIP(url.hostname.replace(/^\[|\]$/g,'')))throw Error('Only public HTTP or HTTPS pages are available in the browser');
 if(url.port&&Number(url.port)!==(url.protocol==='https:'?443:80))throw Error('The browser supports public HTTP port80 and HTTPS port443');
 const host=url.hostname.replace(/^\[|\]$/g,'');if(isIP(host)&&!publicAddress(host))throw Error('Local and private-network browser requests are blocked');return url;
}
export async function allowRemoteBrowserUrl(raw:string,resolver:(hostname:string)=>Promise<{address:string}[]>=hostname=>lookup(hostname,{all:true,verbatim:true})):Promise<boolean>{
 try{const url=remoteBrowserUrl(raw),host=url.hostname.replace(/^\[|\]$/g,'');if(isIP(host))return publicAddress(host);let timer:ReturnType<typeof setTimeout>|undefined;try{const addresses=await Promise.race([resolver(host),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('Lookup timed out')),2500);})]);return addresses.length>0&&addresses.length<=32&&addresses.every(item=>publicAddress(item.address));}finally{clearTimeout(timer);}}catch{return false;}
}
export function surfaceSize(surface:DesktopSurface){parseDesktopSurface(surface);return surface.kind==='main'||surface.kind==='thread'?{width:1440,height:960}:surface.kind==='browser'?{width:1160,height:860}:surface.kind==='quick-ask'?{width:640,height:72}:['plan','usage','navigation','agent','plugin'].includes(surface.kind)?{width:430,height:720}:{width:1000,height:800};}
export function needsEditorHandoff(target:DesktopSurface,source:DesktopSurface):boolean {
 if(target.kind==='plugin')return source.kind==='main'||source.kind==='plugin'&&desktopSurfaceKey(target)===desktopSurfaceKey(source);
 const editable=target.kind==='thread'||target.kind==='artifact'||target.kind==='workspace'&&target.tab==='artifact';if(!editable)return false;
 if(source.kind==='main')return true;
 return 'threadId'in target&&'threadId'in source&&target.threadId===source.threadId&&(source.kind==='thread'||source.kind==='artifact'||source.kind==='workspace');
}
