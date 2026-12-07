// All paths passed here are fixed by the reader. SQL parameters carry request data.
export const sqlJson = (path: string): string => `CASE WHEN json_valid(body)=1 THEN json_extract(body,'${path}') END`;

const content = sqlJson('$.content');
const limit = 4096;
export const messageSql = {
  columns: `rowid AS row,id,${sqlJson('$.threadId')} AS threadId,${sqlJson('$.role')} AS role,${sqlJson('$.createdAt')} AS createdAt,${sqlJson('$.runId')} AS runId`,
  slice: `substr(${content},?,${limit})`,
  length: `length(${content})`,
  limit,
} as const;

// SQLite can decode an unpaired escaped surrogate to multiple replacement
// characters. Only advance the cursor when the slice matches the SQL length.
export function nextMessageOffset(contentSlice: string, contentLength: number, offset: number): number | null {
  const count = [...contentSlice].length;
  if (!Number.isSafeInteger(contentLength) || contentLength < offset || count !== Math.min(limit, contentLength - offset)) return null;
  return offset + count;
}
