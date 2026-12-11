import {afterEach,expect,it} from 'vitest';
import {link,mkdir,mkdtemp,readFile,readdir,rm,symlink,utimes,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {IntegrationManager,type IntegrationManagerOptions} from '../packages/integrations/index.ts';
import type {IntegrationPreferences,IntegrationScope} from '../packages/contracts/integrations.ts';
import {DOMAIN_TOOLS,handleDomainTool,executeDomainOperation,type DomainContext} from '../packages/capabilities/index.ts';
import type {Operation} from '../packages/contracts/index.ts';
import {randomUUID} from 'node:crypto';

// Genuine CLI/MCP process cases measured below 13s on the Windows shard; 30s keeps margin without a minute-long mask.
const cleanups:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const cleanup of cleanups.splice(0))await cleanup();});
const scope:IntegrationScope={authority:{kind:'local'},projectId:'fixture',accountId:'selected-account',modelId:'selected-model'};
async function setup(hostComplete?:IntegrationManagerOptions['hostComplete']){
 const dataRoot=await mkdtemp(join(tmpdir(),'harness-real-mcp-'));let preferences:IntegrationPreferences={};const completions:{scope:IntegrationScope;prompt:string}[]=[];
 const manager=new IntegrationManager({root:resolve('.'),dataRoot,nodeExecutable:process.execPath,getPreferences:()=>preferences,setPreference:async(id,value)=>{preferences={...preferences,[id]:value};},authorize:async input=>{if(input.authority.kind!=='local')throw Error('Company authority denied');return {profileId:'real-mcp-test',projectRoot:dataRoot};},hostComplete:hostComplete??(async(selected,prompt)=>{completions.push({scope:selected,prompt});return {output:prompt};}),onDisable:async()=>{}});
 cleanups.push(async()=>{await manager.dispose();await rm(dataRoot,{recursive:true,force:true});});return {manager,completions,dataRoot};
}
it('initializes the genuine Context7 stdio service and revokes its owned process on disable',async()=>{
 const {manager,completions}=await setup();const tools=await manager.listTools('context7',scope);
 expect(tools.map(tool=>tool.name)).toEqual(expect.arrayContaining(['resolve-library-id','query-docs']));
 expect((await manager.status('context7',scope)).state).toBe('running');expect(completions).toEqual([]);
 await manager.disable('context7',scope);expect((await manager.status('context7',scope)).state).toBe('disabled');
 await expect(manager.callTool('context7',tools[0].name,{},scope)).rejects.toThrow(/disabled/);
},30000);
it('runs the genuine Promptfoo CLI MCP evaluation through only the scoped host callback',async()=>{
 const {manager,completions}=await setup();const tools=await manager.listTools('promptfoo',scope);
 expect(tools.map(tool=>tool.name)).toEqual(expect.arrayContaining(['run_evaluation','list_evaluations','get_evaluation_details']));
 const advertised=(tools.find(tool=>tool.name==='run_evaluation')?.inputSchema.properties??{}) as Record<string,unknown>;
 expect(advertised).toHaveProperty('configPath');expect(advertised).toHaveProperty('timeoutMs');
 for(const key of ['providerFilter','maxConcurrency','cache','write','share'])expect(advertised).not.toHaveProperty(key);
 expect(tools.map(tool=>tool.name)).not.toContain('test_provider');expect(completions).toEqual([]);
 const result=await manager.callTool('promptfoo','run_evaluation',{config:{prompts:['fixture native callback transport'],tests:[{assert:[{type:'equals',value:'fixture native callback transport'}]}]}},scope);
 expect(result.isError).not.toBe(true);expect(completions).toEqual([{scope,prompt:'fixture native callback transport'}]);
 const text=(response:unknown)=>(response as {content:{text:string}[]}).content[0].text;
 const receipt=JSON.parse(text(result)) as {data:{eval:{id:string}}},listed=JSON.parse(text(await manager.callTool('promptfoo','list_evaluations',{},scope))) as {data:{evaluations:{evalId:string}[]}};
 expect(listed.data.evaluations.map(item=>item.evalId)).toContain(receipt.data.eval.id);
 const details=JSON.parse(text(await manager.callTool('promptfoo','get_evaluation_details',{id:receipt.data.eval.id},scope))) as {data:{summary:{totalTests:number;passedTests:number}}};
 expect(details.data.summary).toMatchObject({totalTests:1,passedTests:1});
 await expect(manager.callTool('promptfoo','run_evaluation',{config:{prompts:['x'],tests:[{assert:[{type:'javascript',value:'return true'}]}]}},scope)).rejects.toThrow(/assertion/);
 const session=[...(manager as unknown as {sessions:Map<string,{bridge:{listening:boolean}}>}).sessions.values()][0];
 expect(session.bridge.listening).toBe(true);await manager.releaseOwner(scope);expect(session.bridge.listening).toBe(false);
 await manager.disable('promptfoo',scope);expect((await manager.status('promptfoo',scope)).state).toBe('disabled');
},30000);
it('cleans staged evaluation configuration after owner release interrupts an in-flight read',async()=>{
 let started=false;const {manager,dataRoot}=await setup(async(_selected,prompt,signal)=>{
  started=true;if(!signal)throw Error('missing cancellation signal');
  await new Promise<void>((_resolve,reject)=>{if(signal.aborted)reject(Error('interrupted before admission'));signal.addEventListener('abort',()=>reject(Error('interrupted')),{once:true});});
  return {output:prompt};
 });await manager.listTools('promptfoo',scope);
 const session=[...(manager as unknown as {sessions:Map<string,{key:string}>}).sessions.values()][0],staged=join(dataRoot,'integrations','evaluations',session.key);
 const names=async()=>await readdir(staged).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return[];throw error;});
 const inFlight=manager.callTool('promptfoo','run_evaluation',{config:{prompts:['fixture interrupted read'],tests:[{assert:[{type:'equals',value:'fixture interrupted read'}]}]}},scope);
 await expect.poll(()=>started,{timeout:10000}).toBe(true);expect((await names()).length).toBe(1);
 await Promise.all([inFlight.catch(()=>{}),manager.releaseOwner(scope)]);expect(await names()).toEqual([]);
},30000);
it('bounds staged evaluation configuration lifetime across success failure and restart',async()=>{
 const {manager,dataRoot}=await setup();await manager.listTools('promptfoo',scope);
 type SessionClient={callTool:(request:{name:string;arguments?:Record<string,unknown>},...rest:unknown[])=>Promise<unknown>};
 const session=[...(manager as unknown as {sessions:Map<string,{key:string;client:SessionClient}>}).sessions.values()][0];
 const original=session.client.callTool.bind(session.client),staged=join(dataRoot,'integrations','evaluations',session.key),seen:string[]=[];
 const names=async()=>await readdir(staged).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return[];throw error;});
 let release=()=>{},failNext=false,holdFirst=true;const hold=new Promise<void>(resolve=>{release=resolve;});
 session.client.callTool=async(request,...rest)=>{
  if(request.name!=='run_evaluation')return original(request,...rest);
  const path=String(request.arguments?.configPath);seen.push(path);
  expect((await readFile(path,'utf8'))).toContain('harness-native-selected-account');
  if(failNext)throw Error('synthetic evaluator failure');
  if(holdFirst){holdFirst=false;await hold;}
  return {content:[],isError:false};
 };
 const config={prompts:['fixture lifetime'],tests:[{assert:[{type:'equals',value:'fixture lifetime'}]}]};
 const first=manager.callTool('promptfoo','run_evaluation',{config},scope);
 await expect.poll(()=>seen.length,{timeout:10000}).toBe(1);
 expect(await names()).toEqual([seen[0].split(/[\\/]/).pop()]);
 release();await first;expect(await names()).toEqual([]);
 await manager.callTool('promptfoo','run_evaluation',{config},scope);await manager.callTool('promptfoo','run_evaluation',{config},scope);expect(await names()).toEqual([]);
 failNext=true;await expect(manager.callTool('promptfoo','run_evaluation',{config},scope)).rejects.toThrow(/synthetic evaluator failure/);expect(await names()).toEqual([]);
 const unowned=join(dataRoot,'integrations','evaluations','unowned');await mkdir(unowned,{recursive:true});await writeFile(join(unowned,'keep.json'),'keep',{flag:'wx'});
 await manager.releaseOwner(scope);await mkdir(staged,{recursive:true});await writeFile(join(staged,'abandoned.json'),'{}',{flag:'wx'});
 await manager.listTools('promptfoo',scope);expect(await names()).toEqual([]);expect(await readFile(join(unowned,'keep.json'),'utf8')).toBe('keep');
},30000);
it('sweeps only expired key-shaped abandoned evaluation staging',async()=>{
 const {manager,dataRoot}=await setup(),root=join(dataRoot,'integrations','evaluations');
 const expired=join(root,'a'.repeat(24)),empty=join(root,'b'.repeat(24)),fresh=join(root,'c'.repeat(24)),foreign=join(root,'d'.repeat(24)),unowned=join(root,'unowned');
 for(const directory of [expired,empty,fresh,join(foreign,'nested'),unowned])await mkdir(directory,{recursive:true});
 await writeFile(join(expired,'e'.repeat(24)+'.json'),'{}');await writeFile(join(fresh,'f'.repeat(24)+'.json'),'{}');await writeFile(join(unowned,'keep.json'),'{}');
 const oldTime=new Date(Date.now()-16*60*1000);await utimes(join(expired,'e'.repeat(24)+'.json'),oldTime,oldTime);await utimes(join(unowned,'keep.json'),oldTime,oldTime);
 const exists=async(path:string)=>await readdir(path).then(()=>true,(error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return false;throw error;});
 await manager.listTools('promptfoo',scope);
 expect(await exists(expired)).toBe(false);expect(await exists(empty)).toBe(false);expect(await exists(fresh)).toBe(true);expect(await exists(foreign)).toBe(true);expect(await readFile(join(unowned,'keep.json'),'utf8')).toBe('{}');
},30000);
it('builds a real Graphify code graph, queries its stdio server and exports GraphML without a model',async()=>{
 const {manager,completions,dataRoot}=await setup();await writeFile(join(dataRoot,'sample.py'),'def add(first, second):\n    return first + second\n\ndef run():\n    return add(1, 2)\n');
 await manager.command('graphify','graphify',{operation:'extract'},scope);
 const graph=JSON.parse(await readFile(join(dataRoot,'graphify-out/graph.json'),'utf8'));expect(graph.nodes.length).toBeGreaterThan(1);
 const stats=await manager.callTool('graphify','graph_stats',{},scope);expect(stats.isError).not.toBe(true);
 await manager.disable('graphify',scope);expect((await manager.status('graphify',scope)).state).toBe('disabled');
 await expect(manager.callTool('graphify','graph_stats',{},scope)).rejects.toThrow(/disabled/);
 await manager.enable('graphify',scope);expect((await manager.status('graphify',scope)).state).toBe('ready');
 expect((await manager.callTool('graphify','graph_stats',{},scope)).isError).not.toBe(true);
 await manager.command('graphify','graphify',{operation:'export',format:'graphml'},scope);
 await manager.command('graphify','graphify',{operation:'export',format:'graphml'},scope);
 expect(await readFile(join(dataRoot,'graphify-out/graph.graphml'),'utf8')).toContain('graphml');expect(completions).toEqual([]);
 await manager.command('graphify','graphify',{operation:'export',format:'obsidian'},scope);
 expect(await readFile(join(dataRoot,'graphify-out/obsidian/graph.canvas'),'utf8')).toContain('nodes');
 await manager.command('graphify','graphify',{operation:'export',format:'wiki'},scope);
 expect(await readFile(join(dataRoot,'graphify-out/wiki/index.md'),'utf8')).toContain('#');
},30000);
it('initializes only project-local genuine Spec Kit assets and dispatches its original workflow through the host',async()=>{
 const {manager,completions,dataRoot}=await setup();await manager.command('spec-kit','init',{},scope);
 expect(await readFile(join(dataRoot,'.specify/init-options.json'),'utf8')).toContain('generic');
 const workflow=await manager.command('spec-kit','workflow',{command:'plan',arguments:'fixture project plan'},scope);expect(workflow).toMatchObject({prompt:expect.stringContaining('fixture project plan')});
 const version=await manager.callTool('spec-kit','specify_version',{},scope);expect(version.isError).not.toBe(true);
 const generic=await manager.callTool('spec-kit','specify_run_command',{command:'version'},scope);expect(generic.isError).not.toBe(true);
 await expect(manager.command('spec-kit','init',{},scope)).rejects.toThrow(/already exist/);expect(completions).toEqual([]);
},30000);
it('executes the pinned native Biome and Impeccable engines',async()=>{
 const {manager}=await setup();expect(await manager.health('biome',scope)).toEqual({version:expect.stringContaining('2.6.4')});
 expect(await manager.health('impeccable',scope)).toEqual({version:expect.stringContaining('0.1.18')});
});

