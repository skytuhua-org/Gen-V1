import {ArtifactImage} from './ArtifactImage';
import {SentenceReveal} from './SentenceReveal';
import {WindowDocument} from './DocumentWindow';
import { Children, createContext, lazy, Suspense, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode, useEffect } from 'react';
import { useStateStore, type ComponentRegistry, type ComponentRenderProps } from '@json-render/react';
import { ExternalLink, FileText, Check, AlertTriangle, CornerDownLeft, LoaderCircle } from 'lucide-react';
import { Markdown } from './Markdown';
import {splitDiffLines} from './diff-line-kind';
import { ArtifactTitle, ChoiceList, RelationshipGraph, Status, Steps } from './task-interface';
export { ArtifactTitle } from './task-interface';
import type { DocumentPreviewProps, SignaturePadProps } from '../../../packages/ui-catalog/documents';

// Load task families on first use, rather than paying for every possible
// interaction before the conversation and composer can become usable.
function lazyRegistry(load: () => Promise<ComponentRegistry>, names: string[]): ComponentRegistry {
  return Object.fromEntries(names.map(name => {
    const Component = lazy(async () => ({ default: (await load())[name] }));
    return [name, (props: ComponentRenderProps) => <Suspense fallback={<span role="status" className="muted">Loading {name}…</span>}><Component {...props} /></Suspense>];
  }));
}
const SOFTWARE_REGISTRY = lazyRegistry(() => import('./SoftwareDevelopment').then(module => module.SOFTWARE_REGISTRY), ['Diagnostics', 'ChangeSet', 'ApiExplorer', 'Pipeline']);
const IMAGE_COMPARE_REGISTRY = lazyRegistry(() => import('./ImageCompare').then(module => module.IMAGE_COMPARE_REGISTRY), ['ImageCompare']);
const EVERYDAY_REGISTRY = lazyRegistry(() => import('./EverydayData').then(module => module.EVERYDAY_REGISTRY), ['Stats', 'Comparison', 'CredentialEntry']);
const INTERACTION_REGISTRY = lazyRegistry(() => import('./InteractionTools').then(module => module.INTERACTION_REGISTRY), ['ReviewQueue', 'EditableTable', 'ParameterControls']);
const EXPLORATION_REGISTRY = lazyRegistry(() => import('./ExplorationTools').then(module => module.EXPLORATION_REGISTRY), ['ImageAnnotator', 'SchedulePicker', 'LogExplorer']);
const WORK_OBJECT_REGISTRY = lazyRegistry(() => import('./WorkObjects').then(module => module.WORK_OBJECT_REGISTRY), ['WorkflowBoard', 'ArchitectureCanvas', 'TraceWaterfall']);

const DocumentPreview = lazy(() => import('./DocumentPreview').then(module => ({ default: module.DocumentPreview })));
const SignaturePad = lazy(() => import('./SignaturePad').then(module => ({ default: module.SignaturePad })));

export { ArtifactActions } from './task-context';
import { mapActionPayload, statePath, useChoiceValidation, useTaskAction, type ChoiceRegistration } from './task-context';
import { useSecureArtifact } from './secure-artifact-context';
import { ActionIndicator } from '../../../packages/ui-shell/Feedback';
import { Disclosure } from './TaskDisclosure';
import { animateTask } from './task-motion';
import { readMotionPolicy } from './motion-policy';
import { Table } from './TaskTable';
import { MapView } from './MapView';
import { TaskHistory } from './TaskHistory';
import { tabStateData } from '../../../packages/ui-catalog/workflow';
import { StatusIcon, operationStatusKind, type StatusKind } from './task-status';
import { Select as ShellSelect } from '../../../packages/ui-shell/Select';
const string = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const obj = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const display = (value: unknown): string => value == null ? '—' : typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
const fieldPath = (key: unknown) => `/values/${string(key).replace(/~/g, '~0').replace(/\//g, '~1')}`;

