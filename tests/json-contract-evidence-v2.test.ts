import { describe, expect, it } from 'vitest';
import {
  WORKER_PROTOCOL_VERSION,
  pluginManifestV2Schema,
  workerFrameV1Schema,
  workerRequestPayloadSchema,
  workerResponsePayloadSchema,
  type WorkerFrameV1,
} from '../packages/contracts/plugin-worker.ts';
import { toolResultErrorSchema } from '../packages/contracts/tool-results.ts';
import { encodeWorkerFrame } from '../packages/plugins/isolated-host.ts';

const digest = 'a'.repeat(64);
const frame = (payload: unknown): WorkerFrameV1 => ({
  protocolVersion: WORKER_PROTOCOL_VERSION,
  requestId: 1,
  generation: 1,
  kind: 'RESPONSE',
  payload: payload as WorkerFrameV1['payload'],
});
const manifest = (parameters: unknown) => ({
  manifestVersion: 2,
  pluginId: 'sample-ext',
  version: '1.0.0',
  packageDigest: digest,
  protocolVersion: WORKER_PROTOCOL_VERSION,
  declaredCapabilities: ['tools.invoke'],
  toolSchemas: [{ name: 'echo', parameters }],
  dataNamespace: 'sample-ext',
  executionProfileRef: 'WORKSPACE_EXECUTE_NO_NETWORK',
});
const circular = () => {
  const value: Record<string, unknown> = { visible: true };
  value.self = value;
  return value;
};

describe('exact JSON isolated worker evidence', () => {
  it('accepts canonical JSON frame, operation and manifest evidence', () => {
    const payload = { ok: true, value: { text: 'café', empty: null, flags: [false, 0, 1] } };
    expect(workerFrameV1Schema.safeParse(frame(payload)).success).toBe(true);
    expect(workerRequestPayloadSchema.safeParse({ operation: 'echo', input: payload.value }).success).toBe(true);
    expect(workerResponsePayloadSchema.safeParse({ ok: true, value: payload.value }).success).toBe(true);
    expect(pluginManifestV2Schema.safeParse(manifest({ type: 'object', properties: { text: { type: 'string' } } })).success).toBe(true);
  });

  it('rejects circular, non-finite, bigint, hidden and sparse frame payloads before serialization', () => {
    const hidden = {};
    Object.defineProperty(hidden, 'secret', { value: 1, enumerable: false });
    const sparse = new Array(1);
    for (const payload of [circular(), { value: Number.NaN }, { value: 1n }, hidden, sparse, undefined]) {
      expect(workerFrameV1Schema.safeParse(frame(payload)).success).toBe(false);
      expect(() => encodeWorkerFrame(frame(payload))).toThrow();
    }
  });

  it('rejects non-JSON operation inputs, response values and declared parameter schemas', () => {
    expect(workerRequestPayloadSchema.safeParse({ operation: 'echo', input: { value: undefined } }).success).toBe(false);
    expect(workerRequestPayloadSchema.safeParse({ operation: 'echo', input: circular() }).success).toBe(false);
    expect(workerResponsePayloadSchema.safeParse({ ok: true, value: Number.POSITIVE_INFINITY }).success).toBe(false);
    expect(workerResponsePayloadSchema.safeParse({ ok: false, value: null, error: 'failed' }).success).toBe(true);
    expect(pluginManifestV2Schema.safeParse(manifest({ type: 'object', properties: { bad: { const: undefined } } })).success).toBe(false);
    expect(pluginManifestV2Schema.safeParse(manifest(circular())).success).toBe(false);
  });
});

describe('exact JSON tool-result error evidence', () => {
  it('accepts plain JSON details and rejects non-representable details', () => {
    expect(toolResultErrorSchema.safeParse({ code: 'TOOL_FAILED', message: 'failed', details: { retry: false, missing: null } }).success).toBe(true);
    expect(toolResultErrorSchema.safeParse({ code: 'TOOL_FAILED', message: 'failed', details: { when: Number.NaN } }).success).toBe(false);
    expect(toolResultErrorSchema.safeParse({ code: 'TOOL_FAILED', message: 'failed', details: circular() }).success).toBe(false);
    expect(toolResultErrorSchema.safeParse({ code: 'TOOL_FAILED', message: 'failed', details: 1n }).success).toBe(false);
  });
});