it('keeps Promptfoo away from project default configuration discovery',async()=>{
 const {manager,dataRoot}=await setup();
 await writeFile(join(dataRoot,'promptfooconfig.mjs'),'export default {description:"passive fixture; never imported"};');
 await manager.listTools('promptfoo',scope);
 const session=[...(manager as unknown as {sessions:Map<string,{transport:{_serverParams:{cwd?:string}}}>}).sessions.values()][0];
 expect(session.transport._serverParams.cwd).not.toBe(dataRoot);
},30000);

it('refuses external evaluator loaders recursively before invoking the genuine evaluator',async()=>{
 const {manager}=await setup();
 const prepare=(manager as unknown as {prepareEvaluation:(args:unknown,scope:IntegrationScope,session:{key:string})=>Promise<unknown>}).prepareEvaluation.bind(manager);
 for(const test of [
  {vars:'file://fixture.json'},
  {vars:{nested:[{text:'file://fixture.mjs'}]}},
  {assert:[{type:'equals',value:'file://fixture.mjs'}]},
  {assert:[{type:'equals',value:{nested:'package:@fixture/module'}}]},
  {options:{rubricPrompt:'file://fixture.mjs'}},
 ])await expect(prepare({config:{prompts:['fixture'],tests:[test]}},scope,{key:'inline-fixture'})).rejects.toThrow(/inline|external|vars/i);
},30000);

