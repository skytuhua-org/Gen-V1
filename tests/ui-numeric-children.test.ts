import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ProjectContextCard } from '../apps/web/src/ProjectContextCard';

it('omits a falsy project plan slot without inserting a raw zero after the overview', () => {
  const html = renderToStaticMarkup(createElement(ProjectContextCard, { threadTitle: 'Conversation', plan: 0 }));
  expect(html).not.toContain('0</div>');
  expect(html).toContain('Conversation');
});
