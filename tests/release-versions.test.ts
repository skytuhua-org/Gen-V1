import {mkdtempSync,rmSync,writeFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,describe,expect,it} from 'vitest';
import {requiredElectronVersion,rootPackageVersion} from '../scripts/release-versions.ts';

const cleanups:(()=>void)[]=[];
afterEach(()=>{for(const cleanup of cleanups.splice(0))cleanup();});

function rootWithManifest(manifest:unknown):string{
 const root=mkdtempSync(join(tmpdir(),'release-versions-'));
 cleanups.push(()=>rmSync(root,{recursive:true,force:true}));
 mkdirSync(root,{recursive:true});
 writeFileSync(join(root,'package.json'),typeof manifest==='string'?manifest:JSON.stringify(manifest));
 return root;
}

describe('rootPackageVersion',()=>{
 it('reads the repository root version by default',()=>{
  expect(rootPackageVersion()).toMatch(/^\d+\.\d+\.\d+/);
 });

 it('returns an exact version from a fixture manifest',()=>{
  expect(rootPackageVersion(rootWithManifest({version:'0.6.5'}))).toBe('0.6.5');
 });

 it('accepts prerelease and build suffixes but rejects incomplete versions',()=>{
  expect(rootPackageVersion(rootWithManifest({version:'1.2.3-rc.1+build.5'}))).toBe('1.2.3-rc.1+build.5');
  expect(()=>rootPackageVersion(rootWithManifest({version:'1.2'}))).toThrow(/exact semver/);
 });

 it('fails closed on a missing, malformed or version-less manifest',()=>{
  expect(()=>rootPackageVersion(rootWithManifest({name:'no-version'}))).toThrow(/exact semver/);
  expect(()=>rootPackageVersion(rootWithManifest('not json'))).toThrow(/not valid JSON/);
  expect(()=>rootPackageVersion(join(tmpdir(),'definitely-missing-release-versions-root'))).toThrow(/could not be read/);
 });
});

describe('requiredElectronVersion',()=>{
 it('reads the exact pinned Electron version of the repository by default',()=>{
  expect(requiredElectronVersion()).toMatch(/^\d+\.\d+\.\d+$/);
 });

 it('rejects ranged or missing Electron dependency entries',()=>{
  expect(()=>requiredElectronVersion(rootWithManifest({version:'1.0.0',devDependencies:{electron:'^45.6.1'}}))).toThrow(/exact full version/);
  expect(()=>requiredElectronVersion(rootWithManifest({version:'1.0.0',devDependencies:{}}))).toThrow();
 });
});
