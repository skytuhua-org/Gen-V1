import {describe,expect,it} from 'vitest';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const script=fileURLToPath(new URL('../scripts/verify-authenticode-publisher.ps1',import.meta.url));
const workflow=readFileSync(new URL('../.github/workflows/release.yml',import.meta.url),'utf8');
const powershell=process.platform==='win32'?join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe'):'powershell';
const verify=(subject:string,publisher:string)=>{
 return spawnSync(powershell,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,'-Subject',subject,'-ExpectedPublisher',publisher,'-ArtifactName','fixture.exe'],{encoding:'utf8',windowsHide:true,timeout:30000});
};

describe.runIf(process.platform==='win32')('Authenticode publisher validation (issue #3775 T07)',()=>{
 it('matches only the exact certificate CN value',()=>{
  expect(verify('CN=Example Org,O=Example','Example Org').status).toBe(0);
  expect(verify('CN="Example Org, LLC",O=Example','Example Org, LLC').status).toBe(0);
  expect(verify('CN="Example ""Org""",O=Example','Example "Org"').status).toBe(0);
 });
 it('rejects substring, suffix, and organization-only publisher matches',()=>{
  for(const [subject,publisher] of [
   ['CN=Example Org Extra,O=Example','Example Org'],
   ['CN=Example Org,O=Example','Example'],
   ['CN=Other Name,O=Example Org','Example Org'],
  ]){
   const result=verify(subject,publisher);
   expect(result.status,result.stderr+result.stdout).not.toBe(0);
   expect(result.stderr+result.stdout).toContain('Certificate publisher mismatch');
  }
 });
 it('fails closed for empty or whitespace signed publisher configuration',()=>{
  for(const publisher of ['',' ',' \t ']){
   const result=verify('CN=Example Org,O=Example',publisher);
   expect(result.status,result.stderr+result.stdout).not.toBe(0);
   expect(result.stderr+result.stdout).toContain('HARNESS_WINDOWS_PUBLISHER_NAME must be configured');
  }
 });
 it('rejects malformed or ambiguous certificate CN structure',()=>{
  for(const subject of ['O=Example','CN=One,CN=One,O=Example','CN="Unterminated,O=Example']){
   const result=verify(subject,'One');
   expect(result.status,result.stderr+result.stdout).not.toBe(0);
  }
 });
});

describe('Authenticode publisher release workflow contract (issue #3775 T07)',()=>{
 it('keeps the unsigned-preview branch before publisher validation and removes substring matching',()=>{
  const start=workflow.indexOf('- name: Verify Authenticode signatures and feed checksums');
  expect(start).toBeGreaterThanOrEqual(0);
  const region=workflow.slice(start);
  expect(region.indexOf("unsigned-preview")).toBeLessThan(region.indexOf('verify-authenticode-publisher.ps1'));
  expect(region).not.toContain(".Subject.Contains('CN='");
  expect(region).toContain('-ExpectedPublisher $env:HARNESS_WINDOWS_PUBLISHER_NAME');
 });
});
