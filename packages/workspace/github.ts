import {execFile} from 'node:child_process';
import {scanDiff,SECRET_SCAN_FINDING_CAP,SECRET_SCAN_RULES_VERSION} from './secret-scan.ts';
import {SecretScanHost} from './secret-scan-host.ts';
// Scan output ceiling: with -U0 the patch is proportional to added bytes,
// so 20 MiB always covers the scanner's 16 MiB total cap; larger pushes end
// up scan-incomplete (approvable) instead of hitting the git output limit.
const SCAN_OUTPUT_LIMIT=20*1024*1024;
import {capabilityEnabled} from '../core/capability-flags.ts';
import { networkProxyFetch } from '../core/network-proxy-transport.ts';
import {lstat,mkdir,mkdtemp,open} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {HarnessError} from '../contracts/index.ts';
import {processEnvironment} from '../capabilities/process.ts';
import {createSecretRedactor} from '../core/secret-references.ts';
import type {ProjectTools} from './tools.ts';
import type {TerminalHost} from './terminal.ts';
import {GitHubAuth} from './github-auth.ts';
import {secureDirectory} from '../runtime-official/manifest.ts';
import {readBoundFile,removeOwnedFile,withPathGuard} from '../core/file-access.ts';
import {CODE_REVIEW_LIMITS,ComparisonFileRequestSchema,type CodeReviewComparison,type ComparisonPatch,type ComparisonRead,type PullRequestComparisonIdentity} from '../contracts/code-review.ts';
import {CI_FAILURE_LIMITS,type CiFailedJob,type CiFailureReport} from '../contracts/ci-failures.ts';
import {ComparisonSnapshots,PullComparisonSchema,RemoteComparisonSchema,comparisonError,comparisonResult,normalizeChecks,remotePatch,reviewHash} from './code-review.ts';
import {extractFailureExcerpt,isBlobMissing} from './ci-logs.ts';
import type {RemoteAlertEvidence} from './dependency-normalize.ts';

const repository=z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),number=z.number().int().positive();
const dependabotAlertRow=z.strictObject({
  state:z.string(),
  dependency:z.object({package:z.object({name:z.string().min(1).max(256),ecosystem:z.string().optional()}),manifest_path:z.string().max(1024).optional()}).optional(),
  security_advisory:z.object({ghsa_id:z.string().min(1).max(128),cve_id:z.string().max(32).nullable().optional(),identifiers:z.array(z.object({type:z.string(),value:z.string().max(128)})).max(64).optional(),severity:z.string().optional()}),
  security_vulnerability:z.object({vulnerable_version_range:z.string().max(512).optional(),first_patched_version:z.object({identifier:z.string().max(256)}).nullable().optional(),severity:z.string().optional()}).optional(),
});
const bodyText=z.string().max(64000).refine(value=>Buffer.from(value,'utf8').toString('utf8')===value,'Pull request text must be valid Unicode.');
const quote=(path:string)=>"'"+path.replaceAll('\\','/').replaceAll("'","'\\''")+"'";
const bundledGh=fileURLToPath(new URL('../../.harness-tool-bundles/gh/bin/gh.exe',import.meta.url));
const githubOid=z.string().regex(/^[0-9a-f]{40}$/);
const githubPrUrlPattern=/^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/([1-9][0-9]*)$/;
const pullRequestState=z.enum(['OPEN','CLOSED','MERGED']);
const pullRequestShape={
 number,title:z.string().max(4096),url:z.string().max(4096).regex(githubPrUrlPattern),state:pullRequestState,
 headRefOid:githubOid,headRefName:z.string().min(1).max(1024),isDraft:z.boolean(),
};
const pullRequestSchema=z.looseObject(pullRequestShape);
const pullRequestListSchema=z.array(pullRequestSchema).max(50);
const pullRequestFileSchema=z.looseObject({path:z.string().min(1).max(4096),additions:z.number().int().nonnegative(),deletions:z.number().int().nonnegative()});
const pullRequestDetailsSchema=z.looseObject({
 ...pullRequestShape,baseRefOid:githubOid,files:z.array(pullRequestFileSchema),statusCheckRollup:z.array(z.unknown()).nullable(),
});
const gitRefSchema=z.looseObject({object:z.looseObject({sha:githubOid})});
const comparisonCheckSchema=z.strictObject({name:z.string().min(1).max(1024),status:z.enum(['pending','passed','failed','neutral','unknown'])});
const isoTime=z.string().datetime();
const prCheckObservationSchema=z.strictObject({
 version:z.literal(1),repo:repository,number,headOid:githubOid,observedAt:isoTime,state:comparisonCheckSchema.shape.status,checks:z.array(comparisonCheckSchema),attempt:z.number().int().nonnegative(),nextEligibleAt:isoTime,item:pullRequestDetailsSchema,
}).refine(record=>record.item.number===record.number&&record.item.headRefOid===record.headOid&&pullUrlNumber(record.item.url,record.repo)===record.number);
function checkedGithubOutput<T>(schema:z.ZodType<T>,value:unknown):T{
 const parsed=schema.safeParse(value);
 if(!parsed.success)throw new HarnessError('GITHUB_CLI_OUTPUT_INVALID','The GitHub CLI returned output with an unexpected shape. Check the bundled gh tool and the repository state.');
 return parsed.data;
}
function pullUrlNumber(url:string,repo:string):number|null{
 const link=githubPrUrlPattern.exec(url);
 return link&&link[1].toLowerCase()===repo.toLowerCase()?Number(link[2]):null;
}
function pullIdentity(item:{number:number;url:string},repo:string,expected?:number){
 if((expected!==undefined&&item.number!==expected)||pullUrlNumber(item.url,repo)!==item.number)throw new HarnessError('GITHUB_CLI_OUTPUT_INVALID','The GitHub CLI returned output for a different pull request or repository.');
}
const checkJobUrl=/^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/actions\/runs\/(\d+)\/job\/(\d+)$/;
/** Owner-keyed in-memory cache of CI failure reports (R06): TTL `cacheMs`, max 20
 * entries LRU, one report per owner+repository+pull request. */
