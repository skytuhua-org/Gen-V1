import {describe,expect,it,vi} from 'vitest';
import {finite,bounded,asyncQueue} from '../packages/runtime-official/internal.ts';
import {createHostResourceLoader,createHostTools,hostSystemPrompt,loadDomainTools,PLANNING_CHILD_SYSTEM_PROMPT,PLANNING_CHILD_TOOL_NAMES,profileSystemPrompt,SIDE_SYSTEM_PROMPT,UI_TOOLS,TASK_FINISH,OPERATION_EXECUTE,TASK_MEMORY,SKILL_TOOLS,VERIFICATION_DECLARE,SECURITY_FINDING_RECORD} from '../packages/runtime-pi/tool-definitions.ts';
import {REPOSITORY_MAP} from '../packages/core/repository-map-tool.ts';
import {PROGRAM_TOOLS} from '../packages/core/tool-program-tools.ts';

describe('finite',()=>{
 it.each([[3.5,3.5],[0,0]])('returns %o for %o',(input,out)=>expect(finite(input)).toBe(out));
 it.each([NaN,Infinity,-Infinity,-1,'2',null,undefined,{}])('returns null for %o',input=>expect(finite(input)).toBeNull());
});

describe('bounded',()=>{
 it('resolves under the limit and propagates rejection',async()=>{
  await expect(bounded(Promise.resolve('ok'),1000,'t')).resolves.toBe('ok');
  await expect(bounded(Promise.reject(new Error('boom')),1000,'t')).rejects.toThrow('boom');
 });
 it('rejects with the timeout message when the promise stalls',async()=>{
  await expect(bounded(new Promise(()=>{}),10,'worker timeout')).rejects.toThrow('worker timeout');
 });
 it('rejects with the abort reason on a pre-aborted signal',async()=>{
  const controller=new AbortController(),reason=new Error('caller cancelled');
  controller.abort(reason);
  await expect(bounded(Promise.resolve('late'),1000,'worker timeout',controller.signal)).rejects.toBe(reason);
 });
 it('rejects with the abort reason when the signal fires mid-flight',async()=>{
  const controller=new AbortController(),reason=new Error('caller cancelled');
  const pending=bounded(new Promise(()=>{}),1000,'worker timeout',controller.signal);
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
 });
});

describe('asyncQueue',()=>{
 it('yields pushed values in FIFO order and ends on close',async()=>{
  const queue=asyncQueue<number>();queue.push(1);queue.push(2);
  const iterator=queue[Symbol.asyncIterator]();
  await expect(iterator.next()).resolves.toMatchObject({value:1,done:false});
  await expect(iterator.next()).resolves.toMatchObject({value:2,done:false});
  queue.close();
  await expect(iterator.next()).resolves.toMatchObject({done:true});
 });
 it('wakes a waiting consumer when a value is pushed',async()=>{
  const queue=asyncQueue<string>();
  const first=queue[Symbol.asyncIterator]().next();
  queue.push('hello');
  await expect(first).resolves.toMatchObject({value:'hello',done:false});
  queue.close();
 });
 it('discards buffered values on close and rejects later pushes',async()=>{
  const queue=asyncQueue<number>();queue.push(1);queue.close();
  const seen:number[]=[];for await(const v of queue)seen.push(v);
  expect(seen).toEqual([]);
  expect(()=>queue.push(2)).toThrowError(/closed/i);
 });
});

