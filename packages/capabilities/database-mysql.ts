// New MySQL implementation from #1348 r1 and its published review journal.
// This does not recover the lost 1af25a60 commit or expose routes/write authority.
import { isIP } from 'node:net';
import { createConnection, type Connection, type FieldPacket } from 'mysql2';
import { DATABASE_LIMITS, type DatabaseColumn, type DatabaseSchemaV1, type DatabaseTls } from '../contracts/database.ts';
import { HarnessError } from '../contracts/index.ts';
import { sha256Hex, sha256Json } from '../core/hash.ts';
import type { AdapterQuery, DatabaseAdapter, RawQueryResult } from './database-gateway.ts';

interface Network { host: string; port: number; database: string; user: string; tls: DatabaseTls }
export interface MysqlTablePreview { table: { schema?: string; name: string }; limit: number; timeoutMs: number; signal?: AbortSignal }
export interface MysqlPreviewResult extends RawQueryResult {
  // Internal evidence only. The future gateway must bind it to the requested
  // profile/table and normalized rows before publishing public source.table.
  sourceTable: { engine: 'mysql'; schema: string; name: string; primaryKey: string[] };
  sqlSha256: string;
}
type Row = Record<string, unknown>;
type SchemaObject = DatabaseSchemaV1['schemas'][number]['objects'][number];
interface Session { connection: Connection; retired: boolean; remaining(): number; assertActive(): void; retire(): void }
interface ColumnProof { name: string; type: string; nullable: boolean; primaryKey: boolean; unsigned: boolean; typeCode: number; maxBytes: number; collation: string | null }
interface TableProof { columns: ColumnProof[]; primaryKey: string[]; fingerprint: string }
const METADATA_LIMIT = 20_000;
const PREVIEW_BYTES = DATABASE_LIMITS.maxSerializedBytes - 128 * 1024;
const INTEGER_TYPES: Record<string, { code: number; bits: number }> = { tinyint: { code: 1, bits: 8 }, smallint: { code: 2, bits: 16 }, mediumint: { code: 9, bits: 24 }, int: { code: 3, bits: 32 }, bigint: { code: 8, bits: 64 } };
const FIELD_TYPES: Record<number, string> = { 0: 'DECIMAL', 1: 'TINYINT', 2: 'SMALLINT', 3: 'INT', 4: 'FLOAT', 5: 'DOUBLE', 6: 'NULL', 7: 'TIMESTAMP', 8: 'BIGINT', 9: 'MEDIUMINT', 10: 'DATE', 11: 'TIME', 12: 'DATETIME', 13: 'YEAR', 15: 'VARCHAR', 16: 'BIT', 245: 'JSON', 246: 'DECIMAL', 249: 'TINYBLOB', 250: 'MEDIUMBLOB', 251: 'LONGBLOB', 252: 'BLOB', 253: 'VARCHAR', 254: 'CHAR', 255: 'GEOMETRY' };
const failPreview = () => new HarnessError('DATABASE_PREVIEW_UNSUPPORTED', 'This table cannot provide a verified preview. Run an explicit read-only query instead.');
const quote = (value: string) => '`' + value.replaceAll('`', '``') + '`';
const ordered = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
const flag = (value: unknown) => value === true || value === 1 || value === '1';
function identifier(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= 64 && !value.includes('\0'); }
function safeInteger(value: unknown): number | undefined { const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN; return Number.isSafeInteger(n) && n >= 0 ? n : undefined; }
function limits(limit: number, timeoutMs: number): void {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > DATABASE_LIMITS.maxRows || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > DATABASE_LIMITS.maxTimeoutMs) throw new HarnessError('INVALID_INPUT', 'Database request limits are invalid.');
}
function publicError(cause: unknown): HarnessError {
  if (cause instanceof HarnessError) return cause;
  const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
  if (code === 'ER_ACCESS_DENIED_ERROR' || code === 'ER_DBACCESS_DENIED_ERROR') return new HarnessError('DATABASE_AUTH_FAILED', 'Database authentication failed. Check the saved credentials and permissions.');
  if (/SSL|TLS|CERT/.test(code)) return new HarnessError('DATABASE_TLS_FAILED', 'Database TLS negotiation failed. Check the connection TLS settings.');
  if (/TIMEOUT|ETIMEDOUT|ER_QUERY_TIMEOUT/.test(code)) return new HarnessError('DATABASE_TIMEOUT', 'The database request timed out.');
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ECONNRESET/.test(code)) return new HarnessError('DATABASE_CONNECT_FAILED', 'The database connection failed. Check its address and availability.');
  if (code === 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION') return new HarnessError('READ_ONLY_VIOLATION', 'This query tries to change data. Queries here are read-only; prepare a change for approval.');
  return new HarnessError('DATABASE_ERROR', 'The database request failed. Check the query and connection settings.');
}

