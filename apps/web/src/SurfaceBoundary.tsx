import { Component, useContext, type ErrorInfo, type ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import {WorkspaceNotificationContext} from './WorkspaceNotifications';

const bounded=(value:unknown,limit:number)=>{
 const text=value instanceof Error?value.message:String(value??'');
 return text.length>limit?text.slice(0,limit-1)+'…':text;
};

type BoundaryProps={ children: ReactNode; resetKey: string; label?: string };
type BoundaryReporter=(message:string,options:{key:string;title:string})=>unknown;

class SurfaceBoundaryInner extends Component<BoundaryProps & {reportError?:BoundaryReporter}, { error: string }> {
 static getDerivedStateFromError(error: Error) { return { error: bounded(error,500) }; }
 state = { error: '' };
 componentDidCatch(error: Error, info: ErrorInfo) {
  const label=this.props.label??'surface',message=bounded(error,300),stack=bounded(info.componentStack,1000);
  // The notification is deliberately generic; detailed console diagnostics are
  // length-capped and never include document or draft content beyond Error's own message.
  console.error(`[surface-boundary] ${label}: ${message}${stack?`
Component stack: ${stack}`:''}`);
  this.props.reportError?.(`This ${label} could not be displayed. Retry rendering or reload the workspace.`,{key:`surface-boundary:${label}:${this.props.resetKey}`,title:'Surface error'});
 }
 componentDidUpdate(previous: { resetKey: string }) { if (previous.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: '' }); }
 render() { const label = this.props.label ?? 'surface'; return this.state.error ? <div className="notice" role="alert">This {label} could not be displayed. Your conversation and saved state are retained.<details><summary>Error details</summary>{this.state.error}</details><button className="secondary" onClick={() => this.setState({ error: '' })}><RotateCcw size={14} />Retry rendering</button></div> : this.props.children; }
}

/** Isolates a render failure to one workspace surface so a bad panel cannot unmount the app. */
export function SurfaceBoundary(props: BoundaryProps) {
 const notifications = useContext(WorkspaceNotificationContext);
 return <SurfaceBoundaryInner {...props} reportError={notifications?.report} />;
}
