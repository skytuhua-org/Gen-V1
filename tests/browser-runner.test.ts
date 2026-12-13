import {beforeEach,describe,expect,it,vi} from 'vitest';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,readdirSync,writeFileSync} from 'node:fs';
import {dirname,resolve,sep} from 'node:path';
import {browserSuites,shardBrowserSuites,validateBrowserSuites,type BrowserSuite} from '../scripts/browser-suites.ts';
import {browserTestMain,runBrowserSuites} from '../scripts/test-browser.ts';

vi.mock('node:child_process',()=>({spawnSync:vi.fn()}));
const result=(status:number|null=0)=>({status,signal:null} as ReturnType<typeof spawnSync>);
const only=(name:string)=>browserSuites.find(suite=>suite.name===name)!;
beforeEach(()=>{vi.mocked(spawnSync).mockReset().mockReturnValue(result());});

describe('browser suite entrypoint',()=>{
  it('assigns every real spec exactly once to an existing authored configuration',()=>{
    const specs=readdirSync(new URL('./e2e/',import.meta.url),{recursive:true}).map(String).map(path=>path.replaceAll('\\','/')).filter(path=>/\.spec\.[cm]?[jt]sx?$/.test(path));
    expect(specs.length).toBeGreaterThan(100);
    expect(()=>validateBrowserSuites(specs)).not.toThrow();
    for(const suite of browserSuites)expect(existsSync(new URL('../'+suite.config,import.meta.url)),suite.config).toBe(true);
  });

  it('rejects uncovered, duplicate and obsolete assignments instead of silently losing tests',()=>{
    const suite:BrowserSuite={name:'fixture',config:'fixture.config.ts',specs:['one.spec.ts'],lane:'scheduled'};
    expect(()=>validateBrowserSuites(['one.spec.ts','new.spec.ts'],[suite])).toThrow(/missing \[new.spec.ts\]/);
    expect(()=>validateBrowserSuites(['one.spec.ts'],[suite,{...suite,name:'duplicate'}])).toThrow(/duplicate \[one.spec.ts\]/);
    expect(()=>validateBrowserSuites([],[suite])).toThrow(/unknown \[one.spec.ts\]/);
  });

  it('selects the repository-root fixture and excludes overlapping caller projects',()=>{
    expect(runBrowserSuites([only('terminal-read'),only('files-reading')],true)).toBe(0);
    const calls=vi.mocked(spawnSync).mock.calls;
    expect(calls[0][1]).toContain('tests/e2e/terminal-read.playwright.config.ts');
    const pattern=new RegExp(calls[0][1]!.find(value=>value.endsWith('terminal-read\\.spec\\.ts$'))!);
    expect(pattern.test('C:\\repo\\tests\\e2e\\terminal-read.spec.ts')).toBe(true);
    expect(pattern.test('/repo/tests/e2e/terminal-read.spec.ts')).toBe(true);
    expect(pattern.test('/repo/tests/e2e/older-terminal-read.spec.ts')).toBe(false);
    expect(calls[0][1]).toContain('--list');
    expect(calls[0][2]?.env?.PLAYWRIGHT_JSON_OUTPUT_FILE).toContain(resolve('test-results','browser'));
    expect(calls[1][1]).toContain('--project');
    expect(calls[1][1]).toContain('files-reading');
    expect(calls[1][1]).not.toContain('shared-panels\\.spec\\.ts$');
  });

  it('isolates all three Memory modes and their discovery reports from ambient settings',()=>{
    vi.stubEnv('GEN_MEMORY_MODE','journal');
    try{
      expect(runBrowserSuites(['memory-recovery','memory-recovery-app','memory-recovery-journal'].map(only),true)).toBe(0);
      const calls=vi.mocked(spawnSync).mock.calls;
      expect(calls.map(call=>call[2]?.env?.GEN_MEMORY_MODE)).toEqual(['','app','journal']);
      expect(calls.every(call=>call[2]?.env?.GEN_E2E==='1')).toBe(true);
      expect(new Set(calls.map(call=>call[2]?.env?.PLAYWRIGHT_JSON_OUTPUT_FILE)).size).toBe(3);
    }finally{vi.unstubAllEnvs();}
  });

  it('runs every suite after a child failure and preserves its exit code',()=>{
    const error=vi.spyOn(console,'error').mockImplementation(()=>{});
    try{
      vi.mocked(spawnSync).mockReturnValueOnce(result(7));
      expect(runBrowserSuites([only('root'),only('terminal-read')])).toBe(7);
      expect(spawnSync).toHaveBeenCalledTimes(2);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('root'));
    }finally{error.mockRestore();}
  });

  it('retains prior reports when the same suite is invoked again',()=>{
    runBrowserSuites([only('root')]);runBrowserSuites([only('root')]);
    const reports=vi.mocked(spawnSync).mock.calls.map(call=>call[2]?.env?.PLAYWRIGHT_JSON_OUTPUT_FILE);
    expect(new Set(reports).size).toBe(2);
  });

  it('treats an interrupted child or failed spawn as failure',()=>{
    vi.mocked(spawnSync).mockReturnValueOnce({...result(null),signal:'SIGTERM'});
    expect(runBrowserSuites([only('root')])).toBe(1);
    const failure=Error('Browser launcher unavailable');
    vi.mocked(spawnSync).mockReturnValueOnce({...result(null),error:failure});
    expect(()=>runBrowserSuites([only('root')])).toThrow(failure);
  });

  it('rejects an unknown suite or configuration override before starting a process',()=>{
    expect(()=>browserTestMain(['--suite','misspelled'])).toThrow(/Unknown browser suite/);
    expect(()=>browserTestMain(['--config','elsewhere.ts'])).toThrow(/Usage/);
    expect(spawnSync).not.toHaveBeenCalled();
  });

  it('rejects repeated suite selection instead of silently running only the last suite',()=>{
    expect(()=>browserTestMain(['--suite','root','--suite','browser-action','--list'])).toThrow(/--suite may be specified only once/);
    expect(spawnSync).not.toHaveBeenCalled();
  });

  it('disables the development-host proxy only for the explicit browser runner',async()=>{
    try{
      vi.stubEnv('HARNESS_PORT',undefined);vi.stubEnv('GEN_E2E','1');vi.resetModules();
      expect((await import('../vite.config.ts')).default({command:'serve',mode:'development'}).server?.proxy).toBeUndefined();
      vi.stubEnv('GEN_E2E','0');vi.resetModules();
      expect((await import('../vite.config.ts')).default({command:'serve',mode:'development'}).server?.proxy?.['/api']).toMatchObject({target:'http://127.0.0.1:4317'});
    }finally{vi.unstubAllEnvs();}
  });

  it('runs a selected suite without changing its source configuration',()=>{
    expect(browserTestMain(['--suite','browser-action','--list'])).toBe(0);
    expect(spawnSync).toHaveBeenCalledTimes(1);
    const [executable,args,options]=vi.mocked(spawnSync).mock.calls[0];
    expect(executable).toBe(process.execPath);
    expect(args).toContain('tests/e2e/browser-action.playwright.config.ts');
    expect(options).toMatchObject({cwd:resolve(import.meta.dirname,'..'),stdio:'inherit',windowsHide:true});
  });
});

