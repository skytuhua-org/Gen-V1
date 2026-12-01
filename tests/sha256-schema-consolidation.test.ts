import {describe,expect,it} from 'vitest';
import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {Sha256Hex} from '../packages/contracts/hashing.ts';

const exact64HexSchema='regex(/^[a-f0-9]{64}$/)';
const uppercase64='A'.repeat(64);
const lowercase64='a'.repeat(64);

function* sourceFiles(directory:string):Generator<string>{
 for(const entry of readdirSync(directory,{withFileTypes:true})){
  if(entry.name==='node_modules'||entry.name==='.git')continue;
  const path=join(directory,entry.name);
  if(entry.isDirectory())yield* sourceFiles(path);
  else if(/\.[cm]?[jt]sx?$/.test(entry.name))yield path;
 }
}

describe('shared SHA-256 schemas',()=>{
 it('keeps the strict schema lowercase-only',()=>{
  expect(Sha256Hex.safeParse(lowercase64).success).toBe(true);
  expect(Sha256Hex.safeParse(uppercase64).success).toBe(false);
 });

 it('preserves the existing case-insensitive pull-request journal validation behavior',async()=>{
  const {Sha256HexCaseInsensitive}=await import('../packages/contracts/hashing.ts');
  expect(Sha256HexCaseInsensitive?.safeParse(uppercase64).success).toBe(true);
  expect(Sha256HexCaseInsensitive?.safeParse(lowercase64).success).toBe(true);
  expect(Sha256HexCaseInsensitive?.safeParse('g'.repeat(64)).success).toBe(false);
 });

 it('keeps exact duplicate 64-hex schema literals inside the shared module',()=>{
  const offenders:string[]=[];
  for(const root of ['packages','apps']){
   for(const path of sourceFiles(root)){
    const relative=path.replaceAll('\\','/');
    if(relative==='packages/contracts/hashing.ts')continue;
    if(readFileSync(path,'utf8').includes(exact64HexSchema))offenders.push(relative);
   }
  }
  expect(offenders).toEqual([]);
 });

 it('keeps corrected workspace modules on the shared Node hash helper',()=>{
  for(const path of ['packages/workspace/dependency-inventory.ts','packages/workspace/edit-journal.ts']){
   const source=readFileSync(path,'utf8');
   expect(source,path).not.toContain('createHash');
   expect(source,path).toContain('../core/hash.ts');
  }
 });
});
