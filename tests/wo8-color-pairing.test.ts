import {describe, expect, it} from 'vitest';
import {readFileSync} from 'node:fs';
import {validateSurface} from '../packages/ui-catalog';

const css=readFileSync(new URL('../apps/web/src/styles.css',import.meta.url),'utf8');
const luminance=(hex:string)=>{
  const normalized=hex.length===4?`#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`:hex;
  const channels=normalized.slice(1).match(/.{2}/g)!.map(value=>parseInt(value,16)/255).map(value=>value<=.04045?value/12.92:((value+.055)/1.055)**2.4);
  return channels[0]*.2126+channels[1]*.7152+channels[2]*.0722;
};
const contrast=(a:string,b:string)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
const themes={
  light:{accent:['#3b5bdb','#e9edff'],success:['#06724f','#e2f5ed'],danger:['#c92a3e','#fff0f1'],warning:['#815400','#fff2d2'],category:['#6d3ea2','#f2eaff']},
  dark:{accent:['#91a7ff','#1b2440'],success:['#2dd4a0','#123329'],danger:['#ff6b7e','#3b2028'],warning:['#ffc247','#3c2c0c'],category:['#d0adff','#302340']},
};
describe('WO-8 fixed semantic colors',()=>{
  for(const [theme,pairs] of Object.entries(themes))it(`${theme} preserves the specified pairs and passes AA for text and meaningful marks`,()=>{
    const tokens:Record<string,string>={};
    for(const match of css.matchAll(/(:root(?:\[data-theme="dark"\])?)\s*\{([^}]+)\}/g)){
      if(theme==='light'&&match[1]!==':root')continue;
      for(const token of match[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g))tokens[token[1]]=token[2].trim();
    }
    const resolve=(key:string):string=>tokens[key].startsWith('var(')?resolve(tokens[key].slice(4,-1)):tokens[key];
    for(const [name,pair] of Object.entries(pairs)){
      const fg=resolve(`--${name}-fg`),bg=resolve(`--${name}-bg`);
      expect([fg,bg]).toEqual(pair);
      expect(contrast(fg,bg),`${theme} ${name} text`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(fg,bg),`${theme} ${name} mark`).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(resolve('--text'),resolve('--accent-bg'))).toBeGreaterThanOrEqual(4.5);
    // Neutral terminal states (ready/stopped/cancelled) use muted-on-subtle and stay readable.
    expect(contrast(resolve('--muted'),resolve('--subtle')),`${theme} neutral status text`).toBeGreaterThanOrEqual(4.5);
    // Fixed semantic pairs must not inherit a user-selected project accent.
    tokens['--accent']='#ffffff';expect(resolve('--accent-fg')).toBe(pairs.accent[0]);
  });
});
describe('T14 running semantics stay fixed under a custom accent',()=>{
 const read=(path:string)=>readFileSync(new URL(path,import.meta.url),'utf8');
 const runningRules=[
  ['../apps/web/src/task-interface.css',/\.status-running\s*\{([^}]+)\}/],
  ['../apps/web/src/relationship-graph.css',/\.graph-edge\.status-running\s*\{([^}]+)\}/],
  ['../apps/web/src/software-development.css',/\.software-state-running\s*\{([^}]+)\}/],
  ['../apps/web/src/software-development.css',/\.software-stage-node\.software-state-running\s*\{([^}]+)\}/],
  ['../apps/web/src/agents-workspace/agents-workspace.css',/\.agents-work-state\[data-state='RUNNING'\]\s*\{([^}]+)\}/],
 ] as const;
 it('running status references the fixed --accent-fg, never the customizable --accent',()=>{
  for(const [path,pattern] of runningRules){
   const match=read(path).match(pattern);
   expect(match,`${path} has a running-status rule`).not.toBeNull();
   const declaration=match![1];
   expect(declaration,`${path} running must use the fixed semantic blue`).toContain('var(--accent-fg)');
   expect(declaration,`${path} running must not use the customizable accent`).not.toMatch(/var\(--accent\)/);
  }
 });
 it('a custom project accent does not recolor the running status',()=>{
  const css=read('../apps/web/src/styles.css');
  const tokens:Record<string,string>={};
  for(const match of css.matchAll(/(:root(?:\[data-theme="dark"\])?)\s*\{([^}]+)\}/g)){
   if(match[1]!==':root')continue;
   for(const token of match[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g))tokens[token[1]]=token[2].trim();
  }
  // appearance.css overrides --accent with the user's project accent; the fixed
  // semantic pair must be unaffected.
  tokens['--accent']='#ff0000';
  const resolve=(key:string):string=>tokens[key].startsWith('var(')?resolve(tokens[key].slice(4,-1)):tokens[key];
  expect(resolve('--accent-fg')).toBe('#3b5bdb');
  expect(resolve('--accent-fg')).not.toBe('#ff0000');
 });
});
describe('T14 completed semantics use the fixed green, not an undefined token',()=>{
 const read=(path:string)=>readFileSync(new URL(path,import.meta.url),'utf8');
 it('agents completed/verified work state references the fixed --success-fg, never the undefined --ok',()=>{
  const css=read('../apps/web/src/agents-workspace/agents-workspace.css');
  const match=css.match(/\.agents-work-state\[data-state='COMPLETED_REPORTED'\][^{]*\{([^}]+)\}/);
  expect(match,'agents completed-state rule exists').not.toBeNull();
  const declaration=match![1];
  expect(declaration,'completed must use the fixed semantic green').toContain('var(--success-fg)');
  expect(declaration,'completed must not use the undefined --ok token').not.toMatch(/var\(--ok/);
 });
 for(const theme of ['light','dark'])it(`${theme} completed green text stays readable on the surface`,()=>{
  const css=read('../apps/web/src/styles.css');
  const tokens:Record<string,string>={};
  for(const match of css.matchAll(/(:root(?:\[data-theme="dark"\])?)\s*\{([^}]+)\}/g)){
   if(theme==='light'&&match[1]!==':root')continue;
   for(const token of match[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g))tokens[token[1]]=token[2].trim();
  }
  const resolve=(key:string):string=>tokens[key].startsWith('var(')?resolve(tokens[key].slice(4,-1)):tokens[key];
  const six=(hex:string)=>hex.length===4?'#'+[...hex.slice(1)].map(char=>char+char).join(''):hex;
  expect(contrast(six(resolve('--success-fg')),six(resolve('--surface'))),`${theme} completed text on surface`).toBeGreaterThanOrEqual(4.5);
 });
});
describe('T14 agents work-state stopped and needs-input semantics',()=>{
 const read=(path:string)=>readFileSync(new URL(path,import.meta.url),'utf8');
 const css=()=>read('../apps/web/src/agents-workspace/agents-workspace.css');
 it('INTERRUPTED is a neutral stopped state, never a red failure',()=>{
  // A resumable interruption must not share the FAILED red rule (agent status or work state).
  expect(css()).not.toMatch(/data-state=['"]interrupted['"]\][^{]*\{[^}]*var\(--danger/i);
 });
 it('WAITING_HUMAN uses the fixed needs-input amber',()=>{
  const match=css().match(/\.agents-work-state\[data-state='WAITING_HUMAN'\]\s*\{([^}]+)\}/);
  expect(match,'WAITING_HUMAN rule exists').not.toBeNull();
  expect(match![1],'needs-input must use the fixed amber').toContain('var(--warning-fg)');
 });
 it('working agent status uses the fixed running blue',()=>{
  const match=css().match(/(?:^|[,}])\s*\.agents-agent-state\[data-state="working"\](?=\s*(?:,|\{))[^{]*\{([^}]+)\}/);
  expect(match,'working agent-state rule exists').not.toBeNull();
  expect(match![1],'working must use the fixed running blue').toContain('var(--accent-fg)');
 });
 it('completed agent status uses the fixed green',()=>{
  const match=css().match(/\.agents-agent-state\[data-state="completed"\]\s*\{([^}]+)\}/);
  expect(match,'completed agent-state rule exists').not.toBeNull();
  expect(match![1],'completed must use the fixed green').toContain('var(--success-fg)');
 });
});
it('accepts explicit numeric column metadata without treating text codes as numbers',()=>{
  const spec={root:'table',elements:{table:{type:'Table',props:{rowsBinding:'rows',columns:[{key:'count',label:'Count',type:'number'},{key:'code',label:'Code'}]}}}};
  expect(()=>validateSurface(spec)).not.toThrow();
  expect(()=>validateSurface({...spec,elements:{table:{...spec.elements.table,props:{...spec.elements.table.props,columns:[{key:'count',label:'Count',type:'automatic'}]}}}})).toThrow();
});


