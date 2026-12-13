import {DESKTOP_WORKSPACE_EVENT_BYTE_LIMIT,parseDesktopWorkspaceEvent,type DesktopWorkspaceChange} from '../../packages/desktop-contract/index.ts';
import type {WorkspaceEvent} from '../../packages/contracts/index.ts';

// Chromium shares six HTTP/1 connections across all trusted windows. Keep the
// one persistent workspace stream in Node's separate pool, and relay validated
// incremental workspace events (or sequence-only gap/resync signals) to windows.
export function workspaceEvents(origin:string,notify:(change:DesktopWorkspaceChange)=>void,launchToken?:string){
 if(!/^http:\/\/127\.0\.0\.1:[0-9]{4,5}$/.test(origin))throw Error('Workspace events require the owned loopback host');
 let stopped=false,sequence=0,connected=false,controller:AbortController|undefined,stream:ReadableStreamDefaultReader<Uint8Array>|undefined,wake:undefined|(()=>void),retry=250;
 const cancel=()=>{const pending=stream?.cancel().catch(()=>{});controller?.abort();return pending;};
 const publish=(online:boolean,event?:WorkspaceEvent)=>{
  connected=online;
  try{notify(event?{connected,sequence,event}:{connected,sequence});}catch{/* Renderer delivery must not interrupt the owned stream or close. */}
 };
 const task=(async()=>{
  while(!stopped){
   controller=new AbortController();let watchdog:ReturnType<typeof setTimeout>|undefined;
   const bounded=()=>{clearTimeout(watchdog);watchdog=setTimeout(()=>void cancel(),45000);};
   try{
    watchdog=setTimeout(()=>controller?.abort(),5000);
    const bootstrap=await fetch(origin+'/api/bootstrap',{headers:launchToken?{'x-harness-launch':launchToken}:undefined,redirect:'error',signal:controller.signal});
    const token=/(?:^|;\s*)harness_session=([a-f0-9]+)(?:;|$)/.exec(bootstrap.headers.get('set-cookie')??'')?.[1];
    await bootstrap.body?.cancel();
    if(stopped)break;
    if(!bootstrap.ok||!token)throw Error('The workspace event session could not open');
    const response=await fetch(origin+'/api/events?after='+sequence,{headers:{Cookie:'harness_session='+token},redirect:'error',signal:controller.signal});
    if(stopped){await response.body?.cancel();break;}
    if(!response.ok||!response.headers.get('content-type')?.startsWith('text/event-stream')||!response.body){await response.body?.cancel();throw Error('The workspace event stream is unavailable');}
    bounded();const openedAt=performance.now();publish(true);
    const reader=response.body.getReader(),decoder=new TextDecoder();stream=reader;
    let line='',lineBytes=0,lineOversized=false,frameId:number|undefined,dataLines:string[]=[],dataBytes=0,dataOversized=false,pendingGapSeq=0;
    const resetFrame=()=>{frameId=undefined;dataLines=[];dataBytes=0;dataOversized=false;};
    const flushFrame=()=>{
     let parsed:WorkspaceEvent|null=null;
     if(!dataOversized&&dataLines.length>0){
      try{parsed=parseDesktopWorkspaceEvent(JSON.parse(dataLines.join('\n')));}catch{parsed=null;}
     }
     const nextSeq=frameId??parsed?.seq;
     const validEvent=!dataOversized&&parsed!==null&&nextSeq!==undefined&&parsed.seq===nextSeq?parsed:null;
     resetFrame();
     if(nextSeq!==undefined&&Number.isSafeInteger(nextSeq)&&nextSeq>sequence){
      sequence=nextSeq;
      if(validEvent){
       pendingGapSeq=0;retry=250;publish(true,validEvent);
      }else{
       pendingGapSeq=nextSeq;
      }
     }
    };
    const processLine=(raw:string,oversized:boolean)=>{
     const clean=raw.endsWith('\r')?raw.slice(0,-1):raw;
     if(!oversized&&clean===''){flushFrame();return;}
     if(oversized){dataOversized=true;dataLines=[];dataBytes=0;return;}
     if(clean.startsWith('id:')){
      const match=/^id: ?([0-9]+)$/.exec(clean);
      if(match){
       const next=Number(match[1]);
       if(Number.isSafeInteger(next)){
        if(frameId!==undefined&&frameId>sequence){sequence=frameId;pendingGapSeq=frameId;resetFrame();}
        if(next>sequence)frameId=next;
       }
      }
      return;
     }
     if(clean.startsWith('data:')){
      if(dataOversized)return;
      const value=clean.startsWith('data: ')?clean.slice(6):clean.slice(5);
      const bytes=Buffer.byteLength(value,'utf8')+(dataLines.length>0?1:0);
      if(dataBytes+bytes>DESKTOP_WORKSPACE_EVENT_BYTE_LIMIT){dataOversized=true;dataLines=[];dataBytes=0;}
      else{dataBytes+=bytes;dataLines.push(value);}
     }
    };
    try{
     for(;;){
      const chunk=await reader.read();if(chunk.done)break;bounded();
      // Headers or the initial connected comment alone do not mean recovery.
      if(performance.now()-openedAt>=15000)retry=250;
      const text=decoder.decode(chunk.value,{stream:true});let start=0;
      for(let index=0;index<text.length;index++){
       if(text[index]!=='\n')continue;
       const segment=text.slice(start,index);
       if(!lineOversized){
        const segBytes=Buffer.byteLength(segment,'utf8');
        if(lineBytes+segBytes>DESKTOP_WORKSPACE_EVENT_BYTE_LIMIT+16){line='';lineBytes=0;lineOversized=true;}
        else{line+=segment;lineBytes+=segBytes;}
       }
       processLine(line,lineOversized);
       line='';lineBytes=0;lineOversized=false;
       start=index+1;
      }
      if(start<text.length&&!lineOversized){
       const tail=text.slice(start),tailBytes=Buffer.byteLength(tail,'utf8');
       if(lineBytes+tailBytes>DESKTOP_WORKSPACE_EVENT_BYTE_LIMIT+16){line='';lineBytes=0;lineOversized=true;}
       else{line+=tail;lineBytes+=tailBytes;}
      }
      if(pendingGapSeq>0){pendingGapSeq=0;retry=250;publish(true);}
     }
    }finally{await reader.cancel().catch(()=>{});stream=undefined;}
   }catch{/* The next connection obtains a fresh session after a host restart. */}
   finally{clearTimeout(watchdog);controller?.abort();}
   if(stopped)break;
   publish(false);
   await new Promise<void>(resolve=>{const timer=setTimeout(resolve,retry);wake=()=>{clearTimeout(timer);resolve();};});wake=undefined;retry=Math.min(retry*2,5000);
  }
 })();
 return {state:()=>({connected,sequence}),close:async()=>{stopped=true;if(connected)publish(false);const cancelled=cancel();wake?.();await cancelled;await task;}};
}
