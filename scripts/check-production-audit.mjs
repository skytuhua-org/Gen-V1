#!/usr/bin/env node
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

export const PRODUCTION_AUDIT_TIMEOUT_MS=120_000;
const SEVERITIES=['info','low','moderate','high','critical'];

const failure=(reason,message,details={})=>({ok:false,reason,message,...details});

function integerCounts(value){
 if(typeof value!=='object'||value===null||Array.isArray(value))return null;
 const counts={};
 for(const severity of SEVERITIES){
  const count=value[severity];
  if(!Number.isSafeInteger(count)||count<0)return null;
  counts[severity]=count;
 }
 return counts;
}

function advisorySummaries(report){
 const result=[];
 const advisories=report.advisories;
 if(typeof advisories==='object'&&advisories!==null&&!Array.isArray(advisories)){
  for(const [key,advisory] of Object.entries(advisories)){
   if(typeof advisory!=='object'||advisory===null)continue;
   const severity=advisory.severity;
   if(severity!=='high'&&severity!=='critical')continue;
   result.push({id:String(advisory.github_advisory_id??advisory.npm_advisory_id??advisory.id??key),module:String(advisory.module_name??'unknown'),severity,title:String(advisory.title??'')});
  }
 }
 return result.sort((a,b)=>a.id.localeCompare(b.id));
}

export function evaluateProductionAuditResult(result){
 if(result.error)return failure('PRODUCTION_AUDIT_EXECUTION_FAILED','Production audit could not execute: '+result.error.message);
 if(result.signal)return failure('PRODUCTION_AUDIT_EXECUTION_FAILED','Production audit terminated by signal '+result.signal+'.');
 if(typeof result.stdout!=='string'||result.stdout.trim().length===0)return failure('PRODUCTION_AUDIT_EXECUTION_FAILED','Production audit produced no JSON report.');
 let report;
 try{report=JSON.parse(result.stdout);}catch(error){return failure('PRODUCTION_AUDIT_JSON_INVALID','Production audit produced malformed JSON.',{cause:error instanceof Error?error.message:String(error)});}
 if(typeof report!=='object'||report===null||Array.isArray(report))return failure('PRODUCTION_AUDIT_JSON_INVALID','Production audit JSON is not an object.');
 const counts=integerCounts(report.metadata?.vulnerabilities);
 if(!counts)return failure('PRODUCTION_AUDIT_JSON_INVALID','Production audit JSON does not contain valid vulnerability counts.');
 const total=SEVERITIES.reduce((sum,severity)=>sum+counts[severity],0);
 if(result.status!==0&&total===0)return failure('PRODUCTION_AUDIT_EXECUTION_FAILED','Production audit failed without reporting any advisory evidence.',{stderr:typeof result.stderr==='string'?result.stderr.trim():''});
 if(counts.high+counts.critical>0){
  return failure('PRODUCTION_AUDIT_HIGH_CRITICAL','Production audit reports high/critical advisories.',{counts,advisories:advisorySummaries(report)});
 }
 return {ok:true,counts,status:result.status,advisories:[]};
}

export function runProductionAudit(){
 const windows=process.platform==='win32';
 return spawnSync(windows?'cmd.exe':'pnpm',windows?['/d','/s','/c','pnpm audit --prod --json']:['audit','--prod','--json'],{encoding:'utf8',timeout:PRODUCTION_AUDIT_TIMEOUT_MS,maxBuffer:16*1024*1024});
}

function printResult(evaluation){
 if(evaluation.ok){
  console.log('Production audit passed: no high/critical advisories ('+SEVERITIES.map(severity=>severity+':'+evaluation.counts[severity]).join(', ')+').');
  return;
 }
 console.error(evaluation.message);
 if(evaluation.cause)console.error(evaluation.cause);
 if(evaluation.stderr)console.error(evaluation.stderr);
 if(evaluation.counts)console.error('Counts: '+SEVERITIES.map(severity=>severity+':'+evaluation.counts[severity]).join(', '));
 for(const advisory of evaluation.advisories??[])console.error(advisory.severity+' '+advisory.id+' '+advisory.module+(advisory.title?' — '+advisory.title:''));
}

export function main(argv=process.argv.slice(2)){
 let result;
 if(argv[0]==='--fixture'&&typeof argv[1]==='string'&&argv.length===2){
  result={status:Number(process.env.HARNESS_PRODUCTION_AUDIT_FIXTURE_STATUS??0),stdout:readFileSync(argv[1],'utf8'),stderr:''};
 }else if(argv.length===0){
  result=runProductionAudit();
 }else{
  console.error('Usage: node scripts/check-production-audit.mjs [--fixture audit-report.json]');
  return 2;
 }
 const evaluation=evaluateProductionAuditResult(result);
 printResult(evaluation);
 return evaluation.ok?0:1;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)process.exitCode=main();
