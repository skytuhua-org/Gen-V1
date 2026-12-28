import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {MoreHorizontal,Pencil,Plus,RefreshCw,Save,Search,Square,SquareTerminal} from 'lucide-react';
import {ActionMenu,type ActionMenuItem} from '../../../packages/ui-shell/ActionMenu';
import { storageKeyFor, readString, writeString, remove } from './local-store';
import {ApiError,authenticated,csrfToken,read} from './api.ts';
import './terminal-read.css';
import {ariaKeyShortcuts} from './keyboard-bindings';
import {TerminalFind} from './TerminalFind';
import {captureTerminalExcerpt,type TerminalExcerpt} from './terminal-excerpts';
import {captureTerminalOutputBarrier,saveTerminalOutput,type TerminalOutputSnapshot} from './terminal-output-export';
import {TerminalOutputReview} from './TerminalOutputReview';
import {openWebLink} from './open-web-link';
import {terminalLinkHint,terminalLinkModifier,terminalLinkUrl} from './terminal-links';
import {terminalNameHasForbidden,terminalReadResponseSchema,TERMINAL_NAME_MAX,TERMINAL_NAME_RAW_MAX,type TerminalReadResponse} from '../../../packages/contracts/terminal-session.ts';
import {checkedResponse} from './response-validation';
import {throttleLatest} from './coalesced-updates';
import {sendTerminalInput} from './terminal-input';
import {shortcutPlatform} from './keyboard-bindings';
import {toast} from '../../../packages/ui-shell/Toast';
import './terminal-excerpts.css';
import {ConnectFolderNotice} from './ConnectFolderNotice';
import {PanelEmptyState,plainErrorText} from './PanelEmptyState';
export interface TerminalExcerptComposer {projectId:string;threadId:string;readOnly?:boolean;addExcerpt:(excerpt:TerminalExcerpt)=>Promise<void>}

