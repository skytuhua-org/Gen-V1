import { Fragment, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FileReferenceContext, FileReferenceNode } from './FileReference';
import { findTextReferences, parseCodeSpanReference } from './file-references';
import {SentenceReveal} from './SentenceReveal';
import {CopyButton} from './CopyButton';
import {highlightable, parseFenceLanguage} from './code-language';
import {MarkdownMath,useMathRenderOwner,type MathRenderOwner} from './MarkdownMath';
import {admitMath,findDisplayMath,findInlineMath,mathScanAllowed,type MathBudget,type MathSpan} from './markdown-math';
import type {HighlightParser} from './code-highlight';
import './markdown.css';

/** Opt-in rendering policy for surfaces that authorize local references. Without it the parser, DOM and behavior are unchanged. */
export interface MarkdownPolicy {
  /** Allocates a deterministic heading id; headings become programmatically focusable. */
  headingId?: (text: string) => string;
  /** Renders a non-HTTP(S) link target; HTTP(S) links always keep the reply anchor behavior. */
  link?: (target: string, label: string) => ReactNode;
  /** Renders an image token; image syntax is claimed before link syntax. */
  image?: (target: string, alt: string) => ReactNode;
}

const REF_BUDGET = { count: 0 };
/** Splits plain prose around verified-shape file references; refs never span markdown tokens.
 * Non-reference text pieces flow through the downstream enhancer so math atoms keep rendering. */
function withFileRefs(part: string, keyPrefix: string, downstream: InlineEnhancer): ReactNode {
  if (REF_BUDGET.count >= 64) return downstream(part, keyPrefix);
  const hits = findTextReferences(part, 64 - REF_BUDGET.count);
  if (!hits.length) return downstream(part, keyPrefix);
  REF_BUDGET.count += hits.length;
  const pieces: ReactNode[] = [];
  let cursor = 0;
  for (const hit of hits) {
    if (hit.start > cursor) pieces.push(<Fragment key={keyPrefix + '-t' + cursor}>{downstream(part.slice(cursor, hit.start), keyPrefix + '-t' + cursor)}</Fragment>);
    pieces.push(<FileReferenceNode key={keyPrefix + '-' + cursor} reference={hit.ref} raw={part.slice(hit.start, hit.end)} />);
    cursor = hit.end;
  }
  if (cursor < part.length) pieces.push(<Fragment key={keyPrefix + '-t' + cursor}>{downstream(part.slice(cursor), keyPrefix + '-t' + cursor)}</Fragment>);
  return pieces;
}
function inlineCodeRef(content: string, key: number): ReactNode {
  const ref = REF_BUDGET.count < 64 ? parseCodeSpanReference(content) : null;
  if (!ref) return null;
  REF_BUDGET.count++;
  return <FileReferenceNode key={key} reference={ref} raw={content} code />;
}

type InlineEnhancer=(value:string,keyPrefix:string)=>ReactNode;
const plainEnhancer:InlineEnhancer=value=>value;
function inlineBase(text: string, policy?: MarkdownPolicy, enhance:InlineEnhancer=plainEnhancer, codeRef?:(content:string,key:number)=>ReactNode): ReactNode {
  if (!policy)
    return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\((?:https?:\/\/[^\s)]+|#[^\s)]+)\))/g).map((part, index) => {
      if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{enhance(part.slice(2, -2),`${index}b`)}</strong>;
      if (part.startsWith('`') && part.endsWith('`')) { const content = part.slice(1, -1); const refNode = codeRef?.(content, index); if (refNode) return refNode; return <code key={index}>{content}</code>; }
      const link = part.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+|#[^\s)]+)\)$/);
      if (link) return <a key={index} href={link[2]} target={link[2].startsWith('#') ? undefined : '_blank'} rel="noreferrer">{enhance(link[1]!,`${index}l`)}</a>;
      return <Fragment key={index}>{enhance(part,`${index}p`)}</Fragment>;
    });
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|!\[[^\]]*\]\([^\s)]+\)|\[[^\]]+\]\([^\s)]+\))/g).map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{enhance(part.slice(2, -2),`${index}b`)}</strong>;
    if (part.startsWith('`') && part.endsWith('`')) { const content = part.slice(1, -1); const refNode = codeRef?.(content, index); if (refNode) return refNode; return <code key={index}>{content}</code>; }
    const image = part.match(/^!\[([^\]]*)\]\(([^\s)]+)\)$/);
    if (image) return <Fragment key={index}>{policy.image ? policy.image(image[2]!, image[1]!) : part}</Fragment>;
    const link = part.match(/^\[([^\]]+)\]\(([^\s)]+)\)$/);
    if (link) {
      const target = link[2]!;
      if (/^https?:\/\//i.test(target)) return <a key={index} href={target} target="_blank" rel="noreferrer">{enhance(link[1]!,`${index}l`)}</a>;
      return <Fragment key={index}>{policy.link ? policy.link(target, link[1]!) : enhance(part,`${index}p`)}</Fragment>;
    }
    return <Fragment key={index}>{enhance(part,`${index}p`)}</Fragment>;
  });
}

