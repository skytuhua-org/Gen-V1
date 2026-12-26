import { describe, expect, it } from 'vitest';
import { capabilityEnabled, capabilityFlagEnvName, configureHostCapabilityFlags, type CapabilityFlagKey } from '../packages/core/capability-flags.ts';
import { getPreferences, mergePreferences } from '../packages/contracts/preferences.ts';

describe('media.imageGenerationV1 flag and Image generation setting (#1311 T02)', () => {
  it('lists the flag with default off and keeps unknown-key rejection', () => {
    const restore = configureHostCapabilityFlags({});
    try {
      expect(capabilityEnabled('media.imageGenerationV1')).toBe(false);
      expect(capabilityFlagEnvName('media.imageGenerationV1')).toBe('HARNESS_FLAG_MEDIA_IMAGE_GENERATION_V1');
      expect(() => configureHostCapabilityFlags({ 'media.nopeV1': true } as unknown as Record<CapabilityFlagKey, boolean>)).toThrow();
    } finally { restore(); }
  });

  it('defaults the preference on and persists a toggle through the merge path', () => {
    const base = getPreferences({});
    expect(base.imageGeneration).toBe(true);
    expect(mergePreferences(base, { imageGeneration: false }).imageGeneration).toBe(false);
    expect(mergePreferences(base, {}).imageGeneration).toBe(true);
  });
});
