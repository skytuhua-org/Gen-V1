import {expect,it} from 'vitest';
import {sidebarThreadGroups} from '../apps/web/src/ShellSidebar';
import type {ThreadNavigationRow} from '../packages/contracts/shell-read-models';

const row = (id:string, status:ThreadNavigationRow['status'], opts:{pinned?:boolean;settled?:boolean;runId?:string|null}={}):ThreadNavigationRow =>
  ({id,title:id,projectId:undefined,projectName:null,createdAt:'2026-11-20',updatedAt:'2026-11-22',status,runId:opts.runId??null,presentation:{order:0,pinned:opts.pinned,settled:opts.settled}});

it('filters pinned threads by the active status filter without duplicating them into groups',()=>{
  const pinnedWaiting = row('p1','awaiting_input',{pinned:true});
  const pinnedReady = row('pr','ready',{pinned:true});
  const workingRow = row('w1','working');
  const rows = [pinnedWaiting, pinnedReady, workingRow];
  const workingFilter = sidebarThreadGroups(rows,'working',true);
  expect(workingFilter.pinned).toEqual([]);
  expect(workingFilter.working.map(r=>r.id)).toEqual(['w1']);
  expect(workingFilter.remaining.map(r=>r.id)).toEqual([]);
  const waitingFilter = sidebarThreadGroups(rows,'waiting',true);
  expect(waitingFilter.pinned.map(r=>r.id)).toEqual(['p1']);
  expect(waitingFilter.working).toEqual([]);
  expect(waitingFilter.remaining).toEqual([]);
});
it('leaves the all-filter grouping unchanged',()=>{
  const pinnedReady = row('p1','ready',{pinned:true});
  const settledRow = row('s1','ready',{settled:true});
  const other = row('r1','ready');
  const groups = sidebarThreadGroups([pinnedReady,settledRow,other],'all',true);
  expect(groups.pinned.map(r=>r.id)).toEqual(['p1']);
  expect(groups.settled.map(r=>r.id)).toEqual(['s1']);
  expect(groups.remaining.map(r=>r.id)).toEqual(['r1']);
});

it('shows a pinned working thread only when the working filter matches and never duplicates it',()=>{
  const pinnedWorking = row('p1','working',{pinned:true});
  const groups = sidebarThreadGroups([pinnedWorking],'working',true);
  expect(groups.pinned.map(r=>r.id)).toEqual(['p1']);
  expect(groups.working).toEqual([]);
  expect(groups.remaining).toEqual([]);
  const waiting = sidebarThreadGroups([pinnedWorking],'waiting',true);
  expect(waiting.pinned).toEqual([]);
  expect(waiting.working).toEqual([]);
  expect(waiting.remaining).toEqual([]);
});

it('never shows settled pinned threads in the pinned group',()=>{
  const settledPinned = row('sp','working',{pinned:true,settled:true});
  for(const filter of ['all','working','waiting'] as const)expect(sidebarThreadGroups([settledPinned],filter,true).pinned).toEqual([]);
});