it('QA #130 passes the actual overridden Playwright output to its fixture server',()=>{
 runBrowserSuites([only('file-checkpoints')]);
 const [,args,options]=vi.mocked(spawnSync).mock.calls[0];
 expect(options?.env?.GEN_BROWSER_OUTPUT_DIR).toBe(args![args!.indexOf('--output')+1]);
});

it('QA #130 every WO-5 fixture derives its cache from the runner output override',async()=>{
 const output=resolve('/tmp','wo5-runner-override','artifacts');vi.stubEnv('GEN_BROWSER_OUTPUT_DIR',output);vi.resetModules();
 try{
  for(const name of ['vite','saved-drafts','file-checkpoints','terminal-excerpts','conversation-find','project-search','redundant-ui']){
   const path=name==='vite'?'../tests/e2e/vite.config.ts':`../tests/e2e/${name}.vite.config.ts`;
   const config=(await import(path)).default;
   expect(String(config.cacheDir).startsWith(output+sep),name).toBe(true);
  }
 }finally{vi.unstubAllEnvs();vi.resetModules();}
});

it('reports a missing suite name without swallowing the next flag', () => {
  expect(() => browserTestMain(['--suite', '--list'])).toThrow(/--suite requires a suite name/);
  expect(() => browserTestMain(['--suite'])).toThrow(/--suite requires a suite name/);
  expect(spawnSync).not.toHaveBeenCalled();
});

