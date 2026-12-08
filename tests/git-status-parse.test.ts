import {describe,expect,it} from 'vitest';
import {statusBranch} from '../packages/workspace/git-storage.ts';
import {reviewSnapshotDrift,trackedStatusPorcelain} from '../packages/workspace/tools.ts';

describe('statusBranch',()=>{
 it('reads the branch from a porcelain -b header',()=>{
  expect(statusBranch('## main')).toBe('main');
  expect(statusBranch('## feature/topic')).toBe('feature/topic');
 });
 it('drops upstream and ahead/behind suffixes',()=>{
  expect(statusBranch('## main...origin/main')).toBe('main');
  expect(statusBranch('## main...origin/main [ahead 2, behind 1]')).toBe('main');
 });
 it('reports an empty branch on a detached HEAD',()=>{
  expect(statusBranch('## HEAD (no branch)')).toBe('');
 });
 it('keeps branches whose name starts with HEAD',()=>{
  expect(statusBranch('## HEAD-fix')).toBe('HEAD-fix');
 });
 it('reads the unborn-branch header',()=>{
  expect(statusBranch('## No commits yet on trunk')).toBe('trunk');
 });
 it('rejects output without a branch header',()=>{
  expect(()=>statusBranch(' M file.txt')).toThrowError(/branch header/);
 });
});

describe('trackedStatusPorcelain review snapshots',()=>{
 const nul='\0';
 it('drops untracked rows while preserving tracked rename pairs',()=>{
  const raw=['## main','?? new.txt','R  old.txt','new-name.txt',' M tracked.txt',''].join(nul);
  expect(trackedStatusPorcelain(raw)).toBe(['## main','R  old.txt','new-name.txt',' M tracked.txt'].join(nul));
 });
 it('does not treat untracked-only churn as tracked review drift',()=>{
  const before=['## main',' M tracked.txt',''].join(nul),after=['## main',' M tracked.txt','?? agent-output.txt',''].join(nul);
  expect(reviewSnapshotDrift({trackedStatus:trackedStatusPorcelain(before),diff:'d',stagedDiff:'s',index:'i'},{trackedStatus:trackedStatusPorcelain(after),diff:'d',stagedDiff:'s',index:'i'})).toBe(false);
 });
 it.each(['trackedStatus','diff','stagedDiff','index'] as const)('detects %s drift',key=>{
  const before={trackedStatus:'t',diff:'d',stagedDiff:'s',index:'i'},after={...before,[key]:before[key]+'!'};
  expect(reviewSnapshotDrift(before,after)).toBe(true);
 });
});