// Conservative MySQL precheck. The explicit engine transaction is authoritative.
// Backslash-dependent literal syntax and executable comments are ambiguous across
// SQL modes, so this adapter rejects them before sending any user statement.
function readSql(value: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > DATABASE_LIMITS.maxSqlChars || /[\0\\]/.test(value) || /\/\*[!+]/.test(value)) throw new HarnessError('READ_ONLY_VIOLATION', 'Use one unambiguous read-only SQL statement.');
  let masked = '', i = 0, terminator = -1;
  while (i < value.length) {
    const ch = value[i];
    if (ch === '#' || (value.slice(i, i + 2) === '--' && /\s/.test(value[i + 2] ?? ' '))) { const end = value.indexOf('\n', i); i = end < 0 ? value.length : end; masked += ' '; continue; }
    if (value.slice(i, i + 2) === '/*') { const end = value.indexOf('*/', i + 2); if (end < 0) throw new HarnessError('READ_ONLY_VIOLATION', 'The SQL comment is incomplete.'); i = end + 2; masked += ' '; continue; }
    if (ch === "'" || ch === '"' || ch === '`') {
      i++; let closed = false;
      while (i < value.length) { if (value[i++] === ch) { if (value[i] === ch) { i++; continue; } closed = true; break; } }
      if (!closed) throw new HarnessError('READ_ONLY_VIOLATION', 'The SQL quote is incomplete.'); masked += 'x'; continue;
    }
    if (ch === ';') terminator = i; masked += ch; i++;
  }
  const stripped = masked.trim().replace(/;$/, '');
  if (!/^(select|with|explain|show|describe|table|values)\b/i.test(stripped) || stripped.includes(';') || /\binto\s+(?:outfile|dumpfile)\b/i.test(stripped)) throw new HarnessError('READ_ONLY_VIOLATION', 'Use one read-only SQL statement.');
  // Remove the one outside-quote delimiter while preserving trailing comments.
  return (terminator < 0 ? value : value.slice(0, terminator) + value.slice(terminator + 1)).trim();
}

export class MysqlAdapter implements DatabaseAdapter {
  private readonly requests = new Set<(reason: HarnessError) => void>();
  private closed = false;
  constructor(private readonly network: Network, private readonly password: string) {}

