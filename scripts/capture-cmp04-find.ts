// CMP04 evidence capture: ConversationFind retained-presence motion — open/close/
// rapid-reversal — recorded in msedge at 1920x1080/30fps H.264, no burned overlays.
// Usage: node node_modules/tsx/dist/cli.mjs scripts/capture-cmp04-find.ts <outdir> [--theme dark|light]
import {sha256Hex} from './hashing.ts';
import {spawn, spawnSync, type ChildProcess} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {chromium} from '@playwright/test';
import {shellInit, shellRoute, shellSnapshot} from './capture-ui/shell-api';
import {serveTaskSplitLayout} from '../tests/e2e/task-interface-fixture';

const outdir=process.argv[2];
if(!outdir)throw new Error('usage: capture-cmp04-find.ts <outdir>');
mkdirSync(outdir,{recursive:true});
const arg=(name:string,fallback:string)=>{const index=process.argv.indexOf('--'+name);return index>=0?process.argv[index+1]!:fallback;};
const theme=arg('theme','dark');
const shape=arg('shape','full');
const zoom=Number(arg('zoom','1'));
const sha=spawnSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).stdout.trim();

const port=5539;
function startServer():ChildProcess{
 const vite=join('node_modules','.bin','vite.CMD');
 const args=existsSync(vite)?['--config','tests/e2e/conversation-find.vite.config.ts','--configLoader','runner','--port',String(port),'--strictPort']:['exec','vite','--config','tests/e2e/conversation-find.vite.config.ts','--configLoader','runner','--port',String(port),'--strictPort'];
 const child=spawn(existsSync(vite)?vite:'pnpm',args,{stdio:'ignore',shell:process.platform==='win32'});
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
  snapshot.messages=Array.from({length:12},(_,i)=>({...snapshot.messages[0],id:'m'+i,content:('Searchable transcript row '+i+' with workspace phrases. ').repeat(3),role:i%2?'user':'assistant'}));
  await page.addInitScript({content:String(shellInit)});
  await page.route('**/api/**',route=>shellRoute(route,snapshot,false));
  await serveTaskSplitLayout(page,snapshot);
  await page.goto(`http://127.0.0.1:${port}/fixture`);
  await page.locator('.composer textarea').waitFor();
  await page.waitForTimeout(2000);
  // Enter: open find, type a query so highlights paint.
  await page.locator('.composer textarea').focus();
  await page.keyboard.press('Control+f');
  await page.waitForTimeout(700);
  await page.keyboard.type('workspace',{delay:60});
  await page.waitForTimeout(1500);
  // Exit: close, then reopen mid-exit for the rapid-reversal row.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(70);
  await page.keyboard.press('Control+f');
  await page.waitForTimeout(1400);
  // Final close: uninterrupted exit settles.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1600);
  console.log('PRESENCE-FINAL',await page.locator('.conversation-find-presence').count());
  await context.close();
  await browser.close();
 }finally{
  server.kill();
 }
 const webms=readdirSync(outdir).filter(f=>f.endsWith('.webm')&&!f.startsWith('cmp04-')).map(f=>join(outdir,f));
 if(!webms.length)throw new Error('no video recorded');
 const webm=webms[0];
 const tag=`cmp04-find-presence-${theme}${shape!=='full'?'-'+shape:''}${zoom>1?'-z'+Math.round(zoom*100):''}`;
 const mp4=join(outdir,`${tag}.mp4`);
 await new Promise<void>((res,rej)=>{
  const ff=spawn('ffmpeg',['-y','-i',webm,'-vf',shape==='full'?(zoom>1?'scale=1920:1080:flags=lanczos':'null'):'pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black','-c:v','libx264','-pix_fmt','yuv420p','-r','30','-an','-movflags','+faststart',mp4],{stdio:'ignore'});
  ff.on('error',rej);
  ff.on('close',code=>code===0?res():rej(new Error('ffmpeg exit '+code)));
 });
 const hash=sha256Hex(readFileSync(mp4));
 writeFileSync(join(outdir,`${tag}.captions.txt`),[
  `CMP04 find-presence evidence film`,
  `source_sha: ${sha}`,
  `scenario: Ctrl+F enter with typed query, close, rapid reopen inside the exit window (reversal row), final uninterrupted close. browser: msedge channel, theme: ${theme}, zoom: 100%`,
  `format: 1920x1080 30fps H.264, no titles/overlays`,
  `sha256: ${hash}`,
 ].join('\n')+'\n');
 renameSync(webm,join(outdir,`${tag}.webm`));
 console.log('FILM',mp4);
 console.log('SHA256',hash);
}
main().catch(err=>{console.error(err);process.exit(1);});
