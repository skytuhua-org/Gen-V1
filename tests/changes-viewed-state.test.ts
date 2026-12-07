import {expect,it,vi} from 'vitest';

vi.mock('../apps/web/src/journal.ts',()=>({
 journalReadRecord:vi.fn(),
 journalCompareAndSwap:vi.fn(),
}));

const {journalReadRecord,journalCompareAndSwap}=await import('../apps/web/src/journal.ts');
const {VIEWED_CAPACITY,emptyViewedRecord,markViewed,mutateViewed,parseViewedRecord,reconcileViewed,mergeReconciledViewed,sameViewedEntries,unmarkViewed,viewedKey}=await import('../apps/web/src/changes-viewed-state.ts');

const fp=(tag:string)=>`v1:${tag.padEnd(64,'0')}`.slice(0,67) as string;
const members=(entries:[string,{fingerprint:string}|{unavailable:string}|undefined][])=>new Map(entries);

it('keys are scoped to owner and view with the local discriminator',()=>{
 expect(viewedKey('owner-a','staged')).toBe('changes-viewed:v1:["local","owner-a","staged"]');
 expect(viewedKey('owner-a','staged')).not.toBe(viewedKey('owner-a','unstaged'));
 expect(viewedKey('owner-a','staged')).not.toBe(viewedKey('owner-b','staged'));
});

it('parses an empty or missing record and rejects corrupt values',()=>{
 expect(parseViewedRecord(undefined)).toEqual(emptyViewedRecord());
 expect(parseViewedRecord({version:1,entries:[{path:'a.txt',fingerprint:fp('a'),changedSinceViewed:false}]})).toBeTruthy();
 expect(()=>parseViewedRecord({version:2,entries:[]})).toThrow();
 expect(()=>parseViewedRecord({version:1,entries:[{path:'../evil',fingerprint:fp('a'),changedSinceViewed:false}]})).toThrow();
});

it('reconciles match, mismatch tombstone, absence and unavailable identities',()=>{
 const record={version:1 as const,entries:[
  {path:'same.txt',fingerprint:fp('1'),changedSinceViewed:false},
  {path:'edited.txt',fingerprint:fp('2'),changedSinceViewed:false},
  {path:'reverted.txt',fingerprint:fp('3'),changedSinceViewed:true},
  {path:'gone.txt',fingerprint:fp('4'),changedSinceViewed:false},
 ]};
 const {record:next,states}=reconcileViewed(record,members([
  ['same.txt',{fingerprint:fp('1')}],
  ['edited.txt',{fingerprint:fp('9')}],
  ['reverted.txt',{fingerprint:fp('3')}],
  ['blocked.txt',{unavailable:'Conflicted'}],
  ['fresh.txt',{fingerprint:fp('5')}],
  ['gone.txt',undefined],
 ]));
 expect(states.get('same.txt')).toBe('viewed');
 expect(states.get('edited.txt')).toBe('changed');
 expect(states.get('reverted.txt')).toBe('changed');
 expect(states.get('blocked.txt')).toBe('unavailable');
 expect(states.get('fresh.txt')).toBe('unviewed');
 expect(states.get('gone.txt')).toBe('unavailable');
 expect(next.entries).toEqual([
  {path:'same.txt',fingerprint:fp('1'),changedSinceViewed:false},
  {path:'edited.txt',fingerprint:fp('9'),changedSinceViewed:true},
  {path:'reverted.txt',fingerprint:fp('3'),changedSinceViewed:true},
 ]);
});

it('a reverted fingerprint keeps the tombstone instead of reviving the old mark',()=>{
 const record={version:1 as const,entries:[{path:'a.txt',fingerprint:fp('new'),changedSinceViewed:true}]};
 const {states}=reconcileViewed(record,members([['a.txt',{fingerprint:fp('old')}]]));
 expect(states.get('a.txt')).toBe('changed');
});

it('preserves causally newer entries in stale snapshots and invalidates them in newer snapshots',()=>{
 const newer={path:'a.txt',fingerprint:fp('1'),changedSinceViewed:false,snapshotRequestedAt:200};
 const stale=reconcileViewed({version:1,entries:[newer]},members([['a.txt',{fingerprint:fp('9')}]]),100,0);
 expect(stale.states.get('a.txt')).toBe('changed');
 expect(stale.record.entries).toEqual([newer]);
 expect(reconcileViewed({version:1,entries:[newer]},members([['a.txt',{fingerprint:fp('9')}]]),200,0).record.entries).toEqual([newer]);
 const fresh=reconcileViewed({version:1,entries:[newer]},members([['a.txt',{fingerprint:fp('9')}]]),300,0);
 expect(fresh.record.entries).toEqual([{path:'a.txt',fingerprint:fp('9'),changedSinceViewed:true,snapshotRequestedAt:300}]);
});

