import {z} from 'zod';

const forbidden=new Set(['__proto__','prototype','constructor']);
const key=z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_-]{0,127}$/).refine(value=>!forbidden.has(value));
const id=z.string().min(1).max(160).regex(/^[a-zA-Z0-9_][a-zA-Z0-9_:.-]*$/).refine(value=>!forbidden.has(value));
const label=z.string().trim().min(1).max(200);
const revision=z.string().trim().min(1).max(160);
const source=z.string().max(4000).optional();
const props=z.strictObject({dataBinding:key,stateKey:key,actionId:key.optional(),actionLabel:label.optional()});
export const WORK_OBJECT_SCHEMAS={ArchitectureCanvas:props,TraceWaterfall:props};
const unique=(items:{id:string}[])=>new Set(items.map(item=>item.id)).size===items.length;
const node=z.strictObject({id,layerId:id,label,kind:z.enum(['client','service','store','queue','external']),detail:z.string().max(4000).optional(),facts:z.array(z.strictObject({label,value:z.string().max(1000)})).max(12).optional()});
const edge=z.strictObject({from:id,to:id,label:z.string().max(200).optional()});
const span=z.strictObject({id,parentId:id.optional(),name:label,service:z.string().max(160).optional(),status:z.enum(['ok','error','unknown']),startMs:z.number().finite().min(0).max(86_400_000).optional(),durationMs:z.number().finite().min(0).max(86_400_000).optional(),detail:z.string().max(8000).optional()});
export const WORK_OBJECT_DATA_SCHEMAS={
 ArchitectureCanvas:z.strictObject({revision,title:label.optional(),layers:z.array(z.strictObject({id,label})).min(1).max(6).refine(unique,'Layer identities must be unique'),nodes:z.array(node).max(60).refine(unique,'Node identities must be unique'),edges:z.array(edge).max(120),source}).refine(data=>data.nodes.every(node=>data.layers.some(layer=>layer.id===node.layerId))&&data.edges.every(edge=>edge.from!==edge.to&&data.nodes.some(node=>node.id===edge.from)&&data.nodes.some(node=>node.id===edge.to))&&new Set(data.edges.map(edge=>JSON.stringify([edge.from,edge.to]))).size===data.edges.length,'Use supplied layers and unique directed edges between supplied nodes'),
 TraceWaterfall:z.strictObject({revision,title:label.optional(),spans:z.array(span).max(200).refine(unique,'Span identities must be unique'),source}).refine(data=>{
  const byId=new Map(data.spans.map(span=>[span.id,span]));
  return data.spans.every(span=>{const seen=new Set([span.id]);let parent=span.parentId;while(parent){if(seen.has(parent)||!byId.has(parent))return false;seen.add(parent);parent=byId.get(parent)?.parentId;}return span.startMs===undefined||span.durationMs===undefined||span.startMs+span.durationMs<=86_400_000;});
 },'Spans must form a finite supplied hierarchy with bounded timing'),
};
export type ArchitectureData=z.infer<typeof WORK_OBJECT_DATA_SCHEMAS.ArchitectureCanvas>;
export type TraceData=z.infer<typeof WORK_OBJECT_DATA_SCHEMAS.TraceWaterfall>;
type Kind=keyof typeof WORK_OBJECT_DATA_SCHEMAS;
const object=(value:unknown):value is Record<string,unknown>=>Boolean(value&&typeof value==='object'&&!Array.isArray(value));
const dense=(value:unknown,maximum:number):value is unknown[]=>Array.isArray(value)&&value.length<=maximum&&Array.from({length:value.length},(_,index)=>Object.hasOwn(value,index)).every(Boolean);
export function boundedWorkObjectData(kind:Kind,raw:unknown):boolean{
 if(!object(raw))return false;
 if(kind==='ArchitectureCanvas')return dense(raw.layers,6)&&dense(raw.nodes,60)&&dense(raw.edges,120)&&raw.nodes.every(node=>object(node)&&(node.facts===undefined||dense(node.facts,12)));
 return dense(raw.spans,200);
}
export const WORK_OBJECT_EXAMPLES={
 ArchitectureCanvas:{dataBinding:'architecture',stateKey:'architectureView',actionId:'askAboutNode'},
 TraceWaterfall:{dataBinding:'trace',stateKey:'traceView',actionId:'askAboutSpan'},
};
export const WORK_OBJECT_DESCRIPTIONS={
 ArchitectureCanvas:'Inspect a layered architecture schematic with literal source nodes, directed edges, neighbor focus and contextual details. Bind {revision,title?,layers:[{id,label}],nodes:[{id,layerId,label,kind:client|service|store|queue|external,detail?,facts?:[{label,value}]}],edges:[{from,to,label?}],source?}. Up to 6 layers, 60 unique nodes, 120 unique directed edges and 12 facts per node; no dangling references, external URLs or raw HTML. stateKey stores {sourceRevision,selectedId,neighborsOnly}. Optional action asks about the current {sourceRevision,nodeId}; this does not deploy or call any service.',
 TraceWaterfall:'Explore supplied trace spans and latency in a nested timing waterfall, with local hierarchy collapse, text/status filters, zoom and details. Bind {revision,title?,spans:[{id,parentId?,name,service?,status:ok|error|unknown,startMs?,durationMs?,detail?}],source?}, at most 200 unique spans in an acyclic hierarchy. Times are supplied relative milliseconds in 0..86400000; a span lacking either start or duration has Timing unavailable and no invented bar. stateKey stores {sourceRevision,selectedId,query,status,zoom,collapsedIds}. Filters include matching ancestors. Optional action submits current {sourceRevision,spanId}; no live execution or telemetry subscription starts.',
};
export const WORK_OBJECT_PACK={version:'1.0.0',description:'Source-bound layered architecture schematics and trace waterfalls with durable local exploration. Actions are questions, never external execution claims.',dataSchemas:Object.fromEntries(Object.entries(WORK_OBJECT_DATA_SCHEMAS).map(([name,schema])=>[name,z.toJSONSchema(schema)]))};
