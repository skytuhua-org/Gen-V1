import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Ban, ChevronRight } from 'lucide-react';
import { Modal } from '../../../packages/ui-shell/Modal';
import { Select } from '../../../packages/ui-shell/Select';
import { loadHooks, removeHook, saveHook, setHooksEnabled, testHook, type HookDraft } from './hooks-api.ts';
import { HOOK_EVENTS, type Hook, type HookEvent, type HookRunRecord, type HooksView } from '../../../packages/contracts/hooks.ts';
import { ApiError } from './api.ts';
import { useSettingsDraft } from './settings-drafts';
import './hook-settings.css';

const EVENT_LABELS: Record<HookEvent, string> = { PreToolUse: 'Before tool', PostToolUse: 'After tool', UserPromptSubmit: 'Prompt submitted', Stop: 'Turn ended' };
const MATCHER_EVENTS: readonly HookEvent[] = ['PreToolUse', 'PostToolUse'];
const ON_ERROR_EVENTS: readonly HookEvent[] = ['PreToolUse', 'UserPromptSubmit'];
const draftOf = (hook: Hook): HookDraft => ({ name: hook.name, event: hook.event, matcher: hook.matcher, command: hook.command, timeoutSeconds: hook.timeoutSeconds, onError: hook.onError, enabled: hook.enabled, id: hook.id });
const blankDraft = (): HookDraft => ({ name: '', event: 'PreToolUse', matcher: '', command: '', timeoutSeconds: 30, onError: 'continue', enabled: true });
const sameDraft = (a: HookDraft, b: HookDraft) => a.name === b.name && a.event === b.event && a.matcher === b.matcher && a.command === b.command && a.timeoutSeconds === b.timeoutSeconds && a.onError === b.onError && a.enabled === b.enabled;
const matcherOk = (matcher: string): boolean => { if (!matcher || matcher === '*') return true; try { new RegExp(matcher); return true; } catch { return false; } };
const testLine = (record: HookRunRecord): string => record.outcome === 'timed_out' ? `Timed out after ${Math.round(record.durationMs / 1000)} s` : `Exit ${record.exitCode ?? '—'} · ${record.outcome === 'succeeded' ? 'Succeeded' : record.outcome === 'blocked' ? 'Blocked' : record.outcome === 'cancelled' ? 'Cancelled' : 'Failed'} · ${(record.durationMs / 1000).toFixed(1)} s`;

type SavedHook = HooksView['hooks'][number];
const edited = (card: CardState) => !sameDraft(card.draft, card.saved ? draftOf(card.saved) : blankDraft());
interface CardState { key: string; draft: HookDraft; saved?: SavedHook; open: boolean; test?: HookRunRecord; testing: boolean; saving: boolean; error: string }

