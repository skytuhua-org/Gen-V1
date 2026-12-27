import { readFileSync } from 'node:fs';
import { test, expect } from 'vitest';

// Issue #1367 acceptance: the prompt textareas follow the preference and
// the non-prose inputs keep spellCheck={false}; Settings rows are registered.
const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('every prompt textarea takes the composer spellcheck preference', () => {
  expect(read('apps/web/src/Composer.tsx')).toContain('spellCheck={preferences.composerSpellcheck}');
  expect(read('apps/web/src/App.tsx')).toContain('setSpellcheck?.({ enabled: preferences.composerSpellcheck, language: preferences.spellcheckLanguage })');
});

test('the non-prose inputs keep spellCheck={false}', () => {
  for (const path of ['apps/web/src/ModelPicker.tsx', 'apps/web/src/EnvironmentSettings.tsx', 'apps/web/src/ConversationFind.tsx', 'apps/web/src/ProjectPicker.tsx'])
    expect(read(path), path).toContain('spellCheck={false}');
});

test('settings registers Check spelling + Spelling language in Chat', () => {
  const source = read('apps/web/src/Settings.tsx');
  const pages = read('apps/web/src/settings-pages/GeneralPages.tsx');
  const controls = read('apps/web/src/settings-controls.tsx');
  const inventory = read('apps/web/src/settings-inventory.ts');
  expect(inventory).toContain("row('composer-spellcheck', 'Check spelling', 'chat', 'spelling spellcheck typo dictionary language')");
  expect(inventory).toContain("row('spellcheck-language', 'Spelling language', 'chat'");
  expect(pages).toContain('settings-row-reveal');
  expect(pages).toContain('inert={!preferences.composerSpellcheck}');
  expect(source).toContain("item.id !== 'spellcheck-language' || preferences.composerSpellcheck");
  expect(controls).toContain('spellcheckLanguages');
  expect(read('apps/web/src/settings.css')).toMatch(/grid-template-rows:\s*0fr/);
});