type TerminalRead=TerminalReadResponse;
type Phase='starting'|'running'|'read-interrupted'|'ended'|'unconfirmed';
const message=(error:unknown)=>plainErrorText(error, 'The terminal could not complete this request.');
const FIND_HIGHLIGHT_LIMIT=1000;
// Typed text shows at once: a few quick reads follow each input before the slow pace returns.
const READ_MS=500,ECHO_READ_MS=80,ECHO_READS=6;
const FIND_DECORATIONS={
 matchBackground:'#4a3b12',
 matchBorder:'#7a6220',
 matchOverviewRuler:'#b08a2e',
 activeMatchBackground:'#7a5000',
 activeMatchBorder:'#ffd166',
 activeMatchColorOverviewRuler:'#ffd166',
} as const;
const post=(url:string,body:unknown,isCurrent:()=>boolean)=>authenticated(()=>{
 if(!isCurrent())throw new ApiError('CAPABILITY_DENIED','The owning workspace changed.');
 return fetch(url,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-harness-csrf':csrfToken},body:JSON.stringify(body)});
}).then(read<unknown>).then(value=>checkedResponse(terminalReadResponseSchema,value,'The terminal response is invalid.'));

export function TerminalBody({projectId,threadId,terminalId,active,openAnother,isCurrent,excerptComposer,composerThreadId=threadId,onConnect,connectable=true,attachOnly}:{projectId:string;threadId?:string;terminalId?:string;active:boolean;openAnother?:()=>void|Promise<void>;isCurrent?:()=>boolean;excerptComposer?:TerminalExcerptComposer;/** The chat that gets a selection; a side chat shows the terminal of its parent. */composerThreadId?:string;onConnect?:()=>void;connectable?:boolean;attachOnly?:boolean}){
 const [selection,setSelection]=useState<TerminalExcerpt|null>(null),[adding,setAdding]=useState(false);
 const [snapshot,setSnapshot]=useState<TerminalOutputSnapshot|null>(null),[exporting,setExporting]=useState(false),[saveError,setSaveError]=useState(''),[saveNotice,setSaveNotice]=useState(''),[capturing,setCapturing]=useState(false),[altBuffer,setAltBuffer]=useState(false),[captureReady,setCaptureReady]=useState(false);
 const element=useRef<HTMLDivElement>(null),root=useRef<HTMLDivElement>(null),newTerminalButton=useRef<HTMLButtonElement>(null);
 const lifecycleSequence=useRef(0),lifecycleFocus=useRef<{sequence:number;target:'new-terminal'|'terminal-input'}|null>(null);
 const [linkHint,setLinkHint]=useState<'hint'|'failed'|null>(null);
 const [findOpen,setFindOpen]=useState(false),[findQuery,setFindQuery]=useState(''),[findCaseSensitive,setFindCaseSensitive]=useState(false),[findResult,setFindResult]=useState<{index:number;count:number}|null>(null),[findAvailable,setFindAvailable]=useState(false);
 const [moreOpen,setMoreOpen]=useState(false);
 const findInput=useRef<HTMLInputElement|null>(null),findDebounce=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const findRowId=useId();
 const openFind=()=>{setFindOpen(true);findInput.current?.focus();findInput.current?.select();};
 const [phase,setPhase]=useState<Phase>('starting'),[error,setError]=useState(''),[errorCode,setErrorCode]=useState(''),[acknowledged,setAcknowledged]=useState(false),[retrying,setRetrying]=useState(false),[stopping,setStopping]=useState(false),[generation,setGeneration]=useState(0);
 const [termName,setTermName]=useState<string|null>(null),[editing,setEditing]=useState(false),[draft,setDraft]=useState(''),[saving,setSaving]=useState(false),[renameError,setRenameError]=useState(''),[nameNotice,setNameNotice]=useState('');
 const nameRevRef=useRef(0),nameInput=useRef<HTMLInputElement>(null);
 const showError=(cause:unknown)=>{setError(message(cause));setErrorCode(cause instanceof ApiError?cause.code:'');},clearError=()=>{setError('');setErrorCode('');};
 const key=storageKeyFor.terminal(projectId,threadId,terminalId);
 const latest=useRef({projectId,threadId,terminalId,active,generation,isCurrent,excerptComposer,composerThreadId,findOpen,findQuery,findCaseSensitive,openFind,termName});
 // Only a committed render may move ownership: a suspended concurrent render
 // must never lend its isCurrent guard to in-flight terminal work.
 useLayoutEffect(()=>{latest.current={projectId,threadId,terminalId,active,generation,isCurrent,excerptComposer,composerThreadId,findOpen,findQuery,findCaseSensitive,openFind,termName};});
 const pendingId=useRef<{key:string;id:string}|null>(null);
 const actions=useRef<{current:()=>boolean;retry:()=>void;stop:()=>Promise<void>;rename:(text:string)=>Promise<void>;capture:()=>Promise<void>;find:(query:string,caseSensitive:boolean,direction:'next'|'previous'|'refresh'|'type')=>void;clearFind:()=>void;focusTerminal:()=>void}|null>(null);
 const renameFocusOwner=useRef<(()=>boolean)|null>(null);
 useLayoutEffect(()=>{if(editing)return;const current=renameFocusOwner.current;renameFocusOwner.current=null;if(current&&current===actions.current?.current&&current()){const trigger=root.current?.querySelector<HTMLButtonElement>('.terminal-more-trigger');if(trigger&&!trigger.disabled)trigger.focus({preventScroll:true});}},[editing]);
 useEffect(()=>()=>clearTimeout(findDebounce.current),[]);
 useEffect(()=>()=>{lifecycleSequence.current++;lifecycleFocus.current=null;},[projectId,threadId,terminalId]);
 useLayoutEffect(()=>{
  const pending=lifecycleFocus.current;
  if(!pending)return;
  const container=root.current;
  if(pending.sequence!==lifecycleSequence.current||!active||!container?.isConnected||!container.getClientRects().length){lifecycleFocus.current=null;return;}
  const focused=container.ownerDocument.activeElement;
  if(focused!==container.ownerDocument.body&&!(focused instanceof HTMLElement&&container.contains(focused))){lifecycleFocus.current=null;return;}
  if(pending.target==='new-terminal'){
   if(phase!=='ended')return;
   const target=newTerminalButton.current;
   if(!target?.isConnected||target.disabled)return;
   lifecycleFocus.current=null;target.focus({preventScroll:true});return;
  }
  if(phase!=='starting'&&phase!=='running')return;
  if(!container.querySelector('textarea[aria-label="Terminal input"]'))return;
  lifecycleFocus.current=null;actions.current?.focusTerminal();
 },[phase,active,generation,acknowledged]);

 useEffect(()=>{
  if(!active||!element.current)return;
  let disposed=false,confirmedId:string|undefined,cursor=0,ended=false,interrupted=false,reading=false,stopPending=false,readSequence=0,echoReads=0,savedId=false;
  let timer:ReturnType<typeof setTimeout>|undefined,hintTimer:ReturnType<typeof setTimeout>|undefined,observer:ResizeObserver|undefined,themeObserver:MutationObserver|undefined,instance:import('@xterm/xterm').Terminal|undefined;
  let search:import('@xterm/addon-search').SearchAddon|undefined;
  let resizeThrottle:{queue():void;cancel():void}|undefined,sentCols=-1,sentRows=-1,hoveredLink:string|null=null,suppressLinkClick=false,capturePending=false;
  const controller=new AbortController();
  const ownerCurrent=()=>!disposed&&latest.current.active&&latest.current.projectId===projectId&&latest.current.threadId===threadId&&latest.current.terminalId===terminalId&&latest.current.generation===generation&&(!latest.current.isCurrent||latest.current.isCurrent());
  const openLink=(url:string)=>{
   void openWebLink(url).catch(()=>{if(ownerCurrent()){setLinkHint('failed');clearTimeout(hintTimer);hintTimer=setTimeout(()=>{if(ownerCurrent())setLinkHint(null);},4000);}});
  };
  const captureMouseDown=(event:MouseEvent)=>{
   suppressLinkClick=!!(hoveredLink&&terminalLinkModifier(event));
   if(!suppressLinkClick)return;
   event.preventDefault();event.stopPropagation();instance?.focus();
  };
  const captureMouseUp=(event:MouseEvent)=>{
   if(!suppressLinkClick)return;
   suppressLinkClick=false;event.preventDefault();event.stopPropagation();
   if(ownerCurrent()&&hoveredLink&&terminalLinkModifier(event))openLink(hoveredLink);
  };
  const hostElement=element.current;
  const matches=(value:TerminalRead,id:string)=>{
   if(value.id!==id||value.projectId!==projectId||value.threadId!==threadId)throw new Error('The terminal response does not match the owning session.');
  };
  const fail=(error:unknown)=>{if(ownerCurrent())showError(error);};
  const syncMeta=(value:TerminalRead)=>{
   if(value.nameRevision===undefined||value.nameRevision<nameRevRef.current)return;
   nameRevRef.current=value.nameRevision;setTermName(value.name??null);
  };
  const command=(body:Record<string,unknown>)=>post(`/api/terminals/${encodeURIComponent(confirmedId!)}/commands`,{projectId,...(threadId?{threadId}:{}),...body},()=>ownerCurrent()&&!!confirmedId);
  const append=(value:TerminalRead)=>{
   if(value.start>cursor)instance!.writeln('\r\n[Earlier output expired from the bounded host buffer]\r\n');
   // Stop returns the whole host buffer; only append output beyond our cursor.
   instance!.write(value.output.slice(Math.max(0,cursor-value.start)));
   cursor=value.cursor;ended=value.exited;setPhase(ended?'ended':'running');
  };
  const poll=async()=>{
   if(!ownerCurrent()||!confirmedId||ended||reading||stopPending)return;
   reading=true;const sequence=++readSequence;
   try{
    const params=new URLSearchParams({projectId,cursor:String(cursor),...(threadId?{threadId}:{})});
    const next=await authenticated(()=>{
     if(!ownerCurrent()||sequence!==readSequence)throw new ApiError('CAPABILITY_DENIED','The owning workspace changed.');
     return fetch(`/api/terminals/${encodeURIComponent(confirmedId!)}?`+params,{credentials:'same-origin',cache:'no-store',signal:controller.signal});
    }).then(read<unknown>).then(value=>checkedResponse(terminalReadResponseSchema,value,'The terminal response is invalid.'));
    if(!ownerCurrent()||sequence!==readSequence)return;
    matches(next,confirmedId);syncMeta(next);append(next);interrupted=false;clearError();
    if(!ended)timer=setTimeout(()=>void poll(),echoReads>0?ECHO_READ_MS:READ_MS);
    if(echoReads>0)echoReads--;
   }catch(error){
    if(!ownerCurrent()||sequence!==readSequence)return;
    ended=error instanceof ApiError&&error.code==='TERMINAL_ENDED';interrupted=!ended;
    setPhase(ended?'ended':'read-interrupted');showError(error);
   }finally{
    reading=false;if(ownerCurrent()&&sequence===readSequence)setRetrying(false);
   }
  };
  const ownedActions={current:ownerCurrent,capture:async()=>{
   if(!ownerCurrent()||capturePending)return;
   capturePending=true;setCapturing(true);
   try{
    const captured=await captureTerminalOutputBarrier(instance!);
    if(!ownerCurrent())return;
    setSaveError('');setSaveNotice('');setSnapshot(captured);
   }catch(error){if(ownerCurrent())setSaveError(message(error));}
   finally{capturePending=false;if(ownerCurrent())setCapturing(false);}
  },find:(query:string,caseSensitive:boolean,direction:'next'|'previous'|'refresh'|'type')=>{
   if(!ownerCurrent()||!search||!query)return;
   try{
    const options={caseSensitive,regex:false,wholeWord:false,incremental:direction==='refresh'||direction==='type',decorations:FIND_DECORATIONS};
    if(direction==='previous')search.findPrevious(query,options);else search.findNext(query,options);
   }catch{setFindResult({index:-1,count:0});}
  },clearFind:()=>{
   if(ownerCurrent()){search?.clearDecorations();setFindResult(null);}
  },focusTerminal:()=>{instance?.focus();},retry:()=>{
   if(!ownerCurrent()||!interrupted||reading||stopPending||ended)return;
   setRetrying(true);void poll();
  },stop:async()=>{
   if(!ownerCurrent()||!confirmedId||ended||stopPending)return;
   stopPending=true;setStopping(true);
   try{
    const next=await command({type:'stop'});
    if(!ownerCurrent())return;
    matches(next,confirmedId);syncMeta(next);
    if(!next.exited)throw new Error('Terminal termination was not confirmed.');
    readSequence++;clearTimeout(timer);clearTimeout(hintTimer);controller.abort();append(next);lifecycleFocus.current={sequence:++lifecycleSequence.current,target:'new-terminal'};interrupted=false;setRetrying(false);clearError();
   }catch(error){fail(error);if(ownerCurrent()&&!ended&&!interrupted&&!reading)timer=setTimeout(()=>void poll(),READ_MS);}
   finally{stopPending=false;if(ownerCurrent())setStopping(false);}
  },rename:async(text:string)=>{
   if(!ownerCurrent()||!confirmedId||ended||interrupted||stopPending)return;
   setSaving(true);
   try{
    const next=await command({type:'rename',name:text});
    if(!ownerCurrent())return;
    matches(next,confirmedId);syncMeta(next);
    renameFocusOwner.current=ownerCurrent;setEditing(false);setRenameError('');setNameNotice(next.name==null?'Terminal name reset':'Terminal name updated');
   }catch(error){if(ownerCurrent())setRenameError(message(error));}
   finally{if(ownerCurrent())setSaving(false);}
  }};
  actions.current=ownedActions;
  setSelection(null);setAdding(false);setSnapshot(null);setSaveError('');setSaveNotice('');setCapturing(false);setAltBuffer(false);setCaptureReady(false);setPhase('starting');setLinkHint(null);clearError();setAcknowledged(false);setRetrying(false);setStopping(false);
  nameRevRef.current=0;setTermName(null);setEditing(false);setDraft('');setSaving(false);setRenameError('');setNameNotice('');
  setFindOpen(false);setFindQuery('');setFindCaseSensitive(false);setFindResult(null);setFindAvailable(false);
  void(async()=>{
   const [{Terminal},{FitAddon}]=await Promise.all([import('@xterm/xterm'),import('@xterm/addon-fit'),import('@xterm/xterm/css/xterm.css')]);
   if(!ownerCurrent())return;
   const colors=getComputedStyle(element.current!);
   const termTheme=()=>{const style=getComputedStyle(document.documentElement);return{background:style.getPropertyValue('--canvas').trim()||'#000000',foreground:style.getPropertyValue('--text').trim()||'#ececec',cursor:style.getPropertyValue('--text').trim()||'#ececec',selectionBackground:colors.getPropertyValue('--terminal-selection-bg').trim()||'#1b57d6',selectionInactiveBackground:colors.getPropertyValue('--terminal-selection-inactive-bg').trim()||'#1a3f94',selectionForeground:colors.getPropertyValue('--terminal-selection-fg').trim()||'#e6e6e6'};};
   instance=new Terminal({allowProposedApi:true,convertEol:false,fontSize:13,scrollback:2000,theme:termTheme()});
   themeObserver=new MutationObserver(()=>{if(instance&&ownerCurrent())instance.options.theme=termTheme();});
   themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
   const fit=new FitAddon();instance.loadAddon(fit);
   try{
    const {WebLinksAddon}=await import('@xterm/addon-web-links');
    const activate=(event:MouseEvent,raw:string)=>{
     if(!ownerCurrent()||!terminalLinkModifier(event))return;
     const url=terminalLinkUrl(raw);if(!url)return;
     event.preventDefault();openLink(url);
    };
    const hover=(_event:MouseEvent,raw:string)=>{hoveredLink=terminalLinkUrl(raw);if(ownerCurrent()&&hoveredLink)setLinkHint('hint');};
    const leave=()=>{hoveredLink=null;if(ownerCurrent())setLinkHint(current=>current==='hint'?null:current);};
    instance.options.linkHandler={activate,hover,leave,allowNonHttpProtocols:false};
    instance.loadAddon(new WebLinksAddon(activate,{hover,leave}));
   }catch{}
   instance.open(element.current!);fit.fit();
   hostElement?.addEventListener('mousedown',captureMouseDown,true);
   hostElement?.addEventListener('mouseup',captureMouseUp,true);
   void import('@xterm/addon-search').then(({SearchAddon})=>{
    if(!ownerCurrent()||!instance)return;
    search=new SearchAddon();instance.loadAddon(search);
    search.onDidChangeResults(event=>{if(ownerCurrent())setFindResult({index:event.resultIndex,count:event.resultCount});});
    setFindAvailable(true);
   }).catch(()=>{if(ownerCurrent())setFindAvailable(false);});
   const saved=readString(key),pending=readString(key+':pending');
   savedId=!terminalId&&!attachOnly&&!!(saved??pending);
   const requestedId=terminalId??saved??pending??(pendingId.current?.key===key?pendingId.current.id:crypto.randomUUID());
   pendingId.current={key,id:requestedId};
   // The host deduplicates caller IDs; retain an unconfirmed attempt on remount.
   if(!attachOnly&&!terminalId&&!saved&&!writeString(key+':pending',requestedId))throw new Error('Could not retain the terminal start ID. Open a terminal from the workspace.');
   const first=attachOnly
    ? await authenticated(()=>{
       if(!ownerCurrent())throw new ApiError('CAPABILITY_DENIED','The owning workspace changed.');
       return fetch(`/api/terminals/${encodeURIComponent(requestedId)}?`+new URLSearchParams({projectId,cursor:'0',...(threadId?{threadId}:{})}),{credentials:'same-origin',cache:'no-store',signal:controller.signal});
      }).then(read<unknown>).then(value=>checkedResponse(terminalReadResponseSchema,value,'The terminal response is invalid.'))
    : await post('/api/terminals',{projectId,...(threadId?{threadId}:{}),terminalId:requestedId,cols:instance.cols,rows:instance.rows},ownerCurrent);
   if(!ownerCurrent())return;
   matches(first,requestedId);syncMeta(first);confirmedId=first.id;setAcknowledged(true);
   writeString(key,first.id);remove(key+':pending');
   append(first);sentCols=instance.cols;sentRows=instance.rows;
   // fit runs per ResizeObserver tick; the resize command is latest-wins
   // with a trailing send so a drag cannot issue a request per frame.
   resizeThrottle=throttleLatest(150,()=>{if(!instance)return;const c=instance.cols,r=instance.rows;if(c===sentCols&&r===sentRows)return;sentCols=c;sentRows=r;void command({type:'resize',cols:c,rows:r}).catch(fail);});
   const canCapture=()=>ownerCurrent()&&latest.current.excerptComposer&&!latest.current.excerptComposer.readOnly&&latest.current.excerptComposer.projectId===projectId&&latest.current.excerptComposer.threadId===latest.current.composerThreadId;
   // Search clears and reselects synchronously. xterm can omit a second change
   // event when it restores the same range, so read the final selection.
   instance.onSelectionChange(()=>queueMicrotask(()=>{
    const chatId=latest.current.composerThreadId;
    if(!canCapture()||!confirmedId||!chatId)return;
    const text=instance!.getSelection();
    setSelection(text?captureTerminalExcerpt({terminalId:confirmedId,projectId,threadId:chatId,selection:text,...(latest.current.termName?{terminalName:latest.current.termName}:{})}):null);
   }));
   const mac=shortcutPlatform()==='mac';
   instance.attachCustomKeyEventHandler(event=>{
    if(!event.isComposing&&ownerCurrent()&&search&&event.key.toLowerCase()==='f'&&(event.ctrlKey||event.metaKey)&&!event.shiftKey&&!event.altKey){if(event.type==='keydown'){event.preventDefault();event.stopPropagation();latest.current.openFind();}return false;}
    // The browser copies and pastes; xterm would send the control characters to the shell.
    if(!mac&&!event.isComposing&&event.ctrlKey&&!event.metaKey&&!event.altKey&&!event.shiftKey){
     const letter=event.key.toLowerCase();
     if(letter==='v')return false;
     if(letter==='c'&&instance!.hasSelection()){if(event.type==='keydown')setTimeout(()=>instance?.clearSelection(),0);return false;}
    }
    if(!canCapture()||event.isComposing)return true;
    if((event.ctrlKey||event.metaKey)&&event.shiftKey&&event.key.toLowerCase()==='a'){if(event.type==='keydown'){event.preventDefault();instance!.selectAll();}return false;}
    if(event.key==='Tab'&&instance!.hasSelection())return false;
    return true;
   });
   // Typing was allowed when it happened, so it is sent to this terminal even after the view closes.
   const inputUrl=`/api/terminals/${encodeURIComponent(first.id)}/commands`;
   const input={ended:()=>ended||stopPending,send:(data:string)=>post(inputUrl,{projectId,...(threadId?{threadId}:{}),type:'input',data},()=>true),onSent:()=>{
    echoReads=ECHO_READS;
    if(ownerCurrent()&&!interrupted&&!reading){clearTimeout(timer);void poll();}
   },onError:(error:unknown)=>{
    if(ownerCurrent())fail(error);else toast('The terminal did not get everything you typed.',{tone:'error'});
   }};
   instance.onData(data=>{if(ownerCurrent()&&!ended&&!stopPending)sendTerminalInput(first.id,data,input);});
   if(ownerCurrent()){
    setCaptureReady(true);setAltBuffer(instance.buffer.active.type!=='normal');
    instance.buffer.onBufferChange(buffer=>{if(ownerCurrent())setAltBuffer(buffer.type!=='normal');});
   }
   observer=new ResizeObserver(()=>{
    if(!ownerCurrent()||!instance||ended||stopPending)return;
    fit.fit();resizeThrottle?.queue();
   });
   observer.observe(element.current!);
   if(!ended)timer=setTimeout(()=>void poll(),250);
  })().catch(error=>{if(ownerCurrent()){
   // After the app restarts the saved shell is gone; start a new one instead of showing that.
   if(savedId&&error instanceof ApiError&&error.code==='TERMINAL_ENDED'){pendingId.current=null;remove(key);remove(key+':pending');setGeneration(value=>value+1);return;}
   setPhase(error instanceof ApiError&&error.code==='TERMINAL_ENDED'?'ended':'unconfirmed');showError(error);}});
  return()=>{disposed=true;readSequence++;clearTimeout(timer);controller.abort();hostElement?.removeEventListener('mousedown',captureMouseDown,true);hostElement?.removeEventListener('mouseup',captureMouseUp,true);observer?.disconnect();themeObserver?.disconnect();resizeThrottle?.cancel();instance?.dispose();if(actions.current===ownedActions)actions.current=null;};
 },[projectId,threadId,terminalId,active,generation,key]);

 const restart=async()=>{
  const owner=actions.current;if(!owner?.current())return;
  // A live shell keeps its session key; replacing it in place would strand the process.
  if(terminalId||phase!=='ended'){if(openAnother)try{await openAnother();}catch(error){if(owner.current())showError(error);}return;}
  lifecycleFocus.current={sequence:++lifecycleSequence.current,target:'terminal-input'};
  pendingId.current=null;remove(key);remove(key+':pending');
  setGeneration(value=>value+1);
 };
 const closeFind=()=>{clearTimeout(findDebounce.current);actions.current?.clearFind();setFindOpen(false);actions.current?.focusTerminal();};
 const findNext=(direction:'next'|'previous')=>{clearTimeout(findDebounce.current);if(findQuery)actions.current?.find(findQuery,findCaseSensitive,direction);};
 const canAdd=active&&excerptComposer&&!excerptComposer.readOnly&&excerptComposer.projectId===projectId&&excerptComposer.threadId===composerThreadId;
 const addSelection=async()=>{const owner=actions.current,composer=excerptComposer;if(!selection||!canAdd||!owner?.current()||adding||!composer)return;setAdding(true);try{await composer.addExcerpt(selection);if(owner.current())clearError();}catch(cause){if(owner.current())showError(cause);}finally{if(owner.current())setAdding(false);}};
 useEffect(()=>{if(editing)nameInput.current?.select();},[editing]);
 const cancelRename=()=>{const current=actions.current?.current;if(saving||!current?.())return;renameFocusOwner.current=current;setEditing(false);setRenameError('');setDraft('');};
 const draftCount=[...draft.trim()].length;
 const draftError=draft.length>TERMINAL_NAME_RAW_MAX?'Use 256 characters or fewer.':draftCount>TERMINAL_NAME_MAX?'Use 64 characters or fewer.':terminalNameHasForbidden(draft)?'Use a single-line name without control characters.':'';
 const canRename=active&&acknowledged&&(phase==='running')&&!stopping&&!!actions.current?.current();
 const canStop=active&&acknowledged&&phase!=='ended'&&!stopping&&!!actions.current?.current();
 const canSave=active&&captureReady&&!altBuffer&&!capturing&&!!actions.current?.current();
 const confirmSave=async()=>{
  const owner=actions.current,current=snapshot;
  if(!current||!owner?.current()||exporting)return;
  setExporting(true);setSaveError('');
  try{
   const outcome=await saveTerminalOutput(current,window.harnessDesktop);
   if(!owner.current())return;
   if(outcome==='saved'){setSnapshot(null);toast('Terminal output saved.',{tone:'success'});}
   else if(outcome==='started'){setSnapshot(null);toast('Download started.');}
   else setSaveNotice('Save cancelled.');
  }catch(error){if(owner.current())setSaveError(message(error));}
  finally{if(owner.current())setExporting(false);}
 };
 const label=stopping?'Stopping':({starting:'Starting',running:'Running','read-interrupted':'Connection lost',ended:'Ended',unconfirmed:'Could not start'} as const)[phase];
 const canOpenNew=Boolean(openAnother)||(!terminalId&&phase==='ended');
 const menuItems:ActionMenuItem[]=[
  {id:'find',label:'Find',icon:<Search size={14} aria-hidden="true"/>,disabled:!findAvailable,title:!findAvailable?'Find is still loading.':undefined,onSelect:()=>findOpen?closeFind():openFind()},
  {id:'rename',label:'Rename',icon:<Pencil size={14} aria-hidden="true"/>,disabled:!canRename,title:canRename?undefined:phase==='ended'?'This terminal has ended.':'Wait for the terminal to start running.',onSelect:()=>{setDraft(termName??'');setRenameError('');setEditing(true);}},
  {id:'save',label:capturing?'Preparing…':'Save output',icon:<Save size={14} aria-hidden="true"/>,disabled:!canSave,description:altBuffer?'Leave the full-screen terminal application to save primary-buffer output.':undefined,onSelect:()=>void actions.current?.capture()},
  {id:'stop',label:'Stop',icon:<Square size={14} aria-hidden="true"/>,disabled:!canStop,onSelect:()=>void actions.current?.stop()},
 ];
 if(errorCode==='PROJECT_NOT_CONNECTED')return <PanelEmptyState icon={<SquareTerminal size={22} aria-hidden="true"/>} message="Terminal needs a project folder to work in." action={<ConnectFolderNotice onConnect={onConnect} connectable={connectable}/>}/>;
 return <div ref={root} className="live-terminal terminal-read"><div className="panel-toolbar"><span className="panel-toolbar-main terminal-name">{editing?<><label className="sr-only" htmlFor="terminal-name-input">Terminal name</label><input id="terminal-name-input" ref={nameInput} className="terminal-name-input" value={draft} placeholder="Terminal" disabled={saving} aria-invalid={!!(draftError||renameError)} aria-describedby="terminal-name-error" onChange={event=>{setDraft(event.target.value);setRenameError('');}} onKeyDown={event=>{event.stopPropagation();if(event.nativeEvent.isComposing)return;if(event.key==='Enter'){event.preventDefault();if(!draftError&&!saving)void actions.current?.rename(draft);}else if(event.key==='Escape'){event.preventDefault();cancelRename();}}}/><button type="button" className="quiet" disabled={!!draftError||saving} aria-busy={saving} onClick={()=>void actions.current?.rename(draft)}>{saving?'Saving…':'Save'}</button><button type="button" className="quiet" disabled={saving} onClick={()=>{cancelRename();}}>Cancel</button>{termName!==null&&<button type="button" className="quiet" disabled={saving} onClick={()=>setDraft('')}>Reset</button>}{(draftError||renameError)&&<span id="terminal-name-error" className="error-text" role="alert">{draftError||renameError}</span>}</>:<>{termName?<strong className="terminal-name-heading" title={termName}>{termName}</strong>:null}<span className="terminal-status-label" data-phase={phase} role="status">{label}</span></>}</span><span className="sr-only" aria-live="polite">{nameNotice}</span><span className="panel-toolbar-actions">{linkHint&&<span className="terminal-link-hint" aria-live="polite" data-state={linkHint==='failed'?'failed':undefined}>{linkHint==='failed'?'Could not open link':terminalLinkHint(navigator.platform)}</span>}{findAvailable&&<button type="button" className="icon-button" aria-label="Find" title="Find (Ctrl+F)" onClick={()=>findOpen?closeFind():openFind()}><Search size={14} aria-hidden="true"/></button>}{phase==='unconfirmed'&&!stopping&&<button type="button" className="icon-button" disabled={!active} aria-label="Retry" title="Retry" onClick={()=>setGeneration(value=>value+1)}><RefreshCw size={14} aria-hidden="true"/></button>}{phase==='read-interrupted'&&<button type="button" className="icon-button" disabled={!active||retrying||stopping||!actions.current?.current()} aria-busy={retrying} aria-label="Retry" title="Retry" onClick={()=>actions.current?.retry()}><RefreshCw size={14} aria-hidden="true"/></button>}{canOpenNew&&<button type="button" className="icon-button" disabled={!active||stopping||!actions.current?.current()} ref={newTerminalButton} aria-label="New terminal" title="New terminal" onClick={()=>void restart()}><Plus size={14} aria-hidden="true"/></button>}<ActionMenu iconOnly label="Terminal actions" title="Terminal actions" icon={<MoreHorizontal size={15} aria-hidden="true"/>} open={moreOpen} onOpenChange={setMoreOpen} triggerClassName="icon-button terminal-more-trigger" items={menuItems}/></span></div>{error&&<p className="error-text" role="alert">{error}</p>}{findOpen&&<TerminalFind id={findRowId} query={findQuery} caseSensitive={findCaseSensitive} result={findResult} limit={FIND_HIGHLIGHT_LIMIT} inputRef={findInput} onQuery={value=>{setFindQuery(value);clearTimeout(findDebounce.current);if(value===''){actions.current?.clearFind();return;}findDebounce.current=setTimeout(()=>actions.current?.find(value,findCaseSensitive,'type'),120);}} onCaseSensitive={value=>{setFindCaseSensitive(value);if(findQuery)actions.current?.find(findQuery,value,'type');}} onNext={()=>findNext('next')} onPrevious={()=>findNext('previous')} onClose={closeFind}/>}<div className="xterm-host" ref={element} aria-label="Terminal output" aria-keyshortcuts={ariaKeyShortcuts(['terminal-find'])}/>{canAdd&&selection&&<div className="terminal-selection-actions">{selection.truncated&&<p>Too long: only the first part is added.</p>}<button type="button" className="secondary" disabled={adding} onPointerDown={event=>event.preventDefault()} onClick={()=>void addSelection()}>Add selection to prompt</button></div>}{snapshot&&<TerminalOutputReview snapshot={snapshot} busy={exporting} confirmLabel={window.harnessDesktop!==undefined?'Save text…':'Download text'} error={saveError} notice={saveNotice} onCancel={()=>{if(!exporting){setSnapshot(null);setSaveError('');setSaveNotice('');}}} onConfirm={()=>void confirmSave()}/>}</div>;
}
