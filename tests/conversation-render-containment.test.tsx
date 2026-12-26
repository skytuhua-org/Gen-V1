import {describe, it, expect} from 'vitest';
import {readFileSync} from 'node:fs';

// Regression coverage for audit M10a (#3712): a render failure in the main
// conversation transcript must be contained to the transcript surface so the
// composer (and its draft), navigation and unrelated panes remain usable.
//
// Behavioral containment, bounded diagnostics and shell survivability of the
// boundary itself are covered by tests/surface-boundary.test.tsx (#4058);
// these tests pin the wiring contract this PR adds: the transcript is inside
// a conversation-scoped boundary and the composer/draft surface is outside it.

const source=readFileSync('apps/web/src/App.tsx','utf8');
const wrap=`<SurfaceBoundary label="conversation" resetKey={thread?.id ?? 'new'}>`;

describe('conversation render containment (M10a)',()=>{
  it('wraps the transcript in a boundary that resets when the open thread changes',()=>{
    const at=source.indexOf(wrap),transcript=source.indexOf('<Transcript',at),close=source.indexOf('</SurfaceBoundary>',at);
    expect(at).toBeGreaterThan(-1);
    expect(transcript).toBeGreaterThan(at);
    expect(close).toBeGreaterThan(transcript);
    // The composer and its draft follow the boundary, so a transcript failure cannot unmount them.
    expect(source.slice(at,close)).not.toContain('<Composer');
    expect(source.indexOf('<Composer',close)).toBeGreaterThan(close);
  });

  it('the recovery affordance copy preserves conversation state (boundary contract)',()=>{
    const boundary=readFileSync('apps/web/src/SurfaceBoundary.tsx','utf8');
    expect(boundary).toContain('Your conversation and saved state are retained.');
    expect(boundary).toContain('Retry rendering');
    expect(boundary).toContain('role="alert"');
  });
});
