import {expect,it} from 'vitest';
import {syncCursorV1Schema} from '../packages/contracts/paired-device.ts';
import {parseResearchCursorPayload} from '../packages/research/repository.ts';

const hash=(letter:string)=>letter.repeat(64);

it('accepts canonical research cursor payloads and rejects malformed or foreign evidence',()=>{
 const binding=hash('d'),after=hash('e')+':source-1';
 expect(parseResearchCursorPayload({binding,after})).toEqual({binding,after});
 for(const value of [{binding,after,foreign:true},{binding:'bad',after},{binding,after:'bad'},{binding,after:2},null])
  expect(parseResearchCursorPayload(value)).toBeNull();
});

it('validates the exact sync cursor schema before key lookup or arithmetic',()=>{
 const cursor={owner:'grant-1',deviceGrantGeneration:1,filterDigest:hash('f'),schemaVersion:1,snapshotUpperSeq:10,afterSeq:4,keyId:'0123456789abcdef'};
 expect(syncCursorV1Schema.safeParse(cursor).success).toBe(true);
 for(const value of [
  {...cursor,foreign:true},{...cursor,owner:''},{...cursor,owner:'x'.repeat(201)},{...cursor,deviceGrantGeneration:0},
  {...cursor,deviceGrantGeneration:Number.MAX_SAFE_INTEGER+1},{...cursor,filterDigest:'bad'},
  {...cursor,schemaVersion:1.5},{...cursor,schemaVersion:Number.MAX_SAFE_INTEGER+1},
  {...cursor,snapshotUpperSeq:-1},{...cursor,snapshotUpperSeq:Number.MAX_SAFE_INTEGER+1},
  {...cursor,afterSeq:1.5},{...cursor,afterSeq:Number.MAX_SAFE_INTEGER+1},
  {...cursor,keyId:''},{...cursor,keyId:'0123456789abcdef00'},{...cursor,keyId:'0123456789abcdeG'},
 ])expect(syncCursorV1Schema.safeParse(value).success).toBe(false);
});