function useField(props: Record<string, unknown>, bindings?: Record<string, string>) {
  const store = useStateStore();
  const path = bindings?.value ?? fieldPath(props.stateKey);
  const value = store.get(path) ?? props.value ?? props.defaultValue;
  return [value, (next: unknown) => store.set(path, next)] as const;
}
function useData(props: Record<string, unknown>) {
  const store = useStateStore();
  const name = props.rowsBinding ?? props.dataBinding;
  return typeof name === 'string' ? store.get(`/inputs/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`) : undefined;
}
export const ArtifactElements = createContext<Record<string, { type: string }>>({});
const FormBusy = createContext(false);
function DocumentPair({ children, gap = 20, columns, split = false }: { children: ReactNode; gap?: number; columns?: string; split?: boolean }) {
  return <div className="document-pair-container" style={{ gap }}><div className="surface-split document-pair" data-arrangement={split ? 'split' : 'stack'} style={{ gridTemplateColumns: columns }}>{children}</div></div>;
}
function childTypes(element: ComponentRenderProps['element'], elements: Record<string, { type: string }>, children: ReactNode) {
  const types = (element.children ?? []).filter(key => elements[key]).map(key => elements[key].type);
  return types.length === Children.count(children) ? types : [];
}
function Layout({ element, children }: ComponentRenderProps) {
  const { props } = element, elements = useContext(ArtifactElements);
  const gaps: Record<string, number> = { none: 0, xs: 4, sm: 8, md: 16, lg: 24 };
  const gap = gaps[string(props.gap)] ?? 14;
  let content = children;
  if (!props.columns && string(props.direction, 'column') === 'column') {
    const types = childTypes(element, elements, children), nodes = Children.toArray(children), grouped: ReactNode[] = [];
    for (let index = 0; index < nodes.length; index++) {
      const pair = [types[index], types[index + 1]];
      // Only adjacent PDF/signature siblings form a pair; other authored content
      // keeps its place in the Stack, and explicit grids keep their columns.
      if (pair.includes('DocumentPreview') && pair.includes('SignaturePad')) {
        grouped.push(<DocumentPair key={element.children?.[index]} gap={gap}>{nodes[index]}{nodes[index + 1]}</DocumentPair>); index++;
      } else grouped.push(nodes[index]);
    }
    if (grouped.length < nodes.length) content = grouped;
  }
  const layout = <div className={`surface-layout layout-${string(props.direction, 'column')}`} style={{ gap, gridTemplateColumns: props.columns ? `repeat(${Math.min(6, Math.max(1, Number(props.columns) || 1))}, minmax(0, 1fr))` : undefined, alignItems: string(props.align) === 'start' ? 'flex-start' : string(props.align) === 'end' ? 'flex-end' : string(props.align) === 'center' ? 'center' : undefined }}>{content}</div>;
  return props.scroll === 'bounded' ? <TaskHistory label={string(props.label, 'Question history')}>{layout}</TaskHistory> : layout;
}
function Split({ element, children }: ComponentRenderProps) {
  const elements = useContext(ArtifactElements), types = childTypes(element, elements, children);
  const ratio = Math.max(.1, Math.min(.9, Number(element.props.ratio) || .5)), columns = `${ratio}fr ${1 - ratio}fr`;
  return types.length === 2 && types.filter(type => type === 'DocumentPreview').length === 1
    ? <DocumentPair columns={columns} split>{children}</DocumentPair>
    : <div className="surface-split" style={{ gridTemplateColumns: columns }}>{children}</div>;
}
function SignatureLoading({ label = 'Your signature' }: SignaturePadProps) {
  // Reuse the control's shell geometry while its independently lazy logic loads.
  return <section className="signature-pad" aria-busy="true"><div className="signature-heading"><span>{label}</span><span className="sr-only" role="status">Loading signature control…</span></div><div className="signature-loading-geometry" aria-hidden="true" inert>
    <div className="signature-modes">{['Generate', 'Draw', 'Upload'].map(mode => <button key={mode} disabled>{mode}</button>)}</div>
    <div className="signature-well"/><div className="signature-controls"/><details className="signature-help"><summary>Signature help</summary></details>
  </div></section>;
}
function Text({ element: { props } }: ComponentRenderProps) { return <SentenceReveal text={string(props.text,string(props.content))} animate as="p" className={`surface-text tone-${string(props.tone)} size-${string(props.size)}`}>{string(props.text,string(props.content))}</SentenceReveal>; }
function Heading({ element: { props } }: ComponentRenderProps) { return <h3>{string(props.text, string(props.title))}</h3>; }
function Panel({ element: { props }, children }: ComponentRenderProps) { const artifactTitle = useContext(ArtifactTitle); return <section className={`surface-section${props.align === 'center' ? ' surface-section-centered' : ''}`}>{props.title && props.title !== artifactTitle ? <h3>{string(props.title)}</h3> : null}{props.description ? <p className="muted">{string(props.description)}</p> : null}{children}</section>; }
function Input({ element: { props }, bindings }: ComponentRenderProps) {
  const [value, setValue] = useField(props, bindings), formBusy = useContext(FormBusy);
  const inputType = props.inputType ?? props.type;
  const multiline = props.multiline === true || inputType === 'textarea';
  const control = multiline ? <textarea required={props.required === true} value={value == null ? '' : String(value)} placeholder={string(props.placeholder)} disabled={props.disabled === true || formBusy} onChange={event => setValue(event.target.value)} /> : <input required={props.required === true} type={['number', 'email', 'date', 'password', 'url'].includes(string(inputType)) ? string(inputType) : 'text'} value={value == null ? '' : String(value)} placeholder={string(props.placeholder)} disabled={props.disabled === true || formBusy} onChange={event => setValue(inputType === 'number' && event.target.value !== '' ? Number(event.target.value) : event.target.value)} />;
  return <label className="field">{string(props.label)}{control}{props.help ? <small>{string(props.help)}</small> : null}</label>;
}
function Checkbox({ element: { props }, bindings }: ComponentRenderProps) { const [value, setValue] = useField(props, bindings), formBusy = useContext(FormBusy), id = useId(); return <div className="check-field"><input id={id} type="checkbox" checked={value === true} required={props.required === true} disabled={props.disabled === true || formBusy} onChange={event => setValue(event.target.checked)} /><label htmlFor={id}>{string(props.label)}</label></div>; }
function Select({ element: { props }, bindings }: ComponentRenderProps) {
  const [value, setValue] = useField(props, bindings), formBusy = useContext(FormBusy);
  const options = [{value: '', label: string(props.placeholder, 'Choose an option')}, ...list(props.options).map(option => { const item = obj(option); return {value: typeof option === 'string' ? option : display(item.value), label: typeof option === 'string' ? option : string(item.label, display(item.value))}; })];
  const selected = value == null ? '' : String(value);
  return <label className="field">{string(props.label)}<ShellSelect aria-label={string(props.label, 'Choose an option')} value={selected} onValueChange={setValue} options={options} disabled={props.disabled === true || formBusy} required={props.required === true}/></label>;
}
type ChoiceCapture = ReturnType<ChoiceRegistration['capture']>;
type SubmissionFocus = { stop: () => void; restore: () => void };

function watchSubmissionFocus(target: HTMLElement | null): SubmissionFocus | null {
  if (!target || target.ownerDocument.activeElement !== target) return null;
  const document = target.ownerDocument;
  const window = document.defaultView;
  let ownsFocus = true;
  const relinquish = () => { ownsFocus = false; };
  const onFocus = (event: FocusEvent) => {
    if (event.target !== target && event.target !== document.body) relinquish();
  };
  const onVisibility = () => { if (document.hidden) relinquish(); };
  document.addEventListener('focusin', onFocus, true);
  document.addEventListener('pointerdown', relinquish, true);
  document.addEventListener('keydown', relinquish, true);
  document.addEventListener('visibilitychange', onVisibility);
  window?.addEventListener('blur', relinquish);
  window?.addEventListener('pagehide', relinquish);
  const stop = () => {
    document.removeEventListener('focusin', onFocus, true);
    document.removeEventListener('pointerdown', relinquish, true);
    document.removeEventListener('keydown', relinquish, true);
    document.removeEventListener('visibilitychange', onVisibility);
    window?.removeEventListener('blur', relinquish);
    window?.removeEventListener('pagehide', relinquish);
  };
  return { stop, restore: () => {
    stop();
    if (ownsFocus && target.isConnected && !(target as HTMLButtonElement).disabled && document.activeElement === document.body) {
      target.focus({ preventScroll: true });
    }
  } };
}

