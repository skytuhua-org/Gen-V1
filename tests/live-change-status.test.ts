import {describe,expect,it} from 'vitest';
import {extractFileDiff,porcelainStatus} from '../apps/web/src/diff-panel-utils';

describe('porcelainStatus',()=>{
 const cases:[string,string,string][]=[
  ['?','?','Untracked'],
  ['U','U','Unmerged'],
  ['U','M','Unmerged'],
  ['U','R','Unmerged'],
  ['A','A','Unmerged'],
  ['D','D','Unmerged'],
  ['R',' ','Renamed'],
  ['R','M','Renamed'],
  ['C',' ','Copied'],
  ['C','D','Copied'],
  ['D',' ','Deleted'],
  [' ','D','Deleted'],
  ['A',' ','Added'],
  [' ','A','Added'],
  ['T',' ','Type changed'],
  ['M',' ','Modified'],
  [' ','M','Modified'],
  ['M','M','Modified'],
  ['D','A','Deleted'],
  ['A','M','Added'],
  ['','','Modified'],
  [' ',' ','Modified'],
  ['X','Y','Modified'],
 ];
 for(const [index,worktree,expected] of cases)it(`maps "${index}${worktree}" to ${expected}`,()=>{
  expect(porcelainStatus(index,worktree)).toBe(expected);
 });
 it('keeps each differing pair to a single word',()=>{
  expect(porcelainStatus('R','M')).not.toContain('Modified');
  expect(porcelainStatus('U','A')).toBe('Unmerged');
 });
});

describe('extractFileDiff',()=>{
 const multi=[
  'diff --git a/src/a.ts b/src/a.ts',
  'index 111..222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1 +1 @@',
  '-const a = 1;',
  '+const a = 2;',
  'diff --git a/src/b.ts b/src/b.ts',
  'index 333..444 100644',
  '--- a/src/b.ts',
  '+++ b/src/b.ts',
  '@@ -1 +1 @@',
  '-const b = 1;',
  '+const b = 2;',
 ].join('\n');
 it('keeps the part of a conflicted file apart from its neighbours',()=>{
  const conflict='diff --cc src/c.ts\nindex 1,2..0\n--- a/src/c.ts\n+++ b/src/c.ts\n@@@ -1,1 -1,1 +1,3 @@@\n++<<<<<<< HEAD\n';
  expect(extractFileDiff(multi+'\n'+conflict,'src/c.ts')).toBe(conflict);
  expect(extractFileDiff(multi+'\n'+conflict,'src/b.ts')).not.toContain('<<<');
 });
 it('returns only the selected file hunk from a multi-file unified diff',()=>{
  const a=extractFileDiff(multi,'src/a.ts');
  expect(a).toContain('diff --git a/src/a.ts b/src/a.ts');
  expect(a).toContain('+const a = 2;');
  expect(a).not.toContain('src/b.ts');
  const b=extractFileDiff(multi,'src/b.ts');
  expect(b).toContain('diff --git a/src/b.ts b/src/b.ts');
  expect(b).not.toContain('src/a.ts');
 });
 it('matches renamed files by oldPath or new path',()=>{
  const renamed='diff --git a/old.ts b/new.ts\n--- a/old.ts\n+++ b/new.ts\n@@ -1 +1 @@\n-x\n+y\n';
  expect(extractFileDiff(renamed,'new.ts','old.ts')).toContain('+y');
  expect(extractFileDiff(multi,'missing.ts')).toBe('');
 });
});