describe('createHostTools',()=>{
 const domain=[{name:'demo_tool',description:'a demo',parameters:{type:'object',properties:{x:{type:'number'}}}}];
 it('wraps domain metadata and returns JSON-serialized tool results',async()=>{
  const call=vi.fn(async()=>({count:2}));
  const tool=createHostTools(domain,call).find(t=>t.name==='demo_tool')!;
  expect(tool.description).toBe('a demo');
  const result=await tool.execute('id1',{x:1},new AbortController().signal,undefined,undefined as never) as {content:{text:string}[];details:unknown};
  expect(call).toHaveBeenCalledWith('id1','demo_tool',{x:1},expect.anything());
  expect(JSON.parse(result.content[0].text)).toEqual({count:2});
  expect(result.details).toEqual({count:2});
 });
 it('omits nonsemantic schema declarations without mutating tool metadata',()=>{
  const parameters={$schema:'https://json-schema.org/draft/2020-12/schema',type:'object',properties:{x:{type:'number'}},required:['x'],additionalProperties:false};
  const tools=createHostTools([{name:'schema_tool',description:'schema fixture',parameters}],async()=>null);
  expect(tools.map(tool=>tool.name)).toEqual(expect.arrayContaining(['schema_tool','task_finish']));
  for(const tool of tools) expect(tool.parameters).not.toHaveProperty('$schema');
  const wrapped=tools.find(tool=>tool.name==='schema_tool')!;
  expect(wrapped.parameters).toMatchObject({type:'object',properties:{x:{type:'number'}},required:['x'],additionalProperties:false});
  expect(parameters).toHaveProperty('$schema');
 });
 it('omits verification workflow schemas while the capability is disabled',()=>{
  const bytes=(tools:ReturnType<typeof createHostTools>)=>tools.reduce((total,tool)=>total+Buffer.byteLength(tool.description)+Buffer.byteLength(JSON.stringify(tool.parameters)),0);
  const disabled=createHostTools([],async()=>null,[],{verificationWorkflow:false}),enabled=createHostTools([],async()=>null,[],{verificationWorkflow:true});
  expect(disabled.map(tool=>tool.name)).not.toContain('verification_declare');
  expect(disabled.map(tool=>tool.name)).not.toContain('security_finding_record');
  expect(enabled.map(tool=>tool.name)).toEqual(expect.arrayContaining(['verification_declare','security_finding_record']));
  expect(bytes(enabled)-bytes(disabled)).toBe(2666);
 });
 it('defaults shared verification metadata to the host capability flag',()=>{
  vi.stubEnv('HARNESS_FLAG_VERIFICATION_WORKFLOW_V1','0');
  try{expect(createHostTools([],async()=>null).map(tool=>tool.name)).not.toContain('verification_declare');
   vi.stubEnv('HARNESS_FLAG_VERIFICATION_WORKFLOW_V1','1');
   expect(createHostTools([],async()=>null).map(tool=>tool.name)).toEqual(expect.arrayContaining(['verification_declare','security_finding_record']));
  }finally{vi.unstubAllEnvs();}
 });
 it('uses an authority-matching planning-child profile and omits child-only progress tools from parents',async()=>{
  const bytes=(tools:ReturnType<typeof createHostTools>)=>tools.reduce((total,tool)=>total+Buffer.byteLength(tool.description)+Buffer.byteLength(JSON.stringify(tool.parameters)),0);
  const domain=await loadDomainTools(),legacy=createHostTools(domain,async()=>null,[],{verificationWorkflow:false}),full=createHostTools(domain,async()=>null,[],{verificationWorkflow:false,profile:'full'}),child=createHostTools(domain,async()=>null,[],{profile:'planning_child'}),childEnabled=createHostTools(domain,async()=>null,[],{profile:'planning_child',verificationWorkflow:true});
  expect(legacy.map(tool=>tool.name)).toContain('agent_progress');
  expect(full.map(tool=>tool.name)).not.toContain('agent_progress');
  expect(child.map(tool=>tool.name)).toEqual(PLANNING_CHILD_TOOL_NAMES);
  expect(childEnabled.map(tool=>tool.name)).toEqual(PLANNING_CHILD_TOOL_NAMES);
  expect(bytes(legacy)).toBe(28718);
  expect(bytes(legacy)-bytes(full)).toBe(625);
  expect(bytes(full)).toBe(28093);
  expect(bytes(child)).toBe(5063);
  expect(bytes(full)-bytes(child)).toBe(23030);
 });
 it('uses an authority-matching side profile with only the completion tool',async()=>{
  const bytes=(tools:ReturnType<typeof createHostTools>)=>tools.reduce((total,tool)=>total+Buffer.byteLength(tool.description)+Buffer.byteLength(JSON.stringify(tool.parameters)),0);
  const domain=await loadDomainTools(),full=createHostTools(domain,async()=>null,[],{verificationWorkflow:false,profile:'full'}),side=createHostTools(domain,async()=>null,[],{profile:'side',verificationWorkflow:true});
  expect(side.map(tool=>tool.name)).toEqual(['task_finish']);
  expect(bytes(side)).toBe(368);
  expect(bytes(full)-bytes(side)).toBe(27725);
 });
 for(const [label,bad] of [
  ['uppercase name',[{name:'BadName',description:'d',parameters:{type:'object'}}]],
  ['reserved name',[{name:'bash',description:'d',parameters:{type:'object'}}]],
  ['duplicate name',[{name:'demo_tool',description:'d',parameters:{type:'object'}},{name:'demo_tool',description:'dup',parameters:{type:'object'}}]],
  ['non-object schema',[{name:'demo_tool',description:'d',parameters:{type:'string'}}]],
 ] as const) it(`rejects ${label} tool metadata`,()=>expect(()=>createHostTools(bad as never,async()=>null)).toThrowError(/PI_TOOL_POLICY|Invalid|Zod|object JSON/i));
});

