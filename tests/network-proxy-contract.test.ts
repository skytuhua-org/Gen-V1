import {describe, expect, it} from 'vitest';
import {
  networkProxyDeleteSchema,
  networkProxyPublicStateSchema,
  networkProxySaveSchema,
} from '../packages/contracts/network-proxy.ts';

const publicState = {
  revision: 3,
  url: 'http://proxy.example.test:8080',
  bypass: ['localhost', '.internal.example.test:8443'],
  mandatoryBypass: ['localhost', '127.0.0.1', '::1'],
  hasCredentials: true,
  secretStorageAvailable: true,
};

describe('networkProxyPublicStateSchema', () => {
  it('accepts configured and unconfigured public states', () => {
    expect(networkProxyPublicStateSchema.safeParse(publicState).success).toBe(true);
    expect(networkProxyPublicStateSchema.safeParse({
      ...publicState,
      revision: 0,
      url: null,
      bypass: [],
      hasCredentials: false,
      secretStorageAvailable: false,
    }).success).toBe(true);
  });

  it('rejects malformed revisions, wrong field types and stray keys', () => {
    for (const bad of [
      {...publicState, revision: -1},
      {...publicState, revision: 1.5},
      {...publicState, url: 42},
      {...publicState, bypass: 'localhost'},
      {...publicState, mandatoryBypass: null},
      {...publicState, hasCredentials: 'yes'},
      {...publicState, secretStorageAvailable: 1},
      {...publicState, password: 'secret'},
    ]) expect(networkProxyPublicStateSchema.safeParse(bad).success).toBe(false);
  });
  it('enforces the declared public response bounds', () => {
    const validBoundary = {
      ...publicState,
      bypass: Array.from({length: 64}, (_, index) => index === 0 ? 'x'.repeat(200) : 'host'),
    };
    expect(networkProxyPublicStateSchema.safeParse(validBoundary).success).toBe(true);
    for (const bad of [
      {...publicState, bypass: Array.from({length: 65}, () => 'host')},
      {...publicState, bypass: ['x'.repeat(201)]},
      {...publicState, bypass: ['']},
    ]) expect(networkProxyPublicStateSchema.safeParse(bad).success).toBe(false);
  });
});

describe('networkProxySaveSchema', () => {
  it('accepts a save request and defaults bypass to an empty array', () => {
    const parsed = networkProxySaveSchema.parse({baseRevision: 0, url: 'https://user:pass@proxy.example.test:8443'});
    expect(parsed).toEqual({baseRevision: 0, url: 'https://user:pass@proxy.example.test:8443', bypass: []});
  });

  it('accepts clear state, bounded bypass entries and clearCredentials', () => {
    const bypass = Array.from({length: 64}, (_, index) => index === 0 ? 'x'.repeat(200) : 'host');
    const parsed = networkProxySaveSchema.parse({
      baseRevision: 12,
      url: null,
      bypass,
      clearCredentials: true,
    });
    expect(parsed.bypass).toHaveLength(64);
    expect(parsed.clearCredentials).toBe(true);
  });

  it('enforces the declared size bounds', () => {
    expect(networkProxySaveSchema.safeParse({baseRevision: 0, url: 'x'.repeat(4096)}).success).toBe(true);
    for (const bad of [
      {baseRevision: 0, url: 'x'.repeat(4097)},
      {baseRevision: 0, url: null, bypass: Array.from({length: 65}, () => 'host')},
      {baseRevision: 0, url: null, bypass: ['x'.repeat(201)]},
    ]) expect(networkProxySaveSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects malformed revisions, wrong clearCredentials and stray keys', () => {
    for (const bad of [
      {url: null},
      {baseRevision: -1, url: null},
      {baseRevision: 1.5, url: null},
      {baseRevision: 0, url: null, clearCredentials: false},
      {baseRevision: 0, url: null, password: 'secret'},
    ]) expect(networkProxySaveSchema.safeParse(bad).success).toBe(false);
  });
});

describe('networkProxyDeleteSchema', () => {
  it('accepts only an exact nonnegative integer base revision', () => {
    expect(networkProxyDeleteSchema.safeParse({baseRevision: 0}).success).toBe(true);
    expect(networkProxyDeleteSchema.safeParse({baseRevision: 99}).success).toBe(true);
    for (const bad of [
      {},
      {baseRevision: -1},
      {baseRevision: 1.5},
      {baseRevision: '1'},
      {baseRevision: 1, force: true},
    ]) expect(networkProxyDeleteSchema.safeParse(bad).success).toBe(false);
  });
});
