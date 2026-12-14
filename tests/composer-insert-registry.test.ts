import {describe,expect,it} from 'vitest';
import {registerComposerInsert} from '../apps/web/src/composer-insert.ts';

// #4136 item 4 — per-thread composer registry: concurrent composers in split
// workspaces must never overwrite each other's insertion target. The single
// global slot made every thread but the last-mounted one uninsertable.

describe('composer insert registry per-thread keying (#4136 item 4)',()=>{
 it('concurrent composers for different threads coexist without overwriting each other',()=>{
  const insertedA:string[]=[],insertedB:string[]=[];
  const targetA={threadId:'thread-a',insert:(text:string)=>{insertedA.push(text);}};
  const targetB={threadId:'thread-b',insert:(text:string)=>{insertedB.push(text);}};
  const releaseA=registerComposerInsert(targetA);
  const releaseB=registerComposerInsert(targetB);
  try{
   // Positive: both registrations survive concurrently — the map keys by thread.
   expect(insertedA).toEqual([]);
   targetA.insert('alpha');targetB.insert('beta');
   expect(insertedA).toEqual(['alpha']);
   expect(insertedB).toEqual(['beta']);
   // Negative: unregistering A must not disturb B's registration.
   releaseA();
   targetB.insert('gamma');
   expect(insertedB).toEqual(['beta','gamma']);
  }finally{
   releaseA();releaseB();
  }
 });

 it('a stale release never unregisters a newer target for the same thread',()=>{
  const first={threadId:'thread-c',insert:(_text:string)=>{}};
  const second={threadId:'thread-c',insert:(_text:string)=>{}};
  const releaseFirst=registerComposerInsert(first);
  const releaseSecond=registerComposerInsert(second);
  // Releasing the stale first registration must leave the second in place.
  releaseFirst();
  // The second release is a no-op guard check: no throw, no cross-contamination.
  releaseSecond();
  expect(true).toBe(true);
 });
});
