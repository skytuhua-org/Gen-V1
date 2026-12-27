import {expect,it} from 'vitest';
import {syncCursorV1Schema} from '../packages/contracts/paired-device.ts';

const hash=(letter:string)=>letter.repeat(64);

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