  private async withSession<T>(timeoutMs: number, signal: AbortSignal | undefined, work: (session: Session) => Promise<T>): Promise<T> {
    if (this.closed || signal?.aborted) throw new HarnessError('CANCELLED', 'The database request was cancelled.');
    // mysql2 3.15.3 omits the TLS identity name for IP literals. Refuse those
    // profiles before opening a socket, rather than checking after authentication.
    if (this.network.tls === 'verify-full' && isIP(this.network.host)) throw new HarnessError('DATABASE_TLS_FAILED', 'Verify-full TLS requires a DNS hostname with this MySQL driver.');
    const started = performance.now();
    let connection: Connection | undefined, terminal: HarnessError | undefined, retired = false, ended = false, connectTimer: ReturnType<typeof setTimeout> | undefined;
    let rejectStopped: (cause: HarnessError) => void = () => {};
    const stopped = new Promise<never>((_, reject) => { rejectStopped = reject; });
    const retire = () => { if (retired || ended) return; retired = true; try { connection?.destroy(); } catch { /* Never replace the request's original outcome. */ } };
    const stop = (reason: HarnessError) => { if (terminal) return; terminal = reason; retire(); rejectStopped(reason); };
    const abort = () => stop(new HarnessError('CANCELLED', 'The database request was cancelled.'));
    const timer = setTimeout(() => stop(new HarnessError('DATABASE_TIMEOUT', 'The database request timed out.')), timeoutMs);
    this.requests.add(stop); signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const operation = (async () => {
      if (terminal) throw terminal;
      const { host, port, database, user, tls } = this.network;
      connection = createConnection({ host, port, database, user, password: this.password, connectTimeout: Math.min(timeoutMs, DATABASE_LIMITS.connectTimeoutMs), multipleStatements: false, supportBigNumbers: true, bigNumberStrings: true, dateStrings: true, charset: 'utf8mb4_general_ci', ssl: tls === 'disable' ? undefined : { rejectUnauthorized: tls === 'verify-full', verifyIdentity: tls === 'verify-full' } });
      // An error after cancellation can arrive without a pending driver callback.
      connection.on('error', () => {});
      if (terminal) { retired = false; retire(); throw terminal; }
      const owned = connection;
      const session: Session = { connection: owned, get retired() { return retired; }, remaining: () => Math.max(1, Math.ceil(timeoutMs - (performance.now() - started))), assertActive: () => { if (!terminal && performance.now() - started >= timeoutMs) stop(new HarnessError('DATABASE_TIMEOUT', 'The database request timed out.')); if (terminal) throw terminal; }, retire };
      connectTimer = setTimeout(() => stop(new HarnessError('DATABASE_CONNECT_FAILED', 'The database connection timed out.')), Math.min(timeoutMs, DATABASE_LIMITS.connectTimeoutMs));
      try { await new Promise<void>((resolve, reject) => owned.connect(error => error ? reject(error) : resolve())); }
      finally { clearTimeout(connectTimer); }
      session.assertActive();
      const result = await work(session);
      session.assertActive();
      if (!retired) { await new Promise<void>((resolve, reject) => owned.end(error => error ? reject(error) : resolve())); ended = true; }
      session.assertActive(); return result;
    })();
    try { return await Promise.race([operation, stopped]); }
    catch (cause) { retire(); throw publicError(cause); }
    finally { clearTimeout(timer); clearTimeout(connectTimer); signal?.removeEventListener('abort', abort); this.requests.delete(stop); }
  }

