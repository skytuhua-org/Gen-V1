import {expect,it} from 'vitest';
import {nativeTitlebarOptions,nativeTitlebarTheme,trustedDesktopSubframe} from '../apps/desktop/window-policy.ts';
it('permits only the explicit generated-widget destination in native subframes and rejects plug-in frames',()=>{
 const origin='http://127.0.0.1:4317',widget='http://localhost:4318';
 expect(trustedDesktopSubframe(widget+'/widget/artifact-id/1?ticket=one#token=two&mountId=three',origin,widget)).toBe(true);
 for(const raw of [
  origin+'/plugins/sample-plugin/frame?session=session&theme=dark',
  origin+'/plugins/sample-plugin/frame?session=fresh-session&theme=light&scopeId=project&surfaceId=plan&resourceId=order',
  'https://outside.invalid/',origin+'/unreviewed.html',origin+'/',origin+'/plugins/sample-plugin/frontend/index.html',
  'data:text/html,untrusted','about:blank',widget+'/',widget+'/widget/artifact-id/0',
  'http://127.0.0.1:4318/widget/artifact-id/1','http://user@localhost:4318/widget/artifact-id/1',
 ])expect(trustedDesktopSubframe(raw,origin,widget),raw).toBe(false);
});
it('uses real Windows titlebar overlays and accepts only a bounded theme',()=>{
 expect(nativeTitlebarOptions('win32')).toMatchObject({titleBarStyle:'hidden',titleBarOverlay:{height:42}});expect(nativeTitlebarOptions('linux')).toEqual({});
 expect(nativeTitlebarTheme('light')).toEqual({color:'#ffffff',symbolColor:'#1f1f1f',height:42});expect(()=>nativeTitlebarTheme('url(secret)')).toThrow();
});
