import {describe,expect,it} from 'vitest';
import {trustedDesktopSubframe} from '../apps/desktop/window-policy.ts';

const origin='http://127.0.0.1:4317',widget='http://localhost:4318';
const frame='/plugins/sample-plugin/frame?session=session-123&theme=dark&workspace=overview&view=overview-map';

describe('native installed workspace navigation',()=>{
  it.each([
    '/plugins/sample-plugin/frame?session=session-123&theme=dark&workspace=overview&view=overview-map',
    '/plugins/sample-plugin/frame?session=fresh-session&theme=light&workspace=visuals&view=diagram',
    '/plugins/sample-plugin/frame?session=session-123&theme=dark&workspace=project%3Aoverview&view=map%3Av2',
  ])('rejects plug-in workspace URLs in native subframes after removing the plug-in UI: %s',path=>{
    expect(trustedDesktopSubframe(origin+path,widget)).toBe(false);
  });

  it.each([
    'https://outside.invalid'+frame,
    'http://localhost:4317'+frame,
    'http://127.0.0.1:4318'+frame,
    'http://user@127.0.0.1:4317'+frame,
    origin+frame.replace('sample-plugin','%73ample-plugin'),
    origin+frame.replace('sample-plugin','sample-plugin%2fother'),
    origin+frame.replace('sample-plugin','sample-plugin%252fother'),
    origin+frame.replace('sample-plugin','constructor'),
    origin+frame.replace('/frame?','/frontend/index.html?'),
    origin+frame.replace('/frame?','/frame/?'),
    origin+frame.replace('/frame?','/%66rame?'),
    origin+frame.replace('/frame?','/../sample-plugin/frame?'),
    origin+frame.replace('/frame?','/%2e%2e/sample-plugin/frame?'),
    origin+frame.replace('/frame?','\\frame?'),
    origin+frame.replace('session-123',''),
    origin+frame.replace('session-123','bad%2Fsession'),
    origin+frame.replace('theme=dark','theme=invalid'),
    origin+frame.replace('&workspace=overview',''),
    origin+frame.replace('&view=overview-map',''),
    origin+frame.replace('workspace=overview','workspace='),
    origin+frame.replace('view=overview-map','view=../personal'),
    origin+frame.replace('view=overview-map','view=%2Fpersonal'),
    origin+frame.replace('view=overview-map','view=constructor'),
    origin+frame.replace('view=overview-map','view='+ 'a'.repeat(101)),
    origin+frame+'&session=other',
    origin+frame+'&workspace=other',
    origin+frame+'&view=other',
    origin+frame+'&installId=other',
    origin+frame+'&scopeId=project&surfaceId=plan',
    origin+frame+'&resourceId=order',
    origin+frame+'&url=https://outside.invalid/',
    origin+frame+'#replacement',
    origin+frame.replace('&workspace=overview&view=overview-map','&view=overview-map&workspace=overview'),
  ])('rejects a noncanonical or mixed-owner workspace URL: %s',raw=>{
    expect(trustedDesktopSubframe(raw,widget)).toBe(false);
  });

  it.each(['/../sample-plugin/frame?','/%2e%2e/sample-plugin/frame?','\\frame?'])('rejects a normalized conversation path too: %s',path=>{
    const conversation=frame.replace('&workspace=overview&view=overview-map','');
    expect(trustedDesktopSubframe(origin+conversation.replace('/frame?',path),widget)).toBe(false);
  });
});
