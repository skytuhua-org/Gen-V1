import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {ModelInfo,Snapshot,Thread} from '../../../packages/contracts';
import type {WorkspaceEnvelope} from '../../../packages/contracts/workspace.ts';
import type {AccountAuthTarget} from '../../../packages/contracts/authentication';
import {isConnectionProviderId} from '../../../packages/contracts/connections';
import {ApiError,getModels} from './api';
import {onAccountCatalogChanged,notifyAccountCatalogChanged,mergeAccountModels} from './account-api';
import {getPreferences} from '../../../packages/contracts/preferences';
import {getWorkspace} from './workspace-api';
import {projectColor} from './project-colors';
import {modelChoiceKey,modelSourceLocks,pickWritesGlobalDefault,projectModelDefaultFor,resolveNewThreadModel,thinkingExplicitKey,type ModelSource} from './project-model-defaults';
import type {ComposerModelResolution} from './Composer';
import {journalRead} from './journal';
import {hasPinnedAccount} from './workspace-canvas-layout';
import {messageOf} from './app-panels';

export interface ModelCatalogInput {
  loaded:boolean;
  modelThread:Thread|undefined;
  modelOwner:string;
  modelContext:string;
  projectModelReady:boolean;
  projectDefaultsStamp:string;
  workspaceEnvelope:WorkspaceEnvelope|null|undefined;
  snapshotRef:{current:Snapshot};
  navigationOnly:boolean;
  pinnedThreadId:string|undefined;
  canvasActive:boolean;
  splitEnabled:boolean;
  settingsOpen:boolean;
  recoverSignIn:(()=>Promise<unknown>)|undefined;
}

