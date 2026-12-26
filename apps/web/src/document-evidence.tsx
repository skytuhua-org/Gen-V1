import { createContext, useContext } from 'react';
import type { Operation, ResourceGrant } from '../../../packages/contracts';

export type DocumentEvidence = { threadId: string; operations: Operation[]; resources: ResourceGrant[] };
const Context = createContext<DocumentEvidence | null>(null);
export const DocumentEvidenceProvider = Context.Provider;
export const useDocumentEvidence = () => useContext(Context);
