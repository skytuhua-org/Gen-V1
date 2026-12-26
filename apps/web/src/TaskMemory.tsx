import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Check, Plus, Trash2 } from 'lucide-react';
import type { Snapshot, TaskMemory as Note } from '../../../packages/contracts';
import { command } from './api';
import { journalRead, journalWrite, journalCompareAndSwap, journalGeneration } from './journal';
import './task-memory.css';
import {errorMessage} from '../../../packages/ui-shell/format-utils';

type Draft = { key: string; content: string; baseRevision: number };
const MEMORY_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const MEMORY_KEY_CHARS_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
/** Route a save failure to its field: INVALID_MEMORY is shared by key and content validation. */
export function memoryErrorField(cause: unknown, key: string): 'key' | 'content' | null {
  if (!(cause instanceof Error)) return null;
  if ((cause as { code?: unknown }).code !== 'INVALID_MEMORY') return null;
  return MEMORY_KEY_RE.test(key) ? 'content' : 'key';
}
const utf8Bytes=(value:string)=>new TextEncoder().encode(value).length;
export const noteKeyTaken = (key: string, existingKeys: ReadonlySet<string>): boolean => existingKeys.has(key);
export function NoteKeyTaken({ id, noteKey, onEdit }: { id: string; noteKey: string; onEdit: () => void }) {
  return <div className="memory-key-taken"><p id={id} role="alert" className="error-text">A note named “{noteKey}” already exists.</p><button type="button" className="secondary" onClick={onEdit}>Edit existing note</button></div>;
}
export const totalNoteBytes=(notes:{key:string;content:string}[])=>notes.length===0?0:utf8Bytes(JSON.stringify(notes.map(({key,content})=>({key,content}))));
/** Relative age for a saved-note header (static per render — no ticking).
 * Buckets: <60 s "just now"; <60 min "{m}m ago"; <24 h "{h}h ago";
 * <30 d "{d}d ago"; else the note's local-calendar YYYY-MM-DD. */
export function formatNoteAge(iso: string, now: number = Date.now()): string {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const seconds = Math.floor((now - then) / 1000);
  if (seconds < 60) return 'just now'; // future stamps read as fresh, never negative
  const minutes = Math.floor(seconds / 60); if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60); if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24); if (days < 30) return `${days}d ago`;
  const date = new Date(then);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
