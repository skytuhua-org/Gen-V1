import {ChevronRight,FolderPlus} from 'lucide-react';
import './connect-folder-notice.css';

// Matches the host workspace.project.connect admission predicate.
export const canConnectFolder=(thread?:{runId:string|null;sessionPath:string|null;workspaceId?:string}|null)=>!thread||!(thread.runId||thread.sessionPath||thread.workspaceId);

// Prerequisite (not an error): the owning project has no local folder yet.
// onConnect is absent in detached windows, where the dialog cannot open.
export function ConnectFolderNotice({onConnect,connectable=true}:{onConnect?:()=>void;connectable?:boolean}){
 if(!connectable)return <div className="connect-folder-notice" role="note">
  <FolderPlus size={14} aria-hidden="true"/>
  <span>This thread can't connect a folder once it has started.</span>
 </div>;
 return <button type="button" className="connect-folder-notice" disabled={!onConnect} onClick={onConnect}>
  <FolderPlus size={14} aria-hidden="true"/>
  <span>Connect this project to a local folder</span>
  <ChevronRight size={12} aria-hidden="true"/>
 </button>;
}
