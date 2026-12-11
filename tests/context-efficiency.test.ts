import { expect, it } from 'vitest';
import { discoverCapabilities } from '../packages/core/discovery';
import { inspectTask } from '../packages/core/task-inspection';
import { Store } from '../packages/storage/store';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

it('prefers an exact component name over mentions inside unrelated descriptions',async()=>{
 const detail=await discoverCapabilities({query:'Comparison',details:true});
 expect(detail.components.map(item=>item.name)).toEqual(['Comparison']);
 expect(detail.domainTools).toEqual([]);
 expect(detail.total).toBe(1);
 expect(Object.keys(detail.everyday!.dataSchemas)).toEqual(['Comparison']);
});
it('pages an explicit list of component names without unrelated packs or tools',async()=>{
 const query='Stack, Tabs Timeline Markdown Disclosure';
 const first=await discoverCapabilities({query,details:true,limit:2});
 const second=await discoverCapabilities({query,details:true,limit:2,offset:2});
 const third=await discoverCapabilities({query,details:true,limit:2,offset:4});
 expect([...first.components,...second.components,...third.components].map(item=>item.name).sort()).toEqual(['Disclosure','Markdown','Stack','Tabs','Timeline']);
 expect(first.total).toBe(5);expect(first.nextOffset).toBe(2);expect(second.nextOffset).toBe(4);expect(third.nextOffset).toBeUndefined();
 expect(first.domainTools).toEqual([]);
 expect(JSON.stringify(first)).not.toContain('dataSchemas');
});
it('returns only the source contract requested by an exact timing-view lookup',async()=>{
 const detail=await discoverCapabilities({query:'TraceWaterfall',details:true});
 expect(detail.components.map(item=>item.name)).toEqual(['TraceWaterfall']);
 expect(Object.keys(detail.workObjects!.dataSchemas)).toEqual(['TraceWaterfall']);
 expect((await discoverCapabilities({query:'latency'})).components.map(item=>item.name)).toContain('TraceWaterfall');
});
it('keeps data contracts on their exact-name list page, including empty pages',async()=>{
 const first=await discoverCapabilities({query:'TraceWaterfall Stack',details:true,limit:1});
 const second=await discoverCapabilities({query:'TraceWaterfall Stack',details:true,limit:1,offset:1});
 expect(first.components.map(item=>item.name)).toEqual(['TraceWaterfall']);
 expect(first.workObjects).toBeDefined();
 expect(second.components.map(item=>item.name)).toEqual(['Stack']);
 expect(second).not.toHaveProperty('workObjects');
 const empty=await discoverCapabilities({query:'Comparison',details:true,offset:1});
 expect(empty.components).toEqual([]);expect(empty).not.toHaveProperty('everyday');
});

