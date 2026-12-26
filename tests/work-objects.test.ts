import {describe,expect,it} from 'vitest';
import {WORK_OBJECT_SCHEMAS,WORK_OBJECT_DATA_SCHEMAS,boundedWorkObjectData} from '../packages/ui-catalog/work-objects';

const graph={revision:'r1',layers:[{id:'client',label:'Client'},{id:'server',label:'Server'}],nodes:[{id:'web',layerId:'client',label:'Web',kind:'client'},{id:'api',layerId:'server',label:'API',kind:'service'}],edges:[{from:'web',to:'api',label:'Requests'}]};
describe('source-bound work objects',()=>{
 it('admits bounded binding props and rejects external or executable inputs',()=>{
  for(const schema of Object.values(WORK_OBJECT_SCHEMAS)){
   expect(schema.safeParse({dataBinding:'source',stateKey:'view',actionId:'ask'}).success).toBe(true);
   for(const extra of [{url:'https://example.test'},{html:'<script>'},{command:'npm start'}])expect(schema.safeParse({dataBinding:'source',stateKey:'view',...extra}).success).toBe(false);
   expect(schema.safeParse({dataBinding:'constructor',stateKey:'view'}).success).toBe(false);
  }
 });
 it('rejects oversized and sparse collections before schema traversal',()=>{
  const huge=new Array(100_000_000);Object.defineProperty(huge,'0',{get(){throw Error('do not traverse');}});
  expect(boundedWorkObjectData('ArchitectureCanvas',{layers:[],nodes:new Array(2),edges:[]})).toBe(false);
  expect(boundedWorkObjectData('TraceWaterfall',{spans:huge})).toBe(false);
 });
 it('rejects dangling architecture references, duplicate edges and raw URL fields',()=>{
  expect(WORK_OBJECT_DATA_SCHEMAS.ArchitectureCanvas.safeParse(graph).success).toBe(true);
  for(const value of [{...graph,edges:[{from:'web',to:'missing'}]},{...graph,edges:[...graph.edges,...graph.edges]},{...graph,nodes:[{...graph.nodes[0],url:'https://example.test'}]}])expect(WORK_OBJECT_DATA_SCHEMAS.ArchitectureCanvas.safeParse(value).success).toBe(false);
 });
 it('allows unknown span timing while rejecting cyclic, missing and invalid timed spans',()=>{
  const spans=[{id:'root',name:'Request',status:'ok',startMs:0,durationMs:100},{id:'child',parentId:'root',name:'Database',status:'unknown'}];
  expect(WORK_OBJECT_DATA_SCHEMAS.TraceWaterfall.safeParse({revision:'trace-1',spans}).success).toBe(true);
  for(const value of [[{...spans[0],durationMs:-1}],[{...spans[0],startMs:Infinity}],[{...spans[1],parentId:'absent'}],[{...spans[0],parentId:'child'},spans[1]]])expect(WORK_OBJECT_DATA_SCHEMAS.TraceWaterfall.safeParse({revision:'r1',spans:value}).success).toBe(false);
 });
});
