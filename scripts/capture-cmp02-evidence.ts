// CMP02 evidence capture: banner stacking/exit and scroll-indicator presence
// scenarios at a fixed SHA, recorded in msedge at 1920x1080/30fps H.264 with no
// burned titles or overlays. Matrix dimensions: zoom (device scale), theme.
// Usage: node node_modules/tsx/dist/cli.mjs scripts/capture-cmp02-evidence.ts <outdir> [--scenario name] [--zoom 1|1.25|1.5] [--theme dark|light]
import {sha256Hex} from './hashing.ts';
import {spawn, spawnSync, type ChildProcess} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {chromium} from '@playwright/test';
import {shellInit, shellRoute, shellSnapshot} from './capture-ui/shell-api';
import {serveTaskSplitLayout} from '../tests/e2e/task-interface-fixture';

const outdir=process.argv[2];
if(!outdir)throw new Error('usage: capture-cmp02-evidence.ts <outdir>');
mkdirSync(outdir,{recursive:true});
const arg=(name:string,fallback:string)=>{const index=process.argv.indexOf('--'+name);return index>=0?process.argv[index+1]!:fallback;};
const scenario=arg('scenario','banner-stack');
const zoom=Number(arg('zoom','1'));
const theme=arg('theme','dark');
const shape=arg('shape','full'); // full|narrow|short
const sha=spawnSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).stdout.trim();

const port=5537;
function startServer():ChildProcess{
 const vite=join('node_modules','.bin','vite.CMD');
 const args=existsSync(vite)?['--config','tests/e2e/conversation-find.vite.config.ts','--configLoader','runner','--port',String(port),'--strictPort']:['exec','vite','--config','tests/e2e/conversation-find.vite.config.ts','--configLoader','runner','--port',String(port),'--strictPort'];
 const cmd=existsSync(vite)?vite:'pnpm';
 const child=spawn(cmd,args,{stdio:'ignore',shell:process.platform==='win32'});
 child.on('error',err=>{console.error('vite spawn failed',err);process.exit(1);});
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
  const browser=await chromium.launch({channel:'msedge'});
  const context=await browser.newContext({
   viewport:shape==='narrow'?{width:Math.round(820/zoom),height:Math.round(1080/zoom)}:shape==='short'?{width:Math.round(1920/zoom),height:Math.round(560/zoom)}:{width:Math.round(1920/zoom),height:Math.round(1080/zoom)},
   recordVideo:{dir:outdir,size:{width:shape==='narrow'?Math.round(820/zoom):Math.round(1920/zoom),height:shape==='short'?Math.round(560/zoom):Math.round(1080/zoom)}},
   deviceScaleFactor:zoom,
   colorScheme:theme as 'dark'|'light',
  });
  const page=await context.newPage();
  const snapshot=shellSnapshot();
  if(scenario==='banner-stack'){
   snapshot.messages=Array.from({length:125},(_,i)=>({...snapshot.messages[0],id:'m'+i,content:('Workspace banner fixture row '+i+'. ').repeat(4),role:i%2?'user':'assistant'}));
  }else{
   snapshot.messages=Array.from({length:40},(_,i)=>({...snapshot.messages[0],id:'m'+i,content:('Scrollable transcript row '+i+'. ').repeat(5),role:i%2?'user':'assistant'}));
  }
  const failState={fail:false};
  await page.addInitScript({content:String(shellInit)});
  await page.route('**/api/**',route=>shellRoute(route,snapshot,failState.fail));
  await serveTaskSplitLayout(page,snapshot);
  await page.goto(`http://127.0.0.1:${port}/fixture`);
  await page.locator('.composer textarea').waitFor();
  await page.waitForTimeout(2000);

  if(scenario==='banner-stack'){
   console.log('SCENARIO banner-stack: synthetic host errors through concurrent channels');
   // Turn the host sour, then drive two distinct real channels close in time:
   // a composer send and an earlier-history load both fail through the app's own
   // error reporting, so the banners are genuine source-error driven rows.
   failState.fail=true;
   const input=page.locator('.composer textarea');
   await input.fill('First failing send');
   await input.press('Enter');
   await page.waitForTimeout(900);
   console.log('AFTER-SEND',await page.locator('.workspace-error').count(),await page.locator('[role=alert]').count());
   const send=page.getByRole('button',{name:'Send message',exact:true});
   await input.fill('Second failing send');
   if(await send.count())await send.click().catch(()=>{});else await input.press('Enter');
   await page.waitForTimeout(900);
   console.log('AFTER-SEND2',await page.locator('.workspace-error').count(),await page.locator('[role=alert]').count());
   await page.waitForTimeout(1500);
   const count=await page.locator('.workspace-error').count();
   console.log('BANNERS',count);
   const dismiss=page.locator('.workspace-error').first().getByRole('button',{name:'Dismiss error',exact:true});
   if(await dismiss.count())await dismiss.click();
   await page.waitForTimeout(1200);
   failState.fail=false;
   await page.waitForTimeout(2000);
  }else{
   // Indicator: scroll presence, then a held-thumb drag.
   console.log('SCENARIO indicator: enter, hold, drag, exit');
   const indicator=page.locator('.chat-scroll-indicator');
   await indicator.waitFor();
   await page.waitForTimeout(1500);
   const box=await indicator.boundingBox();
   if(box){
    await page.mouse.move(box.x+10,box.y+120);
    await page.mouse.down();
    await page.mouse.move(box.x+10,box.y+320,{steps:12});
    await page.waitForTimeout(900);
    await page.mouse.move(box.x+10,box.y+80,{steps:12});
    await page.waitForTimeout(900);
    await page.mouse.up();
   }
   await page.waitForTimeout(1500);
  }
  await context.close();
  await browser.close();
 }finally{
  server.kill();
 }
 const webms=readdirSync(outdir).filter(f=>f.endsWith('.webm')&&!f.startsWith('cmp02-')).map(f=>join(outdir,f));
 if(!webms.length)throw new Error('no video recorded');
 const webm=webms[0];
 const tag=`cmp02-${scenario}-z${Math.round(zoom*100)}-${theme}${shape!=='full'?'-'+shape:''}`;
 const mp4=join(outdir,`${tag}.mp4`);
 await new Promise<void>((res,rej)=>{
  const ff=spawn('ffmpeg',['-y','-i',webm,'-vf',shape==='full'?(zoom>1?'scale=1920:1080:flags=lanczos':'null'):'pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black','-c:v','libx264','-pix_fmt','yuv420p','-r','30','-an','-movflags','+faststart',mp4],{stdio:'ignore'});
  ff.on('error',rej);
  ff.on('close',code=>code===0?res():rej(new Error('ffmpeg exit '+code)));
 });
 const hash=sha256Hex(readFileSync(mp4));
 writeFileSync(join(outdir,`${tag}.captions.txt`),[
  `CMP02 ${scenario} evidence film`,
  `source_sha: ${sha}`,
  `scenario: ${scenario}, browser: msedge channel, theme: ${theme}, deviceScaleFactor: ${zoom}`,
  `format: 1920x1080 30fps H.264, no titles/overlays`,
  `sha256: ${hash}`,
 ].join('\n')+'\n');
 renameSync(webm,join(outdir,`${tag}.webm`));
 console.log('FILM',mp4);
 console.log('SHA256',hash);
}
main().catch(err=>{console.error(err);process.exit(1);});
