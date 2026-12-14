import {describe,expect,it} from 'vitest';
import {normalizeDotNetImage} from '../packages/core/dotnet-normalize.ts';

function peFixture(){
 const image=Buffer.alloc(0x400);
 const pe=0x80,optionalSize=0xf0,optional=pe+24,table=optional+optionalSize;
 image.writeUInt32LE(pe,0x3c);
 image.writeUInt32LE(0x4550,pe);
 image.writeUInt16LE(1,pe+6);
 image.writeUInt16LE(optionalSize,pe+20);
 image.writeUInt16LE(0x20b,optional);
 image.writeUInt32LE(123456,pe+8);
 image.writeUInt32LE(654321,optional+64);
 const directoryOffset=(index:number)=>optional+112+index*8;
 image.writeUInt32LE(0x1000,directoryOffset(14));
 image.writeUInt32LE(0x48,directoryOffset(14)+4);
 image.writeUInt32LE(0x200,table+8);
 image.writeUInt32LE(0x1000,table+12);
 image.writeUInt32LE(0x200,table+16);
 image.writeUInt32LE(0x200,table+20);
 const cli=0x200,metadata=0x210,metadataSize=0x100;
 image.writeUInt32LE(0x1010,cli+8);
 image.writeUInt32LE(metadataSize,cli+12);
 image.writeUInt32LE(0x424a5342,metadata);
 image.writeUInt32LE(4,metadata+12);
 const streamCount=metadata+16+4+2;
 image.writeUInt16LE(1,streamCount);
 const streamHeader=streamCount+2,streamName=streamHeader+8,guid=metadata+0x40;
 image.writeUInt32LE(0x40,streamHeader);
 image.writeUInt32LE(16,streamHeader+4);
 image.write('#GUID\0',streamName,'ascii');
 for(let index=0;index<16;index++)image[guid+index]=index+1;
 return{image,pe,optional,table,cli,streamName,guid};
}

describe('bounded .NET PE normalization',()=>{
 it('normalizes a valid synthetic PE image timestamp, checksum and MVID',()=>{
  const {image,pe,optional,guid}=peFixture(),mvid=Buffer.alloc(16,7);
  const normalized=normalizeDotNetImage(image,mvid);
  expect(normalized.readUInt32LE(pe+8)).toBe(0);
  expect(normalized.readUInt32LE(optional+64)).toBe(0);
  expect(normalized.subarray(guid,guid+16)).toEqual(mvid);
  expect(image.subarray(guid,guid+16)).not.toEqual(mvid);
 });

 it('rejects a truncated PE quickly',()=>{
  const {image}=peFixture();
  expect(()=>normalizeDotNetImage(image.subarray(0,0x100),Buffer.alloc(16))).toThrow(/Truncated|outside/);
 });

 it('rejects a section table that exceeds available bytes',()=>{
  const {image,pe}=peFixture();
  image.writeUInt16LE(99,pe+6);
  expect(()=>normalizeDotNetImage(image,Buffer.alloc(16))).toThrow(/section table|Truncated/);
 });

 it('rejects an unterminated stream name without scanning unbounded memory',()=>{
  const {image,streamName}=peFixture();
  image.fill(1,streamName);
  expect(()=>normalizeDotNetImage(image,Buffer.alloc(16))).toThrow(/unterminated/);
 });

 it('rejects a stream name that escapes the metadata root before finding a later zero',()=>{
  const {image,streamName}=peFixture();
  image.fill(1,streamName,0x310);
  expect(()=>normalizeDotNetImage(image,Buffer.alloc(16))).toThrow(/unterminated|outside/);
 });

 it('rejects metadata outside raw section bytes',()=>{
  const {image,cli}=peFixture();
  image.writeUInt32LE(0x1800,cli+8);
  expect(()=>normalizeDotNetImage(image,Buffer.alloc(16))).toThrow(/raw section bytes|outside/);
 });

 it('rejects a BSS-only RVA rather than mapping virtual padding',()=>{
  const {image,table}=peFixture();
  image.writeUInt32LE(0,table+16);
  expect(()=>normalizeDotNetImage(image,Buffer.alloc(16))).toThrow(/raw section bytes/);
 });
});
