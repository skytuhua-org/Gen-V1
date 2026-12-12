import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATABASE_LIMITS, databaseQueryResultV1Schema, type DatabaseConnectionV1, type DatabaseSchemaV1 } from '../packages/contracts/database.ts';
import { HarnessError } from '../packages/contracts/index.ts';
import { DatabaseGateway, normalizeCell, normalizeRows, type AdapterQuery, type RawQueryResult } from '../packages/capabilities/database-gateway.ts';
import type { MysqlPreviewResult, MysqlTablePreview } from '../packages/capabilities/database-mysql.ts';
import { sha256Hex } from '../packages/core/hash.ts';

const factory = vi.hoisted(() => vi.fn());
vi.mock('../packages/capabilities/database-mysql.ts', () => ({ MysqlAdapter: vi.fn(function (network: unknown, password: string) { return factory(network, password); }) }));
interface Plan {
  test?: (signal?: AbortSignal) => Promise<{ serverVersion?: string }>;
  schema?: (signal?: AbortSignal) => Promise<DatabaseSchemaV1>;
  query?: (request: AdapterQuery) => Promise<RawQueryResult>;
  preview?: (request: MysqlTablePreview) => Promise<MysqlPreviewResult>;
  close?: () => Promise<void>;
}
const ordinary = (): RawQueryResult => ({ columns: [{ name: 'id', type: 'int' }], rows: [[1]], truncated: false });
const proven = (): MysqlPreviewResult => ({
  columns: [{ name: 'id', type: 'int', primaryKey: true, nullable: false }, { name: 'code', type: 'varchar', primaryKey: true, nullable: false }, { name: 'label', type: 'varchar', primaryKey: false, nullable: true }],
  rows: [[1, 'a', null], [2, 'b', 'second']], truncated: false,
  sourceTable: { engine: 'mysql', schema: 'fixture', name: 'orders', primaryKey: ['code', 'id'] }, sqlSha256: 'a'.repeat(64),
});
function make(network: unknown, password: string, plan: Plan) {
  return { network, password,
    test: vi.fn(async (signal?: AbortSignal) => plan.test ? plan.test(signal) : { serverVersion: '8.4.7' }),
    schema: vi.fn(async (signal?: AbortSignal): Promise<DatabaseSchemaV1> => plan.schema ? plan.schema(signal) : { version: 1, engine: 'mysql', schemas: [], truncated: false, digest: 'schema' }),
    query: vi.fn(async (request: AdapterQuery) => plan.query ? plan.query(request) : ordinary()),
    preview: vi.fn(async (request: MysqlTablePreview) => plan.preview ? plan.preview(request) : proven()),
    close: vi.fn(async () => { await plan.close?.(); }),
  };
}
let instances: ReturnType<typeof make>[], plans: Plan[];
beforeEach(() => { instances = []; plans = []; factory.mockReset().mockImplementation((network, password) => { const adapter = make(network, password, plans.shift() ?? {}); instances.push(adapter); return adapter; }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
function deferred<T>() { let resolve!: (value: T | PromiseLike<T>) => void, reject!: (cause: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const tick = async () => { for (let n = 0; n < 30; n++) await Promise.resolve(); };
function profile(id = randomUUID()): DatabaseConnectionV1 { return { id, version: 1, label: 'Synthetic fixture', engine: 'mysql', network: { host: 'database.example', port: 3306, database: 'fixture', user: 'reader', tls: 'verify-full', secretRefId: 'fixture-password' }, createdAt: '2026-11-29T00:00:00Z', updatedAt: '2026-11-29T00:00:00Z' }; }
const read = (extra = {}) => ({ sql: 'SELECT 1', limit: 10, timeoutMs: 1000, ...extra });
const preview = (extra = {}) => ({ table: { schema: 'fixture', name: 'orders' }, limit: 10, timeoutMs: 1000, ...extra });
const gateway = () => new DatabaseGateway(async () => 'synthetic-password');

describe('MySQL gateway request admission and retirement', () => {
  it('admits two requests and admits excess requests in FIFO order', async () => {
    const gates = Array.from({ length: 4 }, () => deferred<RawQueryResult>()), calls: string[] = [];
    plans.push({ query: async request => { calls.push(request.sql); return gates[Number(request.sql.slice(-1))].promise; } });
    const db = gateway(), connection = profile(), pending = gates.map((_gate, i) => db.query(connection, read({ sql: `SELECT ${i}` })));
    await tick(); expect(calls).toEqual(['SELECT 0', 'SELECT 1']); expect(instances).toHaveLength(1);
    gates[1].resolve(ordinary()); await pending[1]; await tick(); expect(calls).toEqual(['SELECT 0', 'SELECT 1', 'SELECT 2']);
    gates[0].resolve(ordinary()); await pending[0]; await tick(); expect(calls).toEqual(['SELECT 0', 'SELECT 1', 'SELECT 2', 'SELECT 3']);
    gates[2].resolve(ordinary()); gates[3].resolve(ordinary()); await Promise.all(pending); await db.close();
  });
  it('shares the two-permit bound across test, schema, query and preview', async () => {
    const first = deferred<{ serverVersion?: string }>(), second = deferred<DatabaseSchemaV1>();
    plans.push({ test: async () => first.promise, schema: async () => second.promise });
    const db = gateway(), connection = profile(), a = db.test(connection), b = db.schema(connection), c = db.preview(connection, preview());
    await tick(); expect(instances[0].test).toHaveBeenCalledOnce(); expect(instances[0].schema).toHaveBeenCalledOnce(); expect(instances[0].preview).not.toHaveBeenCalled();
    first.resolve({}); await a; await tick(); expect(instances[0].preview).toHaveBeenCalledOnce();
    second.resolve({ version: 1, engine: 'mysql', schemas: [], digest: 'x', truncated: false }); await Promise.all([b, c]);
  });
  it('holds a cancelled active request permit until its actual work settles', async () => {
    const held = deferred<RawQueryResult>(), calls: string[] = [];
    plans.push({ query: async request => { calls.push(request.sql); return request.sql === 'SELECT 0' || request.sql === 'SELECT 1' ? held.promise : ordinary(); } });
    const db = gateway(), connection = profile(), abort = new AbortController();
    const a = db.query(connection, read({ sql: 'SELECT 0', signal: abort.signal })), rejected = expect(a).rejects.toMatchObject({ code: 'CANCELLED' });
    const b = db.query(connection, read({ sql: 'SELECT 1' })), c = db.query(connection, read({ sql: 'SELECT 2' }));
    await tick(); abort.abort(); await rejected; await tick(); expect(calls).toEqual(['SELECT 0', 'SELECT 1']);
    expect(instances[0].query.mock.calls[0][0].signal?.aborted).toBe(true);
    held.resolve(ordinary()); await Promise.all([b, c]); expect(calls).toEqual(['SELECT 0', 'SELECT 1', 'SELECT 2']);
  });
  it('removes a cancelled queued request without acquiring credentials or running it', async () => {
    const held = deferred<RawQueryResult>(); plans.push({ query: async () => held.promise });
    const resolve = vi.fn(async () => 'synthetic-password'), db = new DatabaseGateway(resolve), connection = profile();
    const a = db.query(connection, read()), b = db.query(connection, read()), abort = new AbortController(), c = db.query(connection, read({ signal: abort.signal }));
    const rejected = expect(c).rejects.toMatchObject({ code: 'CANCELLED' }); await tick(); abort.abort(); await rejected;
    held.resolve(ordinary()); await Promise.all([a, b]); expect(instances[0].query).toHaveBeenCalledTimes(2); expect(resolve).toHaveBeenCalledOnce();
  });
  it('includes queue wait in the deadline without changing another request', async () => {
    vi.useFakeTimers(); const held = deferred<RawQueryResult>(); plans.push({ query: async () => held.promise });
    const db = gateway(), connection = profile(), a = db.query(connection, read()), b = db.query(connection, read()), c = db.query(connection, read({ timeoutMs: 20 }));
    const rejected = expect(c).rejects.toMatchObject({ code: 'DATABASE_TIMEOUT' }); await vi.advanceTimersByTimeAsync(21); await rejected;
    expect(instances[0].query).toHaveBeenCalledTimes(2); expect(instances[0].query.mock.calls[0][0].signal?.aborted).toBe(false);
    held.resolve(ordinary()); await Promise.all([a, b]);
  });
  it('discards a cancelled cold owner credential and lets the healthy follower acquire afresh', async () => {
    const secret = deferred<string>(), resolve = vi.fn().mockImplementationOnce(() => secret.promise).mockResolvedValue('fresh-password');
    const db = new DatabaseGateway(resolve), connection = profile(), abort = new AbortController(), a = db.query(connection, read({ signal: abort.signal }));
    const rejected = expect(a).rejects.toMatchObject({ code: 'CANCELLED' }), b = db.query(connection, read());
    await tick(); abort.abort(); await rejected; expect(resolve).toHaveBeenCalledOnce(); expect(factory).not.toHaveBeenCalled();
    secret.resolve('late-password'); await b; expect(resolve).toHaveBeenCalledTimes(2); expect(instances).toHaveLength(1); expect(instances[0].password).toBe('fresh-password');
  });
  it('times out credential acquisition promptly and never installs its late result', async () => {
    vi.useFakeTimers(); const secret = deferred<string>(), resolve = vi.fn(async () => secret.promise), db = new DatabaseGateway(resolve), pending = db.query(profile(), read({ timeoutMs: 20 }));
    const rejected = expect(pending).rejects.toMatchObject({ code: 'DATABASE_TIMEOUT' }); await vi.advanceTimersByTimeAsync(21); await rejected;
    secret.resolve('late-password'); await tick(); expect(factory).not.toHaveBeenCalled();
  });
  it('queues retirement behind earlier work and holds both permits through close', async () => {
    const held = deferred<RawQueryResult>(), closing = deferred<void>(), events: string[] = [];
    plans.push({ query: async request => { events.push(request.sql); return held.promise; }, close: async () => { events.push('close'); await closing.promise; } }, { query: async () => { events.push('new'); return ordinary(); } });
    const db = gateway(), old = profile(), a = db.query(old, read({ sql: 'SELECT 0' })), b = db.query(old, read({ sql: 'SELECT 1' }));
    const retired = db.close(old.id), replacement = { ...old, updatedAt: '2026-11-29T01:00:00Z' }, later = db.query(replacement, read());
    await tick(); expect(events).toEqual(['SELECT 0', 'SELECT 1']); held.resolve(ordinary()); await Promise.all([a, b]); await tick(); expect(events).toEqual(['SELECT 0', 'SELECT 1', 'close']); expect(instances).toHaveLength(1);
    closing.resolve(); await Promise.all([retired, later]); expect(events).toEqual(['SELECT 0', 'SELECT 1', 'close', 'new']); expect(instances).toHaveLength(2);
  });
  it('evicts a failed retirement before a subsequent profile installs its own adapter', async () => {
    plans.push({ close: async () => { throw new Error('old-password failed close'); } }, {});
    const resolve = vi.fn().mockResolvedValueOnce('old-password').mockResolvedValueOnce('new-password'), db = new DatabaseGateway(resolve), connection = profile();
    await db.test(connection); const close = db.close(connection.id), rejected = expect(close).rejects.toMatchObject({ message: '[REDACTED] failed close' });
    const next = db.test({ ...connection, updatedAt: 'new' }); await rejected; await next; expect(instances).toHaveLength(2); expect(instances[1].password).toBe('new-password');
  });
  it('refuses a changed cached profile until its explicit retirement barrier', async () => {
    const db = gateway(), connection = profile(); await db.test(connection);
    await expect(db.test({ ...connection, network: { ...connection.network!, database: 'other' } })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(instances).toHaveLength(1); await db.close(connection.id); await db.test({ ...connection, network: { ...connection.network!, database: 'other' } }); expect(instances[1].network).toMatchObject({ database: 'other' });
  });
  it('keeps unrelated profiles active while one profile is acquiring or retiring', async () => {
    const held = deferred<string>(), resolve = vi.fn((ref: string) => ref === 'held' ? held.promise : Promise.resolve('synthetic-password'));
    const db = new DatabaseGateway(resolve), first = profile(), second = profile(); first.network!.secretRefId = 'held';
    const pending = db.test(first), retired = db.close(first.id); expect(await db.test(second)).toEqual({ serverVersion: '8.4.7' });
    held.resolve('released-password'); await Promise.all([pending, retired]); expect(instances[0].close).not.toHaveBeenCalled(); expect(instances[1].close).toHaveBeenCalledOnce();
  });
  it('does no work for a pre-aborted request or an unsupported engine', async () => {
    const resolve = vi.fn(async () => 'synthetic-password'), db = new DatabaseGateway(resolve), abort = new AbortController(); abort.abort();
    await expect(db.query(profile(), read({ signal: abort.signal }))).rejects.toMatchObject({ code: 'CANCELLED' });
    await expect(db.test({ ...profile(), engine: 'postgres' })).rejects.toThrow('only MySQL'); expect(resolve).not.toHaveBeenCalled(); expect(factory).not.toHaveBeenCalled();
  });
  it.each([0, -1, 1.5, NaN, Infinity, 1001])('rejects invalid row limit %s before credentials', async limit => {
    const resolve = vi.fn(async () => 'synthetic-password'), db = new DatabaseGateway(resolve); await expect(db.query(profile(), read({ limit }))).rejects.toMatchObject({ code: 'INVALID_INPUT' }); expect(resolve).not.toHaveBeenCalled();
  });
  it.each([0, -1, 1.5, NaN, Infinity, 30001])('rejects invalid timeout %s before credentials', async timeoutMs => {
    const resolve = vi.fn(async () => 'synthetic-password'), db = new DatabaseGateway(resolve); await expect(db.query(profile(), read({ timeoutMs }))).rejects.toMatchObject({ code: 'INVALID_INPUT' }); expect(resolve).not.toHaveBeenCalled();
  });
  it.each([Array(201).fill(1), ['x'.repeat(1024 * 1024 + 1)], Array(3).fill('\0'.repeat(600_000)), [{ arbitrary: 'object' }], [Infinity]])('bounds scalar parameters before copying or credential resolution', async params => {
    const resolve = vi.fn(async () => 'synthetic-password'), db = new DatabaseGateway(resolve); await expect(db.query(profile(), read({ params }))).rejects.toMatchObject({ code: 'INVALID_INPUT' }); expect(resolve).not.toHaveBeenCalled();
  });
});

describe('MySQL gateway immutable ownership and redaction', () => {
  it('snapshots profile, table and query parameters before asynchronous acquisition', async () => {
    const secret = deferred<string>(), db = new DatabaseGateway(async () => secret.promise), connection = profile(), table = { schema: 'fixture', name: 'orders' }, params = ['first'];
    const a = db.preview(connection, preview({ table })), b = db.query(connection, read({ params }));
    connection.network!.database = 'changed'; connection.network!.host = 'other'; connection.network!.secretRefId = 'different'; connection.label = 'changed'; connection.updatedAt = 'later'; table.name = 'other'; params[0] = 'changed';
    secret.resolve('synthetic-password'); const [p, q] = await Promise.all([a, b]);
    expect(instances[0].network).toMatchObject({ database: 'fixture', host: 'database.example', secretRefId: 'fixture-password' });
    expect(instances[0].preview.mock.calls[0][0].table).toEqual({ schema: 'fixture', name: 'orders' }); expect(instances[0].query.mock.calls[0][0].params).toEqual(['first']);
    expect(p.source?.table).toMatchObject({ schema: 'fixture', name: 'orders' }); expect(p.connectionLabel).toBe('Synthetic fixture'); expect(q.connectionLabel).toBe('Synthetic fixture');
  });
  it('keeps immutable per-adapter secret redactors across independent connections', async () => {
    const first = deferred<{ serverVersion?: string }>(), second = deferred<{ serverVersion?: string }>();
    plans.push({ test: async () => first.promise }, { test: async () => second.promise });
    const extras = ['shared-secret'], resolve = vi.fn().mockResolvedValueOnce('first-password').mockResolvedValueOnce('second-password'), db = new DatabaseGateway(resolve, extras);
    extras[0] = 'changed-value'; const a = db.test(profile()), b = db.test(profile()), badA = expect(a).rejects.toMatchObject({ message: '[REDACTED] [REDACTED]' }), badB = expect(b).rejects.toMatchObject({ message: '[REDACTED] [REDACTED]' });
    await tick(); second.reject(new Error('second-password shared-secret')); first.reject(new Error('first-password shared-secret')); await Promise.all([badA, badB]);
  });
  it.each(['x', 'abc', '1234567'])('withholds diagnostics for short secret %s', async secret => {
    plans.push({ test: async () => { throw new Error(`secret ${secret}`); } });
    await expect(new DatabaseGateway(async () => secret).test(profile())).rejects.toMatchObject({ code: 'DATABASE_ERROR', message: 'The database request failed. Check the query and connection settings.' });
  });
  it('uses fixed credential failures before any adapter-specific sanitizer exists', async () => {
    const db = new DatabaseGateway(async () => { throw new Error('unavailable-credential-value'); });
    await expect(db.test(profile())).rejects.toMatchObject({ code: 'DATABASE_AUTH_FAILED', message: 'Database authentication failed. Check the saved credentials and permissions.' }); expect(factory).not.toHaveBeenCalled();
  });
  it('redacts constructor failures with the exact acquired password', async () => {
    factory.mockImplementation(() => { throw new Error('synthetic-password constructor'); });
    await expect(gateway().test(profile())).rejects.toMatchObject({ code: 'DATABASE_ERROR', message: '[REDACTED] constructor' });
  });
  it('preserves typed adapter errors without publishing their details or secret', async () => {
    plans.push({ query: async () => { throw new HarnessError('DATABASE_TLS_FAILED', 'synthetic-password handshake', { password: 'synthetic-password' }); } });
    const failure = await gateway().query(profile(), read()).catch(cause => cause);
    expect(failure).toMatchObject({ code: 'DATABASE_TLS_FAILED', message: '[REDACTED] handshake' }); expect(failure.details).toBeUndefined();
  });
});

describe('MySQL gateway normalized result and exact preview binding', () => {
  it('normalizes values without losing positional numeric or duplicate labels', async () => {
    plans.push({ query: async () => ({ columns: [{ name: '10', type: 'bigint' }, { name: '2', type: 'date' }, { name: '2', type: 'blob' }], rows: [[1234567890123456789n, new Date('2026-11-29T01:02:03Z'), Buffer.from('fixture')]] }) });
    const result = await gateway().query(profile(), read());
    expect(result.rows[0]).toEqual(['1234567890123456789', '2026-11-29T01:02:03.000Z', { kind: 'bytes', length: 7, sha256: sha256Hex('fixture'), previewHex: Buffer.from('fixture').toString('hex') }]);
    expect(result.columns.map(column => column.name)).toEqual(['10', '2', '2']); expect(databaseQueryResultV1Schema.safeParse(result).success).toBe(true);
  });
  it('clips display text at UTF-8 code-point boundaries and preserves prior length units', () => {
    const text = 'a'.repeat(4093) + '😀tail', result = normalizeCell(text);
    expect(result).toEqual({ kind: 'truncated', preview: 'a'.repeat(4093), length: text.length });
    expect(normalizeCell('é'.repeat(2048))).toBe('é'.repeat(2048)); expect(normalizeCell('😀'.repeat(1025))).toMatchObject({ kind: 'truncated', preview: '😀'.repeat(1024), length: 2050 });
  });
  it('aligns object rows by columns and never fabricates absent cells', () => {
    expect(normalizeRows([{ '2': 2, '10': 10 }], [{ name: '10', type: 'int' }, { name: '2', type: 'int' }])).toEqual([[10, 2]]);
    expect(() => normalizeRows([{ a: 1 }], [{ name: 'a', type: 'int' }, { name: 'b', type: 'int' }])).toThrow('invalid result');
    expect(() => normalizeRows([Array(2)], [{ name: 'a', type: 'int' }, { name: 'b', type: 'int' }])).toThrow('invalid result');
  });
  it.each([NaN, Infinity, -Infinity, new Date(NaN)])('refuses non-JSON numeric/date value %s', value => { expect(() => normalizeCell(value)).toThrow('invalid result'); });
  it('only normalizes the admitted row and column windows', async () => {
    const columns = Array.from({ length: 201 }, (_, i) => ({ name: String(i), type: 'int' })), row = Array(201).fill(1); Object.defineProperty(row, 200, { get() { throw new Error('excluded cell inspected'); } });
    const rows: unknown[][] = [row]; Object.defineProperty(rows, 1, { get() { throw new Error('excluded row inspected'); } });
    plans.push({ query: async () => ({ columns, rows }) });
    const result = await gateway().query(profile(), read({ limit: 1 })); expect(result.columns).toHaveLength(200); expect(result.rows).toEqual([Array(200).fill(1)]); expect(result.truncated).toBe(true);
  });
  it('enforces the complete escaped JSON budget with whole rows and accurate framing', async () => {
    const row = ['\0'.repeat(4000), '\0'.repeat(4000), '\0'.repeat(4000), '\0'.repeat(4000)], columns = row.map((_value, i) => ({ name: `column${i}`, type: 'varchar' }));
    plans.push({ query: async () => ({ columns, rows: Array.from({ length: 1000 }, () => row) }) });
    const result = await gateway().query(profile(), read({ limit: 1000 }));
    expect(result.truncatedReason).toBe('bytes'); expect(result.rowCount).toBe(result.rows.length); expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(DATABASE_LIMITS.maxSerializedBytes);
    const another = { ...result, rows: [...result.rows, result.rows[0]], rowCount: result.rowCount + 1 }; expect(Buffer.byteLength(JSON.stringify(another))).toBeGreaterThan(DATABASE_LIMITS.maxSerializedBytes); expect(databaseQueryResultV1Schema.safeParse(result).success).toBe(true);
  });
  it('publishes canonical MySQL source only for the explicit matched preview, including an empty table', async () => {
    const empty = proven(); empty.rows = []; plans.push({ preview: async () => empty }, {});
    const db = gateway(), connection = profile(), result = await db.preview(connection, preview());
    expect(result.source).toEqual({ table: { schema: 'fixture', name: 'orders', primaryKey: ['code', 'id'] } }); expect(result.rows).toEqual([]); expect(result.engine).toBe('mysql');
    expect(result).not.toHaveProperty('fileRevision'); expect(result).not.toHaveProperty('resourceVersion'); expect(result).not.toHaveProperty('sourceTable'); expect(databaseQueryResultV1Schema.safeParse(result).success).toBe(true);
    const raw = await db.query(connection, read({ source: result.source, sourceTable: proven().sourceTable })); expect(raw.source).toBeUndefined();
  });
  const invalidProofs: [string, (value: MysqlPreviewResult) => void][] = [
    ['wrong engine', value => { value.sourceTable.engine = 'sqlite' as 'mysql'; }],
    ['wrong schema', value => { value.sourceTable.schema = 'other'; }],
    ['wrong table', value => { value.sourceTable.name = 'other'; }],
    ['missing key', value => { value.sourceTable.primaryKey = []; }],
    ['duplicate key columns', value => { value.sourceTable.primaryKey = ['id', 'id']; }],
    ['unknown key column', value => { value.sourceTable.primaryKey = ['absent']; }],
    ['metadata key mismatch', value => { value.columns[0].primaryKey = false; }],
    ['nullable empty-table key', value => { value.rows = []; value.columns[0].nullable = true; }],
    ['unknown empty-table key nullability', value => { value.rows = []; delete value.columns[0].nullable; }],
    ['unsupported key type', value => { value.columns[0].type = 'float'; }],
    ['duplicate result labels', value => { value.columns[1].name = 'id'; }],
    ['extra positional cell', value => { (value.rows[0] as unknown[]).push('extra'); }],
    ['null key', value => { value.rows[0] = [null, 'a', null]; }],
    ['clipped key', value => { value.rows[0] = [1, '😀'.repeat(1025), null]; }],
    ['unsafe numeric key', value => { value.rows[0] = [Number.MAX_SAFE_INTEGER + 1, 'a', null]; }],
    ['canonical duplicate key tuple', value => { value.rows = [[1, 'a', null], ['1', 'a', 'duplicate']]; }],
    ['object row instead of verified positional row', value => { value.rows = [{ id: 1, code: 'a', label: null }]; }],
  ];
  it.each(invalidProofs)('withholds source.table for %s', async (_name, corrupt) => {
    const value = proven(); corrupt(value); plans.push({ preview: async () => value });
    const result = await gateway().preview(profile(), preview()); expect(result.source).toBeUndefined(); expect(result).not.toHaveProperty('fileRevision'); expect(databaseQueryResultV1Schema.safeParse(result).success).toBe(true);
  });
  it('does not reserve provenance bytes for duplicate or otherwise invalid retained keys', async () => {
    const value = proven(), text = '\0'.repeat(4000); value.rows = Array.from({ length: 1000 }, () => [1, 'a', text]);
    plans.push({ preview: async () => value }, { query: async () => value });
    const p = await gateway().preview(profile(), preview({ limit: 1000 })), q = await gateway().query(profile(), read({ limit: 1000, sql: 'SELECT 1' }));
    expect(p.source).toBeUndefined(); expect(p.rowCount).toBe(q.rowCount); expect(p.rows).toEqual(q.rows);
  });
  it('never derives provenance from arbitrary raw query output claiming a table or SQLite revision', async () => {
    const value = { ...proven(), fileRevision: 'untrusted', resourceVersion: 'untrusted', source: { table: { name: 'orders', primaryKey: ['id'] } } };
    plans.push({ query: async () => value }); const result = await gateway().query(profile(), read());
    expect(result.source).toBeUndefined(); expect(result).not.toHaveProperty('sourceTable'); expect(result).not.toHaveProperty('fileRevision'); expect(result).not.toHaveProperty('resourceVersion');
  });
  it('rejects a cross-database preview before credentials', async () => {
    const resolve = vi.fn(async () => 'synthetic-password'), db = new DatabaseGateway(resolve);
    await expect(db.preview(profile(), preview({ table: { schema: 'other', name: 'orders' } }))).rejects.toMatchObject({ code: 'INVALID_INPUT' }); expect(resolve).not.toHaveBeenCalled();
  });
});
