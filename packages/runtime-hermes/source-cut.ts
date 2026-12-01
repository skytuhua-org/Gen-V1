import {createHash} from 'node:crypto';

/** Serialize JSON-native data the same way as Python
 * `json.dumps(value, sort_keys=True, default=str)`: sorted object keys,
 * comma/colon spaces and ASCII escaping. Hermes worker history digests use
 * that exact representation. */
export function pythonJsonDumps(value: unknown): string {
  if (value === null) return 'null';
  if (value === true) return 'true';
  if (value === false) return 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Hermes source cuts must be JSON-native.');
    return JSON.stringify(value);
  }
  if (typeof value === 'string') {
    return JSON.stringify(value).replace(/[\u007f-\uffff]/g, character =>
      '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
  }
  if (Array.isArray(value)) return '[' + value.map(item => pythonJsonDumps(item)).join(', ') + ']';
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return '{' + Object.keys(record).sort().map(key =>
      pythonJsonDumps(key) + ': ' + pythonJsonDumps(record[key])).join(', ') + '}';
  }
  throw new Error('Hermes source cuts must be JSON-native.');
}

export function hermesSourceCutDigest(messages: readonly unknown[]): string {
  return createHash('sha256').update(pythonJsonDumps(messages), 'utf8').digest('hex');
}

function freezeDeep<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}

export function freezeSourceCut(messages: readonly unknown[]): readonly unknown[] {
  return freezeDeep(structuredClone(messages));
}
