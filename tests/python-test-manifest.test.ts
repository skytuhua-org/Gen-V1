import {expect,it,vi} from 'vitest';
import {readdirSync,readFileSync,writeFileSync,mkdirSync,rmSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

const {loadManifest,selectEntries,runEntries,runPythonTests}=await import(new URL('../scripts/run-python-tests.mjs',import.meta.url).href) as {
  loadManifest(path:string):{entries?:{file:string;platforms:string[];timeoutSeconds:number}[];error?:string};
  selectEntries(entries:{file:string;platforms:string[];timeoutSeconds:number}[],platform?:string):string[];
  runEntries(entries:{file:string;platforms:string[];timeoutSeconds:number}[],platform?:string,spawn?:unknown):{file:string;status:string}[];
  runPythonTests(manifestPath:string,platform?:string,spawn?:unknown):number;
};

const root=fileURLToPath(new URL('..',import.meta.url));
const manifestPath=root+'scripts/python-test-manifest.json';

const ORPHANS=[
  'tests/hermes_completed_writes_stale.py',
  'tests/hermes_integration_revocation.py',
  'tests/hermes_package_capture.py',
  'tests/hermes_shared_library.py',
  'tests/integration_hooks.py',
  'tests/m16_evidence_generator.py',
  'tests/receipts_m16_substitution.py',
  'tests/run_m16_bounded.py',
];

it('manifests every orphan unittest module with explicit platforms and timeouts',()=>{
  const loaded=loadManifest(manifestPath);
  expect(loaded.error).toBeUndefined();
  const files=loaded.entries!.map(entry=>entry.file);
  for(const orphan of ORPHANS)expect(files,orphan).toContain(orphan);
  expect(files.length).toBe(ORPHANS.length);
});

it('has no unmanifested unittest module outside workflow-invoked coverage',()=>{
  // Any tests/*.py module with a unittest main that no workflow invokes directly
  // must be carried by the manifest; adding one without manifesting it fails here.
  const git=process.platform==='win32'?'C:/Program Files/Git/cmd/git.exe':'git';
  const tracked=execFileSync(git,['ls-files','tests/*.py'],{cwd:root,encoding:'utf8'}).trim().split('\n').filter(Boolean);
  const unittestModules=tracked.filter(file=>/unittest\.main/.test(readFileSync(root+file,'utf8')));
  const workflows=readdirSync(root+'.github/workflows').filter(name=>name.endsWith('.yml'));
  const invoked=new Set<string>();
  for(const name of workflows){
    const source=readFileSync(root+'.github/workflows/'+name,'utf8');
    for(const match of source.matchAll(/python\d?\s+(?:-[A-Za-z]+\s+)*(tests\/[^\s]+\.py)/g))invoked.add(match[1]);
  }
  const manifested=new Set(loadManifest(manifestPath).entries!.map(entry=>entry.file));
  const gaps=unittestModules.filter(file=>!invoked.has(file)&&!manifested.has(file));
  expect(gaps).toEqual([]);
});

it('executes platform-capable entries in sorted order and succeeds clean',()=>{
  const entries=[
    {file:'tests/b_alpha.py',platforms:['win32','linux'],timeoutSeconds:60},
    {file:'tests/a_beta.py',platforms:['win32'],timeoutSeconds:60},
    {file:'tests/c_gamma.py',platforms:['linux'],timeoutSeconds:60},
  ];
  expect(selectEntries(entries as never,'win32')).toEqual(['tests/a_beta.py','tests/b_alpha.py']);
  expect(selectEntries(entries as never,'linux')).toEqual(['tests/b_alpha.py','tests/c_gamma.py']);
  const calls:string[]=[];
  const spawn=vi.fn((_cmd:string,args:string[])=>({status:0,calls:calls.push(args[3])}));
  const results=runEntries(entries as never,'win32',spawn);
  expect(calls).toEqual(['tests/a_beta.py','tests/b_alpha.py']);
  expect(results.every(result=>result.status==='ok')).toBe(true);
});

it('fails validation for duplicates, missing files, and invalid platforms',()=>{
  const dir=root+'test-results/python-manifest-fixtures';
  mkdirSync(dir,{recursive:true});
  const write=(name:string,data:unknown)=>{const path=dir+'/'+name;writeFileSync(path,JSON.stringify(data));return path;};
  const base=(entries:unknown[])=>({version:1,entries});
  const valid={file:'tests/run_m16_bounded.py',platforms:['win32'],timeoutSeconds:60};
  // Duplicate entries.
  expect(loadManifest(write('dup.json',base([valid,valid]))).error).toContain('duplicate');
  // Missing on-disk file.
  expect(loadManifest(write('missing.json',base([{file:'tests/no_such_module.py',platforms:['win32'],timeoutSeconds:60}]))).error).toContain('does not exist');
  // Invalid platform.
  expect(loadManifest(write('badplat.json',base([{...valid,platforms:['win32','amiga']}]))).error).toContain('invalid platforms');
  // Empty platforms.
  expect(loadManifest(write('emptyplat.json',base([{...valid,platforms:[]}]))).error).toContain('invalid platforms');
  // Not version 1.
  expect(loadManifest(write('version.json',{version:2,entries:[]})).error).toContain('version 1');
  rmSync(dir,{recursive:true,force:true});
});

it('propagates child failure as a non-zero exit',()=>{
  const entries=[{file:'tests/x_fail.py',platforms:['win32'],timeoutSeconds:60}];
  const spawn=vi.fn(()=>({status:3}));
  expect(runEntries(entries as never,'win32',spawn)[0].status).toBe('failed');
  const dir=root+'test-results/python-manifest-fixtures';
  mkdirSync(dir,{recursive:true});
  writeFileSync(root+'tests/x_fail.py','# fixture\n');
  const path=dir+'/fail.json';
  writeFileSync(path,JSON.stringify({version:1,entries}));
  const code=runPythonTests(path,'win32',spawn);
  expect(code).toBe(1);
  const okPath=dir+'/ok.json';
  writeFileSync(okPath,JSON.stringify({version:1,entries}));
  expect(runPythonTests(okPath,'linux',vi.fn(()=>({status:0})))).toBe(0);
  rmSync(dir,{recursive:true,force:true});
  if(existsSync(root+'tests/x_fail.py'))rmSync(root+'tests/x_fail.py');
});

it('documents platform restrictions for every entry',()=>{
  const loaded=loadManifest(manifestPath);
  for(const entry of loaded.entries!){
    expect(entry.platforms.length).toBeGreaterThan(0);
    expect(entry.timeoutSeconds).toBeGreaterThan(0);
  }
});
