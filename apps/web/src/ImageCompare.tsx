import { Children, createContext, Fragment, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { useStateStore, type ComponentRegistry, type ComponentRenderProps } from '@json-render/react';
import { MoveHorizontal } from 'lucide-react';
import { IMAGE_COMPARE_SCHEMAS, type ImageCompareProps } from '../../../packages/ui-catalog/image-compare';
import { useDocumentEvidence } from './document-evidence';
import { ArtifactTitle, ImageExportSource, ImageOriginalInspection, statePath, type OriginalImageView } from './task-context';
import { createSpringValue } from './motion-spring';
import { readMotionPolicy, observeMotionPolicy } from './motion-policy';
import { animateTask } from './task-motion';
import './image-compare.css';

type View = { percent: number; mode: 'overlay' | 'split'; tool?: 'feedback' };
type Size = { width: number; height: number };
export const ImageFeedbackTarget = createContext<{ resourceId: string; element: HTMLDivElement | null } | null>(null);
const resourceContentUrl=(id:string)=>`/api/resources/${encodeURIComponent(id)}/content`;
const readView = (raw: unknown): View => {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return {
    percent: typeof value.percent === 'number' && Number.isFinite(value.percent) ? Math.min(100, Math.max(0, value.percent)) : 50,
    mode: value.mode === 'split' ? 'split' : 'overlay',
    ...(value.tool === 'feedback' ? { tool: 'feedback' } : {})
  };
};

function ImagePair({ props, view, change, feedback = false, setFeedbackTarget }: {
  props: ImageCompareProps; view: View; change: (patch: Partial<View>) => void;
  feedback?: boolean; setFeedbackTarget?: (target: HTMLDivElement | null) => void;
}) {
  const beforeLabel = props.beforeLabel ?? 'Before', afterLabel = props.afterLabel ?? 'After';
  const [sizes, setSizes] = useState<[Size | null, Size | null]>([null, null]);
  const [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const stage = useRef<HTMLDivElement>(null), slider = useRef<HTMLInputElement>(null), drag = useRef<number | null>(null);
  const spring = useRef<ReturnType<typeof createSpringValue> | null>(null);
  const endpoint = view.percent === 0 ? 'after' : view.percent === 100 ? 'before' : undefined;
  const overlayPosition = {
    percent: view.percent,
    rangeText: `${Math.round(view.percent)}% ${beforeLabel}`,
    endpointLabel: endpoint === 'after' ? afterLabel : endpoint === 'before' ? beforeLabel : undefined,
  };
  const currentPosition = useRef(overlayPosition); currentPosition.current = overlayPosition;
  const ready = Boolean(sizes[0] && sizes[1] && !error);
  const applyGeometry = (split: number) => {
    const node = stage.current; if (!node) return;
    const fraction = Math.min(100, Math.max(0, split)) / 100;
    const { percent, rangeText, endpointLabel } = currentPosition.current;
    node.style.setProperty('--image-compare-width', `${100 - fraction * 50}%`);
    node.style.setProperty('--image-compare-after-left', `${fraction * 50}%`);
    node.style.setProperty('--image-compare-clip', `${(100 - percent) * (1 - fraction)}%`);
    node.style.setProperty('--image-compare-divider-opacity', String(1 - fraction));
    node.toggleAttribute('data-split-active', fraction > 0);
    node.style.setProperty('--image-compare-split-progress', String(fraction));
    const range = slider.current;
    const valueText = endpointLabel && fraction === 0 && node.dataset.ready === 'true'
      ? `${endpointLabel} only` : rangeText;
    if (range && range.getAttribute('aria-valuetext') !== valueText) range.setAttribute('aria-valuetext', valueText);
  };
  useLayoutEffect(() => {
    const initial = view.mode === 'split' ? 100 : 0;
    spring.current = createSpringValue(initial, applyGeometry); applyGeometry(initial);
    const stopObservingMotion = observeMotionPolicy(policy => { if (policy !== 'full') spring.current?.to(stage.current?.dataset.mode === 'split' ? 100 : 0, true); });
    return () => { stopObservingMotion(); spring.current?.dispose(); spring.current = null; };
  }, []);
  useLayoutEffect(() => { spring.current?.to(view.mode === 'split' ? 100 : 0, readMotionPolicy() !== 'full'); }, [view.mode]);
  useLayoutEffect(() => { applyGeometry(spring.current?.value ?? (view.mode === 'split' ? 100 : 0)); }, [view.percent, beforeLabel, afterLabel, feedback, ready]);
  useEffect(() => {
    if (ready || error) return;
    const timer = setTimeout(() => setError('Images are taking too long to load. Check access and retry.'), 15_000);
    return () => clearTimeout(timer);
  }, [ready, error, retry]);
  const loaded = (index: 0 | 1, image: HTMLImageElement) => {
    if (!image.naturalWidth || !image.naturalHeight) { setError(`${index ? afterLabel : beforeLabel} image could not be loaded. Check access and retry.`); return; }
    setSizes(previous => { const next: [Size | null, Size | null] = [...previous]; next[index] = { width: image.naturalWidth, height: image.naturalHeight }; return next; });
  };
  const position = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width) change({ percent: Math.round(Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)) * 100) });
  };
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (feedback || !ready || view.mode !== 'overlay' || !event.isPrimary || event.button !== 0 || drag.current !== null) return;
    drag.current = event.pointerId; event.currentTarget.setPointerCapture(event.pointerId); slider.current?.focus({ preventScroll: true }); position(event);
  };
  const end = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current !== event.pointerId) return;
    drag.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const different = ready && (sizes[0]!.width !== sizes[1]!.width || sizes[0]!.height !== sizes[1]!.height);
  const [beforeSize, afterSize] = sizes;
  const splitHeightRatio = beforeSize && afterSize
    ? Math.max(beforeSize.height / beforeSize.width, afterSize.height / afterSize.width) / 2
    : undefined;
  return <>
    {feedback ? <p className="image-workbench-feedback-heading">Feedback on {afterLabel}</p> : <div className="image-compare-modes" role="group" aria-label="Comparison view">
      <button type="button" aria-pressed={view.mode === 'overlay'} onClick={() => change({ mode: 'overlay' })}>Overlay</button>
      <button type="button" aria-pressed={view.mode === 'split'} onClick={() => change({ mode: 'split' })}>Side by side</button>
    </div>}
    <div ref={stage} className="image-compare-stage" data-mode={view.mode} data-ready={ready} data-feedback={feedback || undefined} data-overlay-endpoint={endpoint} aria-busy={!ready && !error}
      style={{ '--image-compare-position': `${view.percent}%`, '--image-compare-split-height-ratio': splitHeightRatio } as CSSProperties}
      onPointerDown={start} onPointerMove={event => { if (!feedback && drag.current === event.pointerId) position(event); }} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={event => { if (drag.current === event.pointerId) drag.current = null; }}>
      {!error && <div className="image-compare-images" style={{ visibility: ready ? 'visible' : 'hidden' }} key={retry}>
        <div className="image-compare-after"><img src={resourceContentUrl(props.afterResourceId)} alt={afterLabel} draggable={false} onLoad={event => loaded(1, event.currentTarget)} onError={() => setError(`${afterLabel} image could not be loaded. Check access and retry.`)} /></div>
        <div className="image-compare-before" aria-hidden={feedback || undefined}><img src={resourceContentUrl(props.beforeResourceId)} alt={beforeLabel} draggable={false} onLoad={event => loaded(0, event.currentTarget)} onError={() => setError(`${beforeLabel} image could not be loaded. Check access and retry.`)} /></div>
      </div>}
      {ready && (feedback
        ? <div className="image-compare-feedback-target" ref={setFeedbackTarget} style={{ '--image-feedback-ratio': sizes[1]!.width / sizes[1]!.height } as CSSProperties}/>
        : <><span className="image-compare-label image-compare-label-before">{beforeLabel}</span><span className="image-compare-label image-compare-label-after">{afterLabel}</span><div className="image-compare-divider" aria-hidden="true"><span><MoveHorizontal size={18} /></span></div></>)}
      {!ready && !error && <p className="image-compare-message" role="status">Loading images…</p>}
      {error && <div className="image-compare-message"><p role="status">{error}</p><button type="button" onClick={() => { setSizes([null, null]); setError(''); setRetry(value => value + 1); }}>Retry images</button></div>}
    </div>
    {!feedback &&
      <div className="image-compare-position"><input ref={slider} type="range" min="0" max="100" step="1" value={view.percent} aria-label="Comparison position" disabled={!ready || view.mode !== 'overlay'} onChange={event => change({ percent: Number(event.target.value) })} /><output aria-hidden="true">{Math.round(view.percent)}%</output></div>}
    {different && !feedback && <p className="image-compare-size-note">Different image sizes</p>}
  </>;
}

