function jsonAnswer(text: string): unknown {
  const trimmed = text.trim();
  try { return JSON.parse(trimmed) as unknown; } catch { /* Fall through to a bounded object slice. */ }
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first < 0 || last <= first) return undefined;
  try { return JSON.parse(trimmed.slice(first, last + 1)) as unknown; } catch { return undefined; }
}

function scalarValue(raw: string, expected: unknown): unknown {
  let value = raw.trim();
  if (Array.isArray(expected)) {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed : undefined;
    } catch { return undefined; }
  }
  if (!value || /^[{[]/.test(value)) return undefined;
  if (value.length >= 2 && value.startsWith('`') && value.endsWith('`')) value = value.slice(1, -1);
  if (typeof expected === 'number') {
    if (!/^-?(?:\d+|\d*\.\d+)$/.test(value)) return undefined;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) || Number.isFinite(parsed) ? parsed : undefined;
  }
  if (typeof expected === 'boolean') {
    if (value === 'true') return true;
    if (value === 'false') return false;
    return undefined;
  }
  if (expected === null) return value === 'null' ? null : undefined;
  return typeof expected === 'string' ? value : undefined;
}

function flatObjectAnswer(text: string, expected: unknown): unknown {
  if (!expected || typeof expected !== 'object' || Array.isArray(expected)) return undefined;
  const expectedKeys = Object.keys(expected).sort();
  if (!expectedKeys.length) return undefined;
  const lines = text.trim().split(/\r?\n/).map(line => line.trimEnd());
  if (!lines.length || lines.some(line => !line.trim())) return undefined;
  const result: Record<string, unknown> = {};
  for (const line of lines) {
    const match = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.+)$/.exec(line);
    if (!match) return undefined;
    const [, key, raw] = match;
    if (Object.hasOwn(result, key)) return undefined;
    const index = expectedKeys.indexOf(key);
    if (index < 0) return undefined;
    const value = scalarValue(raw, (expected as Record<string, unknown>)[key]);
    if (value === undefined) return undefined;
    result[key] = value;
  }
  const keys = Object.keys(result).sort();
  return keys.length === expectedKeys.length && keys.every((key, index) => key === expectedKeys[index]) ? result : undefined;
}

/** Parse a final answer artifact consistently in both eval drivers. JSON keeps
 * the historical bounded-object behavior; flat key/value text is accepted only
 * when it is the whole answer and exactly matches the expected object's keys. */
export function parseStructuredAnswer(text: string, expected?: unknown): unknown {
  const lines = text.trim().split(/\r?\n/).map(line => line.trimEnd());
  const flatShape = lines.length > 0 && lines.every(line => /^[A-Za-z][A-Za-z0-9_-]*:\s*.+$/.test(line));
  if (flatShape) return flatObjectAnswer(text, expected);
  return jsonAnswer(text);
}
/** Shared final-turn output clarification used identically by both live drivers.
 * It clarifies the otherwise undefined flat artifact shape without overriding
 * prompts that explicitly request JSON, and it never mutates non-final turns. */
export function artifactClarifiedTurn(task: { turns: readonly string[]; checks: readonly { channel: string; key: string; expected: unknown }[] }, turn: string, turnIndex: number): string {
  if (turnIndex !== task.turns.length - 1 || /\bjson\b/i.test(turn)) return turn;
  const expected = task.checks.find(check => check.channel === 'artifact' && check.key === 'answer')?.expected;
  if (!expected || typeof expected !== 'object' || Array.isArray(expected)) return turn;
  const keys = Object.keys(expected).sort().join(', ');
  const values = Object.values(expected);
  const keys = Object.keys(expected).sort().join(', ');
  const values = Object.values(expected);
  const arrayNote = values.some(Array.isArray) ? ' Use compact JSON arrays for array values.' : '';
  const booleanNote = values.some(value => typeof value === 'boolean') ? ' Use lowercase true or false for boolean values, never null.' : '';
  const nullNote = values.some(value => value === null) ? ' Use literal null for null, unavailable, or absent values.' : '';
  return turn + String.fromCharCode(10) + 'The answer artifact must contain only exact key: value lines using exactly these keys: ' + keys + '.' + arrayNote + booleanNote + nullNote;
  const nullNote = values.some(value => value === null) ? ' Use literal null for null, unavailable, or absent values.' : '';
  return turn + String.fromCharCode(10) + 'The answer artifact must contain only exact key: value lines using exactly these keys: ' + keys + '.' + arrayNote + booleanNote + nullNote;
}
