import {expect,it} from 'vitest';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {serverTestApp} from './fixtures/server-test-app.ts';
import {SkillCatalogRepository} from '../packages/skill-catalog/repository.ts';
import {directoryCatalog} from '../packages/skill-catalog/filesystem.ts';

async function fixture(){
 return serverTestApp('gen-skcat-http-',{recover:true,removeRoot:'guarded',csrf:false,storePath:root=>join(root,'data'),serverOptions:async({root})=>{
  const skills=join(root,'skills');await mkdir(join(skills,'procedure'),{recursive:true});await writeFile(join(skills,'procedure','SKILL.md'),'---\nname: Test procedure\ndescription: Description\n---\nNEVER-PROMOTE-THIS-BODY');
  return {skillCatalog:new SkillCatalogRepository([directoryCatalog({id:'personal:test',label:'Personal',kind:'personal',root:skills})])};
 }});
}
it('requires the existing host/session gate and returns metadata without bodies or file paths',async()=>{
 const f=await fixture(),seq=f.store.sequence;
 expect((await f.app.inject({url:'/api/skill-catalog',headers:f.host})).statusCode).toBe(401);
 expect((await f.app.inject({url:'/api/skill-catalog',headers:{...f.headers,origin:'https://untrusted.invalid'}})).statusCode).toBe(403);
 const result=await f.app.inject({url:'/api/skill-catalog?limit=1',headers:f.headers});expect(result.statusCode).toBe(200);expect(result.headers['cache-control']).toBe('no-store');expect(result.json().skills[0]).toMatchObject({name:'Test procedure',sourceId:'personal:test',availability:{status:'available'}});expect(result.body).not.toMatch(/NEVER-PROMOTE|gen-skcat-http|SKILL.md/);
 expect(f.store.sequence).toBe(seq);expect(f.store.snapshot().resources).toEqual([]);expect(f.store.snapshot().operations).toEqual([]);
});
it('rejects arbitrary paths, scope escalation and malformed paging without widening host discovery',async()=>{
 const f=await fixture();for(const query of ['?root=C:/','?path=../../','?scope=company','?providerId=private','?limit=0','?limit=101','?limit=nan','?limit=1&limit=2','?cursor=invalid','?query='+('x'.repeat(201))]){
  const result=await f.app.inject({url:'/api/skill-catalog'+query,headers:f.headers});expect(result.statusCode,query).toBe(400);expect(result.body).not.toContain(f.root);
 }
});
