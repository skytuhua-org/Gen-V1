import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SettingsView } from '../apps/web/src/Settings.tsx';
import { DEPENDENCY_NOTICES } from '../apps/web/src/dependency-notices.ts';

const base = { sequence: 29, settings: { theme: 'dark', modelId: null }, accounts: [], skills: [], skillProposals: [], learning: { supported: false, status: 'idle', lastReview: null }, projects: [], resources: [], resourcePage: { total: 0, nextCursor: null }, counts: { threads: 9, archivedThreads: 0, artifacts: 0, resources: 2, uncertainOperations: 0 }, archivedThreads: [] } as unknown as Parameters<typeof SettingsView>[0]['data'];
const render = (initialSection: string, data = base) => renderToStaticMarkup(createElement(SettingsView, { data, draftReferences: async () => ({ threads: [], skills: [], requests: [], userStates: [] }), initialSection, modelError: '', refresh: async () => {}, loadModels: async () => {}, close: () => {}, addResource: () => {} }));

describe('Settings copy encoding and license-link accessible names (#3127)', () => {
  it('keeps Settings source UTF-8 clean of the reproduced mojibake bytes', () => {
    const source = readFileSync(new URL('../apps/web/src/Settings.tsx', import.meta.url), 'utf8');
    expect(source).not.toMatch(/[ÃÂ]/);
  });

  it('renders multiplication and metadata separators as intended Unicode punctuation', () => {
    const data = { ...base, resources: [0, 1].map(index => ({ id: `r${index}`, threadId: `t${index}`, kind: 'file', label: 'agreement.pdf', writable: false, path: 'C:/fixture/agreement.pdf' })) } as typeof base;
    const projects = render('projects', data);
    expect(projects).toContain('agreement.pdf<span class="grant-count">×2</span>');
    expect(projects).toContain('file · Read only');
    expect(render('maintenance', data)).toContain('Accepted event 29 · 9 threads · 0 artifacts');
    expect(render('about', data)).toContain(`Version ${DEPENDENCY_NOTICES[0]![1]} · ${DEPENDENCY_NOTICES[0]![2]}`);
    expect(projects + render('maintenance', data) + render('about', data)).not.toMatch(/[ÃÂ]/);
  });

  it('renders unique exact license-link names while preserving visible copy, urls, and icon hiding', () => {
    const html = render('about');
    expect(html).toContain('aria-label="T3 Code MIT notice"');
    expect(html).toContain('aria-label="Hermes Agent MIT notice"');
    const labels = [...html.matchAll(/aria-label="(Package notice for [^"]+)"/g)].map(match => match[1]!);
    expect(labels.length).toBe(DEPENDENCY_NOTICES.length);
    expect(new Set(labels).size).toBe(labels.length);
    for (const [name] of DEPENDENCY_NOTICES) expect(labels).toContain(`Package notice for ${name}`);
    expect((html.match(/>MIT notice</g) ?? []).length).toBe(2);
    expect((html.match(/>Package notice</g) ?? []).length).toBe(DEPENDENCY_NOTICES.length);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noreferrer"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('focusable="false"');
  });

  it('keeps search metadata and application version separators in Unicode', () => {
    const source = readFileSync(new URL('../apps/web/src/Settings.tsx', import.meta.url), 'utf8');
    expect(source).toContain('{item.group} · {item.sectionLabel}');
    expect(source).toContain('Gen V1 {version} ·');
  });
});
