import {describe,expect,it} from 'vitest';
import {readFileSync} from 'node:fs';

const source = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

describe('DesktopBrowser observation discipline', () => {
  const text = source('apps/web/src/DesktopBrowser.tsx');
  it('coalesces mutation-driven measurement instead of measuring every document mutation', () => {
    // The mutation observer routes through the throttle, so streaming content
    // bursts produce at most one measurement per interval rather than one per frame.
    expect(text).toContain('throttleLatest(');
    expect(text).toContain('new MutationObserver(records=>{if(browserSlotMutationRelevant(element,records))queue();})');
    expect(text).not.toContain('new MutationObserver(update)');
  });
  it('filters unrelated nested mutations while retaining occlusion and ancestor-chain triggers', () => {
    expect(text).toContain('const browserSlotMutationRelevant=');
    expect(text).toContain('chain.has(record.target as Element)');
    expect(text).toContain('occlusionMutationElement(record.target)');
    expect(text).toContain("record.type!=='childList'");
  });
  it('keeps a single pending animation frame and disconnects everything on unmount', () => {
    expect(text).toContain('cancelAnimationFrame(frame);frame=requestAnimationFrame(');
    const cleanup = text.slice(text.indexOf('return()=>{'));
    expect(cleanup).toContain('coalesced.cancel()');
    expect(cleanup).toContain('observer.disconnect()');
    expect(cleanup).toContain('mutations.disconnect()');
  });
  it('does not resend unchanged geometry to the bridge', () => {
    expect(text).toContain('if(key===last||key===failed)return;');
  });
});