export function useModelCatalog({
  loaded,
  modelThread,
  modelOwner,
  modelContext,
  projectModelReady,
  projectDefaultsStamp,
  workspaceEnvelope,
  snapshotRef,
  navigationOnly,
  pinnedThreadId,
  canvasActive,
  splitEnabled,
  settingsOpen,
  recoverSignIn,
}:ModelCatalogInput){
  const modelThreadRef=useRef(modelThread);modelThreadRef.current=modelThread;
  const modelContextRef=useRef(modelContext);modelContextRef.current=modelContext;
  const workspaceEnvelopeRef=useRef<typeof workspaceEnvelope>(undefined);workspaceEnvelopeRef.current=workspaceEnvelope;
  const loadedModelOwner=useRef('');
  const modelRequest=useRef(0);
  const modelRead=useRef<AbortController|null>(null);
  const modelRateLimitRetries=useRef(0);
  const modelRetryTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const [models,setModels]=useState<ModelInfo[]>([]);
  const modelsRef=useRef<ModelInfo[]>(models);modelsRef.current=models;
  const [modelError,setModelError]=useState('');
  const [modelId,setModelId]=useState('');
  const modelIdRef=useRef(modelId);modelIdRef.current=modelId;
  const [modelResolution,setModelResolution]=useState<ComposerModelResolution>({});
  const modelResolutionRef=useRef<ComposerModelResolution>({});

  const loadModels=useCallback(async(refresh=false,target?:AccountAuthTarget)=>{
    const owner=modelThreadRef.current,ownerId=owner?.id,context=modelContextRef.current,request=++modelRequest.current;
    modelRead.current?.abort();const controller=new AbortController();modelRead.current=controller;
    try{
      const result=await getModels(refresh,ownerId,controller.signal,target,`${owner?.accountId??''}/${owner?.modelId??''}`);
      if(request!==modelRequest.current||modelContextRef.current!==context)return;
      modelRateLimitRetries.current=0;
      // Resolve against the merged catalog the picker shows, not only the
      // provider subset a sign-in refresh returns. A refresh appends the
      // refreshed provider's models, so the fallback keeps the previously
      // first-listed model instead of drifting providers.
      const catalog=mergeAccountModels(modelsRef.current,result.models,target);
      const first=target?(catalog.find(item=>modelsRef.current.some(old=>old.id===item.id))??catalog[0]):catalog[0];
      setModels(current=>mergeAccountModels(current,result.models,target));setModelError(result.error??'');
      const bound=hasPinnedAccount(owner,snapshotRef.current);
      let resolution:ComposerModelResolution={source:bound?'bound':undefined},resolved:ReturnType<typeof resolveNewThreadModel>|undefined,explicitChoice='',retainedUnavailableExplicit=false;
      // Also resolve on catalog refreshes (target set): a sign-in can make the
      // saved project model available, and the unavailable notice must re-resolve.
      if(!bound){
        const ownerKey=owner?.id??'new',preferences=getPreferences(snapshotRef.current.settings);
        // Detached windows never load the workspace envelope; fetch it once for
        // the project's authority when the live envelope does not carry it.
        let project=owner?.projectId?workspaceEnvelopeRef.current?.projects.find(item=>item.id===owner.projectId):undefined;
        if(owner?.projectId&&!project){try{project=(await getWorkspace()).projects.find(item=>item.id===owner.projectId);}catch{/* Project model defaults are best-effort; explicit and global fallbacks still apply. */}}
        const projectDefault=project?projectModelDefaultFor(preferences,project.authority,project.id):null;
        const [choice,thinking,explicitFlag]=await Promise.all([journalRead<string>(modelChoiceKey(ownerKey)),journalRead<string>('thinking:'+ownerKey),journalRead<string>(thinkingExplicitKey(ownerKey))]);
        if(request!==modelRequest.current||modelContextRef.current!==context)return;
        explicitChoice=(typeof choice==='string'&&choice)||'';
        resolved=resolveNewThreadModel({bound:false,explicitModelId:explicitChoice||owner?.modelId||null,explicitThinking:explicitFlag!==undefined?thinking??null:null,project:projectDefault,globalModelId:snapshotRef.current.settings.modelId,catalog});
        resolution={source:resolved.source,reasoningDropped:resolved.reasoningDropped,thinkingLevel:resolved.thinkingLevel,droppedLevel:projectDefault?.thinkingLevel??'',projectId:project?.id??null,projectName:project?.name??'',projectDefault,projectColor:project?projectColor(project.authority,project.id,preferences.projectColors):undefined};
        retainedUnavailableExplicit=Boolean(target&&explicitChoice&&!catalog.some(item=>item.id===explicitChoice)&&modelIdRef.current===explicitChoice);
        if(retainedUnavailableExplicit)resolution={...resolution,source:'explicit',reasoningDropped:false};
      }
      modelResolutionRef.current=resolution;setModelResolution(resolution);
      setModelId(previous=>{
        if(resolved){
          // A catalog refresh never moves an explicit pick, even when that pick just became unavailable.
          if(target&&(resolved.source==='explicit'||retainedUnavailableExplicit))return previous;
          const keep=previous&&catalog.some(item=>item.id===previous)?previous:undefined;
          return resolved.modelId||(resolved.source==='project-unavailable'?'':keep??first?.id??'');
        }
        if(target)return previous;
        if(previous&&catalog.some(item=>item.id===previous))return previous;
        // Bound tasks never silently move to another account or model when its
        // pinned connection is unavailable. Setup and model changes are explicit.
        // A binding whose model has not propagated yet keeps the current
        // selection or the first advertised model instead of an empty one.
        if(hasPinnedAccount(owner,snapshotRef.current))return owner?.modelId??(previous||first?.id||'');
        const preferred=owner?.modelId??snapshotRef.current.settings.modelId;
        return catalog.some(item=>item.id===preferred)?preferred!:first?.id??preferred??'';
      });
    }catch(error){
      if(!controller.signal.aborted&&request===modelRequest.current&&modelContextRef.current===context){
        const rateLimited=error instanceof ApiError&&error.code==='RATE_LIMITED';
        // A transient rate limit must not empty a still-valid same-owner catalog
        // (issue #2808); other failures keep the existing reset behavior.
        if(!rateLimited)setModels(current=>mergeAccountModels(current,[],target));
        setModelError(messageOf(error));
        // Nothing otherwise re-reads after the host's rate-limit window resets,
        // so a single 429 could disable Send for the rest of the session. Schedule
        // one bounded recovery re-read at the server's Retry-After; the chain is
        // superseded by any newer owner/context read and capped to avoid polling.
        if(rateLimited&&!target&&modelRateLimitRetries.current<5){
          modelRateLimitRetries.current+=1;
          const delay=(error as ApiError).retryAfterMs??60_000;
          if(modelRetryTimer.current!==null)clearTimeout(modelRetryTimer.current);
          modelRetryTimer.current=setTimeout(()=>{
            modelRetryTimer.current=null;
            if(modelRequest.current===request&&modelContextRef.current===context)void loadModels(refresh,target);
          },delay);
        }
      }
    }finally{if(modelRead.current===controller)modelRead.current=null;}
  },[]);

  const markExplicitModelChoice=useCallback(()=>{
    const resolution=modelResolutionRef.current;
    // R05: a composer pick under a project default never rewrites the global default.
    if(!pickWritesGlobalDefault(resolution)){const next={...resolution,source:'explicit' as ModelSource,reasoningDropped:false};modelResolutionRef.current=next;setModelResolution(next);return false;}
    if(resolution.source&&resolution.source!=='bound'){const next={...resolution,source:'explicit' as ModelSource};modelResolutionRef.current=next;setModelResolution(next);}
    return true;
  },[]);

  useEffect(()=>onAccountCatalogChanged(async target=>{
    const current=modelThreadRef.current,state=snapshotRef.current;
    // The mounted plane conversation owns this catalog; the outer shell has no composer here.
    if(navigationOnly||!pinnedThreadId&&(canvasActive||splitEnabled&&current))return;
    if(hasPinnedAccount(current,state)){
      const provider=current?.modelId?.split('/')[0]??state.accounts?.find(account=>account.id===current?.accountId)?.providerId;
      if((current?.accountId??null)!==target.accountId||provider!==target.providerId)return;
    }else if((state.settings.selectedAccounts?.[target.providerId]??null)!==target.accountId)return;
    await loadModels(true,target);
  }),[loadModels,navigationOnly,pinnedThreadId,splitEnabled,canvasActive]);

  useEffect(()=>{if(!settingsOpen||!recoverSignIn)return;let active=true;void recoverSignIn().then(flow=>{
    if(!active||flow!==null)return;
    const current=modelThreadRef.current,provider=current?.modelId?.split('/')[0];
    return isConnectionProviderId(provider)?notifyAccountCatalogChanged({providerId:provider,accountId:current?.accountId??null},'reconciled'):loadModels(true);
  }).catch(()=>{});return()=>{active=false;};},[settingsOpen,recoverSignIn,loadModels]);

  const acceptedModel=useRef<string|null|undefined>(undefined);
  useEffect(()=>{
    const saved=snapshotRef.current.settings.modelId;
    if(!loaded||hasPinnedAccount(modelThreadRef.current,snapshotRef.current)||modelSourceLocks(modelResolutionRef.current.source)||acceptedModel.current===saved||saved&&!models.some(model=>model.id===saved))return;
    acceptedModel.current=saved;
    if(saved)setModelId(saved);
  },[loaded,models,snapshotRef.current.settings.modelId]);

  useLayoutEffect(()=>{
    if(!loaded)return;
    const ownerChanged=loadedModelOwner.current!==modelOwner;
    // A same-owner context refresh must not empty a still-valid catalog: when the
    // re-read fails transiently the composer would otherwise lose availability it
    // already had (issue #2808). Owner changes still reset the catalog.
    if(ownerChanged)setModels([]);
    setModelError('');
    if(ownerChanged)setModelId(modelThreadRef.current?.modelId??snapshotRef.current.settings.modelId??'');
    loadedModelOwner.current=modelOwner;
    void loadModels();
    return()=>{modelRequest.current++;modelRead.current?.abort();modelRead.current=null;if(modelRetryTimer.current!==null){clearTimeout(modelRetryTimer.current);modelRetryTimer.current=null;}};
  },[loaded,modelOwner,modelContext,projectModelReady,projectDefaultsStamp,loadModels]);

  return {models,modelError,modelId,setModelId,modelResolution,loadModels,markExplicitModelChoice,modelThreadRef};
}
