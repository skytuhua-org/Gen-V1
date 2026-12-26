import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Connections } from '../apps/web/src/Connections';
import type { Snapshot } from '../packages/contracts';

const snapshot = { settings: {}, accounts: [] } as unknown as Pick<Snapshot, 'settings' | 'accounts'>;
const render = () => renderToStaticMarkup(createElement(Connections, { snapshot, refresh: async () => {}, loadModels: async () => {}, onAuthChanged: async () => {}, providerId: 'openai', onProviderChange: () => {}, initialExpanded: 'openai' }));

describe('Settings runtime-details accessibility', () => {
  it('names the icon-link source by its filename', () => {
    expect(render()).toContain('aria-label="View source: openai.ts"');
  });
});
