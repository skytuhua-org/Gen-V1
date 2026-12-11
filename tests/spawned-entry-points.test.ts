import {existsSync,mkdirSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,relative,resolve,sep} from 'node:path';
import {expect,it} from 'vitest';
import ts from 'typescript';
import inventory from '../scripts/spawned-entry-points.json';

type InventoryEntry={
 path:string;
 kind:string;
 coverage:'direct'|'launcher'|'waived';
 evidence:string[];
 notes:string;
 expires?:string;
};
type InventoryDocument={version:number;entries:InventoryEntry[]};

const root=resolve(import.meta.dirname,'..');
const posix=(path:string)=>path.split(sep).join('/');
const sourceExtensions=new Set(['.ts','.tsx','.js','.mjs']);
const entryExtensions=new Set([...sourceExtensions,'.py','.cs','.ps1']);

function walk(directory:string):string[]{
 const out:string[]=[];
 for(const item of readdirSync(directory,{withFileTypes:true})){
  if(['node_modules','dist','generated','.git'].includes(item.name))continue;
  const path=resolve(directory,item.name);
  if(item.isDirectory())out.push(...walk(path));
  else if(item.isFile())out.push(path);
 }
 return out;
}

function resolveInsideRepository(spec:string,owner:string):string|null{
 const target=resolve(dirname(owner),spec);
 if(!existsSync(target))return null;
 const rel=posix(relative(root,target));
 if(rel.startsWith('..')||!/^(?:apps|packages)\//.test(rel))return null;
 return entryExtensions.has(rel.slice(rel.lastIndexOf('.')))?rel:null;
}

function scanSpawnedEntries():string[]{
 // scripts/** already force-reruns every test in vitest.config.ts; this inventory
 // covers product entries that can otherwise evade the module-import graph.
 const found=new Map<string,string>();
 const relativeUrl=/new\s+URL\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g;
 const spawnedPythonPath=/['"]((?:packages|apps)\/[^'"]*worker\.py)['"]/g;
 const repoEntryPath=/['"]((?:apps|packages)\/[^'"]+\.(?:ts|tsx|js|mjs|py|cs|ps1))['"]/g;
 const files:{file:string;text:string}[]=[];
 for(const base of ['apps','packages']){
  for(const file of walk(resolve(root,base))){
   if(sourceExtensions.has(file.slice(file.lastIndexOf('.'))))files.push({file,text:readFileSync(file,'utf8')});
  }
 }
 const add=(spec:string,owner:string)=>{
  const path=resolveInsideRepository(spec,owner);
  if(path)found.set(path,posix(relative(root,owner)));
 };
 const addRepoPath=(path:string,owner:string)=>{
  if(existsSync(resolve(root,path)))found.set(path,posix(relative(root,owner)));
 };
 // Sidecar argument helpers are often defined in a small policy module and then
 // passed to spawn/fork in another file. Parse function and arrow-function
 // bodies so a multiline helper cannot hide a child entry from this scan.
 const helperPaths=new Map<string,string[]>();
 const syntaxKind=(file:string)=>file.endsWith('.tsx')?ts.ScriptKind.TSX:file.endsWith('.js')||file.endsWith('.mjs')?ts.ScriptKind.JS:ts.ScriptKind.TS;
 const asts=new Map<string,ts.SourceFile>();
 for(const {file,text} of files){
  const ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,syntaxKind(file));
  asts.set(file,ast);
  const visit=(node:ts.Node)=>{
   const addHelper=(name:ts.Identifier|undefined,body:ts.Node|undefined)=>{
    if(!name||!body)return;
    const paths=[...body.getText(ast).matchAll(repoEntryPath)].map(match=>match[1]);
    if(paths.length)helperPaths.set(name.text,[...new Set([...helperPaths.get(name.text)??[],...paths])]);
   };
   if(ts.isFunctionDeclaration(node))addHelper(node.name,node.body);
   if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.initializer&&(ts.isArrowFunction(node.initializer)||ts.isFunctionExpression(node.initializer)))addHelper(node.name,node.initializer.body);
   ts.forEachChild(node,visit);
  };
  visit(ast);
 }
 const joinedEntries=(ast:ts.SourceFile):string[]=>{
  const entries:string[]=[];
  const visit=(node:ts.Node)=>{
   if(ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==='join'){
    for(const arg of node.arguments)if(ts.isStringLiteralLike(arg)&&/^(?:apps|packages)\//.test(arg.text)&&/\.(?:ts|tsx|js|mjs|py|cs|ps1)$/.test(arg.text))entries.push(arg.text);
   }
   ts.forEachChild(node,visit);
  };
  visit(ast);
  return entries;
 };
 const referencedHelpers=(ast:ts.SourceFile):Set<string>=>{
  const helpers=new Set<string>(),namedImports=new Map<string,string>(),namespaceImports=new Set<string>();
  for(const statement of ast.statements){
   if(!ts.isImportDeclaration(statement)||!statement.importClause)continue;
   if(statement.importClause.namedBindings){
    if(ts.isNamespaceImport(statement.importClause.namedBindings))namespaceImports.add(statement.importClause.namedBindings.name.text);
    if(ts.isNamedImports(statement.importClause.namedBindings))for(const item of statement.importClause.namedBindings.elements)namedImports.set(item.name.text,(item.propertyName??item.name).text);
   }
  }
  const record=(local:string)=>{
   const imported=namedImports.get(local)??local;
   if(helperPaths.has(imported))helpers.add(imported);
  };
  const visit=(node:ts.Node)=>{
   if(ts.isIdentifier(node))record(node.text);
   if(ts.isPropertyAccessExpression(node)&&ts.isIdentifier(node.expression)&&namespaceImports.has(node.expression.text)&&helperPaths.has(node.name.text))helpers.add(node.name.text);
   ts.forEachChild(node,visit);
  };
  visit(ast);
  return helpers;
 };
 for(const {file,text} of files){
  const specs=[...text.matchAll(relativeUrl)].map(match=>match[1]);
  const launchesProcess=/\b(?:spawn|spawnSync|fork|execFile)\s*\(/.test(text);
  const launchesWorker=/new\s+Worker\s*\(/.test(text);
  const installsPreload=text.includes('TRUSTED_MODULE_PRELOAD_ARGUMENTS');
  if(launchesProcess||launchesWorker||installsPreload)for(const spec of specs)add(spec,file);
  // Compiled C# child sources are launcher inputs even when compilation or the
  // approved executable path is indirect. Treat each source reference as an
  // entry because omitting it would let child behavior evade test selection.
  for(const spec of specs)if(spec.endsWith('.cs')||/(?:worker|supervisor)\.py$/.test(spec))add(spec,file);
  if(launchesProcess){
   for(const match of text.matchAll(spawnedPythonPath))addRepoPath(match[1],file);
   // Repo-rooted join(...) literals in a launching file are child executable
   // arguments or executable payloads (for example the desktop sidecar and
   // integration provider), not import-graph edges.
   for(const path of joinedEntries(asts.get(file)!))addRepoPath(path,file);
   // Follow sidecar-argument helpers referenced by this launching
   // file. This catches nodeSidecarArguments/desktopSignInArguments without
   // requiring the policy helper itself to contain the spawn call.
   for(const helper of referencedHelpers(asts.get(file)!)){
    for(const path of helperPaths.get(helper)!)addRepoPath(path,file);
   }
  }
 }
 return [...found.keys()].sort();
}

function record(value:unknown):value is Record<string,unknown>{return typeof value==='object'&&value!==null&&!Array.isArray(value);}

function inventoryErrors(value:unknown,detected:string[],now=Date.now()):string[]{
 const errors:string[]=[];
 if(!record(value)||value.version!==1||!Array.isArray(value.entries))return ['inventory must be a version-1 object with entries'];
 const entries=value.entries as unknown[];
 const paths=new Set<string>();
 for(const [index,item] of entries.entries()){
  if(!record(item)){errors.push(`entry ${index} is not an object`);continue;}
  const keys=Object.keys(item).sort(),allowed=['coverage','evidence','expires','kind','notes','path'];
  if(keys.some(key=>!allowed.includes(key)))errors.push(`entry ${index} has an unknown key`);
  if(typeof item.path!=='string'||!item.path.match(/^(apps|packages)\//)){errors.push(`entry ${index} has an invalid path`);continue;}
  if(paths.has(item.path))errors.push(`${item.path} is duplicated`);
  paths.add(item.path);
  if(!existsSync(resolve(root,item.path)))errors.push(`${item.path} does not exist`);
  if(typeof item.kind!=='string'||!item.kind)errors.push(`${item.path} has no kind`);
  if(item.coverage!=='direct'&&item.coverage!=='launcher'&&item.coverage!=='waived')errors.push(`${item.path} has invalid coverage`);
  if(!Array.isArray(item.evidence)||!item.evidence.length||item.evidence.some(path=>typeof path!=='string'||!existsSync(resolve(root,path))))errors.push(`${item.path} has missing evidence`);
  if(typeof item.notes!=='string'||item.notes.length<20)errors.push(`${item.path} has no exact rationale`);
  if(item.coverage==='waived'){
   if(typeof item.expires!=='string'||!Number.isFinite(Date.parse(item.expires)))errors.push(`${item.path} waiver has no valid expiry`);
   else if(Date.parse(item.expires)<=now)errors.push(`${item.path} waiver is expired`);
  }else if(item.expires!==undefined)errors.push(`${item.path} has expiry without waiver`);
 }
 const sorted=[...paths].sort();
 if(JSON.stringify([...paths])!==JSON.stringify(sorted))errors.push('entries are not sorted by path');
 const missing=detected.filter(path=>!paths.has(path)),extra=[...paths].filter(path=>!detected.includes(path));
 for(const path of missing)errors.push(`${path} is spawned but unregistered`);
 for(const path of extra)errors.push(`${path} is registered but not detected as spawned`);
 return errors;
}

const detected=scanSpawnedEntries();
const typedInventory=inventory as InventoryDocument;

it('registers exactly the spawned entry points detectable in source',()=>{
 expect(inventoryErrors(inventory,detected)).toEqual([]);
 expect(typedInventory.entries.map(entry=>entry.path).sort()).toEqual(detected);
});

it('ignores generated non-source payloads outside the spawned-entry inventory domain',()=>{
 const externalPayload=resolve(root,'.harness-tool-bundles/test-entry.exe');
 const internalPayload=resolve(root,'packages/capabilities/generated-test-entry.exe');
 mkdirSync(dirname(externalPayload),{recursive:true});
 writeFileSync(externalPayload,'generated');
 writeFileSync(internalPayload,'generated');
 try{
  expect(resolveInsideRepository('../../.harness-tool-bundles/test-entry.exe',resolve(root,'packages/capabilities/process.ts'))).toBeNull();
  expect(resolveInsideRepository('./generated-test-entry.exe',resolve(root,'packages/capabilities/process.ts'))).toBeNull();
 }finally{
  rmSync(externalPayload,{force:true});
  rmSync(internalPayload,{force:true});
 }
});

it('accepts the audit-named and indirectly constructed entries explicitly',()=>{
 const paths=new Set(typedInventory.entries.map(entry=>entry.path));
 for(const path of [
  'apps/server/main.ts',
  'packages/core/windows-appcontainer-launcher.cs',
  'packages/integrations/promptfoo-provider.mjs',
  'packages/integrations/python-entry.py',
  'packages/runtime-login/index.ts',
  'packages/runtime-official/history-command.ts',
  'packages/runtime/tool-program-worker-child.mjs',
 ])expect(paths.has(path),path).toBe(true);
});

it('fails closed for an unregistered spawned entry',()=>{
 const copy=structuredClone(inventory) as InventoryDocument;
 copy.entries=copy.entries.filter(entry=>entry.path!=='packages/runtime-official/history-command.ts');
 expect(inventoryErrors(copy,detected)).toContain('packages/runtime-official/history-command.ts is spawned but unregistered');
});

it('fails closed when an indirectly constructed entry is omitted',()=>{
 for(const path of [
  'apps/server/main.ts',
  'packages/core/windows-appcontainer-launcher.cs',
  'packages/integrations/promptfoo-provider.mjs',
  'packages/integrations/python-entry.py',
  'packages/runtime-login/index.ts',
 ]){
  const copy=structuredClone(inventory) as InventoryDocument;
  copy.entries=copy.entries.filter(entry=>entry.path!==path);
  expect(inventoryErrors(copy,detected),path).toContain(`${path} is spawned but unregistered`);
 }
});

it('fails closed for an expired waiver',()=>{
 const copy=structuredClone(inventory) as InventoryDocument;
 copy.entries[0]={...copy.entries[0],coverage:'waived',expires:'2026-01-01T00:00:00Z'};
 expect(inventoryErrors(copy,detected)).toContain(`${copy.entries[0].path} waiver is expired`);
});

it('keeps non-extension-covered spawned entries in the narrow force-rerun set',()=>{
 const config=readFileSync(resolve(root,'vitest.config.ts'),'utf8');
 const extensionCovered=/\.(py|ps1)$/;
 for(const entry of typedInventory.entries){
  if(extensionCovered.test(entry.path))continue;
  expect(config).toContain(`"**/${entry.path}"`);
 }
});
