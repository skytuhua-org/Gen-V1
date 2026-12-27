import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Connections } from '../apps/web/src/Connections';
import { AVAILABLE_CONNECTIONS } from '../apps/web/src/settings-inventory';
import type { Snapshot } from '../packages/contracts';

const snapshot = { settings: {}, accounts: [] } as unknown as Pick<Snapshot, 'settings' | 'accounts'>;
const render = (data = snapshot) =>
  renderToStaticMarkup(
    createElement(Connections, {
      snapshot: data,
      refresh: async () => {},
      loadModels: async () => {},
      onAuthChanged: async () => {},
      expanded: 'openai',
      onExpandedChange: () => {},
    }),
  );

describe('Settings runtime-details accessibility', () => {
  it('names the icon-link source by its filename', () => {
    expect(render()).toContain('aria-label="View source: openai.ts"');
  });
  it('checks every non-legacy provider honestly, hides legacy Codex without an account, and lists only usable providers', () => {
    const html = render();
    expect(html.match(/class="providers-list-status" data-state="checking"/g)).toHaveLength(
      AVAILABLE_CONNECTIONS.filter(connection => connection.id !== 'openai-codex').length,
    );
    expect(html).not.toContain('data-provider-nav="openai-codex"');
    expect(html).not.toContain('Meta / Muse');
  });
  it('shows legacy Codex when it has an enabled account', () => {
    const withLegacy = {
      settings: {},
      accounts: [{ id: 'acc-1', providerId: 'openai-codex', label: 'Legacy', enabled: true, createdAt: '', updatedAt: '' }],
    } as unknown as Pick<Snapshot, 'settings' | 'accounts'>;
    expect(render(withLegacy)).toContain('data-provider-nav="openai-codex"');
  });
});
