import {useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref, type RefObject} from 'react';
import {Bot, LoaderCircle, Search, X} from 'lucide-react';
import {Popover} from '../../../packages/ui-shell/Popover';
import {isComposing} from '../../../packages/ui-shell/list-navigation';
import {workareaBoundary} from './popover-boundary';
import type {SkillCatalogEntry, SkillCatalogPage} from '../../../packages/contracts/skill-catalog';
import {builtinOptions, commandPaletteHeight, commandToken, replaceCommandToken, type BuiltinCommand, type ChatCommand, type CommandMode, type CommandToken, type SkillBinding} from './composer-commands';
import {getSkillCatalog, mergeSkillCatalogPages} from './skill-catalog-api';
import './composer-commands.css';
import {ErrorState} from '../../../packages/ui-shell/Feedback';
import {errorMessage} from '../../../packages/ui-shell/format-utils';

export interface ComposerCommandsHandle {keyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean}
interface Props {
  ref?: Ref<ComposerCommandsHandle>; input: RefObject<HTMLTextAreaElement | null>; draft: string;
  threadId?: string; projectId?: string; disabled?: boolean;
  mode?: CommandMode;
  onDraft(text: string): void;
  onModel(): void | Promise<void>;
  /** Absent when the mode of this chat is fixed. */
  onMode?(mode: 'plan' | 'build'): void | Promise<void>;
  /** What this chat can do now, and how to do it. */
  chat?: readonly ChatCommand[]; onChat?(command: ChatCommand): void | Promise<void>;
  skills: readonly SkillBinding[]; onSkill(entry: SkillCatalogEntry, binding: SkillBinding): void | Promise<void>;
}
type Option = {id: string; builtin: BuiltinCommand} | {id: string; skill: SkillCatalogEntry};
const selectableSkill = (item: SkillCatalogEntry, bindings: readonly SkillBinding[]) => item.availability.status === 'available' && item.ref !== null && item.ref.scope.kind === 'personal' && !bindings.some(binding => binding.ref.skillId === item.id) && bindings.length < 8;
const available = (option: Option, bindings: readonly SkillBinding[]) => 'builtin' in option || selectableSkill(option.skill, bindings);
const availabilityLabel = {disabled: 'Disabled', disconnected: 'Disconnected', unsupported: 'Unavailable', denied: 'No access', changed: 'Changed', limit: 'Limit reached', invalid: 'Unavailable', missing: 'Not installed'};
const reason = (item: SkillCatalogEntry, bindings: readonly SkillBinding[]) => bindings.some(binding => binding.ref.skillId === item.id) ? 'Selected' : item.availability.status === 'unavailable' ? availabilityLabel[item.availability.reason] : item.ref === null || item.ref.scope.kind !== 'personal' ? 'Unavailable' : bindings.length >= 8 ? 'Limit reached' : '';

export function displayPage(captured: {page: SkillCatalogPage} | null): SkillCatalogPage | null {
  return captured?.page ?? null;
}

