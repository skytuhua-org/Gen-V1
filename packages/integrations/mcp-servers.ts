import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { HarnessError } from '../contracts/index.ts';
import { mcpCheckSchema, mcpRemoveSchema, mcpSaveSchema, mcpServersDocumentSchema, type McpServer, type McpServersDocument, type McpServersView, type McpTool } from '../contracts/mcp-servers.ts';
import { digest, type Store } from '../storage/store.ts';
import { createSecretRedactor, type SecretRedactor } from './index.ts';
import { boundedIntegrationJson } from './inline-json.ts';

const KIND = 'mcpServers', ID = 'global';
const START_MS = 90_000, CALL_MS = 120_000, RESULT_BYTES = 512 * 1024;
const empty = (): McpServersDocument => ({ version: 1, revision: 0, servers: [] });

/** Splits a command line. Quotes group words; a backslash is an ordinary character, as in Windows paths. */
function commandWords(line: string): string[] {
  const words: string[] = [];
  let word = '', open = false, quote = '';
  for (const char of line) {
    if (quote) { if (char === quote) quote = ''; else word += char; }
    else if (char === '"' || char === "'") { quote = char; open = true; }
    else if (/\s/.test(char)) { if (open || word) words.push(word); word = ''; open = false; }
    else word += char;
  }
  if (quote) throw new HarnessError('INVALID_INPUT', 'The command has an open quote.');
  if (open || word) words.push(word);
  return words;
}
function webAddress(target: string): URL | undefined {
  if (!/^https?:\/\//i.test(target)) return undefined;
  const url = new URL(target), local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) throw new HarnessError('INVALID_INPUT', 'Use https for a server on another machine.');
  return url;
}
const toolName = (server: string, tool: string) => `mcp__${server}__`.concat(tool.replace(/[^A-Za-z0-9_-]/g, '_')).slice(0, 64);

interface Connection { client: Client; redactor: SecretRedactor; close: () => Promise<void> }
export interface McpServersOptions {
  store: Store;
  /** Values of Settings > Environment for a project, or the device-wide ones. */
  variables: (projectId?: string) => Promise<Record<string, string>>;
}
export interface McpCallScope { projectId?: string; projectRoot?: string; signal?: AbortSignal }

/** The user's own MCP servers. Processes start on first use and are reused until the settings change. */
export class McpServers {
  private readonly connections = new Map<string, Promise<Connection>>();
  private readonly errors = new Map<string, string>();
  private disposed = false;
  constructor(private readonly options: McpServersOptions) {}

  private read(): McpServersDocument {
    const stored = this.options.store.get<unknown>(KIND, ID);
    return stored === null || stored === undefined ? empty() : mcpServersDocumentSchema.parse(stored);
  }
  private write(change: (current: McpServersDocument) => McpServersDocument['servers'], baseRevision?: number): void {
    // The event carries no result: a command line or a header can be private.
    this.options.store.internal('mcp.servers.updated', null, () => {
      const current = this.read();
      if (baseRevision !== undefined && current.revision !== baseRevision) throw new HarnessError('MCP_CHANGED', 'The MCP servers changed. Refresh before saving.');
      this.options.store.put(KIND, ID, null, mcpServersDocumentSchema.parse({ version: 1, revision: current.revision + 1, servers: change(current) }));
      return null;
    });
  }
  view(): McpServersView {
    const { revision, servers } = this.read();
    return { revision, servers: servers.map(({ tools, ...server }) => ({ ...server, tools: tools.map(tool => tool.name), ...(this.errors.has(server.name) ? { error: this.errors.get(server.name)! } : {}) })) };
  }
  async save(raw: unknown): Promise<McpServersView> {
    const { server, previousName, baseRevision } = mcpSaveSchema.parse(raw), before = previousName ?? server.name;
    if (!webAddress(server.target) && !commandWords(server.target).length) throw new HarnessError('INVALID_INPUT', 'Enter a command or a web address.');
    this.write(({ servers }) => {
      if (server.name !== previousName && servers.some(item => item.name === server.name)) throw new HarnessError('INVALID_INPUT', 'Another MCP server already has this name.');
      const next = { ...server, tools: servers.find(item => item.name === before)?.tools ?? [] }, at = servers.findIndex(item => item.name === before);
      return at < 0 ? [...servers, next] : servers.map((item, index) => index === at ? next : item);
    }, baseRevision);
    await Promise.all([this.disconnect(before), this.disconnect(server.name)]);
    return server.enabled ? this.check({ name: server.name }) : this.view();
  }
  async remove(raw: unknown): Promise<McpServersView> {
    const { name, baseRevision } = mcpRemoveSchema.parse(raw);
    this.write(({ servers }) => servers.filter(item => item.name !== name), baseRevision);
    await this.disconnect(name);
    return this.view();
  }
  /** Connects and refreshes the tool list. A server that cannot start keeps its entry and shows why. */
  async check(raw: unknown): Promise<McpServersView> {
    const { name } = mcpCheckSchema.parse(raw), server = this.server(name);
    try { await this.refreshTools(server, await this.connect(server, {})); }
    catch (error) { this.errors.set(name, error instanceof Error ? error.message : String(error)); }
    return this.view();
  }
  private server(name: string) {
    const server = this.read().servers.find(item => item.name === name);
    if (!server) throw new HarnessError('NOT_FOUND', 'This MCP server is no longer set up.');
    return server;
  }
  private async refreshTools(server: McpServer, { client, redactor }: Connection): Promise<McpTool[]> {
    const listed = (await client.listTools(undefined, { timeout: START_MS }).catch(error => {
      throw new HarnessError('MCP_START_FAILED', `${server.name} did not list its tools: ${redactor.redact(error instanceof Error ? error.message : String(error)).text.slice(0, 500)}`);
    })).tools.slice(0, 128);
    const tools = listed.map(tool => ({ name: tool.name, description: (tool.description ?? tool.title ?? '').slice(0, 2000), inputSchema: boundedIntegrationJson(tool.inputSchema) as Record<string, unknown>, readOnly: tool.annotations?.readOnlyHint === true }));
    if (JSON.stringify(tools) !== JSON.stringify(this.server(server.name).tools)) this.write(({ servers }) => servers.map(item => item.name === server.name && this.configuration(item) === this.configuration(server) ? { ...item, tools } : item));
    this.errors.delete(server.name);
    return tools;
  }

