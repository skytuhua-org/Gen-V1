import {describe,expect,it} from 'vitest';
import {canonicalJson,canonicalJsonSha256Hex,rawJsonSha256Hex,sha256Hex} from '../packages/core/hash.ts';
import {digest} from '../packages/contracts/digest.ts';

describe('explicit JSON digest semantics',()=>{
 it('canonical digests are stable under key reordering',()=>{
  const a={one:1,two:{alpha:'a',beta:'b'},list:[1,2]};
  const b={list:[1,2],two:{beta:'b',alpha:'a'},one:1};
  expect(canonicalJsonSha256Hex(a)).toBe(canonicalJsonSha256Hex(b));
  expect(canonicalJson(a)).toBe(canonicalJson(b));
 });

 it('canonical digest matches the contracts leaf digest exactly',()=>{
  const value={kind:'probe',nested:{z:1,a:[true,null,'x']}};
  expect(canonicalJsonSha256Hex(value)).toBe(digest(value));
 });

 it('raw digests differ under key reordering',()=>{
  const a={one:1,two:2};
  const b={two:2,one:1};
  expect(rawJsonSha256Hex(a)).not.toBe(rawJsonSha256Hex(b));
 });

 it('array order is significant in canonical digests (negative)',()=>{
  expect(canonicalJsonSha256Hex({list:[1,2]})).not.toBe(canonicalJsonSha256Hex({list:[2,1]}));
 });

 it('rawJsonSha256Hex matches sha256Hex of the raw serialization',()=>{
  const value={insertion:'order',kept:1};
  expect(rawJsonSha256Hex(value)).toBe(sha256Hex(JSON.stringify(value)));
 });
});
