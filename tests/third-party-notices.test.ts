import {describe,expect,it} from 'vitest';
import {readFileSync} from 'node:fs';

const notices=readFileSync(new URL('../THIRD_PARTY_NOTICES.md',import.meta.url),'utf8');
const manifest=JSON.parse(readFileSync(new URL('../third-party/integrations/manifest.json',import.meta.url),'utf8')) as {integrations:{id:string;name:string;version:string;license:string[]}[]};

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
 describe('vendored integration rows match the machine-readable manifest exactly',()=>{
  const rows=new Map<string,{name:string;version:string;license:string;path:string}>();
  for(const line of notices.split('\n')){
   const match=line.match(/^\| (.+) \| (.+) \| (.+) \| `third-party\/integrations\/([a-z0-9-]+)` \|$/);
   if(match)rows.set(match[4],{name:match[1],version:match[2].replaceAll('`',''),license:match[3],path:match[4]});
  }
  function compare(entry:{id:string;name:string;version:string;license:string[]}){
   const row=rows.get(entry.id);
   expect(row,`missing vendored integration row for ${entry.id}`).toBeDefined();
   // Exact comparisons: any version/pin or license drift between the notice table and the manifest fails here.
   expect(row!.name,`${entry.id} display name`).toBe(entry.name);
   expect(row!.version,`${entry.id} version/pin`).toBe(entry.version);
   expect(row!.license.split(' / '),`${entry.id} license family`).toEqual(entry.license);
  }
  it('covers every manifest entry with exact name, version/pin, license family, and local path',()=>{
   expect(notices).toContain('## Vendored integrations');
   expect(manifest.integrations.length).toBe(10);
   for(const entry of manifest.integrations)compare(entry);
   expect(rows.size).toBe(manifest.integrations.length);
  });
  it('comparison is drift-sensitive (negative proof)',()=>{
   const entry=manifest.integrations[0];
   expect(()=>compare({...entry,version:'0.0.0'})).toThrow();
   expect(()=>compare({...entry,license:['MIT']})).toThrow();
   expect(()=>compare({...entry,id:'nonexistent-integration'})).toThrow();
  });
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
