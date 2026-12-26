import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RecordedDiffs } from '../apps/web/src/WorkspacePanelBodies';
import { DEFAULT_PREFERENCES } from '../packages/contracts/preferences';

// T07/R10: recorded comparison preferences must leave unified source verbatim.
const diffs = [
  { id: 'pair', title: 'Pair', before: 'alpha\n \nbeta', after: 'alpha\n\t\nbeta changed', provenance: 'Synthetic recorded comparison' },
  { id: 'unified', title: 'Repository diff', unified: '@@ -1 +1 @@\n-alpha\n+beta', provenance: 'executor; git diff; synthetic' },
];
const render = (patch: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(RecordedDiffs, { diffs, preferences: { ...DEFAULT_PREFERENCES, ...patch } }));
// Intraline marks wrap changed runs in noninteractive spans, so copy fidelity is
// verified on the rendered text rather than HTML serialization contiguity.
const textOf = (html: string) => {
  let out = html, previous = '';
  // Strip to a fixed point: a single pass can re-form tag-shaped text across
  // removed boundaries, which incomplete-multi-character sanitization flags.
  while (out !== previous) { previous = out; out = out.replace(/<[^>]+>/g, ''); }
  return out;
};

describe('recorded comparison display scope', () => {
  it('keeps recorded provenance and unified source verbatim', () => {
    const html = render();
    expect(html).toContain('Synthetic recorded comparison');
    expect(textOf(html)).toContain('@@ -1 +1 @@\n-alpha\n+beta');
  });
  it('keeps whitespace visible and ignores legacy hideWhitespace preference', () => {
    const kept = render();
    expect(textOf(kept)).toContain('alpha\n \nbeta');
    const stillKept = render({ hideWhitespace: true });
    expect(textOf(stillKept)).toContain('alpha\n \nbeta');
    expect(stillKept).toContain('@@ -1 +1 @@');
    expect(stillKept).toContain('-alpha');
  });
  it('fixes layout to split and default-expanded while keeping diffColors as a preference', () => {
    expect(render({ diffLayout: 'split' })).toContain('diff-split');
    expect(render({ diffLayout: 'stacked' })).toContain('diff-split');
    expect(render({ diffDefaultExpanded: false })).toContain(' open=""');
    expect(render({ diffColors: 'blue-orange' })).toContain('diff-colors-blue-orange');
    expect(render()).toContain('diff-colors-red-green');
  });
});
