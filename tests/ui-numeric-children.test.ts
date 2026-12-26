import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ArtifactFrame } from '../apps/web/src/ArtifactPresentation';

it('omits a falsy artifact tools slot without inserting a raw zero in the header', () => {
  const html = renderToStaticMarkup(createElement(ArtifactFrame, { title: 'Report', tools: 0, children: 'Body' }));
  expect(html).not.toContain('</span>0</header>');
  expect(html).toContain('</span></header>');
  expect(html).toContain('Body');
});