it('validates forwarded evaluator controls against the producer contract before staging',async()=>{
 const {manager}=await setup();
 const prepare=(manager as unknown as {prepareEvaluation:(args:Record<string,unknown>,scope:IntegrationScope,session:{key:string})=>Promise<Record<string,unknown>>}).prepareEvaluation.bind(manager);
 const config={prompts:['fixture'],tests:[{assert:[{type:'equals',value:'fixture'}]}]};
 const forwarded=await prepare({config,projectId:'route-selected-project',cache:false,write:true,share:false,maxConcurrency:2,testCaseIndices:{start:0,end:1},promptFilter:['0'],timeoutMs:1000,repeat:1,delay:0,resultLimit:1,resultOffset:0},scope,{key:'controlled-fixture'});
 expect(forwarded).toMatchObject({testCaseIndices:{start:0,end:1},promptFilter:['0'],timeoutMs:1000,repeat:1,delay:0,resultLimit:1,resultOffset:0,maxConcurrency:2,share:false,cache:false,write:true});
 expect(forwarded).not.toHaveProperty('projectId');
 for(const controls of [
  {timeoutMs:999},{timeoutMs:300001},{repeat:0},{repeat:11},{delay:-1},{resultLimit:0},{resultLimit:101},{resultOffset:-1},
  {testCaseIndices:'0'},{promptFilter:{value:'0'}},{providerFilter:'openai:unadmitted'},{maxConcurrency:3},{cache:true},{write:false},{share:true},{unknownControl:true},
 ])await expect(prepare({config,...controls},scope,{key:'controlled-fixture'})).rejects.toThrow();
},30000);