it('classifies every suite into exactly one lane and requires evidence for unsupported lanes',()=>{
    for(const suite of browserSuites)expect(['gate','scheduled','unsupported']).toContain(suite.lane);
    const unclassified:BrowserSuite={name:'fixture',config:'fixture.config.ts',specs:['one.spec.ts'],lane:undefined};
    expect(()=>validateBrowserSuites(['one.spec.ts'],[unclassified])).toThrow(/no lane classification/);
    const unsupported:BrowserSuite={name:'fixture',config:'fixture.config.ts',specs:['one.spec.ts'],lane:'unsupported'};
    expect(()=>validateBrowserSuites(['one.spec.ts'],[unsupported])).toThrow(/without an owner and rationale/);
    expect(()=>validateBrowserSuites(['one.spec.ts'],[{...unsupported,config:'playwright.config.ts',unsupported:{owner:'devin-windows-1f3497',rationale:'requires a real service'}}])).not.toThrow();
  });

  it('keeps the required-merge gate lane aligned with the historical loop membership',()=>{
    // The gate lane must cover exactly the specs the required Browser tests
    // already ran; splitting an existing spec into its own suite is not expansion.
    expect(browserSuites.filter(suite=>suite.lane==='gate').map(suite=>suite.name).sort()).toEqual(['frontend-refinement','inbox-controls','latency','project-memory','project-memory-host','root','usage-context','verification-host']);
  });

  it('selects lane suites and slices them into disjoint deterministic shards covering the lane',()=>{
    const error=vi.spyOn(console,'log').mockImplementation(()=>{});
    try{
      expect(browserTestMain(['--lane','gate','--list'])).toBe(0);
      expect(vi.mocked(spawnSync).mock.calls.length).toBe(browserSuites.filter(suite=>suite.lane==='gate').length);
      vi.mocked(spawnSync).mockClear();
      const lane=browserSuites.filter(suite=>suite.lane==='scheduled');
      expect(browserTestMain(['--lane','scheduled','--shard','2/8','--list'])).toBe(0);
      expect(vi.mocked(spawnSync).mock.calls.length).toBe(shardBrowserSuites(lane,2,8).length);
      const shards=[1,2,3,4,5,6,7,8].map(index=>shardBrowserSuites(lane,index,8));
      expect(new Set(shards.flat().map(suite=>suite.name)).size).toBe(lane.length);
      for(let a=0;a<shards.length;a++)for(let b=a+1;b<shards.length;b++)
        expect(shards[a].filter(suite=>shards[b].includes(suite))).toEqual([]);
      expect(shardBrowserSuites(lane,2,8).map(suite=>suite.name)).toEqual(shardBrowserSuites(lane,2,8).map(suite=>suite.name));
    }finally{error.mockRestore();}
  });

  it('rejects invalid lane and shard combinations',()=>{
    expect(()=>browserTestMain(['--lane','nowhere'])).toThrow(/gate, scheduled or unsupported/);
    expect(()=>browserTestMain(['--shard','2/8'])).toThrow(/requires an explicit --lane/);
    expect(()=>browserTestMain(['--suite','root','--lane','gate'])).toThrow(/cannot combine/);
    expect(()=>browserTestMain(['--suite','root','--shard','1/5'])).toThrow(/cannot combine/);
    expect(()=>browserTestMain(['--lane','gate','--shard','0/8','--list'])).toThrow(/1 <= index <= count <= 16/);
    expect(()=>browserTestMain(['--lane','scheduled','--shard','6/5','--list'])).toThrow(/1 <= index <= count <= 16/);
    expect(()=>browserTestMain(['--lane','scheduled','--shard','1/17','--list'])).toThrow(/1 <= index <= count <= 16/);
    expect(()=>browserTestMain(['--lane','scheduled','--shard','1/5','--shard','2/5','--list'])).toThrow(/--shard may be specified only once/);
    expect(()=>browserTestMain(['--lane','gate','--shard','x/y'])).toThrow(/index\/count/);
    expect(spawnSync).not.toHaveBeenCalled();
  });

  it('partitions scheduled suites into disjoint exact-union 5-way shards and matches workflow coverage',()=>{
    const lane=browserSuites.filter(suite=>suite.lane==='scheduled');
    const shards=[1,2,3,4,5].map(index=>shardBrowserSuites(lane,index,5));
    const names=shards.flat().map(suite=>suite.name);
    expect(names.length).toBe(lane.length);
    expect(new Set(names).size).toBe(lane.length);
    for(let a=0;a<shards.length;a++)for(let b=a+1;b<shards.length;b++){
      expect(shards[a].filter(suite=>shards[b].includes(suite))).toEqual([]);
    }
    const log=vi.spyOn(console,'log').mockImplementation(()=>{});
    try{
      expect(browserTestMain(['--lane','scheduled','--shard','1/5','--list'])).toBe(0);
      expect(vi.mocked(spawnSync).mock.calls.length).toBe(shards[0].length);
      vi.mocked(spawnSync).mockClear();
      expect(browserTestMain(['--lane','scheduled','--shard','5/5','--list'])).toBe(0);
      expect(vi.mocked(spawnSync).mock.calls.length).toBe(shards[4].length);
    }finally{log.mockRestore();}
  });

