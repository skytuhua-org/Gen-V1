import {basename} from 'node:path';
import {z} from 'zod';
import {HarnessError} from '../contracts/index.ts';
import {boundSkillReferenceSchema} from '../contracts/skill-invocation.ts';
import type {SkillCatalogRepository} from '../skill-catalog/repository.ts';
import type {Store} from '../storage/store.ts';
import type {SkillSummary} from '../contracts/skills.ts';
import {materialize, packagePath, SKILL_INVOCATION_LIMITS, type HarnessVersionReader} from './materialize.ts';

const deny = () => new HarnessError('SKILL_CATALOG_CHANGED', 'A selected skill changed or is gone. Remove it from your message and pick it again.', {sendAccepted: false});
export interface SelectedSkill {name: string; text: string; files: string[]}

/** Reads the skills a person picked for one message. Every file is checked again now: a skill that changed
 * since it was picked is refused, because the message must carry what was chosen. */
export async function readSelectedSkills(catalog: Pick<SkillCatalogRepository, 'checkReference'>, store: Pick<Store, 'get'>, input: unknown, context: {threadId: string; projectId?: string}): Promise<SelectedSkill[]> {
  const refs = z.array(boundSkillReferenceSchema).min(1).max(SKILL_INVOCATION_LIMITS.skills).safeParse(input);
  if (!refs.success || new Set(refs.data.map(ref => ref.skillId)).size !== refs.data.length) throw new HarnessError('INVALID_INPUT', `Choose up to ${SKILL_INVOCATION_LIMITS.skills} different skills for one message.`, {sendAccepted: false});
  const signal = AbortSignal.timeout(30_000);
  return Promise.all(refs.data.map(async ref => {
    try {
      const custody = await catalog.checkReference(ref, context);
      const {files} = await materialize(ref, custody, signal, () => signal.throwIfAborted(), () => catalog.checkReference(ref, context), harnessVersionReader(store));
      const text = new TextDecoder('utf-8', {fatal: true}).decode(Buffer.from(files.find(file => file.path === 'SKILL.md')!.data, 'base64'));
      const name = custody.record?.name ?? /^---\r?\n[\s\S]*?^name:[ \t]*["']?([^"'\r\n]+?)["']?[ \t]*$/m.exec(text)?.[1] ?? basename(custody.root ?? 'skill');
      return {name: name.slice(0, 200), text, files: files.flatMap(file => file.path === 'SKILL.md' ? [] : [file.path])};
    } catch (error) {
      throw Object.assign(deny(), {cause: error});
    }
  }));
}

/** What the agent reads after the user's own words. */
export const skillInstructions = (skills: readonly SelectedSkill[]) => skills.map(({name, text, files}) =>
  `\n\nThe user picked the skill ${JSON.stringify(name)} for this message. Follow it where it fits the request.\n<skill>\n${text.trim()}\n</skill>${files.length ? `\nThis skill also has files that are not included here: ${files.join(', ')}` : ''}`).join('');

/** Exact Store version read; it never consults the filesystem/Hermes projection or a latest alias. */
function harnessVersionReader(store: Pick<Store, 'get'>): HarnessVersionReader {
  return record => {
    const saved = store.get<{skill: SkillSummary & {content: string; files: Record<string, string>}; document?: string}>('skillVersion', `${record.name}@${record.revision}`);
    if (!saved || saved.skill.name !== record.name || saved.skill.revision !== record.revision || Object.hasOwn(saved.skill.files, 'SKILL.md') || Object.keys(saved.skill.files).some(path => !packagePath(path))) throw deny();
    const document = saved.document ?? `---\nname: ${JSON.stringify(saved.skill.name)}\ndescription: ${JSON.stringify(saved.skill.description)}\n---\n\n${saved.skill.content}`;
    return {'SKILL.md': document, ...saved.skill.files};
  };
}
