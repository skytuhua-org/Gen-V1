import { Children, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useStateStore, type ComponentRenderProps } from '@json-render/react';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { operationStatusData, statusData, WORKFLOW_SCHEMAS } from '../../../packages/ui-catalog/workflow';
import './task-interface.css';

export { ArtifactTitle } from './task-context';
export { RelationshipGraph } from './RelationshipGraph';
import { committedVisualSignature, inputPath, StaleMigrationReady, SigningDocumentContext, SigningReviewContext, statePath, useChoiceValidation } from './task-context';
import { useSecureArtifact } from './secure-artifact-context';
import { useDocumentEvidence } from './document-evidence';
import { StatusIcon, operationStatusKind, type StatusKind } from './task-status';
import {ARTIFACT_STATUS_FLASH,type ArtifactStatusFlash} from './task-status';
import { animateTask, reducedMotion, TASK_MOTION } from './task-motion';
import './task-motion.css';
import './document-preview.css';
import {createSpringValue} from './motion-spring';
import {observeMotionPolicy} from './motion-policy';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function ChoiceList({ element: { props } }: ComponentRenderProps) {
  const { stateKey, label, options, custom, required, disabled } = WORKFLOW_SCHEMAS.ChoiceList.parse(props);
  const store = useStateStore();
  const validation = useChoiceValidation();
  const scope = useSecureArtifact();
  const group = useId();
  const instanceId = useId();
  const errorId = useId();
  const value = store.get(statePath(stateKey));
  const [choosingCustom, setChoosingCustom] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [eligible, setEligible] = useState(true);
  const fieldset = useRef<HTMLFieldSetElement>(null);
  const customInput = useRef<HTMLInputElement>(null);
  const editVersion = useRef(0);
  const [customError, setCustomError] = useState(false);
  const customErrorId = useId();
  const isEmail = custom?.inputType === 'email';
  const hasCustomValue = typeof value === 'string' && value.length > 0 && !options.some(option => option.value === value);
  const customSelected = Boolean(custom && (choosingCustom || hasCustomValue));
  const current = useRef({ value, options, customSelected, customLabel: custom?.label, hasCustom: Boolean(custom), required, disabled, label });
  const secureScope = useRef(scope);
  current.current = { value, options, customSelected, customLabel: custom?.label, hasCustom: Boolean(custom), required, disabled, label };
  secureScope.current = scope;
  const computeEligible = () => {
    if (secureScope.current?.active === false || current.current.disabled) return false;
    let node: HTMLElement | null = fieldset.current;
    if (!node) return false;
    for (; node; node = node.parentElement) {
      if (node.hidden || node.inert || node.getAttribute('aria-hidden') === 'true') return false;
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    }
    return true;
  };
  const userEdited = () => {
    editVersion.current += 1;
    setInvalid(false);
    validation?.notifyUserEdit(instanceId, editVersion.current);
  };
  useLayoutEffect(() => {
    const field = fieldset.current;
    if (!field || !validation) return;
    const entry = {
      instanceId,
      stateKey,
      fieldset: field,
      isEligible: computeEligible,
      isRequired: () => current.current.required === true,
      isValid: () => {
        if (current.current.required !== true) return true;
        if (current.current.customSelected) return typeof current.current.value === 'string' && current.current.value.length > 0;
        const enabledOptions = current.current.options.filter(option => !option.disabled);
        if (enabledOptions.length === 0 && !current.current.hasCustom) return true;
        return enabledOptions.some(option => option.value === current.current.value);
      },
      capture: () => {
        const selected = current.current.options.find(option => option.value === current.current.value);
        return { instanceId, stateKey, label: current.current.label, valueLabel: current.current.customSelected ? String(current.current.customLabel ?? '') : selected?.label ?? '', userEditVersion: editVersion.current };
      },
      setInvalid,
      focusInvalid: () => {
        const target = current.current.customSelected ? customInput.current : [...field.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(input => !input.disabled);
        target?.focus();
      },
    };
    return validation.register(entry);
  }, [validation, instanceId, stateKey]);
  useLayoutEffect(() => {
    const field = fieldset.current;
    if (!field) return;
    const sync = () => setEligible(previous => {
      const next = computeEligible();
      return previous === next ? previous : next;
    });
    // MutationObserver callbacks and React state updaters run inside the
    // microtask checkpoint, before the browser recalculates style for the
    // very attribute removal being signalled — measured in the #4562 round-3
    // reproduction: data-artifact-pending already absent while computed
    // visibility still reads hidden. Worse, a remount mid-cascade can land
    // after the final mutation, so no observer signal ever fires for it.
    // The trailing verification is ordered by the event loop, not by time
    // margins: the double-rAF leg is guaranteed to run after the first frame
    // whose style recalculation applies the removal, and the timer leg covers
    // windows where frame production itself is throttled (occlusion).
    let trailing = 0;
    let trailingTimer = 0;
    const syncAfterStyleRecalc = () => {
      if (!trailing) {
        trailing = requestAnimationFrame(() => {
          trailing = requestAnimationFrame(() => {
            trailing = 0;
            sync();
          });
        });
      }
      if (!trailingTimer) {
        trailingTimer = window.setTimeout(() => {
          trailingTimer = 0;
          sync();
        }, 250);
      }
    };
    const syncObserved = () => { sync(); syncAfterStyleRecalc(); };
    syncObserved();
    // Artifact visibility is gated by lifecycle attributes outside the original
    // filter: data-artifact-measuring/pending hold visibility:hidden through the
    // async measurement and journal-readiness cascade (multi-frame, load-dependent),
    // and data-entry-phase marks the entrance. Without observing them, a false
    // initial computation sticks forever (#4562) — under OS reduced motion no
    // incidental animation noise ever re-triggers the sync.
    const observer = new MutationObserver(syncObserved);
    for (let node: HTMLElement | null = field; node; node = node.parentElement) observer.observe(node, { attributes: true, attributeFilter: ['hidden', 'inert', 'aria-hidden', 'class', 'style', 'data-entry-phase', 'data-artifact-measuring', 'data-artifact-pending'] });
    const resize = new ResizeObserver(sync);
    resize.observe(field);
    window.addEventListener('resize', sync);
    // Post-layout initial re-check: after the first paint the mount-time
    // chain has settled, so a false initial computation corrects itself on a
    // deterministic signal instead of incidental layout noise.
    const settle = requestAnimationFrame(sync);
    return () => { observer.disconnect(); resize.disconnect(); window.removeEventListener('resize', sync); cancelAnimationFrame(settle); if (trailing) { cancelAnimationFrame(trailing); trailing = 0; } if (trailingTimer) { clearTimeout(trailingTimer); trailingTimer = 0; } };
  }, [scope?.active, disabled]);
  const describedBy = invalid ? errorId : undefined;
  const choiceInputProps = { 'aria-invalid': invalid || undefined, 'aria-describedby': describedBy } as const;
  return <fieldset ref={fieldset} className="task-choices" disabled={disabled || !eligible} aria-invalid={invalid || undefined} aria-describedby={describedBy}>
    <legend>{label}</legend>
    {options.map(option => <label key={option.value} className={`task-choice ${value === option.value ? 'is-selected' : ''}`}>
      <input {...choiceInputProps} type="radio" name={group} value={option.value} checked={!customSelected && value === option.value} required={required} disabled={option.disabled} onChange={() => { setChoosingCustom(false); store.set(statePath(stateKey), option.value); userEdited(); }} />
      <span className="task-choice-copy"><span>{option.label}</span>{option.description && <small>{option.description}</small>}</span>
      {option.detail && <span className="task-choice-detail">{option.detail}</span>}
    </label>)}
    {custom && <div className="task-choice-custom"><label className={`task-choice ${customSelected ? 'is-selected' : ''}`}><input {...choiceInputProps} type="radio" name={group} checked={customSelected} required={required} onChange={() => { setChoosingCustom(true); if (!hasCustomValue) store.set(statePath(stateKey), ''); userEdited(); requestAnimationFrame(() => customInput.current?.focus()); }} /><span className="task-choice-copy">{custom.label}</span></label>{customSelected && <div className="task-choice-custom-row"><input {...choiceInputProps} ref={customInput} className={`task-choice-custom-input ${customError ? 'is-invalid' : ''}`} aria-label={custom.label + ', custom answer'} aria-describedby={[invalid ? errorId : '', customError ? customErrorId : ''].filter(Boolean).join(' ') || undefined} aria-invalid={invalid || customError || undefined} placeholder={custom.placeholder} value={hasCustomValue ? String(value) : ''} maxLength={500} required={required} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); store.set(statePath(stateKey), undefined); setChoosingCustom(false); setCustomError(false); userEdited(); } }} onBlur={event => { const next = event.currentTarget.value; setCustomError(isEmail && next.length > 0 && !EMAIL_PATTERN.test(next)); if (!next && !required) setChoosingCustom(false); }} onChange={event => { store.set(statePath(stateKey), event.target.value); userEdited(); if (customError) setCustomError(isEmail && event.target.value.length > 0 && !EMAIL_PATTERN.test(event.target.value)); }} />{customError && <span id={customErrorId} role="alert" className="task-choice-custom-error">Enter a valid email address.</span>}</div>}</div>}
    {invalid && <p className="task-choice-error" id={errorId}>Pick an option first.</p>}
  </fieldset>;
}

