// Host-only leaf for the entrypoint data-directory resolution chain (#3786 T05).
// Every host entrypoint resolves the same default: HARNESS_DATA_DIR when set,
// otherwise LOCALAPPDATA when present, otherwise the home directory, under
// 'GenerativeHarness'. Desktop callers pass app.getPath('home'); Node callers
// pass homedir(). This module must stay dependency-free so every entrypoint
// (including scripts) can import it without pulling in the runtime graph.
import { join, resolve } from 'node:path';

export type HostEnvironment = Record<string, string | undefined>;

export function defaultDataDir(env: HostEnvironment, home: string): string {
  return join(env.LOCALAPPDATA ?? home, 'GenerativeHarness');
}

export function resolveDataDir(env: HostEnvironment, home: string): string {
  return resolve(env.HARNESS_DATA_DIR ?? defaultDataDir(env, home));
}

export function defaultDesktopProfileDir(env: HostEnvironment, home: string): string {
  return join(env.APPDATA ?? home, 'GenerativeHarnessDesktop');
}

export function defaultPluginDir(env: HostEnvironment, home: string): string {
  return join(env.LOCALAPPDATA ?? home, 'GenV1', 'plugins');
}

export function resolvePluginDir(env: HostEnvironment, home: string): string {
  return resolve(env.HARNESS_PLUGIN_DIR ?? defaultPluginDir(env, home));
}
