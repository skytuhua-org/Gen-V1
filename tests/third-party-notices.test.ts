import {describe,expect,it} from 'vitest';
import {readFileSync} from 'node:fs';

const notices=readFileSync(new URL('../THIRD_PARTY_NOTICES.md',import.meta.url),'utf8');
const manifest=JSON.parse(readFileSync(new URL('../third-party/integrations/manifest.json',import.meta.url),'utf8')) as {integrations:{id:string;version:string}[]};

describe('third-party notices coverage (issue #3787 T03)',()=>{
 it('covers the bundled runtime and tooling rows with exact versions',()=>{
  expect(notices).toContain('## Bundled runtime and tooling');
  expect(notices).toContain('`2.53.0.windows.1`');
  expect(notices).toContain('`2.87.3`');
  expect(notices).toContain('`24.22.2`');
  expect(notices).toContain('`3.14` series');
  expect(notices).toContain('`45.5.0`');
 });
 it('points MinGit at its GPL license, upstream source, and pinned archive URL',()=>{
  expect(notices).toContain('GPL-2.0');
  expect(notices).toContain('git-for-windows/git');
  expect(notices).toContain('https://github.com/git-for-windows/git/releases/download/v2.53.0.windows.1/MinGit-2.53.0-64-bit.zip');
 });
 it('covers every vendored integration manifest entry with license and local path',()=>{
  expect(notices).toContain('## Vendored integrations');
  for(const entry of manifest.integrations){
   expect(notices,`missing vendored integration row for ${entry.id}`).toContain(`third-party/integrations/${entry.id}`);
  }
  expect(manifest.integrations.length).toBe(10);
 });
 it('keeps mysql2 at the pinned 3.24.6 version',()=>{
  expect(notices).toContain('mysql2` 3.24.6');
  expect(notices).not.toContain('mysql2` 3.15.3');
 });
 it('preserves the KaTeX SIL Open Font License text',()=>{
  expect(notices).toContain('SIL OPEN FONT LICENSE Version 1.1');
  expect(notices).toContain('Reserved Font Name entries for KaTeX_AMS');
 });
 it('keeps the Vespin Apache-2.0 license and notices references',()=>{
  expect(notices).toContain('third-party/vespin/LICENSE');
  expect(notices).toContain('third-party/vespin/NOTICE');
 });
});
