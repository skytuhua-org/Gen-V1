import { describe, expect, it } from 'vitest';
import { getPreferences, mergePreferences } from '../packages/contracts/preferences.ts';

describe('Image generation setting (#1311 T02)', () => {
  it('defaults the preference on and persists a toggle through the merge path', () => {
    const base = getPreferences({});
    expect(base.imageGeneration).toBe(true);
    expect(mergePreferences(base, { imageGeneration: false }).imageGeneration).toBe(false);
    expect(mergePreferences(base, {}).imageGeneration).toBe(true);
  });
});