  /** Tools for the agent. They come from the saved list, so a slow server never delays a message. */
  hostTools(readOnly: boolean): { name: string; description: string; parameters: Record<string, unknown> }[] {
    const names = new Set<string>();
    return this.read().servers.filter(server => server.enabled).flatMap(server => server.tools.filter(tool => !readOnly || tool.readOnly).flatMap(tool => {
      const name = toolName(server.name, tool.name);
      if (names.has(name)) return [];
      names.add(name);
      return [{ name, description: tool.description || `${tool.name} from the MCP server ${server.name}.`, parameters: tool.inputSchema }];
    }));
  }
  find(name: string) {
    for (const server of this.read().servers) if (server.enabled) for (const tool of server.tools) if (toolName(server.name, tool.name) === name)
      return { server: server.name, tool: tool.name, needsApproval: server.ask && !tool.readOnly, readOnly: tool.readOnly, configuration: this.configuration(server) };
    throw new HarnessError('MCP_TOOL_UNAVAILABLE', 'This MCP tool is switched off or no longer exists.');
  }
  /** Binds an approval to the exact server it was given for. */
  private configuration(server: McpServer): string { return digest([server.target, server.variables]); }

  async call(name: string, tool: string, args: unknown, scope: McpCallScope, configuration?: string): Promise<unknown> {
    const server = this.server(name);
    if (!server.enabled) throw new HarnessError('MCP_TOOL_UNAVAILABLE', 'This MCP server is switched off.');
    if (configuration !== undefined && this.configuration(server) !== configuration) throw new HarnessError('PRECONDITION_FAILED', 'This MCP server changed after the approval was requested.');
    const input = boundedIntegrationJson(args ?? {}) as Record<string, unknown>, connection = await this.connect(server, scope);
    try {
      const result = await connection.client.callTool({ name: tool, arguments: input }, undefined, { timeout: CALL_MS, resetTimeoutOnProgress: true, ...(scope.signal ? { signal: scope.signal } : {}) });
      const text = connection.redactor.redact(JSON.stringify({ content: result.content, ...(result.structuredContent ? { structuredContent: result.structuredContent } : {}), ...(result.isError ? { isError: true } : {}) })).text;
      if (Buffer.byteLength(text) > RESULT_BYTES) throw new HarnessError('RESOURCE_LIMIT', 'The MCP result is larger than 512 KB. Ask the tool for less.');
      return JSON.parse(text) as unknown;
    } catch (error) {
      if (error instanceof HarnessError) throw error;
      throw new HarnessError('MCP_CALL_FAILED', `${name}: ${connection.redactor.redact(error instanceof Error ? error.message : String(error)).text}`);
    }
  }