it('passes canonical pinned targets to read-only Biome instead of caller path spellings',async()=>{
 const {manager,dataRoot}=await setup(),target=join(dataRoot,'sample.js');await writeFile(target,'const value={x:1};\n');
 const calls:string[][]=[];const native=(manager as unknown as {runNative:(id:string,file:string,args:string[])=>Promise<{stdout:string;stderr:string}>}).runNative;
 (manager as unknown as {runNative:(id:string,file:string,args:string[])=>Promise<{stdout:string;stderr:string}>}).runNative=async(id,_file,args)=>{if(id==='biome')calls.push(args);return {stdout:'',stderr:''}};
 try{
  await manager.command('biome','format',{paths:['sample.js']},scope);
  expect(calls).toHaveLength(1);expect(calls[0][0]).toBe('format');expect(calls[0][1]).toBe(target);expect(calls[0]).not.toContain('sample.js');
 }finally{
  (manager as unknown as {runNative:typeof native}).runNative=native;
 }
},30000);

it('refuses linked Graphify graph input and linked export directories inside the owned fixture',async()=>{
 const {manager,dataRoot}=await setup(),project=join(dataRoot,'project'),other=join(dataRoot,'other');
 await mkdir(project);await mkdir(other);await writeFile(join(other,'graph.json'),'{}');
 // Both ends of each junction belong to this disposable fixture.
 await symlink(other,join(dataRoot,'graphify-out'),'junction');
 await expect(manager.callTool('graphify','graph_stats',{},scope)).rejects.toThrow(/link|guard|resource|access/i);
 await rm(join(dataRoot,'graphify-out'));await mkdir(join(dataRoot,'graphify-out'));
 await writeFile(join(dataRoot,'graphify-out/graph.json'),'{}');
 for(const format of ['obsidian','wiki']){
  await symlink(other,join(dataRoot,'graphify-out',format),'junction');
  await expect(manager.command('graphify','graphify',{operation:'export',format},scope)).rejects.toThrow(/link|guard|resource|access/i);
  await rm(join(dataRoot,'graphify-out',format));
 }
 await link(join(other,'graph.json'),join(dataRoot,'graphify-out/.graphify_labels.json'));
 await expect(manager.callTool('graphify','graph_stats',{},scope)).rejects.toThrow(/link|guard|resource|access/i);
},30000);