function useArtifactSubmission(actionId: string) {
  const scope = useSecureArtifact();
  const owner = scope && scope.active !== false && scope.threadId && scope.artifactId && actionId
    ? JSON.stringify([scope.threadId, scope.artifactId, scope.revision, actionId]) : null;
  const action = useTaskAction(owner);
  const choices = useChoiceValidation();
  const attempt = useRef<object | null>(null);
  const focus = useRef<SubmissionFocus | null>(null);
  const acknowledgmentCleanup = useRef<(() => void) | undefined>(undefined);
  const [acknowledgment, setAcknowledgment] = useState<ChoiceCapture[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [focusReady, setFocusReady] = useState<SubmissionFocus | null>(null);
  const clearAcknowledgment = () => {
    acknowledgmentCleanup.current?.();
    acknowledgmentCleanup.current = undefined;
    setAcknowledgment(null);
  };
  useLayoutEffect(() => {
    setAcknowledgment(null);
    setFailed(false);
    setFocusReady(null);
    return () => {
      attempt.current = null;
      focus.current?.stop();
      focus.current = null;
      acknowledgmentCleanup.current?.();
      acknowledgmentCleanup.current = undefined;
    };
  }, [owner]);
  useLayoutEffect(() => {
    if (action.busy || !focusReady || focus.current !== focusReady) return;
    focus.current = null;
    focusReady.restore();
    setFocusReady(null);
  }, [action.busy, focusReady]);

  const submit = (payload: unknown, captures: ChoiceCapture[], target: HTMLElement | null, clearAccepted?: () => void) => {
    if (owner === null || attempt.current) return;
    clearAcknowledgment();
    setFailed(false);
    focus.current?.stop();
    const initiatingFocus = watchSubmissionFocus(target);
    focus.current = initiatingFocus;
    const token = {};
    attempt.current = token;
    void action.run(actionId, payload).then(accepted => {
      if (attempt.current !== token) return;
      attempt.current = null;
      setFocusReady(initiatingFocus);
      if (!accepted) {
        setFailed(true);
        return;
      }
      clearAccepted?.();
      setAcknowledgment(captures);
      const timeout = setTimeout(clearAcknowledgment, 4_000);
      const stop = choices?.subscribeUserEdit((instanceId, version) => {
        if (captures.some(capture => capture.instanceId === instanceId && version !== capture.userEditVersion)) clearAcknowledgment();
      });
      acknowledgmentCleanup.current = () => { clearTimeout(timeout); stop?.(); };
    });
  };
  const indicator = action.busy ? 'busy' : acknowledgment ? 'acknowledged' : 'idle';
  const error = action.error || (failed ? 'The request failed. Try again.' : '');
  return { busy: action.busy, error, active: owner !== null, acknowledgment, choices, submit, indicator } as const;
}

function SubmissionFeedback({ submission, retry, errorRef, focusSuccessor }: { submission: ReturnType<typeof useArtifactSubmission>; retry: () => void; errorRef?: React.RefObject<HTMLSpanElement | null>; focusSuccessor?: React.RefObject<HTMLElement | null> }) {
  // Focus continuity across the retry cycle (#4565): activating Retry starts
  // a re-dispatch whose busy state disables the focused control — browsers
  // blur disabled controls to document.body immediately, before the region
  // even unmounts on acceptance. When the error clears, restore focus to the
  // surviving control, but only when the user activated the retry and focus
  // has not deliberately moved somewhere meaningful in the meantime.
  const retryActivated = useRef(false);
  // The error state clears at dispatch time, while the busy state still
  // disables the successor — restoration must wait for acceptance, when the
  // acknowledgment appears and the controls re-enable.
  useEffect(() => {
    if (!submission.acknowledgment || !retryActivated.current) return;
    retryActivated.current = false;
    const active = document.activeElement;
    if ((!active || active === document.body || !document.contains(active)) && focusSuccessor?.current && !(focusSuccessor.current as HTMLButtonElement).disabled) {
      focusSuccessor.current.focus();
    }
  }, [submission.acknowledgment, focusSuccessor]);
  if (submission.error) return <span className="widget-action-feedback">
    <span ref={errorRef} className="widget-action-error error-text" role="alert" tabIndex={-1}>{submission.error}</span>
    <button type="button" className="widget-action-retry secondary" onClick={() => { retryActivated.current = true; retry(); }}>Retry</button>
  </span>;
  if (submission.busy) return <span className="widget-action-feedback" role="status">Submitting request</span>;
  if (!submission.acknowledgment) return null;
  return <span className="widget-action-feedback" role="status">
    <span>Request submitted</span>
    {submission.acknowledgment.filter(capture => capture.valueLabel).map(capture =>
      <span key={capture.instanceId}>Submitted choice: {capture.valueLabel}</span>)}
  </span>;
}

function Button({ element: { props } }: ComponentRenderProps) {
  const submission = useArtifactSubmission(string(props.actionId));
  const store = useStateStore();
  const mappedKeys = Object.values(obj(props.payloadFromState)).filter((key): key is string => typeof key === 'string');
  const disabled = !submission.active || props.disabled === true || submission.busy || !props.actionId;
  const submit = (target: HTMLButtonElement | null) => {
    if (disabled) return;
    const validation = submission.choices?.validate({ mappedKeys });
    if (validation && !validation.valid) return;
    submission.submit(mapActionPayload(props, store.getSnapshot().values), validation?.captures ?? [], target);
  };
  const tone = props.tone === 'primary' || props.variant === 'primary' ? 'primary' : props.tone === 'danger' ? 'secondary tone-danger' : 'secondary';
  const trigger = useRef<HTMLButtonElement>(null);
  return <span className="surface-action"><button type="button" ref={trigger} className={`widget-action-trigger ${tone}`} disabled={disabled} aria-busy={submission.busy || undefined} title={!props.actionId ? 'This control has no registered action.' : undefined} onClick={event => submit(event.currentTarget)}>{string(props.label, 'Continue')}<ActionIndicator state={submission.indicator} /></button><SubmissionFeedback submission={submission} retry={() => submit(null)} focusSuccessor={trigger} /></span>;
}
function Chart({ element: { props } }: ComponentRenderProps) {
  const data = list(useData(props) ?? props.data);
  const xKey = string(props.xKey, 'label'), yKey = string(props.yKey, 'value');
  const values = data.map(row => {
    try {
      const value = Number(obj(row)[yKey]);
      return Number.isFinite(value) ? value : 0;
    } catch { return 0; }
  });
  const max = values.reduce((maximum, value) => Math.max(maximum, Math.abs(value)), 1);
  const line = props.kind === 'line' || props.kind === 'scatter';
  // Normalize an overflowing signed range before subtraction. Ordinary ranges
  // keep their precision, including very small or closely spaced endpoints.
  const fraction = (value: number, minimum: number, maximum: number) => {
    if (minimum === maximum) return .5;
    const range = maximum - minimum;
    if (Number.isFinite(range)) return (value - minimum) / range;
    const scale = Math.max(Math.abs(minimum), Math.abs(maximum));
    return (value / scale - minimum / scale) / (maximum / scale - minimum / scale);
  };
  const yMin = values.reduce((minimum, value) => Math.min(minimum, value), 0);
  const yMax = values.reduce((maximum, value) => Math.max(maximum, value), 0);
  const numericXs = data.map(row => obj(row)[xKey]).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  const numericX = props.kind === 'scatter' && numericXs.length === data.length;
  const xMin = numericXs.reduce((minimum, value) => Math.min(minimum, value), Infinity);
  const xMax = numericXs.reduce((maximum, value) => Math.max(maximum, value), -Infinity);
  const points = values.map((value, i) => ({
    x: 30 + (numericX ? fraction(numericXs[i]!, xMin, xMax) : i / Math.max(1, values.length - 1)) * 540,
    y: yMin === yMax ? 210 : 210 - fraction(value, yMin, yMax) * 180,
  }));
  return <figure className="chart"><figcaption>{string(props.title)}</figcaption>{!data.length ? <p className="muted">No chart data available.</p> : <><svg role="img" aria-label={string(props.title, 'Data chart')} viewBox={`0 0 600 ${line ? 250 : Math.max(80, data.length * 36)}`}><title>{string(props.title, 'Data chart')}</title>{line ? <><line x1="25" y1="215" x2="580" y2="215" stroke="var(--border)" />{props.kind === 'line' && <polyline fill="none" stroke="var(--accent)" strokeWidth="2" points={points.map(point => `${point.x},${point.y}`).join(' ')} />}{values.map((value, i) => <g key={i}><circle cx={points[i]!.x} cy={points[i]!.y} r="4" fill="var(--accent)"><title>{display(obj(data[i])[xKey])}: {value}</title></circle><text x={points[i]!.x} y="237" textAnchor="middle" fill="currentColor" fontSize="10">{display(obj(data[i])[xKey]).slice(0, 12)}</text></g>)}</> : data.map((row, i) => <g key={i} transform={`translate(0,${i * 36})`}><text x="0" y="23" fill="currentColor" fontSize="12">{display(obj(row)[xKey]).slice(0, 18)}</text><rect x="135" y="7" width={Math.abs(values[i]!) / max * 390} height="21" rx="3" fill="var(--accent)" /><text x="535" y="23" fill="currentColor" fontSize="12">{values[i]}</text></g>)}</svg><details><summary>View chart data</summary><pre>{JSON.stringify(data, null, 2)}</pre></details></>}</figure>;
}
function TreeNode({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (depth > 12) return <span className="muted">Nested content exceeds display depth.</span>;
  const item = obj(value);
  return <li><details open={depth === 0}><summary>{string(item.label, string(item.name, string(item.title, 'Item')))}</summary>{item.content ? <p>{display(item.content)}</p> : null}{list(item.children).length > 0 && <ul>{list(item.children).map((child, i) => <TreeNode key={i} value={child} depth={depth + 1} />)}</ul>}</details></li>;
}
function Tree({ element: { props } }: ComponentRenderProps) { const data = useData(props) ?? props.items; return <ul className="tree">{list(data).map((node, i) => <TreeNode key={i} value={node} />)}</ul>; }
function Code({ element: { props } }: ComponentRenderProps) { const data = useData(props); return <figure className="code-block">{props.title ? <figcaption>{string(props.title)}</figcaption> : null}<pre><code>{typeof data === 'string' ? data : string(props.code, string(props.content, data ? display(data) : ''))}</code></pre></figure>; }
const artifactDiffClass = {context:'',add:'added',remove:'removed',header:'diff-header',hunk:'diff-hunk'};
function Diff({ element: { props } }: ComponentRenderProps) {
  const data = useData(props);
  const pair = data && typeof data === 'object' ? obj(data) : props;
  const code = typeof data === 'string' ? data : typeof pair.before === 'string' || typeof pair.after === 'string'
    ? [...string(pair.before).split('\n').map(line => `- ${line}`), ...string(pair.after).split('\n').map(line => `+ ${line}`)].join('\n')
    : string(pair.diff, string(pair.content, string(props.diff, string(props.content))));
  return <pre className="diff">{splitDiffLines(code).map((line, index) => <span key={index} className={artifactDiffClass[line.kind]}>{line.text || ' '}</span>)}</pre>;
}
function Document({ element: { props }, children }: ComponentRenderProps) { const data = useData(props); const text=typeof props.text==='string'?props.text:typeof data==='string'?data:undefined;const path = typeof props.resourcePath === 'string' ? '?' + new URLSearchParams({ path: props.resourcePath }) : '';if(props.presentation==='window')return <WindowDocument props={props} text={text}/>; return <section className={`document${props.download ? ' document-download' : ''}`}><div className="document-heading"><FileText size={16} />{string(props.title, 'Document')}</div>{props.text || props.content || typeof data === 'string' ? <Markdown text={string(props.text, string(props.content, string(data)))} /> : null}{children}{typeof props.resourceId === 'string' && <a href={`/api/resources/${encodeURIComponent(props.resourceId)}/content${path}`} download={props.download === true || undefined} target={props.download ? undefined : '_blank'} rel="noreferrer">{string(props.linkLabel, props.download ? 'Download PDF' : 'Open granted document')}<ExternalLink size={12} /></a>}</section>; }
function Progress({ element: { props } }: ComponentRenderProps) { const source = useData(props); const value = Number(source ?? props.value); const max = Number(props.max) || 100; return <div className="surface-progress"><div>{string(props.label)}{Number.isFinite(value) && <span>{value} / {max}</span>}</div><progress aria-label={string(props.label, 'Progress')} value={Number.isFinite(value) ? value : undefined} max={max} /></div>; }
const timelineStatusKind:Record<string,StatusKind>={...operationStatusKind,pending:'pending',working:'running',completed:'success',success:'success',error:'error',stopped:'neutral','needs-input':'pending',awaiting_input:'pending'};
function Timeline({ element: { props } }: ComponentRenderProps) { const items = list(useData(props) ?? props.items); return <ol className="timeline">{items.map((entry, i) => { const item = obj(entry),status=string(item.status),tone=Object.hasOwn(timelineStatusKind,status)?timelineStatusKind[status]:'neutral'; return <li key={i}><span className={`timeline-dot status-${tone}`} /><div><strong>{string(item.title, string(item.label))}</strong>{item.description ? <p>{string(item.description)}</p> : null}</div><small>{string(item.time, string(item.status))}</small></li>; })}</ol>; }
function Evidence({ element: { props } }: ComponentRenderProps) { const data = useData(props); const href = string(props.href); return <div className="evidence"><Check size={14} /><div>{string(props.label, string(props.title, 'Evidence'))}{props.source ? <small>{string(props.source)}</small> : null}{data !== undefined && <pre>{display(data)}</pre>}</div>{/^https?:\/\//.test(href) && <a aria-label="Open evidence source" href={href} target="_blank" rel="noreferrer"><ExternalLink size={14} /></a>}</div>; }
function Notice({ element: { props }, children }: ComponentRenderProps) { return <div className={`notice tone-${string(props.tone)}`}><AlertTriangle size={15} /><div>{props.title ? <strong>{string(props.title)}</strong> : null}{props.text ? <p>{string(props.text)}</p> : null}{children}</div></div>; }
function Tabs({ element: { props }, children, bindings }: ComponentRenderProps) {
  const [value, setValue] = useField(props, bindings), store = useStateStore(), artifactTitle = useContext(ArtifactTitle);
  const labels = list(props.labels), active = labels.includes(value) ? value : labels[0];
  const [visited, setVisited] = useState<ReadonlySet<unknown>>(() => new Set([active]));
  if (!visited.has(active)) setVisited(new Set(visited).add(active));
  const parsed = tabStateData.safeParse(typeof props.statusBinding === 'string' ? store.get(`/inputs/${props.statusBinding}`) : undefined);
  const source = parsed.success ? parsed.data : undefined;
  const selected = source?.items.find(item => item.label === active);
  const duplicateLabels = new Set(labels).size !== labels.length;
  const panelChildren = Children.toArray(children);
  const tabsId = useId(), tablist = useRef<HTMLDivElement>(null), indicator = useRef<HTMLSpanElement>(null);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const node = tablist.current;
    if (!node) return;
    const measureOverflow = () => setOverflows(node.scrollWidth > node.clientWidth + 1);
    measureOverflow();
    const observer = new ResizeObserver(measureOverflow);
    observer.observe(node);
    const wheel = (event: WheelEvent) => {
      if (node.scrollWidth <= node.clientWidth) return;
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientWidth : 1;
      const delta = (Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX) * scale;
      if (!delta) return;
      const max = node.scrollWidth - node.clientWidth, next = Math.max(0, Math.min(max, node.scrollLeft + delta));
      if (next !== node.scrollLeft) { node.scrollLeft = next; event.preventDefault(); }
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => { observer.disconnect(); node.removeEventListener('wheel', wheel); };
  }, [labels.length]);
  const effectCause = useRef<'pointer' | 'keyboard' | 'restore'>('restore'), pending = useRef<unknown>(undefined), travel = useRef<Animation | undefined>(undefined);
  const scrollPositions = useRef(new Map<number, { element: HTMLElement; left: number; top: number }[]>());
  const scrollRestoreFrame = useRef<number | undefined>(undefined);
  const geometry = useRef({ labels, active });
  geometry.current = { labels, active };
  const panelAt = (index: number) => tablist.current?.parentElement?.querySelectorAll<HTMLElement>(':scope > .task-tab-panel')[index];
  const captureScroll = (index: number) => {
    const panel = panelAt(index);
    if (!panel) return;
    if (scrollPositions.current.has(index)) return;
    const entries = [panel, ...panel.querySelectorAll<HTMLElement>('*')].filter(element => element.scrollTop !== 0 || element.scrollLeft !== 0).map(element => ({ element, left: element.scrollLeft, top: element.scrollTop }));
    scrollPositions.current.set(index, entries);
  };
  const select = (label: unknown, cause: 'pointer' | 'keyboard') => {
    if (label === active) { pending.current = undefined; if (value !== label) setValue(label); return; }
    captureScroll(labels.indexOf(active));
    effectCause.current = cause;
    pending.current = label;
    setValue(label);
  };
  const buttonAt = (index: number) => tablist.current?.querySelectorAll<HTMLElement>('[role="tab"]')[index];
  const measure = () => {
    const listElement = tablist.current, mark = indicator.current;
    if (!listElement || !mark) return;
    const button = buttonAt(geometry.current.labels.indexOf(geometry.current.active));
    if (!button) { mark.hidden = true; return; }
    const listBox = listElement.getBoundingClientRect(), box = button.getBoundingClientRect();
    if (box.width <= .5 || box.height <= .5) { mark.hidden = true; return; }
    return { mark, list: listElement, left: box.left - listBox.left + listElement.scrollLeft, top: box.bottom - listBox.top + listElement.scrollTop - 2, width: box.width, color: getComputedStyle(button).color };
  };
  const paint = (target: NonNullable<ReturnType<typeof measure>>) => {
    target.mark.hidden = false;
    target.mark.style.left = `${target.left}px`; target.mark.style.top = `${target.top}px`; target.mark.style.width = `${target.width}px`; target.mark.style.color = target.color;
  };
  const settle = () => { const target = measure(); travel.current?.cancel(); if (target) paint(target); };
  const restoreScroll = (index: number) => {
    const entries = scrollPositions.current.get(index);
    if (!entries) return;
    if (scrollRestoreFrame.current !== undefined) cancelAnimationFrame(scrollRestoreFrame.current);
    let attempts = 40;
    const apply = () => {
      let settled = true;
      for (const entry of entries) if (entry.element.isConnected) {
        entry.element.scrollLeft = entry.left;
        entry.element.scrollTop = entry.top;
        if (Math.abs(entry.element.scrollLeft - entry.left) > 1 || Math.abs(entry.element.scrollTop - entry.top) > 1) settled = false;
      }
      return settled;
    };
    const step = () => {
      if (apply() || --attempts <= 0) { scrollPositions.current.delete(index); scrollRestoreFrame.current = undefined; return; }
      scrollRestoreFrame.current = requestAnimationFrame(step);
    };
    if (apply()) scrollPositions.current.delete(index); else scrollRestoreFrame.current = requestAnimationFrame(step);
  };
  useLayoutEffect(() => {
    const committed = pending.current;
    pending.current = undefined;
    const cause = effectCause.current;
    effectCause.current = 'restore';
    const target = measure();
    if (!target) { travel.current?.cancel(); travel.current = undefined; return; }
    restoreScroll(labels.indexOf(active));
    const intentional = committed !== undefined && committed === active;
    if (!intentional) {
      if (committed !== undefined || !travel.current || travel.current.playState === 'finished' || travel.current.playState === 'idle') {
        travel.current?.cancel();
        travel.current = undefined;
        paint(target);
      }
      return;
    }
    const { mark, list: listElement } = target;
    const listBox = listElement.getBoundingClientRect(), painted = mark.getBoundingClientRect();
    const from = { left: painted.left - listBox.left + listElement.scrollLeft, top: painted.bottom - listBox.top + listElement.scrollTop - 2, width: painted.width, height: painted.height };
    travel.current?.cancel();
    travel.current = undefined;
    paint(target);
    const wrapped = Math.abs(from.top - target.top) > .5;
    if (cause === 'pointer' && !wrapped && from.width > .5 && from.height > .5 && target.width > .5) {
      const dx = from.left - target.left, sx = from.width / target.width;
      if (Math.abs(dx) > .5 || Math.abs(sx - 1) > .01) travel.current = animateTask(mark, [{ transform: `translate(${dx}px, ${from.top - target.top}px) scaleX(${sx})` }, { transform: 'translate(0px, 0px) scaleX(1)' }], 140, { duration: '--ui-motion-tab', easing: '--ui-ease-move' });
    }
  });
  useLayoutEffect(() => {
    const listElement = tablist.current;
    if (!listElement) return;
    let initial = true;
    const observer = new ResizeObserver(() => { if (initial) { initial = false; return; } settle(); });
    observer.observe(listElement);
    for (const button of listElement.querySelectorAll('[role="tab"]')) observer.observe(button);
    listElement.addEventListener('scroll', settle, { passive: true });
    return () => { observer.disconnect(); listElement.removeEventListener('scroll', settle); };
  }, [active, labels.length, duplicateLabels]);
  useLayoutEffect(() => () => { travel.current?.cancel(); if (scrollRestoreFrame.current !== undefined) cancelAnimationFrame(scrollRestoreFrame.current); }, []);
  if (duplicateLabels) return <p role="alert">This saved tab view is invalid because its labels are not unique.</p>;
  return <div className={source ? 'task-tabs-operation' : undefined}>
    {source && (source.title || source.detail || source.status) && <header className="task-tabs-operation-header"><div>{source.title && source.title !== artifactTitle && <strong>{source.title}</strong>}{source.detail && <span>{source.detail}</span>}</div>{source.status && <StatusIcon status={source.status} />}</header>}
    <div ref={tablist} className="surface-tabs" role="tablist" aria-label={string(props.label, 'Views')} data-overflows={overflows || undefined}>{labels.map((label, i) => {
      const status = source?.items.find(item => item.label === label)?.status;
      return <button type="button" key={i} id={`${tabsId}-tab-${i}`} role="tab" tabIndex={active === label ? 0 : -1} aria-selected={active === label} aria-controls={`${tabsId}-panel-${i}`} onKeyDown={event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventDefault(); const index = event.key === 'Home' ? 0 : event.key === 'End' ? labels.length - 1 : (i + (event.key === 'ArrowRight' ? 1 : -1) + labels.length) % labels.length; select(labels[index], 'keyboard'); const next = buttonAt(index); next?.focus(); next?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: readMotionPolicy() === 'full' ? 'smooth' : 'auto' }); } }} onClick={event => select(label, event.detail > 0 ? 'pointer' : 'keyboard')}>{source && <span className={`task-tab-status-slot status-${status??'neutral'}`} style={{display:'inline-flex',alignItems:'center',justifyContent:'center',width:14,height:14,flex:'0 0 14px'}} aria-hidden="true">{status && status !== 'neutral' && <StatusIcon status={status} />}</span>}<span className="task-tab-label">{display(label)}</span></button>;
    })}<span ref={indicator} className="task-tab-indicator" aria-hidden="true" hidden /></div>
    {labels.map((label, i) => {
      const child = panelChildren[i];
      return <div role="tabpanel" className="task-tab-panel" id={`${tabsId}-panel-${i}`} aria-labelledby={`${tabsId}-tab-${i}`} key={i} hidden={active !== label}>{child !== undefined && (active === label || visited.has(label)) ? child : null}</div>;
    })}
    {source?.footer && <footer className="task-tabs-operation-footer"><span>{source.footer.label}</span>{' '}<div>{(selected?.code ?? source.footer.code) && <code>{selected?.code ?? source.footer.code}</code>}{(selected?.detail ?? source.footer.detail) && <small>{' '}{selected?.detail ?? source.footer.detail}</small>}</div></footer>}
    {typeof props.statusBinding === 'string' && !parsed.success && <small className="muted">Operation details unavailable.</small>}
  </div>;
}
function Badge({ element: { props } }: ComponentRenderProps) { return <span className={`badge tone-${string(props.tone)}`}>{string(props.text, string(props.label))}</span>; }
function Form({ element: { props }, children }: ComponentRenderProps) {
  const submission = useArtifactSubmission(string(props.actionId));
  const store = useStateStore(), artifactTitle = useContext(ArtifactTitle), composing = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const errorRef = useRef<HTMLSpanElement>(null);
  const hintId = useId();
  const [unmet, setUnmet] = useState('');
  const mappedKeys = Object.values(obj(props.payloadFromState)).filter((key): key is string => typeof key === 'string');
  const label = string(props.submitLabel, 'Submit');
  const disabled = !submission.active || submission.busy || !props.actionId || props.disabled === true || Boolean(unmet);
  const syncChoices = () => { if (form.current) submission.choices?.syncNativeParticipation(form.current); };
  useLayoutEffect(() => {
    const node = form.current;
    if (!node) return;
    const invalid = [...node.querySelectorAll<HTMLElement>(':invalid')].find(control => !control.closest('.task-choices'));
    if (!invalid) { if (unmet) setUnmet(''); return; }
    const explicit = invalid.id ? node.querySelector(`label[for="${CSS.escape(invalid.id)}"]`) : null;
    const labelText = invalid.closest('label')?.textContent?.trim() || explicit?.textContent?.trim() || invalid.getAttribute('aria-label') || 'the required field';
    const phrasing = invalid.getAttribute('type') === 'checkbox' ? `Check "${labelText}" to continue.` : `Complete "${labelText}" to continue.`;
    if (phrasing !== unmet) setUnmet(phrasing);
  });
  useLayoutEffect(() => { if (submission.error) errorRef.current?.focus(); }, [submission.error]);
  useLayoutEffect(() => {
    const node = form.current;
    if (!node || !submission.busy) return;
    const controls = [...node.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>('input,textarea,select,button')].filter(control => control.type !== 'submit' && !control.disabled);
    for (const control of controls) control.disabled = true;
    return () => { for (const control of controls) control.disabled = false; };
  }, [submission.busy]);
  const retry = () => {
    if (disabled || !form.current || !button.current) return;
    syncChoices();
    form.current.requestSubmit(button.current);
  };
  return <form ref={form} className="surface-form" aria-busy={submission.busy} onCompositionStartCapture={() => { composing.current = true; }} onCompositionEndCapture={() => { composing.current = false; }} onClickCapture={syncChoices} onKeyDownCapture={event => { if (event.key === 'Enter') syncChoices(); }} onInvalidCapture={event => { if (form.current && event.target instanceof HTMLElement && event.target.closest('.task-choices')) submission.choices?.validate({ form: form.current, mappedKeys }); }} onKeyDown={event => { if (event.key !== 'Enter') return; if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) { event.preventDefault(); return; } const target = event.target; if (!(target instanceof HTMLTextAreaElement) && !(target instanceof HTMLButtonElement)) { event.preventDefault(); event.currentTarget.requestSubmit(); } }} onSubmit={event => {
    event.preventDefault(); if (!props.actionId || composing.current || submission.busy || disabled) return;
    const validation = submission.choices?.validate({ form: event.currentTarget, mappedKeys });
    if (validation && !validation.valid) return;
    const submitted = { ...obj(store.getSnapshot().values) };
    const submitter = event.nativeEvent instanceof SubmitEvent && event.nativeEvent.submitter instanceof HTMLElement ? event.nativeEvent.submitter : null;
    const focused = event.currentTarget.ownerDocument.activeElement;
    const initiating = focused instanceof HTMLElement && event.currentTarget.contains(focused) ? focused : submitter;
    submission.submit(mapActionPayload(props, submitted), validation?.captures ?? [], initiating, () => {
      for (const key of list(props.clearOnSuccess)) if (typeof key === 'string' && store.get(statePath(key)) === submitted[key]) store.set(statePath(key), '');
    });
  }}>{props.title && props.title !== artifactTitle ? <h3>{string(props.title)}</h3> : null}<FormBusy.Provider value={submission.busy}>{children}</FormBusy.Provider><button ref={button} type="submit" className="widget-action-trigger primary" title={label} disabled={disabled} aria-disabled={disabled} aria-busy={submission.busy || undefined} aria-describedby={unmet ? hintId : undefined}>{submission.busy && <LoaderCircle className="form-submit-spinner ui-spinner" size={14} aria-hidden="true" />}<span className="form-submit-label">{submission.busy ? 'Saving…' : label}</span><ActionIndicator state={submission.busy ? 'idle' : submission.indicator} idleIcon={<CornerDownLeft className="form-submit-icon" size={15} aria-hidden="true" />} /></button>{unmet && !submission.busy && <span id={hintId} className="form-submit-hint">{unmet}</span>}<SubmissionFeedback submission={submission} retry={retry} errorRef={errorRef} focusSuccessor={button} /></form>;
}
function BoundMarkdown({ element: { props } }: ComponentRenderProps) { const data = useData(props); return <Markdown text={string(props.text, string(data))} animate />; }
function Metric({ element: { props } }: ComponentRenderProps) { const data = useData(props), value = data ?? props.value; return <div className="surface-metric"><span className="muted">{string(props.label)}</span><strong>{typeof value === 'number' ? value.toLocaleString(undefined, { maximumSignificantDigits: 21 }) : display(value)}{props.unit ? ` ${string(props.unit)}` : ''}</strong></div>; }
function EvidenceList({ element: { props } }: ComponentRenderProps) { const rows = list(useData(props)); return <section>{props.title ? <h3>{string(props.title)}</h3> : null}<ul className="evidence-list">{rows.map((row, i) => { const item = obj(row); return <li key={i}><Check size={13} /><div>{typeof row === 'string' ? row : string(item.label, string(item.title, string(item.text, display(row))))}{item.source ? <small>{display(item.source)}</small> : null}</div></li>; })}</ul></section>; }
function Image({ element: { props } }: ComponentRenderProps) { if (typeof props.resourceId === 'string') return <ArtifactImage key={props.resourceId} resourceId={props.resourceId} alt={string(props.alt)} />; const src = /^https?:\/\//.test(string(props.src)) ? string(props.src) : undefined; return src ? <img className="surface-image" src={src} alt={string(props.alt)} loading="lazy" referrerPolicy="no-referrer" /> : <p className="muted">No granted image is available.</p>; }
function Link({ element: { props } }: ComponentRenderProps) { return /^https?:\/\//.test(string(props.href)) ? <a href={string(props.href)} target="_blank" rel="noreferrer">{string(props.label, string(props.href))}<ExternalLink size={12} /></a> : <span>{string(props.label)}</span>; }

export const registry: ComponentRegistry = {
  ...SOFTWARE_REGISTRY,
  ...IMAGE_COMPARE_REGISTRY,
  ...EVERYDAY_REGISTRY,
  ...INTERACTION_REGISTRY,
  ...EXPLORATION_REGISTRY,
  ...WORK_OBJECT_REGISTRY,
  ChoiceList, Steps, RelationshipGraph, Status, MapView,
  DocumentPreview: ({ element: { props } }) => <Suspense fallback={<div className="document-preview muted" data-preview-state="loading" role="status">Loading document preview…</div>}><DocumentPreview {...props as DocumentPreviewProps} /></Suspense>,
  SignaturePad: ({ element: { props } }) => <Suspense fallback={<SignatureLoading {...props as SignaturePadProps}/>}><SignaturePad {...props as SignaturePadProps} /></Suspense>,
  Stack: Layout, Row: props => <Layout {...props} element={{ ...props.element, props: { ...props.element.props, direction: 'row' } }} />, Grid: Layout, Split, Columns: Layout, Section: Panel, Card: Panel, Panel,
  Text, Heading, Markdown: BoundMarkdown, Metric, EvidenceList, Image,
  Input, Textarea: props => <Input {...props} element={{ ...props.element, props: { ...props.element.props, multiline: true } }} />, TextArea: props => <Input {...props} element={{ ...props.element, props: { ...props.element.props, multiline: true } }} />,
  Checkbox, Toggle: Checkbox, Select, Button, Form, Disclosure, Accordion: Disclosure, Tabs, Table, DataTable: Table, Chart, BarChart: Chart, Tree, FileTree: Tree, Document, Code, CodeBlock: Code, Diff, Progress, Timeline, Evidence, Notice, Alert: Notice, Badge, Link,
  Divider: () => <hr />, Spacer: () => <div className="surface-spacer" />,
};

export function Unsupported({ element }: ComponentRenderProps) { return <p className="notice">The component “{element.type}” is unavailable in this catalog.</p>; }
export function schemaDefaults(schema: Record<string, unknown>): unknown {
  if (Object.hasOwn(schema, 'default')) return structuredClone(schema.default);
  if (schema.type === 'boolean') return false;
  if (schema.type === 'array') return [];
  if (schema.type === 'object' || schema.properties) return Object.fromEntries(Object.entries(obj(schema.properties)).map(([name, field]) => {
    const definition = obj(field);
    const optionalContainer = !list(schema.required).includes(name) && (definition.type === 'object' || definition.properties || definition.type === 'array');
    return [name, optionalContainer && !Object.hasOwn(definition, 'default') ? undefined : schemaDefaults(definition)];
  }).filter(([, value]) => value !== undefined));
  return undefined;
}
export function SchemaFields({ schema, value, onChange }: { schema: Record<string, unknown>; value: Record<string, unknown>; onChange: (value: Record<string, unknown>) => void }) {
  const properties = obj(schema.properties);
  const required = list(schema.required);
  return <div className="schema-fields">{Object.entries(properties).map(([name, definition]) => <SchemaValue key={name} schema={obj(definition)} label={string(obj(definition).title, name)} value={value[name]} required={required.includes(name)} onChange={item => { const next = { ...value, [name]: item }; if (item === undefined) delete next[name]; onChange(next); }} />)}</div>;
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => sameJsonValue(value, right[index]));
  const a = left as Record<string, unknown>, b = right as Record<string, unknown>, keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameJsonValue(a[key], b[key]));
}
function SchemaValue({ schema, label, value, required, onChange }: { schema: Record<string, unknown>; label: string; value: unknown; required: boolean; onChange: (value: unknown) => void }) {
  const id = useId(), helpId = id + "-help";
  const omittedDraft = useRef<unknown>(undefined);
  if (value !== undefined) omittedDraft.current = value;
  if (Array.isArray(schema.enum)) {
    const options = schema.enum, selected = value === undefined ? -1 : options.findIndex(item => sameJsonValue(item, value));
    return <label className="field">{label}<ShellSelect aria-label={label} required={required} value={value === undefined ? '' : String(selected)} onValueChange={index => onChange(index === '' ? undefined : options[Number(index)])} options={[{value: '', label: 'Choose…'}, ...options.map((option, index) => ({value: String(index), label: display(option)}))]}/></label>;
  }
  if (schema.type === 'object' || schema.properties || schema.type === 'array') {
    const present = required || value !== undefined;
    const values = list(value ?? omittedDraft.current), itemSchema = obj(schema.items);
    return <fieldset className="schema-fields"><legend>{label}</legend>{!required && <label className="check-field"><input type="checkbox" checked={present} onChange={event => onChange(event.target.checked ? omittedDraft.current ?? schemaDefaults(schema) : undefined)} />Include {label}</label>}<fieldset className={present ? "schema-fields" : undefined} hidden={!present} disabled={!present}>{schema.type === 'array' ? <>{values.map((item, index) => <div key={index}><SchemaValue schema={itemSchema} label={`${label} ${index + 1}`} value={item} required onChange={next => onChange(values.map((value, position) => position === index ? next : value))} /><button type="button" className="quiet" onClick={() => onChange(values.filter((_, position) => position !== index))}>Remove {label} {index + 1}</button></div>)}<button type="button" className="secondary" disabled={typeof schema.maxItems === 'number' && values.length >= schema.maxItems} onClick={() => onChange([...values, schemaDefaults(itemSchema) ?? ''])}>Add {label}</button></> : <SchemaFields schema={schema} value={obj(value ?? omittedDraft.current)} onChange={onChange} />}</fieldset></fieldset>;
  }
  if (schema.type === 'boolean') return <label className="check-field"><input type="checkbox" checked={value === true} onChange={event => onChange(event.target.checked)} />{label}</label>;
  const numeric = schema.type === 'number' || schema.type === 'integer';
  const minimum = schema.type === 'string' && typeof schema.minLength === 'number' && Number.isSafeInteger(schema.minLength) && schema.minLength > 0 ? schema.minLength : undefined;
  const help = [string(schema.description), minimum === undefined ? '' : `Enter at least ${minimum} ${minimum === 1 ? 'character' : 'characters'}.`].filter(Boolean);
  return <div className="field"><label htmlFor={id}>{label}</label><input id={id} aria-describedby={help.length ? helpId : undefined} type={numeric ? 'number' : schema.format === 'email' ? 'email' : 'text'} step={schema.type === 'integer' ? 1 : 'any'} min={typeof schema.minimum === 'number' ? schema.minimum : undefined} max={typeof schema.maximum === 'number' ? schema.maximum : undefined} required={required} value={value == null ? '' : String(value)} onChange={event => onChange(numeric && event.target.value !== '' ? Number(event.target.value) : event.target.value)} />{help.length ? <small id={helpId} className="muted">{help.join(' ')}</small> : null}</div>;
}
