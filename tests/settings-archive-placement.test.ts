import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SettingsView } from '../apps/web/src/Settings.tsx';

const base = {
  sequence: 1,
  settings: { theme: 'dark', modelId: null },
  accounts: [],
  skills: [],
  skillProposals: [],
  learning: { supported: false, status: 'idle', lastReview: null },
  projects: [],
  resources: [],
  resourcePage: { total: 0, nextCursor: null },
  counts: { threads: 0, archivedThreads: 0, artifacts: 0, resources: 0, uncertainOperations: 0 },
  archivedThreads: [],
} as unknown as Parameters<typeof SettingsView>[0]['data'];

const render = (data: Parameters<typeof SettingsView>[0]['data']) =>
  renderToStaticMarkup(createElement(SettingsView, {
    data,
    initialSection: 'archived',
    modelError: '',
    refresh: async () => {},
    loadModels: async () => {},
    close: () => {},
    addResource: () => {},
  }));

describe('archive empty state renders in place inside Archived threads', () => {
  it('empty-0: the row says None and nothing else', () => {
    const html = render(base);
    expect(html).toContain('None');
    expect(html).not.toContain('settings-empty-card');
    expect(html).not.toContain('0 archived');
  });
  it('empty-but-count>0: unavailable copy in the card, chip kept', () => {
    const html = render({ ...base, counts: { ...base.counts, archivedThreads: 3 } });
    expect(html).toContain('No archived threads are available here.');
    expect(html).toContain('3 archived');
    expect(html).not.toContain('No archived threads.</p>');
  });
  it('card renders inside the archive section box', () => {
    const html = render({ ...base, counts: { ...base.counts, archivedThreads: 3 } });
    const sectionAt = html.indexOf('data-setting-id="archive"');
    const groupAt = html.indexOf('settings-box', sectionAt);
    const cardAt = html.indexOf('settings-empty-card', groupAt);
    expect(sectionAt).toBeGreaterThan(-1);
    expect(groupAt).toBeGreaterThan(sectionAt);
    expect(cardAt).toBeGreaterThan(groupAt);
  });
  it('populated: list rows render with Restore buttons, no empty card', () => {
    const html = render({ ...base, counts: { ...base.counts, archivedThreads: 1 }, archivedThreads: [{ id: 't1', title: 'Old thread', projectName: null, status: 'archived' }] as never });
    expect(html).toContain('Old thread');
    expect(html).toContain('Restore');
    expect(html).not.toContain('settings-empty-card');
    expect(html).toContain('1 archived');
  });
  it('overflow caption keeps settings-empty styling when total exceeds list', () => {
    const html = render({ ...base, counts: { ...base.counts, archivedThreads: 5 }, archivedThreads: [{ id: 't1', title: 'Old thread', projectName: null, status: 'archived' }] as never });
    expect(html).toContain('settings-empty');
    expect(html).toContain('Showing 1 of 5 archived threads.');
  });
});
