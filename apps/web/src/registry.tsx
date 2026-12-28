import {ArtifactImage} from './ArtifactImage';
import { Children, createContext, lazy, Suspense, useContext, useId, useLayoutEffect, useMemo, useRef, useState, useEffect } from 'react';
import { useStateStore, type ComponentRegistry, type ComponentRenderProps } from '@json-render/react';
import { ExternalLink, FileText, CornerDownLeft, LoaderCircle } from 'lucide-react';
import { Markdown, WebImageLink } from './Markdown';
import { axisNumber, axisTicks, chartNumber, chartValue } from './chart-scale';
import { lcs } from './intraline-diff';
import {splitDiffLines} from './diff-line-kind';
import { ArtifactTitle, ChoiceList, Status, Steps } from './task-interface';
export { ArtifactTitle } from './task-interface';

// Load task families on first use, rather than paying for every possible
// interaction before the conversation and composer can become usable.
function lazyRegistry(load: () => Promise<ComponentRegistry>, names: string[]): ComponentRegistry {
  return Object.fromEntries(names.map(name => {
    const Component = lazy(async () => ({ default: (await load())[name] }));
    return [name, (props: ComponentRenderProps) => <Suspense fallback={<span role="status" className="muted">Loading {name}…</span>}><Component {...props} /></Suspense>];
  }));
}
const SOFTWARE_REGISTRY = lazyRegistry(() => import('./SoftwareDevelopment').then(module => module.SOFTWARE_REGISTRY), ['Diagnostics', 'Pipeline']);
const IMAGE_COMPARE_REGISTRY = lazyRegistry(() => import('./ImageCompare').then(module => module.IMAGE_COMPARE_REGISTRY), ['ImageCompare']);
const EVERYDAY_REGISTRY = lazyRegistry(() => import('./EverydayData').then(module => module.EVERYDAY_REGISTRY), ['Comparison']);
const WORK_OBJECT_REGISTRY = lazyRegistry(() => import('./WorkObjects').then(module => module.WORK_OBJECT_REGISTRY), ['ArchitectureCanvas', 'TraceWaterfall']);

