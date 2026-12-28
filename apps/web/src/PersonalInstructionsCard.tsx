import {useCallback, useEffect, useRef, useState} from 'react';
import {Check} from 'lucide-react';
import {command, getJson} from './api';
import {checkedResponse} from './response-validation';
import {errorMessage} from '../../../packages/ui-shell/format-utils';
import {useSettingsDraft} from './settings-drafts';
import {PERSONAL_INSTRUCTIONS_MAX_BYTES, personalInstructionsViewSchema, type PersonalInstructionsView} from '../../../packages/contracts/personal-instructions.ts';

import './personal-instructions.css';

const LIMIT = PERSONAL_INSTRUCTIONS_MAX_BYTES;
const getView = (desktop: boolean) => getJson<unknown>(`/api/personal-instructions${desktop ? '?desktop=true' : ''}`).then(value => checkedResponse(personalInstructionsViewSchema, value, 'The personal instructions response is invalid.'));
const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;

/** Personal instructions card (Settings > Chat & Composer): edits the
 * personal AGENTS.md kept in the host data folder. The same validation runs
 * on the host; the card only mirrors limits for faster feedback. */
export function PersonalInstructionsCard({enabled, update, desktop}: {enabled: boolean; update: (patch: {personalInstructionsEnabled: boolean}) => void; desktop?: {personalInstructions?: (action: 'open' | 'reveal') => Promise<void>}}) {
  const [view, setView] = useState<PersonalInstructionsView | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const loaded = useRef<{digest: string | null; text: string}>({digest: null, text: ''});
  const editing = useRef(''), editor = useRef<HTMLTextAreaElement>(null);
  editing.current = draft;

  const reload = useCallback(async (keepDraft = false) => {
    const next = await getView(Boolean(desktop));
    const previous = loaded.current.digest;
    setView(next);
    if (!keepDraft) { loaded.current = {digest: next.digest, text: next.text}; setDraft(next.text); setConflict(false); }
    else if (next.digest !== previous) {
      // A clean editor has nothing to lose: adopt the external edit instead of
      // pinning the stale digest, which would fail the next save and turn the
      // conflict Reload into a discard of a brand-new draft. A null previous
      // digest is a real state once a deletion was adopted, so a recreated
      // file must pass the same dirty check. Adoption also settles any stale
      // conflict prompt; leaving it armed would discard a later draft.
      if (editing.current === loaded.current.text) { loaded.current = {digest: next.digest, text: next.text}; setDraft(next.text); setConflict(false); }
      else setConflict(true);
    }
    else loaded.current = {digest: next.digest, text: next.text};
  }, [desktop]);
  useEffect(() => { void reload().catch(() => setError('Your instructions could not be loaded.')); }, [reload]);
  useEffect(() => {
    const onFocus = () => void reload(true).catch(() => setError('Your instructions could not be loaded.'));
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reload]);
  useEffect(() => { if (!saved) return; const timer = setTimeout(() => setSaved(false), 2200); return () => clearTimeout(timer); }, [saved]);

  const bytes = new TextEncoder().encode(draft).length;
  const over = bytes > LIMIT;
  const dirty = view !== null && draft !== view.text;
  useSettingsDraft(dirty);
  const save = async () => {
    if (!dirty || over || saving) return;
    setSaving(true); setError(''); setSaved(false);
    try {
      const next = await command('instructions.personal.update', {text: draft, baseDigest: loaded.current.digest}).then(() => getView(Boolean(desktop)));
      setView(next); loaded.current = {digest: next.digest, text: next.text}; setDraft(next.text); setSaved(true); setConflict(false);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Save failed';
      setError(message);
      if (/changed on disk/i.test(message)) setConflict(true);
    } finally { setSaving(false); }
  };

  return <section className="settings-section" data-setting-id="harness-personal-instructions">
    <div className="settings-section-header">
      <div className="settings-section-titles">
        <h2 className="settings-section-heading">Personal instructions</h2>
        <p className="settings-section-description">Applies to every project. Project instructions take priority.</p>
      </div>
      <div className="settings-section-action"><button type="button" role="switch" aria-label="Use personal instructions" aria-checked={enabled} className="settings-switch" onClick={() => update({personalInstructionsEnabled: !enabled})}><span/></button></div>
    </div>
    <div className="settings-box personal-instructions">
    {view?.status === 'EXCLUDED' && <p className="personal-instructions-excluded" role="alert">Not applied: {view.reason === 'SOURCE_TOO_LARGE' ? 'the file is over the size limit' : view.reason === 'UNSUPPORTED_DIRECTIVE' ? 'the file contains an include or hook directive' : view.reason === 'SOURCE_NOT_TEXT' ? 'the file is not plain UTF-8 text' : 'the file is unavailable'}. Fix the text and save.</p>}
    {conflict && <p className="personal-instructions-conflict" role="status">Changed on disk. <button type="button" className="link" onClick={() => void reload()}>Reload</button></p>}
    <textarea ref={editor} id="personal-instructions-editor" aria-label="Personal instructions" aria-describedby="personal-instructions-counter personal-instructions-error" placeholder="e.g. Answer in British English. Prefer pnpm. Ask before committing." value={draft} data-off={!enabled} spellCheck={false}
      onChange={event => { setDraft(event.target.value); setSaved(false); }}
      onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 's') { event.preventDefault(); void save(); } }}/>
    {!enabled && <p className="personal-instructions-off">Off. Saved text is kept but not sent.</p>}
    {(dirty || over || desktop?.personalInstructions) && <div className="personal-instructions-footer">
      <span id="personal-instructions-counter" className={`personal-instructions-counter${over ? ' over' : bytes >= LIMIT * .9 ? ' warn' : ''}`} role="status" aria-live="polite">{bytes >= LIMIT * .9 && `${kb(bytes)} of ${kb(LIMIT)}${over ? ' · too long' : ''}`}</span>
      <span className="personal-instructions-actions">
        {desktop?.personalInstructions && <><button type="button" className="quiet" onClick={() => void desktop.personalInstructions!('open').catch(cause => setError(errorMessage(cause, 'The file could not be opened.')))}>Open file</button>
        <button type="button" className="quiet" onClick={() => void desktop.personalInstructions!('reveal').catch(cause => setError(errorMessage(cause, 'The folder could not be opened.')))}>Show in folder</button></>}
        {(dirty || over) && <><button type="button" className="quiet" disabled={!dirty || saving} onClick={() => { editor.current?.focus(); if (view) { loaded.current = {digest: view.digest, text: view.text}; setDraft(view.text); setConflict(false); } }}>Revert</button>
        <button type="button" className="primary" disabled={!dirty || over || saving} onClick={() => { editor.current?.focus(); void save(); }}>{saving ? 'Saving…' : 'Save'}</button></>}
      </span>
    </div>}
    {(error || saved) && <p className="personal-instructions-status">
      {error && <span id="personal-instructions-error" role="alert" className="error-text">{error}</span>}
      {error && !view && <> <button type="button" className="quiet" onClick={() => { setError(''); void reload().catch(() => setError('Your instructions could not be loaded.')); }}>Try again</button></>}
      {saved && !error && <span className="personal-instructions-saved"><Check size={14}/> Saved</span>}
    </p>}
    </div>
  </section>;
}
