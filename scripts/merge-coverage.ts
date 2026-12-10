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

type HitMap=Record<string,number>;
type BranchHitMap=Record<string,number|number[]>;
interface CoverageFileEntry{
  path?:string;
  statementMap?:Record<string,unknown>;
  fnMap?:Record<string,unknown>;
  branchMap?:Record<string,unknown>;
  s?:HitMap;
  f?:HitMap;
  b?:BranchHitMap;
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

function sumHits(base:HitMap,added:HitMap):HitMap{
  const merged:HitMap={...base};
  for(const [id,count] of Object.entries(added))merged[id]=(merged[id]??0)+count;
  return merged;
}

function copyBranchHits(hits:BranchHitMap|undefined):BranchHitMap{
  return Object.fromEntries(Object.entries(hits??{}).map(([id,count])=>[id,Array.isArray(count)?[...count]:count]));
}

function sumBranchHits(base:BranchHitMap,added:BranchHitMap,file:string):BranchHitMap{
  const merged=copyBranchHits(base);
  for(const [id,count] of Object.entries(added)){
    const existing=merged[id];
    if(existing===undefined){merged[id]=Array.isArray(count)?[...count]:count;continue;}
    if(Array.isArray(existing)&&Array.isArray(count)){
      if(existing.length!==count.length)throw Error(`Coverage branch hit mismatch for ${file}: branch ${id} has ${existing.length} hits in one shard and ${count.length} in another.`);
      merged[id]=existing.map((hits,index)=>hits+(count[index]??0));
      continue;
    }
    if(typeof existing==='number'&&typeof count==='number'){merged[id]=existing+count;continue;}
    throw Error(`Coverage branch hit mismatch for ${file}: branch ${id} mixes scalar and per-location hit arrays.`);
  }
  return merged;
}

export function mergeCoverageMaps(maps:CoverageMap[]):CoverageMap{
  const merged:CoverageMap={};
  for(const map of maps){
    for(const [key,entry] of Object.entries(map)){
      const normalized=normalizeCoverageKey(key);
      const existing=merged[normalized];
      if(!existing){
        merged[normalized]={...entry,path:normalized,s:{...entry.s},f:{...entry.f},b:copyBranchHits(entry.b)};
        continue;
      }
      for(const field of ['statementMap','fnMap','branchMap'] as const){
        if(JSON.stringify(existing[field]??null)!==JSON.stringify(entry[field]??null))
          throw Error(`Coverage map mismatch for ${normalized}: ${field} differs between shards; shards must run the same source revision.`);
      }
      existing.s=sumHits(existing.s??{},entry.s??{});
      existing.f=sumHits(existing.f??{},entry.f??{});
      existing.b=sumBranchHits(existing.b??{},entry.b??{},normalized);
    }
  }
  return merged;
}

export interface CoverageMetric{
  covered:number;
  total:number;
  pct:number;
}

export interface CoverageScopeSummary{
  files:number;
  statements:CoverageMetric;
  functions:CoverageMetric;
  branches:CoverageMetric;
}

function metric(covered:number,total:number):CoverageMetric{
  return {covered,total,pct:total?Math.round((covered/total)*10000)/100:100};
}

function coveredScalarHits(entry:CoverageFileEntry,mapField:'statementMap'|'fnMap',hitField:'s'|'f'):{covered:number;total:number}{
  const locations=Object.keys(entry[mapField]??{});
  const hits=entry[hitField]??{};
  return {covered:locations.filter(id=>(hits[id]??0)>0).length,total:locations.length};
}

function branchLocationCount(branch:unknown):number{
  if(branch&&typeof branch==='object'){
    const locations=(branch as {locations?:unknown}).locations;
    if(Array.isArray(locations))return locations.length;
  }
  return 1;
}

export function summarizeCoverageMap(map:CoverageMap,includePrefixes:string[]=[]):CoverageScopeSummary{
  const entries=Object.entries(map).filter(([path])=>includePrefixes.length===0||includePrefixes.some(prefix=>path.startsWith(prefix)));
  let statementsCovered=0,statementsTotal=0,functionsCovered=0,functionsTotal=0,branchesCovered=0,branchesTotal=0;
  for(const [,entry] of entries){
    const statements=coveredScalarHits(entry,'statementMap','s');
    statementsCovered+=statements.covered;statementsTotal+=statements.total;
    const functions=coveredScalarHits(entry,'fnMap','f');
    functionsCovered+=functions.covered;functionsTotal+=functions.total;
    for(const [id,branch] of Object.entries(entry.branchMap??{})){
      const hits=entry.b?.[id];
      if(Array.isArray(hits)){
        branchesTotal+=hits.length;
        branchesCovered+=hits.filter(count=>count>0).length;
      }else{
        branchesTotal+=branchLocationCount(branch);
        branchesCovered+=typeof hits==='number'&&hits>0?1:0;
      }
    }
  }
  return {files:entries.length,statements:metric(statementsCovered,statementsTotal),functions:metric(functionsCovered,functionsTotal),branches:metric(branchesCovered,branchesTotal)};
}

interface CoverageThresholdScope{
  include?:string[];
  thresholds?:{statements?:number;functions?:number;branches?:number};
}
interface CoverageThresholdConfig{
  scopes?:Record<string,CoverageThresholdScope>;
}

export function coverageThresholdViolations(summary:CoverageScopeSummary,thresholds:{statements?:number;functions?:number;branches?:number},scopeName:string):string[]{
  const violations:string[]=[];
  if(summary.files===0)violations.push(`${scopeName} coverage scope is absent from merged coverage (0 files)`);
  for(const key of ['statements','functions','branches'] as const){
    const minimum=thresholds[key];
    if(minimum===undefined)continue;
    const metric=summary[key];
    if(metric.total===0){
      violations.push(`${scopeName} ${key} coverage is unavailable in merged coverage (0 measurable atoms)`);
      continue;
    }
    const actualRatio=(metric.covered/metric.total)*100;
    if(actualRatio+1e-9<minimum)violations.push(`${scopeName} ${key} coverage ${metric.pct}% is below the ${minimum}% threshold (${metric.covered}/${metric.total})`);
  }
  return violations;
}

export interface MergeCoverageResult{
  files:number;
  shards:number[];
  missing:number[];
  output:string;
  summaryOutput:string;
}

export interface MergeCoverageOptions{
  summaryOutput?:string;
  thresholdsPath?:string;
}

export function mergeCoverageShards(directory:string,expectedShards:number[],output:string,options:MergeCoverageOptions={}):MergeCoverageResult{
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
  const summaryOutput=options.summaryOutput??resolve(dirname(output),'coverage-summary.json');
  const overall=summarizeCoverageMap(merged);
  const scopes:Record<string,CoverageScopeSummary&{include:string[];thresholds:{statements?:number;functions?:number;branches?:number}}> = {};
  const violations:string[]=[];
  const thresholdsPath=options.thresholdsPath??resolve(dirname(fileURLToPath(import.meta.url)),'coverage-thresholds.json');
  if(existsSync(thresholdsPath)){
    const config=JSON.parse(readFileSync(thresholdsPath,'utf8')) as CoverageThresholdConfig;
    for(const [name,scope] of Object.entries(config.scopes??{})){
      const include=scope.include??[];
      const scoped=summarizeCoverageMap(merged,include);
      const thresholds=scope.thresholds??{};
      scopes[name]={...scoped,include,thresholds};
      violations.push(...coverageThresholdViolations(scoped,thresholds,name));
    }
  }
  writeFileSync(summaryOutput,JSON.stringify({files:overall.files,overall,scopes},null,2));
  if(violations.length)throw Error(`Coverage threshold failure: ${violations.join('; ')}`);
  return {files:Object.keys(merged).length,shards:present,missing,output,summaryOutput};
}

export function mergeCoverageMain(args:string[]):number{
  const positional:string[]=[];
  let summaryOutput:string|undefined;
  let thresholdsPath:string|undefined;
  for(const arg of args){
    if(arg==='--')continue;
    if(arg.startsWith('--summary=')){summaryOutput=arg.slice('--summary='.length);continue;}
    if(arg.startsWith('--thresholds=')){thresholdsPath=arg.slice('--thresholds='.length);continue;}
    positional.push(arg);
  }
  if(positional.length<1){
    console.error('Usage: tsx scripts/merge-coverage.ts <artifacts-directory> [shard-count] [output] [--summary=<summary-output>] [--thresholds=<config>]');
    return 1;
  }
  const directory=positional[0]!;
  const count=Number(positional[1]??'4');
  if(!Number.isInteger(count)||count<1){console.error('shard-count must be a positive integer.');return 1;}
  const output=positional[2]??resolve(directory,'coverage-merged','coverage-final.json');
  try{
    const result=mergeCoverageShards(directory,Array.from({length:count},(_,index)=>index+1),output,{summaryOutput,thresholdsPath});
    console.log(`Merged ${result.files} files from shards ${result.shards.join(',')} into ${result.output}; summary written to ${result.summaryOutput}`);
    return 0;
  }catch(cause){
    console.error(cause instanceof Error?cause.message:cause);
    return 1;
  }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  process.exitCode=mergeCoverageMain(process.argv.slice(2));
}
