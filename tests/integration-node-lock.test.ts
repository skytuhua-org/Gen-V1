import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {expect,it} from 'vitest';

type LockedFile={path:string;bytes:number;sha256:string};
type IntegrationManifest={integrations:{id:string;runtime?:{kind?:string;entry:string;package?:string;version?:string}}[]};

const readJson=(path:string)=>JSON.parse(readFileSync(join(process.cwd(),path),'utf8'));
const sha256=(data:Buffer)=>createHash('sha256').update(data).digest('hex');

it('matches every pinned Node integration runtime to the installed locked bytes',()=>{
 const manifest=readJson('third-party/integrations/manifest.json') as IntegrationManifest;
 const lock=readJson('third-party/integrations/NODE_LOCK.json') as {version:1;files:LockedFile[]};
 const locked=new Map(lock.files.map(file=>[file.path,file]));
 for(const item of manifest.integrations.filter(entry=>entry.runtime?.kind==='node')){
  const runtime=item.runtime!;
  const packagePath=`node_modules/${runtime.package}/package.json`;
  const installedPackage=readJson(packagePath) as {version:string};
  expect(installedPackage.version,`${item.id} package version`).toBe(runtime.version);
  const paths=[runtime.entry,packagePath,...(item.id==='biome'?['node_modules/@biomejs/cli-win32-x64/biome.exe','node_modules/@biomejs/cli-win32-x64/package.json']:[])];
  for(const path of paths){
   const expected=locked.get(path);
   expect(expected,`${item.id} lock entry ${path}`).toBeTruthy();
   const data=readFileSync(join(process.cwd(),path));
   expect({bytes:data.length,sha256:sha256(data)},`${item.id} locked bytes ${path}`).toEqual({bytes:expected!.bytes,sha256:expected!.sha256});
  }
 }
});
