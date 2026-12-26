import {useLayoutEffect,useRef,useState} from 'react';
import { renderFixture } from './fixture-render';
import {createConversationScroll} from '../../apps/web/src/conversation-scroll';
import '../../apps/web/src/styles.css';
import '../../apps/web/src/shell.css';
import '../../apps/web/src/chat-scroll-indicator.css';

function Fixture(){
 const scrollRef=useRef<HTMLDivElement>(null),controller=useRef<ReturnType<typeof createConversationScroll>|null>(null);
 const [lines,setLines]=useState(60);
 useLayoutEffect(()=>{if(!scrollRef.current)return;controller.current=createConversationScroll(scrollRef.current);controller.current.update('fixture',{top:0,tail:true});return()=>controller.current?.dispose();},[]);
 useLayoutEffect(()=>controller.current?.update('fixture',{top:0,tail:true}),[lines]);
 return <div className="app-shell" style={{padding:16,gap:24}}><main className="workspace"><header className="workspace-header"><strong>Conversation fixture</strong><button onClick={()=>setLines(value=>value+10)}>Grow transcript</button></header><div className="conversation-frame"><div ref={scrollRef} className="conversation-scroll" aria-label="Fixture conversation" onScroll={()=>controller.current?.remember()}>{Array.from({length:lines},(_,index)=><p key={index} style={{minHeight:36}}>Message {index+1}: retained conversation content.</p>)}</div></div><textarea aria-label="Outside draft" placeholder="Draft stays available"/></main></div>;
}
renderFixture(Fixture);
