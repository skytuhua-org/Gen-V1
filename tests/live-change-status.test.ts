import {describe,expect,it} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {FileAccessGuidance,fileAccessGuidance,porcelainStatus} from '../apps/web/src/WorkspaceSurfaceBody';

describe('porcelainStatus',()=>{
 const cases:[string,string,string][]=[
  ['?','?','Untracked'],
  ['U','U','Unmerged'],
  ['U','M','Unmerged'],
  ['R',' ','Renamed'],
  ['R','M','Renamed'],
  ['C',' ','Copied'],
  ['D',' ','Deleted'],
  [' ','D','Deleted'],
  ['A',' ','Added'],
  [' ','A','Added'],
  ['T',' ','Type changed'],
  ['M',' ','Modified'],
  [' ','M','Modified'],
  ['M','M','Modified'],
  ['D','A','Deleted'],
  ['A','M','Added'],
  ['','','Modified'],
  ['X','Y','Modified'],
 ];
 for(const [index,worktree,expected] of cases)it(`maps "${index}${worktree}" to ${expected}`,()=>{
  expect(porcelainStatus(index,worktree)).toBe(expected);
 });
 it('keeps each differing pair to a single word',()=>{
  expect(porcelainStatus('R','M')).not.toContain('Modified');
  expect(porcelainStatus('U','A')).toBe('Unmerged');
 });
 it('renders the file-access recovery caption as a panel note',()=>{
  const html=renderToStaticMarkup(createElement(FileAccessGuidance));
  expect(html.replaceAll('&#x27;',"'")).toContain(fileAccessGuidance);
  expect(html).toContain('panel-note file-access-guidance');
 });
});
