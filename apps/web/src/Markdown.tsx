import { Fragment, lazy, memo, Suspense, useContext, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { FileReferenceContext, FileReferenceNode } from './FileReference';
import { findTextReferences, parseCodeSpanReference } from './file-references';
import {Image as ImageIcon} from 'lucide-react';
import {CopyButton} from './CopyButton';
import {openWebLink} from './open-web-link';
import {toast} from '../../../packages/ui-shell/Toast';
import {highlightable, parseFenceLanguage} from './code-language';
import {MarkdownMath,useMathRenderOwner,type MathRenderOwner} from './MarkdownMath';
import {inlineText,isWebAddress,mendTail,parseInline,type Inline} from './markdown-inline';
import {admitMath,findDisplayMath,findInlineMath,mathScanAllowed,type MathBudget,type MathSpan} from './markdown-math';
import type {HighlightParser} from './code-highlight';
import './markdown.css';

const ArchitectureBlock = lazy(() => import('./ArchitectureBlock').then(module => ({ default: module.ArchitectureBlock })));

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
interface InlineContext {policy?:MarkdownPolicy;enhance:InlineEnhancer;plain:InlineEnhancer;codeRef?:(content:string,key:number)=>ReactNode;fileRefs:boolean}
/** A project path as models write it in a link: `./src/a.ts#L12`, `src/a.ts:12`, `docs/GUIDE.md#setup`. */
const linkedFile=(target:string)=>parseCodeSpanReference(target.replace(/#L(\d{1,7})\S*$/,':$1').replace(/#\S*$/,''));
const onDesktop=()=>Boolean((globalThis as {harnessDesktop?:{openExternal?:unknown}}).harnessDesktop?.openExternal);
/** The desktop window refuses new windows, so there a link opens through the bridge. */
function openLink(event:MouseEvent<HTMLAnchorElement>){
  if(!onDesktop())return;
  event.preventDefault();
  void openWebLink(event.currentTarget.href).catch(()=>toast('The link could not be opened. Copy its address instead.',{tone:'error'}));
}
/** A web image is a link, never fetched by itself: its address could carry text out of the chat. */
export function WebImageLink({target,alt,content}:{target:string;alt:string;content?:ReactNode}){
  return <a className="markdown-image-link" href={target} target="_blank" rel="noreferrer" title={target} onClick={openLink}><ImageIcon size={14} aria-hidden="true"/>{content??(alt||'Image')}</a>;
}
function renderInline(nodes:Inline[],context:InlineContext,keyPrefix=''):ReactNode{
  const {policy}=context,inLink={...context,enhance:context.plain,codeRef:undefined};
  return nodes.map((node,index)=>{
    const key=`${keyPrefix}${index}`;
    if(typeof node==='string')return <Fragment key={key}>{context.enhance(node,key)}</Fragment>;
    if(node.type==='code'){const reference=context.codeRef?.(node.text,index);return reference??<code key={key}>{node.text}</code>;}
    if(node.type==='note')return <sup key={key}>{node.id}</sup>;
    if(node.type!=='link'&&node.type!=='image'){const Mark=node.type;return <Mark key={key}>{renderInline(node.children,context,`${key}.`)}</Mark>;}
    // Only when it is shown: it spends the budget of file references.
    const literal=()=><Fragment key={key}>{context.enhance(node.raw,key)}</Fragment>,label=node.type==='image'?node.alt:inlineText(node.children);
    if(policy){
      if(node.type==='image')return policy.image?<Fragment key={key}>{policy.image(node.target,node.alt)}</Fragment>:literal();
      if(!/^https?:/i.test(node.target))return policy.link?<Fragment key={key}>{policy.link(node.target,label)}</Fragment>:literal();
    }
    if(node.type==='image'&&/^https?:/i.test(node.target)&&isWebAddress(node.target))return <WebImageLink key={key} target={node.target} alt={label} content={context.plain(label||'Image',key)}/>;
    // The desktop window opens web pages only, so a mail address stays readable text there.
    if(node.type==='link'&&/^mailto:/i.test(node.target)&&isWebAddress(node.target)&&onDesktop()){const mail=node.target.slice(7).replace(/\?.*$/,'');return <Fragment key={key}>{context.plain(label.includes(mail)?label:`${label} (${mail})`,key)}</Fragment>;}
    if(node.type==='link'&&(isWebAddress(node.target)||node.target.startsWith('#')))return <a key={key} href={node.target} target={node.target.startsWith('#')?undefined:'_blank'} rel="noreferrer" onClick={node.target.startsWith('#')?undefined:openLink}>{renderInline(node.children,inLink,`${key}.`)}</a>;
    const reference=linkedFile(node.target);
    if(!reference)return literal();
    if(!context.fileRefs||REF_BUDGET.count>=64)return <span key={key} title={node.target}>{context.plain(label||node.target,key)}</span>;
    REF_BUDGET.count++;
    return <span key={key} title={node.target}><FileReferenceNode reference={reference} raw={label||node.target} code={node.type==='link'&&node.children.length===1&&typeof node.children[0]==='object'&&node.children[0].type==='code'}/></span>;
  });
}
function inlineBase(text:string,policy:MarkdownPolicy|undefined,fileRefs:boolean,plain:InlineEnhancer=plainEnhancer):ReactNode{
  return renderInline(parseInline(text),{policy,plain,fileRefs,enhance:fileRefs?(value,key)=>withFileRefs(value,key,plain):plain,codeRef:fileRefs?inlineCodeRef:undefined});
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
 if(!math)return inlineBase(text,policy,fileRefs);
 const admitted:MathSpan[]=[];
 for(const span of findInlineMath(text))if(admitMath(span,math.budget))admitted.push(span);
 if(!admitted.length)return inlineBase(text,policy,fileRefs);
 // Mask formulas as private-use sentinel atoms before the deliberately small
 // inline grammar runs. This keeps surrounding emphasis and link labels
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
 return inlineBase(masked,policy,fileRefs,enhance);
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
  return inlineText(parseInline(text)).replace(/\s+/g,' ').trim()||'Untitled section';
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
  if(!header.pipes||!header.cells.length||header.cells.length!==separator.cells.length||!separator.cells.every(cell=>/^:?-+:?$/.test(cell))||!separator.pipes&&!separator.cells[0]!.includes('---'))return null;
  return {header:header.cells,oversized:header.cells.length>MAX_TABLE_COLUMNS,align:header.cells.length>MAX_TABLE_COLUMNS?[]:separator.cells.map<Alignment>(cell=>cell.startsWith(':')?cell.endsWith(':')?'center':'left':cell.endsWith(':')?'right':undefined)};
}
/** Three or more of one mark alone on a line. */
const rule=(line:string)=>/^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line);
const quoted=(line:string)=>/^ {0,3}>/.test(line);
const note=(line:string)=>/^ {0,3}\[\^(\d{1,3})\]:[ \t]*(.*)$/.exec(line);
const indentOf=(line:string)=>/^[ \t]*/.exec(line)![0].replaceAll('\t','    ').length;
/** The leading characters that cover `width` columns; with `whole` a tab that reaches further stays out. */
function indentation(line:string,width:number,whole=false){
  let index=0,columns=0;
  while(columns<width&&(line[index]===' '||line[index]==='\t')){const size=line[index]==='\t'?4:1;if(whole&&columns+size>width)break;columns+=size;index++;}
  return {text:line.slice(0,index),extra:Math.max(0,columns-width)};
}
/** Removes up to `width` columns of indentation and keeps every other character. */
const dedent=(line:string,width:number)=>{const {text,extra}=indentation(line,width);return ' '.repeat(extra)+line.slice(text.length);};
/** A line of code loses what its fence lost. */
const dedentCode=(line:string,lost:string,width:number)=>line.slice(line.startsWith(lost)?lost.length:indentation(line,width,true).text.length);
function marker(line:string){
  if(rule(line))return null;
  const match=/^([ \t]*)([-+*]|\d{1,9}[.)])[ \t]+(.*)$/.exec(line);
  return match?{indent:indentOf(line),offset:indentOf(line)+match[2]!.length+1,ordered:/^\d/.test(match[2]!),start:Number.parseInt(match[2]!,10),text:match[3]!}:null;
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

interface BlockContext {policy?:MarkdownPolicy;animate:boolean;math?:MarkdownMathContext;fileRefs:boolean;streaming:boolean;tables:{cells:number};depth:number}
const MAX_DEPTH=12;
function list(lines:string[],start:number,key:string,context:BlockContext):{node:ReactNode;next:number}{
  const first=marker(lines[start]!)!,items:ReactNode[]=[];let index=start;
  while(index<lines.length){
    const current=marker(lines[index]!);if(!current||current.indent!==first.indent||current.ordered!==first.ordered)break;
    const task=/^\[([ xX])\][ \t]+(.*)$/.exec(current.text),body=[task?task[2]!:current.text];let open='',lost=' '.repeat(current.offset),loose=false;index++;
    const opening=fence(body[0]!);if(opening)open=opening[1]!;
    while(index<lines.length){
      const line=lines[index]!;
      if(open){
        body.push(dedentCode(line,lost,current.offset));index++;
        if(new RegExp(`^ *${open[0]}{${open.length},}[ \\t]*$`).test(line))open='';
        continue;
      }
      if(!line.trim()){
        let after=index+1;while(after<lines.length&&!lines[after]!.trim())after++;
        const following=lines[after]??'',item=marker(following);
        // Text or code indented under the item still belongs to it.
        if(following&&indentOf(following)>=Math.min(first.indent+2,current.offset)){loose ||= !item;body.push('');index=after;continue;}
        if(item&&item.indent===first.indent&&item.ordered===first.ordered)index=after;
        break;
      }
      const next=marker(line),indent=indentOf(line);
      if(next?next.indent<=first.indent:indent<=first.indent&&(rule(line)||quoted(line)||note(line)||heading(line)||fence(line)||tableStart(lines,index)))break;
      const text=dedent(line,current.offset),inner=fence(text);
      if(inner){open=inner[1]!;lost=indentation(line,current.offset).text;}
      body.push(text);index++;
    }
    const inside=blocks(body.join('\n'),{...context,depth:context.depth+1,streaming:context.streaming&&index>=lines.length},undefined,`${key}-${items.length}-`,!loose);
    items.push(<li key={items.length} className={task?'markdown-task':undefined}>{task&&<input type="checkbox" checked={task[1]!==' '} disabled readOnly aria-label={task[1]===' '?'Open':'Done'}/>}{inside}</li>);
  }
  return {node:first.ordered?<ol key={key} className="markdown-list" start={first.start}>{items}</ol>:<ul key={key} className="markdown-list">{items}</ul>,next:index};
}

/** A small safe block renderer; malformed table rows remain visible as prose.
 * When `headings` is supplied (opt-in reply outline), each emitted heading also
 * records a descriptor and gains a local target marker; prose output and keys
 * are otherwise unchanged. */
function blocks(text:string,context:BlockContext,headings?:ReplyHeading[],prefix='',tight=false):ReactNode[]{
  const {policy,animate,math,fileRefs,streaming,tables}=context;
  const source=text.replaceAll('\r\n','\n'),lines=source.split('\n'),nodes:ReactNode[]=[];let index=0;
  const lineStarts:number[]=[];let lineOffset=0;for(const line of lines){lineStarts.push(lineOffset);lineOffset+=line.length+1;}
  while(index<lines.length){
    if(!lines[index]!.trim()){index++;continue;}
    const key=prefix+index,opening=fence(lines[index]!);
    if(opening){
      const start=++index,character=opening[1]![0]!,minimum=opening[1]!.length;
      while(index<lines.length&&!new RegExp(`^ {0,3}${character}{${minimum},}[ \\t]*$`).test(lines[index]!))index++;
      const code=lines.slice(start,index).join('\n')+(index<lines.length&&index>start?'\n':'');
      const tag=parseFenceLanguage(opening[2]??'');
      const block=<CodeBlock key={`${key}:${tag??''}`} code={code} tag={tag} animate={animate}/>;
      nodes.push(tag==='architecture'?<Suspense key={`${key}:architecture`} fallback={block}><ArchitectureBlock code={code} writing={streaming&&index>=lines.length} cut={index>=lines.length}/></Suspense>:block);if(index<lines.length)index++;continue;
    }
    if(rule(lines[index]!)){nodes.push(<hr key={key}/>);index++;continue;}
    const footnote=note(lines[index]!);
    if(footnote){nodes.push(<p key={key} className="markdown-footnote"><sup>{footnote[1]}</sup> {inline(footnote[2]!,policy,math,fileRefs)}</p>);index++;continue;}
    if(context.depth<MAX_DEPTH&&quoted(lines[index]!)){
      const inside:string[]=[];
      while(index<lines.length&&quoted(lines[index]!))inside.push(lines[index++]!.replace(/^ {0,3}> ?/,''));
      nodes.push(<blockquote key={key}>{blocks(inside.join('\n'),{...context,depth:context.depth+1,streaming:streaming&&index>=lines.length},undefined,`${key}-`)}</blockquote>);continue;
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
      const start=index,rows:string[][]=[];let rowCount=0,oversized=table.oversized||tables.cells+table.header.length>MAX_TABLE_CELLS;index+=2;
      while(index<lines.length&&lines[index]!.trim()){
        const row=tableRow(lines[index]!);
        if(!row.pipes)break;
        // Extra cells stay readable in the last column.
        if(row.cells.length>table.header.length)row.cells.push(row.cells.splice(table.header.length-1).join(' | '));
        rowCount++;
        oversized ||= rowCount>MAX_TABLE_ROWS||tables.cells+(rowCount+1)*table.header.length>MAX_TABLE_CELLS;
        if(!oversized)rows.push([...row.cells,...Array<string>(table.header.length-row.cells.length).fill('')]);index++;
      }
      if(oversized){nodes.push(<p key={key} className="markdown-table-fallback">{lines.slice(start,index).join('\n')}</p>);continue;}
      tables.cells+=(rowCount+1)*table.header.length;
      const align=table.align.map((value,column)=>value??(rows.some(row=>row[column])&&rows.every(row=>!row[column]||numeric(row[column]!))?'right':undefined));
      nodes.push(<div key={key} className="markdown-table-scroll" role="region" aria-label="Table" tabIndex={0}><table className="markdown-table"><thead><tr>{table.header.map((cell,column)=><th key={column} scope="col" style={{textAlign:align[column]}}>{inline(cell,policy,math,fileRefs)}</th>)}</tr></thead><tbody>{rows.map((row,item)=><tr key={item}>{row.map((cell,column)=><td key={column} style={{textAlign:align[column]}}>{inline(cell,policy,math,fileRefs)}</td>)}</tr>)}</tbody></table></div>);continue;
    }
    const first=marker(lines[index]!);
    if(first&&first.indent<4&&context.depth<MAX_DEPTH){const rendered=list(lines,index,key,context);nodes.push(rendered.node);index=rendered.next;continue;}
    const paragraph=[lines[index++]!];
    while(index<lines.length&&lines[index]!.trim()&&!fence(lines[index]!)&&!heading(lines[index]!)&&!tableStart(lines,index)&&!startsList(lines[index]!)&&!rule(lines[index]!)&&!quoted(lines[index]!)&&!note(lines[index]!))paragraph.push(lines[index++]!);
    const prose=inline(paragraph.map(line=>line.trimStart()).join('\n'),policy,math,fileRefs);
    nodes.push(tight?<Fragment key={key}>{prose}</Fragment>:<p key={key}>{prose}</p>);
  }
  return nodes;
}
export const Markdown = memo(function Markdown({ text,animate=false,policy,streaming=false }: { text: string;animate?:boolean;policy?:MarkdownPolicy;streaming?:boolean }) {
  const math=useMarkdownMath(text);
  // R6: reference verification gates on the explicit streaming/completion signal,
  // never the arrival flag - a live-arriving message keeps `animate` after the
  // run ends, but references must linkify then.
  const referenceContext = useContext(FileReferenceContext);
  const fileRefs = Boolean(referenceContext) && !streaming;
  const rendered = useMemo(() => { REF_BUDGET.count = 0; return blocks(streaming?mendTail(text):text,{policy,animate,math:mathContextOf(math),fileRefs,streaming,tables:{cells:0},depth:0}); }, [text,policy,animate,fileRefs,streaming,math.enabled,math.owner,math.ownerKey,math.sourceRevision]);
  // A document in a project is wrapped by hand; in a chat a line break is meant.
  return <div className={policy?'markdown':'markdown markdown-chat'}>{rendered}</div>;
});

/** Main-reply adapter: shares one memoized block walk between the prose and an
 * opt-in outline composed outside the prose root. Equal labels gain a
 * positional suffix in source order. */
export const ReplyMarkdown = memo(function ReplyMarkdown({ text,animate=false,renderOutline,streaming=false }: { text:string;animate?:boolean;renderOutline?:(headings:ReplyHeading[])=>ReactNode;streaming?:boolean }) {
  const math=useMarkdownMath(text);
  const referenceContext = useContext(FileReferenceContext);
  const fileRefs = Boolean(referenceContext) && !streaming;
  const parsed = useMemo(() => {
    REF_BUDGET.count = 0;
    const headings:ReplyHeading[]=[];
    const nodes=blocks(streaming?mendTail(text):text,{animate,math:mathContextOf(math),fileRefs,streaming,tables:{cells:0},depth:0},renderOutline?headings:undefined);
    if(renderOutline){
      const counts=new Map<string,number>(),seen=new Map<string,number>();
      for(const heading of headings)counts.set(heading.label,(counts.get(heading.label)??0)+1);
      for(const heading of headings){
        const total=counts.get(heading.label)!;
        if(total>1){const order=(seen.get(heading.label)??0)+1;seen.set(heading.label,order);heading.label=`${heading.label} (${order} of ${total})`;}
      }
    }
    return {nodes,headings};
  }, [text,renderOutline,animate,fileRefs,streaming,math.enabled,math.owner,math.ownerKey,math.sourceRevision]);
  return <>{renderOutline?.(parsed.headings)}<div className="markdown markdown-chat">{parsed.nodes}</div></>;
});
