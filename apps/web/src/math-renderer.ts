import {render} from 'katex';
import 'katex/dist/katex.min.css';

export type MathRenderResult={kind:'rendered';elements:number}|{kind:'source';reason:'parse'|'budget'|'engine'};

// trust:false alone still permits URL/embed/HTML commands in katex 0.19.1.
// User macro primitives are also refused before engine admission, so no
// definition can influence even this expression through expansion ordering.
const BLOCKED_COMMANDS=/\\(?:href|url|includegraphics|htmlClass|htmlStyle|htmlData|htmlId|def|gdef|edef|xdef|let|futurelet|global|long|newcommand|renewcommand|providecommand)(?![A-Za-z])/;
const UNSAFE_ELEMENTS='a,img,svg,script,iframe,object,embed,link,meta,form,input,button,textarea,select,audio,video';
const UNSAFE_ATTRIBUTES=new Set(['id','href','src','srcset','xlink:href','formaction','target','rel']);
function unsafeStyle(value:string):boolean{
 if(/[\\'"`{}<>@]/.test(value)||/(?:url|expression|javascript|vbscript|behavior|binding)/i.test(value))return true;
 return value.split(';').some(part=>{
  const declaration=part.trim();
  return declaration!==''&&!/^[a-z-]+\s*:\s*[-+0-9a-zA-Z#.,%()\s]+$/i.test(declaration);
 });
}
function unsafeRenderedDom(target:HTMLElement):boolean{
 if(target.querySelector(UNSAFE_ELEMENTS))return true;
 for(const element of target.querySelectorAll('*'))for(const attribute of element.attributes){
  const name=attribute.name.toLowerCase();
  if(name.startsWith('on')||name.startsWith('data-')||UNSAFE_ATTRIBUTES.has(name)||(name==='style'&&unsafeStyle(attribute.value)))return true;
 }
 return false;
}

export function renderMath(tex:string,mode:'inline'|'display',target:HTMLElement,remainingNodes:number):MathRenderResult{
 if(target.isConnected)return {kind:'source',reason:'engine'};
 if(!Number.isFinite(remainingNodes)||remainingNodes<1)return {kind:'source',reason:'budget'};
 if(BLOCKED_COMMANDS.test(tex))return {kind:'source',reason:'parse'};
 const options={
  displayMode:mode==='display',output:'htmlAndMathml' as const,throwOnError:true,strict:'error' as const,trust:false,
  maxSize:10,maxExpand:500,globalGroup:false,macros:Object.create(null) as Record<string,string>,
 };
 try{render(tex,target,options);}
 catch(error){
  target.replaceChildren();
  return {kind:'source',reason:error instanceof Error&&error.name==='ParseError'?'parse':'engine'};
 }
 if(unsafeRenderedDom(target)){target.replaceChildren();return {kind:'source',reason:'parse'};}
 const elements=target.querySelectorAll('*').length;
 if(elements>Math.min(2048,remainingNodes)){target.replaceChildren();return {kind:'source',reason:'budget'};}
 return {kind:'rendered',elements};
}
