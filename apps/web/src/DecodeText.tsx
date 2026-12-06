import {useEffect,useRef,useState} from 'react';
import {DECODE_GLYPHS} from './SentenceReveal';
import {observeMotionPolicy,readMotionPolicy,type MotionPolicy} from './motion-policy';
import './decode-text.css';

export interface DecodeTextProps {text:string;animateOnMount?:boolean;className?:string}

const DECODE_TICK_MS=45,MAX_DECODE_LENGTH=80;
const inBrowser=()=>typeof window!=='undefined'&&typeof document!=='undefined'&&typeof matchMedia==='function';
const motionPolicy=():MotionPolicy=>inBrowser()?readMotionPolicy():'full';

function decodeFrame(text:string,tick:number,progress:number){
 return Array.from(text).map((character,index)=>{
  if(index<progress||/\s/u.test(character))return character;
  const phase=(index*17+tick*(index<6?13:5))>>>0;
  return DECODE_GLYPHS[phase%DECODE_GLYPHS.length];
 }).join('');
}

export function DecodeText({text,animateOnMount=false,className}:DecodeTextProps){
 const [policy,setPolicy]=useState<MotionPolicy>(motionPolicy);
 const [frame,setFrame]=useState<{text:string;value:string}|null>(()=>animateOnMount&&inBrowser()&&motionPolicy()==='full'&&Array.from(text).length<=MAX_DECODE_LENGTH?{text,value:decodeFrame(text,0,0)}:null);
 const previousText=useRef(text),firstEffect=useRef(true),runningText=useRef<string|null>(null);

 useEffect(()=>{
  if(!inBrowser())return;
  setPolicy(motionPolicy());
  return observeMotionPolicy(setPolicy);
 },[]);

 useEffect(()=>{
  const initial=firstEffect.current,changed=previousText.current!==text;
  firstEffect.current=false;previousText.current=text;
  const characters=Array.from(text);
  if(policy!=='full'||characters.length>MAX_DECODE_LENGTH){runningText.current=null;setFrame(null);return;}
  if(!changed&&!(initial&&animateOnMount)&&runningText.current!==text){setFrame(null);return;}

  runningText.current=text;
  const duration=Math.min(600,120+12*characters.length),started=Date.now();
  let timer:ReturnType<typeof setTimeout>|undefined;
  setFrame({text,value:decodeFrame(text,0,0)});
  const update=()=>{
   const elapsed=Date.now()-started;
   if(elapsed>=duration){runningText.current=null;setFrame(null);return;}
   const progress=Math.floor(characters.length*elapsed/duration),tick=Math.floor(elapsed/DECODE_TICK_MS);
   setFrame({text,value:decodeFrame(text,tick,progress)});
   timer=setTimeout(update,DECODE_TICK_MS);
  };
  timer=setTimeout(update,DECODE_TICK_MS);
  return()=>{if(timer!==undefined)clearTimeout(timer);};
 },[text,animateOnMount,policy]);

 const decoding=policy==='full'&&Array.from(text).length<=MAX_DECODE_LENGTH&&frame?.text===text;
 return <span className={['decode-text',className].filter(Boolean).join(' ')} data-decoding={decoding||undefined}>
  <span className="decode-text-real">{text}</span>
  {decoding&&frame&&<span className="decode-text-overlay" aria-hidden="true" data-text={frame.value}/>}
 </span>;
}
