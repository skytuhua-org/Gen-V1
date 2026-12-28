import { memo, useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react';
import type { Message } from '../../../packages/contracts';
import { getToolEffectObservation, type ToolEffectObservation } from './api';
import { hasSettingsDrafts } from './settings-drafts';
import { useSettingsModule, SettingsModuleFallback } from './settings-module-loader';
import { Markdown, ReplyMarkdown, type ReplyHeading } from './Markdown';
import { ReplyContents } from './ReplyContents';
import { Modal } from '../../../packages/ui-shell/Modal';

export { messageOf } from '../../../packages/ui-shell/format-utils';

type SettingsComponent = typeof import('./Settings').Settings;
const settingsCache: { current: SettingsComponent | undefined } = { current: undefined };
const importSettings = () => import('./Settings').then(module => module.Settings);

export function Dialog({ title, children, close, initialFocusRef, closeDisabled }: { title: string; children: ReactNode; close: () => void; initialFocusRef?: RefObject<HTMLElement | null>; closeDisabled?: boolean }) {
  return <Modal open title={title} onClose={close} className="dialog" initialFocusRef={initialFocusRef} closeDisabled={closeDisabled}>{children}</Modal>;
}

export function SettingsWindow(props: ComponentProps<SettingsComponent>) {
  const [leave, setLeave] = useState<{ go: () => void } | null>(null);
  const ask = (go: () => void) => { if (hasSettingsDrafts()) setLeave({ go }); else go(); };
  const opener = useRef(document.activeElement as HTMLElement | null), heading = useRef<HTMLHeadingElement | null>(null);
  const [pageLabel, setPageLabel] = useState('');
  const {Module: Settings, error, reloading, retry} = useSettingsModule(importSettings, settingsCache);
  useEffect(() => () => {
    const invoker = opener.current;
    if (invoker && invoker !== document.body && invoker !== document.documentElement && invoker.isConnected && invoker.getClientRects().length) { invoker.focus({ preventScroll: true }); return; }
    (document.querySelector<HTMLElement>('button[aria-label="Settings"]') ?? document.querySelector<HTMLElement>('input[aria-label="Search threads"]'))?.focus({ preventScroll: true });
  }, []);
  useEffect(() => { if (error) heading.current?.focus({ preventScroll: true }); }, [error]);
  return <><Modal open title="Settings" headerExtra={pageLabel ? <span className="settings-header-crumb" aria-hidden="true"><span>/</span><strong>{pageLabel}</strong></span> : undefined} onClose={() => ask(props.close)} className="settings-dialog" titleRef={heading}>
    {Settings ? <Settings {...props} addResource={() => ask(props.addResource)} onSectionChange={setPageLabel} /> : <SettingsModuleFallback error={error} reloading={reloading} retry={retry}/>}
  </Modal>
  <Modal open={leave !== null} title="Discard unsaved changes?" onClose={() => setLeave(null)} className="dialog">
    <p>What you typed in Settings is not saved yet.</p>
    <footer className="dialog-actions"><button type="button" className="quiet" onClick={() => setLeave(null)}>Keep editing</button><button type="button" className="danger" onClick={() => leave?.go()}>Discard</button></footer>
  </Modal></>;
}

export const AssistantProse = memo(function AssistantProse({message,arrivals,active,onJump}:{message:Message;arrivals:Set<string>;active:boolean;onJump?:(top:number)=>void}){
  const initial=useRef(arrivals.has(message.id));useEffect(()=>{arrivals.delete(message.id);},[message.id,arrivals]);
  const renderOutline=useCallback((headings:ReplyHeading[])=>onJump&&headings.length>=3?<ReplyContents headings={headings} onJump={onJump}/>:null,[onJump]);
  if(onJump)return <ReplyMarkdown text={message.content} animate={active||initial.current} renderOutline={active?undefined:renderOutline} streaming={active}/>;
  return <Markdown text={message.content} animate={active||initial.current} streaming={active}/>;
}, (previous, next) => previous.message === next.message && previous.arrivals === next.arrivals && previous.active === next.active && previous.onJump === next.onJump);

/** M02 action details drawer: ledger view of one invocation. Uncertain states
 * surface as Inspect outcome / View evidence — never a generic Retry — and the
 * coverage note stays visible while native calls are not host-observed. */
export function ActionDetails({ threadId, invocationId, observationKey }: { threadId: string; invocationId: string; observationKey: string }) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: ToolEffectObservation; error?: true } | null>(null);
  const requestKey = JSON.stringify([threadId, invocationId, observationKey, attempt]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    getToolEffectObservation(threadId, invocationId)
      .then(data => { if (live) setResult({ key: requestKey, data }); })
      .catch(() => { if (live) setResult({ key: requestKey, error: true }); });
    return () => { live = false; };
  }, [threadId, invocationId, requestKey, open]);
  // A previous owner's result must disappear in the same render as its key
  // changes, before the old request's effect cleanup or the new read completes.
  const current = result?.key === requestKey ? result : null;
  const data = current?.data, effect = data?.effect;
  return <details className="action-details" onToggle={event => {
    const next = event.currentTarget.open;
    setOpen(next);
    if (next) setAttempt(value => value + 1);
  }}><summary>Action details</summary>
    {!current && <p role="status" className="muted">Loading execution evidence…</p>}
    {current?.error && <p role="status" className="error-text">The details could not be loaded.</p>}
    {data && (effect
      ? <pre>{JSON.stringify({ action: effect.publicRedactedSummary, tool: effect.toolId, targets: effect.targetPreconditions, owner: effect.owner, approval: data.approval ? { id: data.approval.approvalId, issuer: data.approval.issuer, expiresAt: data.approval.expiresAt, remainingUses: data.approval.remainingUses } : effect.approvalId, state: effect.state, receipt: effect.providerReceiptRef, freshness: data.freshness, transitions: effect.transitions, outcome: effect.outcome }, null, 2)}</pre>
      : <p className="muted">Nothing recorded yet.</p>)}
    {effect?.state === 'UNKNOWN_EXTERNAL_OUTCOME' && <p className="muted">Check what happened before you decide. This can't be retried automatically.</p>}
    {(data?.coverage ?? []).map(note => <p key={note} className="muted coverage-note">{note}</p>)}
    <button type="button" className="quiet" disabled={!current} onClick={() => setAttempt(value => value + 1)}>Reload evidence</button>
  </details>;
}

export function OperationExecutionPolicy({ kind }: { kind: string }) {
  if (kind !== 'repository.test' && kind !== 'integration.context7') return null;
  return <p className="muted" role="note" aria-label="Execution policy">Runs with full access to your files and network.</p>;
}
