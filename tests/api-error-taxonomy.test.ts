import { describe, expect, it, vi } from 'vitest';
import { serverTestApp } from './fixtures/server-test-app.ts';
import { ApiError, read } from '../apps/web/src/api.ts';
import {
  API_ERROR_CODES,
  errorBodySchema,
  isApiErrorCode,
  statusForError,
  toApiErrorCode,
  HarnessError,
} from '../packages/contracts/index.ts';

describe('api error taxonomy (issue #1063)', () => {
  it('census union is sorted, deduplicated and non-empty', () => {
    expect(API_ERROR_CODES.length).toBeGreaterThan(300);
    expect(new Set(API_ERROR_CODES).size).toBe(API_ERROR_CODES.length);
    const sorted = [...API_ERROR_CODES].sort();
    expect([...API_ERROR_CODES]).toEqual(sorted);
  });

  it('statusForError maps mapped codes, the *_UNAVAILABLE family, and defaults to 400', () => {
    expect(statusForError('NOT_FOUND')).toBe(404);
    expect(statusForError('AUTH_REQUIRED')).toBe(401);
    expect(statusForError('CAPABILITY_DENIED')).toBe(403);
    expect(statusForError('RATE_LIMITED')).toBe(429);
    expect(statusForError('RESOURCE_LIMIT')).toBe(413);
    expect(statusForError('HOST_ERROR')).toBe(500);
    expect(statusForError('INTEGRATION_UNAVAILABLE')).toBe(503);
    expect(statusForError('FOLLOW_UP_UNAVAILABLE')).toBe(503);
    expect(statusForError('INVALID_INPUT')).toBe(400);
  });

  it('toApiErrorCode passes well-formed codes through and rejects malformed input', () => {
    expect(toApiErrorCode('SOME_FUTURE_CODE')).toBe('SOME_FUTURE_CODE');
    expect(toApiErrorCode('INVALID_INPUT')).toBe('INVALID_INPUT');
    expect(toApiErrorCode('lowercase-code')).toBe('HOST_ERROR');
    expect(toApiErrorCode('')).toBe('HOST_ERROR');
    expect(toApiErrorCode(500)).toBe('HOST_ERROR');
    expect(toApiErrorCode(undefined)).toBe('HOST_ERROR');
  });

  it('isApiErrorCode only accepts census members', () => {
    expect(isApiErrorCode('NOT_FOUND')).toBe(true);
    expect(isApiErrorCode('SOME_FUTURE_CODE')).toBe(false);
    expect(isApiErrorCode(42)).toBe(false);
  });

  it('errorBodySchema accepts the wire shape and rejects a bogus code', () => {
    const ok = { error: { code: 'NOT_FOUND', message: 'missing', details: { id: 1 } } };
    expect(errorBodySchema.safeParse(ok).success).toBe(true);
    expect(errorBodySchema.safeParse({ error: { code: 'BOGUS', message: 'x' } }).success).toBe(false);
    expect(errorBodySchema.safeParse({ error: { code: 'NOT_FOUND' } }).success).toBe(false);
  });

  it('HarnessError narrows codes to ApiErrorCode and keeps details', () => {
    const err = new HarnessError('CAPABILITY_DENIED', 'denied', { op: 1 });
    expect(err.code).toBe('CAPABILITY_DENIED');
    expect(err.details).toEqual({ op: 1 });
    expect(err.name).toBe('HarnessError');
    expect(isApiErrorCode(err.code)).toBe(true);
  });
});


it('serializes typed host failures with the mapped status and preserves native request failures', async () => {
  const { app, service, headers } = await serverTestApp('error-taxonomy-', { removeRoot: true });
  const command = vi.spyOn(service, 'command');
  const request = { method: 'POST' as const, url: '/api/commands', headers, payload: {id: 'fixture', type: 'thread.create', payload: {}} };
  for (const code of ['AUTH_REQUIRED', 'NOT_FOUND', 'CAPABILITY_DENIED', 'EXPORT_TOO_LARGE', 'RATE_LIMITED', 'PLUGIN_UNAVAILABLE'] as const) {
    command.mockRejectedValueOnce(new HarnessError(code, 'Fixture message', { fixture: true }));
    const response = await app.inject(request);
    expect(response.statusCode).toBe(statusForError(code));
    expect(errorBodySchema.parse(response.json()).error).toEqual({ code, message: 'Fixture message', details: { fixture: true } });
  }
  command.mockRejectedValueOnce(Object.assign(new Error('Private text'), { statusCode: 422 }));
  const native = await app.inject(request);
  expect(native.statusCode).toBe(422);
  expect(errorBodySchema.parse(native.json()).error.message).not.toContain('Private');
  for (const incoming of ['FUTURE_PROVIDER_CODE', 'malformed-provider-code', 'HOST_ERROR']) {
    command.mockRejectedValueOnce(new HarnessError(toApiErrorCode(incoming), 'Private provider text', {private: true}));
    const unknown = await app.inject(request);
    expect(unknown.statusCode).toBe(500);
    expect(errorBodySchema.parse(unknown.json()).error).toEqual({code: 'HOST_ERROR', message: 'The host could not complete this request'});
  }
});

it('provides typed recovery guidance without losing client retry metadata', async () => {
  const body = { error: { code: 'RATE_LIMITED', message: 'Retry', details: { fixture: true } } };
  const result = await read(Response.json(body, {status: 429, headers: {'Retry-After': '2'}})).catch(error => error);
  expect(result).toBeInstanceOf(ApiError);
  expect(result).toMatchObject({code: 'RATE_LIMITED', details: {fixture: true}, retryAfterMs: 2000});
  expect(result).toMatchObject({recovery: expect.stringContaining('Wait a minute')});
});
