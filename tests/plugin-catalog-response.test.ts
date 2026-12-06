import { describe, expect, it } from 'vitest';
import { pluginCatalogResponseSchema, pluginFrameBootstrapResponseSchema } from '../packages/plugins/contracts.ts';

const manifest = {
  id: 'synthetic-plugin',
  name: 'Synthetic plugin',
  version: '1.0.0',
  apiVersion: 1,
  compatibleGenVersions: '>=0.6.0',
  frontendEntry: 'frontend/index.html',
  hostEntry: 'host/index.mjs',
};
const extension = { pluginId: 'synthetic-plugin', name: 'Synthetic plugin', version: '1.0.0', hostKind: 'isolated', state: 'ACTIVE' };

describe('plug-in catalog response validation', () => {
  it('accepts a canonical bounded catalog and bootstrap acknowledgement', () => {
    expect(pluginCatalogResponseSchema.parse({ plugins: [manifest], extensions: [extension], theme: 'system' })).toMatchObject({ plugins: [{ id: 'synthetic-plugin' }], extensions: [{ state: 'ACTIVE' }] });
    expect(pluginFrameBootstrapResponseSchema.parse({ ok: true })).toEqual({ ok: true });
  });

  it('rejects foreign catalog fields and malformed extension evidence', () => {
    expect(pluginCatalogResponseSchema.safeParse({ plugins: [{ ...manifest, packagePath: 'C:/private' }] }).success).toBe(false);
    expect(pluginCatalogResponseSchema.safeParse({ plugins: [], extensions: [{ ...extension, executablePath: 'C:/private/host.exe' }] }).success).toBe(false);
    expect(pluginCatalogResponseSchema.safeParse({ plugins: [], theme: 'compromised' }).success).toBe(false);
  });

  it('rejects bootstrap acknowledgements that are not exactly successful', () => {
    expect(pluginFrameBootstrapResponseSchema.safeParse({ ok: false }).success).toBe(false);
    expect(pluginFrameBootstrapResponseSchema.safeParse({ ok: true, executablePath: 'C:/private/host.exe' }).success).toBe(false);
  });
});
