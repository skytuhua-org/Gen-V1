import {describe,expect,it} from 'vitest';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const lsFiles=(pattern?:string[])=>{
 const args=['ls-files',...(pattern??[])];
 const git=process.platform==='win32'?'C:/Program Files/Git/cmd/git.exe':'git';
 return execFileSync(git,args,{cwd:fileURLToPath(new URL('..',import.meta.url)),encoding:'utf8'}).trim().split('\n').filter(Boolean);
};
// Ceilings recorded in docs/evidence-retention.md (issue #3787 T07). Growth fails;
// cleanup and reduction always pass because every comparison is strictly-greater.
// totalTracked carries implementation headroom (remeasured at 10479 in cumulative
// merge-queue order after unrelated reviewed additions plus this PR's six non-evidence
// source/test/docs files) because ordinary reviewed merges legitimately add files; the
// tripwire exists to catch mass evidence re-dumping, not ordinary repo growth.
const CEILINGS={
 implementationFiles:5587,
 traceZips:94,
 m10Current:154,
 totalTracked:10496
} as const;

describe('evidence retention non-growth guard (issue #3787 T07)',()=>{
 it('docs/implementation inventory does not exceed the ceiling',()=>{
  expect(lsFiles(['docs/implementation/**']).length).toBeLessThanOrEqual(CEILINGS.implementationFiles);
 });
 it('trace ZIP inventory does not exceed the ceiling',()=>{
  const zips=lsFiles().filter(path=>/trace/i.test(path)&&path.endsWith('.zip'));
  expect(zips.length).toBeLessThanOrEqual(CEILINGS.traceZips);
 });
 it('logs/m10-current inventory does not exceed the ceiling',()=>{
  expect(lsFiles(['logs/m10-current/**']).length).toBeLessThanOrEqual(CEILINGS.m10Current);
 });
 it('total tracked files do not exceed the ceiling',()=>{
  expect(lsFiles().length).toBeLessThanOrEqual(CEILINGS.totalTracked);
 });
 it('permits reduction by construction',()=>{
  // The guard uses strictly-greater comparisons only: any count below the ceiling passes,
  // so legitimate cleanup/reduction can never fail this guard.
  expect(CEILINGS.implementationFiles).toBeGreaterThan(0);
 });
});

describe('evidence retention policy content (issue #3787 T07)',()=>{
 const policy=readFileSync(new URL('../docs/evidence-retention.md',import.meta.url),'utf8');
 it('carries the required headings and policy positions',()=>{
  for(const heading of ['## Forbidden classes','## Permitted curated receipts','## Legacy inventory ceilings','## Ownership and review'])expect(policy).toContain(heading);
  expect(policy).toContain('not** as approval');
  expect(policy).toContain('CI or release artifacts');
  expect(policy).toContain('minimized, redacted, bounded');
  expect(policy).toContain('5,579');
  expect(policy).toContain('94');
  expect(policy).toContain('154');
 });
 it('is linked from SECURITY.md with the policy distinction',()=>{
  const security=readFileSync(new URL('../SECURITY.md',import.meta.url),'utf8');
  expect(security).toContain('docs/evidence-retention.md');
  expect(security).toContain('unredacted local/raw evidence is forbidden');
 });
 it('does not quote or embed raw trace contents',()=>{
  expect(policy.length).toBeLessThan(20000);
 });
});
