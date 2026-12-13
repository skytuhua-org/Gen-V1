import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionOptions, FieldPacket, QueryOptions } from 'mysql2';
import { MysqlAdapter } from '../packages/capabilities/database-mysql.ts';

const driver = vi.hoisted(() => ({ createConnection: vi.fn() }));
vi.mock('mysql2', () => ({ createConnection: driver.createConnection }));
type Row = Record<string, unknown>;
interface Answer { rows?: unknown[]; fields?: FieldPacket[]; error?: Error }
interface Fixture {
  tables: Row[]; columns: Row[]; keys: Row[]; fields: FieldPacket[]; rows: unknown[][];
  hook?: (sql: string, options: QueryOptions, connection: FakeConnection) => Answer | Promise<Answer> | undefined;
  connect?: Promise<void>; end?: Promise<void>;
}
function deferred<T = void>() { let resolve!: (value: T | PromiseLike<T>) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
function field(name: string, columnType: number, flags: number, columnLength: number, characterSet: number): FieldPacket { return { catalog: 'def', db: 'fixture', table: 'orders', orgTable: 'orders', name, orgName: name, columnType, flags, columnLength, characterSet, decimals: 0, constructor: { name: 'FieldPacket' } }; }
function fixture(): Fixture {
  return {
    tables: [{ tableSchema: 'fixture', tableName: 'orders', tableType: 'BASE TABLE', engine: 'InnoDB', approxRows: 3 }],
    columns: [
      { tableName: 'orders', columnName: 'id', dataType: 'int', columnType: 'int', nullable: 'NO', ordinal: 1, charset: null, collation: null, maxBytes: null, extra: '' },
      { tableName: 'orders', columnName: 'code', dataType: 'varchar', columnType: 'varchar(16)', nullable: 'NO', ordinal: 2, charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci', maxBytes: 64, extra: '' },
      { tableName: 'orders', columnName: 'label', dataType: 'varchar', columnType: 'varchar(32)', nullable: 'YES', ordinal: 3, charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci', maxBytes: 128, extra: '' },
    ],
    keys: [{ tableName: 'orders', indexName: 'PRIMARY', columnName: 'code', ordinal: 1, prefixLength: null, nonUnique: 0, indexType: 'BTREE' }, { tableName: 'orders', indexName: 'PRIMARY', columnName: 'id', ordinal: 2, prefixLength: null, nonUnique: 0, indexType: 'BTREE' }],
    fields: [field('id', 3, 3, 11, 63), field('code', 253, 3, 64, 45), field('label', 253, 0, 128, 45)],
    rows: [[1, 'a', 'first'], [2, 'b', null], [3, 'c', 'third']],
  };
}
class FakeConnection extends EventEmitter {
  readonly calls: QueryOptions[] = [];
  readonly prepared: QueryOptions[] = [];
  readonly destroy = vi.fn(() => { this.destroyed = true; });
  readonly end = vi.fn((callback: (error: Error | null) => void) => { void (this.data.end ?? Promise.resolve()).then(() => callback(null)); });
  destroyed = false;
  constructor(readonly data: Fixture) { super(); }
  connect(callback: (error: Error | null) => void) { void (this.data.connect ?? Promise.resolve()).then(() => callback(null)); }
  query(options: QueryOptions, callback?: (error: Error | null, rows: unknown[], fields: FieldPacket[]) => void) {
    this.calls.push(options); const command = new EventEmitter();
    queueMicrotask(() => {
      void this.answer(options).then(answer => {
        if (callback) { callback(answer.error ?? null, answer.rows ?? [], answer.fields ?? []); return; }
        if (answer.error) { command.emit('error', answer.error); return; }
        command.emit('fields', answer.fields ?? (answer.rows?.length && !Array.isArray(answer.rows[0]) ? Object.keys(answer.rows[0] as Row).map(name => field(name, 253, 0, 1025, 45)) : undefined));
        if (!answer.fields && !answer.rows) command.emit('result', { fieldCount: 0, affectedRows: 0, warningStatus: 0 });
        for (const row of answer.rows ?? []) command.emit('result', row);
        command.emit('end');
      });
    });
    return command;
  }
  execute(options: QueryOptions, callback?: (error: Error | null, rows: unknown[], fields: FieldPacket[]) => void) { this.prepared.push(options); return this.query(options, callback); }
  private async answer(options: QueryOptions): Promise<Answer> {
    const sql = options.sql; const custom = await this.data.hook?.(sql, options, this); if (custom) return custom;
    if (/^SET |^START |^ROLLBACK/.test(sql)) return {};
    if (sql === 'SELECT VERSION() AS version') return { rows: [{ version: '8.4.7-fixture' }] };
    if (sql.includes('information_schema.TABLES')) return { rows: structuredClone(this.data.tables) };
    if (sql.includes('information_schema.COLUMNS')) return { rows: structuredClone(this.data.columns) };
    if (sql.includes('information_schema.STATISTICS')) return { rows: structuredClone(this.data.keys) };
    if (sql.includes('information_schema.KEY_COLUMN_USAGE')) return { rows: [] };
    if (sql.includes('information_schema.COLLATIONS')) return { rows: [{ id: 45 }, { id: 255 }] };
    if (/LIMIT 0$/.test(sql)) return { rows: [], fields: structuredClone(this.data.fields) };
    const limit = Number(/LIMIT (\d+)$/.exec(sql)?.[1] ?? 1000);
    return { rows: structuredClone(this.data.rows.slice(0, limit)), fields: structuredClone(this.data.fields) };
  }
}
const network = { host: 'database.example', port: 3306, database: 'fixture', user: 'fixture_reader', tls: 'disable' as const };
let sessions: FakeConnection[], fixtures: Fixture[];
const adapter = (tls: 'disable' | 'prefer' | 'require' | 'verify-full' = 'disable') => new MysqlAdapter({ ...network, tls }, 'synthetic-secret-never-in-errors');
const query = (extra = {}) => ({ sql: 'SELECT * FROM orders', limit: 2, timeoutMs: 1000, ...extra });
const preview = (extra = {}) => ({ table: { schema: 'fixture', name: 'orders' }, limit: 2, timeoutMs: 1000, ...extra });
const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
beforeEach(() => { sessions = []; fixtures = []; driver.createConnection.mockReset().mockImplementation((_options: ConnectionOptions) => { const connection = new FakeConnection(fixtures.shift() ?? fixture()); sessions.push(connection); return connection; }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('MySQL request ownership and read-only execution', () => {
  it('uses and closes a new physical session for every request', async () => {
    const db = adapter();
    expect(await db.test()).toEqual({ serverVersion: '8.4.7-fixture' });
    await db.schema(); await db.query(query({ limit: 3 }));
    expect(sessions).toHaveLength(3); expect(new Set(sessions).size).toBe(3);
    for (const connection of sessions) { expect(connection.end).toHaveBeenCalledOnce(); expect(connection.destroy).not.toHaveBeenCalled(); }
    expect(sessions[2].calls.map(call => call.sql)).toEqual([expect.stringMatching(/^SET SESSION MAX_EXECUTION_TIME = /), 'START TRANSACTION READ ONLY', 'SELECT * FROM orders', 'ROLLBACK']);
  });
  it.each(['disable', 'prefer', 'require', 'verify-full'] as const)('uses supported options and stable scalar representations with TLS %s', async tls => {
    await adapter(tls).test();
    const options = driver.createConnection.mock.calls[0][0];
    expect(options).toMatchObject({ host: network.host, port: network.port, database: network.database, user: network.user, connectTimeout: 10_000, multipleStatements: false, supportBigNumbers: true, bigNumberStrings: true, dateStrings: true, charset: 'utf8mb4_general_ci' });
    expect(options).not.toHaveProperty('tls'); expect(options.ssl).toEqual(tls === 'disable' ? undefined : { rejectUnauthorized: tls === 'verify-full', verifyIdentity: tls === 'verify-full' });
  });
  it('the pinned driver actually checks the certificate hostname for verify-full', async () => {
    await adapter('verify-full').test();
    const require = createRequire(import.meta.url), tls = require('node:tls') as typeof import('node:tls');
    const BaseConnection = require(join(dirname(require.resolve('mysql2')), 'lib/base/connection.js')) as { prototype: { startTLS: (callback: () => void) => void } };
    const socket = new PassThrough(); let captured: import('node:tls').ConnectionOptions | undefined;
    vi.spyOn(tls, 'connect').mockImplementation(((options: import('node:tls').ConnectionOptions) => { captured = options; return socket; }) as unknown as typeof tls.connect);
    BaseConnection.prototype.startTLS.call({ config: { host: 'database.example', ssl: driver.createConnection.mock.calls[0][0].ssl }, stream: new PassThrough() }, () => {});
    expect(captured?.rejectUnauthorized).toBe(true); expect(captured?.checkServerIdentity).toBe(tls.checkServerIdentity);
    const certificate = { subjectaltname: 'DNS:another.example', subject: { CN: 'another.example' } } as import('node:tls').PeerCertificate;
    expect(captured?.checkServerIdentity?.('database.example', certificate)).toMatchObject({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' }); socket.destroy();
  });
  it.each(['127.0.0.1', '::1', '::ffff:127.0.0.1'])('refuses verify-full IP literal %s before any connection or authentication', async host => {
    const db = new MysqlAdapter({ ...network, host, tls: 'verify-full' }, 'never-sent');
    await expect(db.test()).rejects.toMatchObject({ code: 'DATABASE_TLS_FAILED', message: 'Verify-full TLS requires a DNS hostname with this MySQL driver.' });
    await expect(db.query(query())).rejects.toMatchObject({ code: 'DATABASE_TLS_FAILED' });
    await expect(db.schema()).rejects.toMatchObject({ code: 'DATABASE_TLS_FAILED' });
    await expect(db.preview(preview())).rejects.toMatchObject({ code: 'DATABASE_TLS_FAILED' });
    expect(driver.createConnection).not.toHaveBeenCalled();
  });
  it('distinguishes a localhost DNS certificate from a certificate for the requested IP', async () => {
    const require = createRequire(import.meta.url), tls = require('node:tls') as typeof import('node:tls');
    const dns = { subjectaltname: 'DNS:localhost', subject: { CN: 'localhost' } } as import('node:tls').PeerCertificate;
    const ip = { subjectaltname: 'IP Address:127.0.0.1', subject: { CN: 'localhost' } } as import('node:tls').PeerCertificate;
    expect(tls.checkServerIdentity('localhost', dns)).toBeUndefined();
    expect(tls.checkServerIdentity('127.0.0.1', dns)).toMatchObject({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
    expect(tls.checkServerIdentity('127.0.0.1', ip)).toBeUndefined();
  });
  it('the pinned driver keeps literal question marks and apostrophes outside bound parameter bytes', async () => {
    const data = fixture(); data.rows = [[1]]; data.fields = [field('literal', 253, 0, 1, 45)]; fixtures.push(data);
    const sql = "SELECT '?' AS literal, ? AS bound; -- final comment", value = "quote'\\backslash";
    await adapter().query(query({ sql, params: [value] }));
    const options = sessions[0].prepared.at(-1)!;
    expect(options.sql).toBe("SELECT '?' AS literal, ? AS bound -- final comment");
    const require = createRequire(import.meta.url);
    const BaseConnection = require(join(dirname(require.resolve('mysql2')), 'lib/base/connection.js')) as { prototype: { execute: (options: QueryOptions) => unknown } };
    const commands: { sql: string; query?: string; values?: unknown[] }[] = [];
    BaseConnection.prototype.execute.call({ config: {}, _resolveNamedPlaceholders: () => {}, addCommand: (command: { sql: string; query?: string; values?: unknown[] }) => { commands.push(command); return command; } }, options);
    expect(commands).toHaveLength(2); expect(commands[0].query).toBe(options.sql); expect(commands[1].sql).toBe(options.sql); expect(commands[1].values).toEqual([value]);
    expect(commands[1].sql).not.toContain(value);
  });
  it('preserves positional columns, bound scalars, and accurate lookahead', async () => {
    const data = fixture(); data.fields = [field('10', 3, 0, 11, 63), field('2', 3, 0, 11, 63)]; data.rows = [[10, 2], [30, 4]]; fixtures.push(data);
    const result = await adapter().query(query({ limit: 2, params: ['quoted value', 7, null] }));
    expect(result.rows).toEqual([[10, 2], [30, 4]]); expect(result.columns.map(column => column.name)).toEqual(['10', '2']); expect(result.truncated).toBe(false);
    expect(sessions[0].calls[2]).toMatchObject({ rowsAsArray: true, values: ['quoted value', 7, null] }); expect(result).not.toHaveProperty('sourceTable');
  });
  it.each(['SHOW TABLES', 'DESCRIBE orders', 'EXPLAIN SELECT * FROM orders', 'TABLE orders', 'VALUES ROW(1), ROW(2)'])('streams admitted read-only syntax directly without an invalid derived-table wrapper: %s', async sql => {
    const result = await adapter().query(query({ sql }));
    expect(sessions[0].calls.at(-1)?.sql).toBe(sql); expect(sessions[0].prepared).toHaveLength(0); expect(result.rows).toHaveLength(2); expect(result.truncated).toBe(true); expect(sessions[0].destroy).toHaveBeenCalledOnce();
  });
  it('stops the exact read transport on lookahead and never reuses it', async () => {
    const db = adapter(), result = await db.query(query());
    expect(result.rows).toHaveLength(2); expect(result).toMatchObject({ truncated: true, truncatedReason: 'limit' });
    expect(sessions[0].destroy).toHaveBeenCalledOnce(); expect(sessions[0].end).not.toHaveBeenCalled();
    await db.test(); expect(sessions).toHaveLength(2); expect(sessions[1].end).toHaveBeenCalledOnce();
  });
  it('stops before retaining a row beyond the byte budget', async () => {
    const data = fixture(); data.rows = [[1, 'a', '\u0000'.repeat(2 * 1024 * 1024)]]; fixtures.push(data);
    const result = await adapter().query(query());
    expect(result.rows).toEqual([]); expect(result).toMatchObject({ truncated: true, truncatedReason: 'bytes' }); expect(sessions[0].destroy).toHaveBeenCalledOnce();
  });
  it('caps columns and keeps rows aligned', async () => {
    const data = fixture(); data.fields = Array.from({ length: 201 }, (_, i) => field(String(i), 3, 0, 11, 63)); data.rows = [Array.from({ length: 201 }, (_, i) => i)]; fixtures.push(data);
    const result = await adapter().query(query()); expect(result.columns).toHaveLength(200); expect(result.rows[0]).toHaveLength(200); expect(result.truncatedReason).toBe('columns');
  });
  it('does no driver work for a pre-aborted request', async () => {
    const abort = new AbortController(); abort.abort(); await expect(adapter().query(query({ signal: abort.signal }))).rejects.toMatchObject({ code: 'CANCELLED' }); expect(driver.createConnection).not.toHaveBeenCalled();
  });
  it('cancels a held handshake and rejects its late result', async () => {
    const gate = deferred(), data = fixture(); data.connect = gate.promise; fixtures.push(data);
    const abort = new AbortController(), pending = adapter().query(query({ signal: abort.signal }));
    const rejected = expect(pending).rejects.toMatchObject({ code: 'CANCELLED' }); abort.abort(); await rejected;
    expect(sessions[0].destroy).toHaveBeenCalledOnce(); gate.resolve(); await tick(); expect(sessions[0].calls).toEqual([]); expect(sessions[0].end).not.toHaveBeenCalled();
  });
  it('cancelled reads cannot retire a concurrent healthy request', async () => {
    const gate = deferred<Answer>(), data = fixture(); data.hook = sql => sql === 'SELECT * FROM orders' ? gate.promise : undefined; fixtures.push(data, fixture());
    const db = adapter(), abort = new AbortController(), pending = db.query(query({ signal: abort.signal }));
    const rejected = expect(pending).rejects.toMatchObject({ code: 'CANCELLED' }); await tick();
    expect(await db.test()).toEqual({ serverVersion: '8.4.7-fixture' }); abort.abort(); await rejected;
    gate.resolve({ rows: [[1, 'a', 'late']], fields: fixture().fields }); await tick();
    expect(sessions[0].destroy).toHaveBeenCalledOnce(); expect(sessions[1].destroy).not.toHaveBeenCalled(); expect(sessions[1].end).toHaveBeenCalledOnce();
  });
  it('a request deadline includes a held SELECT and retires once', async () => {
    vi.useFakeTimers(); const gate = deferred<Answer>(), data = fixture(); data.hook = sql => sql === 'SELECT * FROM orders' ? gate.promise : undefined; fixtures.push(data);
    const pending = adapter().query(query({ timeoutMs: 25 })), rejected = expect(pending).rejects.toMatchObject({ code: 'DATABASE_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(26); await rejected; expect(sessions[0].destroy).toHaveBeenCalledOnce();
    gate.resolve({ rows: [], fields: [] }); await vi.runAllTimersAsync(); expect(sessions[0].end).not.toHaveBeenCalled();
  });
  it('a request deadline includes healthy connection cleanup', async () => {
    vi.useFakeTimers(); const gate = deferred(), data = fixture(); data.end = gate.promise; fixtures.push(data);
    const pending = adapter().query(query({ limit: 3, timeoutMs: 25 })), rejected = expect(pending).rejects.toMatchObject({ code: 'DATABASE_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(26); await rejected; expect(sessions[0].end).toHaveBeenCalledOnce(); expect(sessions[0].destroy).toHaveBeenCalledOnce(); gate.resolve(); await vi.runAllTimersAsync();
  });
  it('caps the entire handshake at ten seconds even when the read has a longer budget', async () => {
    vi.useFakeTimers(); const gate = deferred(), data = fixture(); data.connect = gate.promise; fixtures.push(data);
    const pending = adapter().query(query({ timeoutMs: 30_000 })), rejected = expect(pending).rejects.toMatchObject({ code: 'DATABASE_CONNECT_FAILED' });
    await vi.advanceTimersByTimeAsync(10_001); await rejected; expect(sessions[0].destroy).toHaveBeenCalledOnce(); gate.resolve(); await vi.runAllTimersAsync(); expect(sessions[0].calls).toEqual([]);
  });
  it.each([['per-cell', ['x'.repeat(1024 * 1024 + 1)]], ['aggregate escaped bytes', Array.from({ length: 3 }, () => '\u0000'.repeat(600_000))]] as const)('rejects %s parameter overflow before connecting', async (_name, params) => {
    await expect(adapter().query(query({ params }))).rejects.toMatchObject({ code: 'INVALID_INPUT' }); expect(driver.createConnection).not.toHaveBeenCalled();
  });
  it('keeps the primary query failure when rollback also fails and redacts diagnostics', async () => {
    const data = fixture(); data.hook = sql => sql === 'SELECT * FROM orders' ? { error: Object.assign(new Error('synthetic-secret-never-in-errors'), { code: 'ER_PARSE_ERROR' }) } : sql === 'ROLLBACK' ? { error: Object.assign(new Error('rollback secret'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' }) } : undefined; fixtures.push(data);
    await expect(adapter().query(query())).rejects.toMatchObject({ code: 'DATABASE_ERROR', message: 'The database request failed. Check the query and connection settings.' });
    expect(sessions[0].calls.at(-1)?.sql).toBe('ROLLBACK'); expect(sessions[0].destroy).toHaveBeenCalledOnce();
  });
  it('close cancels only this adapter and prevents later acquisition', async () => {
    const gate = deferred(), data = fixture(); data.connect = gate.promise; fixtures.push(data); const db = adapter(), pending = db.test(); const rejected = expect(pending).rejects.toMatchObject({ code: 'CANCELLED' }); await db.close(); await rejected; gate.resolve(); await tick();
    await expect(db.test()).rejects.toMatchObject({ code: 'CANCELLED' }); expect(driver.createConnection).toHaveBeenCalledOnce();
  });
  it.each(['INSERT INTO orders VALUES(1)', 'UPDATE orders SET id=2', 'DELETE FROM orders', 'DROP TABLE orders', 'SELECT 1; DELETE FROM orders', '/*x*/DELETE FROM orders', "SELECT 1 /*!; DELETE FROM orders */", "SELECT 'unterminated", 'SELECT 1 /* unterminated', "SELECT 'escaped\\quote'", 'CALL proc()', 'SET GLOBAL x=1', 'LOCK TABLES orders READ', 'GRANT SELECT ON fixture.* TO u', "SELECT 1 INTO OUTFILE '/tmp/out'", "SELECT 1 UNION SELECT 2 INTO DUMPFILE '/tmp/out'"])('rejects unsafe or ambiguous SQL before opening a session: %s', async sql => {
    await expect(adapter().query(query({ sql }))).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' }); expect(driver.createConnection).not.toHaveBeenCalled();
  });
  it.each([{ limit: 0 }, { limit: 1001 }, { limit: NaN }, { timeoutMs: 0 }, { timeoutMs: 30_001 }, { params: [{}] }])('rejects malformed request limits or parameter objects before opening: %j', async extra => {
    await expect(adapter().query(query(extra))).rejects.toMatchObject({ code: 'INVALID_INPUT' }); expect(driver.createConnection).not.toHaveBeenCalled();
  });
});

describe('MySQL exact table previews', () => {
  it('pins the table, rereads metadata, proves native fields and preserves full ordered composite keys', async () => {
    const result = await adapter().preview(preview());
    expect(result.rows).toEqual([[1, 'a', 'first'], [2, 'b', null]]);
    expect(result).toMatchObject({ sourceTable: { engine: 'mysql', schema: 'fixture', name: 'orders', primaryKey: ['code', 'id'] }, truncated: true, truncatedReason: 'limit' });
    expect(result.sqlSha256).toMatch(/^[a-f0-9]{64}$/); expect(result).not.toHaveProperty('resourceVersion');
    const sql = sessions[0].calls.map(call => call.sql), pin = sql.indexOf('SELECT * FROM `fixture`.`orders` LIMIT 0');
    expect(pin).toBeGreaterThan(1); expect(sql.slice(pin + 1).filter(value => value.includes('information_schema.TABLES'))).toHaveLength(1);
    expect(sql.at(-2)).toBe('SELECT * FROM `fixture`.`orders` ORDER BY `code`, `id` LIMIT 3'); expect(sql.at(-1)).toBe('ROLLBACK'); expect(sessions[0].end).toHaveBeenCalledOnce();
  });
  it('quotes each identifier and keeps metadata values bound', async () => {
    const data = fixture(); data.tables[0].tableName = 'ord`ers'; data.columns.forEach(row => { row.tableName = 'ord`ers'; }); data.keys.forEach(row => { row.tableName = 'ord`ers'; }); data.fields.forEach(value => { value.table = value.orgTable = 'ord`ers'; }); fixtures.push(data);
    await adapter().preview(preview({ table: { schema: 'fixture', name: 'ord`ers' } }));
    expect(sessions[0].calls.some(call => call.sql === 'SELECT * FROM `fixture`.`ord``ers` LIMIT 0')).toBe(true);
    expect(sessions[0].calls.find(call => call.sql.includes('information_schema.TABLES'))?.values).toEqual(['fixture', 'ord`ers']);
  });
  it.each([{ schema: 'another', name: 'orders' }, { schema: 'fixture', name: '' }, { schema: 'fixture', name: 'a'.repeat(65) }, { schema: 'fixture', name: 'a\0b' }])('refuses an unregistered or malformed table before connecting: %j', async table => {
    await expect(adapter().preview(preview({ table }))).rejects.toMatchObject({ code: 'DATABASE_PREVIEW_UNSUPPORTED' }); expect(driver.createConnection).not.toHaveBeenCalled();
  });
  const invalid: [string, (data: Fixture) => void][] = [
    ['view', data => { data.tables[0].tableType = 'VIEW'; }],
    ['nontransactional engine', data => { data.tables[0].engine = 'MyISAM'; }],
    ['wrong exact schema', data => { data.tables[0].tableSchema = 'Fixture'; }],
    ['wrong exact table', data => { data.tables[0].tableName = 'Orders'; }],
    ['ambiguous table', data => { data.tables.push({ ...data.tables[0] }); }],
    ['absent table', data => { data.tables = []; }],
    ['absent key', data => { data.keys = []; }],
    ['partial key', data => { data.keys[1].ordinal = 3; }],
    ['prefix key', data => { data.keys[0].prefixLength = 1; }],
    ['nonunique key', data => { data.keys[0].nonUnique = 1; }],
    ['unknown uniqueness', data => { data.keys[0].nonUnique = null; }],
    ['unsupported key index', data => { data.keys[0].indexType = 'HASH'; }],
    ['missing key column', data => { data.keys[0].columnName = 'missing'; }],
    ['repeated key column', data => { data.keys[1].columnName = 'code'; }],
    ['nullable key', data => { data.columns[0].nullable = 'YES'; }],
    ['incomplete column order', data => { data.columns[1].ordinal = 4; }],
    ['duplicate columns', data => { data.columns[1].columnName = 'id'; }],
    ['generated column', data => { data.columns[2].extra = 'VIRTUAL GENERATED'; }],
    ['TEXT column', data => { data.columns[2].dataType = 'text'; data.columns[2].columnType = 'text'; }],
    ['DECIMAL column', data => { data.columns[0].dataType = 'decimal'; data.columns[0].columnType = 'decimal(10,2)'; }],
    ['non-utf8mb4 text', data => { data.columns[2].charset = 'latin1'; }],
    ['unbounded text', data => { data.columns[2].maxBytes = 100_000; }],
    ['missing field', data => { data.fields.pop(); }],
    ['wrong field table', data => { data.fields[1].orgTable = 'other'; }],
    ['wrong field schema', data => { data.fields[1].db = 'other'; }],
    ['wrong field name', data => { data.fields[1].orgName = 'other'; }],
    ['wrong field type', data => { data.fields[1].columnType = 252; }],
    ['wrong charset', data => { data.fields[1].characterSet = 8; }],
    ['wrong signedness', data => { data.fields[0].flags = 35; }],
    ['wrong nullability', data => { data.fields[2].flags = 1; }],
    ['wrong field key flag', data => { data.fields[0].flags = 1; }],
    ['wrong field width', data => { data.fields[1].columnLength = 1000; }],
    ['invalid field flags', data => { data.fields[2].flags = NaN; }],
    ['missing positional field origin', data => { data.fields[1].db = undefined; }],
    ['duplicate returned key', data => { data.rows[1] = [1, 'a', 'duplicate']; }],
    ['null returned key', data => { data.rows[0][0] = null; }],
    ['unsafe integer', data => { data.rows[0][0] = Number.MAX_SAFE_INTEGER + 1; }],
    ['out-of-range integer', data => { data.rows[0][0] = 2 ** 31; }],
    ['wrong text value', data => { data.rows[0][1] = 7; }],
    ['oversized text value', data => { data.rows[0][1] = 'a'.repeat(65); }],
    ['misaligned row', data => { data.rows[0].pop(); }],
  ];
  it.each(invalid)('withholds evidence for %s', async (_name, mutate) => {
    const data = fixture(); mutate(data); fixtures.push(data);
    await expect(adapter().preview(preview())).rejects.toMatchObject({ code: 'DATABASE_PREVIEW_UNSUPPORTED' });
    expect(sessions[0].calls.at(-1)?.sql).toBe('ROLLBACK'); expect(sessions[0].destroy).toHaveBeenCalledOnce();
  });
  it('rejects a catalogue change after acquiring the metadata lock', async () => {
    const data = fixture(); let count = 0;
    data.hook = sql => { if (sql.includes('information_schema.COLUMNS') && ++count === 2) { const changed = structuredClone(data.columns); changed[2].nullable = 'NO'; return { rows: changed }; } return undefined; }; fixtures.push(data);
    await expect(adapter().preview(preview())).rejects.toMatchObject({ code: 'DATABASE_PREVIEW_UNSUPPORTED' }); expect(sessions[0].calls.some(call => call.sql.includes(' ORDER BY `code`'))).toBe(false);
  });
  it('rechecks native field proof on the actual row statement', async () => {
    const data = fixture(); data.hook = sql => sql.includes(' ORDER BY `code`') ? { rows: data.rows, fields: data.fields.map((value, i) => i ? value : { ...value, orgTable: 'replaced' }) } : undefined; fixtures.push(data);
    await expect(adapter().preview(preview())).rejects.toMatchObject({ code: 'DATABASE_PREVIEW_UNSUPPORTED' });
  });
  it('bounds column type projection in SQL and rejects oversized metadata without attestation', async () => {
    const data = fixture(); data.columns[2].columnType = 'x'.repeat(1025); fixtures.push(data);
    await expect(adapter().preview(preview())).rejects.toMatchObject({ code: 'DATABASE_PREVIEW_UNSUPPORTED' });
    expect(sessions[0].calls.find(call => call.sql.includes('information_schema.COLUMNS'))?.sql).toContain('LEFT(COLUMN_TYPE, 1025) AS columnType');
    expect(sessions[0].calls.some(call => call.sql.includes(' ORDER BY `code`'))).toBe(false);
  });
  it('uses a conservative row wire budget and lookahead before issuing the direct read', async () => {
    const data = fixture(); data.columns = Array.from({ length: 10 }, (_, i) => ({ tableName: 'orders', columnName: `c${i}`, dataType: 'varchar', columnType: 'varchar(1024)', nullable: 'NO', ordinal: i + 1, charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci', maxBytes: 4096, extra: '' }));
    data.keys = [{ ...data.keys[0], columnName: 'c0' }]; data.fields = data.columns.map((row, i) => field(String(row.columnName), 253, i === 0 ? 3 : 1, 4096, 45));
    data.rows = Array.from({ length: 1000 }, (_, i) => Array.from({ length: 10 }, (_cell, j) => j ? 'x'.repeat(1024) : String(i))); fixtures.push(data);
    const result = await adapter().preview(preview({ limit: 1000 }));
    const direct = sessions[0].calls.find(call => call.sql.includes('ORDER BY `c0`'))!; const sentLimit = Number(/LIMIT (\d+)$/.exec(direct.sql)![1]);
    expect(sentLimit).toBeLessThan(1000); expect(result.rows).toHaveLength(sentLimit - 1); expect(result.truncatedReason).toBe('bytes'); expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(8 * 1024 * 1024);
  });
  it('preserves BIGINT values without precision loss', async () => {
    const data = fixture(); data.columns[0].dataType = 'bigint'; data.columns[0].columnType = 'bigint unsigned'; data.fields[0].columnType = 8; data.fields[0].flags = 35; data.fields[0].columnLength = 20; data.rows = [['18446744073709551615', 'a', null]]; fixtures.push(data);
    expect((await adapter().preview(preview())).rows[0]).toEqual(['18446744073709551615', 'a', null]);
  });
});

describe('MySQL bounded catalogue', () => {
  it('returns ordered keys, named indexes and foreign keys with stable digest excluding estimates', async () => {
    const make = (estimate: number) => { const data = fixture(); data.tables[0].approxRows = estimate; data.hook = sql => sql.includes('information_schema.KEY_COLUMN_USAGE') ? { rows: [{ tableName: 'orders', constraintName: 'customer', columnName: 'code', ordinal: 1, targetSchema: 'fixture', targetTable: 'customers', targetColumn: 'code' }, { tableName: 'orders', constraintName: 'customer', columnName: 'id', ordinal: 2, targetSchema: 'fixture', targetTable: 'customers', targetColumn: 'id' }] } : undefined; return data; };
    fixtures.push(make(3), make(999)); const first = await adapter().schema(), second = await adapter().schema(); const object = first.schemas[0].objects[0];
    expect(object.indexes).toEqual([{ name: 'PRIMARY', columns: ['code', 'id'], unique: true }]); expect(object.foreignKeys).toEqual([{ columns: ['code', 'id'], references: { schema: 'fixture', table: 'customers', columns: ['code', 'id'] } }]); expect(object.columns.map(column => column.primaryKey)).toEqual([true, true, false]); expect(first.digest).toBe(second.digest); expect(first.digest).toMatch(/^[a-f0-9]{64}$/); expect(first.truncated).toBe(false);
  });
  it('caps visible objects at 2000 and reports truncation', async () => {
    const data = fixture(); data.tables = Array.from({ length: 2001 }, (_, i) => ({ tableName: `t${i}`, tableType: 'BASE TABLE', approxRows: 0 })); data.columns = []; data.keys = []; fixtures.push(data);
    const result = await adapter().schema(); expect(result.schemas[0].objects).toHaveLength(2000); expect(result.truncated).toBe(true);
  });
  it('omits unsupported expression or prefix indexes and reports truncation', async () => {
    const data = fixture(); data.keys[0].prefixLength = 1; fixtures.push(data);
    const result = await adapter().schema(); expect(result.schemas[0].objects[0].indexes).toEqual([]); expect(result.schemas[0].objects[0].columns.every(column => column.primaryKey === false)).toBe(true); expect(result.truncated).toBe(true);
  });
  it('bounds accumulated metadata before a large driver response can be retained', async () => {
    const data = fixture(); data.hook = sql => sql.includes('information_schema.COLUMNS') ? { rows: [{ columnName: 'oversized', columnType: 'x'.repeat(8 * 1024 * 1024) }] } : undefined; fixtures.push(data);
    await expect(adapter().schema()).rejects.toMatchObject({ code: 'DATABASE_ERROR', message: 'The database metadata exceeds the request size limit.' });
    expect(sessions[0].destroy).toHaveBeenCalledOnce(); expect(sessions[0].calls.some(call => call.sql.includes('information_schema.STATISTICS'))).toBe(false);
  });
});
