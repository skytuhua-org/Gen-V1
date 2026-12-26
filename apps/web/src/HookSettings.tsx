import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Ban, ChevronRight, Plus, ShieldAlert } from 'lucide-react';
import { Modal } from '../../../packages/ui-shell/Modal';
import { Select } from '../../../packages/ui-shell/Select';
import { HOOK_EVENTS, type Hook, type HookEvent, type HookRunRecord, type HooksView } from '../../../packages/contracts/hooks.ts';
import { ApiError } from './api.ts';
import { loadHooks, removeHook, saveHook, setHooksEnabled, testHook, type HookDraft } from './hooks-api.ts';
import './hook-settings.css';

const EVENT_LABELS: Record<HookEvent, string> = {
  PreToolUse: 'Before tool',
  PostToolUse: 'After tool',
  UserPromptSubmit: 'Prompt submitted',
  Stop: 'Turn ended',
};
const MATCHER_EVENTS: readonly HookEvent[] = ['PreToolUse', 'PostToolUse'];
const ON_ERROR_EVENTS: readonly HookEvent[] = ['PreToolUse', 'UserPromptSubmit'];
const draftOf = (hook: Hook): HookDraft => ({
  name: hook.name,
  event: hook.event,
  matcher: hook.matcher,
  command: hook.command,
  timeoutSeconds: hook.timeoutSeconds,
  onError: hook.onError,
  enabled: hook.enabled,
  id: hook.id,
});
const blankDraft = (): HookDraft => ({
  name: '',
  event: 'PreToolUse',
  matcher: '',
  command: '',
  timeoutSeconds: 30,
  onError: 'continue',
  enabled: true,
});
const sameDraft = (a: HookDraft, b: HookDraft) =>
  a.name === b.name
  && a.event === b.event
  && a.matcher === b.matcher
  && a.command === b.command
  && a.timeoutSeconds === b.timeoutSeconds
  && a.onError === b.onError
  && a.enabled === b.enabled;
const matcherOk = (matcher: string): boolean => {
  if (!matcher || matcher === '*') return true;
  try { new RegExp(matcher); return true; } catch { return false; }
};
const testLine = (record: HookRunRecord): string =>
  record.outcome === 'timed_out'
    ? `Timed out after ${Math.round(record.durationMs / 1000)} s`
    : `Exit ${record.exitCode ?? '—'} · ${record.outcome === 'succeeded' ? 'Succeeded' : record.outcome === 'blocked' ? 'Blocked' : record.outcome === 'cancelled' ? 'Cancelled' : 'Failed'} · ${(record.durationMs / 1000).toFixed(1)} s`;

type SavedHook = HooksView['hooks'][number];
interface CardState {
  key: string;
  draft: HookDraft;
  saved?: SavedHook;
  open: boolean;
  test?: HookRunRecord;
  testing: boolean;
  saving: boolean;
  error: string;
}

