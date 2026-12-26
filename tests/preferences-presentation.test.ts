import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AppearanceSettings, NotificationSettings } from '../apps/web/src/AppearanceSettings.tsx';
import { getPreferences } from '../packages/contracts/preferences.ts';

describe('compact settings and unified context presentation', () => {
  it('offers scoped appearance choices with explicit Preview, Apply, Cancel and reset', () => {
    const html = renderToStaticMarkup(createElement(AppearanceSettings, { preferences: getPreferences({}), theme: 'dark', threads: [], busy: false, save: async () => true }));
    expect(html).toContain('aria-label="Accent"');
    // #1931: swatch pickers are radio groups with roving tabindex, not aria-pressed buttons.
    expect(html).toMatch(/role="radiogroup"[^>]*aria-label="Accent"/);
    expect(html).toContain('role="radio"');
    expect(html).not.toContain('aria-pressed');
    expect(html).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*tabindex="0"|tabindex="0"[^>]*aria-checked="true"/);
    expect(html).toContain('Custom accent');
    expect(html).not.toContain('Choose image');
    for (const label of ['Preview', 'Cancel', 'Apply', 'Reset appearance', 'Project colors']) expect(html).toContain(label);
    expect(html).not.toContain('data:image/svg');
  });

  it('keeps quiet-hour inputs and preview privacy understandable', () => {
    const preferences = getPreferences({ preferences: { notificationQuietHours: { enabled: true, start: '23:00', end: '07:00' } } });
    const html = renderToStaticMarkup(createElement(NotificationSettings, { preferences, busy: false, update: async () => {} }));
    expect(html).toContain('Notification preview privacy');
    expect(html).toContain('Quiet hours start');
    expect(html).toContain('23:00');
    expect(html).toContain('Private · no content');
  });

  it('disables browser delivery preferences without hiding or rewriting their values', () => {
    const preferences = getPreferences({ preferences: { inAppNotifications: false, notificationPreview: 'private', notificationQuietHours: { enabled: true, start: '23:00', end: '07:00' } } });
    const html = renderToStaticMarkup(createElement(NotificationSettings, { preferences, busy: false, update: async () => {}, desktop: false }));
    expect(html).toContain('These delivery preferences apply only in the Windows app. Inbox history remains available here.');
    expect(html).toContain('Volume applies to sounds in the Windows app.');
    expect(html).not.toContain('<fieldset class="settings-card" disabled=""');
    for (const label of ['Notification volume', 'Notification preview privacy', 'Quiet hours', 'Quiet hours start', 'Quiet hours end']) expect(html).toMatch(new RegExp(`aria-label="${label}"[^>]*disabled`));
    expect(html).toContain('Preview sound');
    expect(html).toContain('23:00');
    expect(html).toContain('Private · no content');
    expect(html).not.toContain('Desktop notifications and sounds only work in the Windows app.');
    expect(html).not.toContain('System notifications and sound require the Windows app.');
  });

  it('keeps notification controls enabled in the Windows build (#1714 T03)', () => {
    const preferences = getPreferences({ preferences: { notificationQuietHours: { enabled: true, start: '23:00', end: '07:00' } } });
    const html = renderToStaticMarkup(createElement(NotificationSettings, { preferences, busy: false, update: async () => {}, desktop: true }));
    expect(html).toContain('<fieldset class="settings-card"');
    expect(html).not.toContain('disabled=""');
    expect(html).not.toContain('These delivery preferences apply only in the Windows app. Inbox history remains available here.');
  });
});
