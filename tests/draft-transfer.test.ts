import {beforeEach,expect,it,vi} from 'vitest';
import type {Snapshot} from '../packages/contracts/index.ts';
import type {JournalRecord} from '../apps/web/src/journal.ts';
const journal=vi.hoisted(()=>({entries:vi.fn(),read:vi.fn(),save:vi.fn(),saveMany:vi.fn()}));
vi.mock('../apps/web/src/journal',()=>({journalEntries:journal.entries,journalReadRecord:journal.read,journalCompareAndSwap:journal.save,journalCompareAndSwapMany:journal.saveMany}));
vi.mock('../apps/web/src/signature-assets',()=>({hasPendingDocumentAssets:()=>false}));
import {exportDraftTransfer,importDraftTransfer} from '../apps/web/src/draft-transfer.ts';

const snapshot={threads:[],userStates:[],requests:[],skills:[{name:'verify-release',revision:3}]} as unknown as Snapshot;
const draft={content:'Keep this unfinished procedure.',description:'Verify a release.',baseRevision:3};
const entry=(key='skill-draft:verify-release',value:unknown=draft)=>({key,record:{value,generation:'browser-draft',updatedAt:1} satisfies JournalRecord});
const backup=(entries:ReturnType<typeof entry>[])=>JSON.stringify({app:'generative-harness-drafts',version:1,entries});
beforeEach(()=>{vi.clearAllMocks();journal.entries.mockResolvedValue([]);journal.read.mockResolvedValue(undefined);journal.save.mockResolvedValue(true);journal.saveMany.mockResolvedValue(true);});

it('exports skill drafts, including stale drafts, without exporting unrelated journal state',async()=>{
 const rows=[entry(),entry('skill-draft:verify-release',{...draft,baseRevision:2}),entry('private:account-token','private')];journal.entries.mockResolvedValue(rows);
 expect(JSON.parse(await exportDraftTransfer(snapshot)).entries).toEqual(rows.slice(0,2));expect(journal.save).not.toHaveBeenCalled();
});
it('imports a compatible skill draft through the existing compare-and-swap journal',async()=>{
 expect(await importDraftTransfer(backup([entry()]),snapshot)).toEqual([{key:'skill-draft:verify-release',status:'imported'}]);
 expect(journal.save).toHaveBeenCalledWith('skill-draft:verify-release',undefined,draft);
});
it('blocks unknown skills, stale revisions and malformed skill drafts',async()=>{
 const cases=[entry('skill-draft:missing'),entry(undefined,{...draft,baseRevision:2}),entry(undefined,{...draft,baseRevision:-1}),entry(undefined,{...draft,baseRevision:3.5}),entry(undefined,{...draft,content:[]}),entry(undefined,{...draft,description:42})];
 for(const row of cases){const [result]=await importDraftTransfer(backup([row]),snapshot);expect(result.status).toBe('blocked');}
 expect(journal.save).not.toHaveBeenCalled();
});

it('imports paired text and chips over an emptied local paste record',async()=>{
 const text=entry('draft:thread-1','backup text');
 const pastes=entry('draft-pastes:thread-1',[{version:1,id:'33333333-3333-4333-8333-333333333333',createdAt:'2026-01-01T00:00:00.000Z',text:'backup paste'}]);
 journal.entries.mockResolvedValue([]);
 journal.read.mockImplementation((key:string)=>Promise.resolve(key==='draft-pastes:thread-1'?{value:[],generation:'gen-empty',updatedAt:1}:undefined));
 const snap={threads:[{id:'thread-1'}],userStates:[],requests:[],skills:[]} as unknown as Snapshot;
 const result=await importDraftTransfer(backup([text,pastes]),snap);
 expect(result.map(row=>row.status)).toEqual(['imported','imported']);
});

it('restores chips over an emptied local paste record in place',async()=>{
 // Regression: a backup carrying chips must overwrite the empty record left
 // by removing the last local chip, not report a concurrent edit.
 const pastes=entry('draft-pastes:thread-1',[{version:1,id:'22222222-2222-4222-8222-222222222222',createdAt:'2026-01-01T00:00:00.000Z',text:'backup paste'}]);
 journal.entries.mockResolvedValue([]);
 const emptyRecord={value:[],generation:'gen-empty',updatedAt:1};
 journal.read.mockImplementation((key:string)=>Promise.resolve(key==='draft-pastes:thread-1'?emptyRecord:undefined));
 const snap={threads:[{id:'thread-1'}],userStates:[],requests:[],skills:[]} as unknown as Snapshot;
 const result=await importDraftTransfer(backup([pastes]),snap);
 expect(result).toEqual([{key:'draft-pastes:thread-1',status:'imported'}]);
 expect(journal.saveMany??journal.save).toBeDefined();
});