/** Holds what is typed; a finished number in range counts at once, anything else settles when the field is left. */
function TimeoutField({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return <input type="number" min={1} max={120} value={text} onChange={event => {
    setText(event.target.value);
    const next = Number(event.target.value);
    if (Number.isInteger(next) && next >= 1 && next <= 120) onChange(next);
  }} onBlur={() => { const next = Math.max(1, Math.min(120, Math.round(Number(text)) || value)); setText(String(next)); onChange(next); }}/>;
}

export function HookSettings() {
  const [view, setView] = useState<HooksView | null>(null);
  const [cards, setCards] = useState<CardState[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<CardState | null>(null);
  const cardKeys = useRef(0);
  const editButtons = useRef(new Map<string, HTMLButtonElement | null>());

  useSettingsDraft(cards.some(edited));
  // A reload brings the saved hooks up to date and leaves unsaved ones as they were typed.
  const refresh = () => loadHooks().then(value => { setView(value); setCards(current => [...value.hooks.map(hook => {
    const card = current.find(item => item.saved?.id === hook.id);
    // The switch follows the saved hook, so only the other fields can be overwritten by the next Save.
    const changed = card?.saved && !sameDraft({ ...draftOf(hook), enabled: card.saved.enabled }, draftOf(card.saved));
    return card && edited(card) ? { ...card, draft: { ...card.draft, enabled: hook.enabled }, saved: hook, ...(changed ? { open: true, error: 'This hook changed elsewhere. Save replaces that change.' } : {}) } : { key: hook.id, draft: draftOf(hook), saved: hook, open: card?.open ?? false, testing: false, saving: false, error: '' };
  }), ...current.filter(card => !card.saved)]); });
  const load = () => { setError(''); void refresh().catch(() => setError('Hooks could not be loaded.')); };
  useEffect(load, []);
  const patch = (key: string, update: Partial<CardState>) => setCards(current => current.map(card => card.key === key ? { ...card, ...update } : card));
  const fail = (cause: unknown) => {
    if (cause instanceof ApiError && cause.code === 'HOOKS_CHANGED') { setError('Hooks changed elsewhere. Reloaded the latest list.'); void refresh().catch(reason => setError(String(reason))); return; }
    setError(cause instanceof ApiError ? cause.message : String(cause));
  };

  const toggleMaster = (enabled: boolean) => {
    if (!view) return;
    setBusy(true); setError('');
    void setHooksEnabled(enabled, view.revision).then(() => refresh()).catch(fail).finally(() => setBusy(false));
  };
  const toggleHook = (card: CardState, enabled: boolean) => {
    if (!view || !card.saved) return;
    const show = (value: boolean) => setCards(current => current.map(item => item.key === card.key ? { ...item, draft: { ...item.draft, enabled: value } } : item));
    setError(''); show(enabled);
    const id = card.saved.id;
    void saveHook({ ...draftOf(card.saved), enabled }, view.revision).then(value => { setView(value); patch(card.key, { saved: value.hooks.find(hook => hook.id === id) }); }).catch(cause => { show(!enabled); fail(cause); });
  };
  const save = (card: CardState) => {
    if (!view) return;
    setError(''); patch(card.key, { saving: true, error: '' });
    void saveHook(card.draft, view.revision).then(value => {
      setView(value);
      const saved = value.hooks.find(hook => hook.id === card.draft.id) ?? value.hooks.find(hook => sameDraft(hook, card.draft));
      setCards(current => current.map(item => item.key === card.key ? { key: saved?.id ?? item.key, draft: saved ? draftOf(saved) : item.draft, saved, open: false, testing: false, saving: false, error: '' } : item));
      if (saved) requestAnimationFrame(() => editButtons.current.get(saved.id)?.focus());
    }).catch(cause => {
      const changed = cause instanceof ApiError && cause.code === 'HOOKS_CHANGED';
      patch(card.key, { saving: false, error: changed ? '' : cause instanceof ApiError ? cause.message : String(cause) });
      if (changed) fail(cause);
    });
  };
  const remove = (card: CardState) => {
    setConfirmRemove(null);
    if (!view || !card.saved) return;
    setError('');
    const index = cards.findIndex(item => item.key === card.key);
    void removeHook(card.saved.id, view.revision).then(() => { setCards(current => current.filter(item => item.key !== card.key)); return refresh(); }).then(() => {
      const next = cards[index + 1]?.saved ?? cards[index - 1]?.saved;
      if (next) requestAnimationFrame(() => editButtons.current.get(next.id)?.focus());
    }).catch(fail);
  };
  const runTest = (card: CardState) => {
    patch(card.key, { testing: true, error: '' });
    void testHook(card.draft).then(record => patch(card.key, { testing: false, test: record })).catch(cause => patch(card.key, { testing: false, error: String(cause) }));
  };
  const addHook = () => {
    const key = `new-${++cardKeys.current}`;
    setCards(current => [...current, { key, draft: blankDraft(), open: true, testing: false, saving: false, error: '' }]);
  };

  const saveDisabled = (card: CardState) => card.saving || !card.draft.command.trim() || !matcherOk(card.draft.matcher) || (card.saved ? sameDraft(card.draft, draftOf(card.saved)) : false);

  return <div className="hook-settings" data-enabled={view?.enabled !== false}>
    <section className="settings-row" data-setting-id="hooks-enabled"><div className="settings-row-copy"><h3>Enable hooks</h3><p>Turn all hooks on or off.</p></div>
      <div className="settings-row-control settings-inline-controls">{view && !view.enabled ? <span className="settings-state" role="status">Hooks are off.</span> : view && view.hooks.length === 0 && cards.every(card => card.saved) && <span className="settings-state">No hooks yet.</span>}{!view && error ? <button type="button" className="secondary" onClick={load}>Try again</button> : <button type="button" className="secondary" disabled={!view} onClick={addHook}>Add hook</button>}<button type="button" role="switch" aria-label="Hooks" aria-checked={view?.enabled ?? false} disabled={!view || busy} className="settings-switch" onClick={() => toggleMaster(!(view?.enabled ?? false))}><span/></button></div></section>
    {error && <p role="status" className="error-text">{error}</p>}
    {cards.length > 0 && <div role="list" className="hook-list" data-setting-id="hooks-list">
      {cards.map(card => {
        const invalidMatcher = !matcherOk(card.draft.matcher);
        return <section role="listitem" key={card.key} className={`hook-card${card.open ? ' open' : ''}`} data-hook-id={card.saved?.id}>
          <header className="hook-card-head">
            <span className="hook-event-pill">{EVENT_LABELS[card.draft.event]}</span>
            <span className="hook-card-name">{card.draft.name || card.draft.command || 'New hook'}</span>
            <button type="button" role="switch" aria-label={`Enable ${card.draft.name || 'hook'}`} aria-checked={card.draft.enabled} disabled={!card.saved || busy} className="settings-switch" onClick={() => toggleHook(card, !card.draft.enabled)}><span/></button>
            <button type="button" className="hook-edit" ref={element => { if (card.saved) editButtons.current.set(card.saved.id, element); }} aria-expanded={card.open} aria-label={card.open ? 'Close hook editor' : `Edit ${card.draft.name || 'hook'}`} onClick={() => patch(card.key, { open: !card.open })}>Edit<ChevronRight size={14} className="hook-chevron" aria-hidden="true"/></button>
          </header>
          {card.open && <div className="hook-card-form">
            <label className="field">Event<Select aria-label="Event" value={card.draft.event} options={HOOK_EVENTS.map(event => ({ value: event, label: EVENT_LABELS[event] }))} onValueChange={event => patch(card.key, { draft: { ...card.draft, event: event as HookEvent } })}/></label>
            <label className="field">Name (optional)<input type="text" maxLength={80} value={card.draft.name} onChange={event => patch(card.key, { draft: { ...card.draft, name: event.target.value } })}/></label>
            {MATCHER_EVENTS.includes(card.draft.event) && <label className="field">Tool matcher<input type="text" placeholder="*" maxLength={200} value={card.draft.matcher} aria-invalid={invalidMatcher} onChange={event => patch(card.key, { draft: { ...card.draft, matcher: event.target.value } })}/>{invalidMatcher && <span className="error-text">Not a valid pattern.</span>}</label>}
            <label className="field hook-command">Command<textarea rows={3} spellCheck={false} maxLength={4000} value={card.draft.command} onChange={event => { event.target.rows = Math.min(8, Math.max(3, event.target.value.split('\n').length)); patch(card.key, { draft: { ...card.draft, command: event.target.value } }); }}/><span className="field-help">Runs on your computer. Only add commands you trust. Gets the event as JSON on standard input.{card.draft.event === 'PreToolUse' || card.draft.event === 'UserPromptSubmit' ? ' Exit 2 to block.' : ''}</span></label>
            <label className="field">Timeout (seconds)<TimeoutField value={card.draft.timeoutSeconds} onChange={timeoutSeconds => patch(card.key, { draft: { ...card.draft, timeoutSeconds } })}/></label>
            {ON_ERROR_EVENTS.includes(card.draft.event) && <label className="field">If it fails<Select aria-label="If it fails" value={card.draft.onError} options={[{ value: 'continue', label: 'Continue' }, { value: 'block', label: 'Block' }]} onValueChange={onError => patch(card.key, { draft: { ...card.draft, onError: onError as Hook['onError'] } })}/></label>}
            {card.error && <p role="alert" className="error-text">{card.error}</p>}
            <div className="hook-card-actions">
              <button type="button" className="secondary" disabled={card.testing || !card.draft.command.trim() || invalidMatcher || view?.enabled === false} aria-busy={card.testing} onClick={() => runTest(card)}>{card.testing ? 'Testing…' : 'Test'}</button>
              {card.saved && <button type="button" className="quiet hook-remove" disabled={card.saving} onClick={() => setConfirmRemove(card)}>Remove</button>}
              <span className="hook-card-spacer"/>
              <button type="button" className="secondary" disabled={card.saving} onClick={() => { if (card.saved) patch(card.key, { open: false, draft: draftOf(card.saved), error: '' }); else setCards(current => current.filter(item => item.key !== card.key)); }}>Cancel</button>
              <button type="button" className="primary" disabled={saveDisabled(card)} onClick={() => save(card)}>{card.saving ? 'Saving…' : 'Save'}</button>
            </div>
            {card.test && <div className="hook-test-result" aria-live="polite">
              <p className={`hook-test-line hook-${card.test.outcome === 'blocked' ? 'warn' : card.test.outcome === 'succeeded' ? 'ok' : 'danger'}`}>{card.test.outcome === 'blocked' ? <Ban size={13} aria-hidden="true"/> : card.test.outcome !== 'succeeded' ? <AlertCircle size={13} aria-hidden="true"/> : null}{testLine(card.test)}{card.test.reason ? ` — ${card.test.reason}` : ''}</p>
              {card.test.stdout && <><span className="hook-output-label">Output</span><pre className="hook-output">{card.test.stdout}</pre></>}
              {card.test.stderr && <><span className="hook-output-label">Errors</span><pre className="hook-output">{card.test.stderr}</pre></>}
              {card.test.ignoredFields.length > 0 && <p className="hook-ignored">Not supported yet: {card.test.ignoredFields.join(', ')}</p>}
            </div>}
          </div>}
        </section>;
      })}
    </div>}
    <Modal open={confirmRemove !== null} title="Remove hook?" onClose={() => setConfirmRemove(null)} className="dialog">
      <p>{confirmRemove?.saved?.name || confirmRemove?.saved?.command.slice(0, 60)}</p>
      <footer className="dialog-actions"><button type="button" className="quiet" onClick={() => setConfirmRemove(null)}>Cancel</button><button type="button" className="primary" onClick={() => { if (confirmRemove) remove(confirmRemove); }}>Remove</button></footer>
    </Modal>
  </div>;
}
