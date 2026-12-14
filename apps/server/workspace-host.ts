import type {Service} from '../../packages/core/service.ts';
import {ProjectTools} from '../../packages/workspace/tools.ts';
import {TerminalHost} from '../../packages/workspace/terminal.ts';
import type {IntegrationManager} from '../../packages/integrations/index.ts';
import type {IntegrationSecretReferenceStatus} from '../../packages/contracts/integration-secrets.ts';
import {GitHubTools} from '../../packages/workspace/github.ts';

export interface WorkspaceHost{projects:ProjectTools;terminals:TerminalHost;github?:GitHubTools;dependencyScan?:import('../../packages/workspace/dependency-scan.ts').DependencyScanService;integrations?:IntegrationManager;context7Key?:(key:string)=>Promise<void>;secretReferences?:()=>Promise<IntegrationSecretReferenceStatus>}
export const githubFor=(host:WorkspaceHost)=>host.github??=new GitHubTools(host.projects,host.terminals);
const hosts=new WeakMap<Service,WorkspaceHost>();
const retryingDisposal=(operation:()=>Promise<void>):(()=>Promise<void>)=>{
 let current:Promise<void>|undefined;
 return()=>{
  if(!current){
   const attempt=Promise.resolve().then(operation);
   current=attempt;
   void attempt.catch(()=>{if(current===attempt)current=undefined;});
  }
  return current;
 };
};
const tieFallbackDisposal=(service:Service,host:WorkspaceHost)=>{
 host.terminals.dispose=retryingDisposal(host.terminals.dispose.bind(host.terminals));
 host.projects.dispose=retryingDisposal(host.projects.dispose.bind(host.projects));
 const dispose=service.dispose;
 if(typeof dispose==='function') {
  const disposeService=retryingDisposal(dispose.bind(service));
  service.dispose=async()=>{
   const settled=await Promise.allSettled([disposeService(),host.terminals.dispose(),host.projects.dispose()]);
   const failures=settled.flatMap(result=>result.status==='rejected'?[result.reason]:[]);
   if(failures.length)throw new AggregateError(failures,'The workspace host could not be closed completely.');
  };
 }
};
export function workspaceHost(service:Service):WorkspaceHost{let host=hosts.get(service);if(!host){host={projects:new ProjectTools(service.store),terminals:null!};host.terminals=new TerminalHost(host.projects);hosts.set(service,host);tieFallbackDisposal(service,host);}return host;}
export function registerWorkspaceHost(service:Service,host:WorkspaceHost){if(hosts.has(service))throw Error('Workspace host is already registered.');hosts.set(service,host);}
