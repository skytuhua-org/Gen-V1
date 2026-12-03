import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { PDFDocument } from 'pdf-lib';
import { Service } from '../packages/core/service';
import { Store } from '../packages/storage/store';
import { __setCapabilityFlagForTests } from '../packages/core/capability-flags';

function configureHostCapabilityFlags(overrides: Readonly<Partial<Record<'context.compilerV1' | 'tools.deferredV1', boolean>>>) {
  for (const key of ['context.compilerV1', 'tools.deferredV1'] as const) __setCapabilityFlagForTests(key, overrides[key]);
  return () => { for (const key of ['context.compilerV1', 'tools.deferredV1'] as const) __setCapabilityFlagForTests(key, undefined); };
}
import type { DataRecord, ResourceGrant, RuntimeAdapter, RuntimeCallbacks, RuntimeUsage, Thread } from '../packages/contracts';
import { testEffectAuthenticator } from './fixtures/effect-authenticator.ts';

const hooks = vi.hoisted(() => ({
  afterPut: undefined as (() => void) | undefined, afterGet: undefined as (() => void) | undefined,
  beforeRead: undefined as ((signal?: AbortSignal) => Promise<void>) | undefined,
  databaseResult: undefined as import('../packages/capabilities/database.ts').DatabaseResult | undefined,
}));
// Portable host orchestration proof. Only the native guard is substituted;
// actual grants, resolver, file reads, domain dispatch, Store and vault remain real.
vi.mock('../packages/core/file-access.ts', async original => {
  const module = await original<typeof import('../packages/core/file-access.ts')>();
  return { ...module, withResourceGrant: async <T>(grant: ResourceGrant, dataDir: string, path: string | undefined, write: boolean, signal: AbortSignal, action: (path: string) => Promise<T>) => {
    if (signal.aborted) throw Error('Cancelled');
    await hooks.beforeRead?.(signal);
    const { resolveGrant } = await import('../packages/core/security.ts');
    return action(await resolveGrant(grant, path, write, dataDir));
  } };
});
vi.mock('../packages/core/context-result-custody.ts', async original => {
  const module = await original<typeof import('../packages/core/context-result-custody.ts')>();
  return { ...module, openContextResultCustody: async (path: string) => {
    const storage = await module.openContextResultCustody(path);
    return { ...storage,
      put: async (...args: Parameters<typeof storage.put>) => { await storage.put(...args); hooks.afterPut?.(); },
      get: async (key: string) => { const bytes = await storage.get(key); hooks.afterGet?.(); return bytes; },
    };
  } };
});
// Only the native staging job is substituted for the schema-only fixture.
// The real SQLite schema, Service dispatch, source grant and canonical vault
// still drive the model delivery under test.
vi.mock('../packages/capabilities/database.ts', async original => {
  const module = await original<typeof import('../packages/capabilities/database.ts')>();
  return { ...module, databaseJob: async (...args: Parameters<typeof module.databaseJob>) =>
    hooks.databaseResult ?? await module.databaseJob(...args) };
});

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { hooks.afterPut = undefined; hooks.afterGet = undefined; hooks.beforeRead = undefined; hooks.databaseResult = undefined; for (const close of cleanup.splice(0)) await close(); });
function fixture(options: { enabled?: boolean; deferred?: boolean; focusedModelResults?: boolean; additionalTool?: () => Promise<unknown> } = {}) {
  const release = configureHostCapabilityFlags(options.enabled === false ? {} : { 'context.compilerV1': true, 'tools.deferredV1': options.deferred !== false });
  const folder = mkdtempSync(join(tmpdir(), 'm04-result-host-')), project = join(folder, 'project');
  mkdirSync(project);
  const store = new Store(join(folder, 'profile'));
  let callbacks!: RuntimeCallbacks;
  const runtime: RuntimeAdapter = { configure(value) { callbacks = value; }, models: async () => [], start: async () => {}, followUp: async () => {}, cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {} };
  const service = new Service(store, runtime, { additionalTool: options.additionalTool, focusedModelResults: options.focusedModelResults, toolEffectFlags: { 'audit.effectsV1': true, 'security.authorityV1': true }, toolEffectAuthenticator: testEffectAuthenticator() });
  const ctx = { threadId: 'thread', runId: 'run', epoch: 1 }, info = statSync(project, { bigint: true });
  const grant: ResourceGrant = { id: 'project', threadId: ctx.threadId, kind: 'project', path: project, label: 'Granted source', writable: false, createdAt: '', identity: { dev: String(info.dev), ino: String(info.ino) } };
  store.internal('fixture', ctx.threadId, () => {
    store.put('thread', ctx.threadId, ctx.threadId, { id: ctx.threadId, title: 'Fixture', status: 'working', modelId: 'test/model', accountId: null, ...ctx });
    store.put('resource', grant.id, ctx.threadId, grant);
  });
  cleanup.push(async () => { try { await service.dispose(); store.close(); rmSync(folder, { recursive: true, force: true, maxRetries: 5 }); } finally { release(); } });
  const read = async (text = 'BEGIN\n' + 'source café 😀\n'.repeat(4000) + 'END') => {
    writeFileSync(join(project, 'source.txt'), text);
    return await service.tool({ name: 'repository_read', args: { resourceId: grant.id, path: 'source.txt' } }, ctx) as { status: string; handle: string | null; preview: string; totalBytes: number; omittedBytes: number };
  };
  const modelTool = (name: string, args: Record<string, unknown>) => callbacks.onTool({ name, args }, ctx);
  const modelRead = (text: string) => {
    writeFileSync(join(project, 'source.txt'), text);
    return modelTool('repository_read', { resourceId: grant.id, path: 'source.txt' });
  };
  const range = (handle: string, offset: number, length: number) => service.tool({ name: 'context_result_read', args: { handle, offset, length } }, ctx);
  const modelRange = (handle: string, offset: number, length: number) => modelTool('context_result_read', { handle, offset, length });
  const owner = (patch: Partial<Thread>) => store.internal('fixture.owner', ctx.threadId, () => store.put('thread', ctx.threadId, ctx.threadId, { ...service.thread(ctx.threadId), ...patch }));
  const emit = (sequence: number) => callbacks.onEvent({ ...ctx, type: 'context.request', provider: 'hermes', sequence, promptBytes: 42, knownInputs: 1 });
  return { service, store, ctx, grant, folder, project, read, modelTool, modelRead, range, modelRange, owner, emit };
}