export { ArtifactActions } from './task-context';
import { inputPath, mapActionPayload, statePath, useChoiceValidation, useTaskAction, type ChoiceRegistration } from './task-context';
import { useSecureArtifact } from './secure-artifact-context';
import { ActionIndicator } from '../../../packages/ui-shell/Feedback';
import { Disclosure } from './TaskDisclosure';
import { animateTask } from './task-motion';
import { readMotionPolicy } from './motion-policy';
import { Table } from './TaskTable';
import { numberText } from './task-table-model';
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
function Layout({ element, children }: ComponentRenderProps) {
  const { props } = element;
  const gaps: Record<string, number> = { none: 0, xs: 4, sm: 8, md: 16, lg: 24 };
  const gap = gaps[string(props.gap)] ?? 14;
  return <div className={`surface-layout layout-${string(props.direction, 'column')}`} style={{ gap, gridTemplateColumns: props.columns ? `repeat(${Math.min(6, Math.max(1, Number(props.columns) || 1))}, minmax(0, 1fr))` : undefined, alignItems: string(props.align) === 'start' ? 'flex-start' : string(props.align) === 'end' ? 'flex-end' : string(props.align) === 'center' ? 'center' : undefined }}>{children}</div>;
}
function Split({ element, children }: ComponentRenderProps) {
  const ratio = Math.max(.1, Math.min(.9, Number(element.props.ratio) || .5)), columns = `${ratio}fr ${1 - ratio}fr`;
  return <div className="surface-split" style={{ gridTemplateColumns: columns }}>{children}</div>;
}
function Text({ element: { props } }: ComponentRenderProps) { return <p className={`surface-text tone-${string(props.tone)} size-${string(props.size)}`}>{string(props.text,string(props.content))}</p>; }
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
  // An unavailable action must not read as the main call to action.
  const tone = disabled && !submission.busy ? 'secondary' : props.tone === 'primary' || props.variant === 'primary' ? 'primary' : props.tone === 'danger' ? 'secondary tone-danger' : 'secondary';
  const trigger = useRef<HTMLButtonElement>(null);
  return <span className="surface-action"><button type="button" ref={trigger} className={`widget-action-trigger ${tone}`} disabled={disabled} aria-busy={submission.busy || undefined} title={!props.actionId ? 'This control has no registered action.' : undefined} onClick={event => submit(event.currentTarget)}>{string(props.label, 'Continue')}<ActionIndicator state={submission.indicator} /></button><SubmissionFeedback submission={submission} retry={() => submit(null)} focusSuccessor={trigger} /></span>;
}
function Chart({ element: { props } }: ComponentRenderProps) {
  const artifactTitle = useContext(ArtifactTitle);
  const data = list(useData(props) ?? props.data);
  const xKey = string(props.xKey, 'label'), yKey = string(props.yKey, 'value');
  const titleText = string(props.title);
  const values = data.map(row => chartValue(obj(row)[yKey])), known = values.filter(value => value !== null);
  const frame = useRef<HTMLElement>(null), [width, setWidth] = useState(600);
  useLayoutEffect(() => {
    const node = frame.current;
    if (!node) return;
    const measure = () => setWidth(node.clientWidth || 600);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // The drawing is 600 units wide and scales with its place; its text stays readable.
  const font = Math.round(Math.max(11.5, 11.5 * 600 / width) * 10) / 10, letter = font * .58;
  const truncate = (value: string, max: number) => value.length > max ? `${value.slice(0, max - 1)}…` : value;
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
  const names = data.map(row => display(obj(row)[xKey]));
  const drawing = () => {
    if (!line) {
      const texts = values.map(value => value === null ? '—' : chartNumber(value)), row = Math.max(36, font * 2.2), middle = row / 2 + font * .35;
      const left = 148, right = 600 - Math.max(...texts.map(text => text.length)) * letter - 12;
      const low = known.reduce((a, b) => Math.min(a, b), 0), high = known.reduce((a, b) => Math.max(a, b), 0);
      const place = (value: number) => low === high ? left : left + fraction(value, low, high) * (right - left);
      const zero = place(0);
      return <svg role="img" aria-label={titleText || 'Data chart'} viewBox={`0 0 600 ${Math.max(44, data.length * row)}`}>
        <title>{titleText || 'Data chart'}</title>
        {low < 0 && <line className="chart-zero" x1={zero} y1="0" x2={zero} y2={data.length * row} />}
        {values.map((value, i) => <g key={i} transform={`translate(0,${i * row})`}>
          <text x="0" y={middle} fontSize={font}><title>{names[i]}</title>{truncate(names[i]!, Math.floor((left - 8) / letter))}</text>
          {value !== null && <rect x={Math.min(zero, place(value))} y={(row - 21) / 2} width={Math.abs(place(value) - zero)} height="21" rx="3"><title>{names[i]}: {texts[i]}</title></rect>}
          <text x="600" y={middle} textAnchor="end" fontSize={font}>{texts[i]}</text>
        </g>)}
      </svg>;
    }
    const ticks = axisTicks(known), left = Math.max(...ticks.map(tick => axisNumber(tick).length)) * letter + 12, right = 590, top = font * .7, bottom = 244 - font * 1.6;
    const numericXs = data.map(row => obj(row)[xKey]).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    const numericX = props.kind === 'scatter' && numericXs.length === data.length;
    const xMin = numericXs.reduce((a, b) => Math.min(a, b), Infinity), xMax = numericXs.reduce((a, b) => Math.max(a, b), -Infinity);
    const across = (i: number) => left + (values.length === 1 ? .5 : numericX ? fraction(numericXs[i]!, xMin, xMax) : i / (values.length - 1)) * (right - left);
    const up = (value: number) => bottom - fraction(value, ticks[0]!, ticks.at(-1)!) * (bottom - top);
    // A missing value breaks the line instead of drawing it through zero.
    const parts: string[][] = [[]];
    values.forEach((value, i) => { if (value === null) parts.push([]); else parts.at(-1)!.push(`${across(i)},${up(value)}`); });
    // The first and last names always show; the others only where they fit.
    const last = values.length - 1, shown = names.map(name => truncate(name, 14)), step = Math.max(1, Math.ceil((Math.max(...shown.map(name => name.length)) * letter + 10) * values.length / (right - left)));
    const span = (i: number): [number, number] => { const size = shown[i]!.length * letter, x = across(i); return last === 0 ? [x - size / 2, x + size / 2] : i === 0 ? [x, x + size] : i === last ? [x - size, x] : [x - size / 2, x + size / 2]; };
    const taken: [number, number][] = [], labels: number[] = [];
    for (const i of [0, last, ...names.keys()]) {
      if (labels.includes(i) || i !== 0 && i !== last && i % step) continue;
      const [from, to] = span(i);
      if (taken.some(([start, end]) => from < end + 8 && to > start - 8)) continue;
      taken.push([from, to]); labels.push(i);
    }
    return <svg role="img" aria-label={titleText || 'Data chart'} viewBox="0 0 600 250">
      <title>{titleText || 'Data chart'}</title>
      {ticks.map(tick => <g key={tick} className="chart-tick">
        <line className={tick === 0 ? 'chart-zero' : undefined} x1={left} y1={up(tick)} x2={right} y2={up(tick)} />
        <text x={left - 8} y={up(tick) + font * .35} textAnchor="end" fontSize={font}>{axisNumber(tick)}</text>
      </g>)}
      {props.kind === 'line' && parts.filter(part => part.length > 1).map((part, i) => <polyline key={i} fill="none" strokeWidth="2" points={part.join(' ')} />)}
      {values.map((value, i) => value !== null && <circle key={i} cx={across(i)} cy={up(value)} r={props.kind === 'line' && values.length > 60 ? 1.5 : 4}><title>{names[i]}: {chartNumber(value)}</title></circle>)}
      {labels.map(i => <text key={i} className="chart-name" x={across(i)} y="244" textAnchor={last === 0 ? 'middle' : i === 0 ? 'start' : i === last ? 'end' : 'middle'} fontSize={font}><title>{names[i]}</title>{shown[i]}</text>)}
    </svg>;
  };
  return <figure className="chart" ref={frame}>
    {titleText && titleText !== artifactTitle ? <figcaption>{titleText}</figcaption> : null}
    {!data.length ? <p className="muted">No data yet.</p> : <>
      {known.length ? drawing() : <p className="muted">There are no numbers to draw.</p>}
      <details><summary>View chart data</summary><pre>{JSON.stringify(data, null, 2)}</pre></details>
    </>}
  </figure>;
}
function TreeNode({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (depth > 12) return <span className="muted">Too many levels to show.</span>;
  const item = obj(value);
  const label = string(item.label, string(item.name, string(item.title, 'Item')));
  const children = list(item.children);
  if (!item.content && children.length === 0) return <li className="tree-leaf"><span>{label}</span></li>;
  return <li><details open={depth === 0}><summary>{label}</summary>{item.content ? <p>{display(item.content)}</p> : null}{children.length > 0 && <ul>{children.map((child, i) => <TreeNode key={i} value={child} depth={depth + 1} />)}</ul>}</details></li>;
}
function Tree({ element: { props } }: ComponentRenderProps) {
  const items = list(useData(props) ?? props.items);
  if (!items.length) return <p className="muted">No items.</p>;
  return <ul className="tree">{items.map((node, i) => <TreeNode key={i} value={node} />)}</ul>;
}
function Code({ element: { props } }: ComponentRenderProps) {
  const artifactTitle = useContext(ArtifactTitle), data = useData(props), title = string(props.title);
  return <figure className="code-block">{title && title !== artifactTitle ? <figcaption>{title}</figcaption> : null}<pre><code>{typeof data === 'string' ? data : string(props.code, string(props.content, data ? display(data) : ''))}</code></pre></figure>;
}
const artifactDiffClass = {context:'',add:'added',remove:'removed',header:'diff-header',hunk:'diff-hunk'};
/** Only lines that differ are marked; without this every line of a before and after would be. */
function pairLines(before: string, after: string): { text: string; kind: 'context' | 'add' | 'remove' }[] {
  const split = (text: string) => text ? text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : [], old = split(before), next = split(after);
  const rows: ReturnType<typeof pairLines> = [];
  let i = 0, j = 0;
  for (const [a, b] of [...(lcs(old, next, (x, y) => x === y, 4_000_000) ?? []), [old.length, next.length]] as [number, number][]) {
    while (i < a) rows.push({ text: `- ${old[i++]}`, kind: 'remove' });
    while (j < b) rows.push({ text: `+ ${next[j++]}`, kind: 'add' });
    if (a < old.length) { rows.push({ text: `  ${old[a]}`, kind: 'context' }); i++; j++; }
  }
  return rows;
}
function Diff({ element: { props } }: ComponentRenderProps) {
  const data = useData(props);
  const pair = data && typeof data === 'object' ? obj(data) : props;
  const patch = typeof data === 'string' ? data : typeof pair.before === 'string' || typeof pair.after === 'string' ? undefined
    : string(pair.diff, string(pair.content, string(props.diff, string(props.content))));
  const before = string(pair.before), after = string(pair.after);
  const lines = useMemo(() => patch === undefined ? pairLines(before, after) : splitDiffLines(patch), [patch, before, after]);
  return <pre className="diff">{lines.map((line, index) => <span key={index} className={artifactDiffClass[line.kind]}>{line.text || ' '}</span>)}</pre>;
}
function Document({ element: { props }, children }: ComponentRenderProps) {
  const artifactTitle = useContext(ArtifactTitle), store = useStateStore(), data = useData(props), title = string(props.title);
  // Documents saved by the removed document window keep the edited text under editableStateKey.
  const edited = typeof props.editableStateKey === 'string' ? obj(store.get(statePath(props.editableStateKey))).text : undefined;
  const text = string(edited, string(props.text, string(props.content, string(data))));
  const path = typeof props.resourcePath === 'string' ? '?' + new URLSearchParams({ path: props.resourcePath }) : '';
  return <section className={`document${props.download ? ' document-download' : ''}`}>{title && title !== artifactTitle ? <div className="document-heading"><FileText size={16} />{title}</div> : null}{text ? <Markdown text={text} /> : null}{children}{typeof props.resourceId === 'string' && <a href={`/api/resources/${encodeURIComponent(props.resourceId)}/content${path}`} download={props.download === true || undefined} target={props.download ? undefined : '_blank'} rel="noreferrer">{string(props.linkLabel, props.download ? 'Download PDF' : 'Open granted document')}<ExternalLink size={12} /></a>}</section>;
}
function Progress({ element: { props } }: ComponentRenderProps) {
  const source = useData(props), raw = source ?? props.value;
  const numeric = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  const hasValue = Number.isFinite(numeric) && numeric >= 0;
  const rawMax = Number(props.max), max = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 100;
  return <div className="surface-progress"><div><span>{string(props.label)}</span><span className="surface-progress-value">{hasValue ? `${numeric} / ${max}` : 'Not known yet'}</span></div>{hasValue && <progress aria-label={string(props.label, 'Progress')} value={Math.min(numeric, max)} max={max} />}</div>;
}
const timelineStatusKind:Record<string,StatusKind>={...operationStatusKind,pending:'pending',working:'running',completed:'success',success:'success',error:'error',stopped:'neutral','needs-input':'pending',awaiting_input:'pending'};
function Timeline({ element: { props } }: ComponentRenderProps) {
  const items = list(useData(props) ?? props.items);
  if (!items.length) return <p className="muted">Nothing has happened yet.</p>;
  return <ol className="timeline">{items.map((entry, i) => {
    const item = obj(entry), status = string(item.status), tone = Object.hasOwn(timelineStatusKind, status) ? timelineStatusKind[status] : 'neutral';
    const body = item.description ?? item.detail;
    return <li key={i}><span className={`timeline-dot status-${tone}`} /><div><strong>{string(item.title, string(item.label))}</strong>{body != null && body !== '' ? <p>{display(body)}</p> : null}</div><small>{string(item.time, status.charAt(0).toUpperCase() + status.slice(1).replace(/[-_]/g, ' '))}</small></li>;
  })}</ol>;
}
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
  if (duplicateLabels) return <p role="alert">These tabs can't be shown because two have the same name.</p>;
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
function Metric({ element: { props } }: ComponentRenderProps) { const data = useData(props), value = data ?? props.value; return <div className="surface-metric"><span className="muted">{string(props.label)}</span><strong>{typeof value === 'number' ? numberText(value) : display(value)}{props.unit && value != null ? ` ${string(props.unit)}` : ''}</strong></div>; }
function Image({ element: { props } }: ComponentRenderProps) { if (typeof props.resourceId === 'string') return <ArtifactImage key={props.resourceId} resourceId={props.resourceId} alt={string(props.alt)} />; return typeof props.src === 'string' && /^https?:\/\//.test(props.src) ? <p><WebImageLink target={props.src} alt={string(props.alt)} /></p> : <p className="muted">This image is not available.</p>; }

export const registry: ComponentRegistry = {
  ...SOFTWARE_REGISTRY,
  ...IMAGE_COMPARE_REGISTRY,
  ...EVERYDAY_REGISTRY,
  ...WORK_OBJECT_REGISTRY,
  ChoiceList, Steps, Status,
  Stack: Layout, Grid: Layout, Split, Panel,
  Text, Markdown: BoundMarkdown, Metric, Image,
  Input, Toggle: Checkbox, Select, Button, Form, Disclosure, Tabs, Table, Chart, Tree, Document, Code, Diff, Progress, Timeline,
};

export function Unsupported({ element, children }: ComponentRenderProps) {
  const store = useStateStore();
  const artifactTitle = useContext(ArtifactTitle);
  const props = obj(element.props);
  const bound = Object.entries(props).flatMap(([key, alias]) => {
    const value = key.endsWith('Binding') && typeof alias === 'string' ? store.get(inputPath(alias)) : undefined;
    return value === undefined ? [] : [[alias, value] as const];
  });
  const literal = Object.fromEntries(Object.entries(props).filter(([key]) => ['data', 'rows', 'items', 'nodes', 'edges'].includes(key)));
  const data = bound.length === 1 ? bound[0]![1] : bound.length ? Object.fromEntries(bound) : Object.keys(literal).length ? literal : undefined;
  const title = string(props.title) || string(props.label) || string(obj(data).title);
  return <section className="unsupported-view" data-unsupported-type={element.type}>
    {title && title !== artifactTitle && <h3 className="unsupported-view-title">{title}</h3>}
    <p className="muted unsupported-view-message">This view is no longer available.</p>
    {data !== undefined && <details className="unsupported-view-data"><summary>Show data</summary><pre>{JSON.stringify(data, null, 2)}</pre></details>}
    {Children.count(children) > 0 && <div className="unsupported-view-children">{children}</div>}
  </section>;
}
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
