import {expect,it} from 'vitest';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

type AuditEvaluation={ok:boolean;reason?:string;counts?:Record<string,number>;advisories?:{id:string}[]};
type AuditInput={status:number;stdout:string;stderr:string}&Record<string,unknown>;
const {evaluateProductionAuditResult}=await import(pathToFileURL(resolve('scripts/check-production-audit.mjs')).href) as {evaluateProductionAuditResult:(result:AuditInput)=>AuditEvaluation};
const counts=(info=0,low=0,moderate=0,high=0,critical=0)=>({info,low,moderate,high,critical});
const report=(vulnerabilities=counts(),advisories:Record<string,unknown>={})=>JSON.stringify({actions:[],advisories,muted:[],metadata:{vulnerabilities,dependencies:1,devDependencies:0,optionalDependencies:0,totalDependencies:1}});
const evaluate=(stdout:string,status=0,extra:Record<string,unknown>={})=>evaluateProductionAuditResult({status,stdout,stderr:'',...extra});

it('passes a strict production audit with no advisories',()=>{
 const result=evaluate(report(),0);
 expect(result.ok).toBe(true);
 expect(result.counts).toEqual(counts());
});

it('passes low and moderate production advisories below the enforced threshold',()=>{
 const result=evaluate(report(counts(2,1,1,0,0)),1);
 expect(result.ok).toBe(true);
 expect(result.counts?.moderate).toBe(1);
});

it('fails high and critical production advisories with exact advisory evidence',()=>{
 const advisories={
  '1111111':{id:1111111,github_advisory_id:'GHSA-high-example',module_name:'example',severity:'high',title:'high example'},
  '2222222':{id:2222222,github_advisory_id:'GHSA-critical-example',module_name:'other',severity:'critical',title:'critical example'},
 };
 const result=evaluate(report(counts(0,0,1,1,1),advisories),1);
 expect(result.ok).toBe(false);
 expect(result.reason).toBe('PRODUCTION_AUDIT_HIGH_CRITICAL');
 expect(result.advisories?.map(item=>item.id)).toEqual(['GHSA-critical-example','GHSA-high-example']);
});

it.each([
 ['malformed JSON','{not json',1],
 ['empty output','',1],
 ['nonzero without advisory evidence',report(),1],
 ['missing vulnerability counts','{}',0],
 ['negative vulnerability counts',report({...counts(),high:-1,low:0,moderate:0,info:0,critical:0}),0],
])('fails closed for %s',(_name,stdout,status)=>{
 const result=evaluate(stdout,status);
 expect(result.ok).toBe(false);
 expect(result.reason).toMatch(/^PRODUCTION_AUDIT_(JSON_INVALID|EXECUTION_FAILED)$/);
});

it('fails closed for spawn errors, timeouts, and signals',()=>{
 for(const extra of [{error:new Error('spawn failed')},{signal:'SIGTERM'}]){
  const result=evaluate(report(),0,extra);
  expect(result.ok).toBe(false);
  expect(result.reason).toBe('PRODUCTION_AUDIT_EXECUTION_FAILED');
 }
});

it('fixture CLI preserves pass and fail behavior',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'production-audit-'));
 try{
  const fixture=join(directory,'audit.json');await writeFile(fixture,report(counts(0,0,1,0,0)));
  const script=resolve('scripts/check-production-audit.mjs');
  const passing=spawnSync(process.execPath,[script,'--fixture',fixture],{encoding:'utf8',env:{...process.env,HARNESS_PRODUCTION_AUDIT_FIXTURE_STATUS:'1'}});
  expect(passing.status,passing.stderr+passing.stdout).toBe(0);
  expect(passing.stdout).toContain('Production audit passed');
  const failingReport=report(counts(0,0,0,1,0),{'1':{id:1,module_name:'example',severity:'high',title:'high example'}});
  await writeFile(fixture,failingReport);
  const failing=spawnSync(process.execPath,[script,'--fixture',fixture],{encoding:'utf8',env:{...process.env,HARNESS_PRODUCTION_AUDIT_FIXTURE_STATUS:'1'}});
  expect(failing.status).toBe(1);
  expect(failing.stderr).toContain('high/critical advisories');
 }finally{await rm(directory,{recursive:true,force:true});}
});

it('wires the strict audit into the package script and non-continue-on-error Windows checks',()=>{
 const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')) as {scripts:Record<string,string>};
 expect(pkg.scripts['audit:supply-chain']).toBe('node scripts/check-production-audit.mjs');
 const workflow=readFileSync(new URL('../.github/workflows/ci.yml',import.meta.url),'utf8').replaceAll('\r\n','\n');
 const checks=workflow.split(/^  checks:\n/m)[1]?.split(/^  \S/m)[0]??'';
 const step=checks.split(/^      - name:/m).find(block=>block.includes('pnpm audit:supply-chain'));
 expect(step).toBeDefined();
 expect(step).toContain("steps.setup.outcome == 'success'");
 expect(step).not.toMatch(/continue-on-error|always\(\)/);
 expect(checks.indexOf('id: setup')).toBeLessThan(checks.indexOf('pnpm audit:supply-chain'));
});
