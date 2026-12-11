import { describe, expect, it } from 'vitest';
import { admitSchema, validateJson } from '../packages/core/widgets.ts';
import { integrationPrepareArgsSchema } from '../packages/contracts/integration-secrets.ts';
import { isPlainJsonValue, serializedJsonBytes, utf8ByteLength } from '../packages/contracts/json-evidence.ts';

describe('serialized JSON evidence', () => {
  it('measures UTF-8 bytes rather than UTF-16 code units', () => {
    expect(utf8ByteLength('ascii')).toBe(5);
    expect(utf8ByteLength('µ')).toBe(2);
    expect(utf8ByteLength('😀')).toBe(4);
    expect(serializedJsonBytes({ text: '😀' })).toBe(Buffer.byteLength(JSON.stringify({ text: '😀' })));
  });

  it('fails closed on unserializable or non-JSON evidence', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(serializedJsonBytes(circular)).toBeNull();
    expect(serializedJsonBytes(undefined)).toBeNull();
    expect(isPlainJsonValue(circular)).toBe(false);
    expect(isPlainJsonValue({ bad: undefined })).toBe(false);
    expect(isPlainJsonValue({ bad: 1n })).toBe(false);
    expect(isPlainJsonValue({ bad: Number.NaN })).toBe(false);
    const hidden: Record<string, unknown> = {};
    Object.defineProperty(hidden, 'secret', { value: 1 });
    expect(isPlainJsonValue(hidden)).toBe(false);
    const accessor: Record<string, unknown> = {};
    Object.defineProperty(accessor, 'value', { get: () => 1, enumerable: true });
    expect(isPlainJsonValue(accessor)).toBe(false);
    const sparse = new Array(2);
    expect(isPlainJsonValue(sparse)).toBe(false);
    const customArray: unknown[] & { extra?: unknown } = [];
    customArray.extra = 1;
    expect(isPlainJsonValue(customArray)).toBe(false);
    const hiddenArray: unknown[] = [1];
    Object.defineProperty(hiddenArray, 'secret', { value: 1 });
    expect(isPlainJsonValue(hiddenArray)).toBe(false);
    const shared = { leaf: [1] };
    expect(isPlainJsonValue({ shared, again: shared })).toBe(true);
  });

  it('admits schemas by serialized UTF-8 bytes and rejects circular/non-JSON schemas', () => {
    const compactAscii = { type: 'string', const: 'x'.repeat(8000) };
    const compactCharactersWideBytes = { type: 'string', const: 'µ'.repeat(8200) };
    expect(serializedJsonBytes(compactAscii)).toBeLessThan(16384);
    expect(serializedJsonBytes(compactCharactersWideBytes)).toBeGreaterThan(16384);
    expect(() => admitSchema(compactAscii)).not.toThrow();
    expect(() => admitSchema(compactCharactersWideBytes)).toThrow(expect.objectContaining({ code: 'INVALID_SCHEMA' }));

    const legacyCharacterBounded = { type: 'string', const: 'valid', description: 'µ'.repeat(8200) };
    expect(serializedJsonBytes(legacyCharacterBounded)).toBeGreaterThan(16384);
    expect(JSON.stringify(legacyCharacterBounded).length).toBeLessThan(16384);
    expect(() => validateJson(legacyCharacterBounded, 'valid')).not.toThrow();

    const circular: Record<string, unknown> = { type: 'object' };
    circular.self = circular;
    expect(() => admitSchema(circular)).toThrow(expect.objectContaining({ code: 'INVALID_SCHEMA' }));
    expect(() => admitSchema({ type: 'object', properties: { bad: { const: undefined } } })).toThrow(expect.objectContaining({ code: 'INVALID_SCHEMA' }));
  });

  it('applies the Context7 serialized argument bound in UTF-8 bytes', () => {
    const parse = (text: string) => integrationPrepareArgsSchema.safeParse({ id: 'context7', action: 'call_tool', tool: 'resolve-library-id', args: { text } });
    expect(parse('x'.repeat(65000)).success).toBe(true);
    expect(parse('µ'.repeat(65536)).success).toBe(false);
  });
});
