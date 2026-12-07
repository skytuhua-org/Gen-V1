import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {parsePackageVersion} from '../apps/server/package-metadata.ts';
import {validGenVersion} from '../packages/plugins/installation.ts';
import {parsePathGuardManifestResponse} from '../packages/core/file-access.ts';

const entry={path:'C:\work\file.txt',directory:false,dev:'123',ino:'456',size:12};
const response=(entries:unknown[]=[entry])=>({id:'request-1',entries});

it('accepts the canonical package metadata version',()=>{
 const metadata=JSON.parse(readFileSync('package.json','utf8')) as {version:string};
 expect(parsePackageVersion(metadata)).toBe(metadata.version);
 expect(parsePackageVersion({version:'1.2.3-rc.1+build.5',extra:true})).toBe('1.2.3-rc.1+build.5');
});

it('rejects malformed package metadata versions before plugin compatibility decisions',()=>{
 for(const value of [{version:''},{version:'0.6'},{version:'not-a-version'},{version:'01.2.3'},{version:'1.2.3-rc..1'},{version:'1.2.3-rc.01'},{version:'1.2.3+build..1'},{version:'1.2.3+'},{version:'0'.repeat(101)+'.0.0'},{version:'9007199254740992.0.0'},{version:'v1.2.3'},{version:' 1.2.3'},{version:'1.2.3 '},{},null,'0.6.5'])
  expect(()=>parsePackageVersion(value)).toThrowError(expect.objectContaining({code:'PACKAGE_METADATA_INVALID'}));
});


it('preserves established plug-in consumer semver acceptance outside package metadata',()=>{
 for(const version of ['v1.2.3',' 1.2.3','1.2.3 ']) expect(validGenVersion(version)).toBe(true);
});

it('accepts and freezes a canonical native guard manifest response',()=>{
 const parsed=parsePathGuardManifestResponse(response(),'request-1',1);
 expect(parsed).toHaveLength(1);
 expect(parsed?.[0]).toEqual(entry);
 expect(Object.isFrozen(parsed)).toBe(true);
 expect(Object.isFrozen(parsed?.[0])).toBe(true);
});

it('rejects foreign or mismatched native guard manifest envelopes',()=>{
 expect(parsePathGuardManifestResponse({...response(),foreign:true},'request-1',1)).toBeNull();
 expect(parsePathGuardManifestResponse(response(),'request-2',1)).toBeNull();
 expect(parsePathGuardManifestResponse({id:1,entries:[entry]},'request-1',1)).toBeNull();
 expect(parsePathGuardManifestResponse(response(),'request-1',0)).toBeNull();
});

it('rejects malformed native guard manifest entries before custody interpretation',()=>{
 for(const replacement of [
  {...entry,foreign:true},{...entry,path:''},{...entry,path:'x'.repeat(32769)},{...entry,directory:'false'},
  {...entry,dev:'12x'},{...entry,dev:'1'.repeat(21)},{...entry,ino:''},{...entry,size:-1},{...entry,size:1.5},{...entry,size:Number.MAX_SAFE_INTEGER+1},
 ])expect(parsePathGuardManifestResponse(response([replacement]),'request-1',1)).toBeNull();
});
