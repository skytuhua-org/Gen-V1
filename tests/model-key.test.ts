import {expect,it} from 'vitest';
import {defaultModelKey,keyedModels,modelKey,splitModelKey,threadModelKey} from '../apps/web/src/model-key.ts';
import {mergeAccountModels} from '../apps/web/src/account-api.ts';

const work='13b23643-8c4d-42ac-a5f5-d14823bc4441',home='6f0c2c0e-5a53-4d5e-9a0b-0a7f5a1c9f10';

it('keeps the plain id for the main sign-in and separates saved accounts',()=>{
 expect(modelKey('openai/model')).toBe('openai/model');
 for(const accountId of [null,work])expect(splitModelKey(modelKey('openai/model',accountId))).toEqual({modelId:'openai/model',accountId});
 // Only a real account id is split off, so an unusual model id survives.
 expect(splitModelKey('local-openai/model#v2')).toEqual({modelId:'local-openai/model#v2',accountId:null});
 expect(threadModelKey({modelId:'openai/model',accountId:work})).toBe(`openai/model#${work}`);
 expect(threadModelKey(undefined)).toBeNull();
 expect(defaultModelKey({modelId:'openai/model',selectedAccounts:{openai:home}})).toBe(`openai/model#${home}`);
});

it('refreshes one account without touching the others',()=>{
 const entry=(accountId:string|null,name:string)=>({id:'openai/model',provider:'openai',name,accountId});
 const current=keyedModels([entry(null,'Main'),entry(work,'Work'),entry(home,'Home')]);
 const next=keyedModels([entry(work,'Work again')]);
 expect(mergeAccountModels(current,next,{providerId:'openai',accountId:work}).map(model=>model.name)).toEqual(['Main','Home','Work again']);
});