it('pages detail schemas instead of repeating every capability pack', async () => {
  const index = await discoverCapabilities({});
  expect(index.components.some(item => item.name === 'DocumentPreview')).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(index))).toBeLessThan(16000);
  expect(JSON.stringify(index)).not.toContain('dataSchemas');
  const first = await discoverCapabilities({ details: true, limit: 3 });
  expect(first.components.length + first.domainTools.length).toBe(3);
  expect(first.nextOffset).toBe(3);
  const second = await discoverCapabilities({ details: true, limit: 3, offset: first.nextOffset });
  expect(second.components.map(c => c.name)).not.toEqual(first.components.map(c => c.name));
  const specific = await discoverCapabilities({ query: 'DocumentPreview', details: true });
  expect(specific.components).toHaveLength(1);
  expect(specific.components[0]).toHaveProperty('props');
});
it.each([
 ['ApiExplorer','softwareDevelopment'],['Pipeline','softwareDevelopment'],
 ['ReviewQueue','interactions'],['EditableTable','interactions'],
])('retrieves the source contract with an exact %s component query',async(name,pack)=>{
 const detail=await discoverCapabilities({query:name,details:true});
 expect(detail.components).toHaveLength(1);
 expect(detail).toHaveProperty(`${pack}.dataSchemas.${name}`);
 const index=await discoverCapabilities({query:name});
 expect(index).not.toHaveProperty(pack);
});
it('never constructs a workspace snapshot or leaks another thread during inspection', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-inspection-')); const store = new Store(dir);
  try {
    store.internal('fixture', 'mine', () => { for (let n = 0; n < 70; n++) { store.put('operation', `mine${n}`, 'mine', { id: `mine${n}`, threadId: 'mine', status: 'succeeded', description: 'Check '+n, result: 'x'.repeat(100000) }); store.put('resource', `r${n}`, 'mine', { id: `r${n}`, threadId: 'mine', path: 'x'.repeat(1000), label: 'source'+n, writable: false }); } store.put('userState', 'foreign', 'other', { id: 'foreign', threadId: 'other', values: { secret: 'OTHER_THREAD_SENTINEL' } }); });
    store.snapshot = () => { throw new Error('Full snapshots are forbidden for task inspection'); };
    const read = store.all.bind(store); store.all = (kind, id) => { if (['operation', 'artifact', 'data', 'userState'].includes(kind)) throw new Error('Do not deserialize full payloads for metadata'); return read(kind, id); };
    const summary = inspectTask(store, { id: 'mine' } as never, undefined, {});
    expect(JSON.stringify(summary)).not.toContain('OTHER_THREAD_SENTINEL');
    expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThanOrEqual(8192);
    expect(summary).toHaveProperty('truncated');
    expect(summary).toHaveProperty('counts.operations', 70);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
it('recovers exact source and plan values after compaction with revision-pinned pages', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-source-inspection-')); const store = new Store(dir);
  try {
    const data = { id: 'comparison', threadId: 'mine', revision: 1, provenance: 'source:fixture', createdAt: '', value: { rows: [{ label: 'Orion', price: 140 }, { label: 'Lyra', price: 95 }] } };
    store.internal('fixture', 'mine', () => { store.put('data', data.id, 'mine', data); store.put('dataVersion', data.id + '@1', 'mine', data); store.put('data', 'plan:mine', 'mine', { ...data, id: 'plan:mine', value: { steps: Array.from({ length: 100 }, (_, id) => ({ id: String(id), title: 'Preserve '+id, description: 'x'.repeat(1000) })) } }); store.put('data', 'text', 'mine', { ...data, id: 'text', value: { text: 'x'.repeat(9000)+'TAIL_SENTINEL' } }); });
    const read = (args: Record<string, unknown>, id = 'mine') => inspectTask(store, { id } as never, undefined, args);
    const first = read({ dataId: 'comparison', revision: 1, pointer: '/rows', limit: 1 }); expect(first).toMatchObject({ revision: 1, value: [{ label: 'Orion', price: 140 }], nextOffset: 1 });
    expect(read({ dataId: 'comparison', revision: 1, pointer: '/rows', offset: 1 })).toHaveProperty('value', [{ label: 'Lyra', price: 95 }]);
    expect(Buffer.byteLength(JSON.stringify(read({ dataId: 'plan:mine', pointer: '/steps' })))).toBeLessThan(8192);
    expect(read({ dataId: 'text', pointer: '/text', offset: 9000, limit: 100 })).toMatchObject({ value: 'TAIL_SENTINEL', units: 'UTF-16 code units' });
    expect(() => read({ dataId: 'comparison' }, 'other')).toThrow('unavailable');
    expect(() => read({ dataId: 'comparison', pointer: '/__proto__' })).toThrow('unavailable');
    expect(() => read({ dataId: 'comparison', revision: 2 })).toThrow('unavailable');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

it('only accepts JSON Pointer escapes and actual array indices when inspecting saved data',()=>{
 const dir=mkdtempSync(join(tmpdir(),'harness-pointer-'));const store=new Store(dir);
 try {
  const data={id:'pointer-fixture',threadId:'mine',revision:1,provenance:'fixture',createdAt:'',value:{items:['element'],length:'object field','a~2':'literal tilde','a/b':'literal slash'}};
  store.internal('fixture','mine',()=>store.put('data',data.id,'mine',data));
  const read=(pointer:string)=>inspectTask(store,{id:'mine'} as never,undefined,{dataId:data.id,pointer});
  expect(read('/items/0')).toHaveProperty('value','element');
  expect(read('/length')).toHaveProperty('value','object field');
  expect(read('/a~02')).toHaveProperty('value','literal tilde');
  expect(read('/a~1b')).toHaveProperty('value','literal slash');
  expect(()=>read('/items/length')).toThrow(expect.objectContaining({code:'INVALID_DATA_REF'}));
  expect(()=>read('/a~2')).toThrow(expect.objectContaining({code:'INVALID_DATA_REF'}));
  for(const rejected of ['/items/1','/items/01','/items/-','/a~']) expect(()=>read(rejected)).toThrow(expect.objectContaining({code:'INVALID_DATA_REF'}));
 } finally {store.close();rmSync(dir,{recursive:true,force:true});}
});

it('accepts legacy data rows without provenance as empty provenance evidence',()=>{
 const dir=mkdtempSync(join(tmpdir(),'harness-legacy-provenance-'));const store=new Store(dir);
 try {
  store.internal('fixture','mine',()=>store.put('data','legacy','mine',{id:'legacy',threadId:'mine',revision:1,createdAt:'',value:{text:'retained'}}));
  const page=inspectTask(store,{id:'mine'} as never,undefined,{dataId:'legacy',pointer:'/text'});
  expect(page).toMatchObject({id:'legacy',revision:1,provenance:'',value:'retained'});
 } finally {store.close();rmSync(dir,{recursive:true,force:true});}
});

it('keeps ordinary exact source ids pageable while oversized metadata fails closed',()=>{
 const dir=mkdtempSync(join(tmpdir(),'harness-source-metadata-limit-'));const store=new Store(dir);
 try {
  const put=(id:string)=>store.internal('fixture','mine',()=>store.put('data',id,'mine',{id,threadId:'mine',revision:1,provenance:'fixture',createdAt:'',value:{text:'abc'}}));
  const ordinary='d'.repeat(200),oversized='d'.repeat(9000);
  put(ordinary);put(oversized);
  const page=inspectTask(store,{id:'mine'} as never,undefined,{dataId:ordinary,pointer:'/text',limit:2});
  expect(page).toMatchObject({id:ordinary,value:'ab',offset:0,nextOffset:2});
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(8192);
  let failure:unknown;
  try { inspectTask(store,{id:'mine'} as never,undefined,{dataId:oversized,pointer:'/text'}); } catch (error) { failure=error; }
  expect(failure).toMatchObject({code:'RESOURCE_LIMIT'});
  expect(String((failure as Error).message)).not.toContain(oversized);
 } finally {store.close();rmSync(dir,{recursive:true,force:true});}
});

it('pages string evidence without splitting Unicode scalar values',()=>{
 const dir=mkdtempSync(join(tmpdir(),'harness-unicode-paging-'));const store=new Store(dir);
 try {
  const data={id:'unicode',threadId:'mine',revision:1,provenance:'fixture',createdAt:'',value:{text:'a😀b🌈tail'}};
  store.internal('fixture','mine',()=>store.put('data',data.id,'mine',data));
  const read=(offset:number,limit:number)=>inspectTask(store,{id:'mine'} as never,undefined,{dataId:data.id,pointer:'/text',offset,limit});
  expect(read(0,2)).toMatchObject({value:'a',offset:0,nextOffset:1});
  expect(read(1,2)).toMatchObject({value:'😀',offset:1,nextOffset:3});
  expect(read(2,2)).toMatchObject({value:'b',offset:3,nextOffset:4});
  const narrow=read(4,1);
  expect(narrow).toMatchObject({value:'',offset:4,tooLarge:true});
  expect(narrow).not.toHaveProperty('nextOffset');
  expect(read(4,2)).toMatchObject({value:'🌈',offset:4,nextOffset:6});
 } finally {store.close();rmSync(dir,{recursive:true,force:true});}
});

it('clips oversized object keys without splitting Unicode scalar values',()=>{
 const dir=mkdtempSync(join(tmpdir(),'harness-unicode-keys-'));const store=new Store(dir);
 try {
  const key='k'.repeat(119)+'😀',data={id:'wide',threadId:'mine',revision:1,provenance:'fixture',createdAt:'',value:{[key]:'x'.repeat(9000)}};
  store.internal('fixture','mine',()=>store.put('data',data.id,'mine',data));
  const page=inspectTask(store,{id:'mine'} as never,undefined,{dataId:data.id}) as {tooLarge?:boolean;keys?:string[]};
  expect(page.tooLarge).toBe(true);
  expect(page.keys?.[0]).toBe('k'.repeat(119));
 } finally {store.close();rmSync(dir,{recursive:true,force:true});}
});

it('keeps inspection summaries inside their byte cap with oversized thread and plan metadata',()=>{
 const dir=mkdtempSync(join(tmpdir(),'harness-oversized-inspection-'));const store=new Store(dir);
 try {
  const exactRunId='r'.repeat(300),thread={id:'mine',title:'界'.repeat(2000),projectName:'P'.repeat(4000),error:'\n'.repeat(2000),sessionPath:'S'.repeat(4000),runId:exactRunId,unexpected:{blob:'U'.repeat(10000)}};
  const summary=inspectTask(store,thread as never,{blob:'X'.repeat(20000)},{}) as {truncated:boolean;plan:unknown;thread:{id?:unknown;title:string}&Record<string,unknown>};
  expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThanOrEqual(8192);
  expect(summary.truncated).toBe(true);
  expect(summary.plan).toBeUndefined();
  expect(summary.thread).toMatchObject({id:'mine',runId:exactRunId});
  expect(summary.thread.title.length).toBeLessThan(200);
  expect(Buffer.byteLength(JSON.stringify(summary.thread.error))).toBeLessThanOrEqual(1026);
  expect(summary.thread).not.toHaveProperty('unexpected');
 } finally {store.close();rmSync(dir,{recursive:true,force:true});}
});

it('reduces the largest serialized byte evidence first instead of its UTF-16 length',()=>{
 const dir=mkdtempSync(join(tmpdir(),'harness-byte-evidence-'));const store=new Store(dir);
 try {
  store.internal('fixture','mine',()=>{
   for(let index=0;index<20;index++){
    store.put('operation','operation'+index,'mine',{id:'operation'+index,threadId:'mine',status:'succeeded',description:'界'.repeat(150)});
    store.put('resource','resource'+index,'mine',{id:'resource'+index,threadId:'mine',kind:'file',label:'x'.repeat(200),writable:false});
   }
  });
  const summary=inspectTask(store,{id:'mine'} as never,undefined,{}) as {resources:unknown[];operations:unknown[];truncated:boolean};
  expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThanOrEqual(8192);
  expect(summary.resources.length).toBeGreaterThan(0);
  expect(summary.operations.length).toBeLessThan(20);
  expect(summary.truncated).toBe(true);
 } finally {store.close();rmSync(dir,{recursive:true,force:true});}
});
