import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

it('still publishes desktop state to the main window when another renderer closes', () => {
  const source = ts.createSourceFile('main.ts', readFileSync(new URL('../apps/desktop/main.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest);
  const broadcast = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'broadcast');
  if (!broadcast) throw Error('Desktop state publisher is missing');
  const { outputText } = ts.transpileModule(broadcast.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  // Run the real publisher without starting Electron. Only the renderer edge is synthetic.
  const failed = vi.fn(() => { throw Error('Render frame was disposed'); }), stopped = vi.fn(), main = vi.fn();
  const windows = [
    { id: 'closed', surface: { kind: 'main' }, window: { isDestroyed: () => true, webContents: { send: stopped } } },
    { id: 'failing', surface: { kind: 'main' }, window: { isDestroyed: () => false, webContents: { send: failed } } },
    { id: 'main', surface: { kind: 'main' }, window: { isDestroyed: () => false, webContents: { send: main } } },
  ];
  const publish = new Function('windows', 'channels', 'snapshot', 'appZoom', 'zoomSequence', outputText + '\nbroadcast("origin-1");');
  expect(() => publish(windows, { state: 'state' }, (record: { id: string }) => ({ id: record.id }), 1.25, 3)).not.toThrow();
  expect(stopped).not.toHaveBeenCalled();
  expect(failed).toHaveBeenCalledWith('state', { id: 'failing', appZoom: { factor: 1.25, sequence: 3, origin: 'origin-1' } });
  expect(main).toHaveBeenCalledExactlyOnceWith('state', { id: 'main', appZoom: { factor: 1.25, sequence: 3, origin: 'origin-1' } });
});

it('publishes the power state in every desktop snapshot', () => {
  const source = ts.createSourceFile('main.ts', readFileSync(new URL('../apps/desktop/main.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest);
  const snapshot = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'snapshot');
  if (!snapshot) throw Error('Desktop snapshot builder is missing');
  const { outputText } = ts.transpileModule(snapshot.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const build = new Function('windows', 'info', 'backendError', 'layoutError', 'updateStatus', 'powerState', 'process', 'record', 'bookmarkRevision', 'bookmarks', 'BOOKMARK_LIMIT', 'bookmarkNotice', 'appZoom', 'zoomSequence', outputText + '\nreturn snapshot(record);');
  const record = { id: 'main', dockedBrowser: undefined, surface: { kind: 'main' } };
  const state = build(new Map(), () => ({ id: 'main' }), undefined, undefined, { state: 'idle', message: '' }, { state: 'holding', reason: 'tasks' }, { platform: 'linux' }, record, 0, [], 50, undefined, 1, 0) as { power: unknown };
  expect(state.power).toEqual({ state: 'holding', reason: 'tasks' });
});
