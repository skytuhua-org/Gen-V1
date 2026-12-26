import { beforeAll, expect, it, vi } from 'vitest';
import type { DesktopBridge } from '../packages/desktop-contract/index.ts';
import { DESKTOP_CHANNELS } from '../packages/desktop-contract/index.ts';
import { parseDesktopSignInTarget } from '../apps/desktop/auth-launcher.ts';
import { pluginDesktopChannelAllowed } from '../apps/desktop/window-policy.ts';

const ipc = vi.hoisted(() => ({ invoke: vi.fn(async (..._args: unknown[]) => {}), expose: vi.fn(), on: vi.fn(), remove: vi.fn() }));
vi.mock('electron', () => ({ contextBridge: { exposeInMainWorld: ipc.expose }, ipcRenderer: { invoke: ipc.invoke, on: ipc.on, removeListener: ipc.remove } }));
let bridge: DesktopBridge;
let closeRequestHandler: (event: unknown, id: unknown) => void;
beforeAll(async () => {
  await import('../apps/desktop/preload.ts');
  bridge = ipc.expose.mock.calls[0][1] as DesktopBridge;
  closeRequestHandler = ipc.on.mock.calls.find(call => call[0] === DESKTOP_CHANNELS.closeRequest)![1] as (event: unknown, id: unknown) => void;
});
it('requests the fixed GitHub device page without passing a URL through preload', async () => {
  expect(bridge.openGitHubDevice).toBeTypeOf('function');
  await bridge.openGitHubDevice!();
  expect(ipc.invoke).toHaveBeenLastCalledWith(DESKTOP_CHANNELS.openGitHubDevice);
  expect(pluginDesktopChannelAllowed(DESKTOP_CHANNELS.openGitHubDevice)).toBe(false);
});
it('recovers active sign-in metadata without payload and denies it to plugin windows', async () => {
  expect(DESKTOP_CHANNELS.activeSignIn).toBe('harness-desktop:active-sign-in');
  await bridge.activeSignIn!();
  expect(ipc.invoke).toHaveBeenLastCalledWith(DESKTOP_CHANNELS.activeSignIn);
  expect(pluginDesktopChannelAllowed(DESKTOP_CHANNELS.activeSignIn)).toBe(false);
});
it('preserves explicit account IDs through the real preload bridge', async () => {
  const accountId = '8933cc31-976d-4f76-a183-035c4b3263e8';
  await bridge.signIn('openai', accountId);
  expect(ipc.invoke).toHaveBeenLastCalledWith(DESKTOP_CHANNELS.signIn, { provider: 'openai', accountId });
  await bridge.signIn('claude-code');
  expect(ipc.invoke).toHaveBeenLastCalledWith(DESKTOP_CHANNELS.signIn, 'claude-code');
});
it.each(['', null])('does not silently reinterpret invalid account %j as legacy authentication', async value => {
  await bridge.signIn('openai', value as never);
  const target = ipc.invoke.mock.calls.at(-1)![1];
  expect(() => parseDesktopSignInTarget(target)).toThrow();
});
it('forwards only serialized project memory through the explicit export channel', async () => {
  expect(bridge.exportProjectMemory).toBeTypeOf('function');
  const serialized = JSON.stringify({redacted: true, scope: {projectId: 'project-a'}});
  await bridge.exportProjectMemory!(serialized);
  expect(ipc.invoke).toHaveBeenLastCalledWith(DESKTOP_CHANNELS.memoryExport, serialized);
});
it('rejects malformed preload inputs before invoking ipcRenderer.invoke', async () => {
  const before = ipc.invoke.mock.calls.length;
  await expect(bridge.personalInstructions!('delete' as never)).rejects.toThrow('Unknown personal instructions action');
  expect(() => bridge.projectPath!({ mode: 'invalid' } as never)).toThrow();
  expect(() => bridge.detach!({ kind: 'unknown' } as never)).toThrow();
  expect(ipc.invoke.mock.calls.length).toBe(before);
});
it('unwraps Electron remote-method transport prefixes on invoke rejection', async () => {
  ipc.invoke.mockRejectedValueOnce(new Error("Error invoking remote method 'harness-desktop:update': Error: Update check blocked."));
  await expect(bridge.update!({ kind: 'check' } as never)).rejects.toThrow(/^Update check blocked\.$/);
});
it('handles closeRequest fail-closed and ignores malformed request IDs', async () => {
  const before = ipc.invoke.mock.calls.length;
  closeRequestHandler(null, 42);
  closeRequestHandler(null, 'x'.repeat(101));
  await Promise.resolve();
  expect(ipc.invoke.mock.calls.length).toBe(before);

  const offAllow = bridge.onCloseRequested!(async () => true);
  const offThrow = bridge.onCloseRequested!(async () => { throw new Error('unsaved check failed'); });
  closeRequestHandler(null, 'req-1');
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(ipc.invoke).toHaveBeenLastCalledWith(DESKTOP_CHANNELS.closeAnswer, { requestId: 'req-1', allow: false });
  offThrow();
  closeRequestHandler(null, 'req-2');
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(ipc.invoke).toHaveBeenLastCalledWith(DESKTOP_CHANNELS.closeAnswer, { requestId: 'req-2', allow: true });
  offAllow();
});
it('denies privileged desktop channels to plugin windows', () => {
  const privileged = [
    DESKTOP_CHANNELS.signIn,
    DESKTOP_CHANNELS.openExternal,
    DESKTOP_CHANNELS.memoryExport,
    DESKTOP_CHANNELS.applyLayout,
    DESKTOP_CHANNELS.update,
    DESKTOP_CHANNELS.settingsExport,
    DESKTOP_CHANNELS.projectPath,
  ];
  for (const channel of privileged) {
    expect(pluginDesktopChannelAllowed(channel)).toBe(false);
  }
});
