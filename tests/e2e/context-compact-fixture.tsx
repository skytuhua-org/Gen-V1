import {useEffect,useRef,useState} from 'react';
import { renderFixture } from './fixture-render';
import {ContextInspector,type ContextCompactionReport} from '../../apps/web/src/ContextInspector';
import {EMPTY_USAGE,type Thread} from '../../packages/contracts';
import {Toaster} from '../../packages/ui-shell/Toast';
import '../../apps/web/src/styles.css';

function Fixture(){
 const [open,setOpen]=useState(false),trigger=useRef<HTMLButtonElement>(null);
 const [compaction,setCompaction]=useState<ContextCompactionReport>();
 useEffect(()=>{const receive=(event:Event)=>setCompaction((event as CustomEvent<ContextCompactionReport>).detail);window.addEventListener('fixture-compaction',receive);return()=>window.removeEventListener('fixture-compaction',receive);},[]);
 const unsupported=new URLSearchParams(location.search).has('unavailable');
 const unreported=new URLSearchParams(location.search).has('unreported');
 const hasTranscript=new URLSearchParams(location.search).has('transcript');
 const thread={id:'owning-thread',title:'Context fixture',status:'ready',epoch:1,modelId:unsupported?'gemini-cli/pro':'openai/gpt-6.1-sol',sessionPath:unsupported?'/fixture/official/gemini-cli/tasks/owning-thread/session.json':'/fixture/pi/tasks/owning-thread/sessions/session.jsonl',runId:null} as Thread;
 const usage=unreported||hasTranscript?EMPTY_USAGE:{...EMPTY_USAGE,contextTokens:8000,contextWindow:272000,inputTokens:7900,outputTokens:100,sessionPercent:null,weeklyPercent:62,cost:null};
 return <main style={{height:'100vh',padding:20}}><button>Outside action</button><div className="context-anchor" style={{position:'absolute',right:20,bottom:30}}><button ref={trigger} aria-label="Context usage" aria-expanded={open} onClick={()=>setOpen(value=>!value)}>Context</button>{open&&<ContextInspector anchor={trigger} usage={usage} thread={thread} hasTranscript={hasTranscript} compaction={compaction} close={()=>setOpen(false)} refresh={async()=>{}}/>}</div><Toaster/></main>;
}
renderFixture(Fixture);
