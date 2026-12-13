// ANC04 evidence capture: records the actual-App reading-position behavior under
// above-viewport content growth at a fixed SHA. Run once on the pre-fix main SHA
// and once on the ANC04 branch SHA; both runs produce 1920x1080 H.264 films plus
// external captions/hashes. No titles or overlays are burned into the footage.
// Usage: node_modules/.bin/tsx scripts/capture-anc04-reading-film.ts <label> <outdir>
import {spawn, spawnSync, type ChildProcess} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {chromium} from '@playwright/test';
import {shellInit, shellRoute, shellSnapshot} from './capture-ui/shell-api';
import {serveTaskSplitLayout} from '../tests/e2e/task-interface-fixture';

const label=process.argv[2];
const outdir=process.argv[3];
if(!label||!outdir)throw new Error('usage: capture-anc04-reading-film.ts <label> <outdir>');
mkdirSync(outdir,{recursive:true});
const sha=spawnSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).stdout.trim();

const port=5531;
function startServer():ChildProcess{
 const vite=join('node_modules','.bin','vite.CMD');
 const cmd=existsSync(vite)?vite:'pnpm';
 const args=existsSync(vite)?['--config','tests/e2e/conversation-find.vite.config.ts','--configLoader','runner','--port',String(port),'--strictPort']:['exec','vite','--config','tests/e2e/conversation-find.vite.config.ts','--configLoader','runner','--port',String(port),'--strictPort'];
 const child=spawn(cmd,args,{stdio:'ignore',shell:process.platform==='win32'});
 child.on('error',err=>{console.error('vite server spawn failed',err);process.exit(1);});
 return child;
}
async function waitServer(timeout=60000){
 const start=Date.now();
 while(Date.now()-start<timeout){
  try{const res=await fetch(`http://127.0.0.1:${port}/fixture`);if(res.status<500)return;}catch{}
  await new Promise(r=>setTimeout(r,500));
 }
 throw new Error('vite server did not start');
}

async function main(){
 const server=startServer();
 try{
  await waitServer();
  const browser=await chromium.launch();
  const context=await browser.newContext({
   viewport:{width:1920,height:1080},
   recordVideo:{dir:outdir,size:{width:1920,height:1080}},
   deviceScaleFactor:1,
  });
  const page=await context.newPage();
  const snapshot=shellSnapshot();
  snapshot.messages=Array.from({length:40},(_,i)=>({...snapshot.messages[0],id:'m'+i,content:(`Transcript row ${i} content. `).repeat(8),role:i%2===0?'user':'assistant'}));
  await page.addInitScript({content:String(shellInit)});
  await page.route('**/api/**',route=>shellRoute(route,snapshot,false));
  await serveTaskSplitLayout(page,snapshot);
  await page.goto(`http://127.0.0.1:${port}/fixture`);
  await page.locator('.composer textarea').waitFor();
  await page.waitForTimeout(2500);
  // Detach to a genuine reading position with real wheel input.
  await page.locator('.conversation-scroll').hover();
  await page.mouse.wheel(0,-2400);
  await page.waitForTimeout(2500);
  // Grow an earlier row above the viewport; hold the result for inspection.
  const probe=()=>page.evaluate(()=>{
   const el=document.querySelector<HTMLElement>('.conversation-scroll')!;
   const rows=[...el.querySelectorAll<HTMLElement>('[data-message-id]')];
   const base=el.getBoundingClientRect().top;
   const visible=rows.find(row=>{const rect=row.getBoundingClientRect();return rect.bottom-base>0&&rect.top-base<el.clientHeight;})!;
   return {id:visible.dataset.messageId,offset:visible.getBoundingClientRect().top-base,scrollTop:el.scrollTop};
  });
  const pre=await probe();
  console.log('PRE',JSON.stringify(pre));
  await page.evaluate(()=>{
   // Width reflow: narrow the transcript column so every row rewraps.
   const el=document.querySelector<HTMLElement>('.conversation-scroll')!;
   el.style.maxWidth='520px';
  });
  await page.waitForTimeout(4000);
  const post=await probe();
  console.log('POST',JSON.stringify(post));
  await context.close();
  await browser.close();
 }finally{
  server.kill();
 }
 // Finalize the film: single newest webm in outdir -> h264 mp4 + captions + hashes.
 const webms=readdirSync(outdir).filter(f=>f.endsWith('.webm')&&!f.startsWith('anc04-reading-')).map(f=>join(outdir,f));
 if(!webms.length)throw new Error('no video recorded');
 const webm=webms[0];
 const mp4=join(outdir,`anc04-reading-${label}.mp4`);
 await new Promise<void>((res,rej)=>{
  const ff=spawn('ffmpeg',['-y','-i',webm,'-c:v','libx264','-pix_fmt','yuv420p','-r','30','-an','-movflags','+faststart',mp4],{stdio:'ignore'});
  ff.on('error',rej);
  ff.on('close',code=>code===0?res():rej(new Error('ffmpeg exit '+code)));
 });
 const hash=createHash('sha256').update(readFileSync(mp4)).digest('hex');
 const captions=[
  `ANC04 reading-anchor evidence film: ${label}`,
  `source_sha: ${sha}`,
  `scenario: actual-App transcript, genuine wheel-detached reading position, then the transcript column width narrows so every row rewraps`,
  `expectation: ${label==='after'?'the reading row keeps its viewport offset within 1px (scroll compensates)':'the reading content jumps with the reflow (no compensation)'}`,
  `format: 1920x1080, 30fps, H.264, no titles/overlays`,
  `sha256: ${hash}`,
 ].join('\n');
 writeFileSync(join(outdir,`anc04-reading-${label}.captions.txt`),captions+'\n');
 renameSync(webm,join(outdir,`anc04-reading-${label}.webm`));
 console.log('FILM',mp4);
 console.log('SHA256',hash);
}
main().catch(err=>{console.error(err);process.exit(1);});
