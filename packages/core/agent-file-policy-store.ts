import { HarnessError } from '../contracts/index.ts';
import {
	AGENT_FILE_POLICY_DEFAULTS,
	AGENT_FILE_POLICY_LIMITS,
	agentFilePolicySchema,
	parseAgentFilePolicyRules,
	type AgentFilePolicy,
} from '../contracts/agent-file-policy.ts';
import type { Store } from '../storage/store.ts';
import { compileFilePolicy, filePolicyDenies } from './file-policy.ts';
import { checkedWorkspaceState, invalidWorkspaceState, storedWorkspaceValue } from './workspace-authority-state.ts';

const kind = 'agentFilePolicy';
export const agentFilePolicyScopeSchema = (value: unknown): value is string =>
	typeof value === 'string' && (value === 'global' || /^project:[A-Za-z0-9:_.-]{1,200}$/.test(value));

export interface ResolvedAgentFilePolicy extends AgentFilePolicy {
	/** False when no record exists and the value is virtual (global defaults or empty project). */
	explicit: boolean;
}


function storedAgentFilePolicy(store: Store, scope: string): AgentFilePolicy | null {
	const row = storedWorkspaceValue(store, kind, scope);
	if (!row) return null;
	if (row.threadId !== null) invalidWorkspaceState();
	return checkedWorkspaceState(agentFilePolicySchema, row.value);
}

/** An absent global record resolves to the shipped defaults at revision zero; an absent project record is empty. */
export function readAgentFilePolicy(store: Store, scope: string): ResolvedAgentFilePolicy {
	if (!agentFilePolicyScopeSchema(scope)) throw new HarnessError('INVALID_INPUT', 'Choose a global or project scope.');
	const stored = storedAgentFilePolicy(store, scope);
	if (!stored) return { revision: 0, rules: scope === 'global' ? [...AGENT_FILE_POLICY_DEFAULTS] : [], explicit: false };
	return { ...stored, explicit: true };
}

/** Effective deny is the union of the global scope with every applicable project scope. */
export function resolvedAgentFilePolicy(store: Store, projectId: string | null | undefined): { global: AgentFilePolicy; project: AgentFilePolicy | null; revision: string } {
	const global = readAgentFilePolicy(store, 'global');
	const project = projectId ? readAgentFilePolicy(store, `project:${projectId}`) : null;
	return { global, project, revision: `${global.revision}/${project?.revision ?? 0}` };
}

export function saveAgentFilePolicy(store: Store, scope: string, baseRevision: number, rulesText: string): { scope: string; revision: number } {
	if (!agentFilePolicyScopeSchema(scope)) throw new HarnessError('INVALID_INPUT', 'Choose a global or project scope.');
	if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) throw new HarnessError('INVALID_INPUT', 'Provide the current revision.');
	if (new TextEncoder().encode(rulesText).byteLength > AGENT_FILE_POLICY_LIMITS.rules * (AGENT_FILE_POLICY_LIMITS.ruleBytes + 1) * 2)
		throw new HarnessError('INVALID_INPUT', 'Rule text exceeds the supported size.');
	const { rules, errors } = parseAgentFilePolicyRules(rulesText);
	if (errors.length > 0) throw new HarnessError('INVALID_INPUT', 'Fix the highlighted rules before saving.', errors);
	return store.internal('agentFilePolicy.save', null, (): { scope: string; revision: number } => {
		let current: AgentFilePolicy | null = null;
		try { current = storedAgentFilePolicy(store, scope); }
		catch (error) {
			// Saving is also the local recovery path for a corrupt policy row:
			// treat the row as absent so reset/default rules can be written,
			// while reads and enforcement continue to fail closed until then.
			if (!(error instanceof HarnessError) || error.code !== 'WORKSPACE_AUTHORITY_STORE_INVALID') throw error;
		}
		const revision = current?.revision ?? 0;
		if (revision !== baseRevision) throw new HarnessError('AGENT_FILE_POLICY_CHANGED', 'File rules changed. Reload before saving.');
		const next: AgentFilePolicy = { revision: revision + 1, rules };
		store.put(kind, scope, null, next);
		return { scope, revision: next.revision };
	}) as { scope: string; revision: number };
}

export function agentFilePolicyMatchers(store: Store, projectId: string | null | undefined): { revision: string; denies: (rootRelativePath: string) => boolean } {
	const resolved = resolvedAgentFilePolicy(store, projectId);
	const matchers = [compileFilePolicy(resolved.global.rules), compileFilePolicy(resolved.project?.rules ?? [])];
	return { revision: resolved.revision, denies: rootRelativePath => filePolicyDenies(matchers, rootRelativePath) };
}
