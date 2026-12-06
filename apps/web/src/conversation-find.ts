import {isPromptClipBoundary} from './prompt-clips';
export interface TextOffset {start:number;end:number}
export function findTextOffsets(text:string,query:string):TextOffset[]{
 if(!query)return [];
 const literal=query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 return Array.from(text.matchAll(new RegExp(literal,'giu')),match=>({start:match.index,end:match.index+match[0].length}));
}
export function nextFindIndex(index:number,direction:number,count:number){return count?(index+direction+count)%count:-1;}
export function retainFindIndex(keys:string[],key:string|null){return keys.length?Math.max(0,key===null?-1:keys.indexOf(key)):-1;}
const blockKeys=new WeakMap<Element,string>();
let blockSequence=0;
export interface ConversationMatch {key:string;range:Range}
/** Search rendered transcript bodies and optional inline surfaces; Range/CSS Highlights leave copied code intact. */
export function conversationRanges(root:HTMLElement,query:string,includeSurfaces=true):ConversationMatch[]{
 const result:ConversationMatch[]=[];
 if(!query)return result;
 const selector=includeSurfaces?'[data-conversation-text], .message-content, .scoped-conversation-text, .artifact[aria-label]':'[data-conversation-text], .message-content, .scoped-conversation-text';
 const all=[...root.querySelectorAll<HTMLElement>(selector)];
 // Keep outer containers only: an artifact nested in a whole-message text block is
 // already walked there, while sibling artifacts remain separate document-order blocks.
 const blocks=all.filter(block=>!all.some(other=>other!==block&&other.contains(block)));
 blocks.forEach(block=>{
  const nodes:Text[]=[];let text='';
  const walker=root.ownerDocument.createTreeWalker(block,NodeFilter.SHOW_TEXT,{acceptNode(node){
   const parent=node.parentElement;
   if(!parent||parent.closest('input, textarea, select, .sr-only, [hidden], [aria-hidden="true"], script, style'))return NodeFilter.FILTER_REJECT;
   if(!includeSurfaces&&parent.closest('.artifact'))return NodeFilter.FILTER_REJECT;
   // Clipped prompt content remains searchable while every other inert owner
   // retains its normal interaction/search exclusion.
   for(let element:Element|null=parent;element;element=element.parentElement){
    if(element.hasAttribute('inert')&&!isPromptClipBoundary(element))return NodeFilter.FILTER_REJECT;
   }
   const closedDetails=parent.closest('details:not([open])');
   if((!parent.getClientRects().length&&!closedDetails)||getComputedStyle(parent).visibility==='hidden')return NodeFilter.FILTER_REJECT;
   const button=parent.closest('button');
   if(button&&!button.closest('.artifact'))return NodeFilter.FILTER_REJECT;
   return NodeFilter.FILTER_ACCEPT;
  }});
  while(walker.nextNode()){nodes.push(walker.currentNode as Text);text+=walker.currentNode.textContent;}
  // RegExp matches are ordered and never overlap. Keep the last end node
  // so each match does not walk the same prefix of the text again.
  let nodeIndex=0,nodeStart=0,nodeEnd=nodes[0]?.length??0;
  const advance=()=>{nodeStart=nodeEnd;nodeEnd+=nodes[++nodeIndex]?.length??0;};
  for(const offset of findTextOffsets(text,query)){
   while(nodeEnd<=offset.start)advance();
   const range=root.ownerDocument.createRange();
   range.setStart(nodes[nodeIndex]!,offset.start-nodeStart);
   while(nodeEnd<offset.end)advance();
   range.setEnd(nodes[nodeIndex]!,offset.end-nodeStart);
   if(!blockKeys.has(block))blockKeys.set(block,String(++blockSequence));
   const message=block.closest<HTMLElement>('[data-message-id]')?.dataset.messageId??blockKeys.get(block)!;
   const artifact=block.classList.contains('artifact')?`:${block.dataset.artifactId??'surface'}`:'';
   result.push({key:`${message}${artifact}:${offset.start}`,range});
  }
 });
 return result;
}
/** Coalesce transcript mutations into one scan per frame: every streamed
 * delta is a fresh observer task, so rescanning per notification re-walks the
 * whole transcript (layout reads per text node) once per delta. A trailing
 * frame run keeps the final state exact; `active` lets an empty query skip
 * scheduling entirely. */
export function coalescedTranscriptScan(root:HTMLElement,active:()=>boolean,scan:()=>void):()=>void{
 let frame=0;const view=root.ownerDocument.defaultView;
 const queue=()=>{if(frame||!active())return;frame=view?.requestAnimationFrame(()=>{frame=0;scan();})??0;};
 const observer=new MutationObserver(queue);
 observer.observe(root,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['hidden','aria-hidden']});
 return()=>{observer.disconnect();if(frame)view?.cancelAnimationFrame(frame);};
}
const owners=new WeakMap<Document,Map<string,{all:Range[];current:Range[]}>>();
export function highlightConversation(document:Document,id:string,matches:ConversationMatch[],current:number){
 let records=owners.get(document);if(!records){records=new Map();owners.set(document,records);}
 if(matches.length)records.set(id,{all:matches.map(m=>m.range),current:matches[current]?[matches[current].range]:[]});else records.delete(id);
 const view=document.defaultView;
 if(!view||!('Highlight' in view)||!('highlights' in view.CSS))return;
 const values=[...records.values()];
 view.CSS.highlights.set('conversation-find-all',new view.Highlight(...values.flatMap(v=>v.all)));
 view.CSS.highlights.set('conversation-find-current',new view.Highlight(...values.flatMap(v=>v.current)));
}

export function canLoadConversationHistory(start:number,truncated:number,cachedOlder:number):boolean {
 return start>0||truncated>cachedOlder;
}
