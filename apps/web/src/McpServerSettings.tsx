import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { mcpServersViewSchema, type McpServer, type McpServersView } from '../../../packages/contracts/mcp-servers.ts';
import { errorMessage } from '../../../packages/ui-shell/format-utils';
import { getJson, mutateJson, postJson } from './api.ts';
import { RemoveConfirm } from './settings-controls';
import { useSettingsDraft } from './settings-drafts';
import './hook-settings.css';

const path = '/api/mcp-servers';
const blank: McpServer = { name: '', enabled: true, ask: true, target: '', variables: {} };
const linesOf = (variables: McpServer['variables']) => Object.entries(variables).map(([name, value]) => `${name}=${value}`).join('\n');
/** One `NAME=value` per line. A header may use a colon instead. */
function parseVariables(text: string): McpServer['variables'] {
  return Object.fromEntries(text.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
    const at = line.search(/[=:]/);
    if (at < 1) throw Error(`Write "${line.slice(0, 40)}" as NAME=value.`);
    return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
  }));
}
interface Editor { previousName?: string; server: McpServer; variables: string }

export function McpServerSettings({ visible = true }: { visible?: boolean }) {
  const [view, setView] = useState<McpServersView | null>(null), [editor, setEditor] = useState<Editor | null>(null), [busy, setBusy] = useState(''), [error, setError] = useState(''), [removing, setRemoving] = useState(false);
  const nameField = useRef<HTMLInputElement>(null), opened = editor?.previousName ?? (editor ? '+' : '');
  const load = () => { setError(''); void getJson<unknown>(path).then(value => setView(mcpServersViewSchema.parse(value))).catch(cause => setError(errorMessage(cause, 'MCP servers could not load.'))); };
  // The page stays mounted, so it reads again when it comes back; an open form keeps the version it started from.
  useEffect(() => { if (visible && !editor) load(); }, [visible]);
  useEffect(() => { setRemoving(false); if (opened) nameField.current?.focus(); }, [opened]);
  const before = editor?.previousName ? view?.servers.find(server => server.name === editor.previousName) : blank;
  useSettingsDraft(Boolean(editor && before && (['name', 'target', 'ask'] as const).some(key => editor.server[key] !== before[key]) || editor && before && editor.variables !== linesOf(before.variables)));

  const run = async (label: string, work: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(label); setError('');
    try { setView(mcpServersViewSchema.parse(await work())); return true; }
    catch (cause) { setError(errorMessage(cause, 'The MCP server could not be saved.')); void getJson<unknown>(path).then(value => setView(mcpServersViewSchema.parse(value))).catch(() => {}); return false; }
    finally { setBusy(''); }
  };
  const put = (server: McpServer, previousName?: string) => mutateJson('PUT', path, { server, ...(previousName ? { previousName } : {}), baseRevision: view!.revision });
  const save = () => { if (editor) void run('save', async () => put({ ...editor.server, variables: parseVariables(editor.variables) }, editor.previousName)).then(saved => { if (saved) setEditor(null); }); };
  const change = (patch: Partial<McpServer>) => setEditor(current => current && { ...current, server: { ...current.server, ...patch } });

  const form = editor && <div className="hook-card-form mcp-form">
    <label className="field">Name<input ref={nameField} type="text" maxLength={32} placeholder="github" value={editor.server.name} onChange={event => change({ name: event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })}/></label>
    <label className="field">Command or web address<input type="text" spellCheck={false} maxLength={4096} placeholder="npx -y @modelcontextprotocol/server-memory" value={editor.server.target} onChange={event => change({ target: event.target.value })}/></label>
    <label className="field hook-command">Variables or headers (optional)<textarea rows={2} spellCheck={false} placeholder={'GITHUB_TOKEN=${GITHUB_TOKEN}'} value={editor.variables} aria-describedby="mcp-variables-help" onChange={event => setEditor({ ...editor, variables: event.target.value })}/></label>
    <small id="mcp-variables-help" className="muted hook-command">{'One NAME=value per line. ${NAME} uses a value from Environment variables, so keys stay protected.'}</small>
    <div className="hook-card-actions">
      <label className="mcp-ask"><input type="checkbox" checked={editor.server.ask} onChange={event => change({ ask: event.target.checked })}/> Ask me before it changes anything</label>
      <span className="hook-card-spacer"/>
      {editor.previousName && !removing && <button type="button" className="quiet hook-remove" data-remove disabled={Boolean(busy)} onClick={() => setRemoving(true)}>Remove</button>}
      <button type="button" className="secondary" disabled={Boolean(busy)} onClick={() => { setEditor(null); setError(''); }}>Cancel</button>
      <button type="button" className="primary" disabled={Boolean(busy) || !editor.server.name || !editor.server.target.trim()} onClick={save}>{busy === 'save' ? 'Connecting…' : 'Save'}</button>
      {editor.previousName && removing && <RemoveConfirm name={editor.previousName} busy={Boolean(busy)} onKeep={() => setRemoving(false)} onRemove={() => { const name = editor.previousName!; void run('remove', () => mutateJson('DELETE', path, { name, baseRevision: view!.revision })).then(done => { if (done) setEditor(null); }); }}/>}
    </div>
  </div>;

  return <section className="settings-section hook-settings" aria-label="MCP servers">
    <div className="settings-section-header">
      <div className="settings-section-titles"><h2 className="settings-section-heading">MCP servers</h2><p className="settings-section-description">Give the agent extra tools from local commands or remote servers.</p></div>
      <div className="settings-section-action"><button type="button" className="secondary" disabled={editor !== null || Boolean(busy)} onClick={() => view ? setEditor({ server: blank, variables: '' }) : load()}>{view || !error ? 'Add server' : 'Retry'}</button></div>
    </div>
    <div className="settings-box">
    {error && <p role="alert" className="error-text settings-box-notice">{error}</p>}
    {view && view.servers.length === 0 && !editor && <div className="settings-row"><div className="settings-row-copy"><p>No MCP servers added yet.</p></div></div>}
    {view && (view.servers.length > 0 || editor) && <div role="list" className="hook-list">
      {view.servers.map(({ tools, error: problem, ...server }) => {
        const open = editor?.previousName === server.name;
        return <section role="listitem" key={server.name} className={`hook-card${open ? ' open' : ''}`}>
          <header className="hook-card-head">
            <span className="hook-card-name" title={server.target}>{server.name}</span>
            {problem && server.enabled ? <button type="button" className="hook-edit" disabled={Boolean(busy)} onClick={() => void run(server.name, () => postJson(path + '/check', { name: server.name }))}>{busy === server.name ? 'Connecting…' : 'Retry'}</button> : <span className="settings-state">{busy === server.name ? 'Connecting…' : !server.enabled ? 'Off' : `${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}`}</span>}
            <button type="button" className="hook-edit" aria-expanded={open} aria-label={open ? `Close ${server.name}` : `Edit ${server.name}`} disabled={Boolean(busy)} onClick={() => setEditor(open ? null : { previousName: server.name, server, variables: linesOf(server.variables) })}>{open ? 'Close' : 'Edit'}<ChevronRight size={13} className="hook-chevron" aria-hidden="true"/></button>
            <button type="button" role="switch" className="settings-switch" aria-label={`Enable ${server.name}`} aria-checked={server.enabled} disabled={Boolean(busy) || open} onClick={() => void run(server.name, () => put({ ...server, enabled: !server.enabled }, server.name))}><span/></button>
          </header>
          {problem && server.enabled && <p className="error-text">{problem}</p>}
          {open && form}
        </section>;
      })}
      {editor && !editor.previousName && <section role="listitem" className="hook-card open">{form}</section>}
    </div>}
    </div>
  </section>;
}
