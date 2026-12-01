import {expect,it} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {FileCheckpoints} from '../apps/web/src/FileCheckpoints.tsx';
import type {UiPreferences} from '../packages/contracts/preferences';

const preferences = {timeFormat:'system'} as UiPreferences;

const render = (historyState?: 'loading' | 'unavailable') => renderToStaticMarkup(createElement(FileCheckpoints,{preferences,initialSource:'History',historyState,current:createElement('div'),recorded:createElement('div')}));

it('renders the centered no-owner empty state with the recorded-copy split',()=>{
  const markup = render();
  expect(markup).toContain('file-checkpoints-history-empty');
  expect(markup).toContain('<strong>No checkpoint history</strong>');
  expect(markup).toContain('<p>Snapshots of this file will appear here once a checkpoint is recorded.</p>');
  expect(markup).not.toContain('class="file-checkpoints-note"');
  expect(markup).not.toContain('class="file-checkpoints-history"');
  expect(markup).not.toContain('Checkpoint history unavailable');
});

it('does not present unavailable or loading history as recordable empty history',()=>{
  const unavailable = render('unavailable');
  expect(unavailable).toContain('<strong>Checkpoint history unavailable</strong>');
  expect(unavailable).toContain('<p>The checkpoint history could not be loaded. Try reopening this surface.</p>');
  expect(unavailable).not.toContain('Snapshots of this file will appear here');
  const loading = render('loading');
  expect(loading).toContain('Loading checkpoint history…');
  expect(loading).not.toContain('Snapshots of this file will appear here');
});

it('keeps unavailable checkpoint history selectable and explains why',()=>{
  const markup = renderToStaticMarkup(createElement(FileCheckpoints,{preferences,initialSource:'History',checkpointSupport:'unavailable',current:createElement('div'),recorded:createElement('div')}));
  expect(markup).toContain('aria-disabled="true"');
  expect(markup).not.toContain('disabled=""');
  expect(markup).toContain('Checkpoint history is unavailable: no checkpoint service is connected');
  expect(markup).toContain('<strong>Checkpoint history unavailable</strong>');
  expect(markup).toContain('No checkpoint service is connected, so earlier versions can&#x27;t be listed here.');
});
