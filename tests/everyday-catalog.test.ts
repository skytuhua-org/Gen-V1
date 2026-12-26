import {it,expect} from 'vitest';
import {EVERYDAY_SCHEMAS,EVERYDAY_DATA_SCHEMAS,boundedEverydayData} from '../packages/ui-catalog/everyday';
it('admits source-bound comparison props without unexpected extras',()=>{
 expect(EVERYDAY_SCHEMAS.Comparison.parse({dataBinding:'choices',stateKey:'selected'})).toEqual({dataBinding:'choices',stateKey:'selected'});
 expect(EVERYDAY_SCHEMAS.Comparison.safeParse({dataBinding:'choices',stateKey:'selected',url:'https://example.invalid'}).success).toBe(false);
});
it('requires stable unique identities and bounded explicitly supplied comparison values',()=>{
 const value={options:[{id:'a',label:'A',values:{cost:12}},{id:'b',label:'B',values:{cost:null}}],criteria:[{id:'cost',label:'Cost',unit:'credits'}]};
 expect(EVERYDAY_DATA_SCHEMAS.Comparison.safeParse(value).success).toBe(true);
 expect(EVERYDAY_DATA_SCHEMAS.Comparison.safeParse({...value,options:[value.options[0],value.options[0]]}).success).toBe(false);
 expect(EVERYDAY_DATA_SCHEMAS.Comparison.safeParse({...value,criteria:[...value.criteria,{id:'cost',label:'Duplicate'}]}).success).toBe(false);
 expect(EVERYDAY_DATA_SCHEMAS.Comparison.safeParse({...value,options:[{id:'a',label:'A',values:{invented:'value'}}]}).success).toBe(false);
});
it('rejects hostile collection lengths before touching their entries',()=>{
 const huge=new Array(100000000);Object.defineProperty(huge,'0',{get(){throw Error('must not traverse');}});
 expect(boundedEverydayData('Comparison',{options:huge,criteria:[]})).toBe(false);
});
