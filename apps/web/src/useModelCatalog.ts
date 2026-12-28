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
import {hasPinnedAccount} from './thread-helpers';
import {defaultModelKey,splitModelKey,threadModelKey} from './model-key';
import {messageOf} from './app-panels';

export interface ModelCatalogInput {
  loaded:boolean;
  modelThread:Thread|undefined;
  /** Project of the open thread, or of the unsent draft. */
  projectId:string|undefined;
  modelOwner:string;
  modelContext:string;
  projectModelReady:boolean;
  projectDefaultsStamp:string;
  workspaceEnvelope:WorkspaceEnvelope|null|undefined;
  snapshotRef:{current:Snapshot};
  settingsOpen:boolean;
  recoverSignIn:(()=>Promise<unknown>)|undefined;
}

/** What the last read of this window brought, so a chat opened beside another one starts with it. */
let lastModels:ModelInfo[]=[];

export function useModelCatalog({
  loaded,
  modelThread,
  projectId,
  modelOwner,
  modelContext,
  projectModelReady,
  projectDefaultsStamp,
  workspaceEnvelope,
  snapshotRef,
  settingsOpen,
  recoverSignIn,
}:ModelCatalogInput){
  const modelThreadRef=useRef(modelThread);modelThreadRef.current=modelThread;
  const projectIdRef=useRef(projectId);projectIdRef.current=projectId;
  const modelContextRef=useRef(modelContext);modelContextRef.current=modelContext;
  const workspaceEnvelopeRef=useRef<typeof workspaceEnvelope>(undefined);workspaceEnvelopeRef.current=workspaceEnvelope;
  const loadedModelOwner=useRef('');
  const modelRequest=useRef(0);
  const modelRead=useRef<AbortController|null>(null);
  const modelRetries=useRef(0);
  const modelRetryTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const [models,setModels]=useState<ModelInfo[]>(()=>lastModels);
  const [modelsKnown,setModelsKnown]=useState(()=>lastModels.length>0);
  useEffect(()=>{if(modelsKnown)lastModels=models;},[models,modelsKnown]);
  const modelsRef=useRef<ModelInfo[]>(models);modelsRef.current=models;
  const [modelError,setModelError]=useState('');
  const [modelId,setModelId]=useState('');
  const modelIdRef=useRef(modelId);modelIdRef.current=modelId;
  const [modelResolution,setModelResolution]=useState<ComposerModelResolution>({});
  const modelResolutionRef=useRef<ComposerModelResolution>({});

  const loadModels=useCallback(async(refresh=false,target?:AccountAuthTarget)=>{
    const owner=modelThreadRef.current,context=modelContextRef.current,request=++modelRequest.current;
    modelRead.current?.abort();const controller=new AbortController();modelRead.current=controller;
    try{
      const result=await getModels(refresh,controller.signal,target);
      if(request!==modelRequest.current||modelContextRef.current!==context)return;
      modelRetries.current=0;
      // Resolve against the merged catalog the picker shows, not only the
      // provider subset a sign-in refresh returns. A refresh appends the
      // refreshed provider's models, so the fallback keeps the previously
      // first-listed model instead of drifting providers.
      const catalog=mergeAccountModels(modelsRef.current,result.models,target);
      const first=target?(catalog.find(item=>modelsRef.current.some(old=>old.id===item.id))??catalog[0]):catalog[0];
      setModels(current=>mergeAccountModels(current,result.models,target));setModelsKnown(true);setModelError(result.error??'');
      const bound=hasPinnedAccount(owner,snapshotRef.current);
      // An open chat stays on its model and account until the person picks another.
      const picked=bound?await journalRead<string>(modelChoiceKey(owner!.id)):undefined;
      if(request!==modelRequest.current||modelContextRef.current!==context)return;
      let resolution:ComposerModelResolution={source:bound?'bound':undefined},resolved:ReturnType<typeof resolveNewThreadModel>|undefined,explicitChoice='',retainedUnavailableExplicit=false;
      if(bound){
        const activeBound=(target&&modelIdRef.current)||picked||threadModelKey(owner)||'';
        if(activeBound&&catalog.length>0&&!catalog.some(item=>item.id===activeBound)){
          resolution={source:'bound',unavailableModelId:splitModelKey(activeBound).modelId};
        }
      }
      // Also resolve on catalog refreshes (target set): a sign-in can make the
      // saved project model available, and the unavailable notice must re-resolve.
      if(!bound){
        const ownerKey=owner?.id??'new',preferences=getPreferences(snapshotRef.current.settings);
        // Fetch the workspace once for the project's authority when the live
        // envelope does not carry it yet.
        const projectId=projectIdRef.current;
        let project=projectId?workspaceEnvelopeRef.current?.projects.find(item=>item.id===projectId):undefined;
        if(projectId&&!project){try{project=(await getWorkspace()).projects.find(item=>item.id===projectId);}catch{/* Project model defaults are best-effort; explicit and global fallbacks still apply. */}}
        const projectDefault=project?projectModelDefaultFor(preferences,project.authority,project.id):null;
        const [choice,thinking,explicitFlag]=await Promise.all([journalRead<string>(modelChoiceKey(ownerKey)),journalRead<string>('thinking:'+ownerKey),journalRead<string>(thinkingExplicitKey(ownerKey))]);
        if(request!==modelRequest.current||modelContextRef.current!==context)return;
        explicitChoice=(typeof choice==='string'&&choice)||'';
        resolved=resolveNewThreadModel({bound:false,explicitModelId:explicitChoice||threadModelKey(owner),explicitThinking:explicitFlag!==undefined?thinking??null:null,project:projectDefault&&{...projectDefault,modelId:defaultModelKey({...snapshotRef.current.settings,modelId:projectDefault.modelId})!},globalModelId:defaultModelKey(snapshotRef.current.settings),catalog});
        resolution={source:resolved.source,reasoningDropped:resolved.reasoningDropped,thinkingLevel:resolved.thinkingLevel,droppedLevel:projectDefault?.thinkingLevel??'',projectId:project?.id??null,projectName:project?.name??'',projectDefault,projectColor:project?projectColor(project.authority,project.id,preferences.projectColors):undefined,...(resolved.unavailableModelId?{unavailableModelId:resolved.unavailableModelId}:{})};
        retainedUnavailableExplicit=Boolean(target&&explicitChoice&&!catalog.some(item=>item.id===explicitChoice)&&modelIdRef.current===explicitChoice);
        if(retainedUnavailableExplicit)resolution={...resolution,source:'explicit',reasoningDropped:false,unavailableModelId:splitModelKey(explicitChoice).modelId};
      }
      modelResolutionRef.current=resolution;setModelResolution(resolution);
      setModelId(previous=>{
        if(resolved){
          // A catalog refresh never moves an explicit pick, even when that pick just became unavailable.
          if(target&&(resolved.source==='explicit'||retainedUnavailableExplicit))return previous;
          const keep=previous&&catalog.some(item=>item.id===previous)?previous:undefined;
          return resolved.modelId||(resolved.source==='project-unavailable'||resolved.unavailableModelId?'':keep??first?.id??'');
        }
        if(target&&previous)return previous;
        return picked||threadModelKey(owner)||previous||first?.id||'';
      });
    }catch(error){
      if(!controller.signal.aborted&&request===modelRequest.current&&modelContextRef.current===context){
        const rateLimited=error instanceof ApiError&&error.code==='RATE_LIMITED';
        const again=!target&&modelRetries.current<5;
        // A read that is tried again says nothing about the models: the catalog stays (issue #2808),
        // and a first read keeps "loading" instead of asking to connect a model.
        if(!rateLimited&&!again){setModels(current=>mergeAccountModels(current,[],target));setModelsKnown(true);}
        setModelError(messageOf(error));
        // Nothing otherwise re-reads after a failure, so a single one could disable Send
        // for the rest of the session. The chain is superseded by any newer owner/context
        // read and capped to avoid polling; a rate limit waits for the server's Retry-After.
        if(again){
          modelRetries.current+=1;
          const delay=rateLimited?(error as ApiError).retryAfterMs??60_000:3_000;
          if(modelRetryTimer.current!==null)clearTimeout(modelRetryTimer.current);
          modelRetryTimer.current=setTimeout(()=>{
            modelRetryTimer.current=null;
            if(modelRequest.current===request&&modelContextRef.current===context)void loadModels(refresh,target);
          },delay);
        }
      }
    }finally{if(modelRead.current===controller)modelRead.current=null;}
  },[]);

  const retryModels=useCallback(()=>{modelRetries.current=0;setModelError('');void loadModels();},[loadModels]);

  const markExplicitModelChoice=useCallback(()=>{
    const resolution=modelResolutionRef.current;
    // R05: a composer pick under a project default never rewrites the global default.
    if(!pickWritesGlobalDefault(resolution)){const next={...resolution,source:'explicit' as ModelSource,reasoningDropped:false,unavailableModelId:undefined};modelResolutionRef.current=next;setModelResolution(next);return false;}
    if(resolution.source&&resolution.source!=='bound'){const next={...resolution,source:'explicit' as ModelSource,unavailableModelId:undefined};modelResolutionRef.current=next;setModelResolution(next);}
    else if(resolution.unavailableModelId){const next={...resolution,unavailableModelId:undefined};modelResolutionRef.current=next;setModelResolution(next);}
    return true;
  },[]);

  useEffect(()=>onAccountCatalogChanged(async target=>{
    await loadModels(true,target);
  }),[loadModels]);

  useEffect(()=>{if(!settingsOpen||!recoverSignIn)return;let active=true;void recoverSignIn().then(flow=>{
    if(!active||flow!==null)return;
    const current=modelThreadRef.current,provider=current?.modelId?.split('/')[0];
    return isConnectionProviderId(provider)?notifyAccountCatalogChanged({providerId:provider,accountId:current?.accountId??null},'reconciled'):loadModels(true);
  }).catch(()=>{});return()=>{active=false;};},[settingsOpen,recoverSignIn,loadModels]);

  const acceptedModel=useRef<string|null|undefined>(undefined);
  useEffect(()=>{
    const saved=defaultModelKey(snapshotRef.current.settings);
    if(!loaded||hasPinnedAccount(modelThreadRef.current,snapshotRef.current)||modelSourceLocks(modelResolutionRef.current.source)||acceptedModel.current===saved||saved&&!models.some(model=>model.id===saved))return;
    acceptedModel.current=saved;
    if(saved)setModelId(saved);
  },[loaded,models,defaultModelKey(snapshotRef.current.settings)]);

  useLayoutEffect(()=>{
    if(!loaded)return;
    const ownerChanged=loadedModelOwner.current!==modelOwner;
    // Every chat is offered the same catalog, so it stays while it is read again.
    setModelError('');
    if(ownerChanged)setModelId(threadModelKey(modelThreadRef.current)??defaultModelKey(snapshotRef.current.settings)??'');
    loadedModelOwner.current=modelOwner;
    void loadModels();
    return()=>{modelRequest.current++;modelRead.current?.abort();modelRead.current=null;if(modelRetryTimer.current!==null){clearTimeout(modelRetryTimer.current);modelRetryTimer.current=null;}};
  },[loaded,modelOwner,modelContext,projectModelReady,projectDefaultsStamp,loadModels]);

  return {models,modelsKnown,modelError,modelId,setModelId,modelResolution,loadModels,retryModels,markExplicitModelChoice};
}
