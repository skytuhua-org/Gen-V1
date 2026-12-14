import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';

const manifest=JSON.parse(readFileSync('package.json','utf8')) as {
 pnpm?:{overrides?:Record<string,string>};
};
const overrides=manifest.pnpm?.overrides??{};

// Dead selectors matched nothing in the live dependency graph when they were
// removed under #3786 T01: re-resolution (`pnpm install --lockfile-only`)
// produced zero version-set change. Reintroducing them re-adds non-functional
// noise that masquerades as a mitigation; see docs/dependency-overrides.md.
it('does not reintroduce the dead get-uri@8.0.1 selector',()=>{
 expect(overrides).not.toHaveProperty('get-uri@8.0.1>basic-ftp');
});

it('does not reintroduce the dead undici@8.10.2 selector',()=>{
 expect(overrides).not.toHaveProperty('undici@8.10.2');
});

// Patched floors for the advisories the overrides exist to cover. The floor
// value is the minimum accepted target; raising the target further is fine,
// lowering or dropping it re-opens the advisory.
const floors:Array<{selector:string;minimum:string;advisory:string}>=[
 {selector:'fast-xml-parser',minimum:'5.12.1',advisory:'entity-expansion/XML-injection class fixes'},
 {selector:'glob@13.0.6',minimum:'14.0.6',advisory:'glob 13.x line patch floor'},
 {selector:'minimatch@9.0.9',minimum:'11.0.10',advisory:'minimatch ReDoS class'},
 {selector:'minimatch@10.2.6',minimum:'11.0.10',advisory:'minimatch ReDoS class'},
 {selector:'minimatch@11.0.9',minimum:'11.0.10',advisory:'minimatch ReDoS class'},
 {selector:'engine.io-client>ws',minimum:'8.23.1',advisory:'ws resource-consumption class'},
 {selector:'cross-spawn@^7.0.0',minimum:'7.1.2',advisory:'CVE-2024-21538 cross-spawn ReDoS'},
];

const parse=(version:string)=>version.split('.').map(part=>Number.parseInt(part,10));
const atLeast=(actual:string,minimum:string)=>{
 const a=parse(actual);const m=parse(minimum);
 for(let index=0;index<m.length;index+=1){
  if((a[index]??0)>m[index])return true;
  if((a[index]??0)<m[index])return false;
 }
 return true;
};

for(const {selector,minimum,advisory} of floors){
 it(`keeps the ${selector} floor at or above ${minimum} (${advisory})`,()=>{
  const target=overrides[selector];
  expect(target,`${selector} override missing`).toBeDefined();
  expect(atLeast(target!,minimum),`${selector} floor ${target} is below ${minimum}`).toBe(true);
 });
}

// Every remaining selector must be exact-keyed documentation-worthy: docs
// must mention each override so the inventory cannot drift silently.
it('documents every override in docs/dependency-overrides.md',()=>{
 const docs=readFileSync('docs/dependency-overrides.md','utf8');
 for(const selector of Object.keys(overrides)){
  expect(docs,`${selector} undocumented`).toContain(selector);
 }
});
