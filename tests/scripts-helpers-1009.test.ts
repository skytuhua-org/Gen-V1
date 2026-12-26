import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,existsSync,readFileSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sha256Hex as sha} from '../packages/core/hash.ts';
import {collectGitTools,stageGitTools} from '../scripts/git-assets.ts';
import {vendorIntegrations} from '../scripts/vendor-integrations.ts';

const dirs:string[]=[];
afterEach(()=>{while(dirs.length)rmSync(dirs.pop()!,{recursive:true,force:true});vi.unstubAllGlobals();});
const fresh=(name:string)=>{const dir=realpathSync(mkdtempSync(join(tmpdir(),name)));dirs.push(dir);return dir;};

function toolBundle(root:string){
  for(const tool of ['git','gh']){
    const dir=join(root,'.harness-tool-bundles',tool);mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,'payload-'+tool),'tool-bytes-'+tool);
  }
  const files=['git','gh'].map(tool=>{
    const path=`.harness-tool-bundles/${tool}/payload-${tool}`,data=readFileSync(join(root,path));
    return {path,bytes:data.length,sha256:sha(data)};
  }).sort((a,b)=>a.path.localeCompare(b.path));
  const manifest={version:1,git:{version:'v',url:'https://example.com/git.zip',archiveSha256:'a'.repeat(64)},github:{version:'v',url:'https://example.com/gh.zip',archiveSha256:'b'.repeat(64)},bytes:files.reduce((n,f)=>n+f.bytes,0),files};
  mkdirSync(join(root,'third-party/git-tools'),{recursive:true});
  writeFileSync(join(root,'third-party/git-tools/manifest.json'),JSON.stringify(manifest));
  return files;
}

describe('git-assets collectGitTools/stageGitTools',()=>{
 it('verifies a custody manifest and stages a byte-identical copy',async()=>{
  const root=fresh('git-src-'),files=toolBundle(root);
  const manifest=await collectGitTools(root);
  expect(manifest.files).toHaveLength(2);
  expect(manifest.bytes).toBe(files[0].bytes+files[1].bytes);
  const host=fresh('git-host-');
  await expect(stageGitTools(root,host)).resolves.toMatchObject({files:2});
  expect(readFileSync(join(host,'.harness-tool-bundles/git/payload-git'),'utf8')).toBe('tool-bytes-git');
  expect(existsSync(join(host,'third-party/git-tools/manifest.json'))).toBe(true);
 });
 it('rejects tampered payloads, bad versions and path escapes',async()=>{
  const root=fresh('git-src-');toolBundle(root);
  const manifest=join(root,'third-party/git-tools/manifest.json');
  writeFileSync(join(root,'.harness-tool-bundles/git/payload-git'),'tampered');
  await expect(collectGitTools(root)).rejects.toThrow(/custody changed/i);
  toolBundle(root);
  writeFileSync(manifest,JSON.stringify({...JSON.parse(readFileSync(manifest,'utf8')),version:2}));
  await expect(collectGitTools(root)).rejects.toThrow(/manifest is invalid/i);
  toolBundle(root);
  const valid=JSON.parse(readFileSync(manifest,'utf8'));
  valid.files.push({path:'.harness-tool-bundles/git/../../escape',bytes:1,sha256:'0'.repeat(64)});
  writeFileSync(manifest,JSON.stringify(valid));
  await expect(collectGitTools(root)).rejects.toThrow(/path is invalid|outside/i);
 });
 it('rejects malformed manifest metadata before custody verification',async()=>{
  const root=fresh('git-src-');toolBundle(root);
  const manifest=join(root,'third-party/git-tools/manifest.json');
  const invalidDigest=JSON.parse(readFileSync(manifest,'utf8'));
  invalidDigest.files[0].sha256='not-a-sha256-digest';
  writeFileSync(manifest,JSON.stringify(invalidDigest));
  await expect(collectGitTools(root)).rejects.toThrow(/manifest is invalid/i);
  toolBundle(root);
  const invalidBytes=JSON.parse(readFileSync(manifest,'utf8'));
  invalidBytes.files[0].bytes=-1;
  writeFileSync(manifest,JSON.stringify(invalidBytes));
  await expect(collectGitTools(root)).rejects.toThrow(/manifest is invalid/i);
 });
 it('rejects a missing manifest',async()=>{
  const root=fresh('git-empty-');mkdirSync(join(root,'.harness-tool-bundles/git'),{recursive:true});
  await expect(collectGitTools(root)).rejects.toThrow();
 });
});

describe('vendorIntegrations network boundary',()=>{
 it('fails closed when the upstream tree request fails',async()=>{
  vi.stubGlobal('fetch',async()=>({ok:false,status:503}));
  await expect(vendorIntegrations(fresh('vendor-'))).rejects.toThrow(/unavailable|503/i);
 });
});
