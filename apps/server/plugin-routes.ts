import type {FastifyInstance,FastifyRequest} from 'fastify';
import {resolve,extname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import type {PluginRegistry} from '../../packages/plugins/host.ts';
import type {IsolatedExtensionHost} from '../../packages/plugins/isolated-host.ts';
import {pluginOperationNameSchema,pluginSurfaceSchema} from '../../packages/plugins/contracts.ts';
import {readBoundFile} from '../../packages/core/file-access.ts';

const requestSchema=z.strictObject({operation:pluginOperationNameSchema,input:z.unknown()});
const unavailable='This plug-in is unavailable. Your saved work is retained.';
const PLUGIN_RUNTIME_ASSET_MAX_BYTES=8*1024*1024;
/** Bound on pending frame-bootstrap proofs. Entries expire 60s after minting
 * and are pruned at insertion and consume; the cap only refuses minting when
 * that many unexpired frames are simultaneously mid-load. */
export const FRAME_BOOTSTRAP_CAP=256;
/** Bound on live frame-scoped read-only asset capabilities. They let the
 * opaque sandboxed frame load static presentation bytes after its trusted
 * navigation was authenticated; they never authorize RPC, bootstrap, mutable
 * API work, host files, or the frame document itself. */
export const FRAME_ASSET_CAP=4096;
const FRAME_ASSET_TTL=24*60*60*1000;
const assetTokenPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The verified runtime resolves beside this module, never beside process.cwd().
const assets=fileURLToPath(new URL('../..',import.meta.url));
export function registerPluginRoutes(app:FastifyInstance,registry:PluginRegistry|undefined,origin:string,theme?:()=>string,error?:string,admit:()=>boolean=()=>true,isolated?:IsolatedExtensionHost,authenticate:(request:FastifyRequest)=>boolean=()=>false) {
  const frameBootstraps=new Map<string,{pluginId:string;session:string;expires:number}>();
  const frameAssets=new Map<string,{pluginId:string;expires:number}>();
  const pruneFrameAssets=(now:number)=>{for(const [key,value] of frameAssets)if(value.expires<now)frameAssets.delete(key);};
  const mintFrameAsset=(pluginId:string)=>{const now=Date.now();pruneFrameAssets(now);if(frameAssets.size>=FRAME_ASSET_CAP)return '';const token=randomUUID();frameAssets.set(token,{pluginId,expires:now+FRAME_ASSET_TTL});return token;};
  const validFrameAsset=(token:string,pluginId?:string)=>{const item=frameAssets.get(token),now=Date.now();if(item&&item.expires<now)frameAssets.delete(token);return item!==undefined&&item.expires>=now&&(pluginId===undefined||item.pluginId===pluginId);};
  const bootstrapBody=z.strictObject({session:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/),token:z.string().uuid()});
  app.post<{Params:{id:string}}>('/api/plugins/:id/frame-bootstrap',{bodyLimit:1024},async(request,reply)=>{
    const body=bootstrapBody.safeParse(request.body);if(!body.success)return reply.code(400).send({error:{code:'INVALID_INPUT',message:unavailable}});
    const item=frameBootstraps.get(body.data.token),now=Date.now();
    for(const [key,value] of frameBootstraps)if(value.expires<now)frameBootstraps.delete(key);
    if(!item||item.expires<now||item.pluginId!==request.params.id||item.session!==body.data.session)return reply.code(403).send({error:{code:'INVALID_BOOTSTRAP',message:unavailable}});
    frameBootstraps.delete(body.data.token);return reply.send({ok:true});
  });
  app.get('/api/plugins',async(_request,reply)=>{const extensions=isolated?.catalog(registry?.list()??[])??[];return reply.header('Cache-Control','no-store').send({plugins:registry?.list()??[],...(extensions.length?{extensions}:{}),...(theme?{theme:theme()}:{}),...(error?{error:error.slice(0,1024)}:{})});});
  // Isolated-lane lifecycle actions. Holds surface as their recorded reason;
  // nothing here can enable the lane or bypass its admission gate.
  app.post<{Params:{id:string;action:string}}>('/api/plugins/:id/isolated/:action',{bodyLimit:64*1024},async(request,reply)=>{
    if(!isolated||!admit())return reply.code(503).send({error:{code:'UNAVAILABLE',message:unavailable}});
    const {id,action}=request.params;
    try{
      if(action==='enable')return reply.send({lease:await isolated.activate(id)});
      if(action==='disable')return reply.send({state:await isolated.disable(id)});
      return reply.code(400).send({error:{code:'INVALID_INPUT',message:unavailable}});
    }catch(cause){
      const code=(cause as {code?:string}|null)?.code;
      if(code==='NOT_FOUND')return reply.code(404).send({error:{code:'NOT_FOUND',message:unavailable}});
      return reply.code(503).send({error:{code:typeof code==='string'?code:'UNAVAILABLE',message:unavailable}});
    }
  });
  app.post<{Params:{id:string}}>('/api/plugins/:id/rpc',{bodyLimit:256*1024},async(request,reply)=>{
    const body=requestSchema.safeParse(request.body);if(!body.success)return reply.code(400).send({error:{code:'INVALID_INPUT',message:'Invalid plug-in request.'}});
    if(!registry)return reply.code(404).send({error:{code:'NOT_FOUND',message:unavailable}});
    if(!admit())return reply.code(503).send({error:{code:'HOST_CLOSING',message:'Gen is closing. Saved work is retained.'}});
    const controller=new AbortController(),abort=()=>controller.abort(),disconnected=()=>{if(!reply.raw.writableEnded)controller.abort();};request.raw.once('aborted',abort);reply.raw.once('close',disconnected);
    // Fastify treats returned strings as plain text. Preserve JSON primitives
    // so recovered text has the same wire type as objects, arrays and null.
    try{const result=await registry.dispatch(request.params.id,body.data.operation,body.data.input,controller.signal);return reply.type('application/json').send(JSON.stringify(result));}
    catch(cause){
     const detail=cause instanceof Error?cause.message:'';
     if(detail==='The plug-in request is too large.')return reply.code(413).send({error:{code:'RESOURCE_LIMIT',message:unavailable}});
     if(detail.startsWith('The plug-in request must contain')||detail==='This plug-in operation is unavailable.')return reply.code(400).send({error:{code:'INVALID_INPUT',message:unavailable}});
     return reply.code(503).send({error:{code:'PLUGIN_UNAVAILABLE',message:unavailable}});
    }
    finally{request.raw.removeListener('aborted',abort);reply.raw.removeListener('close',disconnected);}
  });
  app.get<{Params:{id:string}}>('/plugins/:id/frame',async(request,reply)=>{
    if(!authenticate(request))return reply.code(401).send(unavailable);
    const manifest=registry?.list().find(item=>item.id===request.params.id);if(!manifest||!registry)return reply.code(404).send(unavailable);
    try{
      const query=request.query as Record<string,unknown>;
      const workspaceQuery=Object.hasOwn(query,'workspace')||Object.hasOwn(query,'view');
      if(workspaceQuery&&(!manifest.workspaces?.some(value=>value.id===query.workspace&&value.entryView===query.view)||['scopeId','surfaceId','resourceId'].some(key=>Object.hasOwn(query,key))))return reply.code(403).send(unavailable);
      const protectedView=['scopeId','surfaceId','resourceId'].some(key=>Object.hasOwn(query,key));
      const parsed=protectedView?pluginSurfaceSchema.safeParse({kind:'plugin',pluginId:manifest.id,scopeId:query.scopeId,surfaceId:query.surfaceId,...(Object.hasOwn(query,'resourceId')?{resourceId:query.resourceId}:{})}):undefined;
      if(parsed&&!parsed.success)return reply.code(400).send(unavailable);
      const surface=parsed?.success?parsed.data:undefined;
      if(surface&&!await registry.validateSurface(surface))return reply.code(403).send(unavailable);
      const session=typeof query.session==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/.test(query.session)?query.session:'';
      const asset=await registry.readAsset(manifest.id,manifest.frontendEntry);
      let bootstrap=session?randomUUID():'';
      const proof=()=>bootstrap?`<meta name="gen-plugin-bootstrap" content="${bootstrap}">`:'';
      if(bootstrap){
        // Prune at insertion, not only on consume: abandoned frame loads never
        // run the completion route, so without this the pending set grows
        // unbounded. The cap refuses to mint rather than overwriting valid
        // entries; a refused frame renders without proof and fails closed
        // through the host's visible unavailable/recovery path, and the
        // consume route stays one-time.
        const now=Date.now();
        for(const [key,value] of frameBootstraps)if(value.expires<now)frameBootstraps.delete(key);
        if(frameBootstraps.size<FRAME_BOOTSTRAP_CAP)frameBootstraps.set(bootstrap,{pluginId:manifest.id,session,expires:now+60_000});
        else bootstrap='';
      }
      const assetToken=mintFrameAsset(manifest.id);if(!assetToken)return reply.code(503).send(unavailable);
      const runtimeBase=`/plugin-runtime/${assetToken}`;
      // The opaque sandbox does not send SameSite=Strict cookies on its
      // subresource requests. The authenticated frame therefore receives a
      // bounded, frame-scoped capability in its first base URL; package-relative
      // static assets resolve through /plugin-assets while the trusted runtime
      // uses the same capability in its explicit URLs. The first base element
      // wins, and CSP confines it to the trusted host origin.
      const runtime=`<base href="/plugin-assets/${manifest.id}/${assetToken}/"><meta name="gen-plugin-id" content="${manifest.id}">${proof()}<link rel="stylesheet" href="${runtimeBase}/runtime.css"><script src="${runtimeBase}/runtime.js"></script>`;
      const html=Buffer.from(asset.bytes).toString('utf8'),head=/<head(?:\s[^>]*)?>/i.exec(html);
      return reply.header('Content-Security-Policy',`sandbox allow-scripts; default-src 'none'; script-src ${origin}; style-src ${origin} 'unsafe-inline'; font-src ${origin} data:; img-src ${origin} data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri ${origin}; form-action 'none'; frame-ancestors 'self'`).header('Cache-Control','no-store').type('text/html; charset=utf-8').send(head?html.slice(0,head.index)+head[0]+runtime+html.slice(head.index+head[0].length):runtime+html);
    }catch{return reply.code(503).send(unavailable);}
  });
  app.get<{Params:{id:string;token:string;'*':string}}>('/plugin-assets/:id/:token/*',{config:{desktopRequestBudget:'plugin-runtime'}},async(request,reply)=>{
    if(!assetTokenPattern.test(request.params.token)||!validFrameAsset(request.params.token,request.params.id))return reply.code(401).send(unavailable);
    const path=request.params['*'];if(!registry||path.startsWith('host/')||path==='plugin.json'||path==='plugin-files.json'||/\.(?:html?|svg)$/i.test(path))return reply.code(404).send(unavailable);
    try{const asset=await registry.readAsset(request.params.id,'frontend/'+path);return reply.header('Cache-Control','no-store').type(asset.contentType).send(Buffer.from(asset.bytes));}
    catch{return reply.code(404).send(unavailable);}
  });
  app.get<{Params:{id:string;'*':string}}>('/plugins/:id/*',async(request,reply)=>{
    if(!authenticate(request))return reply.code(401).send(unavailable);
    const path=request.params['*'];if(!registry||path.startsWith('host/')||path==='plugin.json'||path==='plugin-files.json'||/\.(?:html?|svg)$/i.test(path))return reply.code(404).send(unavailable);
    try{const asset=await registry.readAsset(request.params.id,'frontend/'+path);return reply.header('Cache-Control','no-store').type(asset.contentType).send(Buffer.from(asset.bytes));}
    catch{return reply.code(404).send(unavailable);}
  });
  app.get<{Params:{'*':string}}>('/plugin-runtime/*',{config:{desktopRequestBudget:'plugin-runtime'}},async(request,reply)=>{
    let relative=request.params['*'];
    const capability=/^([0-9a-f-]{36})\/(.+)$/.exec(relative);
    if(capability){
      if(!assetTokenPattern.test(capability[1])||!validFrameAsset(capability[1]))return reply.code(401).send(unavailable);
      relative=capability[2];
    }else if(!authenticate(request))return reply.code(401).send(unavailable);
    if(!/^(?:runtime\.(?:js|css)|assets\/[A-Za-z0-9_.-]+\.(?:woff2?|png))$/.test(relative))return reply.code(404).send(unavailable);
    const root=resolve(assets,'dist/plugin-runtime'),path=resolve(root,relative);if(!path.startsWith(root+sep))return reply.code(404).send(unavailable);
    try{return reply.header('Cache-Control','no-cache').type(({'.js':'text/javascript','.css':'text/css','.woff':'font/woff','.woff2':'font/woff2','.png':'image/png'} as Record<string,string>)[extname(path)]).send(await readBoundFile(path,PLUGIN_RUNTIME_ASSET_MAX_BYTES));}
    catch{return reply.code(503).send('The plug-in presentation runtime is unavailable.');}
  });
}
