import {createHostTools,loadDomainTools} from '../repos/Gen-V1-4338/packages/runtime-pi/tool-definitions.ts';
const domain=await loadDomainTools();
const tools=createHostTools(domain,async()=>null,[],{verificationWorkflow:false});
const rows=tools.map(t=>[t.name,Buffer.byteLength(t.description)+Buffer.byteLength(JSON.stringify(t.parameters))] as const);
rows.sort((a,b)=>a[0].localeCompare(b[0]));
for(const [n,b] of rows) console.log(n,b);
