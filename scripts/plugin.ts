import {readFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {homedir,userInfo} from 'node:os';
import {resolveDataDir} from '../packages/host-environment/index.ts';
import {installPluginPackage,removePlugin,readPluginIndex,verifyPluginPackage} from '../packages/plugins/installation.ts';
import {hostFlagEnabled} from '../packages/core/host-flags.ts';
import {openEffectKey,type EffectKeyCustody} from '../packages/core/host-effect-authenticator.ts';
import {createOsvAdvisoryDatabase} from '../packages/plugins/osv-advisory.ts';
import {createStoreScreeningCache} from '../packages/plugins/screening-cache.ts';
import {PluginScreeningExceptionAuthority} from '../packages/plugins/screening-exception.ts';
import {Store} from '../packages/storage/store.ts';
const [action,...args]=process.argv.slice(2),root=resolve(process.env.HARNESS_PLUGIN_DIR??join(process.env.LOCALAPPDATA??homedir(),'GenV1','plugins'));
const version=JSON.parse(await readFile(resolve('package.json'),'utf8')).version as string;
const dataDir=resolveDataDir(process.env,homedir());
async function exceptionAuthority(){
 let store:Store|undefined,custody:EffectKeyCustody|undefined;
 try{
  store=new Store(dataDir);custody=await openEffectKey(dataDir);
  return {store,custody,authority:new PluginScreeningExceptionAuthority(store,custody.authenticator,{account:()=>userInfo().username})};
 }catch(error){store?.close();if(custody)await custody.close().catch(()=>{});throw error;}
}
if(action==='install'&&(args.length===2||args.length===3)){
 const grantId=args[2],flag=hostFlagEnabled('security.executionProfilesV1');
 if(grantId&&!flag)throw Error('A screening exception requires security.executionProfilesV1.');
 let cache:ReturnType<typeof createStoreScreeningCache>|undefined,exception:Awaited<ReturnType<typeof exceptionAuthority>>|undefined;
 if(grantId)exception=await exceptionAuthority().catch(()=>{throw Error('The protected operator exception authority is unavailable. Start Gen with protected effect authority before approving an exception.');});
 const screening=flag?{
  advisory:createOsvAdvisoryDatabase(),
  cache:cache=createStoreScreeningCache(resolve(process.env.HARNESS_PLUGIN_SCREENING_CACHE_DIR??join(process.env.LOCALAPPDATA??homedir(),'GenV1','plugin-screening-cache'))),
  ...(grantId&&exception?{authenticatedException:{grantId,authority:exception.authority}}:{}),
 }:undefined;
 try{
  const result=await installPluginPackage(resolve(args[0]),root,args[1],version,screening?{screening}:undefined);
  process.stdout.write(JSON.stringify({id:result.manifest.id,version:result.manifest.version,digest:result.digest,directory:result.directory,restartRequired:true})+'\n');
 }finally{cache?.close();if(exception){await exception.custody.close().catch(()=>{});exception.store.close();}}
}else if(action==='approve-exception'&&args.length>=3){
 const [source,digest,...reasonParts]=args,reason=reasonParts.join(' ').trim();
 if(!hostFlagEnabled('security.executionProfilesV1'))throw Error('A screening exception requires security.executionProfilesV1.');
 if(!reason)throw Error('An explicit exception reason is required.');
 const verified=await verifyPluginPackage(resolve(source),digest),pkg={name:verified.manifest.id,version:verified.manifest.version,digest},advisory=createOsvAdvisoryDatabase(),lookup=await advisory.query(pkg);
 if(lookup.status!=='UNAVAILABLE')throw Error('A trusted exception can only be approved while the advisory database is unavailable.');
 const exception=await exceptionAuthority().catch(()=>{throw Error('The protected operator exception authority is unavailable. Start Gen with protected effect authority before approving an exception.');});
 try{
  const grant=exception.authority.issueException({
   pkg,
   advisory:{database:advisory.database,asOf:null,unavailableReason:'The composed OSV advisory query is currently unavailable.'},
   operator:{actor:`local-operator:${userInfo().username}`,account:userInfo().username,reason},
  });
  process.stdout.write(JSON.stringify({grantId:grant.grantId,pkg:grant.pkg,advisory:grant.advisory,decision:grant.decision,expiresAt:grant.expiresAt,install:`pnpm plugin install ${JSON.stringify(source)} ${digest} ${grant.grantId}`},null,2)+'\n');
 }finally{await exception.custody.close().catch(()=>{});exception.store.close();}
}else if(action==='revoke-exception'&&args.length===1){
 const exception=await exceptionAuthority().catch(()=>{throw Error('The protected operator exception authority is unavailable.');});
 try{exception.authority.revokeException(args[0]);process.stdout.write(JSON.stringify({grantId:args[0],revoked:true})+'\n');}
 finally{await exception.custody.close().catch(()=>{});exception.store.close();}
}else if(action==='remove'&&args.length===1){await removePlugin(root,args[0]);process.stdout.write('Plug-in deactivated. Its package versions and saved data are retained. Restart Gen to refresh navigation.\n');}
else if(action==='list'&&!args.length){const plugins=[];for(const entry of await readPluginIndex(root))plugins.push((await verifyPluginPackage(join(root,entry.id,entry.version),entry.digest)).manifest);process.stdout.write(JSON.stringify({plugins},null,2)+'\n');}
else throw Error('Usage: pnpm plugin install <package-directory> <trusted-inventory-sha256> [screening-exception-grant] | approve-exception <package-directory> <trusted-inventory-sha256> <reason> | revoke-exception <grant-id> | remove <id> | list. Close Gen before installing or removing a plug-in.');
