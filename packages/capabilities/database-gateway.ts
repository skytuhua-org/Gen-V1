// Adapter contracts from the published T03 gateway (PR #1440). Runtime gateway
// integration is a separate prerequisite; this file does not expose a host API.
import type { DatabaseColumn, DatabaseSchemaV1 } from '../contracts/database.ts';

export interface AdapterQuery { sql: string; params?: unknown[]; limit: number; timeoutMs: number; signal?: AbortSignal }
export interface RawQueryResult { columns: DatabaseColumn[]; rows: Record<string, unknown>[] | unknown[][]; truncated?: boolean; truncatedReason?: 'limit' | 'bytes' | 'columns' }
export interface DatabaseAdapter {
  test(signal?: AbortSignal): Promise<{ serverVersion?: string }>;
  schema(signal?: AbortSignal): Promise<DatabaseSchemaV1>;
  query(request: AdapterQuery): Promise<RawQueryResult>;
  prepareWrite?(args: unknown): Promise<unknown>;
  executeWrite?(args: unknown): Promise<unknown>;
  close(): Promise<void>;
}