it('spills a real domain result and returns its exact captured JSON through a bounded range', async () => {
  const f = fixture(), result = await f.read();
  const captured = f.store.all<DataRecord>('data', f.ctx.threadId)[0]!, bytes = Buffer.from(JSON.stringify(captured));
  expect(result).toMatchObject({ status: 'AVAILABLE', totalBytes: bytes.length });
  expect(result.handle).toEqual(expect.any(String));
  expect(Buffer.byteLength(result.preview)).toBeLessThanOrEqual(16384);
  expect(result.preview).toContain('BEGIN'); expect(result.preview).toContain('END'); expect(result.omittedBytes).toBeGreaterThan(0);
  const full = await f.range(result.handle!, 0, bytes.length);
  expect(full).toEqual({ status: 'OK', offset: 0, totalBytes: bytes.length, omittedBytes: 0, text: bytes.toString() });
  expect(f.store.all('toolEffect', f.ctx.threadId)).toContainEqual(expect.objectContaining({ toolId: 'repository_read', state: 'SUCCEEDED' }));
});

it('focuses only the model delivery and retains canonical bytes exactly once', async () => {
  const f = fixture({ focusedModelResults: true });
  let writes = 0;
  hooks.afterPut = () => { writes++; };
  const text = 'const café = "😀";\n' + 'following source line\n'.repeat(4000) + 'ORIGINAL_END';
  const value = await f.modelRead(text);
  const captured = f.store.all<DataRecord>('data', f.ctx.threadId)[0]!;
  const bytes = Buffer.from(JSON.stringify(captured));
  const rawDigest = createHash('sha256').update(bytes).digest('hex');
  expect(value).toMatchObject({
    kind: 'code', source: { handle: expect.any(String), digest: rawDigest, totalBytes: bytes.length },
    data: { id: captured.id, revision: captured.revision, path: 'source.txt', output: { lineStart: 1, text: expect.stringContaining('const café = "😀";') } },
    omission: { rawBytes: null },
  });
  const handle = (value as { source: { handle: string } }).source.handle;
  expect(Buffer.byteLength(JSON.stringify(value))).toBeLessThanOrEqual(8 * 1024);
  expect(JSON.stringify(value)).not.toContain('ORIGINAL_END');
  expect(writes).toBe(1);
  expect(await f.modelRange(handle, 0, bytes.length)).toEqual({
    status: 'OK', offset: 0, totalBytes: bytes.length, omittedBytes: 0, text: bytes.toString(),
  });
  const split = bytes.indexOf(Buffer.from('😀')) + 1;
  expect(await f.modelRange(handle, split, 1)).toEqual({
    status: 'OK', offset: split, totalBytes: bytes.length, omittedBytes: bytes.length - 1,
    encoding: 'base64', data: bytes.subarray(split, split + 1).toString('base64'),
  });
  expect(writes).toBe(1);
  const legacy = await f.read(text);
  expect(legacy).toMatchObject({ status: 'AVAILABLE', handle: expect.any(String), preview: expect.stringContaining('ORIGINAL_END') });
  expect(Buffer.byteLength(legacy.preview)).toBeLessThanOrEqual(16384);
  f.owner({ accountId: 'different-account' });
  expect(await f.range(handle, 0, 16)).toEqual({ status: 'UNAVAILABLE' });
});

