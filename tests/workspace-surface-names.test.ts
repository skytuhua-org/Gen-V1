import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { panelLabels } from '../apps/web/src/WorkspaceControls.tsx';

// Canonical surface names (issue #1950 rev1): the notes surface is Memory
// everywhere, the output surface is Executor output everywhere, and the
// terminal pending phase is user-facing copy, not a machine term.
describe('canonical workspace surface names (#1950)', () => {
  it('panelLabels uses Memory and Executor output', () => {
    expect(panelLabels.notes).toBe('Memory');
    expect(panelLabels.output).toBe('Executor output');
  });
  it('panel tabLabels match the canonical names', () => {
    const source = readFileSync('apps/web/src/WorkspacePanel.tsx', 'utf8');
    const labels = source.match(/tabLabels[^=]*=\s*\{([^}]+)\}/)![1];
    expect(labels).toContain("notes:'Memory'");
    expect(labels).toContain("output:'Executor output'");
    expect(labels).not.toContain("notes:'Notes'");
    expect(labels).not.toContain("output:'Output'");
  });
  it('the launcher button names the notes surface Memory', () => {
    const source = readFileSync('apps/web/src/WorkspacePanelBodies.tsx', 'utf8');
    expect(source).toContain('aria-label="Memory"');
    expect(source).not.toContain('aria-label="Notes"');
  });
  it('the terminal unconfirmed phase reads Awaiting confirmation', () => {
    const source = readFileSync('apps/web/src/TerminalBody.tsx', 'utf8');
    expect(source).toContain("unconfirmed:'Awaiting confirmation'");
    expect(source).not.toContain('Start unconfirmed');
  });
  it('no user-facing surface copy still says Notes or Output or Start unconfirmed', () => {
    for (const file of ['apps/web/src/WorkspaceControls.tsx', 'apps/web/src/WorkspacePanel.tsx', 'apps/web/src/WorkspacePanelBodies.tsx', 'apps/web/src/TerminalBody.tsx']) {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toContain('Start unconfirmed');
      expect(source).not.toMatch(/aria-label="Notes"/);
    }
  });
});