export function Steps({ element, children }: ComponentRenderProps) {
  const { stateKey, steps, defaultStep, presentation } = WORKFLOW_SCHEMAS.Steps.parse(element.props);
  const fieldRail = presentation === 'field-rail';
  const linked = useContext(SigningDocumentContext), documentEvidence = useDocumentEvidence();
  const signing = fieldRail && linked?.stepStateKey === stateKey && element.children?.[linked.reviewIndex] === linked.reviewId ? linked : null;
  const store = useStateStore();
  const value = store.get(statePath(stateKey));
  const current = Math.max(0, steps.findIndex(step => step.key === (value ?? defaultStep)));
  const initialStep = defaultStep ?? steps[0].key;
  useEffect(() => {
    let mounted = true;
    // Parent draft subscriptions attach in this commit; initialize afterwards so
    // the visible default is journaled just like a subsequent local step change.
    queueMicrotask(() => { if (mounted && store.get(statePath(stateKey)) === undefined) store.set(statePath(stateKey), initialStep); });
    return () => { mounted = false; };
  }, [store, stateKey, initialStep]);
  const panels = Children.toArray(children);
  const rail = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null), previous = useRef(current);
  const [leaving, setLeaving] = useState<number | null>(null);
  const height = useRef<ReturnType<typeof createSpringValue> | undefined>(undefined), initialized = useRef(false), opacity = useRef(new Map<number,number>());
  useLayoutEffect(() => {
    const from = previous.current; previous.current = current;
    const shell=content.current!,outgoing=shell.children[from] as HTMLElement,incoming=shell.children[current] as HTMLElement;
    if (!outgoing || !incoming) { setLeaving(null); return; }
    if(!height.current)height.current=createSpringValue(shell.getBoundingClientRect().height,value=>{shell.style.height=`${value}px`;},()=>{shell.dataset.heightPhase='settled';});
    const measure = () => {
      const spring = height.current!;
      spring.to(incoming.getBoundingClientRect().height, !initialized.current || reducedMotion());
      shell.dataset.heightPhase = spring.active ? 'moving' : 'settled';
      initialized.current = true;
    };
    measure();const observer=new ResizeObserver(measure);observer.observe(incoming);
    const stopObservingMotion=observeMotionPolicy(policy=>{if(policy!=='full')measure();});
    let active=true;const animations:Animation[]=[];
    if(from!==current){
      const incomingOpacity=opacity.current.get(current)??0,outgoingOpacity=opacity.current.get(from)??1;opacity.current.clear();
      incoming.style.opacity='1';outgoing.style.opacity='0';
      if(reducedMotion())setLeaving(null);
      else{
        setLeaving(from);const direction=current>from?1:-1;
        const enter=animateTask(incoming,[{opacity:incomingOpacity,transform:`translateX(${direction*6}px)`},{opacity:1,transform:'translateX(0)'}],240,fieldRail?{duration:'--ui-motion-panel-enter',easing:'--ui-ease-enter'}:undefined);
        const exit=animateTask(outgoing,[{opacity:outgoingOpacity,transform:'translateX(0)'},{opacity:0,transform:`translateX(${-direction*3}px)`}],120,fieldRail?{duration:'--ui-motion-remove',easing:'--ui-ease-move'}:undefined);
        if(enter)animations.push(enter);if(exit)animations.push(exit);
        void Promise.all(animations.map(animation=>animation.finished)).then(()=>{if(active)setLeaving(null);}).catch(()=>{});
      }
    }
    return()=>{active=false;opacity.current.set(current,Number(getComputedStyle(incoming).opacity));opacity.current.set(from,Number(getComputedStyle(outgoing).opacity));animations.forEach(animation=>animation.cancel());observer.disconnect();stopObservingMotion();};
  }, [current,fieldRail]);
  useLayoutEffect(()=>()=>height.current?.dispose(),[]);
  const id = useId();
  const go = (index: number) => store.set(statePath(stateKey), steps[index].key);
  const goFromPager = (index: number, trigger: HTMLButtonElement) => {
    if (fieldRail && document.activeElement === trigger && (index === 0 || index === steps.length - 1)) {
      rail.current?.querySelectorAll('button')[index]?.focus({ preventScroll: true });
    }
    go(index);
  };
  const reviewStep = signing ? steps[signing.reviewIndex].key : undefined;
  const isReviewCurrent = () => (store.get(statePath(stateKey)) ?? initialStep) === reviewStep;
  const review = signing && {
    binding: signing,
    isCurrent: isReviewCurrent,
    openSignature: () => {
      if (!isReviewCurrent()) return;
      rail.current?.querySelectorAll('button')[signing.signatureIndex]?.focus({ preventScroll: true });
      go(signing.signatureIndex);
    },
  };
  const fieldStates = fieldRail ? steps.map((step, index) => {
    if (!step.valueStateKey) return null;
    const field = store.get(statePath(step.valueStateKey));
    if (signing?.signatureIndex === index) return Boolean(committedVisualSignature(field, documentEvidence));
    return typeof field === 'string' ? field.trim().length > 0 : field != null && field !== false;
  }) : [];
  const fieldCount = fieldStates.filter(state => state !== null).length;
  return <section className="task-steps" data-presentation={presentation} aria-label="Current task step">
    {fieldRail ? <nav ref={rail} className="task-field-rail" aria-label="Document fields" aria-describedby={fieldCount ? `${id}-progress` : undefined}>
      {fieldCount > 0 && <span id={`${id}-progress`} className="sr-only">{fieldStates.filter(Boolean).length} of {fieldCount} filled</span>}
      <ol>
        {steps.map((step, index) => {
          const filled = fieldStates[index], status = filled === null ? null : filled ? 'Filled' : 'Needs input';
          const detailId = `${id}-field-${index}`;
          return <li key={step.key}>
            <button type="button" className="task-field-rail-item" aria-label={`Go to ${step.label}`} aria-current={index === current ? 'step' : undefined} aria-describedby={status ? detailId : undefined} data-filled={filled ?? undefined} onClick={() => go(index)}>
              {filled !== null && <span className="task-field-rail-marker" aria-hidden="true">{filled && <Check size={10}/>}</span>}
              <strong>{step.label}</strong>
              {status && <span id={detailId} className="sr-only">{status}</span>}
            </button>
          </li>;
        })}
      </ol>
    </nav> : <div className="task-step-label" id={`${id}-label`}>{steps[current].label}<span>{current + 1} of {steps.length}</span></div>}
    {steps[current].description && <p className="task-step-description">{steps[current].description}</p>}
    <div className="task-step-content" ref={content}>{panels.map((panel, i) => <div key={steps[i]?.key ?? i} hidden={i !== current && i !== leaving} inert={i !== current} aria-hidden={i !== current || undefined} data-phase={i === current ? 'current' : i === leaving ? 'leaving' : 'inactive'} style={{ position:'absolute',left:0,top:0,width:'100%',minWidth:0 }} role="group" aria-label={steps[i]?.label}>{review && signing?.reviewIndex === i ? <SigningReviewContext value={review}>{panel}</SigningReviewContext> : panel}</div>)}</div>
    <nav className="task-step-navigation" aria-label="Task steps">
      <button type="button" className="quiet task-step-back" aria-label="Previous step" disabled={current === 0} onClick={event => goFromPager(current - 1, event.currentTarget)}><ArrowLeft size={13} />Back</button>
      {!fieldRail && <div className="task-step-markers">{steps.map((step, index) => <button key={step.key} type="button" aria-label={`Go to ${step.label}`} aria-current={current === index ? 'step' : undefined} onClick={() => go(index)}><span /></button>)}</div>}
      {current < steps.length - 1 && <button type="button" className="quiet task-step-next" aria-label="Next step" aria-description={fieldRail?`Go to ${steps[current+1].label}`:undefined} onClick={event => goFromPager(current + 1, event.currentTarget)}>{fieldRail?steps[current+1].label:'Next'}<ArrowRight size={13} /></button>}
    </nav>
  </section>;
}

