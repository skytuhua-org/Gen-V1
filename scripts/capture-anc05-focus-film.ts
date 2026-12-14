// ANC05 evidence capture: records keyboard activation of the final earlier-history
// button at a fixed SHA. Run once on the pre-fix main SHA and once on the ANC05
// branch SHA; both runs produce 1920x1080 H.264 films plus external captions/hashes.
// No titles or overlays are burned into the footage.
// Usage: node_modules/.bin/tsx scripts/capture-anc05-focus-film.ts <label> <outdir>
import {spawn, spawnSync, type ChildProcess} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {chromium} from '@playwright/test';
import {shellInit, shellRoute, shellSnapshot} from './capture-ui/shell-api';
import {serveTaskSplitLayout} from '../tests/e2e/task-interface-fixture';

const label=process.argv[2];
const outdir=process.argv[3];
if(!label||!outdir)throw new Error('usage: capture-anc05-focus-film.ts <label> <outdir>');
mkdirSync(outdir,{recursive:true});
const sha=spawnSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).stdout.trim();

const port=5532;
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
  snapshot.messages=Array.from({length:125},(_,i)=>({...snapshot.messages[0],id:'m'+i,content:(`Transcript row ${i} content. `).repeat(6),role:i%2===0?'user':'assistant'}));
  await page.addInitScript({content:String(shellInit)});
  await page.route('**/api/**',route=>shellRoute(route,snapshot,false));
  await serveTaskSplitLayout(page,snapshot);
  await page.goto(`http://127.0.0.1:${port}/fixture`);
  const button=page.getByRole('button',{name:'Load earlier messages',exact:true});
  await button.waitFor();
  await page.waitForTimeout(2500);
  const probe=()=>page.evaluate(()=>{
   const active=document.activeElement;
   const el=document.querySelector<HTMLElement>('.conversation-scroll');
   return {
    active:active?`${active.tagName}.${(active as HTMLElement).className}`:'none',
    scrollportFocused:active===el,
    buttons:[...document.querySelectorAll('button')].filter(b=>b.textContent?.includes('Load earlier messages')).length,
    scrollTop:el?.scrollTop,
    rows:document.querySelectorAll('[data-message-id]').length,
   };
  });
  // Establish keyboard modality so focus rings render, then focus the button.
  await page.keyboard.press('Shift');
  await button.evaluate((el:HTMLElement)=>el.focus());
  await page.waitForTimeout(1200);
  console.log('ARMED',JSON.stringify(await probe()));
  // Keyboard-activate through every cached page until the button disappears.
  for(let i=0;i<5;i+=1){
   await page.keyboard.press('Enter');
   await page.waitForTimeout(1100);
   console.log('PAGE'+i,JSON.stringify(await probe()));
   if((await button.count())===0)break;
  }
  await page.waitForTimeout(2500);
  console.log('FINAL',JSON.stringify(await probe()));
  await context.close();
  await browser.close();
 }finally{
  server.kill();
 }
 const webms=readdirSync(outdir).filter(f=>f.endsWith('.webm')&&!f.startsWith('anc05-focus-')).map(f=>join(outdir,f));
 if(!webms.length)throw new Error('no video recorded');
 const webm=webms[0];
 const mp4=join(outdir,`anc05-focus-${label}.mp4`);
 await new Promise<void>((res,rej)=>{
  const ff=spawn('ffmpeg',['-y','-i',webm,'-c:v','libx264','-pix_fmt','yuv420p','-r','30','-an','-movflags','+faststart',mp4],{stdio:'ignore'});
  ff.on('error',rej);
  ff.on('close',code=>code===0?res():rej(new Error('ffmpeg exit '+code)));
 });
 const hash=createHash('sha256').update(readFileSync(mp4)).digest('hex');
 const captions=[
  `ANC05 history-focus evidence film: ${label}`,
  `source_sha: ${sha}`,
  `scenario: actual-App transcript with 125 fixture messages, keyboard-modality focus on the Load earlier messages button, then repeated Enter activations until the final page removes the button`,
  `expectation: ${label==='after'?'focus moves once to the conversation scrollport (visible focus ring) and stays there':'focus is lost to the document body when the button disappears (no focus anywhere)'}`,
  `format: 1920x1080, 30fps, H.264, no titles/overlays`,
  `sha256: ${hash}`,
 ].join('\n');
 writeFileSync(join(outdir,`anc05-focus-${label}.captions.txt`),captions+'\n');
 renameSync(webm,join(outdir,`anc05-focus-${label}.webm`));
 console.log('FILM',mp4);
 console.log('SHA256',hash);
}
main().catch(err=>{console.error(err);process.exit(1);});