it('keeps short model results exact and requires the separate option and both existing gates', async () => {
  const f = fixture({ focusedModelResults: true });
  expect(await f.modelRead('short source 😀')).toEqual(f.store.all<DataRecord>('data', f.ctx.threadId)[0]);
  __setCapabilityFlagForTests('tools.deferredV1', false);
  const source = 'unchanged base behavior\n'.repeat(2000);
  expect(await f.modelRead(source)).toEqual(f.store.all<DataRecord>('data', f.ctx.threadId).at(-1));
});

it('returns the canonical envelope on the model boundary without explicit opt-in', async () => {
  const f = fixture();
  const result = await f.modelRead('FIRST\n' + 'ordinary source\n'.repeat(4000) + 'LAST');
  expect(result).toMatchObject({ status: 'AVAILABLE', handle: expect.any(String), preview: expect.stringContaining('LAST') });
  expect(result).not.toHaveProperty('source');
});

it('measures focused and canonical deliveries with one identical full recovery request each', async () => {
  const focused = fixture({ focusedModelResults: true }), canonical = fixture();
  const input = 'const café = "😀";\n' + 'next source line\n'.repeat(3000) + 'original end';
  const view = await focused.modelRead(input) as { source: { handle: string } };
  const preview = await canonical.modelRead(input) as { handle: string };
  const focusedRaw = JSON.stringify(focused.store.all<DataRecord>('data', focused.ctx.threadId)[0]);
  const canonicalRaw = JSON.stringify(canonical.store.all<DataRecord>('data', canonical.ctx.threadId)[0]);
  const length = Buffer.byteLength(focusedRaw);
  expect(Buffer.byteLength(canonicalRaw)).toBe(length);
  const focusedRead = await focused.modelRange(view.source.handle, 0, length);
  const canonicalRead = await canonical.modelRange(preview.handle, 0, length);
  expect(focusedRead).toMatchObject({ status: 'OK', omittedBytes: 0, text: focusedRaw });
  expect(canonicalRead).toMatchObject({ status: 'OK', omittedBytes: 0, text: canonicalRaw });
  const deliveryBytes = Buffer.byteLength(JSON.stringify(view));
  const previewBytes = Buffer.byteLength(JSON.stringify(preview));
  const followUpBytes = Buffer.byteLength(JSON.stringify(focusedRead));
  expect(deliveryBytes).toBeLessThan(previewBytes);
  expect(followUpBytes).toBe(Buffer.byteLength(JSON.stringify(canonicalRead)));
});

it('never describes a recoverable focused source when spill fails', async () => {
  const f = fixture({ focusedModelResults: true });
  hooks.afterPut = () => { throw new Error('synthetic custody write failure'); };
  const result = await f.modelRead('SOURCE\n' + 'large source\n'.repeat(4000));
  expect(result).toMatchObject({ status: 'FULL_RESULT_UNAVAILABLE', handle: null });
  expect(result).not.toHaveProperty('source');
});