interface MarkdownMathContext {
 owner: MathRenderOwner;
 ownerKey: string;
 sourceRevision: number;
 budget: MathBudget;
 leaf: number;
}

function renderMathLeaf(span:MathSpan,context:MarkdownMathContext){
 const leafKey=`leaf-${context.leaf++}`;
 return <MarkdownMath key={leafKey} span={span} leafKey={leafKey} ownerKey={context.ownerKey} sourceRevision={context.sourceRevision} owner={context.owner}/>;
}

function inline(text:string,policy?:MarkdownPolicy,math?:MarkdownMathContext,fileRefs=false):ReactNode{
 const codeRef=fileRefs?inlineCodeRef:undefined;
 if(!math)return inlineBase(text,policy,fileRefs?(value,key)=>withFileRefs(value,key,plainEnhancer):plainEnhancer,codeRef);
 const admitted:MathSpan[]=[];
 for(const span of findInlineMath(text))if(admitMath(span,math.budget))admitted.push(span);
 if(!admitted.length)return inlineBase(text,policy,fileRefs?(value,key)=>withFileRefs(value,key,plainEnhancer):plainEnhancer,codeRef);
 // Mask formulas as private-use sentinel atoms before the deliberately small
 // legacy inline grammar runs. This keeps surrounding emphasis and link labels
 // intact while the scanner (not regex splitting) decides what is math.
 let codepoint=0xe000,markerStart='';
 do{markerStart=String.fromCharCode(codepoint++);}while(text.includes(markerStart));
 const markerEnd=String.fromCharCode(codepoint++);
 let masked='',cursor=0;
 admitted.forEach((span,index)=>{
  masked+=text.slice(cursor,span.start)+markerStart+index+markerEnd;cursor=span.end;
 });
 masked+=text.slice(cursor);
 const enhance:InlineEnhancer=(value,keyPrefix)=>{
  if(!value.includes(markerStart))return value;
  const pieces:ReactNode[]=[];let offset=0,part=0;
  while(offset<value.length){
   const start=value.indexOf(markerStart,offset);
   if(start<0)break;
   const end=value.indexOf(markerEnd,start+markerStart.length);
   if(end<0)break;
   const span=admitted[Number(value.slice(start+markerStart.length,end))];
   if(start>offset)pieces.push(<Fragment key={`${keyPrefix}t${part++}`}>{value.slice(offset,start)}</Fragment>);
   if(span)pieces.push(renderMathLeaf(span,math));
   offset=end+markerEnd.length;
  }
  if(offset<value.length)pieces.push(<Fragment key={`${keyPrefix}t${part++}`}>{value.slice(offset)}</Fragment>);
  return pieces.length?pieces:value;
 };
 return inlineBase(masked,policy,fileRefs?(value,key)=>withFileRefs(value,key,enhance):enhance,codeRef);
}

let markdownMathOwnerSequence=0;
function useMarkdownMath(text:string){
 const enabled=mathScanAllowed(text,/[\\$]/.test(text)),[ownerKey]=useState(()=>`markdown-${++markdownMathOwnerSequence}`);
 const revision=useRef(0),previousText=useRef(text);
 if(previousText.current!==text){revision.current++;previousText.current=text;}
 const owner=useMathRenderOwner(ownerKey,revision.current,enabled);
 return {enabled,owner,ownerKey,sourceRevision:revision.current};
}
function mathContextOf(base:{enabled:boolean;owner:MathRenderOwner;ownerKey:string;sourceRevision:number}):MarkdownMathContext|undefined{
 return base.enabled?{owner:base.owner,ownerKey:base.ownerKey,sourceRevision:base.sourceRevision,budget:{expressions:64,sourceUnits:32768},leaf:0}:undefined;
}

