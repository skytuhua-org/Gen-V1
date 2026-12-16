import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useStateStore } from '@json-render/react';
import { Eraser, PenLine, Type, Upload, Undo2 } from 'lucide-react';
import type { SignaturePadProps } from '../../../packages/ui-catalog/documents';
import { MAX_SIGNATURE_POINTS, readVisualSignature, signatureStrokes, validateSignaturePng, type SignaturePoint, type VisualSignature } from '../../../packages/ui-catalog/signature-data';
import { pngDataUrl, useDocumentAssets } from './signature-assets';
import {useSecureArtifact} from './secure-artifact-context';
import {observeMotionPolicy,readMotionPolicy} from './motion-policy';
import { SigningDocumentContext, type SigningImageAccess } from './task-context';
import '@fontsource/caveat/400.css';
import '@fontsource/dancing-script/400.css';
import './document-preview.css';
import {clamp} from '../../../packages/ui-shell/format-utils';
export { readVisualSignature } from '../../../packages/ui-catalog/signature-data';
export type { SignaturePoint, VisualSignature } from '../../../packages/ui-catalog/signature-data';
export const documentStatePath = (key: string) => `/values/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`;
const clampUnit = (value: number) => Math.round(clamp(value, 0, 1) * 100_000) / 100_000;
const fromDataUrl = (url: string) => Uint8Array.from(atob(url.split(',')[1]), character => character.charCodeAt(0));
const styles = [{ label: 'Handwritten', font: 'Caveat' }, { label: 'Flowing', font: 'Dancing Script' }];
function canonicalCanvas() { const canvas = document.createElement('canvas'); canvas.width = 960; canvas.height = 320; return canvas; }
type ResolvedImage = { resourceId: string; access: SigningImageAccess | null; url?: string; error?: string };
type SignatureMode = 'draw' | 'generate' | 'upload';
type GeneratedPreview = { name: string; url: string; bytes: Uint8Array };

