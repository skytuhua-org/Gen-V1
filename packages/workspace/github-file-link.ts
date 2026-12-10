import {createHash} from 'node:crypto';

/** Pure helpers for the GitHub blob permalink feature. No I/O here. */

const GITHUB_ORIGIN=/^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/;

/** Admitted origin forms only; credentials, other hosts and extra segments fail. */
export function parseGitHubOrigin(url:string):{owner:string;repo:string}|null{
 const match=GITHUB_ORIGIN.exec(url.trim());if(!match)return null;
 const[owner,repo]=match[1]!.split('/');
 if(!owner||!repo||repo==='.'||repo==='..')return null;
 return{owner,repo};
}

/** The Git blob object ID of these exact bytes, computed with no filters. */
export function gitBlobId(bytes:Buffer):string{
 const header=Buffer.from('blob '+bytes.length+'\0','utf8');
 return createHash('sha1').update(header).update(bytes).digest('hex');
}

/** The canonical pinned blob URL: full SHA, one encoded segment at a time. */
export function githubBlobUrl(owner:string,repo:string,commit:string,path:string):string{
 return 'https://github.com/'+owner+'/'+repo+'/blob/'+commit+'/'+path.split('/').map(encodeURIComponent).join('/');
}


/** Evidence that the last fetch of the current origin produced this exact upstream tip. */
export function fetchHeadProvesUpstream(fetchHead:string,upstreamOid:string,remoteBranch:string,origin:string):boolean{
 const wanted=parseGitHubOrigin(origin);if(!wanted)return false;
 const marker="branch '"+remoteBranch+"' of ";
 for(const line of fetchHead.split(/\r?\n/)){
  const parts=line.split('\t'),description=parts.length===2?parts[1]:parts.length===3&&parts[1]==='not-for-merge'?parts[2]:undefined;
  if(parts[0]!==upstreamOid||!description?.startsWith(marker))continue;
  const fetched=parseGitHubOrigin(description.slice(marker.length).trim());
  if(fetched&&fetched.owner.toLowerCase()===wanted.owner.toLowerCase()&&fetched.repo.toLowerCase()===wanted.repo.toLowerCase())return true;
 }
 return false;
}

export type UpstreamResolution={ref:string;refname:string}|{reason:'upstream-not-origin'};

/** R4: configured upstream maps to refs/remotes/origin/<x>; absent config falls
 * back to refs/remotes/origin/<branch>; any other remote declines. */
export function upstreamRef(branch:string,config:{remote?:string;merge?:string}):UpstreamResolution{
 if(config.remote!==undefined||config.merge!==undefined){
  if(config.remote!=='origin')return{reason:'upstream-not-origin'};
  const match=/^refs\/heads\/(.+)$/.exec(config.merge??'');
  if(!match)return{reason:'upstream-not-origin'};
  return{ref:'refs/remotes/origin/'+match[1],refname:'origin/'+match[1]};
 }
 return{ref:'refs/remotes/origin/'+branch,refname:'origin/'+branch};
}
