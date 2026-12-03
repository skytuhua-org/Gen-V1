import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SettingsView } from '../apps/web/src/Settings.tsx';

// Three-state matrix for the archive-row placement plan (issue #1930 rev1+R2):
// the empty card renders adjacent to the archive row, never orphaned after later rows.
const base = { sequence: 1, settings: { theme: 'dark', modelId: null }, accounts: [], skills: [], skillProposals: [], learning: { supported: false, status: 'idle', lastReview: null }, projects: [], resources: [], resourcePage: { total: 0, nextCursor: null }, counts: { threads: 0, archivedThreads: 0, artifacts: 0, resources: 0, uncertainOperations: 0 }, archivedThreads: [] } as unknown as Parameters<typeof SettingsView>[0]['data'];
const render = (data: Parameters<typeof SettingsView>[0]['data']) => renderToStaticMarkup(createElement(SettingsView, { data, draftReferences: async () => ({ threads: [], skills: [], requests: [], userStates: [] }), initialSection: 'maintenance', modelError: '', refresh: async () => {}, loadModels: async () => {}, close: () => {}, addResource: () => {} }));

describe('archive empty state renders in place under its row (#1930)', () => {
  it('empty-0: dashed card with No archived threads, no count chip', () => {
    const html = render(base);
    expect(html).toContain('settings-empty-card');
    expect(html).toContain('No archived threads.');
    expect(html).not.toContain('0 archived');
  });
  it('empty-but-count>0: navigation-unavailable copy in the card, chip kept', () => {
    const html = render({ ...base, counts: { ...base.counts, archivedThreads: 3 } });
    expect(html).toContain('No archived conversations are available in navigation.');
    expect(html).toContain('3 archived');
    expect(html).not.toContain('No archived threads.</p>');
  });
  it('card renders inside the archive row group, before the paired-devices panel', () => {
    const html = render(base);
    const cardAt = html.indexOf('settings-empty-card');
    const pairAt = html.indexOf('data-setting-id="harness-paired-devices"');
    expect(cardAt).toBeGreaterThan(-1);
    expect(pairAt === -1 || cardAt < pairAt).toBe(true);
    const groupAt = html.indexOf('settings-row-group');
    expect(groupAt).toBeGreaterThan(-1);
    expect(groupAt).toBeLessThan(cardAt);
  });
  it('populated: list rows render with restore buttons, no empty card', () => {
    const html = render({ ...base, counts: { ...base.counts, archivedThreads: 1 }, archivedThreads: [{ id: 't1', title: 'Old thread', projectName: null, status: 'archived' }] as never });
    expect(html).toContain('Old thread');
    expect(html).toContain('Restore thread');
    expect(html).not.toContain('settings-empty-card');
    expect(html).toContain('1 archived');
  });
  it('overflow caption keeps settings-empty styling when total exceeds navigation list', () => {
    const html = render({ ...base, counts: { ...base.counts, archivedThreads: 5 }, archivedThreads: [{ id: 't1', title: 'Old thread', projectName: null, status: 'archived' }] as never });
    expect(html).toContain('settings-empty');
    expect(html).toContain('Showing 1 archived conversations available in navigation.');
  });
});
