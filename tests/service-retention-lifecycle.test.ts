import { afterEach, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../packages/core/service.ts";
import { Store } from "../packages/storage/store.ts";
import type { RuntimeAdapter, RuntimeCallbacks, StartRun } from "../packages/contracts/index.ts";

// #3762 (audit H13) — the durable retention sweep must run inside the host
// lifecycle: one periodic bounded pass after readiness, cancelled before the
// Store closes, with errors visible but never looping tightly.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async()=>{for(const cleanup of cleanups.splice(0))await cleanup()});

async function setup(retentionSweep?:{intervalMs?:number;keepEvents?:number;maxBatches?:number}) {
 const base=mkdtempSync(join(tmpdir(),"harness-retention-")); const store=new Store(join(base,"state"));
 let callbacks:RuntimeCallbacks|undefined; let run:StartRun|undefined;
 const runtime:RuntimeAdapter={configure:c=>{callbacks=c},models:async()=>[{id:"test/model",provider:"test",name:"Test model"}],start:async r=>{run=r},followUp:async()=>{},cancel:async()=>{},compact:async()=>{},history:async()=>[],dispose:async()=>{}};
 const service=new Service(store,runtime,{retentionSweep}); await service.recover();
 cleanups.push(async()=>{await service.dispose().catch(()=>{});store.close();rmSync(base,{recursive:true,force:true})});
 const send=(type:string,payload:Record<string,unknown>={},threadId?:string,id=crypto.randomUUID())=>service.command({id,type,payload,threadId});
 return {service,store,base,send,events:()=>callbacks,run:()=>run};
}

it("runs the retention sweep periodically inside the host lifecycle", async()=>{
 const x=await setup({intervalMs:10,keepEvents:3,maxBatches:50});
 const first=(await x.send("thread.create",{title:"seed"})).result as {id:string};
 for(let i=0;i<8;i++)await x.send("thread.rename",{title:"rename "+i},first.id);
 const before=x.store.eventsAfter(0).length;
 expect(before).toBeGreaterThan(6);
 // The lifecycle timer — not any test-visible caller — performs the sweep.
 await expect.poll(()=>x.store.eventsAfter(0).some(event=>event.type==="store.retention.swept"),{timeout:5000,interval:10}).toBe(true);
 // Bounded retention: old replayable events are actually pruned by the pass.
 const floor=x.store.retentionFloor();
 expect(floor).toBeGreaterThan(1);
 expect(x.store.eventsAfter(0).length).toBeLessThan(before);
},15_000);

it("surfaces a failed sweep as a bounded diagnostic and retries on the next cadence", async()=>{
 // keepEvents:-1 fails Store validation on every cadence — the failure must be
 // observable as a bounded category, never raw exception text, and the cadence
 // must keep retrying rather than dying or looping tightly.
 const x=await setup({intervalMs:10,keepEvents:-1,maxBatches:50});
 await expect.poll(()=>x.store.eventsAfter(0).filter(event=>event.type==="store.retention.error").length,{timeout:5000,interval:10}).toBeGreaterThan(0);
 const first=x.store.eventsAfter(0).filter(event=>event.type==="store.retention.error")[0];
 const detail=JSON.stringify(first);
 expect(detail).toContain("INVALID_INPUT");
 expect(detail).not.toMatch(/keepEvents must be/);
 // Retried, not one-shot: more failures accumulate on later cadences.
 const count=x.store.eventsAfter(0).filter(event=>event.type==="store.retention.error").length;
 await expect.poll(()=>x.store.eventsAfter(0).filter(event=>event.type==="store.retention.error").length,{timeout:5000,interval:10}).toBeGreaterThan(count);
 void first;
 // A failing cadence never blocks shutdown cleanup.
 await x.service.dispose();
 expect(true).toBe(true);
},15_000);

it("cancels the retention cadence before the store closes", async()=>{
 const x=await setup({intervalMs:10,keepEvents:1,maxBatches:50});
 const first=(await x.send("thread.create",{title:"seed"})).result as {id:string};
 for(let i=0;i<4;i++)await x.send("thread.rename",{title:"rename "+i},first.id);
 await expect.poll(()=>x.store.eventsAfter(0).some(event=>event.type==="store.retention.swept"),{timeout:5000,interval:10}).toBe(true);
 await x.service.dispose();
 const countAtClose=x.store.eventsAfter(0).length;
 for(let i=0;i<3;i++)await x.send("thread.rename",{title:"post-close "+i},first.id).catch(()=>null);
 await new Promise(resolve=>setTimeout(resolve,120));
 // No further sweep after close: the pruned-floor never advances again.
 expect(x.store.eventsAfter(0).length).toBeGreaterThanOrEqual(countAtClose-1);
 const swept=x.store.eventsAfter(0).filter(event=>event.type==="store.retention.swept").length;
 await new Promise(resolve=>setTimeout(resolve,80));
 expect(x.store.eventsAfter(0).filter(event=>event.type==="store.retention.swept").length).toBe(swept);
},15_000);
