import {describe, expect, it} from 'vitest';
import {skillReferenceSchema, skillCatalogQuerySchema, pluginSkillsMetadataSchema} from '../packages/contracts/skill-catalog.ts';

const hash = 'a'.repeat(64);
const reference = {
  version: 1 as const,
  scope: {kind: 'personal' as const},
  sourceId: 'source-1',
  skillId: 'skill-1',
  locator: hash,
  revision: hash,
  digest: hash,
  sourceBinding: hash,
};

describe('skillReferenceSchema', () => {
  it('accepts a personal-scope reference and a provider-scope reference', () => {
    expect(skillReferenceSchema.safeParse(reference).success).toBe(true);
    expect(skillReferenceSchema.safeParse({...reference, scope: {kind: 'provider', providerId: 'p1', scopeId: 's1'}}).success).toBe(true);
  });

  it('rejects malformed scopes, hashes, identities and strict keys', () => {
    for (const bad of [
      {...reference, scope: {kind: 'unknown'}},
      {...reference, scope: {kind: 'provider', providerId: 'p1'}},
      {...reference, scope: {kind: 'personal', extra: true}},
      {...reference, sourceId: ''},
      {...reference, sourceId: 'x'.repeat(241)},
      {...reference, skillId: ''},
      {...reference, skillId: 'x'.repeat(306)},
      {...reference, locator: 'A'.repeat(64)},
      {...reference, locator: 'g'.repeat(64)},
      {...reference, locator: 'a'.repeat(63)},
      {...reference, revision: 'a'.repeat(65)},
      {...reference, digest: ''},
      {...reference, sourceBinding: 42},
      {...reference, version: 2},
      {...reference, extra: true},
    ]) expect(skillReferenceSchema.safeParse(bad).success).toBe(false);
  });
});

describe('skillCatalogQuerySchema', () => {
  it('accepts an empty query and a fully populated boundary-valid query', () => {
    expect(skillCatalogQuerySchema.safeParse({}).success).toBe(true);
    expect(skillCatalogQuerySchema.safeParse({
      query: 'x'.repeat(200), limit: 100, cursor: 'c', threadId: 't1', projectId: 'p1',
    }).success).toBe(true);
    expect(skillCatalogQuerySchema.safeParse({limit: 1}).success).toBe(true);
  });

  it('rejects invalid limits, overlong values and strict keys', () => {
    for (const bad of [
      {query: 'x'.repeat(201)},
      {limit: 0},
      {limit: 101},
      {limit: 1.5},
      {cursor: ''},
      {cursor: 'x'.repeat(2049)},
      {threadId: ''},
      {projectId: 'x'.repeat(241)},
      {extra: true},
    ]) expect(skillCatalogQuerySchema.safeParse(bad).success).toBe(false);
  });
});

describe('pluginSkillsMetadataSchema', () => {
  const skill = {
    id: 'my-skill',
    scope: 'personal' as const,
    entry: 'mypkg/SKILL.md',
    files: ['mypkg/SKILL.md', 'mypkg/reference/x.md'],
  };

  it('accepts a well-formed skill package and a boundary-full array', () => {
    expect(pluginSkillsMetadataSchema.safeParse([skill]).success).toBe(true);
    expect(pluginSkillsMetadataSchema.safeParse(Array.from({length: 128}, (_, i) => ({...skill, id: `s${i}`}))).success).toBe(true);
  });

  it('rejects duplicate ids and oversized arrays', () => {
    expect(pluginSkillsMetadataSchema.safeParse([skill, skill]).success).toBe(false);
    expect(pluginSkillsMetadataSchema.safeParse(Array.from({length: 129}, (_, i) => ({...skill, id: `s${i}`}))).success).toBe(false);
  });

  it('enforces the entry-directory superRefine rules', () => {
    for (const bad of [
      {...skill, files: ['mypkg/reference/x.md']},
      {...skill, files: ['mypkg/SKILL.md', 'other/x.md']},
      {...skill, files: ['mypkg/SKILL.md', 'mypkg/A.md', 'mypkg/a.md']},
      {...skill, entry: 'other/SKILL.md'},
    ]) expect(pluginSkillsMetadataSchema.safeParse([bad]).success).toBe(false);
  });

  it('rejects malformed ids, scopes, entries and file arrays', () => {
    for (const bad of [
      {...skill, id: '-starts-with-dash'},
      {...skill, id: '.starts-with-dot'},
      {...skill, id: ''},
      {...skill, scope: 'project'},
      {...skill, entry: 'mypkg/skill.md'},
      {...skill, entry: 'SKILL.mdx'},
      {...skill, files: []},
      {...skill, files: Array.from({length: 513}, (_, i) => `mypkg/f${i}.md`)},
      {...skill, extra: true},
    ]) expect(pluginSkillsMetadataSchema.safeParse([bad]).success).toBe(false);
  });

  it('rejects Windows-reserved and malformed package path segments', () => {
    for (const badPath of ['con/x.md', 'CON/x.md', 'prn/x.md', 'aux/x.md', 'nul/x.md', 'com1/x.md', 'lpt9/x.md', 'con.txt/x.md']) {
      expect(pluginSkillsMetadataSchema.safeParse([{...skill, files: ['mypkg/SKILL.md', `mypkg/${badPath.split('/')[0]}/x.md`]}]).success).toBe(false);
    }
    for (const bad of [
      {...skill, files: ['mypkg/SKILL.md', 'mypkg/.hidden/x.md']},
      {...skill, files: ['mypkg/SKILL.md', 'mypkg/-x.md']},
      {...skill, files: ['mypkg/SKILL.md', 'mypkg/x.']},
      {...skill, files: ['mypkg/SKILL.md', 'mypkg/x ']},
      {...skill, files: ['mypkg/SKILL.md', 'mypkg/' + 'x'.repeat(241)]},
    ]) expect(pluginSkillsMetadataSchema.safeParse([bad]).success).toBe(false);
  });

  it('accepts near-reserved but valid package path segments', () => {
    expect(pluginSkillsMetadataSchema.safeParse([{...skill, files: ['mypkg/SKILL.md', 'mypkg/cony/x.md', 'mypkg/com10/x.md']}]).success).toBe(true);
  });
});
