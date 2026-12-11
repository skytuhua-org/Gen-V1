import {describe,expect,it} from 'vitest';
import {readCommandReceipt} from '../apps/web/src/command-receipt.ts';

const receipt={commandId:'command-1',eventSeq:7,result:{ok:true}};
const response=(value:unknown)=>new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}});

describe('workspace command receipt validation',()=>{
 it('accepts a canonical receipt for the requested command',async()=>{
  await expect(readCommandReceipt(response(receipt),'command-1','invalid')).resolves.toEqual(receipt);
 });
 it.each([
  ['foreign evidence',{...receipt,internal:'secret'}],
  ['a mismatched command',{...receipt,commandId:'other-command'}],
  ['a missing result',{commandId:'command-1',eventSeq:7}],
  ['a negative sequence',{...receipt,eventSeq:-1}],
  ['a fractional sequence',{...receipt,eventSeq:1.5}],
  ['an expired receipt',{...receipt,result:null,expired:true}],
  ['a missing sequence',{commandId:'command-1',result:{ok:true}}],
  ['the legacy sequence alias',{commandId:'command-1',seq:7,result:{ok:true}}],
 ])('rejects %s',async(_name,value)=>{
  await expect(readCommandReceipt(response(value),'command-1','invalid')).rejects.toThrow('invalid');
 });
});