it('renders catalog Timeline status aliases with fixed theme semantics under custom accents',async()=>{
 const {createElement}=await import('react'),{renderToStaticMarkup}=await import('react-dom/server');
 const {StateProvider,Renderer,VisibilityProvider,ActionProvider}=await import('@json-render/react'),{registry}=await import('../apps/web/src/registry');
 const {chromium}=await import('@playwright/test');
 const statuses=[['running','--accent-fg'],['working','--accent-fg'],['succeeded','--success'],['completed','--success'],['success','--success'],['failed','--danger'],['error','--danger'],['cancelled','--muted'],['stopped','--muted'],['needs-input','--pending'],['awaiting_input','--pending'],['prepared','--pending'],['pending','--pending'],['unknown','--pending'],['source-specific-state','--muted'],['constructor','--muted'],['__proto__','--muted']];
 const spec={root:'timeline',elements:{timeline:{type:'Timeline',props:{rowsBinding:'events'}}}};
 const html=renderToStaticMarkup(createElement(StateProvider,{initialState:{inputs:{events:statuses.map(([status])=>({status,title:'Supplied '+status}))},values:{}},children:createElement(VisibilityProvider,null,createElement(ActionProvider,null,createElement(Renderer,{spec,registry})))}));
 const browser=await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'msedge'}:{})}),page=await browser.newPage();
 try{
  await page.setContent(html);await page.addStyleTag({content:css.replace(/^@import[^;]+;/,'')+readFileSync(new URL('../apps/web/src/task-interface.css',import.meta.url),'utf8')});
  for(const theme of ['light','dark'])for(const accent of ['', '#ff00ff','#ffffff']){
   await page.evaluate(({theme,accent})=>{document.documentElement.dataset.theme=theme;document.documentElement.style.setProperty('--accent',accent);}, {theme,accent});
   const result=await page.locator('.timeline li').evaluateAll((rows,statuses)=>rows.map((row,index)=>{
    const probe=document.createElement('i');probe.style.color=`var(${statuses[index][1]})`;document.body.append(probe);const expected=getComputedStyle(probe).color;probe.remove();
    return {label:row.querySelector('small')?.textContent,title:row.querySelector('strong')?.textContent,color:getComputedStyle(row.querySelector('.timeline-dot')!).backgroundColor,expected};
   }),statuses);
   expect(result.map(row=>[row.label,row.title])).toEqual(statuses.map(([status])=>[status,'Supplied '+status]));
   expect(result.map(row=>row.color),`${theme} accent=${accent}`).toEqual(result.map(row=>row.expected));
  }
 }finally{await browser.close();}
},30000);

