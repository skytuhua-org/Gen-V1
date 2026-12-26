import {useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ProjectContextSurface} from '../../apps/web/src/ProjectContextSurface';
import {ContextInspector} from '../../apps/web/src/ContextInspector';
import {command} from '../../apps/web/src/api';
import {serializeTerminalExcerpts, type TerminalExcerpt} from '../../apps/web/src/terminal-excerpts';
import type {Snapshot, Thread} from '../../packages/contracts';
import '../../apps/web/src/styles.css';

const thread = (id: string): Thread => ({id, title: 'Synthetic source conversation', projectId: id === 'thread-a' ? 'project-a' : 'project-b', projectName: 'Synthetic project', accountId: 'account-a', kind: 'main', createdAt: '2026-11-15T00:00:00Z', updatedAt: '2026-11-15T00:00:00Z', status: 'ready', epoch: 1, runId: null, sessionPath: null, modelId: null});
function Fixture() {
  const [owner, setOwner] = useState(thread('thread-a')), [context, setContext] = useState(false), anchor = useRef<HTMLButtonElement>(null);
  Object.assign(window, {switchMemoryOwner: () => setOwner(thread('thread-b'))});
  const snapshot = {seq: 1, threads: [owner], messages: [], artifacts: [], userStates: [], data: [], requests: [], operations: [], resources: [], usage: {}, settings: {theme: 'dark', modelId: null}, activeThreadId: owner.id} as Snapshot;
  return <main style={{padding: 16, maxWidth: 900}}><p>Synthetic memory API fixture. Production review and context components.</p><ProjectContextSurface thread={owner} snapshot={snapshot}/><button ref={anchor} onClick={() => setContext(true)}>Inspect prepared context</button>{context && <ContextInspector thread={owner} usage={undefined} anchor={anchor} close={() => setContext(false)} refresh={async () => {}}/>}</main>;
}
function PreparedFixture() {
  const [owner, setOwner] = useState(thread('thread-a')), [context, setContext] = useState(false), [draft, setDraft] = useState('Export the next UTC report.'), [attached, setAttached] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const anchor = useRef<HTMLButtonElement>(null);
  Object.assign(window, {switchMemoryOwner: () => setOwner(thread('thread-b'))});
  const excerpt: TerminalExcerpt = {version: 1, id: '00000000-0000-4000-8000-000000000001', terminalId: 'terminal-a', projectId: owner.projectId!, threadId: owner.id, capturedAt: '2026-11-15T00:00:00Z', originalText: 'UTC export verified.', text: 'UTC export verified.', truncated: false, originalBytes: 20};
  const prompt = serializeTerminalExcerpts(draft, attached ? [excerpt] : []), modelId = 'model-a', thinkingLevel = 'high';
  async function send() {
    try {
      setBusy(true); setError('');
      await command('message.send', {content: prompt, modelId, thinkingLevel}, owner.id);
      setDraft(''); setAttached(false); setContext(false);
    } catch (cause) {setError(cause instanceof Error ? cause.message : String(cause));} finally {setBusy(false);}
  }
  return <main style={{padding: 24, maxWidth: 900}}><p>Synthetic request API fixture. Production request owner and context inspector.</p><label>Request draft<textarea value={draft} onChange={event => setDraft(event.target.value)}/></label><label><input type="checkbox" checked={attached} onChange={event => setAttached(event.target.checked)}/>Attach terminal excerpt</label><button ref={anchor} onClick={() => setContext(true)}>Inspect prepared context</button><button disabled={busy || !prompt} onClick={() => void send()}>Send draft</button>{error && <p role="alert">{error}</p>}{context && <ContextInspector thread={owner} usage={undefined} anchor={anchor} close={() => setContext(false)} refresh={async () => {}}/>}</main>;
}
const root = createRoot(document.getElementById('root')!), params = new URL(location.href).searchParams;
if (params.has('review-permissions')) {
  const {ProjectMemoryReview} = await import('../../apps/web/src/ProjectMemoryReview');
  const renderReview = (readOnly: boolean) => root.render(<ProjectMemoryReview owner={{projectId: 'project-a', threadId: 'thread-a', accountId: 'account-a'}} readOnly={readOnly} close={() => root.unmount()}/>);
  Object.assign(window, {setReviewReadOnly: renderReview});
  renderReview(false);
} else root.render(params.has('prepare') ? <PreparedFixture/> : <Fixture/>);
