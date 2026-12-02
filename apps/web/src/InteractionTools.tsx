import {useContext,useId,useLayoutEffect,useMemo,useRef,useState,type MouseEvent,type ReactNode,type RefObject} from 'react';
import {useStateStore,type ComponentRegistry,type ComponentRenderProps} from '@json-render/react';
import {ArrowRight,Check,ChevronLeft,ChevronRight,Circle,MessageSquare,Pause,RotateCcw} from 'lucide-react';
import {INTERACTION_SCHEMAS,INTERACTION_DATA_SCHEMAS,boundedInteractionData,typedInteractionValue,type InteractionField,type InteractionScalar,type ReviewQueueData,type ParameterControlsData} from '../../../packages/ui-catalog/interactions';
import {artifactSourceContent,openArtifactSourceLink} from './artifact-source';
import {ArtifactInline,ArtifactTitle,ImageExportSource,inputPath,statePath,useTaskAction} from './task-context';
import {animateTask,MotionRegion,reducedMotion} from './task-motion';
import {Select} from '../../../packages/ui-shell/Select';
import {useSecureArtifact} from './secure-artifact-context';
import './interaction-tools.css';

const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const own=(value:Record<string,unknown>,key:string,fallback:unknown)=>Object.hasOwn(value,key)?value[key]:fallback;
const show=(value:unknown)=>value===null||value===undefined||value===''?'Not set':typeof value==='boolean'?value?'Yes':'No':String(value);
const showField=(field:InteractionField,value:unknown)=>field.type==='choice'?field.options.find(option=>option.value===value)?.label??show(value):show(value);
function Source({text}:{text?:string}){const source=artifactSourceContent(text);return source?<details className="interaction-source"><summary>Source</summary>{source.kind==='link'?<a href={source.text} target="_blank" rel="noopener" onClick={event=>openArtifactSourceLink(event,source.text)}>{source.text}</a>:<p>{source.text}</p>}</details>:null;}
function Heading({title,detail}:{title?:string;detail?:string}){const outer=useContext(ArtifactTitle);return title&&title!==outer||detail?<header className="interaction-heading">{title&&title!==outer?<h3>{title}</h3>:<span/>}{detail&&<span>{detail}</span>}</header>:null;}
type ReviewDecision='approve'|'revise'|'defer'|null;
type Review={decision:ReviewDecision;comment:string};
type CommentCorrection={itemId:string;label:'addComment'|'shortenComment';source:string;input:unknown};
type CorrectionPress={key:'Enter'|' '|'pointer';correction:CommentCorrection};
const decision=(raw:unknown):ReviewDecision=>typeof raw==='string'&&['approve','revise','defer'].includes(raw)?raw as Exclude<ReviewDecision,null>:null;
function reviewValue(raw:unknown):Review{const record=object(raw);return {decision:decision(record.decision),comment:typeof record.comment==='string'?record.comment:''};}
const decisionName=(value:ReviewDecision)=>value==='approve'?'Accepted':value==='revise'?'Changes requested':value==='defer'?'Deferred':'Not reviewed';
const REVIEW_COMMENT_LIMIT=2000;
const needsReviewComment=(review:Review)=>review.decision==='revise'&&!review.comment.trim();
const reviewCommentTooLong=(review:Review)=>review.comment.length>REVIEW_COMMENT_LIMIT;
type ReviewItem = ReviewQueueData['items'][number];
const reviewEntries=(items:readonly ReviewItem[],reviews:Record<string,unknown>)=>items.map(item=>({itemId:item.id,...reviewValue(reviews[item.id])}));

function ReviewExcerpts({ item }: { item: ReviewItem }) {
  return item.evidence?.length ? <dl className="review-material-excerpts">{item.evidence.map((excerpt, index) => <div key={index}><dt>{excerpt.label}</dt><dd>{excerpt.value}</dd></div>)}</dl> : null;
}

function ReviewPatch({ item, compact }: { item: ReviewItem; compact: boolean }) {
  const container = useRef<HTMLDivElement>(null), previous = useRef(item.id);
  useLayoutEffect(() => {
    if (previous.current === item.id) return;
    previous.current = item.id;
    const animation = animateTask(container.current, [{ opacity: .9 }, { opacity: 1 }], 140, { duration: '--ui-motion-tab', easing: '--ui-ease-enter' });
    return () => animation?.cancel();
  }, [item.id]);
  const patch = item.patch;
  if (!patch) return null;
  return <div className="review-patch-slot" ref={container}>
    <figure className="review-hunk" aria-label="Selected patch" aria-description={compact ? item.label : undefined}>
      <figcaption>{!compact && <strong>{item.label}</strong>}<code>{patch.file}</code></figcaption>
      <div className="review-hunk-lines">
        {([['Before', patch.before, patch.beforeStart, '−'], ['After', patch.after, patch.afterStart, '+']] as const).map(([side, excerpt, start, marker]) =>
          excerpt === '' ? null : excerpt.replace(/\r?\n$/, '').split(/\r?\n/).map((line, index) =>
            <div className="review-hunk-line" data-side={side} key={side + index}>
              <span className="sr-only">{start === undefined ? side : `${side} line ${start + index}`}</span>
              {start !== undefined && <span className="review-hunk-line-number" aria-hidden="true">{start + index}</span>}
              <span className="review-hunk-marker" aria-hidden="true">{marker}</span>
              <code>{line || ' '}</code>
            </div>
          ))}
      </div>
    </figure>
  </div>;
}

type ReviewCommentField = {ref:RefObject<HTMLTextAreaElement|null>;required:boolean;invalid:boolean;descriptionId?:string};
function ReviewEditor({ value, group, update, commentField }: { value: Review; group: string; update: (patch: Partial<Review>) => void; commentField?:ReviewCommentField }) {
  return <>
    <fieldset className="review-decisions">
      <legend>Your decision</legend>
      {([{ value: 'approve', label: 'Accept' }, { value: 'revise', label: 'Request changes' }, { value: 'defer', label: 'Defer' }] as const).map(option =>
        <label key={option.value} className={`review-decision-choice decision-${option.value}`} data-selected={value.decision === option.value}>
          <input type="radio" name={group} value={option.value} checked={value.decision === option.value} onChange={() => update({ decision: option.value })}/>
          <span>{option.label}</span>
        </label>
      )}
    </fieldset>
    <label className="interaction-field review-comment">
      <span>Review comment<small>{value.decision === 'revise' ? 'Required' : 'Optional'}</small></span>
      <textarea ref={commentField?.ref} aria-label="Review comment" aria-required={commentField?.required||undefined} aria-invalid={commentField?.invalid||undefined}
        aria-describedby={commentField?.descriptionId} value={value.comment} maxLength={REVIEW_COMMENT_LIMIT} rows={2} placeholder={value.decision === 'revise' ? 'What should change?' : 'Add a comment'} onChange={event => update({ comment: event.target.value })}/>
    </label>
  </>;
}