export function Status({ element: { props } }: ComponentRenderProps) {
  const store = useStateStore(), staleMigrationReady = useContext(StaleMigrationReady);
  const raw = typeof props.dataBinding === 'string' ? store.get(inputPath(props.dataBinding)) : { status: props.status, label: props.label, detail: props.detail };
  const parsed = statusData.safeParse(raw);
  const operation = operationStatusData.safeParse(raw);
  if (!parsed.success && !operation.success) return <p className="task-unavailable">Status is unavailable from the connected source.</p>;
  const labels: Record<string, string> = { prepared: 'Prepared · not run', running: 'Running', succeeded: 'Completed', failed: 'Failed', cancelled: 'Cancelled', unknown: 'Outcome unknown' };
  const op = operation.success ? operation.data : undefined;
  const receipt = op?.result && typeof op.result === 'object' ? op.result as Record<string, unknown> : undefined;
  const exit = typeof receipt?.exitCode === 'number' && Number.isFinite(receipt.exitCode) ? `Exit code ${receipt.exitCode}` : undefined;
  const sourceDetail = op ? op.error || op.progress?.message || op.message || exit || (op.status === 'prepared' && op.approved === false ? 'Awaiting approval' : op.status === 'succeeded' ? undefined : labels[op.status]) : parsed.success ? parsed.data.detail : undefined;
  const label = typeof props.label === 'string' ? props.label : op?.description || op?.kind || (parsed.success ? parsed.data.label : 'Operation');
  const status = op ? operationStatusKind[op.status] : parsed.success ? parsed.data.status : 'neutral';
  const detail = sourceDetail && sourceDetail.length > 180 ? `${sourceDetail.slice(0, 180)}…` : sourceDetail;
  const hidden = staleMigrationReady && parsed.success && typeof props.dataBinding === 'string' &&
    [props.label, props.detail, props.status, props.presentation].every(value => value === undefined) &&
    parsed.data.status === 'neutral' && parsed.data.label === 'Workspace assignments ready for review' &&
    parsed.data.detail === undefined;
  return <StatusPresentation view={{ label, status, detail, hidden }} receipt={props.presentation === 'receipt'} operation={Boolean(op)} raw={raw} />;
}