export function MemoryNote({ note, threadId, fresh = false, expanded = true, entering = false, onExpandedChange, confirmingDelete = false, onArmDelete, onDisarmDelete, onAdded, onForgotten, onDeleted, forgetRef, existingKeys, onEditExisting, contentRef }: { note: Note; threadId: string; fresh?: boolean; expanded?: boolean; entering?: boolean; onExpandedChange?: (value: boolean) => void; confirmingDelete?: boolean; onArmDelete?: () => void; onDisarmDelete?: (announce?: boolean) => void; onAdded?: (key: string) => void; onForgotten?: (key: string) => void; onDeleted?: (key: string) => void; forgetRef?: (node: HTMLButtonElement | null) => void; existingKeys?: ReadonlySet<string>; onEditExisting?: (key: string) => void; contentRef?: (node: HTMLTextAreaElement | null) => void }) {
  const [key, setKey] = useState(note.key), [content, setContent] = useState(note.content), [busy, setBusy] = useState(false), [busyAction, setBusyAction] = useState<null | 'save' | 'delete'>(null), [error, setError] = useState(''), [dirtyUi, setDirtyUi] = useState(false);
  const [keyError, setKeyError] = useState(''), [contentError, setContentError] = useState(''), [keyTaken, setKeyTaken] = useState(false);
  const [recovery, setRecovery] = useState<'pending' | 'failed' | 'ready'>('pending'), [attempt, setAttempt] = useState(0), [conflictOpen, setConflictOpen] = useState(false), [armUseSaved, setArmUseSaved] = useState(false);
  const generation = useRef(''), dirty = useRef(false), baseRevision = useRef(note.revision), draft = useRef<Draft | null>(null), inFlight = useRef<'save' | 'delete' | null>(null), alive = useRef(false), keyInput = useRef<HTMLInputElement>(null), contentInput = useRef<HTMLTextAreaElement>(null), armTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setContentInput = useCallback((node: HTMLTextAreaElement | null) => { contentInput.current = node; contentRef?.(node); }, [contentRef]);
  // dirty stays a ref for async generation guards; dirtyUi mirrors it for rendering.
  const markDirty = (value: boolean) => { dirty.current = value; setDirtyUi(value); };
  const [savedState, setSavedState] = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const trashButton = useRef<HTMLButtonElement>(null), confirmButton = useRef<HTMLButtonElement>(null), confirmGroup = useRef<HTMLDivElement>(null), focusTrash = useRef(false), cancelBlurFrame = useRef<number>(0);
  const [refocusTrash, setRefocusTrash] = useState(false);
  useEffect(() => () => { if (savedTimer.current) clearTimeout(savedTimer.current); if (armTimer.current) clearTimeout(armTimer.current); }, []);
  useEffect(() => {
    if (confirmingDelete) confirmButton.current?.focus();
    else if (focusTrash.current) { focusTrash.current = false; trashButton.current?.focus(); }
  }, [confirmingDelete]);
  useEffect(() => {
    if (refocusTrash && !busy) { setRefocusTrash(false); trashButton.current?.focus(); }
  }, [refocusTrash, busy]);
  const uid = useId(), keyLimitId = `memory-key-limit-${uid}`, contentLimitId = `memory-content-limit-${uid}`, keyErrorId = `memory-key-error-${uid}`, contentErrorId = `memory-content-error-${uid}`, keyTakenId = `memory-key-taken-${uid}`;
  // Minute-granularity tick so a visible relative age ("just now") stays truthful while the surface is open.
  const [, setAgeTick] = useState(0);
  useEffect(() => {
    if (!note.updatedAt || !Number.isFinite(new Date(note.updatedAt).getTime())) return;
    const timer = setInterval(() => setAgeTick(tick => tick + 1), 60000);
    return () => clearInterval(timer);
  }, [note.updatedAt]);
  const contentBytes = utf8Bytes(content), overBytes = contentBytes > 768;
  const clientKeyError = key.length > 64 ? 'Use 64 characters or fewer.' : key && !MEMORY_KEY_CHARS_RE.test(key) ? 'Use letters, digits, periods, underscores, and dashes; start with a letter or digit.' : '';
  const clientContentError = overBytes ? `Shorten this note by ${contentBytes - 768} UTF-8 bytes.` : '';
  const visibleKeyError = keyError || clientKeyError, visibleContentError = contentError || clientContentError;
  const journalKey = `memory-draft:${threadId}:${fresh ? 'create' : 'saved:' + note.key}`;
  useEffect(() => {
    let current = true; alive.current = true; setRecovery('pending');
    void journalRead<Draft | null>(journalKey).then(saved => {
      if (!current) return;
      if (saved && !dirty.current) {
        setKey(saved.key); setContent(saved.content);
        baseRevision.current = Number.isSafeInteger(saved.baseRevision) ? saved.baseRevision : -1;
        generation.current = journalGeneration(journalKey) ?? ''; markDirty(true);
        if (fresh) onExpandedChange?.(true);
      }
      setRecovery('ready');
    }).catch(() => { if (current) setRecovery('failed'); });
    return () => { current = false; alive.current = false; };
  }, [journalKey, attempt, fresh, onExpandedChange]);
  useEffect(() => { if (!dirty.current) { setKey(note.key); setContent(note.content); baseRevision.current = note.revision; } }, [note.key, note.content, note.revision]);
  useEffect(() => { if (fresh && expanded && recovery === 'ready') keyInput.current?.focus(); }, [fresh, expanded, recovery]);
  useEffect(() => { if (fresh && !expanded) { setError(''); setKeyError(''); setContentError(''); setKeyTaken(false); } }, [fresh, expanded]);
  const blocked = recovery !== 'ready';
  const showKeyTaken = Boolean(fresh && keyTaken && existingKeys && noteKeyTaken(key, existingKeys));
  const conflicted = !fresh && dirty.current && note.revision !== baseRevision.current;
  useEffect(() => {
    // A confirmation can never authorize overwriting a different saved revision.
    setArmUseSaved(false);
    if (!conflicted) setConflictOpen(false);
    return () => { if (armTimer.current) { clearTimeout(armTimer.current); armTimer.current = null; } };
  }, [conflicted, note.key, note.revision]);
  const edit = (nextKey: string, nextContent: string) => {
    if (blocked || inFlight.current === 'delete') return;
    if (error) setError('');
    if (nextKey !== key) setKeyError('');
    if (keyTaken && (!existingKeys || !noteKeyTaken(nextKey, existingKeys))) setKeyTaken(false);
    if (nextContent !== content) setContentError('');
    if (fresh && nextKey !== key) baseRevision.current = 0;
    markDirty(true); setKey(nextKey); setContent(nextContent);
    if (nextContent !== content) setSavedState(false);
    draft.current = { key: nextKey, content: nextContent, baseRevision: baseRevision.current };
    const write = journalWrite(journalKey, draft.current);
    generation.current = journalGeneration(journalKey) ?? '';
    const edited = generation.current;
    void write.catch(() => { if (alive.current && generation.current === edited) setError('Draft recovery could not be saved. Save this note before closing.'); });
  };
  const saveDisabled = blocked || busy || savedState || Boolean(clientKeyError || clientContentError) || !content.trim() || !key.trim() || (!fresh && content.trim() === note.content);
  const submit = () => {
    if (saveDisabled) {
      if (!blocked && !inFlight.current) {
        if (clientKeyError) keyInput.current?.focus();
        else if (clientContentError) contentInput.current?.focus();
      }
      return;
    }
    void act();
  };
  const act = async (remove = false) => {
    if (blocked || inFlight.current) return;
    const submitted = generation.current, submittedRevision = baseRevision.current; inFlight.current = remove ? 'delete' : 'save'; setBusy(true); setBusyAction(inFlight.current); setError(''); setKeyError(''); setContentError('');
    let removeAccepted = false;
    try {
      const receipt = await command(remove ? 'memory.delete' : 'memory.save', remove ? { key: note.key, baseRevision: submittedRevision } : { key, content, baseRevision: submittedRevision }, threadId);
      if (remove) { removeAccepted = true; onDeleted?.(note.key); }
      if (submitted) await journalCompareAndSwap(journalKey, submitted, null);
      if (alive.current && generation.current === submitted) { markDirty(false); baseRevision.current = fresh ? 0 : (receipt.result as Note)?.revision ?? note.revision; if (fresh) { const addedKey = key; setKey(''); setContent(''); setKeyTaken(false); onAdded?.(addedKey); onExpandedChange?.(false); } else if (!remove) { const saved = receipt.result as Note; if (saved && typeof saved.content === 'string') setContent(saved.content); } else if (remove) onForgotten?.(note.key); }
      else if (alive.current && !remove && draft.current?.key === key && draft.current.baseRevision === submittedRevision) {
        // Keep later edits, but advance only the basis acknowledged for this same note.
        const saved = receipt.result as Note;
        if (saved?.key === key && saved.threadId === threadId && Number.isSafeInteger(saved.revision) && saved.revision > submittedRevision) {
          const edited = generation.current, retained = { ...draft.current, baseRevision: saved.revision };
          baseRevision.current = saved.revision; draft.current = retained;
          if (await journalCompareAndSwap(journalKey, edited, retained) && alive.current && generation.current === edited) generation.current = journalGeneration(journalKey) ?? '';
        }
      }
      if (!remove && !fresh && alive.current) {
        setSavedState(true);
        if (savedTimer.current) clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => { if (alive.current) setSavedState(false); }, 1600);
      }
    } catch (cause) {
      if (alive.current) {
        const message = errorMessage(cause, 'The note could not be saved. Your draft is retained.');
        const field = remove ? null : memoryErrorField(cause, key);
        if (!remove && fresh && (cause as { code?: unknown }).code === 'STALE_MEMORY' && existingKeys && noteKeyTaken(key, existingKeys)) { setKeyTaken(true); setError(''); setKeyError(''); setContentError(''); }
        else if (field === 'key') { setKeyError(message); keyInput.current?.focus(); }
        else if (field === 'content') { setContentError(message); contentInput.current?.focus(); }
        else setError(message);
        if (remove && !removeAccepted) setRefocusTrash(true);
      }
    }
    finally { inFlight.current = null; if (alive.current) { setBusy(false); setBusyAction(null); } }
  };
  const revertToSaved = () => {
    const version = generation.current;
    markDirty(false); draft.current = null; baseRevision.current = note.revision;
    setKey(note.key); setContent(note.content); setError(''); setKeyError(''); setContentError(''); setSavedState(false); setConflictOpen(false); setArmUseSaved(false);
    if (version) void journalCompareAndSwap(journalKey, version, null).then(cleared => { if (!cleared && alive.current) setError('The saved note is restored, but a newer unsaved draft is kept and may reappear on reload.'); }).catch(() => { if (alive.current) setError('The saved note is restored, but the unsaved draft could not be cleared and may reappear on reload.'); });
    contentInput.current?.focus();
  };
  const useSaved = () => {
    if (!armUseSaved) {
      setArmUseSaved(true);
      if (armTimer.current) clearTimeout(armTimer.current);
      armTimer.current = setTimeout(() => { armTimer.current = null; setArmUseSaved(false); }, 4000);
      return;
    }
    if (armTimer.current) { clearTimeout(armTimer.current); armTimer.current = null; }
    revertToSaved();
  };
  const discard = () => {
    if (blocked || busy || inFlight.current) return;
    const version = generation.current;
    markDirty(false); draft.current = null; baseRevision.current = note.revision;
    setKey(note.key); setContent(note.content); setError(''); setKeyError(''); setContentError(''); setSavedState(false);
    if (version) void journalCompareAndSwap(journalKey, version, null).then(cleared => { if (!cleared && alive.current) setError('The saved note is restored, but a newer unsaved draft is kept and may reappear on reload.'); }).catch(() => { if (alive.current) setError('The saved note is restored, but the unsaved draft could not be cleared and may reappear on reload.'); });
    contentInput.current?.focus();
  };
  const recoveryError = recovery === 'failed' ? <div className="memory-recovery"><p role="status" className="error-text">Draft recovery is unavailable. Retry before editing.</p><button type="button" className="secondary" onClick={() => setAttempt(value => value + 1)}>Retry</button></div> : null;
  if (fresh && !expanded) return <>{recoveryError}{dirtyUi && <button type="button" className="secondary memory-resume" onClick={() => onExpandedChange?.(true)}>Resume unsaved note</button>}</>;
  const editExisting = () => { const target = key; onExpandedChange?.(false); onEditExisting?.(target); };
  const forgetCopy = dirtyUi ? `Forget “${note.key}” and discard unsaved changes?` : `Forget “${note.key}”?`;
  const forgetConfirmationLabel = dirtyUi ? `Confirm forget ${note.key} and discard unsaved changes` : `Confirm forget ${note.key}`;
  return <form className={`memory-note${fresh || entering ? ' memory-note-enter' : ''}`} onSubmit={event => { event.preventDefault(); submit(); }} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); return; } if (fresh && event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); onExpandedChange?.(false); } }}>
    {fresh ? <><label>Note key<input ref={keyInput} aria-label="Note key" required pattern="[a-zA-Z0-9][a-zA-Z0-9_.\-]{0,63}" placeholder="e.g. date-format" value={key} disabled={blocked || inFlight.current === 'delete'} aria-invalid={visibleKeyError || showKeyTaken ? true : undefined} aria-describedby={`${keyLimitId}${visibleKeyError ? ` ${keyErrorId}` : ''}${showKeyTaken ? ` ${keyTakenId}` : ''}`} onChange={e => edit(e.target.value, content)} />{visibleKeyError && <p className="memory-field-error" role="alert" id={keyErrorId}>{visibleKeyError}</p>}<span className={`memory-count${key.length > 64 ? ' is-over' : ''}`} aria-hidden="true">{key.length}/64</span><span className="sr-only" id={keyLimitId}>Maximum 64 characters</span></label>{showKeyTaken && <NoteKeyTaken id={keyTakenId} noteKey={key} onEdit={editExisting} />}</> : <header><strong>{note.key}</strong><small>{note.author === 'agent' ? 'Agent note' : 'Your note'}{note.updatedAt && formatNoteAge(note.updatedAt) ? <> · <span title={note.updatedAt}>{formatNoteAge(note.updatedAt)}</span></> : null}</small></header>}
    <label><span className="memory-field-label">Note content</span><textarea ref={setContentInput} aria-label={fresh ? 'Note content: new thread note' : `Note content: ${note.key}`} required rows={3} disabled={blocked || inFlight.current === 'delete'} placeholder="A decision or constraint to remember…" value={content} aria-invalid={visibleContentError ? true : undefined} aria-describedby={visibleContentError ? `${contentLimitId} ${contentErrorId}` : contentLimitId} onChange={e => edit(key, e.target.value)} />{visibleContentError && <p className="memory-field-error" role="alert" id={contentErrorId}>{visibleContentError}</p>}<span className={`memory-count${contentBytes > 768 ? ' is-over' : ''}`} aria-hidden="true">{contentBytes}/768 bytes</span><span className="sr-only" id={contentLimitId}>Maximum 768 UTF-8 bytes</span></label>
    {fresh ? <div className="memory-recovery-slot">
      {recovery === 'pending' ? <p className="memory-recovery muted" role="status">Checking for a recovered draft…</p> : recoveryError}
    </div> : recoveryError}
    {error && <p role="alert" className="error-text">{error}</p>}
    {conflicted && <div className="memory-conflict" role="status" aria-live="polite"><details open={conflictOpen} onToggle={event => setConflictOpen(event.currentTarget.open)}><summary>A newer saved note is available</summary><p>{note.content}</p><button type="button" className="secondary" style={armUseSaved ? { color: 'var(--danger)' } : undefined} disabled={blocked || busy} onClick={useSaved}>{armUseSaved ? 'Discard my edits and use saved note' : 'Use saved note'}</button></details></div>}
    <footer>{!fresh && dirtyUi && <button type="button" className="secondary" aria-label={`Discard unsaved changes to ${note.key}`} title="Revert to saved" disabled={blocked || busy} onClick={discard}>Discard changes</button>}{!fresh && (confirmingDelete
      ? <div className="memory-delete-actions" onBlur={() => { const frame = requestAnimationFrame(() => { const group = confirmGroup.current; if (!group || !group.isConnected) return; const active = document.activeElement; if (!group.contains(active) && active && active !== document.body) onDisarmDelete?.(); }); cancelBlurFrame.current = frame; }} ref={confirmGroup}><button type="button" className="memory-delete-confirm" ref={confirmButton} aria-label={forgetConfirmationLabel} disabled={blocked || busy} onClick={() => { onDisarmDelete?.(); void act(true); }} onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); focusTrash.current = true; onDisarmDelete?.(true); } }}>{forgetCopy}</button><button type="button" className="secondary memory-delete-cancel" disabled={blocked || busy} onClick={() => { focusTrash.current = true; onDisarmDelete?.(true); }} onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); focusTrash.current = true; onDisarmDelete?.(true); } }}>Cancel</button></div>
      : <button type="button" className="icon-button" ref={node => { trashButton.current = node; forgetRef?.(node); }} aria-busy={busyAction === 'delete' || undefined} aria-label={busyAction === 'delete' ? `Deleting ${note.key}` : `Forget ${note.key}`} disabled={blocked || busy} onClick={() => onArmDelete?.()}><Trash2 size={14} /></button>)}{!fresh && <span role="status" aria-live="polite" className="sr-only">{savedState ? `Note “${note.key}” saved` : ''}</span>}{fresh && <button type="button" className="secondary" onClick={() => onExpandedChange?.(false)}>Cancel</button>}<button className={savedState ? 'secondary memory-saved' : 'secondary'} disabled={saveDisabled}>{busy ? (busyAction === 'delete' ? 'Deleting…' : fresh ? 'Adding…' : 'Saving…') : savedState ? <><Check size={14} aria-hidden="true" /> Saved</> : fresh ? 'Add note' : 'Save note'}</button></footer>
  </form>;
}
export function TaskMemory({ snapshot, threadId, loading = false, error = '', onRetry }: { snapshot: Snapshot; threadId?: string; loading?: boolean; error?: string; onRetry?: () => void }) {
  const [addingThread, setAddingThread] = useState<string>();
  const [confirmingDeleteKey, setConfirmingDeleteKey] = useState<string | null>(null);
  const [announced, setAnnounced] = useState('');
  const [focusRequest, setFocusRequest] = useState(0);
  const [enteringKeys, setEnteringKeys] = useState<ReadonlySet<string>>(new Set());
  const enteringTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const view = useMemo(() => ({ threadId }), [threadId]), currentView = useRef<typeof view | null>(null);
  // A removed row may acknowledge later; only its committed thread view may hand off focus.
  useLayoutEffect(() => { currentView.current = view; return () => { if (currentView.current === view) currentView.current = null; }; }, [view]);
  const addButton = useRef<HTMLButtonElement>(null);
  const noteRefs = useRef(new Map<string, HTMLTextAreaElement>());
  const forgetButtons = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocus = useRef<{ thread: string; deletedKey: string; candidates: string[] } | null>(null);
  const setExpanded = useCallback((value: boolean) => { setAddingThread(value ? threadId : undefined); if (value) setAnnounced(''); if (!value) addButton.current?.focus(); }, [threadId]);
  useEffect(() => {
    const timers = enteringTimers.current;
    return () => { for (const timer of timers.values()) clearTimeout(timer); timers.clear(); };
  }, []);
  useLayoutEffect(() => {
    for (const timer of enteringTimers.current.values()) clearTimeout(timer);
    enteringTimers.current.clear();
    setEnteringKeys(current => current.size ? new Set() : current);
  }, [threadId]);
  const noteAdded = useCallback((key: string) => {
    setAnnounced(`Note “${key}” added.`);
    setEnteringKeys(current => new Set(current).add(key));
    const existing = enteringTimers.current.get(key);
    if (existing) clearTimeout(existing);
    enteringTimers.current.set(key, setTimeout(() => {
      enteringTimers.current.delete(key);
      setEnteringKeys(current => {
        if (!current.has(key)) return current;
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }, 180));
  }, []);
  const adding = Boolean(threadId && addingThread === threadId);
  const notes = (snapshot.memory ?? []).filter(note => note.threadId === threadId);
  const existingKeys = new Set(notes.map(note => note.key));
  const editExisting = useCallback((key: string) => {
    const target = noteRefs.current.get(key);
    target?.scrollIntoView({ block: 'center' });
    target?.focus();
  }, []);
  const registerNote = useCallback((key: string) => (node: HTMLTextAreaElement | null) => { if (node) noteRefs.current.set(key, node); else noteRefs.current.delete(key); }, []);
  const deleted = (key: string) => { if (currentView.current !== view) return; const order = notes.map(item => item.key); const index = order.indexOf(key); if (index < 0) return; pendingFocus.current = { thread: threadId ?? '', deletedKey: key, candidates: [order[index + 1], order[index - 1], 'add'].filter((item): item is string => Boolean(item)) }; setFocusRequest(value => value + 1); };
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    if (pending.thread !== threadId) { pendingFocus.current = null; return; }
    if (notes.some(item => item.key === pending.deletedKey)) return;
    let target: HTMLButtonElement | null = null;
    for (const candidate of pending.candidates) { target = candidate === 'add' ? addButton.current : forgetButtons.current.get(candidate) ?? null; if (target) break; }
    if (target) {
      let current = true;
      const frame = requestAnimationFrame(() => {
        if (!current || pendingFocus.current !== pending || !target?.isConnected) return;
        pendingFocus.current = null; target.focus();
      });
      return () => { current = false; cancelAnimationFrame(frame); };
    }
  }, [notes, threadId, focusRequest]);
  useEffect(() => {
    if (!confirmingDeleteKey) return;
    if (!(snapshot.memory ?? []).some(note => note.threadId === threadId && note.key === confirmingDeleteKey)) { setConfirmingDeleteKey(null); return; }
    const timer = setTimeout(() => { const key = confirmingDeleteKey; const active = document.activeElement; const inside = active instanceof HTMLElement && Boolean(active.closest('.memory-delete-actions')); setConfirmingDeleteKey(null); setAnnounced('Forget cancelled; the note is unchanged.'); if (inside) requestAnimationFrame(() => { forgetButtons.current.get(key)?.focus(); }); }, 5000);
    return () => clearTimeout(timer);
  }, [confirmingDeleteKey, snapshot.memory, threadId]);
  const totalBytes = totalNoteBytes(notes);
  const storageFull = totalBytes >= 4096, addDisabled = !threadId || notes.length >= 12 || storageFull;
  return <section className="task-memory" aria-label="Thread memory" aria-busy={loading || undefined}><span role="status" aria-live="polite" className="sr-only">{announced}</span><header><BookOpen size={16} /><h2>Thread memory</h2>{threadId && <span>{notes.length}/12 · <span title="Total storage used across this thread's notes (4096 bytes max)">{totalBytes}/4096 bytes</span></span>}<button ref={addButton} className="icon-button" aria-label="Add memory note" aria-expanded={adding} disabled={addDisabled} title={!threadId ? 'Choose a conversation first' : undefined} aria-describedby={totalBytes >= 4096 ? 'memory-byte-limit-note' : notes.length >= 12 ? 'memory-count-limit-note' : !threadId ? 'memory-add-disabled-hint' : undefined} onClick={() => setExpanded(!adding)}><Plus size={15} /></button></header>{loading && <p className="panel-note" role="status">Loading notes…</p>}{error && <div className="changes-error-banner" role="alert"><p className="error-text">{error}</p>{onRetry && <button type="button" onClick={onRetry}>Retry</button>}</div>}{!threadId && <span className="sr-only" id="memory-add-disabled-hint">Choose a conversation first</span>}{(notes.length >= 12 || totalBytes >= 4096) && <p className="memory-limit-note" id={totalBytes >= 4096 ? 'memory-byte-limit-note' : 'memory-count-limit-note'}>{totalBytes >= 4096 ? 'Thread notes are full. Remove or shorten a note to add another.' : '12 notes saved. Remove a note to add another.'}</p>}{threadId && !loading && !error && !notes.length && !adding && <div className="memory-empty"><BookOpen size={18} aria-hidden="true" /><strong>Nothing remembered yet.</strong><p id="memory-empty-explainer">Save one durable decision for this thread. The agent sees saved notes in future requests.</p><button type="button" className="secondary" aria-describedby="memory-empty-explainer" onClick={() => setExpanded(true)}>Add note</button></div>}{threadId && notes.map(note => <MemoryNote key={`${threadId}:saved:${note.key}`} note={note} threadId={threadId} entering={enteringKeys.has(note.key)} confirmingDelete={confirmingDeleteKey === note.key} onArmDelete={() => setConfirmingDeleteKey(note.key)} onDisarmDelete={(announce) => { setConfirmingDeleteKey(null); if (announce) setAnnounced('Forget cancelled; the note is unchanged.'); }} onForgotten={key => setAnnounced(`Note “${key}” forgotten.`)} onDeleted={deleted} forgetRef={node => { if (node) forgetButtons.current.set(note.key, node); else forgetButtons.current.delete(note.key); }} contentRef={registerNote(note.key)} />)}{threadId && <MemoryNote key={`${threadId}:create`} fresh expanded={adding} existingKeys={existingKeys} onEditExisting={editExisting} onExpandedChange={setExpanded} onAdded={noteAdded} threadId={threadId} note={{ id: '', threadId, key: '', content: '', revision: 0, author: 'user', updatedAt: '' }} />}</section>;
}