export function HookSettings() {
  const [view, setView] = useState<HooksView | null>(null);
  const [cards, setCards] = useState<CardState[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<CardState | null>(null);
  const cardKeys = useRef(0);
  const editButtons = useRef(new Map<string, HTMLButtonElement | null>());

  useEffect(() => {
    let alive = true;
    loadHooks()
      .then(value => {
        if (!alive) return;
        setView(value);
        setCards(value.hooks.map(hook => ({ key: hook.id, draft: draftOf(hook), saved: hook, open: false, testing: false, saving: false, error: '' })));
      })
      .catch(cause => { if (alive) setError(String(cause)); });
    return () => { alive = false; };
  }, []);

  const refresh = () =>
    loadHooks().then(value => {
      setView(value);
      setCards(current =>
        value.hooks.map(hook => {
          const open = current.find(card => card.saved?.id === hook.id && card.open && sameDraft(card.draft, draftOf(hook)));
          return { key: hook.id, draft: draftOf(hook), saved: hook, open: Boolean(open), testing: false, saving: false, error: '' };
        }),
      );
    });

  const patch = (key: string, update: Partial<CardState>) =>
    setCards(current => current.map(card => (card.key === key ? { ...card, ...update } : card)));

  const fail = (cause: unknown) => {
    if (cause instanceof ApiError && cause.code === 'HOOKS_CHANGED') {
      setError('Hooks changed elsewhere. Reloaded the latest list.');
      void refresh().catch(reason => setError(String(reason)));
      return;
    }
    setError(cause instanceof ApiError ? cause.message : String(cause));
  };

  const toggleMaster = (enabled: boolean) => {
    if (!view) return;
    setBusy(true);
    void setHooksEnabled(enabled, view.revision).then(() => refresh()).catch(fail).finally(() => setBusy(false));
  };

  const toggleHook = (card: CardState, enabled: boolean) => {
    if (!view || !card.saved) return;
    patch(card.key, { draft: { ...card.draft, enabled } });
    void saveHook({ ...draftOf(card.saved), enabled }, view.revision).then(setView).catch(fail);
  };

  const save = (card: CardState) => {
    if (!view) return;
    patch(card.key, { saving: true, error: '' });
    void saveHook(card.draft, view.revision)
      .then(value => {
        setView(value);
        const saved = value.hooks.find(hook => hook.id === card.draft.id) ?? value.hooks.find(hook => sameDraft(hook, card.draft));
        setCards(current => current.map(item => (item.key === card.key
          ? { key: saved?.id ?? item.key, draft: saved ? draftOf(saved) : item.draft, saved, open: false, testing: false, saving: false, error: '' }
          : item)));
        if (saved) requestAnimationFrame(() => editButtons.current.get(saved.id)?.focus());
      })
      .catch(cause => {
        patch(card.key, { saving: false, error: cause instanceof ApiError ? cause.message : String(cause) });
        fail(cause);
      });
  };

  const remove = (card: CardState) => {
    if (!view || !card.saved) return;
    const index = cards.findIndex(item => item.key === card.key);
    setConfirmRemove(null);
    void removeHook(card.saved.id, view.revision)
      .then(() => refresh())
      .then(() => {
        const next = cards[index + 1]?.saved ?? cards[index - 1]?.saved;
        if (next) requestAnimationFrame(() => editButtons.current.get(next.id)?.focus());
      })
      .catch(fail);
  };

  const runTest = (card: CardState) => {
    patch(card.key, { testing: true, error: '' });
    void testHook(card.draft)
      .then(record => patch(card.key, { testing: false, test: record }))
      .catch(cause => patch(card.key, { testing: false, error: String(cause) }));
  };

  const addHook = () => {
    const key = `new-${++cardKeys.current}`;
    setCards(current => [...current, { key, draft: blankDraft(), open: true, testing: false, saving: false, error: '' }]);
  };

  const saveDisabled = (card: CardState) =>
    card.saving || !card.draft.command.trim() || !matcherOk(card.draft.matcher) || (card.saved ? sameDraft(card.draft, draftOf(card.saved)) : false);

  return (
    <div className="hook-settings" data-enabled={view?.enabled !== false}>
      {error && <p role="status" className="notice error-text">{error}</p>}
      <section className="settings-row" data-setting-id="hooks-enabled">
        <div className="settings-row-copy">
          <h2>Hooks</h2>
          <p>Run commands on your computer during agent events. Only add commands you trust.</p>
        </div>
        <div className="settings-row-control">
          <button
            type="button"
            role="switch"
            aria-label="Hooks"
            aria-checked={view?.enabled ?? false}
            disabled={!view || busy}
            className="settings-switch"
            onClick={() => toggleMaster(!(view?.enabled ?? false))}
          >
            <span/>
          </button>
        </div>
      </section>
      {view && !view.enabled && <p className="hook-off-note" role="status">Hooks are off.</p>}
      <div role="list" className="hook-list" data-setting-id="hooks-list">
        {view && view.hooks.length === 0 && cards.every(card => card.saved) && (
          <p className="settings-empty">No hooks yet.</p>
        )}
        {cards.map(card => {
          const invalidMatcher = !matcherOk(card.draft.matcher);
          return (
            <section role="listitem" key={card.key} className={`hook-card${card.open ? ' open' : ''}`} data-hook-id={card.saved?.id}>
              <header className="hook-card-head">
                <span className="hook-event-pill">{EVENT_LABELS[card.draft.event]}</span>
                <span className="hook-card-name">{card.draft.name || card.draft.command || 'New hook'}</span>
                <button
                  type="button"
                  role="switch"
                  aria-label={`Enable ${card.draft.name || 'hook'}`}
                  aria-checked={card.draft.enabled}
                  disabled={!card.saved || busy}
                  className="settings-switch"
                  onClick={() => toggleHook(card, !card.draft.enabled)}
                >
                  <span/>
                </button>
                <button
                  type="button"
                  className="hook-edit"
                  ref={element => { if (card.saved) editButtons.current.set(card.saved.id, element); }}
                  aria-expanded={card.open}
                  aria-label={card.open ? 'Close hook editor' : `Edit ${card.draft.name || 'hook'}`}
                  onClick={() => patch(card.key, { open: !card.open })}
                >
                  Edit<ChevronRight size={14} className="hook-chevron" aria-hidden="true"/>
                </button>
              </header>
              {card.open && (
                <div className="hook-card-form">
                  <label className="field">
                    Event
                    <Select
                      aria-label="Event"
                      value={card.draft.event}
                      options={HOOK_EVENTS.map(event => ({ value: event, label: EVENT_LABELS[event] }))}
                      onValueChange={event => patch(card.key, { draft: { ...card.draft, event: event as HookEvent } })}
                    />
                  </label>
                  <label className="field">
                    Name (optional)
                    <input type="text" maxLength={80} value={card.draft.name} onChange={event => patch(card.key, { draft: { ...card.draft, name: event.target.value } })}/>
                  </label>
                  {MATCHER_EVENTS.includes(card.draft.event) && (
                    <label className="field">
                      Tool matcher
                      <input
                        type="text"
                        placeholder="*"
                        maxLength={200}
                        value={card.draft.matcher}
                        aria-invalid={invalidMatcher}
                        onChange={event => patch(card.key, { draft: { ...card.draft, matcher: event.target.value } })}
                      />
                      {invalidMatcher && <span className="error-text">Not a valid pattern.</span>}
                    </label>
                  )}
                  <label className="field hook-command">
                    Command
                    <textarea
                      rows={3}
                      spellCheck={false}
                      maxLength={4000}
                      value={card.draft.command}
                      onChange={event => patch(card.key, { draft: { ...card.draft, command: event.target.value } })}
                    />
                  </label>
                  <label className="field">
                    Timeout (seconds)
                    <input
                      type="number"
                      min={1}
                      max={120}
                      value={card.draft.timeoutSeconds}
                      onChange={event => patch(card.key, { draft: { ...card.draft, timeoutSeconds: Math.max(1, Math.min(120, Number(event.target.value) || 30)) } })}
                    />
                  </label>
                  {ON_ERROR_EVENTS.includes(card.draft.event) && (
                    <label className="field">
                      If it fails
                      <Select
                        aria-label="If it fails"
                        value={card.draft.onError}
                        options={[{ value: 'continue', label: 'Continue' }, { value: 'block', label: 'Block' }]}
                        onValueChange={onError => patch(card.key, { draft: { ...card.draft, onError: onError as Hook['onError'] } })}
                      />
                    </label>
                  )}
                  {card.error && <p role="alert" className="error-text hook-command">{card.error}</p>}
                  <div className="hook-card-actions">
                    <button
                      type="button"
                      className="secondary"
                      disabled={card.testing || !card.draft.command.trim() || invalidMatcher || view?.enabled === false}
                      aria-busy={card.testing}
                      onClick={() => runTest(card)}
                    >
                      {card.testing ? 'Testing…' : 'Test'}
                    </button>
                    {card.saved && (
                      <button type="button" className="quiet hook-remove" disabled={card.saving} onClick={() => setConfirmRemove(card)}>
                        Remove
                      </button>
                    )}
                    <span className="hook-card-spacer"/>
                    <button
                      type="button"
                      className="secondary"
                      disabled={card.saving}
                      onClick={() => patch(card.key, card.saved ? { open: false, draft: draftOf(card.saved) } : { open: false })}
                    >
                      Cancel
                    </button>
                    <button type="button" className="primary" disabled={saveDisabled(card)} onClick={() => save(card)}>
                      {card.saving ? 'Saving…' : 'Save'}
                    </button>
                  </div>
                  {card.test && (
                    <div className="hook-test-result" aria-live="polite">
                      <p className={`hook-test-line hook-${card.test.outcome === 'blocked' ? 'warn' : card.test.outcome === 'succeeded' ? 'ok' : 'danger'}`}>
                        {card.test.outcome === 'blocked' ? <Ban size={13} aria-hidden="true"/> : card.test.outcome !== 'succeeded' ? <AlertCircle size={13} aria-hidden="true"/> : null}
                        {testLine(card.test)}{card.test.reason ? ` — ${card.test.reason}` : ''}
                      </p>
                      {card.test.stdout && <pre className="hook-output">{card.test.stdout}</pre>}
                      {card.test.stderr && <pre className="hook-output">{card.test.stderr}</pre>}
                    </div>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
      <div className="hook-footer">
        <span className="hook-warning"><ShieldAlert size={14} aria-hidden="true"/>Runs with your user permissions.</span>
        <button type="button" className="secondary hook-add" disabled={!view} onClick={addHook}><Plus size={14} aria-hidden="true"/>Add hook</button>
      </div>
      <Modal
        open={confirmRemove !== null}
        title="Remove hook?"
        onClose={() => setConfirmRemove(null)}
        className="dialog"
      >
        <p>{confirmRemove?.saved?.name || confirmRemove?.saved?.command.slice(0, 60) || 'This hook'}</p>
        <footer className="dialog-actions">
          <button type="button" className="quiet" onClick={() => setConfirmRemove(null)}>Cancel</button>
          <button type="button" className="primary" onClick={() => { if (confirmRemove) remove(confirmRemove); }}>Remove</button>
        </footer>
      </Modal>
    </div>
  );
}