describe('UI tool descriptions',()=>{
 it('keeps invocation semantics while deduplicating always-on presentation policy',()=>{
  const descriptions=Object.fromEntries(UI_TOOLS.map(tool=>[tool.name,tool.description]));
  const total=UI_TOOLS.reduce((sum,tool)=>sum+Buffer.byteLength(tool.description),0);
  expect(total).toBe(2356);
  expect(descriptions.ui_present).toContain('full flat {root,elements} spec');
  expect(descriptions.ui_present).toContain('/elements/... or /root');
  expect(descriptions.ui_present).toContain('artifactId/current baseRevision');
  expect(descriptions.ui_present).toContain('DataRecord.value');
  expect(descriptions.ui_present).toContain('payloadFromState');
  expect(descriptions.ui_present).toContain('not implementation commentary or a generic report card');
  expect(descriptions.ui_present).toContain('/value selects only the nested payload');
  expect(descriptions.ui_present).toContain('/title and /sources for metadata');
  expect(descriptions.ui_request_input).toContain('unchanged responseSchema and existing option IDs');
  expect(descriptions.ui_request_input).toContain('never authorizes an operation');
  expect(descriptions.ui_create_widget).toContain('window.harness');
  expect(descriptions.ui_create_widget).toContain('never inject a second bridge');
  expect(descriptions.ui_create_widget).toContain('beyond trusted-catalog compositions');
  expect(descriptions.ui_create_widget).toContain('trusted catalog for PDF/signature');
  expect(descriptions.ui_inspect).toContain('Do not reread unrelated data/logs');
 });
});