it('preserves causally newer entries absent or unavailable in a stale snapshot',()=>{
 const newer={path:'gone.txt',fingerprint:fp('1'),changedSinceViewed:false,snapshotRequestedAt:200};
 expect(reconcileViewed({version:1,entries:[newer]},members([]),100,0).record.entries).toEqual([newer]);
 expect(reconcileViewed({version:1,entries:[newer]},members([]),300,0).record.entries).toEqual([]);
 expect(reconcileViewed({version:1,entries:[newer]},members([['gone.txt',{unavailable:'Conflicted'}]]),100,0).record.entries).toEqual([newer]);
});

it('uses the journal write time only as a legacy causal fallback',()=>{
 const legacy={path:'a.txt',fingerprint:fp('1'),changedSinceViewed:false};
 expect(reconcileViewed({version:1,entries:[legacy]},members([['a.txt',{fingerprint:fp('9')}]]),100,200).record.entries).toEqual([legacy]);
 expect(reconcileViewed({version:1,entries:[legacy]},members([['a.txt',{fingerprint:fp('9')}]]),300,200).record.entries[0]).toMatchObject({fingerprint:fp('9'),changedSinceViewed:true,snapshotRequestedAt:300});
});

it('merging an older reconciliation preserves newer marks and explicit unmarks',()=>{
 const base={version:1 as const,entries:[{path:'base.txt',fingerprint:fp('1'),changedSinceViewed:false},{path:'unmarked.txt',fingerprint:fp('2'),changedSinceViewed:false}]};
 const stale={version:1 as const,entries:[{path:'base.txt',fingerprint:fp('1'),changedSinceViewed:false},{path:'unmarked.txt',fingerprint:fp('2'),changedSinceViewed:false}]};
 const latest={version:1 as const,entries:[
  {path:'base.txt',fingerprint:fp('9'),changedSinceViewed:false},
  {path:'fresh.txt',fingerprint:fp('3'),changedSinceViewed:false},
 ]};
 expect(mergeReconciledViewed(base,stale,latest).entries).toEqual([
  {path:'base.txt',fingerprint:fp('9'),changedSinceViewed:false},
  {path:'fresh.txt',fingerprint:fp('3'),changedSinceViewed:false},
 ]);
});

it('merging a concurrent stale invalidation preserves the causally newer entry',()=>{
 const newer={path:'a.txt',fingerprint:fp('1'),changedSinceViewed:false,snapshotRequestedAt:200};
 const stale={path:'a.txt',fingerprint:fp('9'),changedSinceViewed:true,snapshotRequestedAt:100};
 const base={version:1 as const,entries:[newer]},reconciled={version:1 as const,entries:[newer]},latest={version:1 as const,entries:[stale]};
 expect(mergeReconciledViewed(base,reconciled,latest).entries).toEqual([newer]);
});

it('compares checklist entries independently of panel row order',()=>{
 const first={path:'a.txt',fingerprint:fp('1'),changedSinceViewed:false,snapshotRequestedAt:100};
 const second={path:'b.txt',fingerprint:fp('2'),changedSinceViewed:true,snapshotRequestedAt:200};
 expect(sameViewedEntries([first,second],[second,first])).toBe(true);
 expect(sameViewedEntries([first,second],[second,{...first,changedSinceViewed:true}])).toBe(false);
 expect(sameViewedEntries([first,second],[second])).toBe(false);
});

it('a saved viewed mark for the same fingerprint beats an automatic reopening',()=>{
 const reopening={path:'a.txt',fingerprint:fp('1'),changedSinceViewed:true,snapshotRequestedAt:200};
 const viewed={path:'a.txt',fingerprint:fp('1'),changedSinceViewed:false,snapshotRequestedAt:150};
 const base={version:1 as const,entries:[]},reconciled={version:1 as const,entries:[reopening]},latest={version:1 as const,entries:[viewed]};
 expect(mergeReconciledViewed(base,reconciled,latest).entries).toEqual([viewed]);
 expect(mergeReconciledViewed(base,{version:1,entries:[viewed]},{version:1,entries:[reopening]}).entries).toEqual([viewed]);
});

