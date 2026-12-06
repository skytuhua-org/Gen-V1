import {readFileSync} from 'node:fs';
import {expect, it} from 'vitest';
import type {SkillCatalogPage} from '../packages/contracts/skill-catalog';
import {displayPage} from '../apps/web/src/ComposerCommands';

const page = (skills: unknown[] = []): SkillCatalogPage => ({
  scope: {kind: 'personal'},
  sources: [],
  skills: skills as SkillCatalogPage['skills'],
  inventoryRevision: 'a'.repeat(64),
  nextCursor: null,
});

it('derives no visible catalog page without a capture', () => {
  expect(displayPage(null)).toBeNull();
});

it('derives the captured catalog page without replacing it during a refetch', () => {
  const captured = {key: 'owner:query', page: page([{id: 'skill-one'}])};
  expect(displayPage(captured)).toBe(captured.page);
});

it('uses the canonical busy opacity with the 120ms motion token and reduced-motion override', () => {
  const css = readFileSync('apps/web/src/composer-commands.css', 'utf8');
  const tokens = readFileSync('packages/ui-shell/tokens.css', 'utf8');
  expect(css).toContain('.composer-command-list{transition:opacity var(--ui-motion-hover) var(--ui-ease-move)}');
  expect(tokens).toContain('--ui-motion-hover: 120ms;');
  expect(css).toContain('.composer-command-list[data-stale]{opacity:.65}');
  expect(css).toContain('@media(prefers-reduced-motion:reduce){.composer-command-list{transition:none}}');
});