function ReviewMark({ value }: { value: ReviewDecision }) {
  return <span className="review-item-marker" aria-hidden="true">{value === 'approve' ? <Check size={14}/> : value === 'revise' ? <MessageSquare size={13}/> : value === 'defer' ? <Pause size={13}/> : <Circle size={13}/>}</span>;
}

function ReviewDecisionPanel({ item, value, group, update, pagination, submission, commentField }: {
  item: ReviewItem; value: Review; group: string; update: (patch: Partial<Review>) => void; pagination: ReactNode; submission?: ReactNode; commentField?:ReviewCommentField;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef(item.id);
  useLayoutEffect(() => {
    if (previous.current === item.id) return;
    previous.current = item.id;
    const animation = animateTask(heading.current, [{ opacity: .9 }, { opacity: 1 }], 160, { duration: '--ui-motion-status', easing: '--ui-ease-enter' });
    return () => animation?.cancel();
  }, [item.id]);
  return <section className="review-decision-panel" aria-label="Review decision">
    <h4 ref={heading}>{item.label}</h4>
    <ReviewEditor value={value} group={group} update={update} commentField={commentField}/>
    {pagination}
    {submission}
  </section>;
}

function ReviewMaterial({item,index,count}:{item:ReviewQueueData['items'][number];index:number;count:number}){
 const element=useRef<HTMLElement>(null),previous=useRef({id:item.id,index}),motion=useRef<Animation|undefined>(undefined);
 useLayoutEffect(()=>{
  const before=previous.current;previous.current={id:item.id,index};
  if(before.id===item.id)return;
  if(reducedMotion()||document.visibilityState==='hidden'){motion.current?.cancel();return;}
  const material=element.current!,direction=index>=before.index?1:-1;
  const style=getComputedStyle(material),continuing=motion.current?.playState==='running'||motion.current?.playState==='paused';
  const opacity=continuing?Number(style.opacity):.62,transform=continuing?style.transform:`translateX(${direction*8}px)`;motion.current?.cancel();
  const animation=animateTask(material,[{opacity,transform},{opacity:1,transform:`translateX(${-direction*.4}px)`,offset:.86},{opacity:1,transform:'translateX(0)'}],230);motion.current=animation;
  if(animation)void animation.finished.then(()=>{if(motion.current===animation)animation.cancel();}).catch(()=>{});
 },[item.id,index]);
 useLayoutEffect(()=>{
  const material=element.current!,preference=matchMedia('(prefers-reduced-motion: reduce)'),settle=()=>motion.current?.cancel();
  const theme=new MutationObserver(settle);theme.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  material.addEventListener('pointerdown',settle);material.addEventListener('focusin',settle);preference.addEventListener('change',settle);
  return()=>{settle();theme.disconnect();material.removeEventListener('pointerdown',settle);material.removeEventListener('focusin',settle);preference.removeEventListener('change',settle);};
 },[]);
 return <div className="review-material-stage"><article ref={element} className="review-item-material" aria-label={item.label}><p className="review-item-position">Item {index+1} of {count}</p><h4>{item.label}</h4>{item.detail&&<p className="review-item-description">{item.detail}</p>}
  <ReviewExcerpts item={item}/>
 </article></div>;
}
export function ReviewQueue({element:{props}}:ComponentRenderProps){
 const p=INTERACTION_SCHEMAS.ReviewQueue.parse(props),store=useStateStore(),artifact=useSecureArtifact(),group=useId(),raw=store.get(inputPath(p.dataBinding));
 const parsed=useMemo(()=>boundedInteractionData('ReviewQueue',raw)?INTERACTION_DATA_SCHEMAS.ReviewQueue.safeParse(raw):null,[raw]);
 const data=parsed?.success?parsed.data:null;
 const source=useMemo(()=>data?JSON.stringify([artifact?.threadId,artifact?.artifactId,artifact?.revision,p.dataBinding,p.stateKey,p.actionId,data]):null,
  [artifact?.threadId,artifact?.artifactId,artifact?.revision,p.dataBinding,p.stateKey,p.actionId,data]);
 const action=useTaskAction(source);
 const [error,setError]=useState('');
 const [receipt,setReceipt]=useState<{source:string;draft:string}|null>(null);
 const receiptNote=useRef<HTMLSpanElement>(null),cue=useRef<string|null>(null);
 const commentRef=useRef<HTMLTextAreaElement>(null),pendingCommentFocus=useRef<{source:string;itemId:string}|null>(null);
 const correctionPress=useRef<CorrectionPress|null>(null);
 const passagePane = useRef<HTMLDivElement>(null);
 const viewedPassage = useRef<string | undefined>(undefined);
 const reviewPath=statePath(p.stateKey),saved=object(store.get(reviewPath)),reviews=object(saved.items);
 const entries=reviewEntries(data?.items??[],reviews),draft=JSON.stringify(entries);
 const acknowledged=receipt!==null&&receipt.source===source&&receipt.draft===draft;
 const passages = p.presentation === 'passages', patchNotes = p.presentation === 'patch-notes';
 const actionablePassages=passages&&Boolean(p.actionId);
 const compactPatch = patchNotes && Boolean(p.actionId) && data?.items.length === 2
  && Boolean(data.items[0].patch) !== Boolean(data.items[1].patch)
  && data.items[0].label.toLowerCase() !== data.items[1].label.toLowerCase();
 const selected = data?.items.find(item => item.id === saved.selectedId) ?? data?.items[0];
 useLayoutEffect(() => {
  const pane = passagePane.current;
  const article = pane?.querySelector<HTMLElement>('.review-evidence-item[data-selected=true]');
  if (!pane || !article) return;
  const selectionChanged = viewedPassage.current !== selected?.id;
  viewedPassage.current = selected?.id;
  if (pane.scrollHeight <= pane.clientHeight) return;
  const bounds = pane.getBoundingClientRect(), material = article.getBoundingClientRect();
  // A source update keeps an intersecting passage at the reader's position.
  // An explicit selection or a displaced passage opens at its heading.
  if (!selectionChanged && material.bottom > bounds.top && material.top < bounds.bottom) return;
  pane.scrollTo({ top: pane.scrollTop + material.top - bounds.top, behavior: 'instant' });
 }, [passages, selected?.id, source]);
 useLayoutEffect(()=>{
  const pending=pendingCommentFocus.current;
  if(!pending)return;
  pendingCommentFocus.current=null;
  if(pending.source===source&&pending.itemId===selected?.id)commentRef.current?.focus({preventScroll:true});
 },[selected?.id,source]);
 useLayoutEffect(()=>{
  cue.current=null;
  setReceipt(null);
  setError('');
 },[source]);
 useLayoutEffect(()=>{
  if(!acknowledged||cue.current!==draft)return;
  cue.current=null;
  const frames=compactPatch
   ?[{opacity:.48},{opacity:1}]
   :[{opacity:.48,transform:'translateY(3px)'},{opacity:1,transform:'translateY(0)'}];
  const motion=animateTask(receiptNote.current,frames,160,{duration:'--ui-motion-status',easing:'--ui-ease-enter'});
  return ()=>motion?.cancel();
 },[acknowledged,draft,compactPatch]);
 if(!data||!selected||source===null)return <p className="interaction-unavailable" role="status">Review items are unavailable from the connected source.</p>;
 const index=data.items.indexOf(selected),current=reviewValue(reviews[selected.id]);
 const remaining=entries.filter(item=>item.decision===null).length;
 const completed=actionablePassages?entries.filter(item=>item.decision!==null&&!needsReviewComment(item)&&!reviewCommentTooLong(item)).length:entries.length-remaining;
 const missingComment=entries.find(needsReviewComment);
 const commentBlocker=actionablePassages?(missingComment??entries.find(reviewCommentTooLong)):undefined;
 const blockedPassage=commentBlocker&&data.items.find(item=>item.id===commentBlocker.itemId);
 const phase=action.busy?'sending':acknowledged?'sent':'ready';
 const correction:CommentCorrection|null=remaining===0&&blockedPassage
  ?{itemId:blockedPassage.id,label:missingComment?'addComment':'shortenComment',source,input:raw}:null;
 const labels={ready:p.actionLabel??'Send review',sending:'Sending…',sent:'Review sent',
  ...(actionablePassages?{addComment:'Add comment',shortenComment:'Shorten comment'}:{})};
 const activeLabel=phase==='ready'&&correction?correction.label:phase;
 const unavailable=phase!=='ready';
 const update=(patch:Partial<Review>,selectedId=selected.id)=>{const latest=object(store.get(statePath(p.stateKey))),items=object(latest.items);store.set(statePath(p.stateKey),{...latest,selectedId,items:{...items,[selectedId]:{...reviewValue(items[selectedId]),...patch}}});setError('');};
 const select=(id:string)=>{const latest=object(store.get(statePath(p.stateKey)));store.set(statePath(p.stateKey),{...latest,selectedId:id});setError('');};
 const currentReviews=()=>reviewEntries(data.items,object(object(store.get(reviewPath)).items));
 const focusComment=(itemId:string)=>{
  if(itemId===selected.id){setError('');commentRef.current?.focus({preventScroll:true});}
  else{pendingCommentFocus.current={source,itemId};select(itemId);}
 };
 const followCorrection=(target:CommentCorrection)=>{
  if(unavailable||source!==target.source||store.get(inputPath(p.dataBinding))!==target.input)return;
  const latest=currentReviews();
  if(latest.some(item=>item.decision===null))return;
  const missing=latest.find(needsReviewComment),blocker=missing??latest.find(reviewCommentTooLong);
  if(blocker?.itemId===target.itemId&&Boolean(missing)===(target.label==='addComment'))focusComment(blocker.itemId);
 };
 const rememberCorrection=(key:CorrectionPress['key'])=>{
  correctionPress.current=phase==='ready'&&correction?{key,correction}:null;
 };
 const releaseCorrection=(key:CorrectionPress['key'])=>{
  const press=correctionPress.current;
  if(press?.key!==key)return;
  // Space and pointer activation can dispatch the native click after release.
  setTimeout(()=>{if(correctionPress.current===press)correctionPress.current=null;},0);
 };
 const submit=async()=>{
  if(!p.actionId||unavailable)return;
  const submitted=currentReviews(),submittedDraft=JSON.stringify(submitted);
  if(receipt?.source===source&&receipt.draft===submittedDraft)return;
  if(submitted.some(item=>item.decision===null)){setError('Choose a decision for every item before sending the review.');return;}
  const missing=submitted.find(needsReviewComment);
  const incomplete=missing??submitted.find(reviewCommentTooLong);
  if(incomplete){
   if(actionablePassages)focusComment(incomplete.itemId);
   else{
    if(missing)select(missing.itemId);
    setError(missing?'Add a comment explaining the requested changes.':'Keep each comment within 2,000 characters.');
   }
   return;
  }
  setError('');
  if(await action.run(p.actionId,{reviews:submitted})){
   cue.current=JSON.stringify(currentReviews())===submittedDraft?submittedDraft:null;
   setReceipt({source,draft:submittedDraft});
  }
 };
 const activateReview=(event:MouseEvent<HTMLButtonElement>)=>{
  const press=correctionPress.current;
  const fromPointer=event.detail>0||(event.nativeEvent instanceof PointerEvent&&Boolean(event.nativeEvent.pointerType));
  const startedCorrection=press&&(press.key==='pointer')===fromPointer?press.correction:null;
  if(fromPointer)correctionPress.current=null;
  // A draft update during the gesture may already have repainted the ready label.
  const target=startedCorrection??(phase==='ready'?correction:null);
  if(target){followCorrection(target);return;}
  void submit();
 };
 const requirementsId=`${group}-requirements`;
 const explainChanges=!acknowledged&&remaining===0&&Boolean(missingComment);
 const commentGuidance='Explain the requested changes before sending.';
 const commentRequirement=blockedPassage&&(missingComment?`For ${blockedPassage.label}`:
  `${blockedPassage.label} · 2,000 character limit`);
 const commentField=actionablePassages?{ref:commentRef,required:current.decision==='revise',invalid:needsReviewComment(current)||reviewCommentTooLong(current),
  descriptionId:!acknowledged&&remaining===0&&blockedPassage?.id===selected.id?requirementsId:undefined}:undefined;
 const receiptText=`${data.items.length} ${data.items.length===1?'decision':'decisions'} sent for review`;
 const submission=p.actionId&&<div className={`interaction-footer${compactPatch?' review-compact-submission':''}`}
   data-comment-correction={phase==='ready'&&correction?true:undefined}>
   {!compactPatch&&<span id={requirementsId} className="interaction-note review-readiness" style={commentRequirement?{overflowWrap:'anywhere'}:undefined}>
    {!acknowledged&&(remaining?`Decide on ${remaining} more ${remaining===1?'item':'items'}.`:
     commentRequirement||(missingComment?commentGuidance:`Ready to send ${data.items.length} ${data.items.length===1?'decision':'decisions'}.`))}
    <span role="status">{acknowledged&&<span className="review-submission-receipt" ref={receiptNote}><Check size={13} aria-hidden="true"/>{receiptText}</span>}</span>
   </span>}
   <button type="button" className="primary review-submit-action" aria-describedby={!compactPatch||explainChanges?requirementsId:undefined}
    aria-disabled={unavailable||undefined} aria-busy={action.busy||undefined} aria-label={labels[activeLabel]} data-phase={phase}
    onKeyDown={event=>{if(!event.repeat&&(event.key==='Enter'||event.key===' '))rememberCorrection(event.key);}}
    onKeyUp={event=>{if(event.key==='Enter'||event.key===' ')releaseCorrection(event.key);}}
    onPointerDown={event=>{if(event.isPrimary&&event.button===0)rememberCorrection('pointer');}}
    onPointerCancel={()=>{if(correctionPress.current?.key==='pointer')correctionPress.current=null;}}
    onPointerUp={()=>releaseCorrection('pointer')} onBlur={()=>{correctionPress.current=null;}} onClick={activateReview}>
    {Object.entries(labels).map(([key,label])=><span key={key} ref={compactPatch&&key==='sent'?receiptNote:undefined}
     data-active={key===activeLabel||undefined} aria-hidden="true">{label}</span>)}
   </button>
   {compactPatch&&<span className="sr-only" role="status">{acknowledged?receiptText:''}</span>}
   {compactPatch&&explainChanges&&<p id={requirementsId} className="interaction-note review-readiness">{commentGuidance}</p>}
  </div>;
 const submissionError=(error||action.error)&&<p className="error-text" role="status">{error||action.error}</p>;
 const preservePagerFocus = Boolean(p.presentation);
 const previous = data.items[index - 1], next = data.items[index + 1];
 const pagination = <div className="review-item-pagination">
   <button type="button" className="quiet" aria-label="Previous item" disabled={!preservePagerFocus && !previous}
     aria-disabled={preservePagerFocus && !previous || undefined} onClick={() => { if (previous) select(previous.id); }}><ChevronLeft size={14}/>Previous</button>
   {passages && data.items.length > 2 && <span className="review-pager-position">{index + 1} of {data.items.length}</span>}
   <button type="button" className="quiet" aria-label="Next item" disabled={!preservePagerFocus && !next}
     aria-disabled={preservePagerFocus && !next || undefined} onClick={() => { if (next) select(next.id); }}>Next<ChevronRight size={14}/></button>
 </div>;
 return <section className="interaction-tools interaction-review review-queue" data-presentation={p.presentation} data-compact-patch={compactPatch||undefined} aria-label={data.title??'Review queue'}>
  <Heading title={data.title} detail={`${completed} of ${data.items.length} reviewed`}/>
  {p.presentation ? <>
    <div className="review-task-layout">
      <div className={`review-evidence-layout${passages ? ' review-passage-evidence' : ''}`} ref={passages ? passagePane : undefined}
        role={passages ? 'region' : undefined} aria-label={passages ? 'Review passages' : undefined} tabIndex={passages ? 0 : undefined}>
        {patchNotes && <ReviewPatch item={selected} compact={compactPatch}/>}
        {data.items.map(item => {
          const active = item.id === selected.id, value = reviewValue(reviews[item.id]);
          const commentStatus=actionablePassages?(needsReviewComment(value)?'Comment needed':reviewCommentTooLong(value)?'Comment too long':undefined):undefined;
          const statusId=commentStatus?`${group}-item-${item.id}-status`:undefined;
          return <article className="review-evidence-item" data-selected={active} key={item.id} aria-labelledby={`${group}-item-${item.id}`}>
            <header className="review-evidence-heading">
              <h4 id={`${group}-item-${item.id}`} className={compactPatch&&active?'sr-only':undefined}>{item.label}</h4>
              <button type="button" className={`quiet review-evidence-selection decision-${value.decision ?? 'none'}`} aria-label={`Review ${item.label}`} aria-describedby={statusId} aria-current={active ? 'step' : undefined} onClick={() => select(item.id)}>
                <ReviewMark value={value.decision}/>
                <span id={statusId}>{commentStatus??(value.decision ? decisionName(value.decision) : active ? 'Reviewing' : 'Review')}</span>
              </button>
            </header>
            {active && p.presentation === 'patch-notes' && !item.patch && <p className="interaction-note review-evidence-context">No code hunk supplied for this item.</p>}
            {item.detail && <p className="review-item-description">{item.detail}</p>}
            <ReviewExcerpts item={item}/>
            {!active && value.comment && <p className="review-margin-comment">{value.comment}</p>}
          </article>;
        })}
      </div>
      <ReviewDecisionPanel item={selected} value={current} group={group} update={update} pagination={pagination} commentField={commentField}
        submission={patchNotes?<>{submission}{submissionError}</>:undefined}/>
    </div>
  </> : <div className="review-queue-layout">
   <div className="review-item-detail"><ReviewMaterial item={selected} index={index} count={data.items.length}/>
    <ReviewEditor value={current} group={group} update={update}/>
    {pagination}
   </div>
   <nav aria-label="Review items"><ol>{data.items.map((item,itemIndex)=>{const value=reviewValue(reviews[item.id]);return <li key={item.id}><button type="button" className={`review-item-nav decision-${value.decision??'none'}`} aria-current={item.id===selected.id?'step':undefined} onClick={()=>select(item.id)}><ReviewMark value={value.decision}/><span><strong>{item.label}</strong><small>{decisionName(value.decision)}</small></span><span className="sr-only">Item {itemIndex+1}</span></button></li>;})}</ol></nav>
  </div>}
  {!patchNotes&&<>{submission}{submissionError}</>}<Source text={data.source}/>
 </section>;
}

function FieldControl({field,value,label,onChange,descriptionId,invalid=false,range=false}:{field:InteractionField;value:unknown;label:string;onChange:(value:InteractionScalar)=>void;descriptionId?:string;invalid?:boolean;range?:boolean}){
 const common={'aria-label':label,'aria-describedby':descriptionId,'aria-invalid':invalid||undefined,disabled:field.readOnly};
 if(field.type==='boolean')return <Select {...common} value={value==null?'':value===true?'true':value===false?'false':'-1'} onValueChange={next=>onChange(next===''?null:next==='true')} options={[{value:'',label:'Not set'},{value:'true',label:'Yes'},{value:'false',label:'No'}]}/>;
 if(field.type==='choice'){const selected=typeof value==='string'?field.options.findIndex(option=>option.value===value):-1;return <Select {...common} value={value==null?'':String(selected)} onValueChange={next=>onChange(next===''?null:field.options[Number(next)]?.value??null)} options={[{value:'',label:'Not set'},...field.options.map((option,index)=>({value:String(index),label:option.label}))]}/>;}
 if(field.type==='text')return <input {...common} type="text" maxLength={2000} value={typeof value==='string'?value:''} placeholder="Not set" onChange={event=>onChange(event.target.value)}/>;
 const numeric=typeof value==='number'?value:typeof value==='string'&&value.trim()?Number(value):NaN;
 const input=<input {...common} type="text" role="spinbutton" inputMode="decimal" autoComplete="off" aria-valuemin={field.min} aria-valuemax={field.max} aria-valuenow={Number.isFinite(numeric)?numeric:undefined} aria-valuetext={Number.isFinite(numeric)?undefined:typeof value==='string'&&value?value:'Not set'} value={typeof value==='number'||typeof value==='string'?value:''} placeholder="Not set" onChange={event=>onChange(event.target.value)} onKeyDown={event=>{
  if(event.nativeEvent.isComposing||event.ctrlKey||event.metaKey||event.altKey||!['ArrowUp','ArrowDown','PageUp','PageDown','Home','End'].includes(event.key))return;
  if(event.key==='Home'&&field.min===undefined||event.key==='End'&&field.max===undefined)return;
  event.preventDefault();const step=field.step??1,origin=field.min??0,current=Number.isFinite(numeric)?numeric:origin,direction=event.key==='ArrowDown'||event.key==='PageDown'?-1:1,multiple=event.key.startsWith('Page')?10:1;
  let next=event.key==='Home'?field.min!:event.key==='End'?field.max!:origin+(direction>0?Math.floor((current-origin)/step+1e-9)+multiple:Math.ceil((current-origin)/step-1e-9)-multiple)*step;
  next=Math.max(field.min??-Infinity,Math.min(field.max??Infinity,next));if(Number.isFinite(next))onChange(Math.abs(next)<1e12?String(Number(next.toFixed(12))):String(next));
 }}/>;
 if(field.type==='range'&&range)return <div className="parameter-range"><input type="range" aria-label={field.label} min={field.min} max={field.max} step={field.step??'any'} value={typeof value==='number'?value:typeof value==='string'&&value!==''&&Number.isFinite(Number(value))?Number(value):field.min} disabled={field.readOnly||value==null||value===''} aria-valuetext={value==null||value===''?'Not set':String(value)} onChange={event=>onChange(event.target.valueAsNumber)}/>{input}</div>;
 return input;
}
type EditableChange={rowId:string;columnId:string;value:InteractionScalar;previous:unknown;error?:string};
function editableReviewKey(scope:string,changes:readonly EditableChange[]){
 return JSON.stringify([scope,changes.map(({rowId,columnId,value,previous,error})=>
  JSON.stringify([rowId,columnId,value,previous,error??null])).sort()]);
}

export function EditableTable({element:{props}}:ComponentRenderProps){
 const outerTitle=useContext(ArtifactTitle),inline=useContext(ArtifactInline),p=INTERACTION_SCHEMAS.EditableTable.parse(props),store=useStateStore(),action=useTaskAction();
 const raw=store.get(inputPath(p.dataBinding)),artifact=useSecureArtifact();
 const [error,setError]=useState(''),[checked,setChecked]=useState(false),[receipt,setReceipt]=useState<string|null>(null);
 const table=useRef<HTMLDivElement>(null),notice=useRef<HTMLSpanElement>(null),priorId=useId();
 const [tableFits,setTableFits]=useState(false);
 const parsed=useMemo(()=>boundedInteractionData('EditableTable',raw)?INTERACTION_DATA_SCHEMAS.EditableTable.safeParse(raw):null,[raw]);
 const data=parsed?.success?parsed.data:undefined,edits=object(object(store.get(statePath(p.stateKey))).edits);
 const value=(rowId:string,column:InteractionField,source:unknown)=>column.readOnly?source:own(object(edits[rowId]),column.id,source);
 const changes=data?.rows.flatMap(row=>data.columns.filter(column=>!column.readOnly&&Object.hasOwn(object(edits[row.id]),column.id)).flatMap(column=>{
  const typed=typedInteractionValue(column,object(edits[row.id])[column.id]),previous=row.values[column.id]??null;
  return typed.error||!Object.is(typed.value,previous)?[{rowId:row.id,columnId:column.id,value:typed.value,previous,error:typed.error}]:[];
 }))??[];
 const scope=JSON.stringify([artifact?.threadId,artifact?.artifactId,artifact?.revision,p.dataBinding,p.stateKey,p.actionId]);
 const changeKey=editableReviewKey(scope,changes),currentKey=useRef(changeKey),reviewGeneration=useRef(0);
 useLayoutEffect(()=>{
  if(currentKey.current===changeKey)return;
  currentKey.current=changeKey;
  reviewGeneration.current++;
  setReceipt(null);
 },[changeKey]);
 const hasChanges=changes.length>0;
 const acknowledged=receipt===changeKey&&hasChanges;
 const phase=action.busy?'sending':acknowledged?'sent':'ready';
 useLayoutEffect(()=>{
  if(phase!=='sent')return;
  const motion=animateTask(notice.current,[{opacity:.5},{opacity:1}],160,{duration:'--ui-motion-status',easing:'--ui-ease-enter'});
  return ()=>motion?.cancel();
 },[phase]);
 const forReview=p.actionId&&artifact?.agentActionIds?.includes(p.actionId);
 const onlyChange=changes.length===1?changes[0]:undefined;
 const draft=onlyChange&&object(edits[onlyChange.rowId])[onlyChange.columnId];
 const singleNumeric=inline&&forReview&&data&&data.rows.length<=4&&data.columns.length<=4&&onlyChange&&!onlyChange.error&&
  typeof onlyChange.previous==='number'&&typeof onlyChange.value==='number'&&!Object.is(onlyChange.previous,-0)&&!Object.is(onlyChange.value,-0)&&
  (Object.is(draft,onlyChange.value)||draft===String(onlyChange.value))?onlyChange:undefined;
 const measuredRow=singleNumeric?.rowId,measuredColumn=singleNumeric?.columnId,measuredValue=singleNumeric?.value;
 useLayoutEffect(()=>{
  const viewport=table.current,grid=viewport?.querySelector('table');
  if(!viewport||!grid||measuredRow===undefined||measuredColumn===undefined){setTableFits(false);return;}
  const input=grid.querySelector<HTMLInputElement>(`[data-record-id="${CSS.escape(measuredRow)}"] [data-column-id="${CSS.escape(measuredColumn)}"] input`);
  if(!input){setTableFits(false);return;}
  const measure=()=>setTableFits(viewport.clientWidth>0&&getComputedStyle(grid).display==='table'&&
   viewport.scrollWidth<=viewport.clientWidth+1&&viewport.scrollHeight<=viewport.clientHeight+1&&input.scrollWidth<=input.clientWidth+1);
  measure();
  const observer=new ResizeObserver(measure);
  observer.observe(viewport);
  observer.observe(grid);
  observer.observe(input);
  return()=>observer.disconnect();
 },[measuredRow,measuredColumn,measuredValue,data]);
 if(!data)return <p className="interaction-unavailable" role="status">Editable records are unavailable from the connected source.</p>;
 const compact=tableFits&&!error&&!action.error?singleNumeric:undefined;
 const reviewDetails=hasChanges&&!compact;
 const reviewRow=singleNumeric&&data.rows.find(row=>row.id===singleNumeric.rowId);
 const unavailable=phase!=='ready'||!hasChanges;
 const labels={ready:p.actionLabel??(forReview?'Send changes for review':'Submit changes'),sending:'Sending…',sent:forReview?'Sent for review':'Changes submitted'};

 const update=(rowId:string,columnId:string,next:InteractionScalar)=>{
  reviewGeneration.current++;
  setReceipt(null);
  const latest=object(store.get(statePath(p.stateKey))),rows=object(latest.edits);
  store.set(statePath(p.stateKey),{...latest,edits:{...rows,[rowId]:{...object(rows[rowId]),[columnId]:next}}});
  setError('');
 };
 const revert=(rowId:string,columnId?:string)=>{
  const latest=object(store.get(statePath(p.stateKey))),rows={...object(latest.edits)};
  delete rows[rowId];
  reviewGeneration.current++;
  setReceipt(null);
  setError('');
  store.set(statePath(p.stateKey),{...latest,edits:rows});
  const row=table.current?.querySelector(`[data-record-id="${CSS.escape(rowId)}"]`);
  const cell=columnId===undefined?row:row?.querySelector(`[data-column-id="${CSS.escape(columnId)}"]`);
  cell?.querySelector<HTMLElement>(':is(input,select,button)')?.focus({preventScroll:true});
 };
 const submit=async()=>{
  if(!p.actionId||unavailable)return;
  setChecked(true);
  const latest=object(object(store.get(statePath(p.stateKey))).edits),result:EditableChange[]=[];
  for(const row of data.rows)for(const column of data.columns){
   if(column.readOnly)continue;
   const edited=object(latest[row.id]),previous=row.values[column.id]??null;
   const typed=typedInteractionValue(column,own(edited,column.id,previous));
   if(typed.error){setError(`${row.label??row.id} · ${column.label}: ${typed.error}`);return;}
   if(Object.hasOwn(edited,column.id)&&!Object.is(typed.value,previous)){
    result.push({rowId:row.id,columnId:column.id,value:typed.value,previous});
   }
  }
  setError('');
  if(!result.length)return;
  const key=editableReviewKey(scope,result),generation=reviewGeneration.current;
  const accepted=await action.run(p.actionId,{changes:result.map(({rowId,columnId,value})=>({rowId,columnId,value}))});
  if(accepted&&reviewGeneration.current===generation&&currentKey.current===key)setReceipt(key);
 };
 return <section className="interaction-tools interaction-table editable-table" aria-label={data.title??'Editable records'}>{data.title&&data.title!==outerTitle&&<h3 className="editable-table-title">{data.title}</h3>}
  <div ref={table} className="editable-table-scroll" tabIndex={0} aria-label="Editable records grid">
   <table><caption className="sr-only">Editable records</caption><thead><tr><th scope="col">Record</th>{data.columns.map(column=><th key={column.id} scope="col" data-field-type={column.type} data-readonly={column.readOnly||undefined}>{column.label}{column.readOnly&&<small>Read only</small>}{column.required&&<span className="sr-only">Required</span>}</th>)}</tr></thead>
    <tbody>{data.rows.map(row=><tr key={row.id} data-record-id={row.id}>
     <th scope="row">{row.label??row.id}</th>
     {data.columns.map(column=>{
      const source=row.values[column.id]??null,current=value(row.id,column,source),typed=typedInteractionValue(column,current);
      const invalid=checked&&Boolean(typed.error);
      const edited=!column.readOnly&&Object.hasOwn(object(edits[row.id]),column.id)&&(Boolean(typed.error)||!Object.is(typed.value,source));
      const descriptionId=compact?.rowId===row.id&&compact.columnId===column.id?priorId:undefined;
      return <td key={column.id} data-column-id={column.id} data-label={column.label} data-field-type={column.type} data-readonly={column.readOnly||undefined} className={edited?'is-edited':''}>
       {column.readOnly?<span className="editable-readonly">{showField(column,current)}</span>:<>
        <FieldControl field={column} label={`${row.label??row.id} · ${column.label}`} value={current} descriptionId={descriptionId} invalid={invalid} onChange={next=>update(row.id,column.id,next)}/>
        {edited&&<small className="editable-original" id={descriptionId}>Was {showField(column,source)}</small>}
       </>}
      </td>;
     })}
    </tr>)}</tbody>
   </table>
  </div>
  {!data.rows.length&&<p className="interaction-note">No records supplied.</p>}
  <section className="editable-record-review" aria-label={reviewDetails?'Proposed record changes':undefined} data-edited={reviewDetails||undefined} data-compact={compact?true:undefined}>
   {(hasChanges||p.actionId)&&<div className="editable-review-toolbar">
    {reviewDetails&&<strong>Proposed record changes</strong>}
    {singleNumeric&&reviewRow&&<button type="button" className="quiet editable-inline-revert" aria-label={`Revert changes to ${reviewRow.label??reviewRow.id}`} onClick={()=>revert(reviewRow.id,singleNumeric.columnId)}>Revert</button>}
    {p.actionId&&<button type="button" className="primary editable-review-action" aria-disabled={unavailable||undefined}
     aria-busy={action.busy||undefined} aria-label={labels[phase]} data-phase={phase} onClick={()=>void submit()}>
     {Object.entries(labels).map(([key,label])=><span key={key} ref={key==='sent'?notice:undefined} data-active={key===phase||undefined} aria-hidden="true">{label}</span>)}
    </button>}
   </div>}
   <MotionRegion open={reviewDetails}>
    {reviewDetails&&<div className="editable-record-proposal">
     {data.rows.map(row=>{
      const rowChanges=changes.filter(change=>change.rowId===row.id);
      if(!rowChanges.length)return null;
      const label=row.label??row.id;
      return <div key={row.id} role="group" aria-label={label} className="editable-proposal-row">
       <div className="editable-proposal-heading"><strong>{label}</strong>{row.id!==reviewRow?.id&&<button type="button" className="quiet" aria-label={`Revert changes to ${label}`} onClick={()=>revert(row.id)}>Revert row</button>}</div>
       <dl>{rowChanges.map(change=>{
        const field=data.columns.find(column=>column.id===change.columnId)!;
        return <div key={change.columnId}><dt>{field.label}</dt><dd><span className="editable-proposal-source"><span className="sr-only">Current: </span>{showField(field,change.previous)}</span><span aria-hidden="true">→</span><span className={change.error?'error-text':undefined}><span className="sr-only">Proposed: </span>{change.error??showField(field,change.value)}</span></dd></div>;
       })}</dl>
      </div>;
     })}
    </div>}
   </MotionRegion>
   {p.actionId&&<span className="sr-only" role="status">{acknowledged?`${changes.length} ${changes.length===1?'change':'changes'} ${forReview?'sent for review':'submitted'}`:''}</span>}
  </section>
  {(error||action.error)&&<p className="error-text" role="status">{error||action.error}</p>}<Source text={data.source}/></section>;
}
function readParameterValues(data:ParameterControlsData,edits:Record<string,unknown>){
 const values:Record<string,InteractionScalar>={};
 for(const control of data.controls){
  const current=control.readOnly?control.value:own(edits,control.id,control.value);
  const typed=typedInteractionValue(control,current);
  if(typed.error)return {values:null,error:`${control.label}: ${typed.error}`};
  values[control.id]=typed.value;
 }
 return {values,error:''};
}
export function ParameterControls({element:{props}}:ComponentRenderProps){
 const p=INTERACTION_SCHEMAS.ParameterControls.parse(props),store=useStateStore(),raw=store.get(inputPath(p.dataBinding));
 const artifact=useSecureArtifact(),exportSource=useContext(ImageExportSource);
 const [error,setError]=useState(''),[checked,setChecked]=useState(false),[receipt,setReceipt]=useState<string|null>(null);
 const controls=useRef<HTMLDivElement>(null),notice=useRef<HTMLSpanElement>(null),descriptionPrefix=useId();
 const parsed=useMemo(()=>boundedInteractionData('ParameterControls',raw)?INTERACTION_DATA_SCHEMAS.ParameterControls.safeParse(raw):null,[raw]);
 const data=parsed?.success?parsed.data:undefined;
 const exportProposal=exportSource!==null&&p.actionId!==undefined&&artifact?.agentActionIds?.includes(p.actionId)===true;
 const compact=exportProposal&&data!==undefined&&data.controls.length<=4;
 const scope=useMemo(()=>exportProposal&&data?JSON.stringify([artifact?.threadId,artifact?.artifactId,artifact?.revision,p.dataBinding,p.stateKey,p.actionId,exportSource,data]):null,
  [exportProposal,data,artifact?.threadId,artifact?.artifactId,artifact?.revision,p.dataBinding,p.stateKey,p.actionId,exportSource]);
 const action=useTaskAction(exportProposal?scope:undefined);
 const readEdits=()=>object(object(store.get(statePath(p.stateKey))).values);
 const values=readEdits(),draft=scope&&data?readParameterValues(data,values).values:null;
 const draftKey=draft?JSON.stringify([scope,draft]):null;
 const currentDraft=useRef(draftKey),draftGeneration=useRef(0);
 useLayoutEffect(()=>{
  if(currentDraft.current===draftKey)return;
  currentDraft.current=draftKey;
  draftGeneration.current++;
  setReceipt(null);
 },[draftKey]);
 const acknowledged=draftKey!==null&&receipt===draftKey;
 const phase=action.busy?'sending':acknowledged?'sent':'ready';
 useLayoutEffect(()=>{
  if(phase!=='sent')return;
  const animation=animateTask(notice.current,[{opacity:.5},{opacity:1}],160,{duration:'--ui-motion-status',easing:'--ui-ease-enter'});
  return ()=>animation?.cancel();
 },[phase]);
 if(!data)return <p className="interaction-unavailable" role="status">Parameters are unavailable from the connected source.</p>;
 const changes=data.controls.filter(control=>!control.readOnly&&Object.hasOwn(values,control.id)).flatMap(control=>{
  const current=values[control.id],typed=typedInteractionValue(control,current);
  return typed.error||!Object.is(typed.value,control.value)?[{control,current,typed}]:[];
 });
 const update=(id:string,next:InteractionScalar)=>{
  const latest=object(store.get(statePath(p.stateKey)));
  store.set(statePath(p.stateKey),{...latest,values:{...object(latest.values),[id]:next}});
  setError('');
 };
 const reset=(id:string)=>{
  const latest=object(store.get(statePath(p.stateKey))),next={...object(latest.values)};
  delete next[id];
  store.set(statePath(p.stateKey),{...latest,values:next});
  setError('');
  const row=controls.current?.querySelector(`[data-parameter-id="${CSS.escape(id)}"]`);
  row?.querySelector<HTMLElement>('input:not(:disabled),button[role="combobox"]:not(:disabled)')?.focus({preventScroll:true});
 };
 const submit=async()=>{
  if(!p.actionId||action.busy||acknowledged)return;
  setChecked(true);
  const result=readParameterValues(data,readEdits());
  setError(result.error);
  if(!result.values)return;
  const submitted=scope?JSON.stringify([scope,result.values]):null,generation=draftGeneration.current;
  const accepted=await action.run(p.actionId,{values:result.values});
  if(accepted&&submitted!==null&&draftGeneration.current===generation&&currentDraft.current===submitted)setReceipt(submitted);
 };
 const labels={ready:p.actionLabel??'Review export proposal',sending:'Sending…',sent:'Proposal sent'};
 const footerError=(!compact&&error)||action.error;
 return <section className="interaction-tools interaction-parameters parameter-controls" aria-label={data.title??'Parameters'} data-export-proposal={exportProposal||undefined}>
  <Heading title={data.title} detail={!exportProposal&&changes.length?`${changes.length} ${changes.length===1?'change':'changes'}`:undefined}/>
  <div ref={controls} className="parameter-list">{data.controls.map(control=>{
   const current=control.readOnly?control.value:own(values,control.id,control.value),invalid=checked&&Boolean(typedInteractionValue(control,current).error);
   const change=changes.find(entry=>entry.control.id===control.id);
   const descriptionId=`${descriptionPrefix}-${control.id}`;
   const field=<FieldControl field={control} descriptionId={compact&&change?descriptionId:undefined} label={control.type==='range'?`${control.label} value`:control.label} value={current} invalid={invalid} range onChange={next=>update(control.id,next)}/>;
   return <div className={`parameter-row parameter-type-${control.type}${change?' parameter-is-changed':''}`} key={control.id} data-parameter-id={control.id}>
    <div className="parameter-label"><strong>{control.label}</strong>{control.description&&<p>{control.description}</p>}{control.readOnly&&<small>Read only</small>}{'min'in control&&(control.min!==undefined||control.max!==undefined)&&<small className="parameter-bounds">{control.min!==undefined&&control.max!==undefined?`${control.min}–${control.max}`:control.min!==undefined?`Minimum ${control.min}`:`Maximum ${control.max}`}{control.step!==undefined&&control.step!==1?` · step ${control.step}`:''}</small>}</div>
    {compact?<div className="parameter-field-value">{field}<ExportParameterChange change={change} descriptionId={descriptionId} busy={action.busy} reset={reset}/></div>:field}
   </div>;
  })}</div>
  {!compact&&<ParameterProposal changes={changes} busy={action.busy} reset={reset} heading={exportProposal?'Proposed export settings':undefined}/>}
  {p.actionId&&<div className={compact?'interaction-footer export-proposal-footer':'interaction-footer'}>{compact?<Source text={data.source}/>:<span/>}{exportProposal?
   <button type="button" className="primary export-proposal-action" aria-disabled={phase!=='ready'||undefined} aria-busy={action.busy||undefined} aria-label={labels[phase]} data-phase={phase} onClick={()=>void submit()}>
    {Object.entries(labels).map(([key,label])=><span key={key} ref={key==='sent'?notice:undefined} data-active={key===phase||undefined} aria-hidden="true">{label}</span>)}
   </button>:<button type="button" className="primary" disabled={action.busy} onClick={()=>void submit()}>{action.busy?'Sending…':p.actionLabel??'Apply settings'}</button>}
  </div>}
  {exportProposal&&<span className="sr-only" role="status">{acknowledged?'Proposal sent':compact?error:''}</span>}
  {footerError&&<p className="error-text" role="status">{footerError}</p>}{!compact&&<Source text={data.source}/>}</section>;
}
type ParameterChange={control:ParameterControlsData['controls'][number];current:unknown;typed:ReturnType<typeof typedInteractionValue>};
function ExportParameterChange({change,descriptionId,busy,reset}:{change?:ParameterChange;descriptionId:string;busy:boolean;reset:(id:string)=>void}){
 const retained=useRef(change);
 if(change)retained.current=change;
 const entry=retained.current;
 return <MotionRegion open={Boolean(change)} className="parameter-inline-region">{entry&&<div className="parameter-inline-change">
  <span id={descriptionId}>Was {showField(entry.control,entry.control.value)}</span>
  <button type="button" className="quiet parameter-reset" aria-label={`Reset ${entry.control.label}`} disabled={busy} onClick={()=>reset(entry.control.id)}><RotateCcw size={12}/><span>Reset</span></button>
  {entry.typed.error&&<span className="parameter-proposal-error">{entry.typed.error}</span>}
 </div>}</MotionRegion>;
}
function ParameterProposal({changes,busy,reset,heading='Changes to apply'}:{changes:ParameterChange[];busy:boolean;reset:(id:string)=>void;heading?:string}){
 const retained=useRef(changes);if(changes.length)retained.current=changes;
 return <MotionRegion open={changes.length>0} className="parameter-proposal-region"><section className="parameter-proposal" aria-label={heading}><h4>{heading}</h4><ul>{retained.current.map(({control,current,typed})=><li key={control.id}><span className="parameter-proposal-label">{control.label}</span><div className="parameter-proposal-values"><span className="parameter-original"><small>Current</small><span>{showField(control,control.value)}</span></span><ArrowRight size={12} aria-label="to"/><strong className="parameter-proposed"><small>Proposed</small><span>{showField(control,current)}</span></strong></div><button type="button" className="quiet parameter-reset" aria-label={`Reset ${control.label}`} disabled={busy} onClick={()=>reset(control.id)}><RotateCcw size={12}/><span>Reset</span></button>{typed.error&&<span className="parameter-proposal-error">{typed.error}</span>}</li>)}</ul></section></MotionRegion>;
}
export const INTERACTION_REGISTRY:ComponentRegistry={ReviewQueue,EditableTable,ParameterControls};
