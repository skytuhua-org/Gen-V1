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
  it('hideWhitespace removes whitespace-only and unchanged lines from the pair, never from unified patches', () => {
    const kept = render();
    expect(textOf(kept)).toContain('alpha\n \nbeta');
    const hidden = render({ hideWhitespace: true });
    expect(hidden).toContain('<pre tabindex="0"><span>beta</span></pre>');
    // The after side keeps the changed row with the inserted run marked; unchanged and whitespace-only rows stay hidden.
    expect(hidden).toContain('<pre tabindex="0"><span>beta <span class="intraline-mark intraline-mark-added">changed</span></span></pre>');
    expect(hidden).toContain('@@ -1 +1 @@');
    expect(hidden).toContain('-alpha');
  });
  it('layout and color preferences reach the rendered comparison classes', () => {
    expect(render({ diffLayout: 'split' })).toContain('diff-split');
    expect(render({ diffLayout: 'stacked' })).not.toContain('diff-split');
    expect(render({ diffColors: 'blue-orange' })).toContain('diff-colors-blue-orange');
    expect(render()).toContain('diff-colors-red-green');
  });
});
