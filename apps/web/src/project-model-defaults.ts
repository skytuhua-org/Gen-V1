import type { ModelInfo } from '../../../packages/contracts/index.ts';
import type { UiPreferences } from '../../../packages/contracts/preferences.ts';
import type { WorkspaceAuthority } from '../../../packages/contracts/workspace.ts';
import { splitModelKey } from './model-key.ts';
import { projectColorKey } from './project-colors.ts';

export type ModelSource = 'explicit' | 'project' | 'project-unavailable' | 'global' | 'first' | 'bound';

/** Journal keys for the per-owner explicit model choice (R04) and reasoning-edit flag. */
export const modelChoiceKey = (owner: string) => `modelPick:${owner}`;
export const thinkingExplicitKey = (owner: string) => `thinkingExplicit:${owner}`;

/** Resolution sources that must not be overridden by a later global default change. */
export const modelSourceLocks = (source?: ModelSource) => source === 'explicit' || source === 'project' || source === 'project-unavailable';

/** R05: a composer pick under a project default keeps the global default untouched. */
export const pickWritesGlobalDefault = (resolution: { projectDefault?: unknown }) => !resolution.projectDefault;
export interface ResolvedModel { modelId: string; thinkingLevel: string; source: ModelSource; reasoningDropped: boolean; unavailableModelId?: string }

function fallbackForUnavailable(requestedKey: string, catalog: ModelInfo[]): ModelInfo | undefined {
  const { modelId, accountId } = splitModelKey(requestedKey);
  const slash = modelId.indexOf('/');
  const provider = slash > 0 ? modelId.slice(0, slash) : undefined;
  if (provider) {
    const sameAccount = catalog.find(model => model.provider === provider && (model.accountId ?? null) === accountId);
    if (sameAccount) return sameAccount;
    // Never silently switch a pinned account to another account on the same provider.
    if (accountId !== null) return catalog.find(model => model.provider !== provider);
  }
  return catalog[0];
}

export function projectModelDefaultFor(preferences: UiPreferences, authority: WorkspaceAuthority, projectId: string): { modelId: string; thinkingLevel: string | null } | null {
  return preferences.projectModelDefaults[projectColorKey(authority, projectId)] ?? null;
}

/** Resolution order for an unbound thread or draft: explicit composer choice > project default > global default > first advertised model (R03). Pure; the composers supply their already-loaded catalog. */
export function resolveNewThreadModel(input: {
  bound: boolean;
  boundModelId?: string | null;
  explicitModelId?: string | null;
  explicitThinking?: string | null;
  project?: { modelId: string; thinkingLevel: string | null } | null;
  globalModelId?: string | null;
  catalog: ModelInfo[];
}): ResolvedModel {
  const { catalog } = input;
  // A project default names a model, not an account: any signed-in account may serve it.
  const entry = (id: string) => catalog.find(model => model.id === id) ?? catalog.find(model => splitModelKey(model.id).modelId === id);
  if (input.bound) return { modelId: input.boundModelId ?? '', thinkingLevel: '', source: 'bound', reasoningDropped: false };
  if (input.explicitModelId && entry(input.explicitModelId)) {
    const model = entry(input.explicitModelId)!;
    const thinking = input.explicitThinking && model.thinkingLevels?.includes(input.explicitThinking) ? input.explicitThinking : '';
    return { modelId: input.explicitModelId, thinkingLevel: thinking, source: 'explicit', reasoningDropped: false };
  }
  if (input.project) {
    const model = entry(input.project.modelId);
    if (!model) return { modelId: '', thinkingLevel: '', source: 'project-unavailable', reasoningDropped: false };
    const candidate = input.explicitThinking ?? input.project.thinkingLevel;
    const advertised = Boolean(candidate && model.thinkingLevels?.includes(candidate));
    return { modelId: model.id, thinkingLevel: advertised ? candidate! : '', source: 'project', reasoningDropped: Boolean(candidate) && !advertised };
  }
  if (input.globalModelId && entry(input.globalModelId)) {
    return {
      modelId: input.globalModelId, thinkingLevel: '', source: 'global', reasoningDropped: false,
      ...(input.explicitModelId ? { unavailableModelId: splitModelKey(input.explicitModelId).modelId } : {}),
    };
  }
  const missing = input.explicitModelId || input.globalModelId;
  const fallback = missing ? fallbackForUnavailable(missing, catalog) : catalog[0];
  return {
    modelId: fallback?.id ?? '', thinkingLevel: '', source: 'first', reasoningDropped: false,
    ...(missing && catalog.length ? { unavailableModelId: splitModelKey(missing).modelId } : {}),
  };
}
