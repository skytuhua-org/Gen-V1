import {afterEach, expect, it} from 'vitest';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readSelectedSkills, skillInstructions} from '../packages/skill-invocation/index.ts';
import {SkillCatalogRepository, type SkillCatalogCapabilityProvider} from '../packages/skill-catalog/repository.ts';
import {directoryCatalog} from '../packages/skill-catalog/filesystem.ts';
import {harnessCatalog} from '../packages/skill-catalog/adapters.ts';
import {Store} from '../packages/storage/store.ts';
import {applySkillOperations} from '../packages/core/skills.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
const document = '---\nname: Release notes\ndescription: A procedure\n---\nWrite one line per change.\n', context = {threadId: 'thread'};
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'gen-skill-')), folder = join(root, 'skills', 'procedure'), store = new Store(join(root, 'data'));
  cleanups.push(async () => { store.close(); await rm(root, {recursive: true, force: true, maxRetries: 10, retryDelay: 100}); });
  await mkdir(folder, {recursive: true});
  await writeFile(join(folder, 'SKILL.md'), document); await writeFile(join(folder, 'support.txt'), 'first');
  const files = directoryCatalog({id: 'personal:controlled', kind: 'personal', label: 'Controlled', root: join(root, 'skills')});
  let reads = 0;
  const other: SkillCatalogCapabilityProvider = {scope: {kind: 'personal'}, read: async () => { reads++; return {sources: [], items: []}; }};
  const catalog = new SkillCatalogRepository([files, harnessCatalog(store), other]);
  const refs = async () => (await catalog.list()).skills.map(skill => skill.ref!);
  return {folder, store, catalog, refs, reads: () => reads};
}
const refused = {code: 'SKILL_CATALOG_CHANGED', details: {sendAccepted: false}};

// Windows starts a PowerShell guard for every read of a skill folder.
it('reads the picked skill and says which files are not included', async () => {
  const f = await fixture(), [ref] = await f.refs(), before = f.reads();
  const skills = await readSelectedSkills(f.catalog, f.store, [ref], context);
  expect(skills).toEqual([{name: 'Release notes', text: document, files: ['support.txt']}]);
  expect(skillInstructions(skills)).toContain('picked the skill "Release notes" for this message');
  expect(skillInstructions(skills)).toContain('Write one line per change.\n</skill>\nThis skill also has files that are not included here: support.txt');
  expect(skillInstructions([])).toBe('');
  // Only the folder of this skill is read again.
  expect(f.reads()).toBe(before);
}, 60_000);

it('refuses a skill that changed or disappeared after it was picked', async () => {
  const f = await fixture(), [ref] = await f.refs();
  await writeFile(join(f.folder, 'SKILL.md'), document.replace('one line', 'two lines'));
  await expect(readSelectedSkills(f.catalog, f.store, [ref], context)).rejects.toMatchObject(refused);
  await rm(f.folder, {recursive: true});
  await expect(readSelectedSkills(f.catalog, f.store, [ref], context)).rejects.toMatchObject(refused);
}, 60_000);

it('reads the exact version of a skill the agent learned', async () => {
  const f = await fixture();
  await rm(f.folder, {recursive: true});
  f.store.internal('test.seed', null, () => applySkillOperations(f.store, [{action: 'create', name: 'learned', baseRevision: 0, description: 'Learned procedure', content: 'Version one'}], {kind: 'user'}));
  const [ref] = await f.refs();
  expect((await readSelectedSkills(f.catalog, f.store, [ref], context))[0]).toMatchObject({name: 'learned', text: expect.stringContaining('Version one')});
  f.store.internal('test.patch', null, () => applySkillOperations(f.store, [{action: 'patch', name: 'learned', baseRevision: 1, oldText: 'one', newText: 'two'}], {kind: 'user'}));
  await expect(readSelectedSkills(f.catalog, f.store, [ref], context)).rejects.toMatchObject(refused);
}, 60_000);

it('refuses oversized packages, text or paths from the browser, and the same skill twice', async () => {
  const f = await fixture(), [ref] = await f.refs();
  for (const input of [[], [{...ref, text: 'mine'}], [{...ref, path: f.folder}], [ref, ref], Array(9).fill(ref), 'x']) await expect(readSelectedSkills(f.catalog, f.store, input, context)).rejects.toMatchObject({code: 'INVALID_INPUT'});
  await writeFile(join(f.folder, 'support.txt'), Buffer.alloc(1024 * 1024 + 1));
  await expect(readSelectedSkills(f.catalog, f.store, await f.refs(), context)).rejects.toMatchObject(refused);
}, 60_000);
