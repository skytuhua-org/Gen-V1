import {describe, expect, it} from 'vitest';
import {integrationIdSchema, integrationPreferenceSchema, integrationPreferencesSchema, DEFAULT_INTEGRATIONS} from '../packages/contracts/integrations.ts';

describe('integrationIdSchema', () => {
  it('accepts every documented integration id', () => {
    for (const id of ['humanizer', 'emil', 'impeccable', 'graphify', 'promptfoo', 'biome', 'superpowers', 'spec-kit', 'context7', 'ponytail'] as const) {
      expect(integrationIdSchema.safeParse(id).success).toBe(true);
    }
  });

  it('rejects unknown ids and wrong casing', () => {
    for (const bad of ['unknown', 'Ponytail', 'context-7', '', 42, null]) {
      expect(integrationIdSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('integrationPreferenceSchema', () => {
  it('accepts a minimal preference and every documented mode', () => {
    expect(integrationPreferenceSchema.safeParse({enabled: true}).success).toBe(true);
    expect(integrationPreferenceSchema.safeParse({enabled: false}).success).toBe(true);
    for (const mode of ['off', 'lite', 'full', 'ultra'] as const) {
      expect(integrationPreferenceSchema.safeParse({enabled: true, mode}).success).toBe(true);
    }
  });

  it('rejects malformed preferences', () => {
    for (const bad of [
      {},
      {enabled: 'yes'},
      {enabled: true, mode: 'max'},
      {enabled: true, mode: 'FULL'},
      {enabled: true, extra: true},
    ]) expect(integrationPreferenceSchema.safeParse(bad).success).toBe(false);
  });
});

describe('integrationPreferencesSchema', () => {
  it('accepts an empty record, a single entry and a fully populated record', () => {
    expect(integrationPreferencesSchema.safeParse({}).success).toBe(true);
    expect(integrationPreferencesSchema.safeParse({ponytail: {enabled: false}}).success).toBe(true);
    expect(integrationPreferencesSchema.safeParse(DEFAULT_INTEGRATIONS).success).toBe(true);
  });

  it('rejects unknown integration keys and malformed nested preferences', () => {
    for (const bad of [
      {unknownIntegration: {enabled: true}},
      {Ponytail: {enabled: true}},
      {ponytail: {enabled: 'yes'}},
      {ponytail: {enabled: true, mode: 'max'}},
      {ponytail: {enabled: true, extra: true}},
      {ponytail: null},
    ]) expect(integrationPreferencesSchema.safeParse(bad).success).toBe(false);
  });

  it('does not inject missing keys during parse', () => {
    expect(integrationPreferencesSchema.parse({ponytail: {enabled: false}})).toEqual({ponytail: {enabled: false}});
  });
});

describe('DEFAULT_INTEGRATIONS', () => {
  it('covers every integration id exactly once', () => {
    expect(Object.keys(DEFAULT_INTEGRATIONS).sort()).toEqual([...integrationIdSchema.options].sort());
  });

  it('enables every integration by default and sets ponytail to full mode', () => {
    for (const [id, preference] of Object.entries(DEFAULT_INTEGRATIONS)) {
      expect(preference.enabled, id).toBe(true);
    }
    expect(DEFAULT_INTEGRATIONS.ponytail).toEqual({enabled: true, mode: 'full'});
  });

  it('has no explicit mode on non-ponytail integrations', () => {
    for (const [id, preference] of Object.entries(DEFAULT_INTEGRATIONS)) {
      if (id !== 'ponytail') expect(preference.mode, id).toBeUndefined();
    }
  });
});