function ImageWorkbench({ props, view, change, sourceKey, original, children }: {
  props: ImageCompareProps; view: View; change: (patch: Partial<View>) => void; sourceKey: string | null;
  original: (OriginalImageView & {grantKey: string}) | null; children: ReactNode;
}) {
  const store = useStateStore();
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const originalPath = original ? statePath(original.stateKey) : null;
  const showingOriginal = Boolean(originalPath && (!sourceKey || store.get(originalPath) === true));
  const feedback = view.tool === 'feedback';
  const [parameters, annotate] = Children.toArray(children);
  const layout = useRef<HTMLDivElement>(null), originalCanvas = useRef<HTMLDivElement>(null);
  const requestedOriginal = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    const requested = requestedOriginal.current;
    requestedOriginal.current = null;
    if (requested !== showingOriginal) return;
    const canvas = showingOriginal ? originalCanvas.current : layout.current;
    const animation = animateTask(canvas, [{ opacity: .65 }, { opacity: 1 }], 160, { duration: '--ui-motion-status', easing: '--ui-ease-enter' });
    return () => animation?.cancel();
  }, [showingOriginal]);
  const inspector = useRef<HTMLDivElement>(null), priorView = useRef({ feedback, showingOriginal });
  useLayoutEffect(() => {
    const previous = priorView.current;
    priorView.current = { feedback, showingOriginal };
    if (previous.feedback === feedback || previous.showingOriginal || showingOriginal) return;
    const animation = animateTask(inspector.current, [{ opacity: .6, transform: 'translateY(3px)' }, { opacity: 1, transform: 'translateY(0)' }], 180, { duration: '--ui-motion-insert', easing: '--ui-ease-enter' });
    return () => animation?.cancel();
  }, [feedback, showingOriginal]);
  const chooseOriginal = (next: boolean) => {
    if (!originalPath || showingOriginal === next || !sourceKey) return;
    requestedOriginal.current = next;
    store.set(originalPath, next);
  };
  const chooseComparison = (tool: View['tool']) => {
    chooseOriginal(false);
    change({ tool });
  };
  return <div className="image-workbench">
    <div className="image-workbench-tools" role="group" aria-label="Image workspace">
      <button type="button" aria-pressed={!showingOriginal && !feedback} disabled={!sourceKey} onClick={() => chooseComparison(undefined)}>Compare supplied images</button>
      {original && <button type="button" aria-pressed={showingOriginal} data-original-inspection onClick={() => chooseOriginal(true)}>Original image</button>}
      <button type="button" aria-pressed={!showingOriginal && feedback} disabled={!sourceKey} onClick={() => chooseComparison('feedback')}>Image feedback</button>
    </div>
    <div className="image-workbench-layout" ref={layout} hidden={showingOriginal} inert={showingOriginal}>
      <div className="image-workbench-canvas">
        {sourceKey && <ImagePair key={sourceKey} props={props} view={view} change={change} feedback={feedback} setFeedbackTarget={setTarget}/>}
      </div>
      <div className="image-workbench-inspector" ref={inspector}>
        <div role="region" aria-label="Export settings" hidden={feedback} inert={feedback}><ImageExportSource value={sourceKey}>{parameters}</ImageExportSource></div>
        <div hidden={!feedback} inert={!feedback}>
          <ImageFeedbackTarget.Provider value={{ resourceId: props.afterResourceId, element: feedback ? target : null }}>
            {annotate}
          </ImageFeedbackTarget.Provider>
        </div>
      </div>
    </div>
    {showingOriginal && original && <div className="image-workbench-original" ref={originalCanvas}>
      {!sourceKey && <p role="status">The revised image is no longer available to this thread.</p>}
      <Fragment key={original.grantKey}>{original.content}</Fragment>
    </div>}
  </div>;
}

