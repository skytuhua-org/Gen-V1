import {existsSync,mkdirSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// Coverage shard aggregation (#3731): merge per-shard v8/istanbul coverage
// maps produced from the same source revision. Shards exercise different
// test files against identical sources, so the correct merge keys every
// entry by repo-relative file path, verifies the coverage maps are
// structurally identical, and sums the hit counts. Divergent maps or
// missing shards fail loudly — a partial or corrupted aggregate is worse
// than no aggregate.

interface CoverageFileEntry{
  path?:string;
  statementMap?:unknown;
  fnMap?:unknown;
  branchMap?:unknown;
  s?:Record<string,number>;
  f?:Record<string,number>;
  b?:Record<string,number>;
  inputSourceMap?:unknown;
  [key:string]:unknown;
}
type CoverageMap=Record<string,CoverageFileEntry>;

// Normalize a coverage key to its repo-relative form. CI runners can check
// out under different absolute roots; the include roots (apps/, packages/)
// are stable, so everything before the last root marker is runner layout,
// not identity.
export function normalizeCoverageKey(key:string):string{
  const unix=key.replaceAll('\\','/');
  for(const marker of ['/apps/','/packages/']){
    const index=unix.lastIndexOf(marker);
    if(index>=0)return unix.slice(index+1);
  }
  return unix.replace(/^[A-Za-z]:\//,'').replace(/^\/+/,'');
}

function sumHits(base:Record<string,number>,added:Record<string,number>):Record<string,number>{
  const merged:Record<string,number>={...base};
  for(const [id,count] of Object.entries(added))merged[id]=(merged[id]??0)+count;
  return merged;
}

export function mergeCoverageMaps(maps:CoverageMap[]):CoverageMap{
  const merged:CoverageMap={};
  for(const map of maps){
    for(const [key,entry] of Object.entries(map)){
      const normalized=normalizeCoverageKey(key);
      const existing=merged[normalized];
      if(!existing){
        merged[normalized]={...entry,path:normalized,s:{...entry.s},f:{...entry.f},b:{...entry.b}};
        continue;
      }
      for(const field of ['statementMap','fnMap','branchMap'] as const){
        if(JSON.stringify(existing[field]??null)!==JSON.stringify(entry[field]??null))
          throw Error(`Coverage map mismatch for ${normalized}: ${field} differs between shards; shards must run the same source revision.`);
      }
      existing.s=sumHits(existing.s??{},entry.s??{});
      existing.f=sumHits(existing.f??{},entry.f??{});
      existing.b=sumHits(existing.b??{},entry.b??{});
    }
  }
  return merged;
}

export interface MergeCoverageResult{
  files:number;
  shards:number[];
  missing:number[];
  output:string;
}

export function mergeCoverageShards(directory:string,expectedShards:number[],output:string):MergeCoverageResult{
  const maps:CoverageMap[]=[];
  const present:number[]=[];
  const missing:number[]=[];
  for(const shard of expectedShards){
    // Accept both a plain coverage-shard-<N>/ layout and the per-artifact
    // download layout coverage-shard-<N>-<run>-<attempt>/ produced when the
    // workflow downloads artifacts by pattern.
    let path=resolve(directory,`coverage-shard-${shard}`,`coverage-final.json`);
    if(!existsSync(path)){
      const match=(existsSync(directory)?readdirSync(directory):[]).find(entry=>entry.startsWith(`coverage-shard-${shard}-`)&&existsSync(resolve(directory,entry,'coverage-final.json')));
      if(match)path=resolve(directory,match,'coverage-final.json');
    }
    if(!existsSync(path)){missing.push(shard);continue;}
    present.push(shard);
    maps.push(JSON.parse(readFileSync(path,'utf8')));
  }
  if(missing.length)throw Error(`Missing coverage shards: ${missing.join(', ')} — refusing to publish a partial aggregate as complete.`);
  if(!maps.length)throw Error('No coverage shards found at all.');
  const merged=mergeCoverageMaps(maps);
  mkdirSync(dirname(output),{recursive:true});
  writeFileSync(output,JSON.stringify(merged));
  return {files:Object.keys(merged).length,shards:present,missing,output};
}

export function mergeCoverageMain(args:string[]):number{
  const positional=args.filter(arg=>arg!=='--');
  if(positional.length<1){
    console.error('Usage: tsx scripts/merge-coverage.ts <artifacts-directory> [shard-count] [output]');
    return 1;
  }
  const directory=positional[0]!;
  const count=Number(positional[1]??'4');
  if(!Number.isInteger(count)||count<1){console.error('shard-count must be a positive integer.');return 1;}
  const output=positional[2]??resolve(directory,'coverage-merged','coverage-final.json');
  try{
    const result=mergeCoverageShards(directory,Array.from({length:count},(_,index)=>index+1),output);
    console.log(`Merged ${result.files} files from shards ${result.shards.join(',')} into ${result.output}`);
    return 0;
  }catch(cause){
    console.error(cause instanceof Error?cause.message:cause);
    return 1;
  }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  process.exitCode=mergeCoverageMain(process.argv.slice(2));
}
