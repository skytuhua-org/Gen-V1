import {afterAll,beforeAll} from 'vitest';
import {build,type BuildOptions,type Loader,type Plugin} from 'esbuild';
import {createServer,type IncomingMessage,type Server,type ServerResponse} from 'node:http';
import type {AddressInfo} from 'node:net';
import {chromium,type Browser,type Page} from '@playwright/test';
import {closePageAfterTest} from './bundled-browser.ts';

export type BundledBrowserServer={browser:Browser;origin:string;newPage:()=>Promise<Page>};
type Options={scriptPath?:string|null;scriptContentType?:string;htmlContentType?:string;html?:string|((script:string)=>string);loader?:Record<string,Loader>;plugins?:Plugin[];timeout?:number;edgeOnWindows?:boolean;notFound?:boolean;jsx?:BuildOptions["jsx"];handle?:(request:IncomingMessage,response:ServerResponse,script:string)=>boolean};

export function useBundledBrowserServer(contents:string,options:Options={}):BundledBrowserServer{
 const fixture={} as BundledBrowserServer;let server:Server|undefined;
 beforeAll(async()=>{
  const bundle=await build({stdin:{contents,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,platform:'browser',format:'iife',jsx:options.jsx??'automatic',define:{'process.env.NODE_ENV':'"production"'},loader:{'.css':'empty',...options.loader},...(options.plugins?{plugins:options.plugins}:{})});
  const script=bundle.outputFiles[0]!.text;
  server=createServer((request,response)=>{
   const pathname=new URL(request.url??'/','http://localhost').pathname;
   if(options.scriptPath!==null&&request.url===(options.scriptPath??'/bundle.js')){response.setHeader('Content-Type',options.scriptContentType??'text/javascript; charset=utf-8');response.end(script);return}
   if(options.handle?.(request,response,script))return
   if(options.notFound&&pathname!=='/'){response.writeHead(404).end();return}
   response.setHeader('Content-Type',options.htmlContentType??'text/html; charset=utf-8');response.end(typeof options.html==='function'?options.html(script):options.html??'<!doctype html><div id="root"></div><script src="/bundle.js"></script>');
  });
  await new Promise<void>(resolve=>server!.listen(0,'127.0.0.1',resolve));fixture.origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fixture.browser=await chromium.launch({headless:true,...(options.edgeOnWindows&&process.platform==='win32'?{channel:'msedge'}:{})});
 },options.timeout);
 fixture.newPage=async()=>{const page=await fixture.browser.newPage();closePageAfterTest(page);return page;};
 afterAll(async()=>{try{await fixture.browser?.close()}finally{if(server?.listening)await new Promise<void>(resolve=>server!.close(()=>resolve()));}});
 return fixture;
}
