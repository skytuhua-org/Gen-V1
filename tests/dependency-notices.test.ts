import {describe,expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {DEPENDENCY_NOTICES} from '../apps/web/src/dependency-notices.ts';

const root=(path:string)=>new URL(`../${path}`,import.meta.url);
const read=(path:string)=>readFileSync(root(path),'utf8');
const rootPackage=JSON.parse(read('package.json')) as {dependencies?:Record<string,string>,devDependencies?:Record<string,string>};
const directPins={...rootPackage.dependencies,...rootPackage.devDependencies};
// Non-direct packages whose notice version legitimately differs from any direct pin:
// @cursor/sdk-win32-x64 is a transitive native payload of @cursor/sdk, and @json-render/core
// is a transitive runtime of @json-render/react; both are compared against their installed
// manifests when present instead of the root direct-pin list.
const NON_DIRECT_ALLOWLIST=new Set(['@cursor/sdk-win32-x64','@json-render/core']);

describe('dependency notices version guard (issue #3787 T05)',()=>{
 it('contains no duplicate package entries',()=>{
  const names=DEPENDENCY_NOTICES.map(([name])=>name);
  expect(new Set(names).size).toBe(names.length);
 });
 it('matches the exact direct dependency pins in package.json',()=>{
  for(const [name,version] of DEPENDENCY_NOTICES){
   if(NON_DIRECT_ALLOWLIST.has(name))continue;
   const pin=directPins[name];
   expect(pin,`${name} must be a direct dependency pin or in the explicit non-direct allowlist`).toBeDefined();
   expect(version,`${name} notice version must exactly equal the package.json pin`).toBe(pin);
  }
 });
 it('compares allowlisted non-direct entries against installed manifests when present',async()=>{
  const {existsSync}=await import('node:fs');
  for(const name of NON_DIRECT_ALLOWLIST){
   const entry=DEPENDENCY_NOTICES.find(([n])=>n===name);
   expect(entry,`${name} must remain in the notices list`).toBeDefined();
   const manifestPath=`node_modules/${name}/package.json`;
   if(!existsSync(root(manifestPath)))continue;
   const installed=(JSON.parse(read(manifestPath)) as {version:string}).version;
   expect(entry![1],`${name} notice version must equal the installed manifest version`).toBe(installed);
  }
 });
 it('keeps mysql2 notice prose at the pinned version',()=>{
  const notices=read('THIRD_PARTY_NOTICES.md');
  expect(notices).toContain('mysql2` 3.24.6');
  expect(notices).not.toContain('mysql2` 3.15.3');
  expect(directPins['mysql2']).toBe('3.24.6');
 });
});