  private async connect(server: McpServer, scope: McpCallScope): Promise<Connection> {
    const settings = await this.resolve(server, scope), place = [server.name, webAddress(server.target) ? null : scope.projectRoot ?? null, scope.projectId ?? null];
    if (this.disposed) throw new HarnessError('MCP_CALL_FAILED', 'The app is closing.');
    // A changed key starts the server again; the old process still has the old one.
    const key = JSON.stringify([...place, digest(settings.values)]), known = this.connections.get(key);
    if (known) return known;
    const outdated = [...this.connections].filter(([other]) => JSON.stringify((JSON.parse(other) as unknown[]).slice(0, 3)) === JSON.stringify(place));
    for (const [other, connection] of outdated) { this.connections.delete(other); void connection.then(item => item.close(), () => {}); }
    const next = this.start(server, scope, settings, () => { if (this.connections.get(key) === next) this.connections.delete(key); });
    this.connections.set(key, next);
    next.catch(() => { if (this.connections.get(key) === next) this.connections.delete(key); });
    return next;
  }
  private async resolve(server: McpServer, scope: McpCallScope): Promise<{ values: Record<string, string>; secrets: string[] }> {
    const known = await this.options.variables(scope.projectId), secrets: string[] = [];
    const values = Object.fromEntries(Object.entries(server.variables).map(([name, value]) => [name, value.replace(/\$\{([A-Z][A-Z0-9_]*)\}/g, (_match, reference: string) => {
      const found = known[reference];
      if (found === undefined) throw new HarnessError('MCP_VARIABLE_MISSING', `Add ${reference} in Settings > Environment first.`);
      secrets.push(found);
      return found;
    })]));
    return { values, secrets };
  }
  private async start(server: McpServer, scope: McpCallScope, { values, secrets }: { values: Record<string, string>; secrets: string[] }, closed: () => void): Promise<Connection> {
    const redactor = createSecretRedactor(secrets), client = new Client({ name: 'gen-v1', version: '1.0.0' }, { capabilities: {} }), url = webAddress(server.target);
    let transport: StdioClientTransport | StreamableHTTPClientTransport, stderr = '';
    if (url) transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: values } });
    else {
      const [command, ...args] = commandWords(server.target);
      transport = new StdioClientTransport({ command: command!, args, env: { ...getDefaultEnvironment(), ...values }, stderr: 'pipe', ...(scope.projectRoot ? { cwd: scope.projectRoot } : {}) });
      transport.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-2000); });
    }
    let closing: Promise<void> | undefined;
    const close = () => closing ??= (async () => {
      closed();
      // A command such as npx starts the real server as a child of its own.
      const pid = transport instanceof StdioClientTransport ? transport.pid : null;
      if (pid && process.platform === 'win32') await promisify(execFile)(join(process.env.SystemRoot ?? 'C:/Windows', 'System32/taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 }).catch(() => {});
      await client.close().catch(() => {});
    })();
    client.onclose = () => { void close(); };
    try { await client.connect(transport as Parameters<Client['connect']>[0], { timeout: START_MS }); }
    catch (error) {
      await close();
      // Secrets go first: once a folder is cut out of one, it is no longer recognised.
      const lines = redactor.redact(stderr.trim() || (error instanceof Error ? error.message : String(error))).text.split(/\r?\n/), named = lines.find(line => /^\s*(?:\w*Error|error)\b.*:/.test(line));
      // The line that names the error says more than the last ones, and folders of this computer add nothing.
      const reason = (named?.trim() ?? lines.slice(-2).join(' ')).replace(/[A-Za-z]:\\(?:[^\\'"\r\n]+\\)+|(?<![\w:/])\/(?:[^/\s'"]+\/)+/g, '');
      throw new HarnessError('MCP_START_FAILED', `${server.name} could not start: ${reason.slice(0, 500)}`);
    }
    return { client, redactor, close };
  }
  private async disconnect(name: string): Promise<void> {
    this.errors.delete(name);
    const open = [...this.connections].filter(([key]) => (JSON.parse(key) as string[])[0] === name);
    for (const [key] of open) this.connections.delete(key);
    await Promise.all(open.map(([, connection]) => connection.then(item => item.close(), () => {})));
  }
  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.all([...this.connections.values()].map(connection => connection.then(item => item.close(), () => {})));
  }
}
