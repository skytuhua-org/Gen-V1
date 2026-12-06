import {expect,it} from 'vitest';
import {parseLinuxGuardManifestEntries} from '../packages/core/linux-path-guard.ts';
import {parseDockerServerEvidence} from '../packages/core/windows-container-backend.ts';

const entry={path:'/guard/project/file.txt',directory:false,dev:'123',ino:'456',size:12};

it('accepts and freezes canonical Linux guard manifest entries',()=>{
 const parsed=parseLinuxGuardManifestEntries([entry],'/guard',true);
 expect(parsed).toHaveLength(1);
 expect(parsed?.[0]).toEqual(entry);
 expect(Object.isFrozen(parsed)).toBe(true);
 expect(Object.isFrozen(parsed?.[0])).toBe(true);
 expect(parseLinuxGuardManifestEntries([], '/guard', false)).toEqual([]);
});

it('rejects malformed or foreign Linux guard manifest entries',()=>{
 for(const value of [
  [{...entry,foreign:true}], [{...entry,path:''}], [{...entry,path:'relative/file'}], [{...entry,path:'/outside/file'}],
  [{...entry,path:'/guard/../outside'}], [{...entry,path:'/guard/file\0'}], [{...entry,path:'x'.repeat(4097)}],
  [{...entry,directory:'false'}], [{...entry,dev:'12x'}], [{...entry,dev:'1'.repeat(21)}], [{...entry,ino:''}],
  [{...entry,size:-1}], [{...entry,size:1.5}], [{...entry,size:Number.MAX_SAFE_INTEGER+1}],
 ])expect(parseLinuxGuardManifestEntries(value,'/guard',true)).toBeNull();
 expect(parseLinuxGuardManifestEntries([entry],'/guard',false)).toBeNull();
 expect(parseLinuxGuardManifestEntries('not-an-array','/guard',true)).toBeNull();
});

it('accepts canonical Docker server evidence while ignoring unrelated Docker fields',()=>{
 expect(parseDockerServerEvidence({Version:'27.0.0',Os:'windows',Platform:{Name:'Docker Engine'},Components:[]})).toEqual({serverVersion:'27.0.0',osType:'windows'});
 expect(parseDockerServerEvidence({})).toEqual({serverVersion:null,osType:null});
});

it('rejects malformed Docker server evidence before backend admission',()=>{
 for(const value of [{Version:1,Os:'windows'},{Version:'27.0.0',Os:1},{Version:'x'.repeat(201),Os:'windows'},{Version:'27.0.0',Os:'x'.repeat(65)},null,'windows'])
  expect(parseDockerServerEvidence(value)).toEqual({serverVersion:null,osType:null});
});
