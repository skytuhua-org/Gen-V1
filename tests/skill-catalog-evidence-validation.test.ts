import {expect,it} from 'vitest';
import {skillCatalogEntrySchema,skillCatalogPageSchema} from '../packages/contracts/skill-catalog.ts';
import {catalogHash,catalogItem,deniedItem,personalScope,SkillCatalogRepository,validateCatalogInventory,type CatalogItem} from '../packages/skill-catalog/repository.ts';

const source={id:'source',kind:'harness' as const,label:'Harness',availability:{status:'available' as const}};
const custody={kind:'harness' as const,binding:catalogHash('binding'),files:[{path:'SKILL.md',bytes:4,digest:catalogHash('body')}]};
const item=()=>catalogItem(source.id,'procedure',{name:'Procedure',description:'Proof'},custody);
const inventory=(value:CatalogItem=item())=>({sources:[source],items:[value]});

it('accepts canonical skill catalog inventory evidence',()=>{
 const parsed=validateCatalogInventory(inventory());
 expect(parsed.items[0]?.entry.name).toBe('Procedure');
 expect(skillCatalogEntrySchema.safeParse(parsed.items[0]?.entry).success).toBe(true);
});

it('clamps unavailable fallback names at the catalog display boundary',()=>{
 const valid=deniedItem('source','folder/'+'x'.repeat(200),'missing');
 const long=deniedItem('source','folder/'+'x'.repeat(240),'missing');
 expect(valid.entry.name).toHaveLength(200);
 expect(long.entry.name).toHaveLength(200);
 expect(skillCatalogEntrySchema.safeParse(long.entry).success).toBe(true);
});

it('rejects malformed or foreign catalog entries before paging or reference decisions',()=>{
 const canonical=item();
 for(const entry of [
  {...canonical.entry,foreign:true},
  {...canonical.entry,name:''},
  {...canonical.entry,description:'x'.repeat(4097)},
  {...canonical.entry,files:513},
  {...canonical.entry,availability:{status:'unknown'}},
  {...canonical.entry,ref:null},
  {...canonical.entry,ref:{...canonical.entry.ref!,skillId:'other'}},
 ])expect(skillCatalogEntrySchema.safeParse(entry).success).toBe(false);
 expect(()=>validateCatalogInventory({sources:[source],items:[{...canonical,entry:{...canonical.entry,foreign:true}}]})).toThrowError(expect.objectContaining({code:'INVALID_SKILL_CATALOG'}));
});

it('rejects malformed catalog custody evidence',()=>{
 const canonical=item();
 for(const evidence of [
  {...custody,foreign:true},
  {...custody,binding:'not-a-digest'},
  {...custody,files:[{...custody.files[0],path:'../SKILL.md'}]},
  {...custody,files:[{...custody.files[0],path:'nested\\SKILL.md'}]},
  {...custody,files:[{...custody.files[0],bytes:16*1024*1024+1}]},
  {...custody,kind:'filesystem'},
 ])expect(()=>validateCatalogInventory({sources:[source],items:[{entry:canonical.entry,custody:evidence}]})).toThrowError(expect.objectContaining({code:'INVALID_SKILL_CATALOG'}));
});

it('fails malformed provider inventory closed and validates canonical pages before returning them',async()=>{
 const malformed=item();
 const invalid=new SkillCatalogRepository([{scope:personalScope,read:async()=>({sources:[source],items:[{...malformed,entry:{...malformed.entry,foreign:true}}]})}]);
 await expect(invalid.list()).rejects.toMatchObject({code:'INVALID_SKILL_CATALOG'});

 const valid=new SkillCatalogRepository([{scope:personalScope,read:async()=>inventory()}]);
 const page=await valid.list();
 expect(page.skills).toHaveLength(1);
 expect(skillCatalogPageSchema.safeParse(page).success).toBe(true);
});