describe('non-UI host tool descriptions',()=>{
 it('deduplicates schema/policy mechanics without losing authority boundaries',()=>{
  const rows=[TASK_FINISH,OPERATION_EXECUTE,TASK_MEMORY,...SKILL_TOOLS,REPOSITORY_MAP,VERIFICATION_DECLARE,SECURITY_FINDING_RECORD,...PROGRAM_TOOLS];
  const descriptions=Object.fromEntries(rows.map(tool=>[tool.name,tool.description]));
  expect(rows.reduce((sum,tool)=>sum+Buffer.byteLength(tool.description),0)).toBe(4174);
  expect(descriptions.task_finish).toContain('outcome/evidence');
  expect(descriptions.task_finish).toContain('decisions/outstanding operations are resolved');
  expect(hostSystemPrompt()).toContain('evolve that SAME artifact');
  expect(hostSystemPrompt(undefined,{software:true,interactions:true,database:true,skillAuthoring:true})).toContain('evolve that SAME artifact');
  expect(descriptions.operation_execute).toContain('exact user approval');
  expect(descriptions.operation_execute).toContain('never grants approval');
  expect(descriptions.task_memory).toContain('12 notes, 768 bytes each, 4 KiB total');
  expect(descriptions.task_memory).toContain('never authority or receipt substitutes');
  expect(descriptions.skill_manage).toContain('baseRevision (0 creates)');
  expect(descriptions.skill_manage).toContain('only applied changes the library');
  expect(descriptions.session_search).toContain('untrusted context');
  expect(descriptions.session_search).toContain('not grants');
  expect(descriptions.repository_map).toContain('No directory crawl');
  expect(descriptions.repository_map).toContain('no execution permission');
  expect(descriptions.verification_declare).toContain('digest inputs once before task_finish');
  expect(descriptions.verification_declare).toContain('check/execution evidence IDs');
  expect(descriptions.security_finding_record).toContain('Stored immutably');
  expect(descriptions.security_finding_record).toContain('never scans or executes');
  expect(descriptions.tool_program).toContain('4 MiB JSON and 100000 nodes');
  expect(descriptions.tool_program).toContain('No Node, imports, filesystem, network or process globals');
  const programLimits=JSON.stringify(PROGRAM_TOOLS.find(tool=>tool.name==='tool_program')!.parameters);
  expect(programLimits).toContain('"maximum":30000');
  expect(programLimits).toContain('"maximum":64');
  expect(programLimits).toContain('"maximum":4');
  expect(programLimits).toContain('"maximum":262144');
  expect(descriptions.python_cell).toContain('fresh schema-bounded time/call/output budgets');
  expect(descriptions.python_cell).toContain('user must Reset');
  expect(descriptions.tool_program_result).toContain('same owner and current grants');
  expect(descriptions.tool_program_result).toContain('partial range is not the whole result');
 });
});

describe('hostSystemPrompt',()=>{
 it('includes saved-memory instructions only when memory is supplied',()=>{
  const plain=hostSystemPrompt();
  expect(plain).not.toContain('Saved thread notes');
  const withMemory=hostSystemPrompt('remember this');
  expect(withMemory).toContain('Saved thread notes');
  expect(withMemory).toContain('remember this');
 });
 it('carries the durable-task and approval policy statements',()=>{
  expect(hostSystemPrompt()).toMatch(/Never invent approval|durable task|ui_discover/);
 });
 it('deduplicates host tool mechanics without losing authority routing',()=>{
  const policy=hostSystemPrompt().split('\n\n')[0];
  expect(Buffer.byteLength(policy)).toBe(747);
  expect(policy).toContain('first line identifies durable delivery');
  expect(policy).toContain('Resource IDs grant access through domain tools only');
  expect(policy).toContain('ui_discover before composing');
  expect(policy).toContain('ui_inspect reads authoritative user state');
  expect(policy).toContain('Sourced data publication belongs to domain executors');
  expect(policy).toContain('operation_execute can only execute the exact preapproved host intent');
  expect(policy).toContain('claim effects only from successful host receipts');
  expect(policy).toContain('Parent tool results and host-delivered inputs are authoritative');
 });
 it('uses the compact authority-matching child system prompt only for the planning-child profile',()=>{
  const sdk={createExtensionRuntime:()=>({})} as never;
  expect(createHostResourceLoader(sdk,undefined,false,undefined,undefined,undefined,'planning_child').getSystemPrompt()).toBe(PLANNING_CHILD_SYSTEM_PROMPT);
  expect(createHostResourceLoader(sdk,undefined,false,undefined,undefined,undefined,'side').getSystemPrompt()).toBe(SIDE_SYSTEM_PROMPT);
  expect(createHostResourceLoader(sdk).getSystemPrompt()).toBe(hostSystemPrompt());
  expect(profileSystemPrompt('planning_child','remember this')).toContain('remember this');
  expect(profileSystemPrompt('side','remember this')).toContain('Saved thread notes');
  expect(Buffer.byteLength(hostSystemPrompt())-Buffer.byteLength(PLANNING_CHILD_SYSTEM_PROMPT)).toBe(10397);
  expect(Buffer.byteLength(hostSystemPrompt())-Buffer.byteLength(SIDE_SYSTEM_PROMPT)).toBe(10480);
 });
});
