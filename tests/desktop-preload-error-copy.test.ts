import { beforeAll, expect, it, vi } from 'vitest';
import type { DesktopBridge } from '../packages/desktop-contract/index.ts';
import { DESKTOP_CHANNELS } from '../packages/desktop-contract/index.ts';

const ipc = vi.hoisted(() => ({ invoke: vi.fn(async (..._args: unknown[]) => {}), expose: vi.fn(), on: vi.fn(), remove: vi.fn() }));
vi.mock('electron', () => ({ contextBridge: { exposeInMainWorld: ipc.expose }, ipcRenderer: { invoke: ipc.invoke, on: ipc.on, removeListener: ipc.remove } }));
let bridge: DesktopBridge;
beforeAll(async () => { await import('../apps/desktop/preload.ts'); bridge = ipc.expose.mock.calls[0][1] as DesktopBridge; });

it('unwraps the Electron IPC error wrapper so callers receive the stable main-process message', async () => {
  const wrapped = new Error("Error invoking remote method 'harness-desktop:project-path': Error: This file is no longer in the project. Refresh Files.");
  ipc.invoke.mockRejectedValueOnce(wrapped);
  await expect(bridge.projectPath!({ projectId: 'project-a', path: 'gone.txt', action: 'reveal' })).rejects.toThrow('This file is no longer in the project. Refresh Files.');
  ipc.invoke.mockRejectedValueOnce(wrapped);
  await expect(bridge.projectPath!({ projectId: 'project-a', path: 'gone.txt', action: 'reveal' })).rejects.not.toThrow('Error invoking remote method');
});
it('never swallows or rewrites ordinary errors that lack the exact wrapper prefix', async () => {
  const plain = new Error('This file is no longer in the project. Refresh Files.');
  ipc.invoke.mockRejectedValueOnce(plain);
  await expect(bridge.projectPath!({ projectId: 'project-a', path: 'gone.txt', action: 'reveal' })).rejects.toThrow('This file is no longer in the project. Refresh Files.');
  const foreign = new Error("Error invoking remote method 'some-other-channel': Error: unrelated");
  ipc.invoke.mockRejectedValueOnce(foreign);
  // A wrapper naming a different channel still carries a stable tail; unwrapping by exact prefix is correct for any channel.
  await expect(bridge.projectPath!({ projectId: 'project-a', path: 'gone.txt', action: 'reveal' })).rejects.not.toThrow('Error invoking remote method');
});
it('applies the unwrapping consistently across bridge methods', async () => {
  const wrapped = new Error("Error invoking remote method 'harness-desktop:thread-export': Error: Export storage is full.");
  ipc.invoke.mockRejectedValueOnce(wrapped);
  await expect(bridge.exportThreadMarkdown!({ threadId: 'thread-1', filename: 'x.md', content: 'x' })).rejects.toThrow('Export storage is full.');
  ipc.invoke.mockRejectedValueOnce(wrapped);
  await expect(bridge.exportThreadMarkdown!({ threadId: 'thread-1', filename: 'x.md', content: 'x' })).rejects.not.toThrow('Error invoking remote method');
});