export function ImageCompare({ children, ...props }: ImageCompareProps & { children?: ReactNode }) {
  const store = useStateStore(), title = useContext(ArtifactTitle), evidence = useDocumentEvidence();
  const originalSlot = useContext(ImageOriginalInspection);
  const parsed = IMAGE_COMPARE_SCHEMAS.ImageCompare.safeParse(props);
  if (!parsed.success) return <p className="error-text" role="status">Choose two granted images to compare.</p>;
  const workbench = props.presentation === 'export-workbench';
  const original = workbench && originalSlot?.comparisonStateKey === props.stateKey && originalSlot.resourceId === props.beforeResourceId ? originalSlot : null;
  const [before, after] = [props.beforeResourceId, props.afterResourceId].map(id => evidence?.resources.find(resource => resource.id === id && resource.threadId === evidence.threadId && resource.kind !== 'project' && resource.kind !== 'database'));
  if (!before || (!after && !original)) return <p className="error-text" role="status">One of these images is no longer available to this thread. Attach it again to compare.</p>;
  const beforeIdentity = [before.id, before.threadId, before.path, before.identity ?? null];
  const key = after ? JSON.stringify([beforeIdentity, [after.id, after.threadId, after.path, after.identity ?? null]]) : null;
  const view = readView(store.get(statePath(props.stateKey)));
  const change = (patch: Partial<View>) => {
    const next = { ...readView(store.get(statePath(props.stateKey))), ...patch };
    store.set(statePath(props.stateKey), readView(next));
  };
  return <figure className="image-compare" data-presentation={props.presentation} aria-label={props.title ?? 'Image comparison'}>
    {props.title && props.title !== title && <figcaption>{props.title}</figcaption>}
    {workbench ? <ImageWorkbench props={props} view={view} change={change} sourceKey={key}
      original={original && {...original, grantKey: JSON.stringify(beforeIdentity)}}>{children}</ImageWorkbench> : <ImagePair key={key} props={props} view={view} change={change}/>}
  </figure>;
}
export const IMAGE_COMPARE_REGISTRY = {
  ImageCompare: ({ element: { props }, children }: ComponentRenderProps) => <ImageCompare {...IMAGE_COMPARE_SCHEMAS.ImageCompare.parse(props)}>{children}</ImageCompare>,
} satisfies ComponentRegistry;
