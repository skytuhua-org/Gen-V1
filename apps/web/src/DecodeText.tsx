import {useEffect,useRef,useState} from 'react';
import {DECODE_GLYPHS} from './SentenceReveal';
import {observeMotionPolicy,readMotionPolicy,type MotionPolicy} from './motion-policy';
import './decode-text.css';

export interface DecodeTextProps {text:string;animateOnMount?:boolean;className?:string;animateOnChange?:boolean;tailCharacters?:number;maxDuration?:number}

const DECODE_TICK_MS=45,MAX_DECODE_LENGTH=80;
const inBrowser=()=>typeof window!=='undefined'&&typeof document!=='undefined'&&typeof matchMedia==='function';
const motionPolicy=():MotionPolicy=>inBrowser()?readMotionPolicy():'full';

function decodeFrame(text:string,tick:number,progress:number,tailCharacters?:number){
 const characters=Array.from(text);
 const head=Math.max(0,characters.length-(tailCharacters??characters.length));
 return characters.map((character,index)=>{
  if(index<head+progress||/\s/u.test(character))return character;
  const phase=(index*17+tick*(index<6?13:5))>>>0;
  return DECODE_GLYPHS[phase%DECODE_GLYPHS.length];
 }).join('');
}

export function DecodeText({text,animateOnMount=false,animateOnChange=true,tailCharacters,maxDuration=600,className}:DecodeTextProps){
 const [policy,setPolicy]=useState<MotionPolicy>(motionPolicy);
 const [frame,setFrame]=useState<{text:string;value:string}|null>(()=>animateOnMount&&inBrowser()&&motionPolicy()==='full'&&Array.from(text).length<=MAX_DECODE_LENGTH?{text,value:decodeFrame(text,0,0,tailCharacters)}:null);
 const previousText=useRef(text),mountDecode=useRef(animateOnMount),firstEffect=useRef(true),runningText=useRef<string|null>(null);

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
  if(!(changed&&animateOnChange)&&!(initial&&mountDecode.current)&&runningText.current!==text){runningText.current=null;setFrame(null);return;}

  runningText.current=text;
  const duration=Math.min(maxDuration,120+12*characters.length),started=Date.now();
  const revealLength=Math.min(characters.length,tailCharacters??characters.length);
  let timer:ReturnType<typeof setTimeout>|undefined;
  setFrame({text,value:decodeFrame(text,0,0,tailCharacters)});
  const update=()=>{
   const elapsed=Date.now()-started;
   if(elapsed>=duration){runningText.current=null;setFrame(null);return;}
   const progress=Math.floor(revealLength*elapsed/duration),tick=Math.floor(elapsed/DECODE_TICK_MS);
   setFrame({text,value:decodeFrame(text,tick,progress,tailCharacters)});
   timer=setTimeout(update,Math.min(DECODE_TICK_MS,duration-elapsed));
  };
  timer=setTimeout(update,Math.min(DECODE_TICK_MS,duration));
  return()=>{if(timer!==undefined)clearTimeout(timer);};
 },[text,animateOnChange,tailCharacters,maxDuration,policy]);

 const decoding=policy==='full'&&Array.from(text).length<=MAX_DECODE_LENGTH&&frame?.text===text;
 return <span className={['decode-text',className].filter(Boolean).join(' ')} data-decoding={decoding||undefined}>
  <span className="decode-text-real">{text}</span>
  {decoding&&frame&&<span className="decode-text-overlay" aria-hidden="true" data-text={frame.value}/>}
 </span>;
}