export function SignaturePad({ stateKey, label = 'Your signature', initialMode = 'generate', nameStateKey }: SignaturePadProps) {
  const editable = useSecureArtifact()?.editable !== false;
  const store = useStateStore(), assets = useDocumentAssets(), path = documentStatePath(stateKey), raw = store.get(path);
  let signature: VisualSignature | null = null, stateError = '';
  try { signature = readVisualSignature(raw); } catch (error) { stateError = (error as Error).message; }
  const signing = useContext(SigningDocumentContext);
  const imageResourceId = signature?.kind === 'image' ? signature.resourceId : undefined;
  const imageAccess = signing?.signatureStateKey === stateKey && signing.imageAccess?.resourceId === imageResourceId ? signing.imageAccess : null;
  const imageUnavailable = Boolean(imageResourceId && signing?.signatureStateKey === stateKey && !imageAccess);
  const [mode, setMode] = useState<SignatureMode>(initialMode === 'type' ? 'generate' : initialMode);
  const [workspace, setWorkspace] = useState<'idle' | 'editing' | 'recovery'>('idle');
  const sourceName = nameStateKey ? String(store.get(documentStatePath(nameStateKey)) ?? '') : '';
  const [name, setName] = useState(signature?.kind === 'typed' ? signature.text : sourceName);
  const [style, setStyle] = useState(0), [ready, setReady] = useState(false), [error, setError] = useState('');
  const [resolvedImage, setResolvedImage] = useState<ResolvedImage | null>(null);
  const [editingName, setEditingName] = useState(!name);
  const [generatedPreview, setGeneratedPreview] = useState<GeneratedPreview | null>(null);
  const nameInput = useRef<HTMLInputElement>(null), uploadInput = useRef<HTMLInputElement>(null);
  const usePreview = useRef<HTMLButtonElement>(null), generateButton = useRef<HTMLButtonElement>(null);
  const requestedFocus = useRef<'name' | 'use' | 'draw' | 'upload' | 'generate' | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null), drawing = useRef<{ pointerId: number | null; strokes: SignaturePoint[][] } | null>(null);
  const cursor = useRef<SignaturePoint>({ x: .2, y: .5 }), keyboard = useRef(false), uploadGeneration = useRef(0), id = useId();
  const paint = useRef<(() => void) | null>(null), ink = useRef(signature); ink.current = signature;
  const lastSave = useRef(0), nameTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), namePreparation = useRef<(() => void) | undefined>(undefined);
  const generatedInitial = useRef(false);
  const reveal = useRef<HTMLDivElement>(null), revealAnimation = useRef<Animation | null>(null), revealRequest = useRef(0), revealed = useRef(0);
  const inkBounds = useRef({ left: 0, right: 1 });
  useEffect(() => () => { uploadGeneration.current++; cancelQueuedGenerate(); revealAnimation.current?.cancel(); }, []);
  useEffect(() => observeMotionPolicy(policy => { if (policy !== 'full') revealAnimation.current?.cancel(); }), []);
  const section = useRef<HTMLElement>(null), [visible, setVisible] = useState(false);
  const serialized = JSON.stringify(signature), pendingUrl = assets?.preview(stateKey) ?? (signing?.signatureStateKey === stateKey ? signing.pendingImageUrl : undefined);
  const compactRecovery = editable && imageUnavailable && workspace === 'idle' && !pendingUrl && !generatedPreview;
  const recoveryGenerate = workspace === 'recovery' && mode === 'generate';
  const needsName = recoveryGenerate && !generatedPreview && !pendingUrl;
  useLayoutEffect(() => {
    const focus = requestedFocus.current;
    requestedFocus.current = null;
    if (!focus) return;
    const target = { name: nameInput.current, use: usePreview.current, draw: canvas.current, upload: uploadInput.current, generate: generateButton.current }[focus];
    target?.focus({ preventScroll: true });
  }, [mode, workspace, generatedPreview, editingName]);
  useEffect(() => { const target = section.current; if (!target) return; const observer = new IntersectionObserver(entries => setVisible(entries[0].isIntersecting)); observer.observe(target); return () => observer.disconnect(); }, []);
  useEffect(() => { if (!generatedInitial.current && nameStateKey) setName(sourceName); }, [sourceName, nameStateKey]);
  useEffect(() => { let alive = true; void Promise.all(styles.map(item => document.fonts.load(`64px "${item.font}"`))).then(() => { if (alive) setReady(true); }).catch(() => { if (alive) setError('Signature fonts could not load. Draw or upload a PNG instead.'); }); return () => { alive = false; }; }, []);
  useEffect(() => {
    setResolvedImage(null);
    if (!imageResourceId || !assets || imageUnavailable) return;
    const controller = new AbortController(), owner = { resourceId: imageResourceId, access: imageAccess };
    void assets.get(imageResourceId, controller.signal, imageAccess ?? undefined).then(bytes => {
      if (!controller.signal.aborted) setResolvedImage({ ...owner, url: pngDataUrl(bytes) });
    }).catch(cause => {
      if (!controller.signal.aborted) setResolvedImage({ ...owner, error: (cause as Error).message });
    });
    return () => controller.abort();
  }, [imageResourceId, assets, imageAccess, imageUnavailable]);
  const clearPreview = () => setGeneratedPreview(null);
  const write = (next: VisualSignature | null) => { uploadGeneration.current++; setWorkspace('editing'); clearPreview(); assets?.clear(stateKey); ink.current = next; store.set(path, next); };
  const markStrokes = () => drawing.current?.strokes ?? (signature?.kind === 'drawn' ? signatureStrokes(signature) : []);
  const saveStrokes = () => { const strokes = markStrokes().map(stroke => [...stroke]); write(strokes.length === 1 ? { kind: 'drawn', points: strokes[0] } : strokes.length ? { kind: 'drawn', strokes } : null); };
  const flushOnUnmount = useRef<() => void>(() => {});
  useLayoutEffect(() => { flushOnUnmount.current = () => { if (drawing.current) { saveStrokes(); drawing.current = null; } }; });
  useEffect(() => () => flushOnUnmount.current(), []);
  const clear = () => { generatedInitial.current = true; uploadGeneration.current++; cancelQueuedGenerate(); drawing.current = null; keyboard.current = false; setError(''); write(null); paint.current?.(); };
  // A queued name generation is real pending work: submissions and draft transfers
  // must see it until generate() hands the mark to the signature journal.
  const cancelQueuedGenerate = () => { clearTimeout(nameTimer.current); nameTimer.current = undefined; namePreparation.current?.(); namePreparation.current = undefined; };
  const queueGenerate = (text: string) => {
    generatedInitial.current = true; setName(text); clearTimeout(nameTimer.current);
    const persist = !recoveryGenerate;
    if (persist) namePreparation.current ??= assets?.beginPreparation();
    nameTimer.current = setTimeout(() => {
      nameTimer.current = undefined;
      try { generate(text, style, persist); }
      finally { namePreparation.current?.(); namePreparation.current = undefined; }
    }, 250);
  };
  const generate = (text: string, choice = style, persist = true) => {
    generatedInitial.current = true; setError(''); setName(text); setStyle(choice); uploadGeneration.current++; revealRequest.current++;
    if (!text.trim()) { if (persist) write(null); else clearPreview(); return; }
    if (!assets) { setError('Signature resources are unavailable in this document.'); return; }
    try {
      const target = canonicalCanvas(), context = target.getContext('2d'); if (!context) throw new Error('The signature canvas is unavailable.');
      context.fillStyle = '#191b30'; context.font = `76px "${styles[choice].font}"`;
      const size = Math.min(76, 76 * 900 / Math.max(1, context.measureText(text).width)); context.font = `${size}px "${styles[choice].font}"`;
      context.textAlign = 'center'; context.textBaseline = 'middle'; context.fillText(text, 480, 160);
      const pixels = context.getImageData(0, 0, target.width, target.height).data;
      let left = target.width, right = 0;
      for (let y = 0; y < target.height; y++) for (let x = 0; x < target.width; x++) if (pixels[(y * target.width + x) * 4 + 3] > 8) { left = Math.min(left, x); right = Math.max(right, x + 1); }
      inkBounds.current = { left: Math.max(0, left - 2) / target.width, right: Math.min(target.width, right + 2) / target.width };
      const dataUrl = target.toDataURL('image/png'), bytes = fromDataUrl(dataUrl);
      if (persist) { clearPreview(); assets.save(stateKey, bytes); }
      else setGeneratedPreview({ name: text, url: dataUrl, bytes });
    } catch (cause) { setError((cause as Error).message); }
  };
  const persistPreview = () => {
    if (!generatedPreview || !assets || (recoveryGenerate && generatedPreview.name !== name)) return;
    try {
      uploadGeneration.current++;
      assets.save(stateKey, generatedPreview.bytes);
      if (recoveryGenerate) {
        requestedFocus.current = 'generate';
        setEditingName(false);
      }
      setWorkspace('idle');
      clearPreview();
    }
    catch (cause) { setError((cause as Error).message); }
  };
  const chooseMethod = (next: SignatureMode) => {
    uploadGeneration.current++; cancelQueuedGenerate(); drawing.current = null;
    const chooseRecovery = compactRecovery || (next === 'generate' && next !== mode && (imageUnavailable || workspace === 'recovery'));
    if (chooseRecovery) {
      setWorkspace('recovery');
      if (next === 'generate') {
        if (ready && name.trim()) {
          requestedFocus.current = 'use';
          if (generatedPreview?.name !== name) generate(name, style, false);
        } else {
          requestedFocus.current = 'name';
          setEditingName(true);
        }
      } else requestedFocus.current = next;
    } else if (next !== mode && workspace === 'idle') setWorkspace('editing');
    setMode(next);
  };
  useEffect(() => {
    if (editable && visible && mode === 'generate' && ready && !signature && !pendingUrl && name.trim() && !generatedInitial.current) generate(nameStateKey && !editingName ? sourceName : name, style, false);
  }, [visible, mode, ready, serialized, pendingUrl, name, sourceName, nameStateKey, editingName, editable]);
  const upload = async (file: File | undefined) => {
    if (!file) return; const generation = ++uploadGeneration.current; setError('');
    const finishPreparation=assets?.beginPreparation();
    try {
      if (!assets) throw new Error('Signature resources are unavailable in this document.');
      if (file.type !== 'image/png' || file.size > 2 * 1024 * 1024) throw new Error('Choose a PNG signature up to 2 MiB.');
      const bytes = new Uint8Array(await file.arrayBuffer()); validateSignaturePng(bytes, true);
      const bitmap = await createImageBitmap(new Blob([bytes]));
      try {
        if (generation !== uploadGeneration.current) return;
        const target = canonicalCanvas(), context = target.getContext('2d'); if (!context) throw new Error('The signature canvas is unavailable.');
        const scale = Math.min(920 / bitmap.width, 280 / bitmap.height); context.drawImage(bitmap, (960 - bitmap.width * scale) / 2, (320 - bitmap.height * scale) / 2, bitmap.width * scale, bitmap.height * scale);
        clearPreview(); assets.save(stateKey, fromDataUrl(target.toDataURL('image/png'))); setWorkspace('idle');
      } finally { bitmap.close(); }
    } catch (cause) { if (generation === uploadGeneration.current) setError((cause as Error).message); } finally {finishPreparation?.();}
  };
  useEffect(() => {
    const target = canvas.current; if (!target || mode !== 'draw') return;
    const redraw = () => {
      const bounds = target.getBoundingClientRect(), ratio = Math.min(window.devicePixelRatio || 1, 2); target.width = Math.max(1, Math.round(bounds.width * ratio)); target.height = Math.max(1, Math.round(bounds.height * ratio));
      const context = target.getContext('2d'); if (!context) return; context.scale(ratio, ratio); context.strokeStyle = getComputedStyle(target).color; context.fillStyle = context.strokeStyle; context.lineWidth = 1.8; context.lineCap = 'round'; context.lineJoin = 'round';
      const saved = ink.current, strokes = drawing.current?.strokes ?? (saved?.kind === 'drawn' ? signatureStrokes(saved) : []);
      for (const stroke of strokes) { context.beginPath(); stroke.forEach((point, index) => { const x = point.x * bounds.width, y = point.y * bounds.height; if (!index) context.moveTo(x, y); else context.lineTo(x, y); }); context.stroke(); }
      if (keyboard.current) { context.beginPath(); context.arc(cursor.current.x * bounds.width, cursor.current.y * bounds.height, 3, 0, Math.PI * 2); context.fill(); }
    };
    paint.current = redraw; redraw(); const resize = new ResizeObserver(redraw); resize.observe(target); const theme = new MutationObserver(redraw); theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    return () => { if (paint.current === redraw) paint.current = null; resize.disconnect(); theme.disconnect(); };
  }, [mode, serialized, compactRecovery]);
  const pointAt = (event: PointerEvent<HTMLCanvasElement>) => { const bounds = event.currentTarget.getBoundingClientRect(); return { x: clamp((event.clientX - bounds.left) / Math.max(1, bounds.width),0,1), y: clamp((event.clientY - bounds.top) / Math.max(1, bounds.height),0,1) }; };
  const start = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!event.isPrimary || event.button !== 0 || drawing.current?.pointerId != null) return; event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId); keyboard.current = false; paint.current?.();
    const strokes = markStrokes().map(stroke => [...stroke]); if (strokes.flat().length > MAX_SIGNATURE_POINTS - 2) { setError('The signature reached 2000 points. Undo a stroke or clear it.'); return; }
    const point = pointAt(event); drawing.current = { pointerId: event.pointerId, strokes: [...strokes, [point, point]] }; saveStrokes();
  };
  const move = (event: PointerEvent<HTMLCanvasElement>) => { if (!drawing.current || drawing.current.pointerId !== event.pointerId) return; if (drawing.current.strokes.reduce((count, stroke) => count + stroke.length, 0) < MAX_SIGNATURE_POINTS) { drawing.current.strokes.at(-1)!.push(pointAt(event)); const now = performance.now(); if (now - lastSave.current >= 100) { lastSave.current = now; saveStrokes(); } } };
  const finish = (event: PointerEvent<HTMLCanvasElement>) => { if (!drawing.current || drawing.current.pointerId !== event.pointerId) return; saveStrokes(); drawing.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); };
  useEffect(() => {
    const blur = () => { const pointer = drawing.current?.pointerId; if (pointer == null) return; saveStrokes(); drawing.current = null; if (canvas.current?.hasPointerCapture(pointer)) canvas.current.releasePointerCapture(pointer); };
    window.addEventListener('blur', blur); return () => window.removeEventListener('blur', blur);
  }, [mode, store, assets, stateKey]);
  const undo = () => { const strokes = markStrokes().slice(0, -1); drawing.current = null; write(strokes.length === 1 ? { kind: 'drawn', points: strokes[0] } : strokes.length ? { kind: 'drawn', strokes } : null); paint.current?.(); };
  const keyDown = (event: KeyboardEvent<HTMLCanvasElement>) => {
    if (['Delete', 'Backspace', 'Escape', 'Enter', ' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) event.preventDefault(); else return;
    if (event.key === 'Delete') { clear(); return; } if (event.key === 'Backspace') { undo(); return; } if (event.key === 'Escape') { drawing.current = null; keyboard.current = false; paint.current?.(); return; }
    keyboard.current = true;
    if (event.key === 'Enter' || event.key === ' ') { if (drawing.current) drawing.current = null; else { const strokes = markStrokes(); if (strokes.flat().length > MAX_SIGNATURE_POINTS - 2) { paint.current?.(); return; } drawing.current = { pointerId: null, strokes: [...strokes, [cursor.current, cursor.current]] }; saveStrokes(); } paint.current?.(); return; }
    const step = event.shiftKey ? .05 : .01; cursor.current = { x: clampUnit(cursor.current.x + (event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0)), y: clampUnit(cursor.current.y + (event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0)) };
    if (drawing.current && drawing.current.strokes.flat().length < MAX_SIGNATURE_POINTS) { drawing.current.strokes.at(-1)!.push(cursor.current); saveStrokes(); }
    paint.current?.();
  };
  const localPreview = mode === 'generate' && !pendingUrl ? generatedPreview : null;
  const currentImage = !imageUnavailable && resolvedImage?.resourceId === imageResourceId && resolvedImage?.access === imageAccess ? resolvedImage : null;
  const savedPreview = recoveryGenerate ? undefined : currentImage?.url || imageAccess?.initialImageUrl;
  const preview = pendingUrl || localPreview?.url || savedPreview;
  const uploadError = assets?.error(stateKey);
  const message = stateError || error || uploadError || (!recoveryGenerate && currentImage?.error);
  const revealGenerated = (image: HTMLImageElement) => {
    if (mode !== 'generate' || revealRequest.current === revealed.current) return;
    revealed.current = revealRequest.current; revealAnimation.current?.cancel();
    if (readMotionPolicy() === 'full' && reveal.current) {
      const outer = reveal.current.getBoundingClientRect(), box = image.getBoundingClientRect();
      const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight), renderedWidth = image.naturalWidth * scale;
      const start = box.left - outer.left + (box.width - renderedWidth) / 2;
      const inset = (fraction: number) => `inset(0 ${Math.max(0, 100 * (1 - (start + renderedWidth * fraction) / outer.width))}% 0 0)`;
      revealAnimation.current = reveal.current.animate([{ clipPath: inset(inkBounds.current.left), opacity: .65 }, { clipPath: inset(inkBounds.current.right), opacity: 1, offset: .9 }, { clipPath: inset(inkBounds.current.right), opacity: 1 }], { duration: 550, easing: 'linear' });
    }
  };
  const imagePreview = preview ? <img src={preview} alt="Selected visual signature" onLoad={event => revealGenerated(event.currentTarget)} /> : signature?.kind === 'drawn' ? <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-label="Selected drawn signature" role="img">{signatureStrokes(signature).map((stroke, index) => <polyline key={index} points={stroke.map(point => `${point.x * 1000},${point.y * 1000}`).join(' ')} fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />)}</svg> : <span className="signature-generated-name" style={{ fontFamily: `"${styles[style].font}"` }}>{signature?.kind === 'typed' ? signature.text : ''}</span>;
  return <section ref={section} className="signature-pad" data-recovery={compactRecovery ? 'idle' : undefined} aria-labelledby={`${id}-label`}>
    <div className="signature-heading"><span id={`${id}-label`}>{label}</span></div>
    {compactRecovery && <p className="signature-recovery-status" role="status">Saved signature unavailable.</p>}
    <div className="signature-modes" role="group" aria-label="Signature input method">
      <button ref={generateButton} type="button" aria-pressed={compactRecovery ? undefined : mode === 'generate'} disabled={compactRecovery && !ready} onClick={() => chooseMethod('generate')}><Type size={13} />Generate</button>
      <button type="button" aria-pressed={compactRecovery ? undefined : mode === 'draw'} onClick={() => chooseMethod('draw')}><PenLine size={13} />Draw</button>
      <button type="button" aria-pressed={compactRecovery ? undefined : mode === 'upload'} onClick={() => chooseMethod('upload')}><Upload size={13} />{compactRecovery ? 'Upload PNG' : 'Upload'}</button>
    </div>
    {!compactRecovery && <>
    {!needsName && <div className="signature-well" data-mode={mode}>
      {mode === 'draw' ? <canvas ref={canvas} className="signature-canvas" tabIndex={0} role="application" aria-label="Draw visual signature" aria-describedby={`${id}-help`} onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} onKeyDown={keyDown} /> : mode === 'generate' ? <div ref={reveal} className="signature-image-preview">{imagePreview}</div> : <label className={`signature-upload ${preview ? 'has-signature' : ''}`}>{preview ? imagePreview : <><Upload size={20} /><strong>Upload your signature</strong><span>PNG up to 2 MiB</span></>}<input ref={uploadInput} type="file" accept="image/png" aria-label="Upload PNG signature" onChange={event => { void upload(event.target.files?.[0]); event.target.value = ''; }} /></label>}
      <div className="signature-well-tools">{mode === 'generate' ? <button type="button" disabled={!ready || !name.trim()} onClick={() => { cancelQueuedGenerate(); generate(name, (style + 1) % styles.length, !recoveryGenerate); }}>Another style</button> : <>{mode === 'draw' && <button type="button" aria-label="Undo last signature stroke" disabled={signature?.kind !== 'drawn'} onClick={undo}><Undo2 size={12} />Undo</button>}<button type="button" onClick={clear}><Eraser size={12} />Clear</button></>}</div>
    </div>}
    {(pendingUrl || mode === 'generate' && !needsName) && <div className="signature-controls">
      {pendingUrl ? <span role="status">Saving signature…</span> : localPreview && <span>Preview</span>}
      {localPreview && <button ref={usePreview} type="button" className="signature-use-preview" disabled={recoveryGenerate && localPreview.name !== name} onClick={persistPreview}>Use this signature</button>}
      {mode === 'generate' && <button type="button" aria-expanded={editingName} aria-controls={`${id}-name-editor`} onClick={() => { if (!recoveryGenerate) setWorkspace(editingName ? 'idle' : 'editing'); setEditingName(!editingName); }}>Edit name</button>}
    </div>}
    {mode === 'generate' && (editingName || needsName) && <div id={`${id}-name-editor`} className="signature-name-editor"><label htmlFor={`${id}-name`}>Type your name</label><input ref={nameInput} id={`${id}-name`} className="signature-name-input" maxLength={200} value={name} placeholder="Your full name" autoComplete="name" disabled={!ready} onChange={event => queueGenerate(event.target.value)} /></div>}
    {message && <p className="document-error" role="status">{message}{uploadError && <button type="button" onClick={() => assets?.retry()}>Retry signature upload</button>}</p>}
    {(workspace !== 'recovery' || mode === 'draw') && <details className="signature-help"><summary>Signature help</summary><p id={`${id}-help`}>Draw with your pointer, or use arrow keys to move, Enter to start or end a stroke, Backspace to undo and Delete to clear. A visual mark only; no certificate or digital signature.</p></details>}
    </>}
  </section>;
}
