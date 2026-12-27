import {afterEach, describe, expect, it, vi} from 'vitest';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../packages/storage/store.ts';
import {WorkspaceRepository} from '../packages/core/workspace-layout.ts';
import {WORKSPACE_PRESETS, isSupportedWorkspacePreset} from '../packages/contracts/workspace.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {vi.unstubAllGlobals(); vi.resetModules(); vi.restoreAllMocks(); for (const close of cleanup.splice(0).reverse()) await close();});

/** M15-D01: no retired CodeReviewHost/ResearchHost/Custom creation path exists. */
describe('M15-D01 retired surface absence', () => {
  it('rejects creating every retired preset; only workspace and all-agents are supported', async () => {
    expect(WORKSPACE_PRESETS).toEqual(['workspace', 'all-agents', 'code-review', 'research', 'custom']);
    expect(WORKSPACE_PRESETS.filter(isSupportedWorkspacePreset)).toEqual(['workspace', 'all-agents']);
    const root = mkdtempSync(join(tmpdir(), 'm15-v6-presets-')), store = new Store(join(root, 'data'));
    cleanup.push(async () => {store.close(); rmSync(root, {recursive: true, force: true});});
    const repository = new WorkspaceRepository(store);
    for (const preset of ['code-review', 'research', 'custom'] as const) {
      let code: string | undefined;
      try {repository.command({id: 'retired-' + preset, type: 'workspace.canvas.create', threadId: 'thread-a', payload: {name: 'Retired', preset}});} catch (error) {code = (error as {code?: string}).code;}
      expect(code).toBe('PRESET_RETIRED');
    }
    for (const preset of ['workspace', 'all-agents'] as const)
      expect(repository.command({id: 'supported-' + preset, type: 'workspace.canvas.create', threadId: 'thread-a', payload: {name: 'Live', preset}})).toBeDefined();
  });
  it('restores no retired review host in the shared workspace surfaces', () => {
    for (const file of ['apps/web/src/WorkspaceSurfaceBody.tsx', 'apps/web/src/App.tsx', 'packages/ui-shell/ChatView.tsx', 'apps/web/src/WorkActivity.tsx']) {
      const text = readFileSync(join(__dirname, '..', file), 'utf8');
      for (const retired of ['CodeReviewHost', 'ResearchHost', 'CustomWorkspaceHost', 'VisualsHost'])
        expect(text, `${file} must not recreate ${retired}`).not.toContain(retired);
    }
  });
});
