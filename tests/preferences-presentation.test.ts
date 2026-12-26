import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AppearanceSettings } from '../apps/web/src/AppearanceSettings.tsx';
import { SettingsView } from '../apps/web/src/Settings.tsx';
import { DesktopProvider } from '../apps/web/src/desktop-context.tsx';
import type { SettingsData } from '../apps/web/src/settings-data.ts';
import type { DesktopBridge, DesktopContext } from '../packages/desktop-contract/index.ts';
import { ProjectContextCard } from '../apps/web/src/ProjectContextCard.tsx';
import { getPreferences } from '../packages/contracts/preferences.ts';
import type { Snapshot } from '../packages/contracts/index.ts';

describe('compact settings and unified context presentation', () => {
  it('offers appearance choices as labelled, single-select controls that save at once', () => {
    const html = renderToStaticMarkup(createElement(AppearanceSettings, { preferences: getPreferences({}), theme: 'dark', busy: false, save: async () => true, advanced: children => children }));
    // #1931: swatch pickers are radio groups with roving tabindex, not aria-pressed buttons.
    expect(html).toMatch(/role="radiogroup"[^>]*aria-label="Accent"/);
    expect(html).toContain('role="radio"');
    expect(html).not.toContain('aria-pressed');
    expect(html).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*tabindex="0"|tabindex="0"[^>]*aria-checked="true"/);
    for (const label of ['Preview', 'Cancel', 'Apply', 'Reset appearance', 'Project colors', 'Custom accent']) expect(html).not.toContain(label);
  });

  const general = (preferences: object, desktop: boolean) => {
    const data = { sequence: 1, settings: { theme: 'dark', modelId: null, preferences }, accounts: [], skills: [], skillProposals: [], learning: { supported: true, status: 'idle', lastReview: null }, projects: [], resources: [], archivedThreads: [], counts: { threads: 0, archivedThreads: 0, artifacts: 0, resources: 0, uncertainOperations: 0 } } as unknown as SettingsData;
    const view = createElement(SettingsView, { data, modelError: '', refresh: async () => {}, loadModels: async () => {}, close: () => {}, addResource: () => {} });
    const bridge = { onState: () => () => {}, onCloseRequested: () => () => {} } as unknown as DesktopBridge, context = { windowId: 'settings', surface: { kind: 'main' }, windows: [] } as unknown as DesktopContext;
    return renderToStaticMarkup(desktop ? createElement(DesktopProvider, { bridge, context, children: view }) : view);
  };
  const quiet = { inAppNotifications: false, notificationPreview: 'private', notificationQuietHours: { enabled: true, start: '23:00', end: '07:00' } };
  const delivery = ['Sound volume', 'Preview privacy', 'Quiet hours', 'Quiet hours start', 'Quiet hours end'];
  const control = (html: string, label: string) => html.match(new RegExp(`<(?:input|button)[^>]*aria-label="${label}"[^>]*>`))?.[0];

  it('disables browser delivery preferences without hiding or rewriting their values', () => {
    const html = general(quiet, false);
    expect(html).toContain('Works in the Windows app only.');
    for (const label of delivery) expect(control(html, label), label).toContain('disabled=""');
    expect(html).toContain('value="23:00"');
    expect(html).toContain('Private');
  });

  it('keeps notification controls enabled in the Windows build (#1714 T03)', () => {
    const html = general(quiet, true);
    expect(html).not.toContain('Works in the Windows app only.');
    for (const label of delivery) { expect(control(html, label), label).toBeDefined(); expect(control(html, label), label).not.toContain('disabled=""'); }
  });

  it('shows a concise validated plan and keeps empty companion groups hidden', () => {
    const snapshot = { threads: [], data: [{ id: 'plan:thread-a', threadId: 'thread-a', provenance: 'harness:plan', revision: 2, value: { version: 1, title: 'Inspect changes', agents: [], steps: [{ id: 'check', title: 'Run checks', status: 'working', requirements: [] }] } }] } as unknown as Snapshot;
    const html = renderToStaticMarkup(createElement(ProjectContextCard, { snapshot, threadId: 'thread-a', threadTitle: 'Current conversation', onOpenDetailedPlan: () => {} }));
    expect(html).toContain('aria-label="Plan summary"');
    expect(html).toContain('data-plan-revision="2"');
    expect(html).toContain('Open full plan');
    expect(html).toContain('0 of 1 tasks complete');
    // Empty groups stay hidden rather than rendering filler notes.
    expect(html).not.toContain('Automations');
    expect(html).not.toContain('Side conversations');
    expect(html).not.toContain('plan-steps');
  });

  it('hides the duplicated current step once the full plan is already visible', () => {
    const snapshot = { threads: [], data: [{ id: 'plan:thread-a', threadId: 'thread-a', provenance: 'harness:plan', revision: 2, value: { version: 1, title: 'Inspect changes', agents: [], steps: [{ id: 'check', title: 'Run checks', status: 'working', requirements: [] }] } }] } as unknown as Snapshot;
    const html = renderToStaticMarkup(createElement(ProjectContextCard, { snapshot, threadId: 'thread-a', threadTitle: 'Current conversation', onOpenDetailedPlan: () => {}, fullPlanVisible: true }));
    expect(html).toContain('aria-label="Plan summary"');
    expect(html).toContain('0 of 1 tasks complete');
    expect(html).not.toContain('Run checks');
    expect(html).not.toContain('Open full plan');
  });
});
