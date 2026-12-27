import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SettingsView } from '../apps/web/src/Settings.tsx';

const base = {
  sequence: 29,
  settings: { theme: 'dark', modelId: null },
  accounts: [],
  skills: [],
  skillProposals: [],
  learning: { supported: false, status: 'idle', lastReview: null },
  projects: [],
  resources: [],
  resourcePage: { total: 0, nextCursor: null },
  counts: { threads: 9, archivedThreads: 0, artifacts: 0, resources: 2, uncertainOperations: 0 },
  archivedThreads: [],
} as unknown as Parameters<typeof SettingsView>[0]['data'];

const render = (initialSection: string, data = base) =>
  renderToStaticMarkup(createElement(SettingsView, {
    data,
    initialSection,
    modelError: '',
    refresh: async () => {},
    loadModels: async () => {},
    close: () => {},
    addResource: () => {},
  }));

describe('Settings copy encoding and notices', () => {
  it('keeps Settings sources UTF-8 clean of mojibake bytes', () => {
    for (const rel of [
      '../apps/web/src/Settings.tsx',
      '../apps/web/src/settings-controls.tsx',
      '../apps/web/src/settings-pages/GeneralPages.tsx',
      '../apps/web/src/settings-pages/WorkspacePages.tsx',
      '../apps/web/src/Connections.tsx',
    ]) {
      const source = readFileSync(new URL(rel, import.meta.url), 'utf8');
      expect(source, rel).not.toMatch(/[ÃÂ]/);
    }
  });

  it('renders multiplication and metadata separators as intended Unicode punctuation', () => {
    const data = {
      ...base,
      resources: [0, 1].map(index => ({ id: `r${index}`, threadId: `t${index}`, kind: 'file', label: 'agreement.pdf', writable: false, path: 'C:/fixture/agreement.pdf' })),
    } as typeof base;
    const projects = render('projects', data);
    expect(projects).toContain('agreement.pdf<span class="grant-count">×2</span>');
    expect(projects).toContain('Read only');
    expect(projects).not.toMatch(/[ÃÂ]/);
  });

  it('renders one Open-source notices entry without Hermes jargon', () => {
    const html = render('about');
    expect(html).toContain('Open-source notices');
    expect(html).toContain('THIRD_PARTY_NOTICES.md');
    expect(html).not.toContain('Hermes');
    expect(html).not.toContain('Package notice for');
  });

  it('keeps version separator in Unicode', () => {
    const source = readFileSync(new URL('../apps/web/src/settings-pages/WorkspacePages.tsx', import.meta.url), 'utf8');
    expect(source).toContain('{version} ·');
  });
});
