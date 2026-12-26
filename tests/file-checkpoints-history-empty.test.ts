import {expect,it} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {CheckpointHistoryUnavailable} from '../apps/web/src/FileCheckpoints.tsx';

it('explains why checkpoint history is unavailable and offers Retry after a failed check',()=>{
  const markup = renderToStaticMarkup(createElement(CheckpointHistoryUnavailable,{support:'unavailable'}));
  expect(markup).toContain('<strong>Checkpoint history unavailable</strong>');
  expect(markup).toContain('No checkpoint service is connected, so earlier versions can&#x27;t be listed here.');
  expect(markup).not.toContain('Retry');
  expect(renderToStaticMarkup(createElement(CheckpointHistoryUnavailable,{support:'unavailable',onRetry:()=>{}}))).toContain('Retry');
});

it('does not present a pending support check as unavailable history',()=>{
  const markup = renderToStaticMarkup(createElement(CheckpointHistoryUnavailable,{support:'loading'}));
  expect(markup).toContain('role="status"');
  expect(markup).toContain('Checking checkpoint support…');
  expect(markup).not.toContain('Checkpoint history unavailable');
});