describe('3780-T02 semantic token remediation',()=>{
 const read=(path:string)=>readFileSync(new URL(path,import.meta.url),'utf8');
 const leasedFiles=[
  '../apps/web/src/styles.css','../apps/web/src/context-inspector.css','../apps/web/src/dependency-check.css',
  '../apps/web/src/thread-switcher.css','../apps/web/src/workspace-tools.css','../apps/web/src/exploration-tools.css',
  '../apps/web/src/task-interface.css','../apps/web/src/shell.css','../apps/web/src/connections.css',
  '../packages/ui-shell/tokens.css','../packages/ui-shell/controls.css',
 ];
 it('no undefined audit-named tokens remain in the affected files',()=>{
  const banned=[/--ui-overlay-z(?![\w-])/,/--ui-warning-text(?![\w-])/,/--ui-success-text(?![\w-])/,/--ui-muted(?![\w-])/,/--ui-text(?![\w-])/,/--ui-text-dim(?![\w-])/,/--ui-border(?![\w-])/,/--surface-hover(?![\w-])/,/--ui-accent(?![\w-])/,/--ui-accent-soft(?![\w-])/,/--ui-hover(?![\w-])/,/--ui-surface(?![\w-])/,/--ui-mono(?![\w-])/,/--ui-skeleton(?![\w-])/,/--warning(?![\w-])/,/--ok(?![\w-])/];
  for(const path of leasedFiles){
   const source=read(path);
   for(const pattern of banned){
    const uses=[...source.matchAll(new RegExp('var\\(\\s*'+pattern.source,'g'))];
    expect(uses.length,`${path} must not reference undefined token ${pattern.source}`).toBe(0);
   }
  }
 });
 const tokensFor=(theme:string)=>{
  const source=read('../apps/web/src/styles.css');
  const tokens:Record<string,string>={};
  for(const match of source.matchAll(/(:root(?:\[data-theme="dark"\])?)\s*\{([^}]+)\}/g)){
   if(theme==='light'&&match[1]!==':root')continue;
   if(theme==='dark'&&match[1]===':root'&&!match[0].startsWith(':root[data-theme')){for(const token of match[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g))tokens[token[1]]=token[2].trim();continue;}
   for(const token of match[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g))tokens[token[1]]=token[2].trim();
  }
  const resolve=(key:string):string=>{const value=tokens[key];return value&&value.startsWith('var(')?resolve(value.slice(4,-1).split(',')[0].trim()):value;};
  return resolve;
 };
 for(const theme of ['light','dark'])describe(`${theme} theme replacement contrast`,()=>{
  it('semantic foregrounds read at AA on the surface',()=>{
   const resolve=tokensFor(theme);
   const surface=resolve('--surface');
   for(const fg of ['--warning-fg','--success-fg','--muted','--text','--accent-fg','--danger-fg','--category-fg']){
    expect(contrast(resolve(fg),surface),`${theme} ${fg} on --surface`).toBeGreaterThanOrEqual(4.5);
   }
  });
  it('status marks and focus ring meet 3:1 non-text contrast',()=>{
   const resolve=tokensFor(theme);
   const surface=resolve('--surface');
   expect(contrast(resolve('--success'),surface),`${theme} success dot`).toBeGreaterThanOrEqual(3);
   expect(contrast(resolve('--muted'),surface),`${theme} focus ring (--ui-focus-ring resolves to --muted)`).toBeGreaterThanOrEqual(3);
  });
 });
 it('no global input/textarea outline suppression remains; wrapper-scoped suppression only',()=>{
  const source=read('../apps/web/src/styles.css');
  expect(source).not.toMatch(/input:focus-visible,textarea:focus-visible\s*\{\s*outline:\s*none/);
  expect(source).toMatch(/\.composer-input>textarea:focus-visible[^{]*\{[^}]*outline:\s*none/);
  expect(source).toMatch(/\.search-field[^{]*input:focus-visible[^{]*\{[^}]*outline:\s*none/);
 });
 it('wrappers that suppress child outlines supply their own measured focus-within ring',()=>{
  const shell=read('../apps/web/src/shell.css');
  expect(shell).toMatch(/\.composer:focus-within\s*\{[^}]*border-color:\s*var\(--ui-focus-ring/);
  const styles=read('../apps/web/src/styles.css');
  expect(styles).toMatch(/\.search-field:focus-within\s*\{[^}]*outline:\s*2px solid var\(--ui-focus-ring/);
 });
 it('popup options use a distinct focus outline, not background alone',()=>{
  const controls=read('../packages/ui-shell/controls.css');
  const match=controls.match(/\.ui-control-popup \.ui-control-option:focus-visible\s*\{([^}]+)\}/);
  expect(match,'popup option focus rule exists').not.toBeNull();
  expect(match![1]).toContain('outline: 2px solid var(--ui-focus-ring)');
  expect(match![1]).not.toMatch(/outline:\s*none/);
 });
 it('context popovers layer within the popup band, never above the toaster',()=>{
  const inspector=read('../apps/web/src/context-inspector.css');
  expect(inspector).not.toContain('--ui-overlay-z');
  const detail=inspector.match(/\.context-category-detail\.ui-popover\s*\{([^}]+)\}/);
  expect(detail,'detail popover rule exists').not.toBeNull();
  expect(detail![1]).toContain('z-index:calc(var(--ui-popup-layer) + 1)');
 });
 it('app-level data-motion reduced/off variants accompany media-only motion rules in the affected files',()=>{
  for(const path of ['../apps/web/src/dependency-check.css','../apps/web/src/thread-switcher.css','../apps/web/src/connections.css','../apps/web/src/exploration-tools.css','../apps/web/src/shell.css']){
   const source=read(path);
   if(!source.includes('prefers-reduced-motion'))continue;
   expect(source,`${path} honours the app data-motion attribute`).toContain('[data-motion="reduced"]');
  }
 });
});