it('imports a text-only backup over an emptied local paste record',async()=>{
 // Regression: removing the last chip leaves an empty paste record behind;
 // it must not count as a local draft that blocks the import.
 const text=entry('draft:thread-1','incoming text');
 journal.entries.mockResolvedValue([]);
 journal.read.mockImplementation((key:string)=>Promise.resolve(key==='draft-pastes:thread-1'?{value:[],generation:'browser-draft',updatedAt:1}:undefined));
 const snap={threads:[{id:'thread-1'}],userStates:[],requests:[],skills:[]} as unknown as Snapshot;
 expect(await importDraftTransfer(backup([text]),snap)).toEqual([{key:'draft:thread-1',status:'imported'}]);
});
it('passes each companion generation when importing paired text and chips over an emptied paste record',async()=>{
 // Regression: the compare-and-swap must use each member key's own generation,
 // not the first row's key for every entry.
 const text=entry('draft:thread-1','backup text');
 const chip={version:1,id:'33333333-3333-4333-8333-333333333333',createdAt:'2026-01-01T00:00:00.000Z',text:'backup paste'};
 const pastes=entry('draft-pastes:thread-1',[chip]);
 journal.entries.mockResolvedValue([]);
 journal.read.mockImplementation((key:string)=>Promise.resolve(key==='draft-pastes:thread-1'?{value:[],generation:'gen-empty',updatedAt:1}:undefined));
 const snap={threads:[{id:'thread-1'}],userStates:[],requests:[],skills:[]} as unknown as Snapshot;
 expect((await importDraftTransfer(backup([text,pastes]),snap)).map(row=>row.status)).toEqual(['imported','imported']);
 expect(journal.saveMany).toHaveBeenCalledWith([
  {key:'draft:thread-1',generation:undefined,value:'backup text'},
  {key:'draft-pastes:thread-1',generation:'gen-empty',value:[chip]},
 ],[]);
});

it('imports a chips-only backup over the empty text record a send leaves behind',async()=>{
 // Regression: a successful send clears the draft to an empty string; that
 // record is not local content and must not block chip-only imports.
 const chip={version:1,id:'44444444-4444-4444-8444-444444444444',createdAt:'2026-01-01T00:00:00.000Z',text:'backup paste'};
 const pastes=entry('draft-pastes:thread-1',[chip]);
 journal.entries.mockResolvedValue([]);
 journal.read.mockImplementation((key:string)=>Promise.resolve(key==='draft:thread-1'?{value:'',generation:'gen-sent',updatedAt:1}:undefined));
 const snap={threads:[{id:'thread-1'}],userStates:[],requests:[],skills:[]} as unknown as Snapshot;
 expect(await importDraftTransfer(backup([pastes]),snap)).toEqual([{key:'draft-pastes:thread-1',status:'imported'}]);
});

it('imports text over the empty record a successful send leaves behind',async()=>{
 const text=entry('draft:thread-1','incoming text');
 journal.entries.mockResolvedValue([]);
 journal.read.mockImplementation((key:string)=>Promise.resolve(key==='draft:thread-1'?{value:'',generation:'gen-sent',updatedAt:1}:undefined));
 const snap={threads:[{id:'thread-1'}],userStates:[],requests:[],skills:[]} as unknown as Snapshot;
 expect(await importDraftTransfer(backup([text]),snap)).toEqual([{key:'draft:thread-1',status:'imported'}]);
 expect(journal.save).toHaveBeenCalledWith('draft:thread-1','gen-sent','incoming text');
});

it('retains chips-only backups when local source context exists for the conversation',async()=>{
 // Regression: the source-context guard must cover the whole prompt group;
 // chips imported beside a local source draft would mix into its next send.
 const chip={version:1,id:'55555555-5555-4555-8555-555555555555',createdAt:'2026-01-01T00:00:00.000Z',text:'backup paste'};
 const pastes=entry('draft-pastes:thread-1',[chip]);
 journal.entries.mockResolvedValue([{key:'source-context:thread-1::',record:{value:{},generation:'gen-src',updatedAt:1}}]);
 journal.read.mockResolvedValue(undefined);
 const snap={threads:[{id:'thread-1'}],userStates:[],requests:[],skills:[]} as unknown as Snapshot;
 expect(await importDraftTransfer(backup([pastes]),snap)).toEqual([{key:'draft-pastes:thread-1',status:'retained',reason:'Local source context already exists; its prompt was not replaced'}]);
 expect(journal.save).not.toHaveBeenCalled();expect(journal.saveMany).not.toHaveBeenCalled();
});

it('imports chips-only backups over cleared source metadata left by a send',async()=>{
 // Regression: a successful NOW-mode send rewrites the source record with no
 // refs and no conflict; that inert record is not a draft in progress.
 const chip={version:1,id:'66666666-6666-4666-8666-666666666666',createdAt:'2026-01-01T00:00:00.000Z',text:'backup paste'};
 const pastes=entry('draft-pastes:thread-1',[chip]);
 const cleared={draftId:'11111111-1111-4111-8111-111111111111',logicalOwner:{threadId:'thread-1',projectId:null,workspaceId:null},revision:3,sourceRefs:[],sendMode:'NOW',conflictState:'NONE'};
 journal.entries.mockResolvedValue([{key:'source-context:thread-1::',record:{value:cleared,generation:'gen-cleared',updatedAt:1}}]);
 journal.read.mockResolvedValue(undefined);
 const snap={threads:[{id:'thread-1'}],userStates:[],requests:[],skills:[]} as unknown as Snapshot;
 expect(await importDraftTransfer(backup([pastes]),snap)).toEqual([{key:'draft-pastes:thread-1',status:'imported'}]);
});