class CiFailureReports{
 private readonly entries=new Map<string,{owner:string;report:CiFailureReport;at:number}>();
 private slot(owner:string,repo:string,number:number){return JSON.stringify([owner,repo,number]);}
 private prune(now:number){for(const[id,entry]of this.entries)if(now-entry.at>CI_FAILURE_LIMITS.cacheMs)this.entries.delete(id);while(this.entries.size>20){const oldest=this.entries.keys().next().value;if(oldest===undefined)break;this.entries.delete(oldest);}}
 save(owner:string,report:CiFailureReport,now=Date.now()){
  const slot=this.slot(owner,report.repo,report.number);
  for(const[id,entry]of this.entries)if(this.slot(entry.owner,entry.report.repo,entry.report.number)===slot)this.entries.delete(id);
  this.entries.set(report.id,{owner,report:structuredClone(report),at:now});
  this.prune(now);
 }
 fresh(owner:string,repo:string,number:number,headOid:string,now=Date.now()){
  this.prune(now);
  const slot=this.slot(owner,repo,number);
  for(const entry of this.entries.values())if(this.slot(entry.owner,entry.report.repo,entry.report.number)===slot&&entry.report.headOid===headOid)return structuredClone(entry.report);
 }
 get(owner:string,reportId:string,now=Date.now()){
  this.prune(now);
  const entry=this.entries.get(reportId);
  if(!entry||entry.owner!==owner)throw new HarnessError('CI_REPORT_EXPIRED','The CI failure report expired. Refresh the pull request failures before sending.');
  return structuredClone(entry.report);
 }
}
/** Keep a report under `reportBytes` by cutting earlier lines from the largest excerpts. */
function trimReport(report:CiFailureReport){
 for(let guard=0;Buffer.byteLength(JSON.stringify(report),'utf8')>CI_FAILURE_LIMITS.reportBytes&&guard<5000;guard++){
  const largest=report.jobs.reduce<CiFailedJob|undefined>((best,job)=>job.excerpt&&(!best||Buffer.byteLength(job.excerpt,'utf8')>Buffer.byteLength(best.excerpt,'utf8'))?job:best,undefined);
  if(!largest)return;
  const lines=largest.excerpt.split('\n');
  if(lines.length<=1){largest.excerpt='';largest.excerptLines=0;largest.errorLines=[];largest.truncated=true;continue;}
  lines.shift();largest.excerpt=lines.join('\n');largest.excerptLines=lines.length;largest.errorLines=largest.errorLines.flatMap(index=>index>0?[index-1]:[]);largest.truncated=true;
 }
}
/** Versioned persisted provider check observation: one record per repo+PR,
 * carrying the exact tested head, normalized check state, source time and the
 * next eligible provider read. Pending, unavailable and billing-blocked
 * provider states are never recorded as a pass. */