/** Personal available catalog entries can be bound to the outgoing message. */
export function ComposerCommands({ref, input, draft, threadId, projectId, disabled = false, mode, onDraft, onModel, onMode, chat, onChat, skills, onSkill}: Props) {
  const id = useId(), content = useRef<HTMLDivElement>(null), request = useRef(0), loadingMore = useRef(false);
  const [position, setPosition] = useState({caret: 0, end: 0, focused: false, composing: false});
  const [dismissed, setDismissed] = useState(''), [closedAt, setClosedAt] = useState(''), [captured, setCaptured] = useState<{owner: string; query: string; page: SkillCatalogPage} | null>(null), [loading, setLoading] = useState(false), [error, setError] = useState(''), [active, setActive] = useState('model'), [reload, setReload] = useState(0);
  const token = position.focused && !position.composing && !disabled ? commandToken(draft, position.caret, position.end) : null;
  // Sticky dismissal (Escape, choosing an option) keys on the token's identity:
  // editing inside the same token keeps it closed; a new token start reopens it.
  const keyFor = (current: CommandToken | null) => current ? `${threadId ?? ''}:${projectId ?? ''}:${current.start}` : '';
  const tokenKey = keyFor(token);
  // The transient outside-dismissal keys on the token's contents, so any edit —
  // including deleting and retyping a slash at the same position — reopens it.
  const editKey = token ? `${tokenKey}:${token.end}:${token.query}` : '';
  const open = Boolean(token && tokenKey !== dismissed && editKey !== closedAt), query = token?.query.replace(/^skill:/i, '') ?? '';
  // An outside dismissal is consumed by the first edit diverging from the
  // dismissed contents: once the palette could reopen, restoring the original
  // text must not re-close it.
  useEffect(() => {setClosedAt(previous => previous && previous !== editKey ? '' : previous);}, [editKey]);

  const catalogOwner = JSON.stringify([threadId, projectId]);
  const page = displayPage(open && captured?.owner === catalogOwner ? captured : null);
  const stale = Boolean(page && captured?.query !== query);
  const canLoadMore = Boolean(page?.nextCursor && !stale && !loading);
  const unavailableSources = page?.sources.filter(source => source.availability.status === 'unavailable' && source.availability.reason !== 'disconnected') ?? [];
  const options: Option[] = [...(token?.query.toLowerCase().startsWith('skill:') ? [] : builtinOptions(query, mode, chat).filter(item => onMode || item.id !== 'plan' && item.id !== 'build').map(builtin => ({id: builtin.id, builtin}))), ...(page?.skills ?? []).map(skill => ({id: skill.id, skill}))];
  const selected = options.find(option => option.id === active && available(option, skills)) ?? options.find(option => available(option, skills));
  const close = () => setDismissed(tokenKey);
  // The dismissal keys on the token's start; read the live DOM here because a
  // caret update can render before `draft` catches up, and the transient
  // null-token key would otherwise clear the dismissal mid-keystroke.
  // A non-collapsed selection also yields a null token, so fall back to the
  // selection start: selecting inside the dismissed token must not clear it.
  useEffect(() => {
    setDismissed(previous => {
      if (!previous) return previous;
      const element = input.current, live = element ? (commandToken(element.value, element.selectionStart, element.selectionEnd) ?? commandToken(element.value, element.selectionStart)) : null;
      return previous !== keyFor(live) ? '' : previous;
    });
  }, [tokenKey, input, threadId, projectId]);
  // Not a layout effect: the text box comes later in the tree, so its ref is still empty then.
  useEffect(() => {
    const element = input.current; if (!element) return;
    // Invalidation must run in the native listener, not only in a keyed effect:
    // when caret leaps out and back within one render batch (Home then End in
    // quick succession), the intermediate commit can be skipped, and an effect
    // would never observe the exit. Functional updates still execute in order.
    const invalidate = () => {
      // Snapshot this event's selection before React can defer the updater.
      const live = commandToken(element.value, element.selectionStart, element.selectionEnd) ?? commandToken(element.value, element.selectionStart);
      const key = keyFor(live);
      setDismissed(previous => previous && previous !== key ? '' : previous);
    };
    const track = () => setPosition(previous => {
      const next = {...previous, caret: element.selectionStart, end: element.selectionEnd, focused: element.ownerDocument.activeElement === element};
      return Object.keys(next).every(key => next[key as keyof typeof next] === previous[key as keyof typeof next]) ? previous : next;
    });
    const update = () => {invalidate(); track();};
    const start = () => setPosition(previous => ({...previous, composing: true}));
    const finish = () => {setPosition(previous => ({...previous, composing: false})); update();};
    // On refocus, re-dismiss only when the caret is already inside a token:
    // keep the dismissal when it is the same token, drop it for a different
    // token so that one can open. Outside any token there is nothing to open,
    // so the dismissal is preserved for the next edit in place.
    // Invalidation is skipped here: at focus time the browser has not yet
    // restored the selection, which transiently reads as caret zero.
    const focus = () => {
      const key = keyFor(commandToken(element.value, element.selectionStart, element.selectionEnd));
      setDismissed(previous => key && key !== previous ? '' : previous); setClosedAt(''); track();
    };
    for (const name of ['select', 'click', 'keyup']) element.addEventListener(name, update);
    // The new caret waits for the new draft: against the old text it would close the menu for a moment.
    element.addEventListener('input', invalidate);
    element.addEventListener('focus', focus);
    element.addEventListener('compositionstart', start); element.addEventListener('compositionend', finish); update();
    return () => {for (const name of ['select', 'click', 'keyup']) element.removeEventListener(name, update); element.removeEventListener('input', invalidate); element.removeEventListener('focus', focus); element.removeEventListener('compositionstart', start); element.removeEventListener('compositionend', finish);};
  }, [input, threadId, projectId]);
  useLayoutEffect(() => {const element = input.current; if (element) setPosition(previous => ({...previous, caret: element.selectionStart, end: element.selectionEnd, focused: element.ownerDocument.activeElement === element}));}, [draft, input]);
  useEffect(() => {
    const generation = ++request.current, controller = new AbortController(); loadingMore.current = false; setError('');
    if (!open) {setCaptured(null); setLoading(false); return () => controller.abort();}
    setLoading(true);
    const timer = window.setTimeout(() => {void getSkillCatalog({query, limit: 50, ...(threadId ? {threadId} : {}), ...(projectId ? {projectId} : {})}, controller.signal).then(value => {
      if (generation === request.current && !controller.signal.aborted) {setCaptured({owner: catalogOwner, query, page: value}); setLoading(false);}
    }).catch(cause => {if (generation === request.current && !controller.signal.aborted) {setError(errorMessage(cause, 'Skills unavailable.')); setLoading(false);}});}, 150);
    return () => {controller.abort(); window.clearTimeout(timer); request.current++;};
  }, [open, query, threadId, projectId, reload]);
  const loadMore = async () => {
    if (!page?.nextCursor || !canLoadMore || loadingMore.current) return;
    loadingMore.current = true; setLoading(true); setError(''); const generation = request.current;
    try {
      const next = await getSkillCatalog({query, limit: 50, cursor: page.nextCursor, ...(threadId ? {threadId} : {}), ...(projectId ? {projectId} : {})});
      if (generation === request.current) setCaptured({owner: catalogOwner, query, page: mergeSkillCatalogPages(page, next)});
    } catch (cause) {if (generation === request.current) setError(errorMessage(cause, 'More skills unavailable.'));}
    finally {if (generation === request.current) {loadingMore.current = false; setLoading(false);}}
  };
  const choose = async (option: Option) => {
    const element = input.current;
    if (!element || disabled || !available(option, skills)) return;
    const current = commandToken(element.value, element.selectionStart, element.selectionEnd); if (!current) return;
    setError('');
    try {
      if (element.value !== draft) return;
      const replacement = replaceCommandToken(element.value, current); onDraft(replacement.text);
      await new Promise<void>(resolve => requestAnimationFrame(() => {if (element.isConnected) {element.focus(); element.setSelectionRange(replacement.caret, replacement.caret);} resolve();}));
      if ('skill' in option) await onSkill(option.skill, {id: crypto.randomUUID(), name: option.skill.name, source: page?.sources.find(source => source.id === option.skill.sourceId)?.label ?? option.skill.sourceId, ref: option.skill.ref!}); else if (option.builtin.id === 'model') await onModel(); else if (option.builtin.id === 'plan' || option.builtin.id === 'build') await onMode?.(option.builtin.id); else await onChat?.(option.builtin.id);
    } catch (cause) {setError(errorMessage(cause, 'The command could not finish.'));}
  };
  useImperativeHandle(ref, () => ({keyDown(event) {
    if (!open || isComposing(event)) return false;
    if (event.key === 'Escape' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {event.preventDefault(); event.stopPropagation(); close(); return true;}
    if (['ArrowUp', 'ArrowDown'].includes(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault(); const selectable = options.filter(option => available(option, skills)), index = selectable.findIndex(option => option.id === selected?.id);
      if (selectable.length) setActive(selectable[(index + (event.key === 'ArrowDown' ? 1 : -1) + selectable.length) % selectable.length].id);
      if (event.key === 'ArrowDown' && index === selectable.length - 1 && page?.nextCursor) void loadMore();
      return true;
    }
    if (['Home', 'End', 'PageUp', 'PageDown'].includes(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.shiftKey) return false;
      if (event.key === 'End' && canLoadMore) {event.preventDefault(); void loadMore(); return true;}
      const selectable = options.filter(option => available(option, skills)); if (!selectable.length) return false;
      event.preventDefault();
      const index = selectable.findIndex(option => option.id === selected?.id);
      if (event.key === 'Home') setActive(selectable[0]!.id);
      else if (event.key === 'End') setActive(selectable[selectable.length - 1]!.id);
      else {
        const rows = Math.max(1, Math.floor((content.current?.querySelector('.composer-command-list')?.clientHeight ?? 168) / 42));
        const next = event.key === 'PageDown' ? Math.min(selectable.length - 1, index + rows) : Math.max(0, index - rows);
        setActive(selectable[next]!.id);
        if (event.key === 'PageDown' && next === selectable.length - 1 && page?.nextCursor) void loadMore();
      }
      return true;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (selected) {event.preventDefault(); void choose(selected); return true;}
      if (event.key === 'Enter' && error && !selected) {event.preventDefault(); setReload(value => value + 1); return true;}
      if (event.key === 'Enter') {event.preventDefault(); if (!options.length) close(); return true;}
    }
    return false;
  }}));
  useEffect(() => {
    if (open && selected) content.current?.ownerDocument.getElementById(id + '-' + selected.id)?.scrollIntoView({block: 'nearest'});
    const element = input.current; if (!element) return;
    if (!open) return;
    element.setAttribute('aria-haspopup', 'listbox');
    element.setAttribute('aria-controls', id); element.setAttribute('aria-autocomplete', 'list');
    if (selected) element.setAttribute('aria-activedescendant', id + '-' + selected.id); else element.removeAttribute('aria-activedescendant');
    return () => {element.removeAttribute('aria-haspopup'); element.removeAttribute('aria-controls'); element.removeAttribute('aria-autocomplete'); element.removeAttribute('aria-activedescendant');};
  }, [open, selected?.id, id, input]);
  const paletteHeight = commandPaletteHeight({options: options.length, loading, error: Boolean(error), skillStatus: Boolean(page?.skills.length), unavailableSources: unavailableSources.length, nextCursor: Boolean(page?.nextCursor)});
  return <>
    <Popover anchor={input} contentRef={content} open={open} getBoundary={()=>workareaBoundary(input.current)} width={600} height={paletteHeight} preferredSide="above" align="start" onDismiss={() => setClosedAt(editKey)} className="composer-command-popover" data-popover-motion>
      <div id={id} role="listbox" aria-label="Commands and skills" className="composer-command-list" aria-busy={loading || undefined} data-stale={stale && loading || undefined} onScroll={event => {const list = event.currentTarget; if (list.scrollHeight - list.scrollTop - list.clientHeight < 80) void loadMore();}}>
        {options.map(option => <div key={option.id} id={id + '-' + option.id} role="option" aria-selected={selected?.id === option.id} aria-disabled={!available(option, skills)} className="composer-command-option" onPointerMove={() => {if (available(option, skills)) setActive(option.id);}} onPointerDown={event => event.preventDefault()} onClick={() => void choose(option)}>
          {'builtin' in option ? <><span className="composer-command-name">/{option.builtin.id}</span><span className="composer-command-description">{option.builtin.description}</span></> : <><span className="composer-command-name">/skill:{option.skill.name}</span><span className="composer-command-description" title={option.skill.description}>{reason(option.skill, skills) || option.skill.description}</span><span className="composer-command-source">{page?.sources.find(source => source.id === option.skill.sourceId)?.label}</span></>}
        </div>)}
      </div>
      {loading && <div role="status" className="composer-command-status"><LoaderCircle size={13} className="spinning"/>Loading skills…</div>}
      {error ? <ErrorState className="composer-command-status" message={error} retryLabel="Reload" onRetry={() => {setReload(value => value + 1);}}/> : !loading && !options.length && <div role="status" className="composer-command-status"><Search size={14}/>No commands or skills found</div>}
      {Boolean(unavailableSources.length) && <div role="status" aria-label="Unavailable skill sources" className="composer-command-unavailable"><div className="composer-command-unavailable-heading">Skill sources unavailable</div>{unavailableSources.map(source => <div key={source.id}><span>{source.label}</span><span>{source.availability.status === 'unavailable' ? availabilityLabel[source.availability.reason] : ''}</span></div>)}</div>}
      {page?.nextCursor && <button type="button" className="composer-command-more" disabled={!canLoadMore} onPointerDown={event => event.preventDefault()} onClick={() => void loadMore()}>Load more skills</button>}
      <div className="composer-command-hint" aria-hidden="true">
        {error ? <span>{selected ? '↑↓ Navigate · Enter Tab Select · Esc Close' : 'Enter Retry · Esc Close'}</span> : options.length ? <span>↑↓ PgUp PgDn Navigate · Enter Tab Select · {canLoadMore && 'End Load more · '}Esc Close</span> : <span>Esc Close</span>}
      </div>
    </Popover>
    {!open && error && <div role="status" className="composer-command-error">{error}<button type="button" aria-label="Dismiss command error" onClick={() => setError('')}><X size={13}/></button></div>}
  </>;
}
export function ComposerSkillBindings({bindings, onRemove, disabled = false, retry = false}: {bindings: readonly SkillBinding[]; onRemove(id: string): void; disabled?: boolean; retry?: boolean}) {
  if (!bindings.length && !retry) return null;
  return <>
    {retry && <p role="status" className="composer-command-status">Retry sends your earlier message. What you changed since then stays in the box.</p>}
    {Boolean(bindings.length) && <div role="group" aria-label="Selected skills" className="composer-skill-bindings">{bindings.map(binding => <span className="composer-skill-chip" key={binding.id}><Bot size={13} aria-hidden="true"/><span title={binding.source}>{binding.name}</span><button type="button" aria-label={`Remove skill ${binding.name}`} disabled={disabled} onClick={() => onRemove(binding.id)}><X size={12}/></button></span>)}</div>}
  </>;
}
