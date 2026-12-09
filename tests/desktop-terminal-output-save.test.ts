import {describe,expect,it,vi} from 'vitest';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

vi.mock('electron',()=>({dialog:{}}));

import {createTerminalOutputSaver,writeTerminalOutputFileAtomically} from '../apps/desktop/terminal-output-save.ts';

const filename='terminal-output-20261123-010203Z.txt';
const payload=(overrides:Record<string,unknown>={})=>({text:'hello 🌍\n',filename,...overrides});
const windowRecord=(id=1)=>({webContents:{id}}) as never;
const owner=(kind='main',current=true)=>({window:windowRecord(),kind,isCurrent:()=>current});

describe('createTerminalOutputSaver',()=>{
 it('writes exact UTF-8 bytes to only the chooser-returned path',async()=>{
  const writes:[string,Uint8Array][]=[];
  const save=createTerminalOutputSaver({choose:async()=> 'chosen-path.txt',write:async(path,data)=>{writes.push([path,data]);}});
  await expect(save(owner() as never,payload())).resolves.toEqual({status:'saved',bytes:new TextEncoder().encode('hello 🌍\n').length});
  expect(writes).toHaveLength(1);expect(writes[0][0]).toBe('chosen-path.txt');
  expect(Buffer.from(writes[0][1]).toString('utf8')).toBe('hello 🌍\n');
 });
 it('returns cancellation without writing',async()=>{
  const write=vi.fn();
  const save=createTerminalOutputSaver({choose:async()=>undefined,write});
  await expect(save(owner() as never,payload())).resolves.toEqual({status:'cancelled'});expect(write).not.toHaveBeenCalled();
 });
 it.each(['plugin','browser','artifact','agent','navigation'])('denies the %s surface before validation or chooser',async kind=>{
  const choose=vi.fn();const save=createTerminalOutputSaver({choose:choose as never});
  await expect(save(owner(kind) as never,payload())).rejects.toThrow('cannot save terminal output');expect(choose).not.toHaveBeenCalled();
 });
 it.each([
  [{text:'x',filename,extra:true}],
  [{text:'x',filename:'../terminal-output-20261123-010203Z.txt'}],
  [{text:'x\r',filename}],
  [{text:'x'.repeat(8*1024*1024+1),filename}],
 ])('rejects malformed or unsafe payload %#',async value=>{
  const choose=vi.fn();const save=createTerminalOutputSaver({choose:choose as never});
  await expect(save(owner() as never,value)).rejects.toThrow();expect(choose).not.toHaveBeenCalled();
 });
 it('rechecks the owner after the chooser resolves',async()=>{
  let current=true;const write=vi.fn();
  const save=createTerminalOutputSaver({choose:async()=>{current=false;return 'chosen-path.txt';},write});
  await expect(save({window:windowRecord(),kind:'main',isCurrent:()=>current} as never,payload())).rejects.toThrow('no longer available');expect(write).not.toHaveBeenCalled();
 });
 it('normalizes write failure without a path or payload details',async()=>{
  const save=createTerminalOutputSaver({choose:async()=> 'private-path.txt',write:async()=>{throw new Error('private-path.txt permission denied');}});
  await expect(save(owner() as never,payload())).rejects.toThrow('Terminal output could not be written. The file may be incomplete.');
 });
 it('allows only one pending save per window and cleans the slot',async()=>{
  let release!:(value:string|undefined)=>void;const choice=new Promise<string|undefined>(resolve=>{release=resolve;});
  const save=createTerminalOutputSaver({choose:()=>choice,write:async()=>{}});
  const first=save(owner() as never,payload());
  await expect(save(owner() as never,payload())).rejects.toThrow('still in progress');
  release(undefined);await expect(first).resolves.toEqual({status:'cancelled'});
  await expect(save(owner() as never,payload())).resolves.toEqual({status:'cancelled'});
 });

 it('atomically replaces an existing file with exact bytes and leaves no draft',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'terminal-output-save-'));
  try{
   const target=join(directory,'terminal-output.txt');await writeFile(target,'previous contents');
   const data=new TextEncoder().encode('replacement 🌍\n');await writeTerminalOutputFileAtomically(target,data);
   expect(await readFile(target)).toEqual(Buffer.from(data));expect((await readdir(directory)).filter(entry=>entry.endsWith('.tmp'))).toEqual([]);
  }finally{await rm(directory,{recursive:true,force:true});}
 });
});
