import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Connections } from '../apps/web/src/Connections';
import { AVAILABLE_CONNECTIONS } from '../apps/web/src/settings-inventory';
import type { Snapshot } from '../packages/contracts';

const snapshot = { settings: {}, accounts: [] } as unknown as Pick<Snapshot, 'settings' | 'accounts'>;
const render = () => renderToStaticMarkup(createElement(Connections, { snapshot, refresh: async () => {}, loadModels: async () => {}, onAuthChanged: async () => {}, expanded: 'openai', onExpandedChange: () => {} }));

describe('Settings runtime-details accessibility', () => {
  it('names the icon-link source by its filename', () => {
    expect(render()).toContain('aria-label="View source: openai.ts"');
  });
  it('checks every account instead of calling an unread one signed out, and lists only usable providers', () => {
    const html = render();
    expect(html.match(/class="connection-status" role="status" data-state="checking"/g)).toHaveLength(AVAILABLE_CONNECTIONS.length);
    expect(html).not.toContain('Not signed in');
    expect(html).not.toContain('Meta / Muse');
  });
});
