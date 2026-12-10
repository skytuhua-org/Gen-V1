import {describe,expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {coverageThresholdViolations,mergeCoverageMaps,mergeCoverageShards,normalizeCoverageKey,summarizeCoverageMap} from '../scripts/merge-coverage.ts';

const entry=(hits:Record<string,number>,mapSeed='shared')=>({
  path:'x',
  statementMap:Object.fromEntries(Object.keys(hits).map(id=>[id,{seed:mapSeed}])),
  fnMap:Object.fromEntries(Object.keys(hits).map(id=>[id,{seed:mapSeed}])),
  branchMap:Object.fromEntries(Object.keys(hits).map(id=>[id,{seed:mapSeed,locations:[{},{}]}])),
  s:{...hits},
  f:{...hits},
  b:Object.fromEntries(Object.entries(hits).map(([id,count])=>[id,[count,0]])),
});
const noThresholds=join(tmpdir(),'coverage-thresholds-absent.json');

describe('coverage shard aggregation (#3731)',()=>{
  it('normalizes runner-absolute keys to repo-relative paths',()=>{
    expect(normalizeCoverageKey('/home/runner/work/Gen-V1/Gen-V1/packages/core/service.ts')).toBe('packages/core/service.ts');
    expect(normalizeCoverageKey('C:\\a\\b\\apps\\web\\src\\App.tsx')).toBe('apps/web/src/App.tsx');
    expect(normalizeCoverageKey('packages/core/service.ts')).toBe('packages/core/service.ts');
  });

  it('sums hit counts across shards with identical maps',()=>{
    const merged=mergeCoverageMaps([
      {'/runner/packages/core/a.ts':entry({'1':2,'2':0})},
      {'/other/packages/core/a.ts':entry({'1':3,'2':1})},
    ]);
    expect(Object.keys(merged)).toEqual(['packages/core/a.ts']);
    expect(merged['packages/core/a.ts']!.s).toEqual({'1':5,'2':1});
    expect(merged['packages/core/a.ts']!.f).toEqual({'1':5,'2':1});
  });

  it('unions files that only one shard exercised',()=>{
    const merged=mergeCoverageMaps([
      {'/r/packages/core/a.ts':entry({'1':1})},
      {'/r/packages/core/b.ts':entry({'1':4})},
    ]);
    expect(Object.keys(merged).sort()).toEqual(['packages/core/a.ts','packages/core/b.ts']);
    expect(merged['packages/core/b.ts']!.s).toEqual({'1':4});
  });

  it('fails loudly when shard maps diverge instead of corrupting the aggregate',()=>{
    expect(()=>mergeCoverageMaps([
      {'/r/packages/core/a.ts':entry({'1':1},'rev-a')},
      {'/r/packages/core/a.ts':entry({'1':1},'rev-b')},
    ])).toThrow(/Coverage map mismatch/);
  });

  const fixture=(shards:number[])=>{
    const dir=mkdtempSync(join(tmpdir(),'cov-merge-'));
    for(const shard of shards){
      const sub=join(dir,`coverage-shard-${shard}`);
      mkdirSync(sub,{recursive:true});
      writeFileSync(join(sub,'coverage-final.json'),JSON.stringify({'/r/packages/core/a.ts':entry({'1':shard})}));
    }
    return dir;
  };

  it('merges a complete shard set from disk and writes the aggregate',()=>{
    const dir=fixture([1,2,3,4]);
    try{
      const output=join(dir,'out','coverage-final.json');
      const result=mergeCoverageShards(dir,[1,2,3,4],output,{thresholdsPath:noThresholds});
      expect(result.files).toBe(1);
      expect(result.missing).toEqual([]);
      const written=JSON.parse(readFileSync(output,'utf8'));
      expect(written['packages/core/a.ts'].s).toEqual({'1':10});
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

  it('accepts the per-artifact download layout produced by pattern downloads',()=>{
    const dir=mkdtempSync(join(tmpdir(),'cov-merge-'));
    try{
      for(const shard of [1,2,3,4]){
        const sub=join(dir,`coverage-shard-${shard}-12345-1`);
        mkdirSync(sub,{recursive:true});
        writeFileSync(join(sub,'coverage-final.json'),JSON.stringify({'/r/packages/core/a.ts':entry({'1':shard})}));
      }
      const result=mergeCoverageShards(dir,[1,2,3,4],join(dir,'out','coverage-final.json'),{thresholdsPath:noThresholds});
      expect(result.missing).toEqual([]);
      const written=JSON.parse(readFileSync(join(dir,'out','coverage-final.json'),'utf8'));
      expect(written['packages/core/a.ts'].s).toEqual({'1':10});
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

  it('preserves per-location branch hit arrays instead of coercing them to strings',()=>{
    const merged=mergeCoverageMaps([
      {'/runner/packages/core/a.ts':entry({'1':2})},
      {'/other/packages/core/a.ts':entry({'1':3})},
    ]);
    expect(merged['packages/core/a.ts']!.b).toEqual({'1':[5,0]});
  });

  it('summarizes only the configured server/core scope',()=>{
    const summary=summarizeCoverageMap({
      'apps/server/a.ts':{
        statementMap:{'1':{},'2':{}},s:{'1':1,'2':0},
        fnMap:{'1':{}},f:{'1':1},
        branchMap:{'0':{locations:[{},{}]}},b:{'0':[1,0]},
      },
      'apps/web/b.ts':{
        statementMap:{'1':{}},s:{'1':1},
        fnMap:{'1':{}},f:{'1':1},
        branchMap:{'0':{locations:[{}]}},b:{'0':[1]},
      },
    },['apps/server/','packages/core/']);
    expect(summary.files).toBe(1);
    expect(summary.statements).toEqual({covered:1,total:2,pct:50});
    expect(summary.functions).toEqual({covered:1,total:1,pct:100});
    expect(summary.branches).toEqual({covered:1,total:2,pct:50});
  });

  const thresholdFixture=(covered:number)=>{
    const dir=mkdtempSync(join(tmpdir(),'cov-threshold-'));
    const sub=join(dir,'coverage-shard-1');
    mkdirSync(sub,{recursive:true});
    writeFileSync(join(sub,'coverage-final.json'),JSON.stringify({'/r/apps/server/a.ts':{
      statementMap:{'1':{},'2':{}},s:{'1':covered,'2':0},
      fnMap:{'1':{}},f:{'1':covered},
      branchMap:{'0':{locations:[{},{}]}},b:{'0':[covered,0]},
    }}));
    return dir;
  };
  const thresholdConfig=(minimum:number)=>{
    const path=join(mkdtempSync(join(tmpdir(),'cov-threshold-config-')),'thresholds.json');
    writeFileSync(path,JSON.stringify({scopes:{'server-core':{include:['apps/server/','packages/core/'],thresholds:{statements:minimum,functions:minimum,branches:minimum}}}}));
    return path;
  };

  it('writes an enforceable server/core coverage summary for a passing threshold control',()=>{
    const dir=thresholdFixture(1);
    try{
      const output=join(dir,'out','coverage-final.json');
      const summaryOutput=join(dir,'out','coverage-summary.json');
      mergeCoverageShards(dir,[1],output,{summaryOutput,thresholdsPath:thresholdConfig(40)});
      const summary=JSON.parse(readFileSync(summaryOutput,'utf8'));
      expect(summary.scopes['server-core'].statements).toEqual({covered:1,total:2,pct:50});
      expect(summary.scopes['server-core'].include).toEqual(['apps/server/','packages/core/']);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

  it('fails loudly when an intentional coverage drop crosses the configured threshold',()=>{
    const dir=thresholdFixture(0);
    try{
      const output=join(dir,'out','coverage-final.json');
      const summaryOutput=join(dir,'out','coverage-summary.json');
      expect(()=>mergeCoverageShards(dir,[1],output,{summaryOutput,thresholdsPath:thresholdConfig(40)})).toThrow(/Coverage threshold failure: server-core statements coverage 0% is below the 40% threshold/);
      expect(existsSync(summaryOutput)).toBe(true);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

  it('uses unrounded coverage ratios for threshold decisions',()=>{
    const summary={
      files:1,
      statements:{covered:16999,total:20000,pct:85},
      functions:{covered:17000,total:20000,pct:85},
      branches:{covered:16999,total:20000,pct:85},
    };
    const violations=coverageThresholdViolations(summary,{statements:85,functions:85,branches:85},'server-core');
    expect(violations).toHaveLength(2);
    expect(violations[0]).toContain('server-core statements coverage 85% is below the 85% threshold (16999/20000)');
    expect(violations[1]).toContain('server-core branches coverage 85% is below the 85% threshold (16999/20000)');
  });
  it('fails closed when the configured server/core scope is absent',()=>{
    const dir=mkdtempSync(join(tmpdir(),'cov-empty-scope-'));
    try{
      const sub=join(dir,'coverage-shard-1');
      mkdirSync(sub,{recursive:true});
      writeFileSync(join(sub,'coverage-final.json'),JSON.stringify({'/r/apps/web/a.ts':{
        statementMap:{'1':{}},s:{'1':1},
        fnMap:{'1':{}},f:{'1':1},
        branchMap:{'0':{locations:[{}]}},b:{'0':[1]},
      }}));
      const output=join(dir,'out','coverage-final.json');
      const summaryOutput=join(dir,'out','coverage-summary.json');
      expect(()=>mergeCoverageShards(dir,[1],output,{summaryOutput,thresholdsPath:thresholdConfig(40)})).toThrow(/server-core coverage scope is absent from merged coverage \(0 files\)/);
      expect(existsSync(summaryOutput)).toBe(true);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

  it('fails closed when scoped coverage has zero measurable atoms',()=>{
    const dir=mkdtempSync(join(tmpdir(),'cov-empty-metrics-'));
    try{
      const sub=join(dir,'coverage-shard-1');
      mkdirSync(sub,{recursive:true});
      writeFileSync(join(sub,'coverage-final.json'),JSON.stringify({'/r/packages/core/empty.ts':{
        statementMap:{},s:{},
        fnMap:{},f:{},
        branchMap:{},b:{},
      }}));
      const output=join(dir,'out','coverage-final.json');
      const summaryOutput=join(dir,'out','coverage-summary.json');
      expect(()=>mergeCoverageShards(dir,[1],output,{summaryOutput,thresholdsPath:thresholdConfig(40)})).toThrow(/server-core statements coverage is unavailable in merged coverage \(0 measurable atoms\)/);
      expect(existsSync(summaryOutput)).toBe(true);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

  it('refuses to publish a partial aggregate when a shard is missing',()=>{
    const dir=fixture([1,2,4]);
    try{
      expect(()=>mergeCoverageShards(dir,[1,2,3,4],join(dir,'out.json'),{thresholdsPath:noThresholds})).toThrow(/Missing coverage shards: 3/);
      expect(existsSync(join(dir,'out.json'))).toBe(false);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

  it('fails when no shards exist at all',()=>{
    const dir=fixture([]);
    try{
      expect(()=>mergeCoverageShards(dir,[1],join(dir,'out.json'),{thresholdsPath:noThresholds})).toThrow(/Missing coverage shards|No coverage shards/);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
});
