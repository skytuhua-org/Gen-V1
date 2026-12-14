import {describe,expect,it} from 'vitest';
import {readFileSync} from 'node:fs';

const read=(path:string)=>readFileSync(new URL(`../${path}`,import.meta.url),'utf8');
const DOCS=['CHANGELOG.md','docs/progress.md','docs/public/release-notes.md','docs/releasing.md','PRODUCT.md'] as const;

describe('0.6.5 release identity docs (issue #3787 T01)',()=>{
 it('dates the changelog entry and carries canonical published-prerelease wording',()=>{
  const changelog=read('CHANGELOG.md');
  expect(changelog).toContain('## 0.6.5 — 2026-12-05');
  expect(changelog).toContain('Published unsigned prerelease');
  expect(changelog).not.toContain('## 0.6.5 — YYYY-MM-DD');
 });
 it('uses no YYYY-MM-DD release-date placeholders in authoritative docs',()=>{
  for(const doc of DOCS)expect(read(doc)).not.toContain('0.6.5 — YYYY-MM-DD');
  expect(read('docs/progress.md')).not.toContain('#065--yyyy-mm-dd');
  expect(read('docs/public/release-notes.md')).not.toContain('#065--yyyy-mm-dd');
 });
 it('never calls 0.6.5 stable, signed, or unreleased in authoritative docs',()=>{
  for(const doc of DOCS){
   const text=read(doc);
   expect(text).not.toMatch(/0\.6\.5[^.]{0,120}\bunreleased\b/i);
   expect(text).not.toMatch(/\bunreleased\b[^.]{0,120}0\.6\.5/i);
   expect(text).not.toMatch(/0\.6\.5[^.]{0,80}\bstable release\b/i);
   expect(text).not.toMatch(/0\.6\.5[^.]{0,80}\bsigned\b(?!.*unsigned)/i);
  }
 });
 it('names v0.6.5 as the current published preview in release notes',()=>{
  const notes=read('docs/public/release-notes.md');
  expect(notes).toContain('v0.6.5 prerelease');
  expect(notes).toContain('current published preview');
  expect(notes).toContain('2026-12-05');
 });
 it('records the published prerelease identity in PRODUCT.md and progress.md',()=>{
  expect(read('PRODUCT.md')).toContain('published unsigned prerelease');
  expect(read('docs/progress.md')).toContain('published unsigned prerelease');
 });
});

describe('generated-app and M12 documentation drift (issue #3787 T02)',()=>{
 it('documents generated apps as preview-enabled, not disabled',()=>{
  expect(read('DESIGN.md')).not.toContain('Generated applications remain disabled');
  expect(read('DESIGN.md')).toContain('enabled as preview');
  const readme=read('packages/widgets/README.md');
  expect(readme).not.toContain('GENERATED_APPS_ENABLED=false');
  expect(readme).toContain('GENERATED_APPS_ENABLED=true');
  const source=read('packages/core/widgets.ts');
  expect(source).not.toContain('Enable only after storage, startup, and browser responsiveness gates pass.');
  expect(source).toContain('export const GENERATED_APPS_ENABLED = true;');
 });
 it('records the M12 implementation, registered flags and receipts in progress.md',()=>{
  const progress=read('docs/progress.md');
  expect(progress).not.toContain('No owner implementation found on main');
  expect(progress).not.toContain('absent from both registries');
  expect(progress).toContain('packages/core/tool-programs.ts');
  expect(progress).toContain('packages/runtime/python-program-worker.ts');
  expect(progress).toContain('implementation/v3/M12-verification.json');
  expect(progress).toContain('implementation/v3/M12-handoff.md');
  expect(progress).toContain('implementation/v6/M12/M12-verification.json');
  expect(progress).toContain('tools.jsReadProgramV1');
 });
});
