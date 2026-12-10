import json,urllib.request,urllib.error,http.cookiejar,os,hashlib,uuid
from pathlib import Path
base='http://127.0.0.1:4717'
jar=http.cookiejar.CookieJar();op=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
def req(method,path,body=None,csrf=None):
 data=None if body is None else json.dumps(body).encode()
 r=urllib.request.Request(base+path,data=data,method=method,headers={'content-type':'application/json',**({'x-harness-csrf':csrf} if csrf else {})})
 try:
  with op.open(r,timeout=10) as x:return x.status,json.loads(x.read() or b'{}')
 except urllib.error.HTTPError as e:
  try:payload=json.loads(e.read() or b'{}')
  except Exception:payload={}
  return e.code,payload
s,boot=req('GET','/api/bootstrap');csrf=boot['csrfToken']
scratch=Path('.m07-live-project').resolve();scratch.mkdir(exist_ok=True);(scratch/'a.ts').write_text('export const alpha = 1;\n')
connect={'id':'live-connect-'+uuid.uuid4().hex[:8],'type':'workspace.project.connect','payload':{'name':'M07 live validation','path':str(scratch)}}
s,c=req('POST','/api/workspace/commands',connect,csrf);assert s==200,(s,c);project=c['result']['connectedProjectId']
s,t=req('POST','/api/commands',{'id':'live-thread-'+uuid.uuid4().hex[:8],'type':'thread.create','payload':{'title':'M07 live validation','projectId':project}},csrf);assert s==200,(s,t);thread=t['result']['id']
results={'projectId':project,'threadId':thread}
s,cap=req('GET',f'/api/projects/{project}/intelligence/capability?threadId={thread}');results['capability']={'status':s,'body':cap}
s,problems=req('GET',f'/api/projects/{project}/intelligence/problems?threadId={thread}');results['problems']={'status':s,'count':len(problems.get('problems',[]))}
raw=json.dumps({'files':[{'path':'a.ts','content':'export const alpha = 2;\n'}]},separators=(',',':'))
sha=lambda x:hashlib.sha256(x.encode()).hexdigest()
s,p=req('POST',f'/api/projects/{project}/previews',{'threadId':thread,'command':'begin','schemaDigest':sha('schema')},csrf);assert s==200,(s,p);pid=p['previewId']
s,p2=req('POST',f'/api/projects/{project}/previews',{'threadId':thread,'command':'append','previewId':pid,'chunk':raw},csrf);assert s==200,(s,p2)
s,p3=req('POST',f'/api/projects/{project}/previews',{'threadId':thread,'command':'seal','previewId':pid},csrf);assert s==200,(s,p3)
s,bad=req('POST',f'/api/projects/{project}/previews',{'threadId':thread,'command':'validate','previewId':pid,'finalArgumentsDigest':sha('wrong')},csrf)
results['preview']={'sealState':p3['state'],'target':p3['targetFiles'][0],'mismatchStatus':bad,'mismatchCode':bad.get('error',{}).get('code'),'finalState':bad.get('state')}
# fresh valid preview
s,p=req('POST',f'/api/projects/{project}/previews',{'threadId':thread,'command':'begin','schemaDigest':sha('schema')},csrf);pid=p['previewId']
req('POST',f'/api/projects/{project}/previews',{'threadId':thread,'command':'append','previewId':pid,'chunk':raw},csrf)
req('POST',f'/api/projects/{project}/previews',{'threadId':thread,'command':'seal','previewId':pid},csrf)
s,valid=req('POST',f'/api/projects/{project}/previews',{'threadId':thread,'command':'validate','previewId':pid,'finalArgumentsDigest':sha(raw)},csrf)
s,listed=req('GET',f'/api/projects/{project}/previews?threadId={thread}')
results['validPreview']={'status':s,'state':valid.get('state'),'listedStates':[x['state'] for x in listed.get('previews',[])]}
for name,path,payload in [
 ('diagnostics',f'/api/projects/{project}/intelligence/diagnostics',{'threadId':thread,'language':'typescript','path':'a.ts','text':'export const alpha = 1;\n'}),
 ('navigate',f'/api/projects/{project}/intelligence/navigate',{'threadId':thread,'language':'typescript','path':'a.ts','kind':'definition','position':{'line':0,'character':14}}),
 ('renamePlan',f'/api/projects/{project}/intelligence/rename',{'threadId':thread,'language':'typescript','path':'a.ts','position':{'line':0,'character':14},'newName':'beta','command':'plan'}),
 ('debugLaunch',f'/api/projects/{project}/debug',{'threadId':thread,'command':'launch','approvalId':'missing','recipe':{'recipeId':'live','executableDigest':sha('x'),'confinementProfile':'none'}}),
 ('renameInspectMissing',f'/api/projects/{project}/intelligence/rename',{'threadId':thread,'planId':'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','command':'inspect'}),
]:
 s,b=req('POST',path,payload,csrf);results[name]={'status':s,'code':b.get('error',{}).get('code'),'message':b.get('error',{}).get('message','')[:160]}
print(json.dumps(results,indent=2))
Path('m07-live-validation.json').write_text(json.dumps(results,indent=2))