it('suppresses the candidate view when original authority is revoked during spill', async () => {
  const f = fixture({ focusedModelResults: true });
  hooks.afterPut = () => f.store.internal('fixture.revoke', f.ctx.threadId, () => f.store.remove('resource', f.grant.id));
  expect(await f.modelRead('private source\n'.repeat(4000))).toMatchObject({ status: 'FULL_RESULT_UNAVAILABLE', handle: null, preview: '' });
});

it('expires model-facing handles under the canonical custody TTL', async () => {
  const f = fixture({ focusedModelResults: true });
  const result = await f.modelRead('original unicode sample é😀\n'.repeat(4000)) as { source: { handle: string } };
  expect(await f.range(result.source.handle, 0, 16)).toMatchObject({ status: 'OK' });
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 60 * 60_000);
  try { expect(await f.range(result.source.handle, 0, 16)).toEqual({ status: 'UNAVAILABLE' }); }
  finally { clock.mockRestore(); }
});

it('keeps visible schema and exact raw recovery for a large SQLite schema-only result', async () => {
  const f = fixture({ focusedModelResults: true });
  const path = join(f.project, 'schema.sqlite');
  const db = new DatabaseSync(path);
  let schema: { type: string; name: string; tableName: string; sql: string }[];
  try {
    db.exec('BEGIN');
    for (let index = 0; index < 300; index++) {
      db.exec(`CREATE TABLE sample_${index} (record_title_for_schema_evidence TEXT, record_description_for_schema_evidence TEXT)`);
    }
    db.exec('COMMIT');
    schema = db.prepare("SELECT type,name,tbl_name AS tableName,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all() as typeof schema;
  } finally { db.close(); }
  hooks.databaseResult = {
    resourceVersion: createHash('sha256').update(readFileSync(path)).digest('hex'),
    integrity: 'ok', schema, rows: [], totalRows: null, rowsTruncated: false, journalMode: 'delete',
  };
  const value = await f.modelTool('database_inspect', { resourceId: f.grant.id, path: 'schema.sqlite' }) as {
    source: { handle: string; totalBytes: number }; data: { schema: typeof schema };
  };
  expect(value).toMatchObject({
    kind: 'database', source: { handle: expect.any(String) },
    data: { schema: expect.arrayContaining([schema[0]]), rows: [], totalRows: null },
  });
  const included = value.data.schema.length;
  expect(included).toBeLessThan(schema.length);
  expect(value.data.schema).toEqual(schema.slice(0, included));
  expect(value).toMatchObject({ omission: { items: { unit: 'schema', available: schema.length,
    included, omitted: schema.length - included, offset: 0, nextOffset: included } } });
  expect(value.source.totalBytes).toBeGreaterThan(16 * 1024);
  expect(Buffer.byteLength(JSON.stringify(value))).toBeLessThanOrEqual(8 * 1024);
  const captured = f.store.all<DataRecord>('data', f.ctx.threadId)[0]!;
  const bytes = Buffer.from(JSON.stringify(captured));
  expect(await f.modelRange(value.source.handle, 0, bytes.length)).toMatchObject({ status: 'OK', text: bytes.toString(), omittedBytes: 0 });
});

it('keeps form identities and raw recovery for a large PDF inspection', async () => {
  const f = fixture({ focusedModelResults: true });
  const document = await PDFDocument.create(), page = document.addPage([300, 300]), form = document.getForm();
  const totalFields = 100;
  for (let index = 0; index < totalFields; index++) {
    const field = form.createTextField(`project_form_field_${index}`);
    field.setText('synthetic field value '.repeat(12));
    field.addToPage(page, { x: 20, y: 20, width: 200, height: 24 });
  }
  writeFileSync(join(f.project, 'forms.pdf'), await document.save());
  const result = await f.modelTool('pdf_inspect', { resourceId: f.grant.id, path: 'forms.pdf' }) as {
    source: { handle: string; totalBytes: number };
    data: { fields: { name: string; type: string; readOnly: boolean; value?: string }[] };
  };
  expect(result).toMatchObject({
    kind: 'pdf', source: { handle: expect.any(String) },
    data: { fields: expect.arrayContaining([expect.objectContaining({ name: 'project_form_field_0' })]) },
  });
  const { fields } = result.data;
  expect(fields.length).toBeLessThan(totalFields);
  expect(fields).toEqual(fields.map(({ value }, index) => ({ name: `project_form_field_${index}`,
    type: 'PDFTextField', readOnly: false, ...(value === undefined ? {} : { value: 'synthetic field value '.repeat(12) }) })));
  expect(result).toMatchObject({ data: { omittedFormFields: totalFields - fields.length,
    omittedFormFieldDetails: fields.filter(field => field.value === undefined).length } });
  expect(result.source.totalBytes).toBeGreaterThan(16 * 1024);
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(8 * 1024);
  const captured = f.store.all<DataRecord>('data', f.ctx.threadId)[0]!;
  const bytes = Buffer.from(JSON.stringify(captured));
  expect(await f.modelRange(result.source.handle, 0, bytes.length)).toMatchObject({ status: 'OK', text: bytes.toString(), omittedBytes: 0 });
});

it('retains original captured bytes when an authorized file is edited in place', async () => {
  const f = fixture(), result = await f.read(), captured = JSON.stringify(f.store.all<DataRecord>('data', f.ctx.threadId)[0]);
  writeFileSync(join(f.project, 'source.txt'), 'Later content is not substituted into captured evidence.');
  expect(await f.range(result.handle!, 0, Buffer.byteLength(captured))).toMatchObject({ status: 'OK', text: captured });
});

it('observes only the delivered preview envelope when compiler and retention are both enabled', async () => {
  const f = fixture(); f.emit(1);
  const delivered = await f.read(); expect(delivered.status).toBe('AVAILABLE');
  f.emit(4);
  const relevance = f.store.get<{ value: RuntimeUsage }>('usage', f.ctx.threadId)?.value.lastRequest?.relevance;
  expect(relevance).toMatchObject({ source: 'HOST_READ_RESULTS', measurement: 'BYTE_ONLY', observedAtSequence: 4,
    inspectedResults: 1, estimatedSavingsBytes: Buffer.byteLength(JSON.stringify(delivered)) });
  expect(relevance?.estimatedSavingsBytes).not.toBe(delivered.totalBytes);
  const persisted = JSON.stringify(relevance);
  expect(persisted).not.toContain('source café'); expect(persisted).not.toContain(delivered.preview);
  expect(persisted).not.toContain(delivered.handle!);
});

it.each(['removed', 'changed', 'foreign'] as const)('denies retained bytes after the original grant is %s', async change => {
  const f = fixture(), result = await f.read();
  f.store.internal('fixture.revoke', f.ctx.threadId, () => {
    if (change === 'removed') f.store.remove('resource', f.grant.id);
    else f.store.put('resource', f.grant.id, f.ctx.threadId, { ...f.grant, ...(change === 'foreign' ? { threadId: 'foreign' } : { writable: true }) });
  });
  expect(await f.range(result.handle!, 0, 16)).toEqual({ status: 'UNAVAILABLE' });
});

it('denies a physically replaced source even when its grant envelope is unchanged', async () => {
  const f = fixture(), result = await f.read();
  renameSync(join(f.project, 'source.txt'), join(f.project, 'original.txt')); writeFileSync(join(f.project, 'source.txt'), 'Replacement source');
  expect(await f.range(result.handle!, 0, 16)).toEqual({ status: 'UNAVAILABLE' });
});

it.each(['model', 'account', 'workspace', 'project', 'thinking', 'mode'] as const)('denies a retained result after the current %s binding changes', async binding => {
  const f = fixture(), result = await f.read();
  const changes: Record<typeof binding, Partial<Thread>> = { model: { modelId: 'test/other' }, account: { accountId: 'other' }, workspace: { workspaceId: 'other' }, project: { projectId: 'other' }, thinking: { thinkingLevel: 'high' }, mode: { mode: 'plan' } };
  f.owner(changes[binding]);
  expect(await f.range(result.handle!, 0, 16)).toEqual({ status: 'UNAVAILABLE' });
});

it('rejects replaced grant roots and new hard links to captured sources', async () => {
  const f = fixture(), result = await f.read();
  linkSync(join(f.project, 'source.txt'), join(f.project, 'alias.txt'));
  expect(await f.range(result.handle!, 0, 16)).toEqual({ status: 'UNAVAILABLE' });
  rmSync(join(f.project, 'alias.txt'));
  renameSync(f.project, join(f.folder, 'original-project')); mkdirSync(f.project); writeFileSync(join(f.project, 'source.txt'), 'replacement');
  expect(await f.range(result.handle!, 0, 16)).toEqual({ status: 'UNAVAILABLE' });
});

it('suppresses a preview when the captured physical source is replaced during persistence', async () => {
  const f = fixture(); hooks.afterPut = () => { renameSync(join(f.project, 'source.txt'), join(f.project, 'original.txt')); writeFileSync(join(f.project, 'source.txt'), 'replacement'); };
  expect(await f.read()).toMatchObject({ status: 'FULL_RESULT_UNAVAILABLE', handle: null, preview: '' });
});

it('does not reconstruct live invocation authority from persisted result metadata after Service reopen', async () => {
  const f = fixture(), result = await f.read(); await f.service.dispose();
  const reopened = new Service(f.store, f.service.runtime, { toolEffectFlags: { 'audit.effectsV1': true, 'security.authorityV1': true }, toolEffectAuthenticator: testEffectAuthenticator() });
  try { expect(await reopened.tool({ name: 'context_result_read', args: { handle: result.handle!, offset: 0, length: 16 } }, f.ctx)).toEqual({ status: 'UNAVAILABLE' }); }
  finally { await reopened.dispose(); }
});

it('suppresses both preview and handle when grant authority disappears during spill persistence', async () => {
  const f = fixture(); hooks.afterPut = () => f.store.internal('fixture.revoke', f.ctx.threadId, () => f.store.remove('resource', f.grant.id));
  const result = await f.read();
  expect(result).toMatchObject({ status: 'FULL_RESULT_UNAVAILABLE', handle: null, preview: '' });
});

it('rechecks the original grant after retained bytes are read', async () => {
  const f = fixture(), result = await f.read();
  hooks.afterGet = () => f.store.internal('fixture.revoke', f.ctx.threadId, () => f.store.remove('resource', f.grant.id));
  expect(await f.range(result.handle!, 0, 16)).toEqual({ status: 'UNAVAILABLE' });
});

it('does not derive authority for an integration result from caller supplied resourceId', async () => {
  const output = { status: 'failed', stdout: 'BEGIN\n' + 'x'.repeat(40000), stderr: '\nLAST_FAILURE: exact diagnostic' };
  const f = fixture({ additionalTool: async () => output });
  const result = await f.service.tool({ name: 'integration_list', args: { resourceId: f.grant.id } }, f.ctx) as { status: string; handle: null; preview: string };
  expect(result).toMatchObject({ status: 'FULL_RESULT_UNAVAILABLE', handle: null });
  const serialized = JSON.stringify(output), head = serialized.slice(0, 8192), tail = serialized.slice(-8192);
  expect(result.preview).toBe(head + tail);
  expect(Buffer.byteLength(result.preview)).toBe(16384);
  expect(result.preview).toContain('BEGIN'); expect(result.preview).toContain('LAST_FAILURE: exact diagnostic');
});

it('freezes catalog authority before an integration callback can mutate the call object', async () => {
  const call = { name: 'integration_list', args: {} };
  const f = fixture({ additionalTool: async () => { call.name = 'ui_discover'; return 'untrusted integration output '.repeat(2000); } });
  const result = await f.service.tool(call, f.ctx);
  expect(result).toMatchObject({ status: 'FULL_RESULT_UNAVAILABLE', handle: null });
});

it('does not let a mutated original call bypass the grant required by its retained handle', async () => {
  const f = fixture(), call = { name: 'repository_read', args: { resourceId: f.grant.id, path: 'source.txt' } };
  writeFileSync(join(f.project, 'source.txt'), 'captured private source '.repeat(2000));
  const result = await f.service.tool(call, f.ctx) as { handle: string };
  expect(result.handle).toEqual(expect.any(String));
  call.name = 'ui_discover';
  f.store.internal('fixture.revoke', f.ctx.threadId, () => f.store.remove('resource', f.grant.id));
  expect(await f.range(result.handle, 0, 16)).toEqual({ status: 'UNAVAILABLE' });
});

it.each([{ enabled: true, length: 32 }, { enabled: true, length: 48000 }, { enabled: false, length: 32 }, { enabled: false, length: 48000 }])('suppresses a cached $length-byte effect result without fresh resource authority (retention enabled: $enabled)', async ({ enabled, length }) => {
  const f = fixture({ enabled }), call = { name: 'repository_read', args: { resourceId: f.grant.id, path: 'source.txt' } };
  writeFileSync(join(f.project, 'source.txt'), 'private source'.padEnd(length, '.'));
  await f.service.tool(call, f.ctx);
  const effect = f.store.all<{ invocationId: string }>('toolEffect', f.ctx.threadId)[0]!;
  const receipts = f.store.all('toolEffect', f.ctx.threadId);
  f.store.internal('fixture.revoke', f.ctx.threadId, () => f.store.remove('resource', f.grant.id));
  expect(await f.service.tool({ ...call, args: { ...call.args, invocationId: effect.invocationId } }, f.ctx)).toMatchObject({ status: 'FULL_RESULT_UNAVAILABLE', handle: null, preview: '' });
  expect(f.store.all('toolEffect', f.ctx.threadId)).toEqual(receipts);
});


it('leaves small authorized domain results unchanged and keeps the default-off path unchanged', async () => {
  const f = fixture({ enabled: false }), result = await f.read();
  expect(result).toEqual(f.store.all<DataRecord>('data', f.ctx.threadId)[0]);
});

it('does not wrap a small result merely because retained retrieval is enabled', async () => {
  const f = fixture(), result = await f.read('small source');
  expect(result).toEqual(f.store.all<DataRecord>('data', f.ctx.threadId)[0]);
});

it('does not replay a cached range after its original grant is revoked', async () => {
  const f = fixture(), result = await f.read(), call = { name: 'context_result_read', args: { handle: result.handle!, offset: 0, length: 16 } };
  expect(await f.service.tool(call, f.ctx)).toMatchObject({ status: 'OK' });
  const effect = f.store.all<{ invocationId: string; toolId: string }>('toolEffect', f.ctx.threadId).find(effect => effect.toolId === 'context_result_read')!;
  const receipts = f.store.all('toolEffect', f.ctx.threadId);
  f.store.internal('fixture.revoke', f.ctx.threadId, () => f.store.remove('resource', f.grant.id));
  expect(await f.service.tool({ ...call, args: { ...call.args, invocationId: effect.invocationId } }, f.ctx)).toEqual({ status: 'UNAVAILABLE' });
  expect(f.store.all('toolEffect', f.ctx.threadId)).toEqual(receipts);
});


it.each([true, false])('admits at most four actual context reads with deferred schemas %s', async deferred => {
  const f = fixture({deferred});
  for (let index = 0; index < 5; index++) writeFileSync(join(f.project, `bounded-${index}.txt`), `Source ${index}`);
  let release!: () => void, fifthEntered!: (value: string) => void, entered = 0;
  const held = new Promise<void>(resolve => {release = resolve;}), unexpected = new Promise<string>(resolve => {fifthEntered = resolve;});
  hooks.beforeRead = async () => {if (++entered === 5) fifthEntered('ADMITTED_FIFTH_READ'); await held;};
  const invoke = (index: number) => f.service.tool({name: 'repository_read', args: {resourceId: f.grant.id, path: `bounded-${index}.txt`}}, f.ctx);
  const pending = Array.from({length: 4}, (_, index) => invoke(index));
  let fifth: Promise<unknown> | undefined;
  try {
    await vi.waitFor(() => expect(entered).toBe(4));
    fifth = invoke(4).then(() => 'DELIVERED', error => error.code);
    expect(await Promise.race([fifth, unexpected])).toBe('CONTEXT_READ_LIMIT');
    expect(entered).toBe(4);
  } finally {release(); await Promise.allSettled([...pending, ...(fifth ? [fifth] : [])]); hooks.beforeRead = undefined;}
  await expect(invoke(4)).resolves.toBeDefined();
});


it('releases a context-read admission after a guarded read fails', async () => {
  const f = fixture({deferred: false});
  hooks.beforeRead = async () => {throw Error('Intended guarded-read failure');};
  for (let index = 0; index < 4; index++) {
    writeFileSync(join(f.project, `failed-${index}.txt`), 'Source');
    await expect(f.service.tool({name: 'repository_read', args: {resourceId: f.grant.id, path: `failed-${index}.txt`}}, f.ctx)).rejects.toThrow('Intended guarded-read failure');
  }
  hooks.beforeRead = undefined;
  await expect(f.read('Next read remains available.')).resolves.toBeDefined();
});

it('releases a context-read admission after successful physical settlement', async () => {
  const f = fixture({deferred: false});
  writeFileSync(join(f.project, 'settled.txt'), 'Source');
  for (let index = 0; index < 5; index++) {
    await expect(f.service.tool({name: 'repository_read', args: {resourceId: f.grant.id, path: 'settled.txt'}}, f.ctx)).resolves.toBeDefined();
  }
});

it('holds a cancelled context-read admission until physical work settles', async () => {
  const f = fixture({deferred: false}), controller = new AbortController();
  (f.service as unknown as {aborts: Map<string, AbortController>}).aborts.set(f.ctx.threadId, controller);
  writeFileSync(join(f.project, 'cancelled.txt'), 'Source');
  let entered = 0, release!: () => void, abortObserved = false;
  const held = new Promise<void>(resolve => {release = resolve;});
  hooks.beforeRead = async signal => {
    entered++;
    signal?.addEventListener('abort', () => {abortObserved = true;}, {once: true});
    await held;
    if (abortObserved || signal?.aborted) throw Error('Cancelled');
  };
  const invoke = () => f.service.tool({name: 'repository_read', args: {resourceId: f.grant.id, path: 'cancelled.txt'}}, f.ctx);
  const pending = Array.from({length: 4}, () => invoke());
  try {
    await vi.waitFor(() => expect(entered).toBe(4));
    await expect(invoke()).rejects.toMatchObject({code: 'CONTEXT_READ_LIMIT'});
    controller.abort();
    await expect(invoke()).rejects.toMatchObject({code: 'CONTEXT_READ_LIMIT'});
    release();
    for (const result of await Promise.allSettled(pending)) expect(result.status).toBe('rejected');
    (f.service as unknown as {aborts: Map<string, AbortController>}).aborts.delete(f.ctx.threadId);
    hooks.beforeRead = undefined;
    await expect(invoke()).resolves.toBeDefined();
  } finally {release(); await Promise.allSettled(pending); hooks.beforeRead = undefined; (f.service as unknown as {aborts: Map<string, AbortController>}).aborts.delete(f.ctx.threadId);}
});

it('revokes an owner during an awaited context read without late bytes and releases after settlement', async () => {
  const f = fixture({deferred: false});
  writeFileSync(join(f.project, 'revoked.txt'), 'Source');
  let entered = 0, release!: () => void;
  const held = new Promise<void>(resolve => {release = resolve;});
  hooks.beforeRead = async () => {entered++; await held;};
  const invoke = () => f.service.tool({name: 'repository_read', args: {resourceId: f.grant.id, path: 'revoked.txt'}}, f.ctx);
  const pending = Array.from({length: 4}, () => invoke());
  try {
    await vi.waitFor(() => expect(entered).toBe(4));
    await expect(invoke()).rejects.toMatchObject({code: 'CONTEXT_READ_LIMIT'});
    f.owner({runId: 'replacement-run'});
    await expect(invoke()).rejects.toMatchObject({code: 'CANCELLED_RUN'});
    release();
    for (const result of await Promise.allSettled(pending)) expect(result.status).toBe('rejected');
    f.owner({runId: f.ctx.runId});
    hooks.beforeRead = undefined;
    await expect(invoke()).resolves.toBeDefined();
  } finally {release(); await Promise.allSettled(pending); hooks.beforeRead = undefined;}
});

it('keeps the legacy read behavior when the context compiler is disabled', async () => {
  const f = fixture({enabled: false}); let entered = 0, release!: () => void;
  const held = new Promise<void>(resolve => {release = resolve;});
  hooks.beforeRead = async () => {entered++; await held;};
  const pending = Array.from({length: 5}, (_, index) => {
    writeFileSync(join(f.project, `legacy-${index}.txt`), 'Source');
    return f.service.tool({name: 'repository_read', args: {resourceId: f.grant.id, path: `legacy-${index}.txt`}}, f.ctx);
  });
  try {await vi.waitFor(() => expect(entered).toBe(5));}
  finally {release(); await Promise.allSettled(pending); hooks.beforeRead = undefined;}
});
