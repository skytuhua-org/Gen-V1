import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {describe,expect,it} from 'vitest';

// The contracts layer is the shared schema/type vocabulary every other layer
// consumes. It must stay a leaf: importing storage, plugins or the desktop
// contract implementation from inside contracts would close an import cycle
// and couple the vocabulary to one consumer's internals (#3786 T06).
const FORBIDDEN=/(?:from|import)\s*\(?\s*['"][^'"]*(?:storage|plugins\/contracts|desktop-contract)/;

function contractSources(dir:string):string[]{
 const out:string[]=[];
 for(const entry of readdirSync(dir,{withFileTypes:true})){
  const path=join(dir,entry.name);
  if(entry.isDirectory())out.push(...contractSources(path));
  else if(entry.name.endsWith('.ts')&&!entry.name.endsWith('.d.ts'))out.push(path);
 }
 return out;
}

describe('contracts layer stays a leaf',()=>{
 it('no contracts source imports storage, plugins or desktop-contract implementations',()=>{
  const violations:string[]=[];
  for(const file of contractSources('packages/contracts')){
   const src=readFileSync(file,'utf8');
   for(const[lineIndex,line]of src.split('\n').entries()){
    if(FORBIDDEN.test(line))violations.push(`${file}:${lineIndex+1}: ${line.trim()}`);
   }
  }
  expect(violations,'forbidden cross-layer imports in packages/contracts').toEqual([]);
 });

 it('scanning detects a planted forbidden import (negative control for the scanner itself)',()=>{
  expect(FORBIDDEN.test("import {store} from '../storage/store.ts';")).toBe(true);
  expect(FORBIDDEN.test("import {x} from '../plugins/contracts.ts';")).toBe(true);
  expect(FORBIDDEN.test("import {y} from '../desktop-contract/index.ts';")).toBe(true);
  expect(FORBIDDEN.test("import {digest} from './digest.ts';")).toBe(false);
  expect(FORBIDDEN.test("import {z} from 'zod';")).toBe(false);
 });
});