it('evicts a disconnected owned MCP child and can lazily restart it',async()=>{
 const {manager}=await setup();await manager.listTools('context7',scope);
 const session=[...(manager as unknown as {sessions:Map<string,{transport:{pid:number}}>}).sessions.values()][0];
 process.kill(session.transport.pid);
 await expect.poll(async()=>(await manager.status('context7',scope)).state,{timeout:10000}).not.toBe('running');
 expect((await manager.listTools('context7',scope)).length).toBeGreaterThan(0);
},30000);

it('releases only the ended run owner and leaves other owned MCP sessions available',async()=>{
 const {manager}=await setup(),first={...scope,threadId:'first'},second={...scope,threadId:'second'};
 await manager.listTools('context7',first);await manager.listTools('context7',second);
 const lifecycle=manager as unknown as {releaseOwner:(scope:IntegrationScope)=>Promise<void>;sessions:Map<string,unknown>};
 await lifecycle.releaseOwner(first);expect(lifecycle.sessions.size).toBe(1);
 await manager.listTools('context7',second);expect(lifecycle.sessions.size).toBe(1);
},30000);
it('routes Biome proposals through the registered granted-file approval flow',async()=>{
 const {manager,dataRoot}=await setup(),path=join(dataRoot,'sample.js'),source='const value={x:1};\n';await writeFile(path,source);
 const result=await manager.command('biome','format',{paths:['sample.js'],write:true},scope) as {changes:{path:string;sha256:string;text:string}[];next:string};
 expect(result).toMatchObject({changes:[{path:'sample.js',sha256:expect.stringMatching(/^[a-f0-9]{64}$/),text:expect.stringContaining('x: 1')}]});
 expect(await readFile(path,'utf8')).toBe(source);
 const tool=DOMAIN_TOOLS.find(tool=>result.next.includes(tool.name));expect(tool?.name).toBe('file_replace_prepare');
 const ctx:DomainContext={threadId:'format-owner',signal:new AbortController().signal,
  resolveResource:async(id,relativePath)=>{if(id!=='formatted-file'||relativePath!==undefined)throw Error('Outside the test file grant');return path;},
  prepareOperation(kind,args,resourceIds,preconditions,description){return{id:randomUUID(),threadId:this.threadId,revision:1,kind,args,resourceIds,preconditions,description,status:'prepared',approved:false,createdAt:new Date().toISOString()};},
  publishData(value,provenance){return{id:randomUUID(),threadId:this.threadId,revision:1,value,provenance,createdAt:new Date().toISOString()};},progress(){},
 };
 const change=result.changes[0],operation=await handleDomainTool(tool!.name,{resourceId:'formatted-file',content:change.text,expectedSha256:change.sha256},ctx) as Operation;
 await expect(executeDomainOperation(operation,ctx)).rejects.toMatchObject({code:'OPERATION_NOT_APPROVED'});expect(await readFile(path,'utf8')).toBe(source);
 await writeFile(path,'Newer unreviewed content\n');const approved:Operation={...operation,approved:true,status:'running'};
 await expect(executeDomainOperation(approved,ctx)).rejects.toMatchObject({code:'PRECONDITION_FAILED'});expect(await readFile(path,'utf8')).toBe('Newer unreviewed content\n');
 await writeFile(path,source);await executeDomainOperation(approved,ctx);expect(await readFile(path,'utf8')).toBe(change.text);
});
it('admits a manually requested native rubric without accepting external grader configuration',async()=>{
 const {manager}=await setup(),prepare=(manager as unknown as {prepareEvaluation:(args:unknown,scope:IntegrationScope,session:{key:string})=>Promise<{configPath:string}>}).prepareEvaluation.bind(manager);
 const config={prompts:['fixture'],tests:[{assert:[{type:'llm-rubric',value:'fixture rubric'}]}]};
 await expect(prepare({config},scope,{key:'native-grader'})).rejects.toThrow(/native grader/);
 const forwarded=await prepare({config,allowModelGrading:true},scope,{key:'native-grader'}),normalized=JSON.parse(await readFile(forwarded.configPath,'utf8'));
 expect(normalized.tests[0].assert[0].type).toBe('llm-rubric');expect(normalized.defaultTest.options.provider.id).toContain('promptfoo-provider.mjs');
});
