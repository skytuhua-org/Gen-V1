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

const source=readFileSync('apps/web/src/CanvasThread.tsx','utf8');
const wrap='<SurfaceBoundary label="conversation" resetKey={thread.id}><div ref={findTranscript}';

describe('conversation render containment (M10a)',()=>{
  it('the transcript render path is wrapped in a conversation-scoped SurfaceBoundary',()=>{
    const at=source.indexOf(wrap);
    expect(at).toBeGreaterThan(-1);
    const transcriptClose=source.indexOf('</SurfaceBoundary>}',at);
    expect(transcriptClose).toBeGreaterThan(at);
  });

  it('the boundary resets on ownership change, not incidentally',()=>{
    // resetKey is the owning thread id: the recovery state clears when the
    // conversation changes owner, never from unrelated parent re-renders.
    expect(source).toContain('<SurfaceBoundary label="conversation" resetKey={thread.id}>');
  });

  it('the composer and its draft surface render outside the transcript boundary',()=>{
    const at=source.indexOf(wrap);
    expect(at).toBeGreaterThan(-1);
    const transcriptClose=source.indexOf('</SurfaceBoundary>}',at);
    expect(transcriptClose).toBeGreaterThan(at);
    // The composer mount for the owning thread follows the boundary close in
    // the same CanvasThread render output, so a transcript failure cannot
    // unmount it or discard the in-progress draft.
    const composer=source.indexOf('<Composer restoredSurface',transcriptClose);
    expect(composer).toBeGreaterThan(transcriptClose);
    expect(composer).toBeLessThan(transcriptClose+3000);
  });

  it('the recovery affordance copy preserves conversation state (boundary contract)',()=>{
    const boundary=readFileSync('apps/web/src/SurfaceBoundary.tsx','utf8');
    expect(boundary).toContain('Your conversation and saved state are retained.');
    expect(boundary).toContain('Retry rendering');
    expect(boundary).toContain('role="alert"');
  });
});
