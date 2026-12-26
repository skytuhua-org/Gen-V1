import {readFileSync} from 'node:fs';
import {expect,it,describe} from 'vitest';

const read=(path:string)=>readFileSync(new URL(`../${path}`,import.meta.url),'utf8');
describe('3780-T02 shell landmarks and skip links',()=>{
 const app=read('apps/web/src/App.tsx');
 const settings=read('apps/web/src/Settings.tsx');
 const styles=read('apps/web/src/styles.css');
 const timeline=read('apps/web/src/plan-timeline/TimelineRows.tsx');
 it('the App shell exposes one labelled main workarea with a skip link',()=>{
  expect(app).toMatch(/href="#app-main-workarea"\s+className="skip-link"/);
  expect(app).toContain('role="main" id="app-main-workarea" tabIndex={-1} aria-label="Conversation workspace"');
  expect(app).toMatch(/event\.preventDefault\(\);\s+const target = document\.getElementById\('app-main-workarea'\)/);
 });
 it('in-app fragment navigation does not erase a launch-token fragment',()=>{
  expect(timeline).toContain('event.preventDefault(); const target = document.getElementById(stepDomId(dependency)); target?.scrollIntoView(); target?.focus({ preventScroll: true });');
 });
 it('skip links are visually hidden until focused and surface a visible focus ring',()=>{
  const rule=styles.match(/\.skip-link\s*\{([^}]+)\}/);
  expect(rule,'skip-link base rule exists').not.toBeNull();
  expect(rule![1]).toContain('clip:rect(0,0,0,0)');
  const focus=styles.match(/\.skip-link:focus-visible\s*\{([^}]+)\}/);
  expect(focus,'skip-link focus rule exists').not.toBeNull();
  expect(focus![1]).toContain('outline:2px solid var(--ui-focus-ring)');
  expect(focus![1]).toContain('clip:auto');
 });
 it('the Settings modal content is a div tabpanel, never a nested main landmark',()=>{
  expect(settings).not.toMatch(/<main[\s>]/);
  expect(settings).toContain('<div ref={content} className="settings-content" aria-label="Settings content" role="tabpanel" id="settings-panel"');
 });
 it('desktop surfaces keep their own existing main landmarks out of scope drift',()=>{
  const entry=read('apps/web/src/DesktopEntry.tsx');
  expect(entry).toContain('<main className="desktop-surface"');
 });
});
