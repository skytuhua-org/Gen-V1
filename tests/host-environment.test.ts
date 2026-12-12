import { describe, expect, it } from 'vitest';
import { join, resolve } from 'node:path';
import { defaultDataDir, defaultDesktopProfileDir, defaultPluginDir, resolveDataDir, resolvePluginDir } from '../packages/host-environment/index.ts';

describe('host environment data-directory resolution', () => {
  it('prefers an explicit HARNESS_DATA_DIR over every fallback', () => {
    const env = { HARNESS_DATA_DIR: 'explicit-dir', LOCALAPPDATA: 'local-app-data' };
    expect(resolveDataDir(env, 'home-dir')).toBe(resolve('explicit-dir'));
  });

  it('composes LOCALAPPDATA with the product directory when no override is set', () => {
    expect(resolveDataDir({ LOCALAPPDATA: 'local-app-data' }, 'home-dir')).toBe(resolve(join('local-app-data', 'GenerativeHarness')));
    expect(defaultDataDir({ LOCALAPPDATA: 'local-app-data' }, 'home-dir')).toBe(join('local-app-data', 'GenerativeHarness'));
  });

  it('falls back to the home directory when LOCALAPPDATA is missing, without dereferencing undefined', () => {
    expect(() => resolveDataDir({}, 'home-dir')).not.toThrow();
    expect(resolveDataDir({}, 'home-dir')).toBe(resolve(join('home-dir', 'GenerativeHarness')));
    expect(defaultDataDir({}, 'home-dir')).toBe(join('home-dir', 'GenerativeHarness'));
  });

  it('treats an empty HARNESS_DATA_DIR string as a present value, preserving entrypoint validation behavior', () => {
    // host.ts validates the empty string before resolution; the resolver must not
    // silently reinterpret it as absent, or that validation could never fire.
    expect(resolveDataDir({ HARNESS_DATA_DIR: '' }, 'home-dir')).toBe(resolve(''));
  });

  it('composes the desktop profile directory from APPDATA with home fallback', () => {
    expect(defaultDesktopProfileDir({ APPDATA: 'roaming-app-data' }, 'home-dir')).toBe(join('roaming-app-data', 'GenerativeHarnessDesktop'));
    expect(defaultDesktopProfileDir({}, 'home-dir')).toBe(join('home-dir', 'GenerativeHarnessDesktop'));
  });

  it('accepts the desktop home provider shape (app.getPath) and the node homedir shape identically', () => {
    // Both providers are plain strings at the boundary; resolution is provider-agnostic.
    expect(resolveDataDir({}, 'C:/Users/test')).toBe(resolve(join('C:/Users/test', 'GenerativeHarness')));
  });
  it('resolves the plugin directory through the same chain with HARNESS_PLUGIN_DIR override', () => {
    expect(resolvePluginDir({ HARNESS_PLUGIN_DIR: 'explicit-plugins' }, 'home-dir')).toBe(resolve('explicit-plugins'));
    expect(resolvePluginDir({ LOCALAPPDATA: 'local-app-data' }, 'home-dir')).toBe(resolve(join('local-app-data', 'GenV1', 'plugins')));
    expect(defaultPluginDir({}, 'home-dir')).toBe(join('home-dir', 'GenV1', 'plugins'));
  });
});
