import {describe,expect,it} from 'vitest';
import {createSplitWorkspaceLayout,applySplitWorkspaceCommand} from '../packages/core/split-workspace-layout.ts';
import {threadPlacementCommand,threadReconciliationCommand} from '../apps/web/src/split-thread-placement.ts';
import {chooseCascadeIndex,capturePlacementExpectation,raiseFloatingPlacement,raiseStoredFloatingPlacement,readConversationPlacement,readUnresolvedPlacementIntent,type ConversationPlacementRecord,type PendingPlacementIntent} from '../apps/web/src/conversation-placement.ts';
import type {Thread} from '../packages/contracts/index.ts';
const thread={id:'thread-a',projectId:'project-a',title:'First',projectName:'One'} as Thread;
describe('existing conversation placement',()=>{
 it('uses the canonical thread owner rather than dragged authority or sidebar labels',()=>{
  const layout=createSplitWorkspaceLayout();const command=threadPlacementCommand(layout,[thread],thread.id,'pane-main','right',false,{paneId:'right',splitId:'split'});
  expect(command.type).toBe('pane.split');expect(command.payload.view).toEqual({id:'thread:thread-a',kind:'thread',binding:{authority:{kind:'local'},threadId:'thread-a',projectId:'project-a'}});
  expect(()=>threadPlacementCommand(layout,[],thread.id,'pane-main','center')).toThrow('unavailable');
 });
 it('moves the same persistent view when a thread is already open',()=>{
  const layout=createSplitWorkspaceLayout();const command=threadPlacementCommand(layout,[thread],thread.id,'pane-main','center');const next=applySplitWorkspaceCommand(layout,command.type,command.payload);
  const move=threadPlacementCommand(next,[thread],thread.id,'pane-main','bottom',true,{paneId:'below',splitId:'split'});const result=applySplitWorkspaceCommand(next,move.type,move.payload);
  expect(Object.keys(result.views)).toEqual(['thread:thread-a']);expect(result.panes.below?.activeViewId).toBe('thread:thread-a');expect(result.panes['pane-main']?.viewIds).toEqual([]);
 });
 it('captures the old exact owner for host reconciliation after a canonical project change',()=>{
  const initial=createSplitWorkspaceLayout(),command=threadPlacementCommand(initial,[thread],thread.id,'pane-main','center'),layout=applySplitWorkspaceCommand(initial,command.type,command.payload),changed={...thread,projectId:'project-b'};
  const reconciliation=threadReconciliationCommand(layout,[changed],thread.id);expect(reconciliation).toEqual({type:'thread.reconcile',payload:{workspaceId:layout.id,baseRevision:layout.revision,viewId:'thread:thread-a',expectedBinding:layout.views['thread:thread-a']!.binding,projectId:'project-b'}});
  expect(()=>threadPlacementCommand(layout,[changed],thread.id,'pane-main','center')).toThrow(/reconcil|project changed/i);
  expect(threadReconciliationCommand(layout,[thread],thread.id)).toBeNull();
 });
});