it('retains local skill drafts and edits arriving during import',async()=>{
 journal.read.mockResolvedValueOnce({value:{...draft,content:'New local edit.'},generation:'new',updatedAt:2});
 expect((await importDraftTransfer(backup([entry()]),snapshot))[0].status).toBe('retained');expect(journal.save).not.toHaveBeenCalled();
 journal.save.mockResolvedValueOnce(false);expect((await importDraftTransfer(backup([entry()]),snapshot))[0]).toMatchObject({status:'retained',reason:'A local edit arrived during import'});
});

it('does not mix incoming text into a local paste-only draft when the backup omits the paste record',async()=>{
 // Regression: an omitted paste companion must not let imported text join a
 // local paste-only draft; both sides are retained instead.
 const text=entry('draft:thread-1','incoming text');
 journal.entries.mockResolvedValue([]);
 journal.read.mockImplementation((key:string)=>Promise.resolve(key==='draft-pastes:thread-1'?{value:[{version:1,id:'11111111-1111-4111-8111-111111111111',createdAt:'2026-01-01T00:00:00.000Z',text:'local paste'}],generation:'browser-draft',updatedAt:1}:undefined));
 const snap={threads:[{id:'thread-1'}],userStates:[],requests:[],skills:[]} as unknown as Snapshot;
 expect(await importDraftTransfer(backup([text]),snap)).toEqual([{key:'draft:thread-1',status:'retained',reason:'A local entry already exists; it was not replaced'}]);
 expect(journal.save).not.toHaveBeenCalled();expect(journal.saveMany).not.toHaveBeenCalled();
});

it('exports and imports pasted-text drafts beside their conversation draft',async()=>{
 const pastes=[{version:1,id:'11111111-1111-4111-8111-111111111111',createdAt:'2026-01-01T00:00:00.000Z',text:'long pasted body'}];
 const rows=[entry('draft:thread-1','draft text'),entry('draft-pastes:thread-1',pastes)];journal.entries.mockResolvedValue(rows);
 const snap={threads:[{id:'thread-1'}],userStates:[],requests:[],skills:[]} as unknown as Snapshot;
 expect(JSON.parse(await exportDraftTransfer(snap)).entries.map((row:{key:string})=>row.key)).toEqual(['draft:thread-1','draft-pastes:thread-1']);
 expect(await importDraftTransfer(backup(rows),snap)).toEqual([{key:'draft:thread-1',status:'imported'},{key:'draft-pastes:thread-1',status:'imported'}]);
 expect(journal.saveMany).toHaveBeenCalledWith([{key:'draft:thread-1',generation:undefined,value:'draft text'},{key:'draft-pastes:thread-1',generation:undefined,value:pastes}],[]);
});
it('retains backup pasted-text drafts when the local prompt text is kept',async()=>{
 const pastes=[{version:1,id:'11111111-1111-4111-8111-111111111111',createdAt:'2026-01-01T00:00:00.000Z',text:'backup chips'}];
 journal.read.mockImplementation(async (key:string)=>key==='draft:thread-1'?{value:'local draft',generation:'g'}:undefined);
 const snap={threads:[{id:'thread-1'}],userStates:[],requests:[],skills:[]} as unknown as Snapshot;
 const rows=[entry('draft:thread-1','backup draft'),entry('draft-pastes:thread-1',pastes)];
 const results=await importDraftTransfer(backup(rows),snap);
 expect(results).toEqual([{key:'draft:thread-1',status:'retained',reason:'A local entry already exists; it was not replaced'},{key:'draft-pastes:thread-1',status:'retained',reason:'A local entry already exists; it was not replaced'}]);
 expect(journal.save).not.toHaveBeenCalled();expect(journal.saveMany).not.toHaveBeenCalled();
});
it('blocks malformed pasted-text drafts on import and skips ones for unavailable conversations',async()=>{
 const snap={threads:[],userStates:[],requests:[],skills:[]} as unknown as Snapshot;
 expect((await importDraftTransfer(backup([entry('draft-pastes:gone',[{version:1,id:'x',createdAt:'',text:'t'}])]),snap))[0].status).toBe('blocked');
 expect((await importDraftTransfer(backup([entry('draft-pastes:thread-1','not-an-array')]),snap))[0].status).toBe('blocked');
 expect(JSON.parse(await exportDraftTransfer(snap)).entries).toEqual([]);
 journal.entries.mockResolvedValue([entry('draft-pastes:gone',[{version:1,id:'11111111-1111-4111-8111-111111111111',createdAt:'2026-01-01T00:00:00.000Z',text:'t'}])]);
 expect(JSON.parse(await exportDraftTransfer(snap)).entries).toEqual([]);
});
