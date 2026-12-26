import { command } from './api';
import { journalCompareAndSwap, journalGeneration, journalReadRecord, journalWrite } from './journal';
import { readSkillBindings, skillDraftKey } from './composer-skill-drafts';
import { pasteDraftKey, readPastedTexts } from './pasted-text';
import { modelChoiceKey, thinkingExplicitKey } from './project-model-defaults';

export interface MigrateComposerDraftInput {
  fromKey: string;
  toId: string;
  fallbackDraft: string;
  thinkingLevel: string;
  retireSource: boolean;
  isNewThread: boolean;
  draftMode: 'plan' | 'build';
  onTargetChanged?: (id: string) => void;
}

/** Moves every draft-owned journal key from `fromKey` (typically `'new'`) to the created thread id. */
export async function migrateComposerDraftKeys({
  fromKey,
  toId,
  fallbackDraft,
  thinkingLevel,
  retireSource,
  isNewThread,
  draftMode,
  onTargetChanged,
}: MigrateComposerDraftInput) {
  const source = toId !== fromKey ? await journalReadRecord<string>(`draft:${fromKey}`) : undefined;
  onTargetChanged?.(toId);
  if (toId !== fromKey) {
    await journalWrite('thinking:' + toId, thinkingLevel);
    const chosen = await journalReadRecord(modelChoiceKey(fromKey));
    if (chosen) {
      await journalWrite(modelChoiceKey(toId), chosen.value);
      if (retireSource) await journalCompareAndSwap(modelChoiceKey(fromKey), chosen.generation, '');
    }
    const explicit = await journalReadRecord(thinkingExplicitKey(fromKey));
    if (explicit) {
      await journalWrite(thinkingExplicitKey(toId), explicit.value);
      if (retireSource) await journalCompareAndSwap(thinkingExplicitKey(fromKey), explicit.generation, '');
    }
    const selected = await journalReadRecord(skillDraftKey(fromKey));
    await journalWrite(skillDraftKey(toId), readSkillBindings(selected?.value));
    if (retireSource && selected) await journalCompareAndSwap(skillDraftKey(fromKey), selected.generation, []);
    const pasted = await journalReadRecord(pasteDraftKey(fromKey));
    await journalWrite(pasteDraftKey(toId), readPastedTexts(pasted?.value));
    if (retireSource && pasted) await journalCompareAndSwap(pasteDraftKey(fromKey), pasted.generation, []);
    if (isNewThread && draftMode === 'plan') await command('thread.mode', { mode: 'plan' }, toId);
  }
  const generation = toId !== fromKey ? await journalWrite(`draft:${toId}`, source?.value ?? fallbackDraft) : journalGeneration(`draft:${fromKey}`);
  if (toId !== fromKey && retireSource && source) await journalCompareAndSwap(`draft:${fromKey}`, source.generation, '');
  return { source, generation };
}
