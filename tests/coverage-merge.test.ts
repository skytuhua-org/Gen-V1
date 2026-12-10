import {describe,expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mergeCoverageMaps,mergeCoverageShards,normalizeCoverageKey} from '../scripts/merge-coverage.ts';

const entry=(hits:Record<string,number>,mapSeed='shared')=>({
  path:'x',
  statementMap:{seed:mapSeed},
  fnMap:{seed:mapSeed},
  branchMap:{seed:mapSeed},
  s:{...hits},
  f:{...hits},
  b:{...hits},
});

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
      const result=mergeCoverageShards(dir,[1,2,3,4],output);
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
      const result=mergeCoverageShards(dir,[1,2,3,4],join(dir,'out','coverage-final.json'));
      expect(result.missing).toEqual([]);
      const written=JSON.parse(readFileSync(join(dir,'out','coverage-final.json'),'utf8'));
      expect(written['packages/core/a.ts'].s).toEqual({'1':10});
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

  it('refuses to publish a partial aggregate when a shard is missing',()=>{
    const dir=fixture([1,2,4]);
    try{
      expect(()=>mergeCoverageShards(dir,[1,2,3,4],join(dir,'out.json'))).toThrow(/Missing coverage shards: 3/);
      expect(existsSync(join(dir,'out.json'))).toBe(false);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

  it('fails when no shards exist at all',()=>{
    const dir=fixture([]);
    try{
      expect(()=>mergeCoverageShards(dir,[1],join(dir,'out.json'))).toThrow(/Missing coverage shards|No coverage shards/);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
});