type PrCheckObservation=z.infer<typeof prCheckObservationSchema>;
function redactCredentialValue(value:unknown,redactor:ReturnType<typeof createSecretRedactor>):unknown{
 if(typeof value==='string')return redactor.redact(value).text;
 if(Array.isArray(value))return value.map(item=>redactCredentialValue(item,redactor));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,entry])=>[key,redactCredentialValue(entry,redactor)]));
 return value;
}
function redactCredentialError(error:unknown,redactor:ReturnType<typeof createSecretRedactor>):unknown{
 if(error instanceof HarnessError)return new HarnessError(error.code,redactor.redact(error.message).text,redactCredentialValue(error.details,redactor));
 return error;
}
/** Bundled GitHub CLI with a private sign-in profile and exact reviewed revisions. */
export class GitHubTools{
 readonly auth:GitHubAuth;
 private readonly reviewComparisons=new ComparisonSnapshots();
 private readonly failureReports=new CiFailureReports();
 private static readonly CHECK_BACKOFF_BASE_MS=5_000;
 private static readonly CHECK_BACKOFF_MAX_MS=60_000;
 constructor(private readonly projects:ProjectTools,_terminals:TerminalHost,private readonly executable=bundledGh,private readonly remoteUrl:(repo:string)=>string=(repo)=>'https://github.com/'+repo+'.git'){this.auth=new GitHubAuth(projects.store.dataDir,networkProxyFetch);}
 private environment(){const root=join(this.projects.store.dataDir,'github');return{...processEnvironment(),HOME:root,USERPROFILE:root,GH_CONFIG_DIR:join(root,'config'),GH_HOST:'github.com',GH_PROMPT_DISABLED:'1',GH_NO_UPDATE_NOTIFIER:'1',GIT_TERMINAL_PROMPT:'0'};}
 private parseOutput(output:string){try{return JSON.parse(output) as unknown;}catch{throw new HarnessError('GITHUB_CLI_OUTPUT_INVALID','The GitHub CLI returned unreadable output. Check the bundled gh tool and the repository state.');}}
 private async run(path:string,args:string[]){
  const token=await this.auth.token();
  // A short credential cannot be tracked by the declared redactor. Never pass
  // it to a child that could echo it into a public GitHub tool result.
  const redactor=createSecretRedactor([token]);
  if(redactor.tracked===0)throw new HarnessError('GITHUB_CLI_TOKEN_REDACTION_UNSUPPORTED','The GitHub credential cannot be safely redacted from CLI output.');
  await mkdir(join(this.projects.store.dataDir,'github/config'),{recursive:true});
  let stdout:string;
  try{({stdout}=await promisify(execFile)(this.executable,args,{cwd:path,env:{...this.environment(),GH_TOKEN:token},windowsHide:true,timeout:60000,maxBuffer:2*1024*1024,encoding:'utf8'}));}
  catch{throw new HarnessError('GITHUB_CLI_FAILED','The GitHub CLI did not complete. Check repository access and the bundled tool.');}
  // Decode JSON strings before redaction so escaped ANSI fragments cannot hide
  // this command's known token. Plain URL output still uses the same redactor.
  let decoded:unknown;
  try{decoded=JSON.parse(stdout);}catch{return redactor.redact(stdout).text;}
  const encoded=JSON.stringify(decoded,(_key:string,value:unknown)=>typeof value==='string'?redactor.redact(value).text:value);
  return redactor.redact(encoded).text;
 }
/** Text variant of `run` for non-JSON endpoints (job logs). Returns the raw body
 * or an error detail; callers classify the failure instead of a generic throw. */
 private async runText(path:string,args:string[],maxBuffer:number):Promise<{stdout:string}|{error:string}>{
  const token=await this.auth.token();await mkdir(join(this.projects.store.dataDir,'github/config'),{recursive:true});
  try{
   const{stdout}=await promisify(execFile)(this.executable,args,{cwd:path,env:{...this.environment(),GH_TOKEN:token},windowsHide:true,timeout:120000,maxBuffer,encoding:'utf8'});
   return{stdout};
  }catch(error){
   const detail=`${error instanceof Error?error.message:String(error)}\n${(error as {stderr?:string}|undefined)?.stderr??''}`;
   return{error:createSecretRedactor([token]).redact(detail).text};
  }
 }
 private async withInput<T>(text:string,target:{url:string;head:string;revision:string;repo:string},action:(path:string)=>Promise<T>):Promise<T>{
  const parent=await secureDirectory(this.projects.store.dataDir,join(this.projects.store.dataDir,'github','requests')),directory=await mkdtemp(join(parent,'request-')),directoryIdentity=await lstat(directory,{bigint:true}),path=join(directory,'input'),bytes=Buffer.from(text,'utf8'),signal=new AbortController().signal;
  let identity:{dev:bigint;ino:bigint}|undefined,value:T|undefined,entered=false,failed=false,failure:unknown;
  try{
   await withPathGuard([{path:directory,leaf:false,dev:String(directoryIdentity.dev),ino:String(directoryIdentity.ino)}],signal,async()=>{
    const file=await open(path,'wx',0o600);try{identity=await file.stat({bigint:true});await file.writeFile(bytes);}finally{await file.close();}
    await withPathGuard([{path,leaf:true,readOnly:true,dev:String(identity.dev),ino:String(identity.ino)}],signal,async()=>{
     if(!(await readBoundFile(path,512*1024,{dev:String(identity!.dev),ino:String(identity!.ino),size:bytes.length})).equals(bytes))throw new HarnessError('CAPABILITY_DENIED','The private GitHub request input changed before submission.');
     entered=true;try{value=await action(path);}catch(error){failed=true;failure=error;}
    });
   });
   if(failed)throw failure;return value!;
  }catch(error){if(failed)throw failure;if(entered)throw new HarnessError('GITHUB_INPUT_UNCONFIRMED',`The GitHub request input could not be confirmed. Inspect ${target.url||'https://github.com/'+target.repo} at commit ${target.head.slice(0,10)} before retrying.`,target);throw error;}
  finally{try{if(identity)await removeOwnedFile(path,identity,signal);await removeOwnedFile(directory,directoryIdentity,signal,false,true);}catch{process.stderr.write('Gen V1 retained a private GitHub request input because cleanup could not be confirmed.\n');}}
 }
 async repo(projectId:string,threadId?:string){const{path}=await this.projects.binding(projectId,threadId),url=(await this.projects.git(path,['remote','get-url','origin'])).trim(),match=/^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(url);if(!match)throw new HarnessError('GITHUB_REMOTE_REQUIRED','Use an origin remote hosted on github.com.');return{path,repo:repository.parse(match[1])};}
 async list(projectId:string,threadId?:string){const{path,repo}=await this.repo(projectId,threadId),items=checkedGithubOutput(pullRequestListSchema,this.parseOutput(await this.run(path,['pr','list','--repo',repo,'--state','all','--limit','50','--json','number,title,url,state,headRefOid,headRefName,isDraft'])));for(const item of items)pullIdentity(item,repo);return{repo,items};}
 /** Bounded read of open Dependabot alerts for the bound GitHub origin (plan r1 T03). */
 async dependabotAlerts(projectId:string,threadId?:string,expectedOrigin?:{owner:string;repo:string}):Promise<RemoteAlertEvidence[]>{
  const{path,repo}=await this.repo(projectId,threadId),alerts:RemoteAlertEvidence[]=[],severityMap:Record<string,'low'|'medium'|'high'|'critical'>={low:'low',medium:'medium',moderate:'medium',high:'high',critical:'critical'};
  if(expectedOrigin&&repo.toLowerCase()!==`${expectedOrigin.owner}/${expectedOrigin.repo}`.toLowerCase())throw new HarnessError('GITHUB_REPOSITORY_CHANGED','The repository origin changed after this dependency check was approved. Run a new check.');
  for(let page=1;page<=5;page++){
   let rows:z.infer<typeof dependabotAlertRow>[];
   try{rows=z.array(dependabotAlertRow).parse(this.parseOutput(await this.run(path,['api',`repos/${repo}/dependabot/alerts?state=open&per_page=100&page=${page}`])));}
   catch(error){if(error instanceof HarnessError&&error.code==='GITHUB_CLI_FAILED')throw new HarnessError('GITHUB_DEPENDABOT_UNAVAILABLE','Dependabot alerts are unavailable for this repository. The signed-in GitHub account needs Dependabot alerts read permission.');throw error;}
   for(const row of rows){
    if(row.state!=='open')continue;
    const pkg=row.dependency?.package?.name;if(!pkg)continue;
    const ids=new Set<string>([row.security_advisory.ghsa_id]);if(row.security_advisory.cve_id)ids.add(row.security_advisory.cve_id);for(const identifier of row.security_advisory.identifiers??[])if(identifier.value)ids.add(identifier.value);
    const named=(row.security_vulnerability?.severity??row.security_advisory.severity??'').toLowerCase();
    alerts.push({package:pkg,manifestPath:row.dependency?.manifest_path,advisoryIds:[...ids].slice(0,64),severity:severityMap[named]??'unknown',firstPatched:row.security_vulnerability?.first_patched_version?.identifier??null,vulnerableRange:row.security_vulnerability?.vulnerable_version_range,matchedOccurrence:false});
   }
   if(rows.length<100)break;
  }
  return alerts;
 }
 /** Fetch into the private family on an explicit user click (R3): signed-in credential helper when available, anonymous otherwise. */
 async fetch(projectId:string,threadId:string|undefined,beforeWrite?:()=>void){
  const{repo}=await this.repo(projectId,threadId);
  let credentialConfig:string[]=[],environment:NodeJS.ProcessEnv={...this.environment(),GCM_INTERACTIVE:'never'},token:string|undefined;
  try{token=await this.auth.token();}catch{/* anonymous fetch — works for public repositories */}
  if(token){credentialConfig=['-c','credential.https://github.com.helper='+'!'+quote(this.executable)+' auth git-credential'];environment.GH_TOKEN=token;}
  try{beforeWrite?.();return await this.projects.gitFetch(projectId,threadId,this.remoteUrl(repo),credentialConfig,environment);}
  catch(error){
   if(!(error instanceof HarnessError))throw error;
   const result=error.details as {stderr?:string;timedOut?:boolean}|undefined,stderr=result?.stderr??'';
   if(result?.timedOut||/timed out|timeout/i.test(stderr))throw new HarnessError('FETCH_TIMEOUT','Fetch timed out. Check your connection and try again.');
   // Only negotiation-phase auth refusals: these always precede ref updates, so the outcome layer may record not-applied. A bare HTTP status could appear mid-fetch after refs moved.
   if(/^\s*(fatal|remote|error):.*(Authentication failed|could not read (Username|Password)|Repository not found|SAML|Personal access token)/im.test(stderr))throw new HarnessError('GITHUB_AUTH_REQUIRED','Sign in to GitHub to fetch from this repository.');
   if(error.code==='GIT_ERROR'){
    const redactor=createSecretRedactor(token?[token]:[]),line=redactor.redact(stderr.split('\n').find(text=>text.trim())??'').text.trim();
    throw new HarnessError('FETCH_FAILED',`Fetch failed: ${line.slice(0,300)||'the remote did not answer'}. Try again.`);
   }
   throw error;
  }
 }
 /** Pull = Fetch, then fast-forward when strictly behind (R4); the reviewed revision still matches because Fetch never touches head/index/tree. */
 async pull(projectId:string,threadId:string|undefined,payload:{revision:string;expectedHead:string},beforeWrite?:()=>void){
  await this.fetch(projectId,threadId,beforeWrite);
  return this.projects.gitFastForward(projectId,threadId,{revision:payload.revision,head:payload.expectedHead});
 }
 /** Remote default branch; falls back to main with a visible note when lookup is unavailable. */
 async defaultBranch(projectId:string,threadId?:string){
  const{path,repo}=await this.repo(projectId,threadId);
  try{const data=z.object({defaultBranchRef:z.object({name:z.string().min(1).max(200)})}).parse(this.parseOutput(await this.run(path,['repo','view',repo,'--json','defaultBranchRef'])));return{base:data.defaultBranchRef.name,note:undefined as string|undefined};}
  catch{return{base:'main',note:'The GitHub default branch could not be read, so the draft uses main as the base.'};}
 }
 async create(projectId:string,threadId:string|undefined,input:Record<string,unknown>,beforeWrite?:()=>void){
  const{path,repo}=await this.repo(projectId,threadId),status=await this.projects.gitStatus(projectId,threadId);if(status.gitWrite!==true)throw new HarnessError('PROJECT_READ_ONLY','Pull request creation requires a writable managed working copy.');if(input.revision!==status.revision||input.head!==status.head)throw new HarnessError('REVISION_CHANGED','The reviewed working copy changed. Refresh before creating the pull request.');
  if(status.files.length)throw new HarnessError('UNCOMMITTED_CHANGES','Commit the reviewed changes before creating the pull request.');
  const title=z.string().trim().min(1).max(200).refine(value=>!value.includes('\0')&&Buffer.from(value,'utf8').toString('utf8')===value,'Pull request title must be valid text.').parse(input.title),body=bodyText.parse(input.body??''),base=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9/_-]{0,150}$/).parse(input.base??'main');if(!status.branch)throw new HarnessError('BRANCH_REQUIRED','Create a branch before opening a pull request.');
  const created={url:'',head:status.head,revision:status.revision,repo};return this.withInput(body,created,async bodyFile=>{
  if(input.push===true){
   const token=await this.auth.token(),redactor=createSecretRedactor([token]);
   if(redactor.tracked===0)throw new HarnessError('GITHUB_CLI_TOKEN_REDACTION_UNSUPPORTED','The GitHub credential cannot be safely redacted from CLI output.');
   const helper='!'+quote(this.executable)+' auth git-credential',environment={...this.environment(),GH_TOKEN:token};
   // §3: scan outgoing commits before any write. Outgoing = reachable from
   // the pushed head and not on any remote ref; capped at 200 commits.
   const scanHost=new SecretScanHost(this.projects.store);
   if((input as {secretApprovalId?:string}).secretApprovalId!==undefined&&!capabilityEnabled('workspace.secretScanV1'))throw new HarnessError('CAPABILITY_DENIED','Secret scanning is not available on this host.');
   if(scanHost.active()){
    const binding={head:status.head,branch:status.branch??''};
    try{
     const outgoingEntries=(await this.projects.git(path,['rev-list','--parents','-n','201',status.head,'--not','--remotes'])).trim().split('\n').filter(Boolean).slice(0,201);
     const commitCap=200,capped=outgoingEntries.length>commitCap,scanEntries=(capped?outgoingEntries.slice(0,commitCap):outgoingEntries).reverse().map((line)=>line.split(' '));
     const merged={version:1 as const,rulesVersion:SECRET_SCAN_RULES_VERSION,scope:'push' as const,findings:[] as import('./secret-scan.ts').SecretScanResultV1['findings'],skipped:[] as import('./secret-scan.ts').SecretScanResultV1['skipped'],incompleteReasons:new Set<string>()};
     if(capped)merged.incompleteReasons.add('commit-cap');
     for(const entry of scanEntries){
      const sha=entry[0],isMerge=entry.length>2,isOctopus=entry.length>3;
      // Merges are scanned with --remerge-diff: exactly the content the merge
      // itself introduces (conflict resolutions, evil-merge edits) in standard
      // unified format. Inherited lines are already covered by their own
      // outgoing commits or are already published - scanning them per-parent
      // both missed nothing and produced false positives on published content.
      // --remerge-diff silently emits no patch for octopus merges (3+ parents),
      // which would pass as a clean scan: treat them as unchecked instead.
      if(isOctopus){merged.incompleteReasons.add('unreadable');continue;}
      let diff;
      try{diff=await this.projects.git(path,['show',...(isMerge?['--remerge-diff']:[]),'--unified=0','--full-index','--no-ext-diff','--no-textconv','--format=','--patch',sha],undefined,undefined,SCAN_OUTPUT_LIMIT);}
      catch(error){
       // A patch too large to collect is unchecked, not unscannable: degrade
       // to an incomplete (approvable) scan instead of hard-blocking the push.
       if(error instanceof HarnessError&&error.code==='RESOURCE_LIMIT'){merged.incompleteReasons.add('unreadable');continue;}
       throw error;
      }
      const part=scanDiff(diff,{scope:'push',fingerprintKey:scanHost.key(),commit:{sha}});
      merged.findings.push(...part.findings);
      merged.skipped.push(...part.skipped);
      if(part.incomplete!==false)for(const reason of part.incomplete.reasons)merged.incompleteReasons.add(reason);
     }
     merged.findings.sort((a,b)=>a.path.localeCompare(b.path)||a.line-b.line);
     if(merged.findings.length>SECRET_SCAN_FINDING_CAP){merged.findings.length=SECRET_SCAN_FINDING_CAP;merged.incompleteReasons.add('finding-cap');}
     const scanResult:import('./secret-scan.ts').SecretScanResultV1={version:1,rulesVersion:SECRET_SCAN_RULES_VERSION,scope:'push',findings:merged.findings,skipped:merged.skipped,incomplete:merged.incompleteReasons.size===0?false:{reasons:[...merged.incompleteReasons] as never}};
     scanHost.enforce({projectId,threadId:threadId??'',scope:'push',binding,result:scanResult,...((input as {secretApprovalId?:string}).secretApprovalId!==undefined?{secretApprovalId:(input as {secretApprovalId?:string}).secretApprovalId!}:{})});
    }catch(error){
     if(error instanceof HarnessError&&(error.code==='SECRET_DETECTED'||error.code==='SECRET_APPROVAL_INVALID'||error.code==='SECRET_SCAN_FAILED'))throw error;
     throw new HarnessError('SECRET_SCAN_FAILED','The secret check failed before anything was pushed.',{cause:String(error)});
    }
   }
   beforeWrite?.();
   try{redactor.redact(await this.projects.git(path,['-c','credential.https://github.com.helper='+helper,'push','--','https://github.com/'+repo+'.git',status.head+':refs/heads/'+status.branch],undefined,environment));}
   catch(error){throw redactCredentialError(error,redactor);}
  }
  const remote=checkedGithubOutput(gitRefSchema,this.parseOutput(await this.run(path,['api',`repos/${repo}/git/ref/heads/${encodeURIComponent(status.branch)}`])));if(remote.object.sha!==status.head)throw new HarnessError('REVISION_CHANGED','The GitHub branch does not match the reviewed local commit. Push the reviewed branch first.');
  const after=await this.projects.gitStatus(projectId,threadId);if(after.gitWrite!==true)throw new HarnessError('PROJECT_READ_ONLY','The working copy is no longer writable.');if(after.head!==status.head||after.revision!==status.revision)throw new HarnessError('REVISION_CHANGED','The working copy changed while preparing publication.');
  beforeWrite?.();const result=await this.run(path,['pr','create','--repo',repo,'--draft','--title',title,'--body-file',bodyFile,'--base',base,'--head',status.branch]),createdUrl=checkedGithubOutput(z.string().trim().max(4096).regex(githubPrUrlPattern),result.trim());if(pullUrlNumber(createdUrl,repo)===null)throw new HarnessError('GITHUB_CLI_OUTPUT_INVALID','The GitHub CLI returned output for a different pull request or repository.');created.url=createdUrl;
  let createdHead:string;
  try{createdHead=z.object({headRefOid:githubOid}).parse(this.parseOutput(await this.run(path,['pr','view',created.url,'--repo',repo,'--json','headRefOid']))).headRefOid;}
  catch{throw new HarnessError('PR_VERIFICATION_FAILED',`The pull request was created, but its commit could not be verified. Inspect ${created.url} before retrying.`,created);}
  if(createdHead!==status.head)throw new HarnessError('REVISION_CHANGED',`The pull request was created at ${created.url}, but its commit differs from the reviewed commit. Inspect it before retrying.`,created);
  return created;
  });
 }
 // Status reads may use persisted observations; review effects require a fresh provider read.
 async details(projectId:string,threadId:string|undefined,pullNumber:number,fresh=false){const{path,repo}=await this.repo(projectId,threadId),status=await this.projects.gitStatus(projectId,threadId),observationId=createHash('sha256').update(`${repo}#${pullNumber}`).digest('hex'),stored=this.projects.store.get<unknown>('prCheckObservation',observationId),storedParsed=stored===undefined?undefined:prCheckObservationSchema.safeParse(stored),current=storedParsed?.success?storedParsed.data:undefined,present=(record:PrCheckObservation,stale:boolean)=>({repo,item:record.item,head:status.head,revision:status.revision,canReview:!stale&&status.gitWrite===true&&record.headOid===status.head,checkObservation:{headOid:record.headOid,observedAt:record.observedAt,state:record.state,checks:record.checks,stale,attempt:record.attempt,nextEligibleAt:record.nextEligibleAt}});
  if(!fresh&&current&&current.nextEligibleAt>new Date().toISOString())return present(current,true);
  let item:z.infer<typeof pullRequestDetailsSchema>;
  try{item=checkedGithubOutput(pullRequestDetailsSchema,this.parseOutput(await this.run(path,['pr','view',String(number.parse(pullNumber)),'--repo',repo,'--json','number,title,url,state,baseRefOid,headRefOid,headRefName,isDraft,files,statusCheckRollup'])));pullIdentity(item,repo,pullNumber);}
  catch(error){
   if(!fresh&&current){
    const attempt=current.attempt+1,delay=Math.min(GitHubTools.CHECK_BACKOFF_BASE_MS*2**attempt,GitHubTools.CHECK_BACKOFF_MAX_MS);
    const retry={...current,attempt,nextEligibleAt:new Date(Date.now()+delay).toISOString()};
    this.projects.store.internal('github.check-observation',null,()=>this.projects.store.put('prCheckObservation',observationId,null,retry));
    return present(retry,true);
   }
   throw error;
  }
  const checks=normalizeChecks(item.statusCheckRollup??null),observedAt=new Date().toISOString(),state=checks.length===0?'unknown':checks.some(check=>check.status==='failed')?'failed':checks.some(check=>check.status==='pending'||check.status==='unknown')?'pending':checks.every(check=>check.status==='neutral')?'neutral':checks.every(check=>check.status==='passed'||check.status==='neutral')?'passed':'pending',record:PrCheckObservation={version:1,repo,number:pullNumber,headOid:item.headRefOid,observedAt,state,checks,attempt:0,nextEligibleAt:new Date(Date.now()+GitHubTools.CHECK_BACKOFF_BASE_MS).toISOString(),item};
  this.projects.store.internal('github.check-observation',null,()=>this.projects.store.put('prCheckObservation',observationId,null,record));return present(record,false);}
 private async comparisonRepository(projectId:string,threadId?:string){
  const{path}=await this.projects.binding(projectId,threadId),origin=(await this.projects.gitReviewOrigin(projectId,threadId)).trim(),match=/^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(origin);
  if(!match)throw new HarnessError('GITHUB_REMOTE_REQUIRED','Use an enrolled origin hosted on github.com.');
  const repo=repository.parse(match[1]);return{path,repo,owner:JSON.stringify([projectId,threadId??null,path,repo])};
 }
 async comparison(projectId:string,threadId:string|undefined,pullNumber:number):Promise<ComparisonRead>{
  const selected=number.parse(pullNumber),{path,repo,owner}=await this.comparisonRepository(projectId,threadId);
  try{
   const item=PullComparisonSchema.parse(this.parseOutput(await this.run(path,['pr','view',String(selected),'--repo',repo,'--json','id,number,title,url,baseRefOid,headRefOid,baseRefName,headRefName,statusCheckRollup'])));
   const link=/^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/([1-9][0-9]*)$/.exec(item.url);
   // GitHub repository and account names are case-insensitive; the rest of the URL stays exact.
   if(item.number!==selected||!link||link[0]!==item.url||link[1].toLowerCase()!==repo.toLowerCase()||link[2]!==String(selected))throw new HarnessError('COMPARISON_IDENTITY_CHANGED','The pull request identity did not match.');
   // GitHub PRs use three-dot semantics. Both tips are immutable, not branch names.
   const data=RemoteComparisonSchema.parse(this.parseOutput(await this.run(path,['api',`repos/${repo}/compare/${item.baseRefOid}...${item.headRefOid}?per_page=1`])));
   if(data.base_commit.sha!==item.baseRefOid)throw new HarnessError('COMPARISON_IDENTITY_CHANGED','The compared base did not match.');
   const identity:PullRequestComparisonIdentity={kind:'pull-request',id:'',repo,number:selected,pullRequestId:item.id,baseOid:item.baseRefOid,headOid:item.headRefOid,mergeBaseOid:data.merge_base_commit.sha,baseRef:item.baseRefName,headRef:item.headRefName,semantics:'merge-base'};
   identity.id=reviewHash([owner,identity]);
   const files=data.files.map(file=>({path:file.filename,...(file.previous_filename?{oldPath:file.previous_filename}:{}),status:file.status,untracked:false,additions:file.additions,deletions:file.deletions,blobOid:file.sha}));
   if(new Set(files.map(file=>file.path)).size!==files.length)throw new HarnessError('COMPARISON_INVALID','The comparison contains duplicate paths.');
   const value:CodeReviewComparison={identity,files,filesTruncated:files.length===CODE_REVIEW_LIMITS.remoteFiles,checks:normalizeChecks(item.statusCheckRollup),observedAt:new Date().toISOString(),access:{mode:'remote',untrackedIncluded:false}};
   const patches=new Map(files.map((file,i)=>[file.path,remotePatch(identity,file,data.files[i].patch)]));
   // Keep only allowlisted blob identities, never upstream download/raw URLs.
   this.reviewComparisons.save(owner,value,patches);
   return comparisonResult(value);
  }catch(error){return comparisonError(error);}
 }
 /** R01-R06: failed checks on a pull request with bounded, redacted Actions log
  * excerpts. Read-only; reports are cached per owner for the send path. */
 async failedChecks(projectId:string,threadId:string|undefined,pullNumber:number,options:{refresh?:boolean}={}){
  if(!capabilityEnabled('workspace.ciFixV1'))throw new HarnessError('CAPABILITY_DENIED','CI failure evidence is disabled.');
  const selected=number.parse(pullNumber),details=await this.details(projectId,threadId,selected,true),{repo,head}=details,{path}=await this.projects.binding(projectId,threadId);
  const item=details.item,headOid=item.headRefOid;
  const owner=JSON.stringify([projectId,threadId??null,path,repo]);
  if(options.refresh!==true){const cached=this.failureReports.fresh(owner,repo,selected,headOid);if(cached)return cached;}
  const rows=z.array(z.unknown()).parse(item.statusCheckRollup??[]),checks=normalizeChecks(rows);
  const failed=rows.map((row,index)=>({row,check:checks[index]!})).filter(entry=>entry.check.status==='failed');
  const jobs:CiFailedJob[]=[];let attempts=0,systemic=0;
  const redactor=createSecretRedactor([await this.auth.token()]);
  for(const[position,entry]of failed.slice(0,CI_FAILURE_LIMITS.maxJobs).entries()){
   const parsed=z.object({detailsUrl:z.string().max(2048).optional(),conclusion:z.string().nullable().optional(),state:z.string().optional(),status:z.string().optional()}).safeParse(entry.row);
   const data=parsed.success?parsed.data:{},conclusion=(data.conclusion??data.state??data.status)??'';
   const match=checkJobUrl.exec(data.detailsUrl??''),actions=match&&match[1].toLowerCase()===repo.toLowerCase()?match:null;
   const job:CiFailedJob={id:actions?actions[3]:`ext:${position}`,checkName:entry.check.name,workflowName:null,failedStep:null,conclusion,url:actions?actions[0]:'',logState:'not-actions',excerpt:'',excerptLines:0,errorLines:[],truncated:false};
   if(!actions){jobs.push(job);continue;}
   attempts+=1;
   try{
    const meta=z.object({workflow_name:z.string().optional(),steps:z.array(z.object({name:z.string().optional(),conclusion:z.string().nullable().optional()})).optional()}).parse(this.parseOutput(await this.run(path,['api',`repos/${repo}/actions/jobs/${actions[3]}`])));
    job.workflowName=meta.workflow_name??null;job.failedStep=(meta.steps??[]).find(step=>step.conclusion==='failure')?.name??null;
   }catch{systemic+=1;job.logState='unavailable';jobs.push(job);continue;}
   const fetched=await this.runText(path,['api',`repos/${repo}/actions/jobs/${actions[3]}/logs`],CI_FAILURE_LIMITS.rawLogBytes);
   if('error'in fetched){
    if(/maxBuffer/i.test(fetched.error))job.logState='too-large';
    else{job.logState='unavailable';if(!/\b(404|410)\b/.test(fetched.error)&&!isBlobMissing(fetched.error))systemic+=1;}
    jobs.push(job);continue;
   }
   const{excerpt,lines,truncated,errorIndexes}=extractFailureExcerpt(redactor.redact(fetched.stdout).text);
   Object.assign(job,{logState:'ready' as const,excerpt,excerptLines:lines,errorLines:errorIndexes,truncated});jobs.push(job);
  }
  if(systemic>0&&systemic===attempts)throw new HarnessError('CI_LOGS_UNAVAILABLE','None of the failed job logs could be fetched from GitHub.');
  const report:CiFailureReport={id:'',repo,number:selected,headOid,localHead:head,observedAt:new Date().toISOString(),jobs,omittedJobs:Math.max(0,failed.length-jobs.length)};
  trimReport(report);report.id=reviewHash([owner,report.repo,report.number,report.headOid,report.observedAt]);
  this.failureReports.save(owner,report);
  return structuredClone(report);
 }
 /** T05 send validation: the report cached for this thread's owner, or CI_REPORT_EXPIRED. */
 async failedReportForSend(projectId:string,threadId:string,reportId:string){
  const{path,repo}=await this.repo(projectId,threadId);
  return this.failureReports.get(JSON.stringify([projectId,threadId,path,repo]),reportId);
 }
 async comparisonFile(projectId:string,threadId:string|undefined,input:unknown):Promise<ComparisonPatch>{
  const request=ComparisonFileRequestSchema.parse(input),{path,owner,repo}=await this.comparisonRepository(projectId,threadId),entry=this.reviewComparisons.get(owner,request.comparisonId),result=entry.patches?.get(request.path);
  if(!result)throw new HarnessError('NOT_FOUND','The selected file is not in this comparison.');
  if(result.state!=='unavailable'||result.reason!=='patch-omitted')return result;
  const sha=result.file.blobOid;
  if(!sha)throw new HarnessError('COMPARISON_EXPIRED','Refresh the comparison before reading this file.');
  try{
   const blob=z.object({sha:z.literal(sha),size:z.number().int().nonnegative(),encoding:z.literal('base64'),content:z.string()}).parse(this.parseOutput(await this.run(path,['api',`repos/${repo}/git/blobs/${sha}`]))),bytes=Buffer.from(blob.content.replace(/\s/g,''),'base64');
   if(blob.size>CODE_REVIEW_LIMITS.patchBytes)return{...result,state:'truncated',reason:'resource-limit'};
   if(bytes.length!==blob.size)return result;
   if(bytes.includes(0)||!Buffer.from(bytes.toString('utf8'),'utf8').equals(bytes))return{...result,state:'binary',reason:undefined};
   return result;
  }catch{return result;}
 }
 async review(projectId:string,threadId:string|undefined,input:Record<string,unknown>){const pullNumber=number.parse(input.number),details=await this.details(projectId,threadId,pullNumber,true),{path}=await this.projects.binding(projectId,threadId),current=await this.projects.gitStatus(projectId,threadId);if(current.gitWrite!==true)throw new HarnessError('PROJECT_READ_ONLY','Pull request reviews require a writable managed working copy.');if(input.head!==details.head||input.revision!==details.revision||!details.canReview||current.head!==details.head||current.revision!==details.revision)throw new HarnessError('REVISION_CHANGED','The pull request and local reviewed revision must match exactly.');const event=z.enum(['APPROVE','REQUEST_CHANGES','COMMENT']).parse(input.event),body=bodyText.parse(input.body??''),target={url:`https://github.com/${details.repo}/pull/${pullNumber}`,head:details.head,revision:details.revision,repo:details.repo};return this.withInput(JSON.stringify({commit_id:details.head,event,body}),target,async file=>{
  const latest=await this.projects.gitStatus(projectId,threadId);if(latest.gitWrite!==true)throw new HarnessError('PROJECT_READ_ONLY','Pull request reviews require a writable managed working copy.');if(latest.head!==details.head||latest.revision!==details.revision)throw new HarnessError('REVISION_CHANGED','The pull request and local reviewed revision must match exactly.');
  return checkedGithubOutput(z.looseObject({id:z.number().int().positive()}),this.parseOutput(await this.run(path,['api','--method','POST',`repos/${details.repo}/pulls/${pullNumber}/reviews`,'--input',file])));
 });}
}