it('merging still applies snapshot invalidation only to rows unchanged since the base read',()=>{
 const base={version:1 as const,entries:[{path:'edited.txt',fingerprint:fp('1'),changedSinceViewed:false},{path:'gone.txt',fingerprint:fp('2'),changedSinceViewed:false}]};
 const reconciled={version:1 as const,entries:[{path:'edited.txt',fingerprint:fp('9'),changedSinceViewed:true}]};
 expect(mergeReconciledViewed(base,reconciled,base).entries).toEqual([{path:'edited.txt',fingerprint:fp('9'),changedSinceViewed:true}]);
});

it('mark replaces the entry, unmark removes it, capacity is enforced',()=>{
 const record={version:1 as const,entries:[{path:'a.txt',fingerprint:fp('1'),changedSinceViewed:true}]};
 expect(markViewed(record,'a.txt',fp('2')).entries).toEqual([{path:'a.txt',fingerprint:fp('2'),changedSinceViewed:false}]);
 expect(unmarkViewed(record,'a.txt').entries).toEqual([]);
 const full={version:1 as const,entries:Array.from({length:VIEWED_CAPACITY},(_,index)=>({path:'f'+index,fingerprint:fp('x'),changedSinceViewed:false}))};
 expect(()=>markViewed(full,'overflow',fp('y'))).toThrow(/full/i);
});

it('a mark from an older snapshot cannot overwrite a causally newer entry',()=>{
 const newer={path:'a.txt',fingerprint:fp('2'),changedSinceViewed:true,snapshotRequestedAt:200};
 const record={version:1 as const,entries:[newer]};
 expect(()=>markViewed(record,'a.txt',fp('1'),100)).toThrow(/newer changed state/i);
 const alreadyViewed={path:'a.txt',fingerprint:fp('2'),changedSinceViewed:false,snapshotRequestedAt:200};
 expect(markViewed({version:1,entries:[alreadyViewed]},'a.txt',fp('1'),100).entries).toEqual([alreadyViewed]);
 expect(markViewed(record,'a.txt',fp('1'),200).entries).toEqual([{path:'a.txt',fingerprint:fp('1'),changedSinceViewed:false,snapshotRequestedAt:200}]);
 expect(markViewed(record,'a.txt',fp('1'),300).entries).toEqual([{path:'a.txt',fingerprint:fp('1'),changedSinceViewed:false,snapshotRequestedAt:300}]);
});

it('mutateViewed retries CAS conflicts and stops after three attempts',async()=>{
 vi.mocked(journalReadRecord).mockResolvedValue({value:{version:1,entries:[]},updatedAt:1,generation:'g'} as never);
 vi.mocked(journalCompareAndSwap).mockResolvedValue(false as never);
 await expect(mutateViewed('key',record=>markViewed(record,'a.txt',fp('1')))).resolves.toBe(false);
 expect(vi.mocked(journalCompareAndSwap)).toHaveBeenCalledTimes(3);
});

it('mutateViewed retries a same-path conflict against the latest committed value',async()=>{
 vi.mocked(journalReadRecord)
  .mockResolvedValueOnce({value:{version:1,entries:[]},updatedAt:1,generation:'g0'} as never)
  .mockResolvedValueOnce({value:{version:1,entries:[{path:'a.txt',fingerprint:fp('1'),changedSinceViewed:false}]},updatedAt:2,generation:'g1'} as never);
 vi.mocked(journalCompareAndSwap).mockResolvedValueOnce(false as never).mockResolvedValueOnce(true as never);
 await expect(mutateViewed('key',record=>markViewed(record,'a.txt',fp('2')))).resolves.toBe(true);
 expect(vi.mocked(journalCompareAndSwap).mock.calls.at(-1)?.[2]).toEqual({version:1,entries:[{path:'a.txt',fingerprint:fp('2'),changedSinceViewed:false}]});
});

it('mutateViewed commits the merged record once CAS succeeds',async()=>{
 vi.mocked(journalReadRecord).mockResolvedValue({value:{version:1,entries:[{path:'b.txt',fingerprint:fp('b'),changedSinceViewed:false}]},updatedAt:1,generation:'g'} as never);
 vi.mocked(journalCompareAndSwap).mockResolvedValue(true as never);
 vi.mocked(journalCompareAndSwap).mockResolvedValueOnce(false as never);
 await expect(mutateViewed('key',record=>markViewed(record,'a.txt',fp('a')))).resolves.toBe(true);
 expect(vi.mocked(journalCompareAndSwap).mock.calls.at(-1)?.[2]).toEqual({version:1,entries:[{path:'b.txt',fingerprint:fp('b'),changedSinceViewed:false},{path:'a.txt',fingerprint:fp('a'),changedSinceViewed:false}]});
});
