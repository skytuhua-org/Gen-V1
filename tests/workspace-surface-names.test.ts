import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { panelLabels } from '../apps/web/src/workspace-context.tsx';

describe('canonical workspace surface names', () => {
  it('panelLabels uses Diff and Notes', () => {
    expect(panelLabels.diff).toBe('Diff');
    expect(panelLabels.notes).toBe('Notes');
  });
  it('panel surface labels match the simplified side panel', () => {
    const source = readFileSync('apps/web/src/WorkspacePanel.tsx', 'utf8') + '\n' + readFileSync('apps/web/src/WorkspacePanelParts.tsx', 'utf8');
    expect(source).toContain("label: 'Diff'");
    expect(source).toContain("label: 'Files'");
    expect(source).toContain("label: 'Terminal'");
    expect(source).toContain("label: 'Pull request'");
    expect(source).toContain("label: 'Plan'");
    expect(source).toContain("label: 'Notes'");
    expect(source).not.toContain('Device');
    expect(source).not.toContain('Usage (dialog)');
  });
  it('the terminal unconfirmed phase reads Awaiting confirmation', () => {
    const source = readFileSync('apps/web/src/TerminalBody.tsx', 'utf8');
    expect(source).toContain("unconfirmed:'Awaiting confirmation'");
    expect(source).not.toContain('Start unconfirmed');
  });
});
