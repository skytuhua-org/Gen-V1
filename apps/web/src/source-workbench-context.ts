import {createContext, useContext} from 'react';
import type {
 LogicalOwnerV1, SourceOpenV1, CapturedSourceV1, SourceRefV1, WorkbenchInputV1,
 WorkbenchInputRecoveryRequestV1, WorkbenchViewV1,
} from '../../../packages/contracts/source-selection';
import type {SourceSelectionAction, VisibleSourceSelection} from './SourceSelectionActions';
import type {recoverWorkbenchInput} from './workbench-input-recovery';
import type {SourceDraftSnapshot} from './workbench-recovery';
import type {WorkbenchApi} from './workbench-api';

export type WorkbenchPanelTab='sources'|'evidence'|'request'|'tools'|'run';

export interface WorkbenchContext {
 owner?:LogicalOwnerV1; enabled:boolean; draft?:SourceDraftSnapshot; error:string;
 api:WorkbenchApi;
 inputs:WorkbenchInputV1[]; inputsReady:boolean; inputsError:string;
 pendingRecoveries:WorkbenchInputRecoveryRequestV1[];canRecoverInputs:boolean;
 reloadInputs():Promise<void>;
 recoverInput(inputId:string,action:WorkbenchInputRecoveryRequestV1['action']):ReturnType<typeof recoverWorkbenchInput>;
 view?:WorkbenchViewV1; viewReady:boolean;
 persistView:(type:'SOURCES'|'EVIDENCE'|'RUN',selectedItem?:string|null,anchor?:WorkbenchViewV1['scrollAnchor'])=>void;
 show(tab?:WorkbenchPanelTab):void;
 openMessage(id:string):Promise<void>;
 selectMessage(id:string,text:string,action:SourceSelectionAction,selection:VisibleSourceSelection):Promise<void>;
 remove(ref:SourceRefV1):Promise<void>;
 keep(ref:SourceRefV1):Promise<void>;
 refresh(ref:SourceRefV1):Promise<void>;
 open(ref:SourceRefV1):Promise<void>;
 setMode(mode:'NOW'|'AFTER_CURRENT'):Promise<void>;
 sources:Record<string,SourceOpenV1|CapturedSourceV1>;
}

export const SourceWorkbenchContext=createContext<WorkbenchContext|undefined>(undefined);
export const useSourceWorkbench=()=>useContext(SourceWorkbenchContext);