type StatusView = { label: string; status: StatusKind; detail?: string; hidden: boolean };
function StatusPresentation({ view, receipt, operation, raw }: { view: StatusView; receipt: boolean; operation: boolean; raw: unknown }) {
  const current = useRef<HTMLDivElement>(null), previousElement = useRef<HTMLDivElement>(null);
  const previous = useRef(view), [leaving, setLeaving] = useState<StatusView | null>(null);
  const signature = JSON.stringify([view.status,operation&&raw&&typeof raw==='object'?(raw as {operationId?:unknown}).operationId:null]);
  const currentOpacity=useRef(1);
  const flashSignature = JSON.stringify([signature, view.label]);
  const previousFlash = useRef(flashSignature);
  useLayoutEffect(() => {
    if (previousFlash.current === flashSignature) return;
    previousFlash.current = flashSignature;
    const node = current.current;
    if (!node?.closest('.task-tab-panel[hidden]')) return;
    node.dispatchEvent(new CustomEvent<ArtifactStatusFlash>(ARTIFACT_STATUS_FLASH, {
      bubbles: true, composed: true, detail: { status: view.status, label: view.label.trim() || view.status },
    }));
  }, [flashSignature, view.label, view.status]);
  useLayoutEffect(() => {
    const from = previous.current; previous.current = view;
    if (from.status === view.status) return;
    if (view.hidden) { setLeaving(null); return; }
    let alive = true, frame = 0;
    const incoming = animateTask(current.current, [{ opacity: Math.min(.65,currentOpacity.current) }, { opacity: 1 }], TASK_MOTION.status);
    if (reducedMotion() || from.hidden) { setLeaving(null); return () => { incoming?.cancel(); }; }
    setLeaving(from);
    let outgoing: Animation | undefined;
    frame = requestAnimationFrame(() => {
      outgoing = animateTask(previousElement.current, [{ opacity: 1 }, { opacity: 0 }], TASK_MOTION.status);
      void Promise.all([incoming?.finished, outgoing?.finished]).then(() => { if (alive) setLeaving(null); }).catch(() => {});
    });
    return () => { alive = false;if(current.current)currentOpacity.current=Number(getComputedStyle(current.current).opacity);cancelAnimationFrame(frame);incoming?.cancel();outgoing?.cancel(); };
  }, [signature]);
  useLayoutEffect(()=>{previous.current=view;});
  const content = (value: StatusView) => <><StatusIcon status={value.status} /><div><span>{value.label}</span>{value.detail && <small>{value.detail}</small>}</div></>;
  return <div className={`task-status-block${receipt ? ' task-status-receipt-view' : ''}`} hidden={view.hidden}><div className="task-status-stack">{leaving && <div ref={previousElement} className={`task-status task-status-outgoing status-${leaving.status}`} aria-hidden="true" inert>{content(leaving)}</div>}<div ref={current} className={`task-status status-${view.status}`} role="status">{content(view)}</div></div>{operation && <details className="task-status-receipt"><summary>Operation details</summary><pre>{JSON.stringify(raw, null, 2)}</pre></details>}</div>;
}
