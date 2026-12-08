import {describe,expect,it} from 'vitest';
import {porcelainStatus,viewedSaveStillCurrent} from '../apps/web/src/WorkspaceSurfaceBody';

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


describe('viewedSaveStillCurrent',()=>{
 const fingerprint=`v1:${'a'.repeat(64)}`,captured={owner:'owner-a',view:'unstaged' as const,fingerprint};
 it('accepts only the same owner, view, and exact fingerprint',()=>{
  expect(viewedSaveStillCurrent(captured,{owner:'owner-a',view:'unstaged',identity:{fingerprint}})).toBe(true);
  expect(viewedSaveStillCurrent(captured,{owner:'owner-b',view:'unstaged',identity:{fingerprint}})).toBe(false);
  expect(viewedSaveStillCurrent(captured,{owner:'owner-a',view:'staged',identity:{fingerprint}})).toBe(false);
  expect(viewedSaveStillCurrent(captured,{owner:'owner-a',view:'unstaged',identity:{fingerprint:`v1:${'b'.repeat(64)}`}})).toBe(false);
 });
 it('rejects disappeared and unavailable identities',()=>{
  expect(viewedSaveStillCurrent(captured,{owner:'owner-a',view:'unstaged',identity:undefined})).toBe(false);
  expect(viewedSaveStillCurrent(captured,{owner:'owner-a',view:'unstaged',identity:{unavailable:'Changed while reading.'}})).toBe(false);
 });
});
