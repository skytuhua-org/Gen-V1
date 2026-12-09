import io
path = 'apps/desktop/main.ts'
s = io.open(path, encoding='utf-8', newline='').read()

# 1. imports: add readFile/unlink
old = "import {writeFile,mkdir,lstat} from 'node:fs/promises';"
new = "import {writeFile,mkdir,lstat,readFile,unlink} from 'node:fs/promises';"
assert old in s; s = s.replace(old, new, 1)

# 2. hold file helpers after stateFile definition
old = "const stateFile=join(app.getPath('userData'),'desktop-windows.json');"
new = """const stateFile=join(app.getPath('userData'),'desktop-windows.json');
// #3702: a blocked sign-in survives shutdown as durable hold metadata so the
// next launch re-publishes the guard instead of forgetting unconfirmed native
// teardown. The record carries no credentials, content or private paths.
const signInHoldFile=join(app.getPath('userData'),'signin-hold.json');
async function writeSignInHold(flow:{id:string;providerId:string;state:string}):Promise<void>{
 await mkdir(dirname(signInHoldFile),{recursive:true});
 await writeFile(signInHoldFile,JSON.stringify({version:1,flowId:flow.id,providerId:flow.providerId,state:flow.state,recordedAt:new Date().toISOString()}),{encoding:'utf8',mode:0o600});
}
async function clearSignInHold():Promise<void>{try{await unlink(signInHoldFile);}catch{/* An absent hold record needs no clearing. */}}
async function restoreSignInHold():Promise<void>{
 let raw:unknown;
 try{raw=JSON.parse((await readFile(signInHoldFile,'utf8')));}catch{return;}
 const hold=raw as {version?:unknown;flowId?:unknown;providerId?:unknown;state?:unknown}|null;
 if(!hold||hold.version!==1||!desktopId(hold.flowId)||typeof hold.providerId!=='string'||hold.state!=='blocked')return;
 try{
  signInFlows.adoptHeld({id:hold.flowId,providerId:hold.providerId as never,accountId:null,state:'blocked',startedAt:new Date().toISOString(),updatedAt:new Date().toISOString(),message:'Native shutdown was not confirmed before the last shutdown.'});
 }catch{/* An active flow already owns sign-in custody. */}
}"""
assert old in s; s = s.replace(old, new, 1)

# 3. closeApplication: catch close failure, preserve/refresh hold, clear on confirmed cleanup
old = """ await signInFlows.close();
 clearTimeout(saveTimer);"""
new = """ const signInBeforeClose=signInFlows.current();
 try{await signInFlows.close();}catch{/* Unconfirmed native teardown must not trap the application in a half-closed state. */}
 const heldSignIn=signInFlows.current();
 if(heldSignIn&&heldSignIn.state==='blocked'){
  activeWorkAtClose=true;
  try{await writeSignInHold(heldSignIn);}catch{savedStateFlushed=false;}
 }else if(signInBeforeClose){
  await clearSignInHold();
 }
 clearTimeout(saveTimer);"""
assert old in s; s = s.replace(old, new, 1)

# 4. startup: restore hold after loadSaved
old = "  await loadSaved();startupDiagnostic('layout-ready');registerIpc();"
new = "  await loadSaved();await restoreSignInHold();startupDiagnostic('layout-ready');registerIpc();"
assert old in s; s = s.replace(old, new, 1)

# 5. successful explicit cancel confirms teardown: clear guard record
old = " handle(channels.cancelSignIn,(_record,value)=>{if(!desktopId(value))throw Error('Invalid sign-in flow.');return signInFlows.cancel(value);});"
new = " handle(channels.cancelSignIn,async(_record,value)=>{if(!desktopId(value))throw Error('Invalid sign-in flow.');const cancelled=await signInFlows.cancel(value);await clearSignInHold();return cancelled;});"
assert old in s; s = s.replace(old, new, 1)

io.open(path, 'w', encoding='utf-8', newline='').write(s)
print('main.ts patched')
