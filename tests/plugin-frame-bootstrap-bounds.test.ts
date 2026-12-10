import {afterEach,describe,expect,it,vi} from 'vitest';
import Fastify from 'fastify';
import {registerPluginRoutes,FRAME_BOOTSTRAP_CAP} from '../apps/server/plugin-routes.ts';
import type {PluginRegistry} from '../packages/plugins/host.ts';

// Regression coverage for audit (#3748): abandoned frame loads must not
// accumulate pending bootstrap state — insertion prunes expired entries and
// a cap refuses new mints without overwriting valid entries.

const manifest={id:'sample-plugin',frontendEntry:'frontend/index.html'};
const registry={
 list:()=>[manifest],
 validateSurface:async()=>true,
 readAsset:async()=>({bytes:Buffer.from('<!doctype html><head></head><body>frame</body>'),contentType:'text/html'}),
} as unknown as PluginRegistry;

async function host(){
 const app=Fastify();
 registerPluginRoutes(app,registry,'http://localhost',undefined,undefined,undefined,undefined,()=>true);
 await app.ready();
 return app;
}
const frame=(app:Awaited<ReturnType<typeof host>>,session='s1')=>app.inject({method:'GET',url:'/plugins/sample-plugin/frame?session='+session});
const hasProof=(body:string)=>body.includes('gen-plugin-bootstrap');

describe('pending plugin frame bootstrap bounds (#3748)',()=>{
 afterEach(()=>{vi.useRealTimers();});

 it('prunes expired entries at insertion so abandoned loads cannot accumulate',async()=>{
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(1_700_000_000_000);
  const app=await host();
  // Fill the pending set with FRAME_BOOTSTRAP_CAP entries that will be abandoned.
  for(let i=0;i<FRAME_BOOTSTRAP_CAP;i++){
   const response=await frame(app,'abandoned-'+i);
   expect(hasProof(response.body)).toBe(true);
  }
  // With unexpired entries the cap is saturated; but these entries expire.
  vi.setSystemTime(1_700_000_000_000+61_000);
  const after=await frame(app,'late-arrival');
  expect(after.statusCode).toBe(200);
  expect(hasProof(after.body)).toBe(true);
  await app.close();
 });

 it('refuses to mint beyond the cap of unexpired entries without overwriting them',async()=>{
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(1_700_000_000_000);
  const app=await host();
  const tokens:string[]=[];
  for(let i=0;i<FRAME_BOOTSTRAP_CAP;i++){
   const response=await frame(app,'valid-'+i);
   expect(hasProof(response.body)).toBe(true);
   const match=response.body.match(/gen-plugin-bootstrap" content="([^"]+)"/);
   tokens.push(match![1]);
  }
  // The next frame still renders, but without a bootstrap proof.
  const overflow=await frame(app,'overflow');
  expect(overflow.statusCode).toBe(200);
  expect(hasProof(overflow.body)).toBe(false);
  // Every valid entry remains consumable exactly once — none were overwritten.
  const first=await app.inject({method:'POST',url:'/api/plugins/sample-plugin/frame-bootstrap',payload:{session:'valid-0',token:tokens[0]}});
  expect(first.statusCode).toBe(200);
  const replay=await app.inject({method:'POST',url:'/api/plugins/sample-plugin/frame-bootstrap',payload:{session:'valid-0',token:tokens[0]}});
  expect(replay.statusCode).toBe(403);
  const last=await app.inject({method:'POST',url:'/api/plugins/sample-plugin/frame-bootstrap',payload:{session:'valid-'+(FRAME_BOOTSTRAP_CAP-1),token:tokens[FRAME_BOOTSTRAP_CAP-1]}});
  expect(last.statusCode) .toBe(200);
  await app.close();
 });
});
