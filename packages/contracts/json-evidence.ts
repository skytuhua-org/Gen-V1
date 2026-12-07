/** Browser-safe JSON evidence measurement and shape validation. These helpers
 * measure serialized UTF-8 bytes rather than UTF-16 code units; security and
 * compatibility limits are wire/storage byte bounds. */

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; index++; }
      else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/** UTF-8 byte length of JSON.stringify(value), or null when the value cannot
 * serialize as JSON (undefined at the root, BigInt, circular data, and so on). */
export function serializedJsonBytes(value: unknown): number | null {
  try {
    if (!isPlainJsonValue(value)) return null;
    const text = JSON.stringify(value);
    return text === undefined ? null : utf8ByteLength(text);
  } catch { return null; }
}

/** True when every reachable value is exactly representable as ordinary JSON
 * data. Repeated references are data; only cycles are rejected. Hidden,
 * accessor, sparse-array and non-serializable state is not JSON evidence. The
 * traversal is iterative and memoizes completed objects so shared references
 * cannot multiply validation work. */
export function isPlainJsonValue(value: unknown): boolean {
  const active = new Set<object>(), validated = new Set<object>();
  const frames: { item: object; keys: string[]; index: number }[] = [];
  const scalar = (item: unknown): boolean =>
    item === null || typeof item === 'boolean' || typeof item === 'string' || typeof item === 'number' && Number.isFinite(item);
  const enter = (item: object): boolean => {
    if (validated.has(item)) return true;
    if (active.has(item)) return false;
    const array = Array.isArray(item);
    if (!array && ![Object.prototype, null].includes(Object.getPrototypeOf(item))) return false;
    const keys = Object.keys(item);
    const names = Object.getOwnPropertyNames(item);
    if (array) {
      if (Object.getOwnPropertySymbols(item).length || names.filter(key => key !== 'length').length !== keys.length || keys.length !== item.length) return false;
      for (const key of keys) if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= item.length) return false;
    } else if (Object.getOwnPropertySymbols(item).length || names.length !== keys.length) return false;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (!descriptor || !('value' in descriptor)) return false;
    }
    active.add(item);
    frames.push({ item, keys, index: 0 });
    return true;
  };
  if (scalar(value)) return true;
  if (!value || typeof value !== 'object' || !enter(value)) return false;
  while (frames.length) {
    const frame = frames[frames.length - 1]!;
    if (frame.index >= frame.keys.length) {
      active.delete(frame.item);
      validated.add(frame.item);
      frames.pop();
      continue;
    }
    const child = (frame.item as Record<string, unknown>)[frame.keys[frame.index++]];
    if (scalar(child)) continue;
    if (!child || typeof child !== 'object' || !enter(child)) return false;
  }
  return true;
}