describe('retry outcome visibility (#3730)',()=>{
  it('runs without retries by default locally and with one retry in CI',()=>{
    delete process.env.GEN_BROWSER_RETRIES;delete process.env.CI;
    runBrowserSuites([only('root')]);
    expect(vi.mocked(spawnSync).mock.calls[0][1]).not.toContain('--retries');
    vi.mocked(spawnSync).mockClear();
    vi.stubEnv('CI','true');
    try{
      runBrowserSuites([only('root')]);
      const args=vi.mocked(spawnSync).mock.calls[0][1]!;
      expect(args[args.indexOf('--retries')+1]).toBe('1');
    }finally{vi.unstubAllEnvs();}
  });

  it('honors an explicit GEN_BROWSER_RETRIES override in either direction',()=>{
    vi.stubEnv('GEN_BROWSER_RETRIES','2');
    try{
      runBrowserSuites([only('root')]);
      const args=vi.mocked(spawnSync).mock.calls[0][1]!;
      expect(args[args.indexOf('--retries')+1]).toBe('2');
    }finally{vi.unstubAllEnvs();}
    vi.mocked(spawnSync).mockClear();
    vi.stubEnv('CI','true');vi.stubEnv('GEN_BROWSER_RETRIES','0');
    try{
      runBrowserSuites([only('root')]);
      expect(vi.mocked(spawnSync).mock.calls[0][1]).not.toContain('--retries');
    }finally{vi.unstubAllEnvs();}
  });

  it('never retries list-only discovery regardless of environment',()=>{
    vi.stubEnv('CI','true');
    try{
      runBrowserSuites([only('root')],true);
      expect(vi.mocked(spawnSync).mock.calls[0][1]).not.toContain('--retries');
    }finally{vi.unstubAllEnvs();}
  });

  const spec=(title:string,results:{retry:number,status:string}[])=>({title,tests:[{results}]});
  const writeReport=(flaky:boolean)=>{
    const inner:unknown=flaky
      ?{specs:[spec('flake passes second time',[{retry:0,status:'failed'},{retry:1,status:'passed'}]),spec('clean pass',[{retry:0,status:'passed'}])]}
      :{specs:[spec('clean pass',[{retry:0,status:'passed'}])]};
    const report=flaky?{suites:[{specs:[],suites:[inner]}]}:{suites:[inner]};
    vi.mocked(spawnSync).mockImplementation(((_cmd:unknown,_args:unknown,options:{env?:Record<string,string>})=>{
      mkdirSync(dirname(options.env!.PLAYWRIGHT_JSON_OUTPUT_FILE!),{recursive:true});
      writeFileSync(options.env!.PLAYWRIGHT_JSON_OUTPUT_FILE!,JSON.stringify(report));
      return result(0);
    }) as never);
  };

  it('surfaces pass-after-retry outcomes with titles instead of hiding them',()=>{
    vi.stubEnv('CI','true');
    const log=vi.spyOn(console,'log').mockImplementation(()=>{});
    try{
      writeReport(true);
      runBrowserSuites([only('root')]);
      const lines=log.mock.calls.map(call=>String(call[0]));
      expect(lines.some(line=>line.includes('[retry-visibility] root: retries=1, retried-tests=1, passed-after-retry=1'))).toBe(true);
      expect(lines.some(line=>line.includes('passed after 2 attempt(s): flake passes second time'))).toBe(true);
      expect(lines.some(line=>line.includes('clean pass'))).toBe(false);
    }finally{log.mockRestore();vi.unstubAllEnvs();}
  });

  it('surfaces persistently failing retried tests and keeps the suite failing',()=>{
    vi.stubEnv('CI','true');
    const log=vi.spyOn(console,'log').mockImplementation(()=>{});
    try{
      vi.mocked(spawnSync).mockImplementation(((_cmd:unknown,_args:unknown,options:{env?:Record<string,string>})=>{
        writeFileSync(options.env!.PLAYWRIGHT_JSON_OUTPUT_FILE!,JSON.stringify({suites:[{specs:[{title:'persistent failure',tests:[{results:[{retry:0,status:'failed'},{retry:1,status:'failed'}]}]}]}]}));
        return result(5);
      }) as never);
      expect(runBrowserSuites([only('root')])).toBe(5);
      const lines=log.mock.calls.map(call=>String(call[0]));
      expect(lines.some(line=>line.includes('failed after 2 attempt(s): persistent failure'))).toBe(true);
    }finally{log.mockRestore();vi.unstubAllEnvs();}
  });

  it('stays silent about retries when no test needed one and when reports are missing or malformed',()=>{
    vi.stubEnv('CI','true');
    const log=vi.spyOn(console,'log').mockImplementation(()=>{});
    try{
      writeReport(false);
      runBrowserSuites([only('root')]);
      let lines=log.mock.calls.map(call=>String(call[0]));
      expect(lines.some(line=>line.includes('retried-tests=0, passed-after-retry=0'))).toBe(true);
      expect(lines.filter(line=>line.includes('attempt(s)')).length).toBe(0);
      log.mockClear();
      vi.mocked(spawnSync).mockReturnValue(result(0));
      runBrowserSuites([only('root')]);
      lines=log.mock.calls.map(call=>String(call[0]));
      expect(lines.some(line=>line.includes('retried-tests=0'))).toBe(true);
    }finally{log.mockRestore();vi.unstubAllEnvs();}
  });
});
