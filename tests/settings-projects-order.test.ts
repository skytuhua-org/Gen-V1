import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SettingsView } from '../apps/web/src/Settings.tsx';

const base = {
  sequence: 1,
  settings: { theme: 'dark', modelId: null, preferences: {} },
  accounts: [], skills: [], skillProposals: [],
  learning: { supported: false, status: 'idle', lastReview: null },
  projects: [{ id: 'project', name: 'Fixture project' }],
  resources: [{ id: 'grant-1', threadId: 'thread', kind: 'file', label: 'agreement.pdf', path: 'C:/fixture/agreement.pdf', writable: false }],
  resourcePage: { total: 1, nextCursor: null },
  counts: { threads: 1, archivedThreads: 0, artifacts: 0, resources: 1, uncertainOperations: 0 },
  archivedThreads: [],
} as unknown as Parameters<typeof SettingsView>[0]['data'];

const render = (data: Parameters<typeof SettingsView>[0]['data']) => renderToStaticMarkup(createElement(SettingsView, {
  data,
  draftReferences: async () => ({ threads: [], skills: [], requests: [], userStates: [] }),
  initialSection: 'projects', modelError: '', refresh: async () => {}, loadModels: async () => {}, close: () => {}, addResource: () => {},
}));

const order = (html: string, labels: string[]) => labels.map(label => html.indexOf(label));

describe('Projects settings keep headings attached to their records (#3125)', () => {
  it('orders grant rows, defaults, then file protection', () => {
    const html = render(base);
    expect(order(html, ['Granted resources', 'agreement.pdf', 'Project model defaults', 'No project defaults yet.', 'Agent file protection'])).toEqual([...order(html, ['Granted resources', 'agreement.pdf', 'Project model defaults', 'No project defaults yet.', 'Agent file protection'])].sort((a, b) => a - b));
    expect(html.indexOf('agreement.pdf')).toBeLessThan(html.indexOf('Project model defaults'));
    expect(html.indexOf('No project defaults yet.')).toBeLessThan(html.indexOf('Agent file protection'));
  });

  it('keeps populated defaults before file protection and after the defaults heading', () => {
    const data = structuredClone(base);
    data.settings.preferences = { projectModelDefaults: { '["local","project"]': { modelId: 'test/model', thinkingLevel: 'high' } } } as never;
    const html = render(data);
    expect(html.indexOf('Project model defaults')).toBeLessThan(html.indexOf('Remove project default for Fixture project'));
    expect(html.indexOf('Remove project default for Fixture project')).toBeLessThan(html.indexOf('Agent file protection'));
  });

  it('keeps empty grant and default states inside their owned groups', () => {
    const data = structuredClone(base);
    data.resources = [];
    const html = render(data);
    expect(html.indexOf('Granted resources')).toBeLessThan(html.indexOf('No granted resources.'));
    expect(html.indexOf('No granted resources.')).toBeLessThan(html.indexOf('Project model defaults'));
    expect(html.indexOf('Project model defaults')).toBeLessThan(html.indexOf('No project defaults yet.'));
    expect(html.indexOf('No project defaults yet.')).toBeLessThan(html.indexOf('Agent file protection'));
  });
});