describe('floating cascade and stacking placement',()=>{
 const entry=(slot:number):any=>({view:{id:'view',kind:'thread',binding:{authority:{kind:'local'},threadId:'thread-a'}},rect:{x:48+slot*24,y:48+slot*24,width:480,height:680}});
 const floating=(slots:number[])=>Object.fromEntries(slots.map((slot,index)=>['view-'+index,{...entry(slot),view:{...entry(slot).view,id:'view-'+index}}]));
 it('chooses deterministic cascade slots cyclically while skipping exact occupied coordinates',()=>{
  expect(chooseCascadeIndex({})).toBe(0);
  expect(chooseCascadeIndex(floating([0]))).toBe(1);
  expect(chooseCascadeIndex(floating([1]))).toBe(2);
  expect(chooseCascadeIndex(floating([3,4,5]))).toBe(6);
  expect(chooseCascadeIndex(floating([0,1,2,3,4,5,6,7]))).toBe(0);
 });
 it('raises only an existing non-front floating key while preserving entries and record fields',()=>{
  const entries=floating([0,1,2]),record={version:1,workspaceId:'workspace',mainPaneId:'pane-main',mainSelection:{kind:'empty'},floating:entries,mainBasis:{paneId:'pane-main',activeViewId:null,viewIds:[],revision:3},pending:{id:'pending',kind:'detach',baseRevision:3,targetViewId:'view-1',desiredMainSelection:{kind:'empty'},desiredMainPaneId:'pane-main',floatingAdd:{},floatingRemove:[],expectation:{mainPaneId:'pane-main',mainActiveViewId:null,locations:{},active:[]}}} as ConversationPlacementRecord;
  expect(raiseFloatingPlacement(record,'missing')).toBe(record);
  expect(raiseFloatingPlacement(record,'view-2')).toBe(record);
  const raised=raiseFloatingPlacement(record,'view-1');
  expect(raised).not.toBe(record);
  expect(Object.keys(raised.floating)).toEqual(['view-0','view-2','view-1']);
  expect(raised.floating['view-0']).toBe(entries['view-0']);
  expect(raised.floating['view-1']).toBe(entries['view-1']);
  expect(raised.floating['view-2']).toBe(entries['view-2']);
  expect(raised.mainBasis).toBe(record.mainBasis);
  expect(raised.pending).toBe(record.pending);
 });
 it('reorders raw stored floating keys without viewport projection or unrelated field loss',()=>{
  const entries=floating([0,1,2]);
  entries['view-0']={...entries['view-0'],rect:{x:1000,y:48,width:480,height:680}};
  const stored={version:1,workspaceId:'workspace',mainPaneId:'pane-main',mainSelection:{kind:'empty'},floating:entries,mainBasis:{paneId:'pane-main',activeViewId:null,viewIds:[],revision:3},pending:{id:'pending',kind:'detach',baseRevision:3,targetViewId:'view-0',desiredMainSelection:{kind:'empty'},desiredMainPaneId:'pane-main',floatingAdd:{},floatingRemove:[],expectation:{mainPaneId:'pane-main',mainActiveViewId:null,locations:{},active:[]}},recovery:'layout-changed',futureField:{kept:true}} as ConversationPlacementRecord&{futureField:{kept:boolean}};
  const raw=JSON.stringify(stored),raised=raiseStoredFloatingPlacement(raw,'workspace','view-0');
  expect(raised).not.toBeNull();
  expect(Object.keys(raised!.floating)).toEqual(['view-1','view-2','view-0']);
  expect(raised!.floating['view-0']!.rect).toEqual({x:1000,y:48,width:480,height:680});
  expect(raised!.mainBasis).toEqual(stored.mainBasis);
  expect(raised!.pending).toEqual(stored.pending);
  expect(raised!.recovery).toBe('layout-changed');
  expect((raised as typeof raised&{futureField:{kept:boolean}})!.futureField).toEqual({kept:true});
  expect(raiseStoredFloatingPlacement(raw,'workspace','view-2')).toBeNull();
  expect(raiseStoredFloatingPlacement(raw,'workspace','missing')).toBeNull();
 });
 it('keeps only an unresolved pending intent available to raise writes',()=>{
  const second={...thread,id:'thread-b',title:'Second'} as Thread;
  const viewA={id:'thread:thread-a',kind:'thread',binding:{authority:{kind:'local'},threadId:'thread-a',projectId:'project-a'}} as const;
  const viewB={id:'thread:thread-b',kind:'thread',binding:{authority:{kind:'local'},threadId:'thread-b',projectId:'project-a'}} as const;
  let layout=createSplitWorkspaceLayout();
  layout=applySplitWorkspaceCommand(layout,'view.open',{paneId:'pane-main',view:viewA});
  layout=applySplitWorkspaceCommand(layout,'view.open',{paneId:'pane-main',view:viewB});
  layout=applySplitWorkspaceCommand(layout,'view.park',{viewId:viewA.id});
  layout=applySplitWorkspaceCommand(layout,'view.park',{viewId:viewB.id});
  const pending={id:'pending',kind:'detach',baseRevision:layout.revision,targetViewId:viewB.id,desiredMainSelection:{kind:'empty'},desiredMainPaneId:'pane-main',floatingAdd:{},floatingRemove:[viewB.id],expectation:{mainPaneId:'pane-main',mainActiveViewId:null,locations:{},active:[]}} as PendingPlacementIntent;
  const entries={
   [viewA.id]:{view:layout.views[viewA.id]!,rect:{x:48,y:48,width:480,height:680}},
   [viewB.id]:{view:layout.views[viewB.id]!,rect:{x:72,y:72,width:480,height:680}},
  };
  const stored={version:1,workspaceId:layout.id,mainPaneId:'pane-main',mainSelection:{kind:'empty'},floating:entries,mainBasis:{paneId:'pane-main',activeViewId:null,viewIds:[],revision:layout.revision},pending} as ConversationPlacementRecord;
  const raw=JSON.stringify(stored),read=readConversationPlacement(raw,layout,[thread,second],{width:1600,height:900}),unresolved=readUnresolvedPlacementIntent(raw,layout);
  expect(read.pending).toBeUndefined();
  expect(unresolved).toEqual(pending);
  expect(raiseFloatingPlacement({...read,pending:unresolved},viewA.id).pending).toEqual(pending);
  const consumedRaw=JSON.stringify({...stored,pending:{...pending,baseRevision:layout.revision-1}}),consumed=readConversationPlacement(consumedRaw,layout,[thread,second],{width:1600,height:900});
  expect(consumed.pending).toBeUndefined();
  expect(readUnresolvedPlacementIntent(consumedRaw,layout)).toBeUndefined();
 });
 it('reconciles a pending detach without restoring pre-raise floating order',()=>{
  const second={...thread,id:'thread-b',title:'Second'} as Thread,third={...thread,id:'thread-c',title:'Third'} as Thread;
  const viewA={id:'thread:thread-a',kind:'thread',binding:{authority:{kind:'local'},threadId:'thread-a',projectId:'project-a'}} as const;
  const viewB={id:'thread:thread-b',kind:'thread',binding:{authority:{kind:'local'},threadId:'thread-b',projectId:'project-a'}} as const;
  const viewC={id:'thread:thread-c',kind:'thread',binding:{authority:{kind:'local'},threadId:'thread-c',projectId:'project-a'}} as const;
  let layout=createSplitWorkspaceLayout();
  layout=applySplitWorkspaceCommand(layout,'view.open',{paneId:'pane-main',view:viewA});
  layout=applySplitWorkspaceCommand(layout,'view.open',{paneId:'pane-main',view:viewB});
  layout=applySplitWorkspaceCommand(layout,'view.open',{paneId:'pane-main',view:viewC});
  layout=applySplitWorkspaceCommand(layout,'view.park',{viewId:viewA.id});
  layout=applySplitWorkspaceCommand(layout,'view.park',{viewId:viewB.id});
  const beforeDetach=layout,pane=beforeDetach.panes['pane-main']!,expectation=capturePlacementExpectation(beforeDetach,{type:'view.park',payload:{viewId:viewC.id}},'pane-main');
  const pending={id:'pending',kind:'detach',baseRevision:beforeDetach.revision,targetViewId:viewC.id,desiredMainSelection:{kind:'empty'},desiredMainPaneId:'pane-main',floatingAdd:{[viewC.id]:{view:viewC,rect:{x:96,y:96,width:480,height:680}}},floatingRemove:[],expectation} as PendingPlacementIntent;
  const raisedWhilePending={
   [viewB.id]:{view:beforeDetach.views[viewB.id]!,rect:{x:72,y:72,width:480,height:680}},
   [viewA.id]:{view:beforeDetach.views[viewA.id]!,rect:{x:48,y:48,width:480,height:680}},
  };
  const stored={version:1,workspaceId:beforeDetach.id,mainPaneId:'pane-main',mainSelection:{kind:'empty'},floating:raisedWhilePending,mainBasis:{paneId:'pane-main',activeViewId:pane.activeViewId??null,viewIds:[...pane.viewIds],revision:beforeDetach.revision},pending} as ConversationPlacementRecord;
  const acknowledged=applySplitWorkspaceCommand(beforeDetach,'view.park',{viewId:viewC.id});
  const read=readConversationPlacement(JSON.stringify(stored),acknowledged,[thread,second,third],{width:1600,height:900});
  expect(Object.keys(read.floating)).toEqual([viewB.id,viewA.id,viewC.id]);
 });
});