  private async queryRows(session: Session, sql: string, values: unknown[] = [], rowsAsArray = false): Promise<{ rows: unknown[]; fields: FieldPacket[] }> {
    session.assertActive();
    const result = await new Promise<{ rows: unknown[]; fields: FieldPacket[] }>((resolve, reject) => {
      const rows: unknown[] = []; let fields: FieldPacket[] = [], bytes = 2, settled = false;
      const run = values.length ? session.connection.execute.bind(session.connection) : session.connection.query.bind(session.connection);
      const command = run({ sql, values, rowsAsArray, timeout: session.remaining() });
      const fail = (cause: unknown) => { if (settled) return; settled = true; session.retire(); reject(cause); };
      // mysql2 emits fields(undefined) followed by a ResultSetHeader for SET,
      // START and ROLLBACK. Those OK packets contain no metadata rows.
      command.on('fields', (value: FieldPacket[] | undefined) => { fields = Array.isArray(value) ? value : []; });
      command.on('result', (row: unknown) => {
        if (settled || !fields.length) return;
        const size = Buffer.byteLength(JSON.stringify(row, (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value));
        if (bytes + size + 1 > PREVIEW_BYTES) { fail(new HarnessError('DATABASE_ERROR', 'The database metadata exceeds the request size limit.')); return; }
        bytes += size + 1; rows.push(row);
      });
      command.once('error', fail);
      command.once('end', () => { if (settled) return; settled = true; resolve({ rows, fields }); });
    });
    session.assertActive(); return result;
  }

  private async transaction<T>(session: Session, work: () => Promise<T>): Promise<T> {
    await this.queryRows(session, `SET SESSION MAX_EXECUTION_TIME = ${session.remaining()}`);
    await this.queryRows(session, 'START TRANSACTION READ ONLY');
    let primary: unknown;
    try { return await work(); }
    catch (cause) { primary = cause; throw cause; }
    finally { if (!session.retired) { try { await this.queryRows(session, 'ROLLBACK'); } catch (cause) { session.retire(); if (primary === undefined) throw cause; } } }
  }

  async test(signal?: AbortSignal): Promise<{ serverVersion?: string }> {
    return this.withSession(DATABASE_LIMITS.connectTimeoutMs, signal, async session => {
      const { rows } = await this.queryRows(session, 'SELECT VERSION() AS version');
      const version = (rows[0] as Row | undefined)?.version;
      return { serverVersion: typeof version === 'string' ? version.slice(0, 200) : undefined };
    });
  }

  async query(request: AdapterQuery): Promise<RawQueryResult> {
    limits(request.limit, request.timeoutMs); const sql = readSql(request.sql);
    let parameterBytes = 2;
    if (request.params && (!Array.isArray(request.params) || request.params.length > 200 || request.params.some(value => {
      if (value !== null && typeof value !== 'string' && typeof value !== 'boolean' && !(typeof value === 'number' && Number.isFinite(value))) return true;
      if (typeof value === 'string' && Buffer.byteLength(value, 'utf8') > DATABASE_LIMITS.maxCellFullBytes) return true;
      parameterBytes += Buffer.byteLength(JSON.stringify(value)) + 1; return parameterBytes > DATABASE_LIMITS.maxSerializedBytes;
    }))) throw new HarnessError('INVALID_INPUT', 'Database parameters must be bounded scalar values.');
    return this.withSession(request.timeoutMs, request.signal, session => this.transaction(session, () => this.streamQuery(session, sql, request.params ?? [], request.limit)));
  }

  private streamQuery(session: Session, sql: string, values: unknown[], limit: number): Promise<RawQueryResult> {
    return new Promise((resolve, reject) => {
      session.assertActive();
      let columns: DatabaseColumn[] = [], rows: unknown[][] = [], bytes = 2, truncated = false, truncatedReason: RawQueryResult['truncatedReason'], settled = false;
      const finish = () => { if (settled) return; settled = true; resolve({ columns, rows, truncated, truncatedReason }); };
      const stop = (reason: RawQueryResult['truncatedReason']) => { truncated = true; truncatedReason = reason; session.retire(); finish(); };
      const run = values.length ? session.connection.execute.bind(session.connection) : session.connection.query.bind(session.connection);
      const command = run({ sql, values, rowsAsArray: true, timeout: session.remaining() });
      command.on('fields', (fields: FieldPacket[]) => {
        columns = fields.slice(0, DATABASE_LIMITS.maxColumns).map(field => ({ name: field.name, type: field.columnType === undefined ? 'unknown' : FIELD_TYPES[field.columnType] ?? String(field.columnType) }));
        bytes += Buffer.byteLength(JSON.stringify(columns));
        if (fields.length > columns.length) { truncated = true; truncatedReason = 'columns'; }
        if (bytes > PREVIEW_BYTES) stop('bytes');
      });
      command.on('result', (row: unknown) => {
        if (settled) return;
        if (!Array.isArray(row)) { settled = true; session.retire(); reject(new HarnessError('DATABASE_ERROR', 'The database returned an invalid row.')); return; }
        if (rows.length >= limit) { stop('limit'); return; }
        const retained = row.slice(0, columns.length);
        const size = Buffer.byteLength(JSON.stringify(retained, (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value));
        if (bytes + size + 1 > PREVIEW_BYTES) { stop('bytes'); return; }
        bytes += size + 1; rows.push(retained);
      });
      command.once('error', cause => { if (settled) return; settled = true; reject(cause); });
      command.once('end', finish);
    });
  }

  async schema(signal?: AbortSignal): Promise<DatabaseSchemaV1> {
    return this.withSession(DATABASE_LIMITS.defaultTimeoutMs, signal, session => this.transaction(session, async () => {
      const db = this.network.database;
      const tableRows = (await this.queryRows(session, `SELECT TABLE_NAME AS tableName, TABLE_TYPE AS tableType, TABLE_ROWS AS approxRows FROM information_schema.TABLES WHERE BINARY TABLE_SCHEMA = BINARY ? ORDER BY TABLE_NAME LIMIT ${DATABASE_LIMITS.maxSchemaObjects + 1}`, [db])).rows as Row[];
      const columns = (await this.queryRows(session, `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName, LEFT(COLUMN_TYPE, 1025) AS columnType, IS_NULLABLE AS nullable, ORDINAL_POSITION AS ordinal FROM information_schema.COLUMNS WHERE BINARY TABLE_SCHEMA = BINARY ? ORDER BY TABLE_NAME, ORDINAL_POSITION LIMIT ${METADATA_LIMIT + 1}`, [db])).rows as Row[];
      const indexes = (await this.queryRows(session, `SELECT TABLE_NAME AS tableName, INDEX_NAME AS indexName, COLUMN_NAME AS columnName, NON_UNIQUE AS nonUnique, SEQ_IN_INDEX AS ordinal, SUB_PART AS prefixLength FROM information_schema.STATISTICS WHERE BINARY TABLE_SCHEMA = BINARY ? ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX LIMIT ${METADATA_LIMIT + 1}`, [db])).rows as Row[];
      const foreign = (await this.queryRows(session, `SELECT TABLE_NAME AS tableName, CONSTRAINT_NAME AS constraintName, COLUMN_NAME AS columnName, ORDINAL_POSITION AS ordinal, REFERENCED_TABLE_SCHEMA AS targetSchema, REFERENCED_TABLE_NAME AS targetTable, REFERENCED_COLUMN_NAME AS targetColumn FROM information_schema.KEY_COLUMN_USAGE WHERE BINARY TABLE_SCHEMA = BINARY ? AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION LIMIT ${METADATA_LIMIT + 1}`, [db])).rows as Row[];
      let truncated = tableRows.length > DATABASE_LIMITS.maxSchemaObjects || [columns, indexes, foreign].some(rows => rows.length > METADATA_LIMIT);
      const objects = new Map<string, SchemaObject>();
      for (const row of tableRows.slice(0, DATABASE_LIMITS.maxSchemaObjects)) {
        if (!identifier(row.tableName) || !['BASE TABLE', 'VIEW'].includes(String(row.tableType)) || objects.has(row.tableName)) { truncated = true; continue; }
        objects.set(row.tableName, { kind: row.tableType === 'VIEW' ? 'view' : 'table', name: row.tableName, approxRows: safeInteger(row.approxRows) ?? null, columns: [], indexes: [], foreignKeys: [] });
      }
      for (const row of columns.slice(0, METADATA_LIMIT)) {
        const object = objects.get(String(row.tableName)); if (!object) continue;
        if (!identifier(row.columnName) || typeof row.columnType !== 'string' || row.columnType.length > 1024 || safeInteger(row.ordinal) !== object.columns.length + 1 || object.columns.length >= DATABASE_LIMITS.maxColumns) { truncated = true; continue; }
        object.columns.push({ name: row.columnName, type: row.columnType, nullable: row.nullable === 'YES', primaryKey: false });
      }
      const groups = (rows: Row[], name: string) => {
        const values = new Map<string, Row[]>();
        for (const row of rows.slice(0, METADATA_LIMIT)) { const key = JSON.stringify([row.tableName, row[name]]); const group = values.get(key) ?? []; group.push(row); values.set(key, group); }
        if (rows.length > METADATA_LIMIT) values.delete(JSON.stringify([rows[METADATA_LIMIT].tableName, rows[METADATA_LIMIT][name]]));
        return values.values();
      };
      for (const group of groups(indexes, 'indexName')) {
        const first = group[0], object = objects.get(String(first.tableName)); if (!object) continue;
        if (!identifier(first.indexName) || ![0, 1].includes(safeInteger(first.nonUnique) ?? -1) || group.some((row, i) => safeInteger(row.ordinal) !== i + 1 || !identifier(row.columnName) || row.prefixLength !== null || !object.columns.some(column => column.name === row.columnName) || row.nonUnique !== first.nonUnique)) { truncated = true; continue; }
        const names = group.map(row => String(row.columnName)); if (new Set(names).size !== names.length) { truncated = true; continue; }
        const unique = !flag(first.nonUnique); object.indexes.push({ name: first.indexName, columns: names, unique });
        if (first.indexName === 'PRIMARY' && unique) for (const column of object.columns) column.primaryKey = names.includes(column.name);
      }
      for (const group of groups(foreign, 'constraintName')) {
        const first = group[0], object = objects.get(String(first.tableName)); if (!object) continue;
        if (!identifier(first.targetSchema) || !identifier(first.targetTable) || group.some((row, i) => safeInteger(row.ordinal) !== i + 1 || !identifier(row.columnName) || !identifier(row.targetColumn) || row.targetSchema !== first.targetSchema || row.targetTable !== first.targetTable || !object.columns.some(column => column.name === row.columnName))) { truncated = true; continue; }
        object.foreignKeys.push({ columns: group.map(row => String(row.columnName)), references: { schema: first.targetSchema, table: first.targetTable, columns: group.map(row => String(row.targetColumn)) } });
      }
      const values = [...objects.values()].sort((a, b) => ordered(a.name, b.name));
      return { version: 1, engine: 'mysql', schemas: [{ name: db, objects: values }], truncated, digest: sha256Json(values.map(({ approxRows: _estimate, ...object }) => object)) };
    }));
  }

  private async tableProof(session: Session, schema: string, name: string): Promise<TableProof> {
    const table = (await this.queryRows(session, 'SELECT TABLE_SCHEMA AS tableSchema, TABLE_NAME AS tableName, TABLE_TYPE AS tableType, ENGINE AS engine FROM information_schema.TABLES WHERE BINARY TABLE_SCHEMA = BINARY ? AND BINARY TABLE_NAME = BINARY ? LIMIT 2', [schema, name])).rows as Row[];
    if (table.length !== 1 || table[0].tableSchema !== schema || table[0].tableName !== name || table[0].tableType !== 'BASE TABLE' || table[0].engine !== 'InnoDB') throw failPreview();
    const rawColumns = (await this.queryRows(session, `SELECT COLUMN_NAME AS columnName, DATA_TYPE AS dataType, LEFT(COLUMN_TYPE, 1025) AS columnType, IS_NULLABLE AS nullable, ORDINAL_POSITION AS ordinal, CHARACTER_SET_NAME AS charset, COLLATION_NAME AS collation, CHARACTER_OCTET_LENGTH AS maxBytes, EXTRA AS extra FROM information_schema.COLUMNS WHERE BINARY TABLE_SCHEMA = BINARY ? AND BINARY TABLE_NAME = BINARY ? ORDER BY ORDINAL_POSITION LIMIT ${DATABASE_LIMITS.maxColumns + 1}`, [schema, name])).rows as Row[];
    const keys = (await this.queryRows(session, `SELECT COLUMN_NAME AS columnName, SEQ_IN_INDEX AS ordinal, SUB_PART AS prefixLength, NON_UNIQUE AS nonUnique, INDEX_TYPE AS indexType FROM information_schema.STATISTICS WHERE BINARY TABLE_SCHEMA = BINARY ? AND BINARY TABLE_NAME = BINARY ? AND INDEX_NAME = 'PRIMARY' ORDER BY SEQ_IN_INDEX LIMIT ${DATABASE_LIMITS.maxColumns + 1}`, [schema, name])).rows as Row[];
    if (!rawColumns.length || rawColumns.length > DATABASE_LIMITS.maxColumns || !keys.length || keys.length > rawColumns.length || keys.some((row, i) => !identifier(row.columnName) || safeInteger(row.ordinal) !== i + 1 || row.prefixLength !== null || safeInteger(row.nonUnique) !== 0 || row.indexType !== 'BTREE')) throw failPreview();
    const primaryKey = keys.map(row => String(row.columnName)); if (new Set(primaryKey).size !== primaryKey.length) throw failPreview();
    const columns = rawColumns.map((row, i): ColumnProof => {
      if (!identifier(row.columnName) || safeInteger(row.ordinal) !== i + 1 || typeof row.columnType !== 'string' || row.columnType.length > 1024 || (row.extra !== '' && row.extra !== 'auto_increment') || !['YES', 'NO'].includes(String(row.nullable))) throw failPreview();
      const type = String(row.dataType), integer = INTEGER_TYPES[type];
      let maxBytes = 22, typeCode: number;
      if (integer) {
        if (!new RegExp(`^${type}(?:\\(\\d+\\))?(?: unsigned)?$`).test(row.columnType) || row.charset !== null || row.collation !== null) throw failPreview(); typeCode = integer.code;
      } else {
        maxBytes = safeInteger(row.maxBytes) ?? 0;
        if (!['char', 'varchar'].includes(type) || row.charset !== 'utf8mb4' || typeof row.collation !== 'string' || !row.collation.startsWith('utf8mb4_') || maxBytes < 1 || maxBytes > DATABASE_LIMITS.maxCellDisplayBytes || !new RegExp(`^${type}\\(\\d+\\)$`).test(row.columnType)) throw failPreview();
        typeCode = type === 'char' ? 254 : 253;
      }
      const isKey = primaryKey.includes(row.columnName), nullable = row.nullable === 'YES'; if (isKey && nullable) throw failPreview();
      return { name: row.columnName, type, nullable, primaryKey: isKey, unsigned: / unsigned$/.test(row.columnType), typeCode, maxBytes, collation: typeof row.collation === 'string' ? row.collation : null };
    });
    if (new Set(columns.map(column => column.name)).size !== columns.length || primaryKey.some(key => !columns.some(column => column.name === key))) throw failPreview();
    return { columns, primaryKey, fingerprint: sha256Json({ table: table[0], columns, primaryKey }) };
  }

  async preview(request: MysqlTablePreview): Promise<MysqlPreviewResult> {
    limits(request.limit, request.timeoutMs);
    const schema = request.table.schema ?? this.network.database, name = request.table.name;
    if (schema !== this.network.database || !identifier(schema) || !identifier(name)) throw failPreview();
    return this.withSession(request.timeoutMs, request.signal, session => this.transaction(session, async () => {
      const before = await this.tableProof(session, schema, name), target = `${quote(schema)}.${quote(name)}`;
      // This direct ordinary-table read retains its metadata lock until ROLLBACK.
      const pinned = await this.queryRows(session, `SELECT * FROM ${target} LIMIT 0`, [], true);
      if (pinned.rows.length) throw failPreview();
      const proof = await this.tableProof(session, schema, name);
      if (proof.fingerprint !== before.fingerprint) throw failPreview();
      const collations = (await this.queryRows(session, "SELECT ID AS id FROM information_schema.COLLATIONS WHERE CHARACTER_SET_NAME = 'utf8mb4' ORDER BY ID LIMIT 513")).rows as Row[];
      if (collations.length > 512 || !collations.length || collations.some(row => safeInteger(row.id) === undefined)) throw failPreview();
      const charsetIds = new Set(collations.map(row => Number(row.id)));
      this.verifyFields(pinned.fields, proof, schema, name, charsetIds);
      // Worst-case escaped JSON plus protocol/row framing, including lookahead.
      const rowBytes = 2 + proof.columns.reduce((sum, column) => sum + column.maxBytes * 6 + 4, 0);
      const capacity = Math.floor(PREVIEW_BYTES / rowBytes); if (capacity < 2) throw failPreview();
      const limit = Math.min(request.limit, capacity - 1);
      const sql = `SELECT * FROM ${target} ORDER BY ${proof.primaryKey.map(quote).join(', ')} LIMIT ${limit + 1}`;
      const result = await this.queryRows(session, sql, [], true);
      this.verifyFields(result.fields, proof, schema, name, charsetIds);
      if (result.rows.length > limit + 1) throw failPreview();
      const keys = new Set<string>(), positions = proof.primaryKey.map(key => proof.columns.findIndex(column => column.name === key));
      for (const row of result.rows) {
        if (!Array.isArray(row) || row.length !== proof.columns.length) throw failPreview();
        row.forEach((value, i) => this.verifyValue(value, proof.columns[i]));
        const key = JSON.stringify(positions.map(index => INTEGER_TYPES[proof.columns[index].type] ? BigInt(row[index]).toString() : row[index])); if (keys.has(key)) throw failPreview(); keys.add(key);
      }
      const rows = result.rows.slice(0, limit) as unknown[][];
      const truncated = result.rows.length > limit;
      return { columns: proof.columns.map(column => ({ name: column.name, type: column.type, nullable: column.nullable, primaryKey: column.primaryKey })), rows, truncated, truncatedReason: truncated ? limit < request.limit ? 'bytes' : 'limit' : undefined, sourceTable: { engine: 'mysql', schema, name, primaryKey: proof.primaryKey }, sqlSha256: sha256Hex(sql) };
    }));
  }

  private verifyFields(fields: FieldPacket[], proof: TableProof, schema: string, name: string, charsetIds: Set<number>): void {
    if (fields.length !== proof.columns.length) throw failPreview();
    fields.forEach((field, i) => {
      const column = proof.columns[i];
      if (typeof field.flags !== 'number' || !Number.isSafeInteger(field.flags) || field.flags < 0 || field.flags > 65535 || typeof field.columnLength !== 'number' || typeof field.characterSet !== 'number') throw failPreview();
      if (field.db !== schema || field.table !== name || field.orgTable !== name || field.name !== column.name || field.orgName !== column.name || field.columnType !== column.typeCode || Boolean(field.flags & 32) !== column.unsigned || Boolean(field.flags & 1) !== !column.nullable || Boolean(field.flags & 2) !== column.primaryKey || !Number.isSafeInteger(field.columnLength) || field.columnLength < 0 || field.columnLength > column.maxBytes || (INTEGER_TYPES[column.type] ? field.characterSet !== 63 : !charsetIds.has(field.characterSet))) throw failPreview();
    });
  }
  private verifyValue(value: unknown, column: ColumnProof): void {
    if (value === null) { if (!column.nullable) throw failPreview(); return; }
    const integer = INTEGER_TYPES[column.type];
    if (integer) {
      if (!(typeof value === 'number' && Number.isSafeInteger(value)) && !(typeof value === 'string' && /^-?(?:0|[1-9]\d*)$/.test(value) && value.length <= 21)) throw failPreview();
      const n = BigInt(value as string | number), bits = BigInt(integer.bits), max = column.unsigned ? (1n << bits) - 1n : (1n << (bits - 1n)) - 1n, min = column.unsigned ? 0n : -(1n << (bits - 1n));
      if (n < min || n > max) throw failPreview();
    } else if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > column.maxBytes) throw failPreview();
  }

  async close(): Promise<void> { this.closed = true; for (const stop of this.requests) stop(new HarnessError('CANCELLED', 'The database request was cancelled.')); }
}