export interface ReplyHeading {key:string;level:number;label:string}
/** Visible text of a heading label, from the same inline grammar the renderer uses. */
function inlineLabel(text:string):string{
  const label=text.replaceAll(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\((?:https?:\/\/[^\s)]+|#[^\s)]+)\))/g,part=>part.startsWith('**')?part.slice(2,-2):part.startsWith('`')?part.slice(1,-1):(part.match(/^\[([^\]]+)\]\(/)?.[1]??part));
  return label.replace(/\s+/g,' ').trim()||'Untitled section';
}

type Alignment='left'|'center'|'right'|undefined;
const MAX_TABLE_COLUMNS=24,MAX_TABLE_ROWS=200,MAX_TABLE_CELLS=4096;
function tableRow(line:string){
  const source=line.trim(),cells:string[]=[];let value='',ticks=0,pipes=0;
  for(let index=0;index<source.length;index++){
    const character=source[index]!;
    if(character==='\\'&&source[index+1]==='|'&&!ticks){value+='|';index++;continue;}
    if(character==='\\'&&source[index+1]==='\\'&&!ticks){value+='\\';index++;continue;}
    if(character==='`'){
      let end=index+1;while(source[end]==='`')end++;const count=end-index;
      if(!ticks)ticks=count;else if(ticks===count)ticks=0;
      value+=source.slice(index,end);index=end-1;continue;
    }
    if(character==='|'&&!ticks){cells.push(value.trim());value='';pipes++;}else value+=character;
  }
  cells.push(value.trim());
  if(source.startsWith('|'))cells.shift();
  if(source.endsWith('|')&&cells.at(-1)==='')cells.pop();
  return {cells,pipes};
}
function tableStart(lines:string[],index:number){
  if(!lines[index]?.includes('|')||!lines[index+1]?.includes('-'))return null;
  const header=tableRow(lines[index]!),separator=tableRow(lines[index+1]!);
  if(!header.pipes||!header.cells.length||header.cells.length!==separator.cells.length||!separator.cells.every(cell=>/^:?-{3,}:?$/.test(cell)))return null;
  return {header:header.cells,oversized:header.cells.length>MAX_TABLE_COLUMNS,align:header.cells.length>MAX_TABLE_COLUMNS?[]:separator.cells.map<Alignment>(cell=>cell.startsWith(':')?cell.endsWith(':')?'center':'left':cell.endsWith(':')?'right':undefined)};
}
function marker(line:string){
  const match=/^([ \t]*)([-+*]|\d{1,9}[.)])[ \t]+(.*)$/.exec(line);
  return match?{indent:match[1]!.replaceAll('\t','    ').length,ordered:/^\d/.test(match[2]!),start:Number.parseInt(match[2]!,10),text:match[3]!}:null;
}
let highlightModule:typeof import('./code-highlight')|undefined;
let highlightModulePromise:Promise<typeof import('./code-highlight')>|undefined;
function loadHighlightModule(){
  if(!highlightModulePromise)highlightModulePromise=import('./code-highlight').then(module=>{highlightModule=module;return module;},error=>{highlightModulePromise=undefined;throw error;});
  return highlightModulePromise;
}

function CodeBlock({code,tag,animate}:{code:string;tag:string|null;animate:boolean}){
  const wanted=tag!==null&&highlightable(tag,code),generation=useRef(0);
  const [parser,setParser]=useState<HighlightParser|null|undefined>(()=>wanted?highlightModule?.cachedParser(tag):undefined);
  const readyOnMount=useRef(wanted&&highlightModule?.cachedParser(tag!)!=null);
  useEffect(()=>{
    if(!wanted||parser!==undefined)return;
    const ticket=++generation.current;let mounted=true;
    loadHighlightModule().then(module=>module.loadParser(tag!)).then(result=>{
      if(mounted&&generation.current===ticket)setParser(result);
    },()=>{
      if(mounted&&generation.current===ticket)setParser(null);
    });
    return()=>{mounted=false;};
  },[tag,wanted,parser]);
  const parts=useMemo(()=>{
    if(!(wanted&&parser&&highlightModule))return null;
    try{return highlightModule.segments(code,parser);}catch{return null;}
  },[code,parser,wanted]);
  return <div className="markdown-code" data-language={tag??undefined} data-highlight={parts?'ready':undefined} data-tint={parts&&animate&&!readyOnMount.current?'true':undefined}>
    {tag&&<span className="markdown-code-language">{tag}</span>}
    <CopyButton text={code} label="Copy code"/>
    <pre><code>{parts?parts.map((part,index)=>part.classes?<span key={index} className={part.classes}>{part.text}</span>:<Fragment key={index}>{part.text}</Fragment>):code}</code></pre>
  </div>;
}


const heading=(line:string)=>/^ {0,3}(#{1,6})[ \t]+(.*)$/.exec(line);
const fence=(line:string)=>/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
const numeric=(value:string)=>/^[+\-−]?\d[\d,]*(?:\.\d+)?(?:\s*(?:%|ms|s|bytes?|[kmg]i?b))?$/i.test(value);
const startsList=(line:string)=>{const item=marker(line);return item!==null&&item.indent<4;};

function list(lines:string[],start:number,key:string,depth=0,policy?:MarkdownPolicy,math?:MarkdownMathContext,fileRefs=false):{node:ReactNode;next:number}{
  const first=marker(lines[start]!)!,items:ReactNode[]=[];let index=start;
  while(index<lines.length){
    const current=marker(lines[index]!);if(!current||current.indent!==first.indent||current.ordered!==first.ordered)break;
    let text=current.text;const children:ReactNode[]=[];index++;
    while(index<lines.length){
      const line=lines[index]!,next=marker(line);
      if(!line.trim()){
        let after=index+1;while(after<lines.length&&!lines[after]!.trim())after++;
        const following=marker(lines[after]??'');
        if(following&&following.indent===first.indent&&following.ordered===first.ordered)index=after;
        break;
      }
      if(next){
        if(next.indent<=first.indent)break;
        if(depth<12){const nested=list(lines,index,`${key}-${items.length}-${children.length}`,depth+1,policy,math,fileRefs);children.push(nested.node);index=nested.next;continue;}
      }
      if(heading(line)||fence(line)||tableStart(lines,index))break;
      text+='\n'+line.trim();index++;
    }
    items.push(<li key={items.length}>{inline(text,policy,math,fileRefs)}{children}</li>);
  }
  return {node:first.ordered?<ol key={key} className="markdown-list" start={first.start}>{items}</ol>:<ul key={key} className="markdown-list">{items}</ul>,next:index};
}

/** A small safe block renderer; malformed table rows remain visible as prose.
 * When `headings` is supplied (opt-in reply outline), each emitted heading also
 * records a descriptor and gains a local target marker; prose output and keys
 * are otherwise unchanged. */
function blocks(text:string,policy?:MarkdownPolicy,headings?:ReplyHeading[],animate=false,math?:MarkdownMathContext,fileRefs=false):ReactNode[]{
  const source=text.replaceAll('\r\n','\n'),lines=source.split('\n'),nodes:ReactNode[]=[];let index=0,tableCells=0;
  const lineStarts:number[]=[];let lineOffset=0;for(const line of lines){lineStarts.push(lineOffset);lineOffset+=line.length+1;}
  while(index<lines.length){
    if(!lines[index]!.trim()){index++;continue;}
    const key=String(index),opening=fence(lines[index]!);
    if(opening){
      const start=++index,character=opening[1]![0]!,minimum=opening[1]!.length;
      while(index<lines.length&&!new RegExp(`^ {0,3}${character}{${minimum},}[ \\t]*$`).test(lines[index]!))index++;
      const code=lines.slice(start,index).join('\n')+(index<lines.length&&index>start?'\n':'');
      const tag=parseFenceLanguage(opening[2]??'');
      nodes.push(<CodeBlock key={`${key}:${tag??''}`} code={code} tag={tag} animate={animate}/>);if(index<lines.length)index++;continue;
    }
    const displayMath=math?findDisplayMath(source,lineStarts,index):null;
    if(math&&displayMath&&admitMath(displayMath.span,math.budget)){
      nodes.push(renderMathLeaf(displayMath.span,math));index=displayMath.nextLine;continue;
    }
    const title=heading(lines[index]!);
    if(title){
      const Heading=`h${title[1]!.length}` as 'h1'|'h2'|'h3'|'h4'|'h5'|'h6',id=policy?.headingId?.(title[2]!);
      const focusable=id!==undefined||headings!==undefined;
      nodes.push(<Heading key={key} {...(headings?{'data-outline-key':key}:{})} {...(id!==undefined?{id}:{})} {...(focusable?{tabIndex:-1}:{})}>{inline(title[2]!,policy,math,fileRefs)}</Heading>);
      headings?.push({key,level:title[1]!.length,label:inlineLabel(title[2]!)});
      index++;continue;
    }
    const table=tableStart(lines,index);
    if(table){
      const start=index,rows:string[][]=[];let rowCount=0,oversized=table.oversized||tableCells+table.header.length>MAX_TABLE_CELLS;index+=2;
      while(index<lines.length&&lines[index]!.trim()){
        const row=tableRow(lines[index]!);
        if(!row.pipes||row.cells.length>table.header.length)break;
        rowCount++;
        oversized ||= rowCount>MAX_TABLE_ROWS||tableCells+(rowCount+1)*table.header.length>MAX_TABLE_CELLS;
        if(!oversized)rows.push([...row.cells,...Array<string>(table.header.length-row.cells.length).fill('')]);index++;
      }
      if(oversized){nodes.push(<p key={key} className="markdown-table-fallback">{lines.slice(start,index).join('\n')}</p>);continue;}
      tableCells+=(rowCount+1)*table.header.length;
      const align=table.align.map((value,column)=>value??(rows.some(row=>row[column])&&rows.every(row=>!row[column]||numeric(row[column]!))?'right':undefined));
      nodes.push(<div key={key} className="markdown-table-scroll" role="region" aria-label="Table" tabIndex={0}><table className="markdown-table"><thead><tr>{table.header.map((cell,column)=><th key={column} scope="col" style={{textAlign:align[column]}}>{inline(cell,policy,math,fileRefs)}</th>)}</tr></thead><tbody>{rows.map((row,item)=><tr key={item}>{row.map((cell,column)=><td key={column} style={{textAlign:align[column]}}>{inline(cell,policy,math,fileRefs)}</td>)}</tr>)}</tbody></table></div>);continue;
    }
    const first=marker(lines[index]!);
    if(first&&first.indent<4){const rendered=list(lines,index,key,0,policy,math,fileRefs);nodes.push(rendered.node);index=rendered.next;continue;}
    const paragraph=[lines[index++]!];
    while(index<lines.length&&lines[index]!.trim()&&!fence(lines[index]!)&&!heading(lines[index]!)&&!tableStart(lines,index)&&!startsList(lines[index]!))paragraph.push(lines[index++]!);
    nodes.push(<p key={key}>{inline(paragraph.join('\n'),policy,math,fileRefs)}</p>);
  }
  return nodes;
}
export const Markdown = memo(function Markdown({ text,children,animate=false,initialReveal=false,policy,streaming=false }: { text: string;children?:ReactNode;animate?:boolean;initialReveal?:boolean;policy?:MarkdownPolicy;streaming?:boolean }) {
  const math=useMarkdownMath(text);
  // R6: reference verification gates on the explicit streaming/completion signal,
  // never the visual arrival-animation flag - a live-arriving message keeps its
  // initialReveal flag after the run ends, but references must linkify then.
  const referenceContext = useContext(FileReferenceContext);
  const fileRefs = Boolean(referenceContext) && !streaming;
  const rendered = useMemo(() => { REF_BUDGET.count = 0; return children ?? blocks(text,policy,undefined,animate,mathContextOf(math),fileRefs); }, [text,children,policy,animate,fileRefs,math.enabled,math.owner,math.ownerKey,math.sourceRevision]);
  return <SentenceReveal className="markdown" text={text} animate={animate} initialReveal={initialReveal}>{rendered}</SentenceReveal>;
});

/** Main-reply adapter: shares one memoized block walk between the prose and an
 * opt-in outline composed outside the prose root. Equal labels gain a
 * positional suffix in source order. */
export const ReplyMarkdown = memo(function ReplyMarkdown({ text,animate=false,initialReveal=false,renderOutline,streaming=false }: { text:string;animate?:boolean;initialReveal?:boolean;renderOutline?:(headings:ReplyHeading[])=>ReactNode;streaming?:boolean }) {
  const math=useMarkdownMath(text);
  const referenceContext = useContext(FileReferenceContext);
  const fileRefs = Boolean(referenceContext) && !streaming;
  const parsed = useMemo(() => {
    REF_BUDGET.count = 0;
    const headings:ReplyHeading[]=[];
    const nodes=blocks(text,undefined,renderOutline?headings:undefined,animate,mathContextOf(math),fileRefs);
    if(renderOutline){
      const counts=new Map<string,number>(),seen=new Map<string,number>();
      for(const heading of headings)counts.set(heading.label,(counts.get(heading.label)??0)+1);
      for(const heading of headings){
        const total=counts.get(heading.label)!;
        if(total>1){const order=(seen.get(heading.label)??0)+1;seen.set(heading.label,order);heading.label=`${heading.label} (${order} of ${total})`;}
      }
    }
    return {nodes,headings};
  }, [text,renderOutline,animate,fileRefs,math.enabled,math.owner,math.ownerKey,math.sourceRevision]);
  return <>{renderOutline?.(parsed.headings)}<SentenceReveal className="markdown" text={text} animate={animate} initialReveal={initialReveal}>{parsed.nodes}</SentenceReveal></>;
});
